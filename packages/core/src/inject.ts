// @celsian/core -- Test injection utility (no server needed)

import type { CelsianApp } from "./app.js";
import { CelsianError } from "./errors.js";
import { setRemoteAddress } from "./request.js";
import type { RouteMethod } from "./types.js";

export interface InjectOptions {
  method?: RouteMethod;
  url: string;
  headers?: Record<string, string>;
  /**
   * The request body. A string is sent as `text/plain`. `FormData`,
   * `URLSearchParams`, `Blob`, `ArrayBuffer`, typed arrays and `ReadableStream`
   * are sent as they are, as `fetch()` would send them: FormData as
   * `multipart/form-data` with its boundary, URLSearchParams as
   * `application/x-www-form-urlencoded`, a Blob with its own type, and bytes as
   * `application/octet-stream`. Any other value is sent as JSON. A
   * `content-type` in `headers` always wins.
   */
  payload?: unknown;
  /** Another name for `payload`, as in Fastify's inject. Passing both is an error. */
  body?: unknown;
  query?: Record<string, string>;
  /**
   * Cookies to send, serialized into a single `Cookie` header. An explicit
   * `headers.cookie` wins, so a test can hand-craft a malformed header when
   * that is the point.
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

    let body: RequestInit["body"];
    if (payload !== undefined) {
      if (typeof payload === "string") {
        body = payload;
        if (!headers.has("content-type")) headers.set("content-type", "text/plain");
      } else if (payload instanceof FormData || payload instanceof URLSearchParams || payload instanceof Blob) {
        // The Request sets the content type: multipart with its boundary,
        // urlencoded, or the Blob's own type.
        body = payload;
      } else if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) {
        body = payload as ArrayBuffer;
        if (!headers.has("content-type")) headers.set("content-type", "application/octet-stream");
      } else if (payload instanceof ReadableStream) {
        body = payload;
      } else {
        body = JSON.stringify(payload);
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
      }
    }

    const init: RequestInit & { duplex?: "half" } = { method, headers, body };
    // A streamed body needs half duplex in Node's fetch implementation.
    if (body instanceof ReadableStream) init.duplex = "half";
    const request = new Request(url, init);

    return app.handle(setRemoteAddress(request, options.remoteAddress));
  };
}
