// @celsian/core, Built-in server (Node.js / Bun / Deno runtime detection)

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { CelsianApp } from "./app.js";
import { isProduction } from "./env.js";
import { HttpError } from "./errors.js";
import { getFastPayload, peekHeaders } from "./fast-response.js";
import { decodedRangeError, hasDecodedFetchBody, removeEncodedMetadata } from "./fetch-representation.js";
import {
  createNodeRequest,
  finishNodeRequest,
  iterableBody,
  type NodeRequest,
  nodeTargetUrl,
  normalizedOrigin,
} from "./node-request.js";
import { setRemoteAddress } from "./request.js";
import { claimSSEBody } from "./sse.js";
import { authorizeWSUpgrade, type WSAllowedOrigins, WSConnectionLimiter } from "./websocket.js";

/** The members of a `ws` WebSocket that serveNode() uses. */
interface NodeWebSocket {
  readonly readyState: number;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  once(event: "close", listener: () => void): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "message", listener: (data: Buffer | ArrayBuffer | Buffer[]) => void): void;
}

/** The members of a `ws` WebSocketServer that serveNode() uses. */
interface NodeWebSocketServer {
  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer, done: (ws: NodeWebSocket) => void): void;
}

type NodeWebSocketServerClass = new (options: Record<string, unknown>) => NodeWebSocketServer;

/** The parts of Bun's and Deno's globals that serve() uses; neither is typed in this package. */
interface RuntimeGlobals {
  Bun?: {
    serve(options: { port: number; hostname: string; fetch: CelsianApp["fetch"] }): {
      port: number;
      stop(closeActiveConnections?: boolean): Promise<void> | void;
    };
  };
  Deno?: {
    addSignalListener?(signal: "SIGTERM" | "SIGINT", handler: () => void): void;
    removeSignalListener?(signal: "SIGTERM" | "SIGINT", handler: () => void): void;
    serve(
      options: { port: number; hostname: string; signal: AbortSignal; onListen(): void },
      handler: CelsianApp["fetch"],
    ): { addr: { port: number; hostname: string }; finished: Promise<void> };
  };
}

const runtimeGlobals = globalThis as typeof globalThis & RuntimeGlobals;
const DEFAULT_SHUTDOWN_TIMEOUT = 10_000;

function readEnv(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) || parsed < 0 || parsed > 65535 ? fallback : parsed;
}

/** Options for `serve()` -- port, host, static files, graceful shutdown. */
export interface ServeOptions {
  port?: number;
  host?: string;
  staticDir?: string;
  signal?: AbortSignal;
  onReady?: (info: { port: number; host: string }) => void;
  /** Node/Bun connection drain timeout in ms (default: 10_000). Set 0 to skip the drain. */
  shutdownTimeout?: number;
  /** Cleanup hook called during graceful shutdown */
  onShutdown?: () => Promise<void> | void;
  /** Authenticate WebSocket upgrade requests. Return false or throw to reject. */
  onUpgrade?: (request: Request, pathname: string) => boolean | Promise<boolean>;
  /**
   * Origins permitted to open a WebSocket. Accepts an origin, a list, `"*"`, or a
   * predicate. Default: same-origin only (the handshake's `Origin` must match `Host`).
   * WebSocket handshakes bypass CORS, so this is the CSWSH defence.
   */
  allowedOrigins?: WSAllowedOrigins;
  /**
   * Permit WebSocket handshakes with no `Origin` header (non-browser clients).
   * Default: `false`.
   */
  allowMissingOrigin?: boolean;
  /** Skip the app's root `onRequest` hooks on WebSocket handshakes. Default: `false` (hooks run). */
  skipUpgradeHooks?: boolean;
  /** Max WebSocket message size in bytes (default: 1 MiB; `ws` itself defaults to 100 MB). */
  maxPayload?: number;
  /** Max concurrent WebSocket connections per client IP (default: 64; 0 disables). */
  maxConnectionsPerIP?: number;
  /**
   * Install `unhandledRejection` / `uncaughtException` handlers that log through
   * the app logger and shut down gracefully. Default: `true`. Set `false` to
   * keep Node's default behaviour or install your own.
   */
  handleFatalErrors?: boolean;
  /**
   * Node-only: socket-level timeout for receiving the entire request, in ms
   * (`http.Server.requestTimeout`). Slowloris protection. Default: 60_000. Set 0 to disable.
   */
  requestTimeout?: number;
  /**
   * Node-only: socket-level timeout for receiving the complete request headers, in ms
   * (`http.Server.headersTimeout`). Slowloris protection. Default: 30_000. Set 0 to disable.
   */
  headersTimeout?: number;
}

/** Handle returned by `serve()` for programmatic shutdown. */
export interface ServeResult {
  close: () => Promise<void>;
}

