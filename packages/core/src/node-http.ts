// @celsian/core -- the parts of a Node HTTP server that serve() and
// @celsian/adapter-node share (internal)
//
// Internal: exported as `@celsian/core/internal/node-http` for
// @celsian/adapter-node only. Not public API; it can change in any release.
// Both servers used to carry their own copy of each function here, and the
// copies had started to drift.

import type { ServerResponse } from "node:http";
import { HttpError } from "./errors.js";
import { readConfinedFile } from "./reply.js";

/**
 * The request URL for a request target: `origin + target` for an origin-form
 * target (validated later by nodeTargetUrl, without parsing on the hot path),
 * or the parsed URL of an absolute-form target. Throws HttpError 400 for a
 * target RFC 9112 does not allow: one with a fragment or a `\`, and an
 * absolute-form target with userinfo or no host.
 */
export function nodeRequestUrl(target: string, origin: string): string | URL {
  if (target.includes("#") || target.includes("\\")) throw new HttpError(400, "Bad Request");
  // Leading // is still an origin-form path, never a network-path authority.
  if (target.charCodeAt(0) === 47 /* '/' */) return origin + target;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(target)?.[1];
  if (!authority || authority.includes("@")) throw new HttpError(400, "Bad Request");
  try {
    const url = new URL(target);
    if (!url.hostname || url.username || url.password) throw new HttpError(400, "Bad Request");
    return url;
  } catch {
    throw new HttpError(400, "Bad Request");
  }
}

/**
 * The answer when the app's response could not be written. The failed response
 * may have staged headers, or taken its status message (writeHead), before Node
 * refused one of its headers; none of that is sent. Kept out of the async
 * request listeners, whose suspended frames are allocated on every request.
 */
export function writeFallbackError(res: ServerResponse, badRequest: boolean): void {
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  res.statusCode = badRequest ? 400 : 500;
  res.statusMessage = badRequest ? "Bad Request" : "Internal Server Error";
  res.setHeader("connection", "close");
  res.end(badRequest ? "Bad Request" : "Internal Server Error");
}

/** Content types for files served from `staticDir`, by the requested path's extension. */
const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * Answer `requestUrl` from `staticDir` when it names a file inside it. Returns
 * false, having written nothing, when it does not (the app handles the
 * request). Throws HttpError 400 for a path with malformed percent-encoding.
 */
export async function serveStaticFile(
  res: ServerResponse,
  staticDir: string,
  requestUrl: string | URL,
): Promise<boolean> {
  // node:path is loaded here, not at the top: core keeps every node: import
  // dynamic so it loads on runtimes without them.
  const { extname, join, resolve } = await import("node:path");
  const url = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, "Bad Request");
  }
  const staticRoot = resolve(staticDir);
  // `join` first, then confine: a URL path is always absolute ("/app.js"), and
  // `resolve(root, "/app.js")` would replace the root outright.
  const filePath = resolve(join(staticRoot, decodedPath));
  // Containment is the helper reply.sendFile() uses: it compares realpath()s
  // and reads through one O_NOFOLLOW handle, so a symlink inside staticDir
  // cannot serve what it points at, and the check and the read cannot
  // disagree. A rejection falls through to the app, so this layer never
  // reports on files outside its root.
  const file = await readConfinedFile(filePath, { root: staticRoot });
  if (!file.ok) return false;
  // The extension comes from the requested path, not the realpath()-resolved
  // one, so the content type does not change under the client's feet.
  res.setHeader("content-type", STATIC_TYPES[extname(filePath)] ?? "application/octet-stream");
  res.setHeader("cache-control", "public, max-age=31536000, immutable");
  res.end(file.data);
  return true;
}
