// @celsian/cli -- Probe loader: runs under tsx inside the user's project
//
// Imports the user's entry, finds the exported CelsianApp, answers ONE query
// about it and exits. The query arrives as JSON in CELSIAN_PROBE_REQUEST and
// the answer is printed on a single stdout line after RESULT_MARKER, because
// the app's own startup output (logs, a serve() banner) shares stdout.
//
// This file is executed directly by tsx, so it must not import anything that
// only resolves inside this monorepo: every module it needs is passed in by
// absolute URL or resolved from the user's project.

import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NO_APP_MARKER, type ProbeRequest, RESULT_MARKER, type RouteSummary } from "./protocol.js";

/** The slice of a CelsianApp the probe relies on. Stable since 0.1. */
interface ProbedRoute {
  method: string;
  url: string;
  kind: string;
  schema?: { body?: unknown; querystring?: unknown; params?: unknown; response?: unknown };
  openapi?: { description?: unknown };
}

interface ProbedApp {
  getRoutes(): ProbedRoute[];
  inject(options: { method: string; url: string }): Promise<Response>;
}

const SCHEMA_PARTS = ["params", "querystring", "body", "response"] as const;

function isApp(value: unknown): value is ProbedApp {
  return !!value && typeof (value as { getRoutes?: unknown }).getRoutes === "function";
}

/** JSON-safe summary of a route: never the raw schema or handler objects. */
function describeRoute(route: ProbedRoute): RouteSummary {
  const schemas = SCHEMA_PARTS.filter((part) => route.schema?.[part] != null);
  const description = typeof route.openapi?.description === "string" ? route.openapi.description : undefined;
  return {
    method: route.method,
    url: route.url,
    kind: route.kind,
    schemas,
    ...(description ? { description } : {}),
  };
}

/** The slice of core's Router the probe uses. Stable since 0.1. */
interface ProbeRouter {
  addRoute(method: string, url: string, handler: () => unknown): void;
  match(method: string, pathname: string): { route: { handler: unknown }; params: Record<string, string> } | null;
  allowedMethods(pathname: string): string[];
}

type RouterClass = new () => ProbeRouter;

/**
 * The project's own `@celsian/core` (or `celsian`'s), so `validate` routes with
 * the router the app really runs with; the CLI's copy otherwise.
 */
function resolveProjectCore(): string | undefined {
  const projectRequire = createRequire(join(process.cwd(), "package.json"));
  try {
    return projectRequire.resolve("@celsian/core");
  } catch {
    try {
      return createRequire(projectRequire.resolve("celsian")).resolve("@celsian/core");
    } catch {
      return undefined;
    }
  }
}

/**
 * Core's Router, loaded with the routes the app registered. Matching through
 * it (not a copy of its rules) means `validate` picks the route the app would,
 * including path aliasing (`//users`) and priority, in any core version.
 */
async function loadRouter(
  routes: ProbedRoute[],
  fallbackUrl: string,
): Promise<{ router: ProbeRouter; routeOf: Map<unknown, ProbedRoute> }> {
  let RouterImpl: RouterClass | undefined;
  const corePath = resolveProjectCore();
  if (corePath !== undefined) {
    const mod = (await import(pathToFileURL(corePath).href)) as { Router?: RouterClass };
    RouterImpl = mod.Router;
  }
  RouterImpl ??= ((await import(fallbackUrl)) as { Router: RouterClass }).Router;
  const router = new RouterImpl();
  const routeOf = new Map<unknown, ProbedRoute>();
  for (const route of routes) {
    const handler = () => undefined;
    routeOf.set(handler, route);
    router.addRoute(route.method, route.url, handler);
  }
  return { router, routeOf };
}