/**
 * Start the HTTP server with automatic runtime detection (Node.js, Bun, Deno).
 * Starts the task worker and cron scheduler, registers graceful shutdown handlers.
 *
 * @example
 * ```ts
 * const { close } = await serve(app, { port: 3000 });
 * ```
 */
export async function serve(app: CelsianApp, options: ServeOptions = {}): Promise<ServeResult> {
  // Wait for all plugins to load
  await app.ready();

  // Load config file if present (options override config)
  let configPort = 3000;
  // Same default policy as loadConfig's defaultHost(): HOST env, then 0.0.0.0 in
  // production / the 127.0.0.1 loopback ADDRESS in dev. See defaultHost() for why
  // it is not the name "localhost".
  const envHost = readEnv("HOST");
  let configHost = envHost || (isProduction() ? "0.0.0.0" : "127.0.0.1");
  if (typeof process !== "undefined") {
    try {
      const { loadConfig } = await import("./config.js");
      const config = await loadConfig();
      configPort = config.server?.port ?? configPort;
      configHost = config.server?.host ?? configHost;
    } catch (err) {
      // A genuinely broken celsian.config.* (syntax/runtime error, or a missing
      // import it depends on) must surface, silently binding defaults hides the
      // user's settings. loadConfig only throws ConfigLoadError for real failures;
      // an absent config file returns defaults without throwing.
      const { ConfigLoadError } = await import("./config.js");
      if (err instanceof ConfigLoadError) throw err;
      // Any other unexpected failure (e.g. importing config.js itself): keep defaults.
    }
  }

  // Precedence (matches PORT): explicit option > env var > config file/default
  const port = options.port ?? parsePort(readEnv("PORT"), configPort);
  const host = options.host ?? (envHost || configHost);

  // Bun runtime detection
  const { Bun, Deno } = runtimeGlobals;
  if (typeof Bun !== "undefined") {
    return serveBun(app, Bun, port, host, options);
  }

  // Deno runtime detection
  if (typeof Deno !== "undefined") {
    return serveDeno(app, Deno, port, host, options);
  }

  // Default: Node.js
  return serveNode(app, port, host, options);
}

/**
 * True when the app has a real structured (JSON) logger.
 *
 * Uses the public `app.hasStructuredLogger()` accessor. An app-like object that
 * does not implement it keeps the human-readable console line.
 */
function hasStructuredLogger(app: CelsianApp): boolean {
  return typeof app.hasStructuredLogger === "function" && app.hasStructuredLogger();
}

/**
 * Print the startup/notice line to stdout only when the structured logger is off.
 * With `logger: true` this would otherwise inject a non-JSON line into a JSON stream.
 */
function announce(app: CelsianApp, message: string, level: "log" | "warn" = "log"): void {
  if (hasStructuredLogger(app)) return;
  if (level === "warn") console.warn(message);
  else console.log(message);
}

/**
 * A `listen()` failure that has already been put into plain language.
 *
 * The original Node error is kept as `cause` for debugging; the message is
 * what a developer reads. Marked as its own type so the fatal handler can
 * print the guidance on its own, without the "unhandledRejection" framing and
 * a Node-internal stack that make a busy port look like a framework crash.
 */
export class ServeListenError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = "ServeListenError";
  }
}

/**
 * Translate the handful of `listen()` failures a developer actually causes.
 *
 * A taken port is the single most common thing that happens on `npm run dev`,
 * and Node reports it as "listen EADDRINUSE: address already in use ::1:3000"
 * with a stack through `node:net`, which says nothing about what to do next.
 * Anything unrecognised is passed through untouched rather than being
 * paraphrased into something less accurate.
 */
function explainListenError(error: unknown, host: string, port: number): unknown {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const where = `${host.includes(":") ? `[${host}]` : host}:${port}`;

  if (code === "EADDRINUSE") {
    // Suggest a concrete free-looking port rather than a literal, so the hint
    // never reads "port 3001 is in use, try PORT=3001".
    const suggestion = port + 1;
    return new ServeListenError(
      `Port ${port} is already in use (tried to bind ${where}). Stop whatever is using it, or pick another port with PORT=${suggestion} (or serve(app, { port: ${suggestion} })).`,
      error,
    );
  }
  if (code === "EACCES") {
    return new ServeListenError(
      `Port ${port} needs elevated privileges (tried to bind ${where}). Ports below 1024 are restricted, so use PORT=3000 in development and put a proxy in front in production.`,
      error,
    );
  }
  if (code === "EADDRNOTAVAIL") {
    return new ServeListenError(
      `Host ${host} is not an address on this machine (tried to bind ${where}). Set HOST to an address this machine owns, or to 0.0.0.0 for every interface.`,
      error,
    );
  }
  return error;
}

