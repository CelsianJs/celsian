// @celsian/core, onSend header merges on the Node fast path, over a real socket
//
// Under serve() a reply helper builds a deferred fast response, and headers an
// onSend hook sets are merged into it on plain objects when nothing needs
// `Headers` to normalize them. These cases pin that this path makes the same
// decisions as the `Headers` path inject() takes: a header the hook could see
// on the reply may be replaced, one it could not see may not, Vary values are
// united, a key set straight on `reply.headers` is sent lower-cased, and a
// value with spaces around it is trimmed rather than written as it is.

import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** The given header names as the socket and inject() each saw them. */
async function bothWays(app: CelsianApp, path: string, names: string[]) {
  server = await startServer(app, { shutdownTimeout: 200 });
  const wire = await server.send({ path });
  const injected = await app.inject({ method: "GET", url: path });
  const pick = (get: (name: string) => unknown) => Object.fromEntries(names.map((n) => [n, get(n) ?? null]));
  return {
    wire: { status: wire.status, ...pick((n) => wire.headers[n]) },
    inject: { status: injected.status, ...pick((n) => injected.headers.get(n)) },
  };
}

/** The raw response head of one GET over a socket, before any client parsing. */
function rawHead(port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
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

describe("onSend headers merged into a reply helper's response", () => {
  it("adds new headers, replaces one the hook saw on the reply and keeps one it did not see", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("x-added", "yes");
      reply.header("x-seen", "replaced");
      reply.header("content-type", "text/plain");
    });
    app.get("/m", (_req, reply) => {
      reply.header("x-seen", "original");
      return reply.json({ ok: true });
    });

    const { wire, inject } = await bothWays(app, "/m", ["x-added", "x-seen", "content-type"]);
    const expected = {
      status: 200,
      "x-added": "yes",
      "x-seen": "replaced",
      "content-type": "application/json; charset=utf-8",
    };
    expect(inject).toEqual(expected);
    expect(wire).toEqual(expected);
  });

  it("writes the merged headers in the order Headers iterates them, sorted by name", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("x-added", "1");
      reply.header("a-first", "1");
    });
    app.get("/o", (_req, reply) => {
      reply.header("x-seen", "1");
      return reply.json({ ok: true });
    });

    server = await startServer(app, { shutdownTimeout: 200 });
    const head = await rawHead(server.port, "/o");
    const names = head
      .split("\r\n")
      .slice(1)
      .map((line) => line.slice(0, line.indexOf(":")))
      .filter((name) => ["a-first", "content-type", "x-added", "x-seen"].includes(name));
    expect(names).toEqual(["a-first", "content-type", "x-added", "x-seen"]);
  });

  it("unites Vary values instead of replacing them", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("vary", "Origin");
    });
    app.get("/v", (_req, reply) => {
      reply.header("vary", "Accept-Encoding");
      return reply.json({ ok: true });
    });

    const { wire, inject } = await bothWays(app, "/v", ["vary"]);
    const expected = { status: 200, vary: "Accept-Encoding, Origin" };
    expect(inject).toEqual(expected);
    expect(wire).toEqual(expected);
  });

  it("sends a key set straight on reply.headers lower-cased and trims spaces around its value", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.headers["X-Direct"] = "yes";
      reply.headers["x-padded"] = "  padded value \t";
    });
    app.get("/d", (_req, reply) => reply.json({ ok: true }));

    const { wire, inject } = await bothWays(app, "/d", ["x-direct", "x-padded"]);
    const expected = { status: 200, "x-direct": "yes", "x-padded": "padded value" };
    expect(inject).toEqual(expected);
    expect(wire).toEqual(expected);
    // An HTTP client strips the spaces itself, so check the bytes that were sent.
    const head = await rawHead((server as TestServer).port, "/d");
    expect(head).toContain("\r\nx-padded: padded value\r\n");
    expect(head).toContain("\r\nx-direct: yes\r\n");
  });

  it("leaves the response alone when the hook sets what it already carries", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("x-same", "1");
    });
    app.get("/s", (_req, reply) => {
      reply.header("x-same", "1");
      return reply.status(202).json({ ok: true });
    });

    const { wire, inject } = await bothWays(app, "/s", ["x-same", "content-length"]);
    expect(inject).toMatchObject({ status: 202, "x-same": "1" });
    expect(wire).toEqual({ status: 202, "x-same": "1", "content-length": "11" });
  });
});
