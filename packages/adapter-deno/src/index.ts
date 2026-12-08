// @celsian/adapter-deno, Deno.serve adapter for CelsianJS
//
// Deno.serve uses Web Standard Request/Response natively, so this adapter is thin:
// it wraps app.handle(request) and returns a Deno.serve-compatible handler.

import { type CelsianApp, CelsianError, setRemoteAddress } from "@celsian/core";

/** Options for the Deno adapter. */
export interface DenoAdapterOptions {
  /** Port to listen on (default: 3000 or PORT env var) */
  port?: number;
  /** Hostname to bind to (default: '0.0.0.0') */
  hostname?: string;
  /** AbortSignal to gracefully shut down the server */
  signal?: AbortSignal;
  /** Callback when the server starts listening */
  onListen?: (info: { port: number; hostname: string }) => void;
}

/**
 * The second argument Deno.serve passes a handler (subset of `Deno.ServeHandlerInfo`).
 */
export interface DenoServeHandlerInfo {
  remoteAddr?: { hostname?: string; port?: number; transport?: string };
}

/**
 * Deno.serve handler shape, accepts a Request and returns a Response.
 */
export type DenoFetchHandler = (request: Request, info?: DenoServeHandlerInfo) => Response | Promise<Response>;

/**
 * Minimal handle returned by `Deno.serve()` (subset of `Deno.HttpServer`).
 */
export interface DenoHttpServer {
  readonly addr?: { hostname: string; port: number; transport?: string };
  readonly finished: Promise<void>;
  shutdown(): Promise<void>;
  ref?(): void;
  unref?(): void;
}

/**
 * Deno.serve options shape (subset of Deno's types, avoids depending on deno-types).
 */
export interface DenoServeOptions {
  port?: number;
  hostname?: string;
  signal?: AbortSignal;
  onListen?: (info: { port: number; hostname: string }) => void;
}

/**
 * Create a Deno.serve-compatible handler from a CelsianJS app.
 *
 * @example
 * ```ts
 * import { createApp } from "@celsian/core";
 * import { createDenoHandler } from "@celsian/adapter-deno";
 *
 * const app = createApp();
 * app.get("/hello", () => ({ message: "world" }));
 * await app.ready();
 *
 * Deno.serve({ port: 3000 }, createDenoHandler(app));
 * ```
 */
export function createDenoHandler(app: CelsianApp): DenoFetchHandler {
  return async (request: Request, info?: DenoServeHandlerInfo): Promise<Response> => {
    try {
      // Deno reports the peer per request; recorded here it becomes `request.ip`.
      return await app.handle(setRemoteAddress(request, info?.remoteAddr?.hostname));
    } catch (error) {
      console.error("[celsian] Unhandled error in Deno handler:", error);
      return new Response(
        JSON.stringify({ error: "Internal Server Error", statusCode: 500, code: "INTERNAL_SERVER_ERROR" }),
        {
          status: 500,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    }
  };
}

/**
 * Start a Deno.serve server with a CelsianJS app.
 * Convenience wrapper that calls Deno.serve() directly.
 *
 * @example
 * ```ts
 * import { createApp } from "@celsian/core";
 * import { serveDeno } from "@celsian/adapter-deno";
 *
 * const app = createApp();
 * app.get("/hello", () => ({ message: "world" }));
 * await app.ready();
 *
 * serveDeno(app, { port: 3000 });
 * ```
 */
export function serveDeno(app: CelsianApp, options: DenoAdapterOptions = {}): DenoHttpServer {
  // Read PORT via globalThis so the file type-checks under both Deno (no Node types)
  // and Node (`tsc`), without a bare `process` identifier.
  const proc = (globalThis as Record<string, unknown>).process as
    | { env?: Record<string, string | undefined> }
    | undefined;
  const rawPort = proc?.env?.PORT;
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : 3000;
  const fallbackPort = Number.isNaN(parsedPort) || parsedPort < 0 || parsedPort > 65535 ? 3000 : parsedPort;
  const port = options.port ?? fallbackPort;
  const hostname = options.hostname ?? "0.0.0.0";

  const handler = createDenoHandler(app);

  // Call Deno.serve, we use globalThis to avoid needing Deno types at compile time
  const Deno = (globalThis as Record<string, unknown>).Deno as
    | {
        serve: (opts: DenoServeOptions, handler: DenoFetchHandler) => DenoHttpServer;
      }
    | undefined;

  if (!Deno?.serve) {
    throw new CelsianError(
      "Deno.serve is not available. @celsian/adapter-deno requires the Deno runtime, " +
        "on Node.js use serve() from @celsian/core (or @celsian/adapter-node), and on Bun use @celsian/adapter-bun.",
    );
  }

  return Deno.serve(
    {
      port,
      hostname,
      signal: options.signal,
      onListen:
        options.onListen ??
        ((info) => {
          console.log(`[celsian] Server running at http://${info.hostname}:${info.port}`);
        }),
    },
    handler,
  );
}

export default createDenoHandler;
