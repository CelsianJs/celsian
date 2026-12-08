// @celsian/core -- A header value no runtime can send becomes the app's 500
//
// `reply.header()` strips CR and LF (header injection). A value with another
// character no runtime will send used to be stored as given and fail later,
// differently per path:
//
// - NUL, or a character above U+00FF: fetch `Headers` refuses it, so building
//   the Response threw, and the error path merged the same header into the
//   500 and threw again. `app.handle()` and `inject()` rejected; a socket got
//   serve()'s bare fallback 500 instead of the app's error response.
//
// - Another control character, or DEL: fetch `Headers` accepts it but Node's
//   HTTP writer does not (RFC 9110 field values allow only HTAB among the
//   controls). `inject()` answered 200 while a socket got serve()'s fallback
//   500 with the status line `500 OK`.
//
// `reply.header()` now refuses such a value when it is set, so the request
// gets the app's normal 500 through its error handling, with `onError` run
// once and the bad header nowhere on the response. Same over a real socket
// and through `inject()`.

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";

let server: ServeResult | undefined;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

interface Raw {
  statusLine: string;
  headers: Record<string, string>;
  body: string;
}

/** Serve `app`, send one GET over a raw socket, and parse the whole reply. */
async function getOverSocket(app: CelsianApp, path: string): Promise<Raw> {
  let port = 0;
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    handleFatalErrors: false,
    shutdownTimeout: 200,
    onReady: (info) => {
      port = info.port;
    },
  });
  const text = await new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let received = "";
    const timer = setTimeout(() => reject(new Error(`timed out, got: ${JSON.stringify(received)}`)), 3000);
    socket.on("data", (data) => {
      received += data.toString("latin1");
    });
    socket.on("error", reject);
    socket.on("end", () => {
      clearTimeout(timer);
      resolve(received);
    });
    socket.write(`GET ${path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`);
  });
  const split = text.indexOf("\r\n\r\n");
  const [statusLine, ...lines] = text.slice(0, split).split("\r\n");
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  let body = text.slice(split + 4);
  if (headers["transfer-encoding"] === "chunked") {
    let decoded = "";
    while (body.length > 0) {
      const lineEnd = body.indexOf("\r\n");
      const size = Number.parseInt(body.slice(0, lineEnd), 16);
      if (size === 0) break;
      decoded += body.slice(lineEnd + 2, lineEnd + 2 + size);
      body = body.slice(lineEnd + 2 + size + 2);
    }
    body = decoded;
  }
  return { statusLine, headers, body };
}

/** The places a real app sets a header: the handler, and an onRequest hook. */
const WHERE: Array<{ name: string; build: (value: string, onError: () => void) => CelsianApp }> = [
  {
    name: "in the handler",
    build: (value, onError) => {
      const app = createApp();
      app.addHook("onError", onError);
      app.get("/h", (_req, reply) => {
        reply.header("x-good", "1");
        reply.header("x-bad", value);
        return { ok: true };
      });
      return app;
    },
  },
  {
    name: "in an onRequest hook",
    build: (value, onError) => {
      const app = createApp();
      app.addHook("onError", onError);
      app.addHook("onRequest", (_req, reply) => {
        reply.header("x-bad", value);
      });
      app.get("/h", (_req, reply) => reply.json({ ok: true }));
      return app;
    },
  },
];

const VALUES: Array<[string, string]> = [
  ["a NUL", "a\0b"],
  ["a character above U+00FF", "price €5"],
  ["a control character", "a\x01b"],
  ["DEL", "a\x7fb"],
];

describe.each(VALUES)("reply.header() with %s", (_label, value) => {
  describe.each(WHERE)("set $name", ({ build }) => {
    it("answers the app's 500 through inject(), with onError run once and no bad header", async () => {
      const onError = vi.fn();
      const res = await build(value, onError).inject({ method: "GET", url: "/h" });
      expect(res.status).toBe(500);
      expect(res.headers.get("x-bad")).toBeNull();
      expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
      const body = (await res.json()) as { error: string; statusCode: number; code: string };
      expect(body).toMatchObject({ statusCode: 500, code: "INTERNAL_SERVER_ERROR" });
      expect(body.error).toMatch(/x-bad/);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it("answers the same 500 over a real socket", async () => {
      const onError = vi.fn();
      const raw = await getOverSocket(build(value, onError), "/h");
      expect(raw.statusLine).toBe("HTTP/1.1 500 Internal Server Error");
      expect(raw.headers["x-bad"]).toBeUndefined();
      expect(raw.headers["content-type"]).toBe("application/json; charset=utf-8");
      expect(JSON.parse(raw.body)).toMatchObject({ statusCode: 500, code: "INTERNAL_SERVER_ERROR" });
      expect(onError).toHaveBeenCalledTimes(1);
    });
  });

  it("goes through a custom error handler", async () => {
    const app = createApp();
    app.setErrorHandler((error, _req, reply) => reply.status(500).json({ custom: true, message: error.message }));
    app.get("/h", (_req, reply) => {
      reply.header("x-bad", value);
      return { ok: true };
    });
    const res = await app.inject({ method: "GET", url: "/h" });
    expect(res.status).toBe(500);
    expect(res.headers.get("x-bad")).toBeNull();
    expect(await res.json()).toMatchObject({ custom: true });
  });
});

describe("reply.header() with a valid value", () => {
  it("still strips CR and LF, and keeps HTAB and obs-text", async () => {
    const app = createApp();
    app.get("/h", (_req, reply) => {
      reply.header("x-crlf", "a\r\nInjected: 1");
      reply.header("x-tab", "a\tb");
      reply.header("x-latin1", "café");
      return { ok: true };
    });
    const res = await app.inject({ method: "GET", url: "/h" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crlf")).toBe("aInjected: 1");
    expect(res.headers.get("injected")).toBeNull();
    expect(res.headers.get("x-tab")).toBe("a\tb");
    expect(res.headers.get("x-latin1")).toBe("café");
  });
});

describe("serve()'s fallback 500 for a header only Node refuses", () => {
  // Assigned straight to `reply.headers`, so `reply.header()` never sees it and
  // the Node writer is the first to refuse it. That writer had already taken
  // the 200's status message, so the fallback went out as `500 OK`.
  it("has the status line of a 500 and none of the failed response's headers", async () => {
    const app = createApp();
    app.get("/h", (_req, reply) => {
      reply.headers["x-bad"] = "a\x01b";
      return reply.header("x-staged", "1").json({ ok: true });
    });
    const raw = await getOverSocket(app, "/h");
    expect(raw.statusLine).toBe("HTTP/1.1 500 Internal Server Error");
    expect(raw.headers["x-bad"]).toBeUndefined();
    expect(raw.headers["x-staged"]).toBeUndefined();
    expect(raw.headers["content-type"]).toBeUndefined();
    expect(raw.body).toBe("Internal Server Error");
  });

  it("drops the headers a streamed response staged before the refused one", async () => {
    // Headers iterate sorted, so content-language and content-type are staged
    // on the Node response before x-bad throws. Left there, they described a
    // body the fallback does not send.
    const app = createApp();
    app.get("/h", () => new Response("hi", { headers: { "content-language": "en", "x-bad": "a\x01b" } }));
    const raw = await getOverSocket(app, "/h");
    expect(raw.statusLine).toBe("HTTP/1.1 500 Internal Server Error");
    expect(raw.headers["content-language"]).toBeUndefined();
    expect(raw.headers["content-type"]).toBeUndefined();
    expect(raw.headers["x-bad"]).toBeUndefined();
    expect(raw.body).toBe("Internal Server Error");
  });
});
