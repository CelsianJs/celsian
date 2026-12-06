// @celsian/core -- Spaces around a reply header value are trimmed on every path
//
// fetch `Headers` drops leading and trailing SP and HTAB from a value, so
// `inject()` and the fetch runtimes always sent `x-pad: padded`. The Node fast
// path writes the reply's plain header object as it is, and sent the spaces.
// `reply.header()` now trims them when the value is set, the way `Headers`
// does: only SP and HTAB at either end, never inner whitespace, and never
// U+00A0, which is a byte a value may hold.

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";

let server: ServeResult | undefined;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

/** Serve `app` and return the raw response head of one GET over a socket. */
async function rawHead(app: CelsianApp, path: string): Promise<string> {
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
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let text = "";
    socket.on("data", (data) => {
      text += data.toString("latin1");
    });
    socket.on("error", reject);
    socket.on("end", () => resolve(text.slice(0, text.indexOf("\r\n\r\n") + 2)));
    socket.write(`GET ${path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`);
  });
}

function padded(): CelsianApp {
  const app = createApp();
  app.get("/h", (_req, reply) => {
    reply.header("x-pad", " \t padded value \t ");
    reply.header("x-inner", "a  \t b");
    reply.header("x-nbsp", " kept ");
    reply.header("x-blank", "   ");
    return { ok: true };
  });
  return app;
}

describe("reply.header() with spaces around the value", () => {
  it("is trimmed through inject()", async () => {
    const res = await padded().inject({ method: "GET", url: "/h" });
    expect(res.headers.get("x-pad")).toBe("padded value");
    expect(res.headers.get("x-inner")).toBe("a  \t b");
    expect(res.headers.get("x-nbsp")).toBe(" kept ");
    expect(res.headers.get("x-blank")).toBe("");
  });

  it("is trimmed the same way over a real socket", async () => {
    const head = await rawHead(padded(), "/h");
    expect(head).toContain("\r\nx-pad: padded value\r\n");
    expect(head).toContain("\r\nx-inner: a  \t b\r\n");
    expect(head).toContain("\r\nx-blank: \r\n");
    // x-nbsp is left out here: the fast path's single write encodes a header
    // holding U+00A0 as UTF-8, a separate issue from trimming.
  });
});
