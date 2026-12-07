// @celsian/core -- Test injection utility (no server needed)

import type { CelsianApp } from "./app.js";
import { CelsianError } from "./errors.js";
import { setRemoteAddress } from "./request.js";
import type { RouteMethod } from "./types.js";

export interface InjectOptions {
  method?: RouteMethod;
  url: string;
  headers?: Record<string, string>;
  /** The request body. An object is sent as JSON, a string as text/plain. */
  payload?: unknown;
  /**
   * Another name for `payload`, the one Fastify's inject also accepts. It used
   * to be ignored, so a test that passed it sent an empty body. Passing both is
   * an error.
   */
  body?: unknown;
  query?: Record<string, string>;
  /**
   * Cookies to send, serialized into a single `Cookie` header.
   *
   * `packages/core/README.md` documented this key long before it existed, so
   * every test that used it silently sent no cookies and asserted against a
   * request that had none. An explicit `headers.cookie` still wins, so a test
   * can hand-craft a malformed header when that is the point.
   */
  cookies?: Record<string, string>;
  /**
   * The peer address the request appears to come from, reported as
   * `request.ip`. Unset, `request.ip` is `undefined`, as no socket exists.
   */
  remoteAddress?: string;
}

export function createInject(app: CelsianApp) {
  return async function inject(options: InjectOptions): Promise<Response> {
    let url = options.url;

    // Append query params
    if (options.query) {
      const params = new URLSearchParams(options.query);
      const separator = url.includes("?") ? "&" : "?";
      url = url + separator + params.toString();
    }

    // Ensure absolute URL
    if (!url.startsWith("http")) {
      url = `http://localhost${url.startsWith("/") ? "" : "/"}${url}`;
    }

    const method = options.method ?? "GET";
    const headers = new Headers(options.headers);

    if (options.cookies && !headers.has("cookie")) {
      const pairs = Object.entries(options.cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`);
      if (pairs.length > 0) headers.set("cookie", pairs.join("; "));
    }

    if (options.payload !== undefined && options.body !== undefined) {
      throw new CelsianError("inject(): pass the request body as `payload` or as `body`, not both.");
    }
    const payload = options.payload !== undefined ? options.payload : options.body;

    let body: string | undefined;
    if (payload !== undefined) {
      if (typeof payload === "string") {
        body = payload;
        if (!headers.has("content-type")) {
          headers.set("content-type", "text/plain");
        }
      } else {
        body = JSON.stringify(payload);
        if (!headers.has("content-type")) {
          headers.set("content-type", "application/json");
        }
      }
    }

    const request = new Request(url, {
      method,
      headers,
      body,
    });

    return app.handle(setRemoteAddress(request, options.remoteAddress));
  };
}
