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
import { NO_APP_MARKER, type OpenAPIResult, type ProbeRequest, RESULT_MARKER, type RouteSummary } from "./protocol.js";

/** The slice of a CelsianApp the probe relies on. Stable since 0.1. */
interface ProbedRoute {
  method: string;
  url: string;
  kind: string;
  schema?: { body?: unknown; querystring?: unknown; params?: unknown; response?: unknown };
  openapi?: { description?: unknown };
}

interface ProbedMatch {
  route: ProbedRoute;
  params: Record<string, string>;
}

interface ProbedApp {
  ready?(): Promise<void>;
  inspectRoute?(method: string, pathname: string): { match: ProbedMatch | null; allowedMethods: string[] };
  getRoutes(): ProbedRoute[];
  getOpenAPIRoutes?(): ProbedRoute[];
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
 * Resolve the project's core directly or through the umbrella package.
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
 * Compatibility path for apps without inspectRoute(). The project router
 * preserves matching rules, but its instance must use default options.
 */
async function loadLegacyInspector(
  routes: ProbedRoute[],
  fallbackUrl: string,
): Promise<NonNullable<ProbedApp["inspectRoute"]>> {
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
  return (method, pathname) => {
    const match = router.match(method, pathname) ?? (method === "HEAD" ? router.match("GET", pathname) : null);
    const route = match && routeOf.get(match.route.handler);
    return {
      match: match && route ? { route, params: match.params } : null,
      allowedMethods: match ? [] : router.allowedMethods(pathname),
    };
  };
}

/** Query string to the record core hands a querystring schema (repeats become arrays). */
function parseQuery(queryString: string): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = Object.create(null);
  for (const [key, value] of new URLSearchParams(queryString)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const existing = query[key];
    if (existing === undefined) query[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else query[key] = [existing, value];
  }
  return query;
}

type FromSchema = (schema: unknown) => {
  validate(input: unknown): { success: boolean; issues?: Array<{ message: string; path?: unknown[] }> };
};

interface ProbeSchema {
  fromSchema: FromSchema;
  coerceToSchema?(input: Record<string, unknown>, schema: unknown): Record<string, unknown>;
}

/**
 * Resolve schema adapters and URL input coercion through the project's core,
 * so the probe uses the same schema library copies as the app.
 */
async function loadSchema(fallbackUrl: string): Promise<ProbeSchema> {
  try {
    const corePath = resolveProjectCore();
    if (corePath !== undefined) {
      const schemaPath = createRequire(corePath).resolve("@celsian/schema");
      const mod = (await import(pathToFileURL(schemaPath).href)) as ProbeSchema;
      if (typeof mod.fromSchema === "function") return mod;
    }
  } catch {
    // Not resolvable from the project (unusual layout): use the CLI's copy.
  }
  return (await import(fallbackUrl)) as ProbeSchema;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Check the document envelope expected from a Celsian OpenAPI endpoint. */
function isOpenAPIDocument(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.openapi === "string" &&
    /^3\.\d+\.\d+$/.test(value.openapi) &&
    isRecord(value.info) &&
    typeof value.info.title === "string" &&
    typeof value.info.version === "string" &&
    isRecord(value.paths) &&
    Object.entries(value.paths).every(
      ([path, item]) => path.startsWith("x-") || (path.startsWith("/") && isRecord(item)),
    )
  );
}

async function readOpenAPI(app: ProbedApp, generatorUrl: string): Promise<OpenAPIResult> {
  const routes = app.getRoutes();
  // Older cores expose only the route table. Keep probing conventional
  // document URLs for those projects, with the same response shape check.
  const candidates = app.getOpenAPIRoutes?.() ?? routes.filter((route) => route.url.endsWith("openapi.json"));
  let note: string | undefined;
  for (const { method, url } of candidates) {
    if (method !== "GET" || /\/[:*]/.test(url)) continue;
    let response: Response;
    try {
      response = await app.inject({ method: "GET", url });
    } catch {
      note ??= `GET ${url} could not be inspected`;
      continue;
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      note ??= `GET ${url} answered ${response.status}`;
      continue;
    }
    try {
      const document: unknown = await response.json();
      if (isOpenAPIDocument(document)) return { source: "served", url, document };
      note ??= `GET ${url} did not return an OpenAPI document`;
    } catch {
      note ??= `GET ${url} did not return JSON`;
    }
  }
  const { generateOpenAPISpec } = (await import(generatorUrl)) as {
    generateOpenAPISpec: (routes: ProbedRoute[]) => unknown;
  };
  return { source: "generated", note, document: generateOpenAPISpec(routes) };
}

async function answer(app: ProbedApp, request: ProbeRequest): Promise<unknown> {
  await app.ready?.();

  if (request.mode === "routes") {
    return { routes: app.getRoutes().map(describeRoute) };
  }

  if (request.mode === "openapi") {
    return readOpenAPI(app, request.generatorUrl);
  }

  // validate
  const method = request.method.toUpperCase();
  // Parse the path as every runtime parses a request URL before the app sees
  // it in inject(). In particular, a leading double slash is part of the path.
  const url = new URL(`http://localhost${request.path}`);
  const pathname = url.pathname;
  const queryString = [url.search.slice(1), request.query].filter(Boolean).join("&");

  const inspect = app.inspectRoute?.bind(app) ?? (await loadLegacyInspector(app.getRoutes(), request.coreUrl));
  let routing: ReturnType<typeof inspect>;
  try {
    routing = inspect(method, pathname);
  } catch (error) {
    return { matched: false, valid: false, error: error instanceof Error ? error.message : String(error) };
  }
  const { match, allowedMethods } = routing;
  if (!match) {
    return {
      matched: false,
      valid: false,
      error:
        allowedMethods.length > 0
          ? `No ${method} route for ${pathname} (it accepts ${allowedMethods.join(", ")})`
          : `No route matches ${pathname}`,
    };
  }

  const { fromSchema, coerceToSchema } = await loadSchema(request.schemaUrl);
  const params = { ...match.params };
  const schema = match.route.schema ?? {};
  const urlInputs = { params: match.params, querystring: parseQuery(queryString) };
  const checked: Record<string, { valid: boolean; issues: Array<{ message: string; path: string }> }> = {};
  for (const part of ["params", "querystring", "body"] as const) {
    if (schema[part] == null) continue;
    const input = part === "body" ? request.body : (coerceToSchema?.(urlInputs[part], schema[part]) ?? urlInputs[part]);
    const result = fromSchema(schema[part]).validate(input);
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
    route: describeRoute(match.route),
    params,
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
    process.stderr.write(`${NO_APP_MARKER}\n`, () => process.exit(1));
    return;
  }
  const app = (exportName === "default" ? mod.default : mod.app) as ProbedApp;
  const result = await answer(app, request);
  // Drain the answer before exiting. stdout is a pipe and a large route
  // table can still be buffered when write() returns. The entry may leave a
  // listening server running, so exit explicitly once the write completes.
  process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify({ exportName, result })}\n`, () => process.exit(0));
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${detail}\n`, () => process.exit(1));
});