/**
 * Install `unhandledRejection` / `uncaughtException` handlers.
 *
 * Node's default on an unhandled rejection is to crash immediately, dropping
 * in-flight requests. These handlers log the failure with full context, drain,
 * and then exit non-zero, they never swallow the error, because a silently
 * swallowed rejection leaves the process in an unknown state.
 */
function installFatalErrorHandlers(app: CelsianApp, options: ServeOptions, shutdown: () => Promise<void>): () => void {
  const noop = () => {};
  if (options.handleFatalErrors === false) return noop;
  // Deno without the Node compatibility layer has no process.on.
  if (typeof process === "undefined" || typeof process.on !== "function") return noop;

  let handling = false;
  const fatal = (kind: "unhandledRejection" | "uncaughtException", error: unknown) => {
    if (handling) return;
    handling = true;

    const err = error instanceof Error ? error : new Error(String(error));
    // Keep the developer guidance when a running server sees a listen error
    // from an unhandled rejection elsewhere in the process.
    const explained = err instanceof ServeListenError;
    app.log.fatal(explained ? err.message : `${kind}, shutting down`, {
      type: kind,
      error: err.message,
      stack: err.stack,
    });
    // Always surface to stderr: a fatal must never be invisible, even with a noop logger.
    if (explained) console.error(`[celsian] ${err.message}`);
    else console.error(`[celsian] ${kind}, shutting down:`, err);

    void shutdown()
      .catch((shutdownErr) => {
        console.error("[celsian] error during fatal shutdown:", shutdownErr);
      })
      .finally(() => {
        process.exitCode = 1;
        process.exit(1);
      });
  };

  const onRejection = (reason: unknown) => fatal("unhandledRejection", reason);
  const onException = (error: unknown) => fatal("uncaughtException", error);
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);

  // Returned so shutdown can detach them, long-lived test processes (and any
  // caller that starts several servers) would otherwise accumulate listeners.
  return () => {
    process.removeListener("unhandledRejection", onRejection);
    process.removeListener("uncaughtException", onException);
  };
}

/** Register SIGTERM/SIGINT shutdown listeners; returns a disposer that detaches them. */
function installSignalHandlers(handleShutdown: () => void): () => void {
  if (typeof process === "undefined" || typeof process.on !== "function") return () => {};
  const onSignal = () => handleShutdown();
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  return () => {
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
  };
}

async function teardownApp(app: CelsianApp, options: ServeOptions): Promise<void> {
  try {
    await app.stopWorker();
  } finally {
    app.stopCron();
  }
  await options.onShutdown?.();
}

