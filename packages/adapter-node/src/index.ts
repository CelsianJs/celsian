// @celsian/adapter-node, Standalone Node.js server adapter

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type CelsianApp, HttpError, writeWebResponse } from "@celsian/core";
import { nodeRequestUrl, serveStaticFile, writeFallbackError } from "@celsian/core/internal/node-http";
import {
  createNodeRequest,
  finishNodeRequest,
  type NodeRequest,
  nodeTargetUrl,
  normalizedOrigin,
} from "@celsian/core/internal/node-request";

// Keep stream ownership and HTTP conversion identical to the built-in Node server.
export { nodeToWebRequest, writeWebResponse } from "@celsian/core";

export interface NodeAdapterOptions {
  /** Port to listen on (default: 3000 or PORT env) */
  port?: number;
  /** Host to bind (default: '0.0.0.0') */
  host?: string;
  /** Directory for static assets */
  staticDir?: string;
}

// ─── Runtime: Start a Node server from a CelsianApp ───

/** The request URL, as core's serve() computes it. */
function requestUrl(target: string, origin: string): string | URL {
  const url = nodeRequestUrl(target, origin);
  return typeof url === "string" ? nodeTargetUrl(url, origin.length) : url;
}

/**
 * Start a plain `node:http` server for `app`: the minimal Node runner.
 *
 * It handles requests exactly as `serve()` from `@celsian/core` does, plus
 * static files, and nothing else: no signal handling or graceful drain, no task
 * worker or cron, no WebSocket upgrades, no socket timeouts beyond Node's
 * defaults. Use core's `serve()` for a production process. Use this one when
 * you own the process lifecycle yourself and want only the HTTP listener.
 *
 * Returns the listening `http.Server`. Shut it down with
 * `server.close()` (and `server.closeAllConnections()` to drop keep-alive
 * sockets), then stop anything else the app started.
 */
function parseEnvPort(): number {
  const raw = typeof process !== "undefined" ? process.env?.PORT : undefined;
  if (!raw) return 3000;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) || parsed < 0 || parsed > 65535 ? 3000 : parsed;
}

export function serve(app: CelsianApp, options: NodeAdapterOptions = {}): Server {
  const port = options.port ?? parseEnvPort();
  const host = options.host ?? "0.0.0.0";
  const staticDir = options.staticDir;
  const displayHost = host.includes(":") ? `[${host}]` : host;
  let baseUrl = `http://${displayHost}:${port}`;
  // As the WHATWG serializer writes it, so origin + path is the URL new Request() reports.
  let origin = normalizedOrigin(baseUrl);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let webRequest: (NodeRequest & Request) | undefined;
    try {
      const target = req.url ?? "/";
      let requestTarget: string | URL;
      try {
        requestTarget = requestUrl(target, origin);
      } catch {
        throw new HttpError(400, "Bad Request");
      }

      // Try static files
      if (staticDir && (await serveStaticFile(res, staticDir, requestTarget))) return;

      // The same lazy Web Request core's serve() hands the app: the undici Request,
      // body stream and abort signal are built only if the app uses them. For an
      // absolute-form target the URL's authority replaces the received Host.
      try {
        webRequest = createNodeRequest(req, requestTarget);
      } catch {
        throw new HttpError(400, "Bad Request");
      }
      const response = await app.handle(webRequest);
      await writeWebResponse(res, response);
    } catch (error) {
      if (!res.destroyed) {
        try {
          const badRequest = error instanceof HttpError && error.statusCode === 400;
          if (!badRequest) console.error("[celsian] Unhandled error:", error);
          if (res.headersSent) res.destroy();
          else writeFallbackError(res, badRequest);
        } catch {
          res.destroy();
        }
      }
    } finally {
      if (webRequest !== undefined) finishNodeRequest(webRequest);
    }
  });

  server.listen(port, host, () => {
    const address = server.address();
    const boundPort = address && typeof address === "object" ? address.port : port;
    baseUrl = `http://${displayHost}:${boundPort}`;
    origin = normalizedOrigin(baseUrl);
    console.log(`[celsian] Server running at ${baseUrl}`);
  });
  return server;
}

export default serve;
