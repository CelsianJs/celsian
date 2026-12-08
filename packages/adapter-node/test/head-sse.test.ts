// @celsian/adapter-node -- an SSE route answered under HEAD closes its channel
//
// The adapter answers HEAD through app.handle(), which drops the GET route's
// body. Dropping an SSE body without cancelling it left the channel open after
// the response and after the client left: onClose never ran and later frames
// queued in memory.

import type { Server } from "node:http";
import { connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../core/src/app.js";
import { createSSEStream, type SSEChannel } from "../../core/src/sse.js";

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

describe("adapter-node HEAD on an SSE route", () => {
  it("sends the headers, then closes the channel once and discards later frames", async () => {
    const app = createApp();
    const onClose = vi.fn();
    let channel: SSEChannel | undefined;
    app.get("/sse", (req) => {
      channel = createSSEStream(req as unknown as Request, { pingInterval: 0, onClose });
      channel.sendData("before");
      return channel.response;
    });
    const port = await start(app);

    const socket = connect(port, "127.0.0.1");
    let text = "";
    const head = new Promise<string>((resolve, reject) => {
      socket.on("data", (chunk) => {
        text += chunk.toString("latin1");
        if (text.includes("\r\n\r\n")) resolve(text);
      });
      socket.once("error", reject);
    });
    socket.write("HEAD /sse HTTP/1.1\r\nhost: x\r\n\r\n", "latin1");
    expect(await head).toMatch(/^HTTP\/1\.1 200 OK\r\n[\s\S]*content-type: text\/event-stream\r\n/i);
    socket.destroy();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    if (channel === undefined) throw new Error("route did not run");
    expect(channel.open).toBe(false);
    channel.sendData("after");
    const body = channel.response.body;
    if (body === null) throw new Error("SSE response has no body");
    expect((await body.getReader().read()).done).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