async function finishesBeforeTimeout(completion: Promise<void>, timeout: number): Promise<boolean> {
  if (timeout === Infinity) {
    await completion;
    return true;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      completion.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(resolve, timeout, false);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Activate app resources only after the runtime has successfully bound a listener. */
async function activateServer(
  app: CelsianApp,
  options: ServeOptions,
  shutdownServer: (teardown: () => Promise<void>) => Promise<void>,
  ready: () => void,
  installSignals = installSignalHandlers,
): Promise<ServeResult> {
  let shutdown: Promise<void> | undefined;
  const close = () => {
    shutdown ??= Promise.resolve()
      .then(async () => {
        try {
          app.log.info("shutting down gracefully");
        } finally {
          await shutdownServer(() => teardownApp(app, options));
        }
      })
      .finally(() => {
        options.signal?.removeEventListener("abort", onSignal);
        detachFatal();
        detachSignals();
      });
    return shutdown;
  };
  const onSignal = () => {
    void close().catch((error) => {
      console.error("[celsian] error during shutdown:", error);
      if (typeof process !== "undefined") process.exitCode = 1;
    });
  };
  const detachSignals = installSignals(onSignal);
  const detachFatal = installFatalErrorHandlers(app, options, close);
  options.signal?.addEventListener("abort", onSignal, { once: true });

  try {
    if (options.signal?.aborted) {
      await close();
    } else {
      app.startWorker();
      app.startCron();
      ready();
    }
    return { close };
  } catch (error) {
    await close().catch(() => {
      // Preserve the original startup error.
    });
    throw error;
  }
}

async function serveNode(app: CelsianApp, port: number, host: string, options: ServeOptions): Promise<ServeResult> {
  const http = await import("node:http");
  const { nodeRequestUrl, serveStaticFile, writeFallbackError } = await import("./node-http.js");

  let inFlight = 0;
  let shuttingDown = false;
  const shutdownTimeout = options.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;
  const sockets = new Set<Socket>();
  const webSockets = new Set<{
    close: (code?: number, reason?: string) => void;
    terminate?: () => void;
    readyState?: number;
  }>();
  const pendingUpgradeSockets = new Set<Socket>();

  // Cache the listener authority; update the actual address after binding port 0.
  let baseUrl = normalizedOrigin(`http://${host.includes(":") ? `[${host}]` : host}:${port}`);
  const staticDir = options.staticDir || undefined;

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (shuttingDown) {
      res.statusCode = 503;
      res.end("Service Unavailable");
      return;
    }

    inFlight++;
    let webRequest: (NodeRequest & Request) | undefined;

    try {
      const requestUrl = nodeRequestUrl(req.url ?? "/", baseUrl);
      // Static files, only parse URL when staticDir is configured
      if (staticDir !== undefined && (await serveStaticFile(res, staticDir, requestUrl))) return;

      // A Web Request whose real undici Request, body stream and abort signal
      // are built only if the app uses them (see NodeRequest).
      try {
        webRequest = createNodeRequest(
          req,
          typeof requestUrl === "string" ? nodeTargetUrl(requestUrl, baseUrl.length) : requestUrl,
        );
      } catch {
        throw new HttpError(400, "Bad Request");
      }

      const response = await app.handle(webRequest);
      await writeWebResponse(res, response);
    } catch (error) {
      if (!res.destroyed) {
        const badRequest = error instanceof HttpError && error.statusCode === 400;
        if (!badRequest) console.error("[celsian] Unhandled error:", error);
        if (res.headersSent) res.destroy();
        else {
          try {
            writeFallbackError(res, badRequest);
          } catch {
            res.destroy();
          }
        }
      }
    } finally {
      if (webRequest !== undefined) finishNodeRequest(webRequest);
      inFlight--;
    }
  });

  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  // Graceful shutdown
  const stopServer = async () => {
    shuttingDown = true;

    // Stop accepting new connections. The callback fires only after Node has
    // closed every tracked HTTP connection, including responses still flushing
    // to slow clients after the Celsian handler has returned.
    let serverClosed = false;
    const serverClosedPromise = new Promise<void>((resolve) => {
      server.close(() => {
        serverClosed = true;
        resolve();
      });
    });
    server.closeIdleConnections?.();

    for (const ws of webSockets) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        webSockets.delete(ws);
      }
    }

    // Wait until the actual graceful deadline for HTTP sockets, in-flight
    // handlers, and upgraded WebSockets to drain. A handler can finish before
    // Node has flushed its response to the client, so `inFlight === 0` alone is
    // not proof that it is safe to destroy the socket.
    const deadline = Date.now() + shutdownTimeout;
    while (
      (inFlight > 0 || webSockets.size > 0 || pendingUpgradeSockets.size > 0 || sockets.size > 0 || !serverClosed) &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 10));
    }

    if (inFlight > 0 || webSockets.size > 0 || pendingUpgradeSockets.size > 0 || sockets.size > 0 || !serverClosed) {
      for (const ws of webSockets) {
        try {
          ws.terminate?.();
        } catch {
          // Socket may already be closing.
        }
      }
      for (const socket of sockets) {
        socket.destroy();
      }
      await finishesBeforeTimeout(serverClosedPromise, 50);
    }
  };

  // WebSocket upgrade handling (requires the optional peer dependency 'ws')
  if (app.wsRegistry.hasAnyHandlers()) {
    try {
      // Resolve the specifier indirectly so bundlers (esbuild/Vite/webpack) do
      // not follow it. `ws` is an OPTIONAL peer dependency resolved at runtime
      // on Node; a literal import() would drag its node: builtins into edge
      // bundles of @celsian/core that never serve WebSockets.
      const wsSpecifier = "ws";
      const wsMod = (await import(/* @vite-ignore */ /* webpackIgnore: true */ wsSpecifier)) as {
        WebSocketServer?: NodeWebSocketServerClass;
        default?: { WebSocketServer?: NodeWebSocketServerClass };
      };
      const { createWSConnection } = await import("./websocket.js");
      const { buildRequest, resolveClientIp, resolveEffectiveUrl } = await import("./request.js");
      const WSS = wsMod.WebSocketServer ?? wsMod.default?.WebSocketServer;
      // Reported by the catch below, as `new undefined(...)` was before.
      if (WSS === undefined) throw new TypeError("ws has no WebSocketServer export");
      // `ws` defaults maxPayload to 100 MB, far too generous for a default.
      const wss = new WSS({ noServer: true, maxPayload: options.maxPayload ?? 1024 * 1024 });
      const limiter = new WSConnectionLimiter(options.maxConnectionsPerIP ?? 64);

      server.on("upgrade", async (req: IncomingMessage, socket: Socket, head: Buffer) => {
        if (shuttingDown) {
          socket.destroy();
          return;
        }
        pendingUpgradeSockets.add(socket);
        let upgraded = false;
        try {
          const requestUrl = nodeRequestUrl(req.url ?? "/", baseUrl);
          const url = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
          const pathname = url.pathname;
          const handler = app.wsRegistry.getHandler(pathname);

          if (!handler) {
            socket.destroy();
            return;
          }

          // Gate the handshake: Origin allow-list, onUpgrade callback, then the
          // app's root onRequest hooks (auth guards, rate limiters). WebSocket
          // handshakes are exempt from CORS, so without this a cross-site page can
          // open an authenticated socket with the victim's cookies.
          let webReq: Request;
          try {
            webReq = nodeToWebRequest(req, url);
            if (typeof requestUrl !== "string") webReq.headers.set("host", url.host);
          } catch {
            throw new HttpError(400, "Bad Request");
          }
          const decision = await authorizeWSUpgrade(app, webReq, pathname, {
            allowedOrigins: options.allowedOrigins,
            allowMissingOrigin: options.allowMissingOrigin,
            onUpgrade: options.onUpgrade,
            runRequestHooks: options.skipUpgradeHooks !== true,
          });

          if (shuttingDown || socket.destroyed) {
            socket.destroy();
            return;
          }

          if (!decision.allowed) {
            app.log.warn("WebSocket upgrade rejected", {
              path: pathname,
              status: decision.status,
              reason: decision.reason,
            });
            socket.write(`HTTP/1.1 ${decision.status} ${decision.status === 403 ? "Forbidden" : "Rejected"}\r\n\r\n`);
            socket.destroy();
            return;
          }

          const clientIp: string = req.socket?.remoteAddress ?? "unknown";
          if (!limiter.acquire(clientIp)) {
            app.log.warn("WebSocket upgrade rejected: per-IP connection cap reached", { path: pathname, ip: clientIp });
            socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
            socket.destroy();
            return;
          }
          let released = false;
          const releaseSlot = () => {
            if (released) return;
            released = true;
            limiter.release(clientIp);
          };
          socket.once("close", releaseSlot);

          wss.handleUpgrade(req, socket, head, (ws) => {
            upgraded = true;
            webSockets.add(ws);
            ws.once("close", () => webSockets.delete(ws));
            const conn = createWSConnection({
              send: (data: string | ArrayBuffer) => ws.send(data),
              close: (code?: number, reason?: string) => ws.close(code, reason),
            });

            app.wsRegistry.addConnection(pathname, conn);
            ws.on("close", (code: number, reason: Buffer) => {
              app.wsRegistry.removeConnection(pathname, conn);
              releaseSlot();
              handler.close?.(conn, code, reason.toString());
            });

            // Build a CelsianRequest for the upgrade (reuses the gated Request).
            //
            // `url` above is composed from the address the server BOUND to, which
            // is `0.0.0.0` in production, so handing it straight to the handler
            // meant a WebSocket handler saw `http://0.0.0.0:3000/chat` instead of
            // the host the client addressed. That breaks any handler that routes
            // on host (multi-tenant apps especially). The upgrade GATE already
            // resolves this itself, so this was never an auth bypass, only a
            // wrong value delivered to application code.
            const effectiveUrl = new URL(resolveEffectiveUrl(webReq.url, webReq.headers, app.getForwardedTrust()));
            const celsianReq = buildRequest(webReq, effectiveUrl, {});
            celsianReq.ip = resolveClientIp(webReq, app.getForwardedTrust().clientIp);

            ws.on("error", (err: Error) => {
              app.log.error("WebSocket error", { path: pathname, connId: conn.id, error: err.message });
            });

            ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
              const msg = Buffer.isBuffer(data) ? data.toString() : data;
              handler.message?.(conn, msg as string | ArrayBuffer);
            });

            handler.open?.(conn, celsianReq);
          });
        } catch (error) {
          if (!socket.destroyed) {
            if (upgraded) {
              socket.destroy();
              return;
            }
            try {
              const status =
                error instanceof HttpError && error.statusCode === 400
                  ? "400 Bad Request"
                  : "500 Internal Server Error";
              socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
            } catch {
              socket.destroy();
            }
          }
        } finally {
          requestSignalCleanup.get(req)?.();
          pendingUpgradeSockets.delete(socket);
        }
      });

      app.log.info("WebSocket upgrade handler enabled");
    } catch {
      // 'ws' package not installed, WebSocket routes would silently 404 otherwise.
      // It is declared as an OPTIONAL peer dependency of @celsian/core so the
      // requirement is discoverable without adding a runtime dep to core.
      console.warn(
        "[celsian] WebSocket routes are registered but the optional peer dependency 'ws' is not installed, " +
          "WebSocket upgrades are disabled on Node.js. Install it with one of:\n" +
          "  npm install ws\n" +
          "  pnpm add ws\n" +
          "  yarn add ws",
      );
    }
  }

  // Slowloris posture: cap how long a client may take to send headers / the full request.
  // 0 disables the corresponding timeout (Node semantics).
  server.requestTimeout = options.requestTimeout ?? 60_000;
  server.headersTimeout = options.headersTimeout ?? 30_000;

  // Resolve only after the server is actually listening (avoids ECONNREFUSED race),
  // and report the REAL bound address/port (port 0 → OS-assigned).
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
  } catch (err) {
    throw explainListenError(err, host, port);
  }

  const addr = server.address();
  const boundAddress = addr !== null && typeof addr === "object" ? addr.address : host;
  const boundPort = addr !== null && typeof addr === "object" ? addr.port : port;
  const boundFamily = addr !== null && typeof addr === "object" ? addr.family : "";
  const displayHost = boundAddress.includes(":") ? `[${boundAddress}]` : boundAddress;
  baseUrl = normalizedOrigin(`http://${displayHost}:${boundPort}`);
  // When binding a hostname (e.g. "localhost"), show which family it resolved to.
  const familyNote =
    host !== boundAddress && boundFamily ? ` ("${host}" resolved to ${boundFamily} ${boundAddress})` : "";

  const ready = () => {
    app.log.info(`Server running at http://${displayHost}:${boundPort}${familyNote}`);
    // Only echo the human-readable line when there is no structured logger, so a
    // JSON log stream never gets a stray plain-text line on boot.
    announce(app, `[celsian] Server running at http://${displayHost}:${boundPort}${familyNote}`);

    // Loopback binds are unreachable from outside a container, almost always a
    // misconfiguration in production (Docker/Fly/Railway health checks fail).
    const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
    if (isProduction() && (LOOPBACK.has(boundAddress) || LOOPBACK.has(host))) {
      const note =
        `[celsian] note: production server is bound to loopback (${boundAddress}), ` +
        "it will be unreachable from outside this machine/container. Set HOST=0.0.0.0 (or serve({ host: '0.0.0.0' })) to accept external traffic.";
      app.log.warn(note);
      announce(app, note, "warn");
    }

    options.onReady?.({ port: boundPort, host: boundAddress });
  };
  return activateServer(app, options, (teardown) => stopServer().finally(teardown), ready);
}

