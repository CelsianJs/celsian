// @celsian/adapter-node -- the fallback 500 when Node refuses a response header
//
// A header assigned straight to `reply.headers` skips `reply.header()`'s check,
// so Node's writer is the first to refuse a control character in it. The
// adapter then sends its own 500. That 500 went out as `500 OK` (writeHead had
// taken the 200's status message) and carried headers the failed response had
// already staged.

import type { Server } from "node:http";
import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../core/src/app.js";

const servers: Server[] = [];
vi.mock("node:http", async (importOriginal) => {
  const http = await importOriginal<typeof import("node:http")>();
  return {
    ...http,
    createServer: (...args: Parameters<typeof http.createServer>) => {
      const server = http.createServer(...args);
      servers.push(server);
      return server;
    },
  };
});

const { serve } = await import("../src/index.js");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function get(app: ReturnType<typeof createApp>, path: string): Promise<string> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  serve(app, { host: "127.0.0.1", port: 0 });
  const server = servers[servers.length - 1];
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  log.mockRestore();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return new Promise<string>((resolve, reject) => {
    const socket = connect(address.port, "127.0.0.1");
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk.toString("latin1");
    });
    socket.once("error", reject);
    socket.once("end", () => resolve(text.replace(/\r\ndate: [^\r]*/gi, "")));
    socket.write(`GET ${path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`, "latin1");
  });
}

describe("adapter-node fallback 500", () => {
  it("has a 500 status line and no staged headers after writeHead refuses a header", async () => {
    const app = createApp();
    app.get("/fast", (_req, reply) => {
      reply.headers["x-bad"] = "a\x01b";
      return reply.json({ ok: true });
    });
    const text = await get(app, "/fast");
    expect(text).toBe(
      "HTTP/1.1 500 Internal Server Error\r\nconnection: close\r\nContent-Length: 21\r\n\r\nInternal Server Error",
    );
  });

  it("drops the headers a streamed response staged before the refused one", async () => {
    const app = createApp();
    app.get("/stream", () => new Response("hi", { headers: { "content-language": "en", "x-bad": "a\x01b" } }));
    const text = await get(app, "/stream");
    expect(text).toMatch(/^HTTP\/1\.1 500 Internal Server Error\r\n/);
    expect(text.toLowerCase()).not.toContain("content-language");
    expect(text.toLowerCase()).not.toContain("content-type");
    expect(text.endsWith("\r\n\r\nInternal Server Error")).toBe(true);
  });
});
