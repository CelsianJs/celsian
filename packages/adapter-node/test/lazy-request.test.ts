// @celsian/adapter-node -- the request the adapter hands the app, over a real socket

import type { Server } from "node:http";
import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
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

async function start(app: ReturnType<typeof createApp>): Promise<number> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  serve(app, { host: "127.0.0.1", port: 0 });
  const server = servers[servers.length - 1];
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  log.mockRestore();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return address.port;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** Send one raw HTTP/1.1 request and resolve with the first response chunk; leaves the socket open. */
function send(port: number, request: string) {
  const socket = connect(port, "127.0.0.1");
  const first = new Promise<string>((resolve, reject) => {
    socket.once("data", (chunk) => resolve(chunk.toString("latin1")));
    socket.once("error", reject);
  });
  socket.write(request, "latin1");
  return { socket, first };
}

describe("adapter-node request", () => {
  it("has a signal that stops following the connection once the response is written", async () => {
    const app = createApp();
    let seen: Request | undefined;
    app.get("/keep", (req, reply) => {
      seen = req as unknown as Request;
      return reply.send("ok");
    });
    const port = await start(app);
    const { socket, first } = send(port, "GET /keep HTTP/1.1\r\nHost: x\r\n\r\n");
    expect(await first).toMatch(/^HTTP\/1\.1 200/);
    // The client closes the keep-alive socket after the response; the signal is first read later.
    socket.destroy();
    await delay(50);
    expect(seen?.signal.aborted).toBe(false);
  });

  it("aborts the signal when the client goes away mid-request", async () => {
    const app = createApp();
    let aborted: Promise<boolean> | undefined;
    app.get("/slow", (req) => {
      const signal = (req as unknown as Request).signal;
      aborted = new Promise((resolve) => signal.addEventListener("abort", () => resolve(true)));
      return new Promise(() => {});
    });
    const port = await start(app);
    const socket = connect(port, "127.0.0.1");
    socket.write("GET /slow HTTP/1.1\r\nHost: x\r\n\r\n");
    await vi.waitFor(() => expect(aborted).toBeDefined());
    socket.destroy();
    await expect(aborted).resolves.toBe(true);
  });

  it("reads a JSON body and refuses a second read, like the eager Request", async () => {
    const app = createApp();
    app.post("/echo", async (req, reply) => {
      const request = req as unknown as Request;
      const body = req.parsedBody;
      const again = await request.text().then(
        () => "read",
        (error: Error) => error.name,
      );
      return reply.json({ body, again, used: request.bodyUsed });
    });
    const port = await start(app);
    const payload = JSON.stringify({ a: 1 });
    const { socket, first } = send(
      port,
      `POST /echo HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n${payload}`,
    );
    const response = await first;
    socket.destroy();
    expect(response).toMatch(/^HTTP\/1\.1 200/);
    expect(response).toContain('{"body":{"a":1},"again":"TypeError","used":true}');
  });
});
