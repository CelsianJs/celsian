// @celsian/adapter-node, Standalone Node.js server adapter

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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

// ─── Removed: build adapter ───
//
// This package used to also export a build adapter (`default` export with a
// `buildEnd()` hook and an `entryTemplate`) for a `@celsian/build` pipeline that
// does not exist. `buildEnd()` could only throw, and `defineConfig({ build: ... })`
// has no `build` key on CelsianConfig. The whole surface has been removed rather
// than shipped as a documented API that cannot work. The supported way to run a
// CelsianApp on Node.js is the runtime `serve(app, options)` export below.

export interface NodeAdapterOptions {
  /** Port to listen on (default: 3000 or PORT env) */
  port?: number;
  /** Host to bind (default: '0.0.0.0') */
  host?: string;
  /** Directory for static assets */
  staticDir?: string;
}

// ─── Runtime: Start a Node server from a CelsianApp ───

/**
 * The request URL, as core's serve() computes it. This adapter also refuses a
 * `#` or `\` anywhere in the target, which serve() lets through.
 */
function requestUrl(target: string, origin: string): string | URL {
  if (target.includes("#") || target.includes("\\")) throw new HttpError(400, "Bad Request");
  const url = nodeRequestUrl(target, origin);
  return typeof url === "string" ? nodeTargetUrl(url, origin.length) : url;
}

export function serve(app: CelsianApp, options: NodeAdapterOptions = {}): void {
  const port = options.port ?? parseInt(process.env.PORT ?? "3000", 10);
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
}

export default serve;