function serveBun(
  app: CelsianApp,
  bun: NonNullable<RuntimeGlobals["Bun"]>,
  port: number,
  host: string,
  options: ServeOptions,
): Promise<ServeResult> {
  warnWSUnsupported(app, "Bun");
  const server = bun.serve({ port, hostname: host, fetch: app.fetch });
  const shutdownTimeout = options.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;
  const stopServer = async () => {
    if (shutdownTimeout > 0 && (await finishesBeforeTimeout(Promise.resolve(server.stop()), shutdownTimeout))) return;
    await server.stop(true);
  };

  return activateServer(
    app,
    options,
    async (teardown) => {
      // Stop listening first. App cleanup can unblock a pending handler, and
      // the connection deadline must still apply while cleanup is running.
      const [transport, cleanup] = await Promise.allSettled([stopServer(), teardown()]);
      if (cleanup.status === "rejected") throw cleanup.reason;
      if (transport.status === "rejected") throw transport.reason;
    },
    () => {
      app.log.info(`Server running at http://${host}:${server.port}`);
      announce(app, `[celsian] Server running at http://${host}:${server.port}`);
      options.onReady?.({ port: server.port, host });
    },
  );
}

function serveDeno(
  app: CelsianApp,
  deno: NonNullable<RuntimeGlobals["Deno"]>,
  port: number,
  host: string,
  options: ServeOptions,
): Promise<ServeResult> {
  warnWSUnsupported(app, "Deno");
  const controller = new AbortController();
  const server = deno.serve({ port, hostname: host, signal: controller.signal, onListen() {} }, app.fetch);

  const installDenoSignals = (onSignal: () => void) => {
    const registered: ("SIGTERM" | "SIGINT")[] = [];
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      try {
        if (deno.addSignalListener && deno.removeSignalListener) {
          deno.addSignalListener(signal, onSignal);
          registered.push(signal);
        }
      } catch {
        // Signal listening may be unavailable on this platform.
      }
    }
    return () => {
      for (const signal of registered) deno.removeSignalListener?.(signal, onSignal);
    };
  };

  return activateServer(
    app,
    options,
    async (teardown) => {
      try {
        controller.abort();
        await server.finished;
      } finally {
        await teardown();
      }
    },
    () => {
      const { hostname, port } = server.addr;
      app.log.info(`Server running at http://${hostname}:${port}`);
      announce(app, `[celsian] Server running at http://${hostname}:${port}`);
      options.onReady?.({ port, host: hostname });
    },
    installDenoSignals,
  );
}