/** Query string to the record core hands a querystring schema (repeats become arrays). */
function parseQuery(queryString: string): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = Object.create(null);
  for (const [key, value] of new URLSearchParams(queryString)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const existing = query[key];
    if (existing === undefined) query[key] = value;
    else query[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return query;
}

type FromSchema = (schema: unknown) => {
  validate(input: unknown): { success: boolean; issues?: Array<{ message: string; path?: unknown[] }> };
};

/**
 * The project's own `@celsian/schema`, resolved through its `@celsian/core`,
 * so validation uses the adapters (and the TypeBox/Zod/Valibot copies) the app
 * really runs with. Falls back to the CLI's copy.
 */
async function loadFromSchema(fallbackUrl: string): Promise<FromSchema> {
  try {
    const corePath = resolveProjectCore();
    if (corePath !== undefined) {
      const schemaPath = createRequire(corePath).resolve("@celsian/schema");
      const mod = (await import(pathToFileURL(schemaPath).href)) as { fromSchema?: FromSchema };
      if (typeof mod.fromSchema === "function") return mod.fromSchema;
    }
  } catch {
    // Not resolvable from the project (unusual layout): use the CLI's copy.
  }
  const mod = (await import(fallbackUrl)) as { fromSchema: FromSchema };
  return mod.fromSchema;
}

async function answer(app: ProbedApp, request: ProbeRequest): Promise<unknown> {
  const routes = app.getRoutes();

  if (request.mode === "routes") {
    return { routes: routes.map(describeRoute) };
  }

  if (request.mode === "openapi") {
    // Prefer the document the app itself serves: it carries the title,
    // servers and security schemes passed to openapi({...}).
    const served = routes.find(
      (r) => r.method === "GET" && r.url.endsWith("openapi.json") && !r.url.includes(":") && !r.url.includes("*"),
    );
    let note: string | undefined;
    if (served) {
      const response = await app.inject({ method: "GET", url: served.url });
      if (response.status === 200) {
        try {
          return { source: "served", url: served.url, document: await response.json() };
        } catch {
          note = `GET ${served.url} did not return JSON`;
        }
      } else {
        note = `GET ${served.url} answered ${response.status}`;
      }
    }
    const { generateOpenAPISpec } = (await import(request.generatorUrl)) as {
      generateOpenAPISpec: (routes: ProbedRoute[], options?: object) => unknown;
    };
    // Leave out the plugin's own JSON and UI routes, as the plugin itself does.
    const uiPath = served?.url.replace(/\/openapi\.json$/, "");
    const documented = routes.filter((r) => !served || (r.url !== served.url && r.url !== uiPath));
    return { source: "generated", note, document: generateOpenAPISpec(documented) };
  }

  // validate
  const method = request.method.toUpperCase();
  // Parse the path as every runtime parses a request URL before the app sees
  // it: dot segments resolve (`/users/./me` is `/users/me`), while an aliased
  // `//users/me` stays as it is for the router to refuse.
  const url = new URL(request.path, "http://localhost");
  const pathname = url.pathname;
  const queryString = [url.search.slice(1), request.query].filter(Boolean).join("&");

  const { router, routeOf } = await loadRouter(routes, request.coreUrl);
  let match: ReturnType<ProbeRouter["match"]>;
  try {
    // HEAD falls back to GET, as the app does.
    match = router.match(method, pathname) ?? (method === "HEAD" ? router.match("GET", pathname) : null);
  } catch (error) {
    // Core refuses some paths outright (a malformed percent-escape): 400.
    return { matched: false, valid: false, error: error instanceof Error ? error.message : String(error) };
  }
  const matchedRoute = match === null ? undefined : routeOf.get(match.route.handler);
  if (match === null || matchedRoute === undefined) {
    // The Allow header core would send: a wildcard catch-all (CORS
    // `OPTIONS /*path`) does not make every path "exist".
    const allowed = router.allowedMethods(pathname);
    return {
      matched: false,
      valid: false,
      error:
        allowed.length > 0
          ? `No ${method} route for ${pathname} (it accepts ${allowed.join(", ")})`
          : `No route matches ${pathname}`,
    };
  }
  const best = { route: matchedRoute, params: { ...match.params } };

  const fromSchema = await loadFromSchema(request.schemaUrl);
  const schema = best.route.schema ?? {};
  const inputs: Record<string, unknown> = {
    params: best.params,
    querystring: parseQuery(queryString),
    body: request.body,
  };
  const checked: Record<string, { valid: boolean; issues: Array<{ message: string; path: string }> }> = {};
  for (const part of ["params", "querystring", "body"] as const) {
    if (schema[part] == null) continue;
    if (part === "body" && !request.hasBody) {
      checked.body = {
        valid: false,
        issues: [{ message: "The route declares a body schema but no body was given", path: "" }],
      };
      continue;
    }
    const result = fromSchema(schema[part]).validate(inputs[part]);
    checked[part] = {
      valid: result.success,
      issues: (result.issues ?? []).map((issue) => ({
        message: issue.message,
        path: Array.isArray(issue.path) ? issue.path.join(".") : "",
      })),
    };
  }
  return {
    matched: true,
    route: describeRoute(best.route),
    params: best.params,
    valid: Object.values(checked).every((c) => c.valid),
    checked,
  };
}

async function main(): Promise<void> {
  const entryUrl = process.env.CELSIAN_PROBE_ENTRY;
  const request = JSON.parse(process.env.CELSIAN_PROBE_REQUEST ?? '{"mode":"routes"}') as ProbeRequest;
  if (!entryUrl) throw new Error("CELSIAN_PROBE_ENTRY is not set");

  const mod = (await import(entryUrl)) as { default?: unknown; app?: unknown };
  const exportName = isApp(mod.default) ? "default" : isApp(mod.app) ? "app" : null;
  if (!exportName) {
    console.error(NO_APP_MARKER);
    process.exit(1);
  }
  const app = (exportName === "default" ? mod.default : mod.app) as ProbedApp;
  const result = await answer(app, request);
  console.log(RESULT_MARKER + JSON.stringify({ exportName, result }));
  // The entry may have called serve(app), leaving a listening server that
  // keeps the event loop alive: exit explicitly now that the answer is out.
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
