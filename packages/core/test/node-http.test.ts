// @celsian/core -- request-target parsing shared by serve() and adapter-node
//
// RFC 9112 section 3.2: a request-target never carries a fragment, and `\`
// is not a URI character. adapter-node answered 400 for either; serve() let
// them through: `GET /a\b` was routed as `/a/b` and `GET /admin#x` answered
// 404. Both servers now use nodeRequestUrl(), which refuses them with 400.

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { HttpError } from "../src/errors.js";
import { nodeRequestUrl } from "../src/node-http.js";
import { type ServeResult, serve } from "../src/serve.js";

const ORIGIN = "http://127.0.0.1:3000";

function statusOf(fn: () => unknown): number | "ok" {
  try {
    fn();
    return "ok";
  } catch (error) {
    return error instanceof HttpError ? error.statusCode : -1;
  }
}

describe("nodeRequestUrl", () => {
  it("returns origin + target for an origin-form target without parsing it", () => {
    expect(nodeRequestUrl("/users/1?x=1", ORIGIN)).toBe(`${ORIGIN}/users/1?x=1`);
    expect(nodeRequestUrl("//double", ORIGIN)).toBe(`${ORIGIN}//double`);
  });

  it("parses an absolute-form target", () => {
    const url = nodeRequestUrl("http://example.com/a?b=1", ORIGIN);
    expect(url).toBeInstanceOf(URL);
    expect((url as URL).host).toBe("example.com");
  });

  it.each([
    ["a fragment in an origin-form target", "/admin#x"],
    ["a backslash in an origin-form target", "/a\\b"],
    ["a fragment in an absolute-form target", "http://example.com/a#x"],
    ["userinfo", "http://user:pw@example.com/"],
    ["no authority", "http:///a"],
    ["an asterisk", "*"],
  ])("refuses %s with 400", (_label, target) => {
    expect(statusOf(() => nodeRequestUrl(target, ORIGIN))).toBe(400);
  });
});

describe("serve() and a target with a fragment or backslash", () => {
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

  async function statusFor(target: string): Promise<string> {
    const app = createApp();
    app.get("/admin", () => ({ ok: true }));
    app.get("/a/b", () => ({ ok: true }));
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
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      let data = "";
      const timer = setTimeout(() => reject(new Error("timed out")), 3000);
      socket.on("data", (chunk: Buffer) => {
        data += chunk.toString("latin1");
      });
      socket.on("error", reject);
      socket.on("end", () => {
        clearTimeout(timer);
        resolve(data);
      });
      socket.write(`GET ${target} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`);
    });
    return raw.slice(0, raw.indexOf("\r\n"));
  }

  it("answers 400 for /admin#x", async () => {
    expect(await statusFor("/admin#x")).toBe("HTTP/1.1 400 Bad Request");
  });

  it("answers 400 instead of routing /a\\b as /a/b", async () => {
    expect(await statusFor("/a\\b")).toBe("HTTP/1.1 400 Bad Request");
  });

  it("still routes a plain target", async () => {
    expect(await statusFor("/admin")).toBe("HTTP/1.1 200 OK");
  });
});
