// @celsian/core -- CORS plugin

import { CelsianError } from "../errors.js";
import type { HookHandler, PluginFunction, RouteHandler } from "../types.js";

export interface CORSOptions {
  origin?: string | string[] | ((origin: string) => boolean);
  methods?: string[];
  allowedHeaders?: string[];
  exposedHeaders?: string[];
  credentials?: boolean;
  maxAge?: number;
}

const DEFAULTS: Required<CORSOptions> = {
  origin: "*",
  methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
  allowedHeaders: [],
  exposedHeaders: [],
  credentials: false,
  maxAge: 0,
};

function isOriginAllowed(requestOrigin: string, option: CORSOptions["origin"]): boolean {
  if (option === "*") return true;
  if (typeof option === "string") return requestOrigin === option;
  if (Array.isArray(option)) return option.includes(requestOrigin);
  if (typeof option === "function") return option(requestOrigin);
  return false;
}

/** The `Access-Control-Allow-Origin` value. `*` never meets credentials: cors() refuses that pair. */
function resolveOriginHeader(origin: string, opts: Required<CORSOptions>): string {
  if (!isOriginAllowed(origin, opts.origin)) return "";
  return opts.origin === "*" ? "*" : origin;
}

/** Append "Origin" to an existing Vary header value (no duplicates). */
function appendVaryOrigin(existing: string | undefined): string {
  if (!existing) return "Origin";
  const parts = existing.split(",").map((v) => v.trim().toLowerCase());
  if (parts.includes("origin") || parts.includes("*")) return existing;
  return `${existing}, Origin`;
}

export function cors(options: CORSOptions = {}): PluginFunction {
  const opts = { ...DEFAULTS, ...options };

  // When the allowed origin is reflected (string/array/function) rather than the
  // literal "*", responses differ per Origin -- caches MUST be told via Vary: Origin
  // or a CDN can serve one origin's CORS headers to another (cache poisoning).
  const varyByOrigin = opts.origin !== "*";

  if (opts.origin === "*" && opts.credentials) {
    throw new CelsianError(
      'CORS misconfiguration: origin "*" with credentials:true is forbidden by browsers. ' +
        "Set a specific origin (e.g., 'http://localhost:3000') when credentials are enabled.",
    );
  }

  return function corsPlugin(app) {
    const preflight: RouteHandler = (request) => {
      const origin = request.headers.get("origin") ?? "";
      const allowOrigin = resolveOriginHeader(origin, opts);

      // Don't leak CORS headers to disallowed origins
      if (!allowOrigin) {
        return new Response(null, {
          status: 204,
          headers: varyByOrigin ? { vary: "Origin" } : undefined,
        });
      }

      const headers: Record<string, string> = {};
      if (varyByOrigin) headers.vary = "Origin";
      headers["access-control-allow-origin"] = allowOrigin;
      headers["access-control-allow-methods"] = opts.methods.join(", ");

      if (opts.allowedHeaders.length > 0) {
        headers["access-control-allow-headers"] = opts.allowedHeaders.join(", ");
      } else {
        // The response depends on this field even when the request omits it.
        headers.vary = varyByOrigin ? "Origin, Access-Control-Request-Headers" : "Access-Control-Request-Headers";
        const requestedHeaders = request.headers.get("access-control-request-headers");
        if (requestedHeaders) {
          headers["access-control-allow-headers"] = requestedHeaders;
        }
      }

      // Access-Control-Allow-Credentials comes from the onSend hook below,
      // which runs for this response as for every other.

      if (opts.maxAge > 0) {
        headers["access-control-max-age"] = String(opts.maxAge);
      }

      return new Response(null, { status: 204, headers });
    };
    // `/*path` needs at least one segment, so `/` gets its own route. An app
    // that registered its own `OPTIONS /` first keeps it.
    // The router allows one wildcard name per position, so reuse the app's own
    // root wildcard name (an SPA fallback on `/*`, say) when it has one.
    const rootWildcard = app.getRoutes().find((route) => /^\/\*[^/]*$/.test(route.url))?.url ?? "/*path";
    // Framework plumbing, not part of the app's API, so OpenAPI leaves it out.
    app.route({ method: "OPTIONS", url: rootWildcard, handler: preflight, openapi: { hidden: true } });
    if (!app.getRoutes().some((route) => route.method === "OPTIONS" && route.url === "/")) {
      app.route({ method: "OPTIONS", url: "/", handler: preflight, openapi: { hidden: true } });
    }

    // Actual request CORS headers
    const sendHook: HookHandler = (request, reply) => {
      const origin = request.headers.get("origin") ?? "";
      const allowOrigin = resolveOriginHeader(origin, opts);

      // Response varies by Origin even when this particular origin is rejected
      // (a different origin would get CORS headers) -- always mark it for caches.
      if (varyByOrigin) {
        reply.header("vary", appendVaryOrigin(reply.headers.vary));
      }

      // Don't set any CORS headers for disallowed origins
      if (!allowOrigin) return;

      reply.header("access-control-allow-origin", allowOrigin);

      if (opts.credentials) {
        reply.header("access-control-allow-credentials", "true");
      }

      if (opts.exposedHeaders.length > 0) {
        reply.header("access-control-expose-headers", opts.exposedHeaders.join(", "));
      }
    };
    app.addHook("onSend", sendHook);
  };
}