/** Warn at startup when `.ws()` handlers are registered on a runtime without upgrade wiring. */
function warnWSUnsupported(app: CelsianApp, runtime: string): void {
  if (app.wsRegistry.hasAnyHandlers()) {
    const hint =
      runtime === "Bun"
        ? " On Bun, serve WebSockets via the @celsian/adapter-bun handler (Bun.serve with native upgrades) instead of serve()."
        : "";
    console.warn(
      `[celsian] WebSocket routes are not supported on ${runtime} via serve() yet, ` +
        `registered .ws() handlers will not receive connections on this runtime.${hint}`,
    );
  }
}

// ─── Conversion Helpers ───

const requestSignalCleanup = new WeakMap<IncomingMessage, () => void>();

/** IncomingMessage.close also fires after a normal body; watch socket closure instead. */
function nodeRequestSignal(req: IncomingMessage): AbortSignal {
  const controller = new AbortController();
  const socket = req.socket;
  const cleanup = () => {
    req.off("aborted", abort);
    socket.off("close", abort);
    requestSignalCleanup.delete(req);
  };
  const abort = () => {
    controller.abort();
    cleanup();
  };
  requestSignalCleanup.get(req)?.();
  requestSignalCleanup.set(req, cleanup);
  req.once("aborted", abort);
  socket.once("close", abort);
  if (req.aborted || socket.destroyed) abort();
  return controller.signal;
}

