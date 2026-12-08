import { compileRoutes } from "./match.js";
import { isInternalUrl } from "./proxy.js";
import type { CompiledRoute, RouteEntry, UpdateRoutesResult } from "./types.js";

const VALID_HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const MAX_PATTERN_LENGTH = 500;

/**
 * The `Bearer` scheme and the spaces before the token. An auth scheme is
 * case-insensitive (RFC 9110 section 11.1), the same rule `@celsian/jwt` uses.
 */
const BEARER_SCHEME = /^bearer +/i;

const encoder = new TextEncoder();

/**
 * Whether `token` equals `apiKey`, in time that depends on neither their
 * lengths nor their contents: both are hashed to 32 bytes and every byte is
 * compared. Web Crypto, so it runs on Workers and in Node alike.
 */
async function matchesApiKey(token: string, apiKey: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(token)),
    crypto.subtle.digest("SHA-256", encoder.encode(apiKey)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Whether the request carries `Authorization: Bearer <apiKey>`. A bare key
 * without the scheme, another scheme and an empty configured key never match.
 */
export async function isAuthorized(request: Request, apiKey: string): Promise<boolean> {
  const header = request.headers.get("Authorization");
  const scheme = header === null ? null : BEARER_SCHEME.exec(header);
  if (scheme === null || apiKey === "") return false;
  return matchesApiKey((header as string).slice(scheme[0].length), apiKey);
}

/**
 * Validate a single route entry. Returns an error message string or null if valid.
 */
function validateRouteEntry(route: RouteEntry): string | null {
  // pattern must be a string starting with /
  if (typeof route.pattern !== "string") {
    return "Route pattern must be a string";
  }
  if (!route.pattern.startsWith("/")) {
    return `Route pattern must start with "/", got "${route.pattern}"`;
  }
  if (route.pattern.length > MAX_PATTERN_LENGTH) {
    return `Route pattern exceeds maximum length of ${MAX_PATTERN_LENGTH} characters`;
  }

  // methods must be an array of valid HTTP methods
  if (!Array.isArray(route.methods)) {
    return "Route methods must be an array";
  }
  for (const method of route.methods) {
    if (typeof method !== "string" || !VALID_HTTP_METHODS.has(method.toUpperCase())) {
      return `Invalid HTTP method: "${method}". Allowed: ${Array.from(VALID_HTTP_METHODS).join(", ")}`;
    }
  }

  // origin must be a valid URL with http(s) protocol
  if (typeof route.origin !== "string") {
    return "Route origin must be a string";
  }
  let originUrl: URL;
  try {
    originUrl = new URL(route.origin);
  } catch {
    return `Route origin is not a valid URL: "${route.origin}"`;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return `Route origin must use http or https protocol, got "${originUrl.protocol}"`;
  }

  // Reject internal/private origins (SSRF protection)
  if (isInternalUrl(originUrl)) {
    return `Route origin must not be an internal address: "${route.origin}"`;
  }

  // Optional rewrite must be a relative path starting with "/" and not "//"
  if (route.rewrite !== undefined) {
    if (typeof route.rewrite !== "string") {
      return "Route rewrite must be a string";
    }
    if (!route.rewrite.startsWith("/") || route.rewrite.startsWith("//")) {
      return `Route rewrite must start with "/" and not "//", got "${route.rewrite}"`;
    }
  }

  // Optional custom headers must be a plain string map and must not override Host
  if (route.headers !== undefined) {
    if (typeof route.headers !== "object" || route.headers === null || Array.isArray(route.headers)) {
      return "Route headers must be an object";
    }
    for (const [key, value] of Object.entries(route.headers)) {
      if (key.trim().toLowerCase() === "host") {
        return 'Route headers must not set "host"';
      }
      if (typeof value !== "string") {
        return `Route header "${key}" value must be a string`;
      }
    }
  }

  return null;
}

/**
 * Handle a POST to /__routes -- updates the routing table at runtime.
 *
 * Expects JSON body: { routes: RouteEntry[] }
 * Fails closed: returns 503 when `apiKey` is undefined (ROUTER_API_KEY unset),
 * and 401 when `apiKey` is empty or the request does not carry a matching
 * `Authorization: Bearer <apiKey>`. The body is never read before auth passes.
 */
export async function handleUpdateRoutes(
  request: Request,
  _currentRoutes: CompiledRoute[],
  apiKey?: string,
): Promise<{ response: Response; routes?: CompiledRoute[] }> {
  if (apiKey === undefined) {
    return {
      response: Response.json(
        {
          success: false,
          error: "Service Unavailable: ROUTER_API_KEY is not configured",
          routeCount: 0,
        } satisfies UpdateRoutesResult,
        { status: 503 },
      ),
    };
  }

  if (!(await isAuthorized(request, apiKey))) {
    return {
      response: Response.json({ success: false, error: "Unauthorized", routeCount: 0 } satisfies UpdateRoutesResult, {
        status: 401,
      }),
    };
  }

  try {
    const body = (await request.json()) as { routes?: RouteEntry[] };

    if (!body.routes || !Array.isArray(body.routes)) {
      return {
        response: Response.json(
          { success: false, error: "Missing routes array", routeCount: 0 } satisfies UpdateRoutesResult,
          { status: 400 },
        ),
      };
    }

    // Validate each route entry
    for (const route of body.routes) {
      if (!route.pattern || !route.methods || !route.origin) {
        return {
          response: Response.json(
            {
              success: false,
              error: "Each route must have pattern, methods, and origin",
              routeCount: 0,
            } satisfies UpdateRoutesResult,
            { status: 400 },
          ),
        };
      }

      const validationError = validateRouteEntry(route);
      if (validationError) {
        return {
          response: Response.json(
            {
              success: false,
              error: validationError,
              routeCount: 0,
            } satisfies UpdateRoutesResult,
            { status: 400 },
          ),
        };
      }
    }

    const compiled = compileRoutes(body.routes);

    return {
      response: Response.json({ success: true, routeCount: compiled.length } satisfies UpdateRoutesResult),
      routes: compiled,
    };
  } catch {
    return {
      response: Response.json(
        { success: false, error: "Invalid JSON body", routeCount: 0 } satisfies UpdateRoutesResult,
        { status: 400 },
      ),
    };
  }
}