/** Convert a Node.js IncomingMessage to a Web Standard Request. */
export function nodeToWebRequest(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    }
  }

  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";

  const request = new Request(url.toString(), {
    method,
    headers,
    body: hasBody ? iterableBody(req) : undefined,
    duplex: hasBody ? "half" : undefined,
    signal: nodeRequestSignal(req),
  });
  return setRemoteAddress(request, req.socket?.remoteAddress);
}

const NON_ASCII_HEADER_BYTE = /[\x80-\xff]/;

/** True when a header value holds a character from U+0080 to U+00FF. */
function hasNonAsciiHeaderValue(headers: Record<string, string | string[]>): boolean {
  for (const key in headers) {
    const value = headers[key];
    if (typeof value === "string") {
      if (NON_ASCII_HEADER_BYTE.test(value)) return true;
    } else {
      for (const item of value) if (NON_ASCII_HEADER_BYTE.test(item)) return true;
    }
  }
  return false;
}

/** Write a Web Standard Response back to a Node.js ServerResponse, preserving Set-Cookie headers. */
export async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  try {
    await writeNodeResponse(res, response);
  } finally {
    requestSignalCleanup.get(res.req)?.();
  }
}

async function writeNodeResponse(res: ServerResponse, response: Response): Promise<void> {
  if (res.destroyed) {
    void response.body?.cancel().catch(() => {});
    return;
  }
  // Fast path: responses built by reply.json()/send()/html() or the auto-serializer
  // carry their already-serialized body + plain headers. Write them in a single
  // writeHead()+end(), no ReadableStream reader, no async drain, no second socket
  // write, and with an explicit Content-Length (avoids chunked encoding).
  const fast = getFastPayload(response);
  if (fast !== undefined) {
    const body = fast.body;
    // Always derived from the bytes about to be written, whatever the headers say.
    const byteLength = body === null ? 0 : typeof body === "string" ? Buffer.byteLength(body) : body.byteLength;
    const contentLength = body === null ? undefined : String(byteLength);
    let headers: Record<string, string | string[]>;
    if (fast.headersExposed) {
      // Something read `response.headers` after the Response was built, so it
      // may have added, replaced or removed a header. The snapshot can no
      // longer be trusted; take the headers the Response actually carries,
      // which is what inject() and every other runtime report. Still a single
      // writeHead()+end(): only the source of the headers changes.
      headers = {};
      const live = peekHeaders(response);
      for (const [key, value] of live) {
        // Iteration yields each Set-Cookie on its own; they are collected below.
        if (key !== "set-cookie") headers[key] = value;
      }
      if (contentLength !== undefined) headers["content-length"] = contentLength;
      const cookies = live.getSetCookie?.() ?? [];
      if (cookies.length > 0) headers["set-cookie"] = cookies;
    } else if (fast.cookies.length === 0) {
      // The snapshot is a fresh object owned by the payload; writing the
      // length into it is idempotent, so no copy is needed.
      headers = fast.headers;
      if (contentLength !== undefined) headers["content-length"] = contentLength;
    } else {
      headers = { ...fast.headers };
      if (contentLength !== undefined) headers["content-length"] = contentLength;
      // A Set-Cookie put in the plain headers by `reply.header()` is a cookie
      // too; it goes out alongside the `reply.cookie()` ones, not instead.
      const fromHeader = headers["set-cookie"];
      headers["set-cookie"] = typeof fromHeader === "string" ? [fromHeader, ...fast.cookies] : fast.cookies;
    }
    res.writeHead(fast.status, headers);
    if (body === null) res.end();
    else if (typeof body !== "string") res.end(body);
    // Node joins its header block and a string first chunk into one string
    // and writes it in the chunk's encoding. A header value holds one byte per
    // character (U+0080 to U+00FF included), which only Latin-1 keeps. An
    // ASCII body has the same bytes either way, so it goes out as Latin-1 in
    // the same single write; the length was already measured above.
    else if (byteLength === body.length) res.end(body, "latin1");
    // A UTF-8 body: only when a header needs Latin-1 does the body go as bytes,
    // so Node writes the header block on its own as Latin-1.
    else if (hasNonAsciiHeaderValue(headers)) res.end(Buffer.from(body));
    else res.end(body);
    return;
  }

  response = decodedRangeError(response) ?? response;
  let headers = response.headers;
  if (res.req?.method !== "HEAD" && hasDecodedFetchBody(response)) {
    headers = new Headers(headers);
    removeEncodedMetadata(headers);
  }

  // A stream can fail on its very first read. Stage its headers only when
  // writing the first chunk (or ending a successful empty response).
  function applyHeaders(): void {
    res.statusCode = response.status;
    for (const [key, value] of headers) {
      if (key !== "set-cookie") res.setHeader(key, value);
    }
    const cookies = headers.getSetCookie?.() ?? [];
    if (cookies.length > 0) res.setHeader("set-cookie", cookies);
  }

  if (response.body) {
    const sse = writeSSE(res, response.body, applyHeaders);
    if (sse !== undefined) return sse;

    const reader = response.body.getReader();
    let disconnected = false;
    let failure: Error | undefined;
    let drain: (() => void) | undefined;
    const onClose = () => {
      disconnected = true;
      // destroy(error) can close a ServerResponse without an 'error' event.
      // Preserve that cause while ordinary client disconnects remain quiet.
      failure ??= res.errored ?? undefined;
      // Cancel resolves a pending read even for an idle stream (e.g. SSE).
      // Do not await user-supplied cancellation work, which may never settle.
      void reader.cancel(failure).catch(() => {});
      drain?.();
    };
    const onError = (error: Error) => {
      failure = error;
      onClose();
    };
    res.once("close", onClose);
    res.once("error", onError);
    try {
      while (!disconnected && !res.destroyed) {
        const { done, value } = await reader.read();
        if (done || disconnected || res.destroyed) break;
        if (!res.headersSent) applyHeaders();
        if (!res.write(value)) {
          await new Promise<void>((resolve) => {
            drain = resolve;
            res.once("drain", resolve);
            if (disconnected || res.destroyed) resolve();
          });
          if (drain) res.off("drain", drain);
          drain = undefined;
        }
      }
      if (failure) throw failure;
    } catch (error) {
      void reader.cancel(error).catch(() => {});
      throw error;
    } finally {
      res.off("close", onClose);
      res.off("error", onError);
      if (drain) res.off("drain", drain);
      reader.releaseLock();
    }
  }
  if (!res.destroyed) {
    if (!res.headersSent) applyHeaders();
    res.end();
  }
}

/**
 * Write an SSE channel's frames straight to `res` (see claimSSEBody), or
 * return undefined when the body is not an unread SSE stream. Settles like the
 * stream path below: when the channel closes, or when the client goes away
 * (rejecting with the response's error, if it has one).
 */
function writeSSE(
  res: ServerResponse,
  body: ReadableStream<Uint8Array>,
  applyHeaders: () => void,
): Promise<void> | undefined {
  let settled = false;
  let resolveDone!: () => void;
  let rejectDone!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  let failure: Error | undefined;
  let closeChannel: (() => void) | undefined;
  const detach = () => {
    res.off("close", onClose);
    res.off("error", onError);
  };
  const onClose = () => {
    if (settled) return;
    settled = true;
    detach();
    failure ??= res.errored ?? undefined;
    closeChannel?.();
    if (failure) rejectDone(failure);
    else resolveDone();
  };
  const onError = (error: Error) => {
    failure = error;
    onClose();
  };
  res.once("close", onClose);
  res.once("error", onError);
  // Frames sent before the handler returned go out in one socket write.
  res.cork();
  closeChannel = claimSSEBody(body, {
    write(frame) {
      if (settled || res.destroyed) return;
      if (!res.headersSent) applyHeaders();
      res.write(frame);
    },
    end() {
      if (settled) return;
      settled = true;
      detach();
      if (!res.destroyed) {
        if (!res.headersSent) applyHeaders();
        res.end();
      }
      resolveDone();
    },
    destroy() {
      if (settled) return;
      settled = true;
      detach();
      res.destroy();
      resolveDone();
    },
    buffered() {
      return res.writableLength;
    },
    needsDrain() {
      return res.writableNeedDrain;
    },
    onDrain(listener) {
      res.on("drain", listener);
    },
  });
  res.uncork();
  if (closeChannel === undefined && !settled) {
    detach();
    return undefined;
  }
  return done;
}
