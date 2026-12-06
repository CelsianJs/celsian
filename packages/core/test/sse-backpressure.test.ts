// @celsian/core -- SSE backpressure: a producer can wait for a slow client
//
// send() returns false once frames queue for a client that is not reading,
// drain() resolves when they have gone out, and maxBufferedBytes bounds what
// one slow client can hold. Checked over a real socket on serve() (frames are
// written to the Node response) and on the Web stream path (Bun, Deno,
// Workers, app.handle).

import { connect, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createSSEStream } from "../src/sse.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;
let socket: Socket | undefined;

afterEach(async () => {
  socket?.destroy();
  socket = undefined;
  await server?.close();
  server = undefined;
});

const FRAME = "x".repeat(16 * 1024);
const MAX_FRAMES = 4000; // 64 MiB: far more than loopback buffers hold

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Open the stream on a socket that does not read until resumed. */
function pausedClient(port: number): Socket {
  const client = connect(port, "127.0.0.1");
  client.write("GET /events HTTP/1.1\r\nHost: x\r\n\r\n");
  client.pause();
  return client;
}

describe("SSE backpressure on serve()", () => {
  it("send() returns false for a client that is not reading, and drain() waits for it", async () => {
    const stopped = deferred<{ sent: number; queued: number }>();
    const finished = deferred<void>();
    const app = createApp();
    app.get("/events", (req) => {
      const channel = createSSEStream(req, { pingInterval: 0 });
      setTimeout(async () => {
        let sent = 0;
        while (sent < MAX_FRAMES) {
          sent++;
          if (!channel.send({ id: String(sent), data: FRAME })) break;
        }
        stopped.resolve({ sent, queued: channel.bufferedAmount });
        await channel.drain();
        channel.close();
        finished.resolve();
      }, 0);
      return channel.response;
    });
    server = await startServer(app, { shutdownTimeout: 200 });
    socket = pausedClient(server.port);

    const { sent, queued } = await stopped.promise;
    expect(sent).toBeLessThan(MAX_FRAMES);
    // What waits in the process stays within a few frames of the high-water
    // mark (Node's own response and socket buffers decide the exact point),
    // instead of the 64 MiB the loop would otherwise have queued.
    expect(queued).toBeGreaterThanOrEqual(16_384);
    expect(queued).toBeLessThan(8 * FRAME.length);

    // The SSE response keeps the connection alive, so the end of the stream
    // is the last chunk of the chunked body, not the end of the socket.
    let received = "";
    const ended = deferred<void>();
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      received += chunk;
      if (received.endsWith("\r\n0\r\n\r\n")) ended.resolve();
    });
    socket.resume();
    await finished.promise;
    await ended.promise;

    // Every frame the producer sent arrives, in order: the client loses nothing.
    const ids = [...received.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids).toEqual(Array.from({ length: sent }, (_, i) => i + 1));
  });

  it("closes the channel and drops its queue once a slow client passes maxBufferedBytes", async () => {
    const outcome = deferred<{ sent: number; open: boolean; closed: boolean }>();
    const app = createApp();
    app.get("/events", (req) => {
      let closed = false;
      const channel = createSSEStream(req, {
        pingInterval: 0,
        maxBufferedBytes: 256 * 1024,
        onClose: () => {
          closed = true;
        },
      });
      setTimeout(() => {
        let sent = 0;
        // Ignores send()'s answer, as a producer written before backpressure would.
        while (channel.open && sent < MAX_FRAMES) {
          sent++;
          channel.send({ data: FRAME });
        }
        outcome.resolve({ sent, open: channel.open, closed });
      }, 0);
      return channel.response;
    });
    server = await startServer(app, { shutdownTimeout: 200 });
    socket = pausedClient(server.port);
    const gone = new Promise((resolve) => socket?.once("close", resolve));
    socket.on("error", () => {});
    socket.resume();
    socket.pause();

    const { sent, open, closed } = await outcome.promise;
    expect(sent).toBeLessThan(MAX_FRAMES);
    expect(open).toBe(false);
    expect(closed).toBe(true);
    socket.resume();
    await gone;
  });
});

describe("SSE backpressure on the Web stream path", () => {
  it("counts queued bytes, returns false at highWaterMark, and drains when the reader catches up", async () => {
    const channel = createSSEStream(new Request("http://localhost/events"), { pingInterval: 0, highWaterMark: 1024 });
    const reader = (channel.response.body as ReadableStream<Uint8Array>).getReader();
    const first = reader.read();
    expect(channel.send({ data: "hello" })).toBe(true);
    expect(new TextDecoder().decode((await first).value)).toBe("data: hello\n\n");

    const big = "y".repeat(600);
    expect(channel.send({ data: big })).toBe(true);
    expect(channel.send({ data: big })).toBe(false);
    expect(channel.bufferedAmount).toBe(2 * (big.length + 8));

    let drained = false;
    const drain = channel.drain().then(() => {
      drained = true;
    });
    await reader.read();
    await reader.read();
    expect(drained).toBe(false);
    const next = reader.read();
    await drain;
    expect(drained).toBe(true);
    expect(channel.bufferedAmount).toBe(0);

    channel.close();
    expect((await next).done).toBe(true);
  });

  it("resolves drain() at once when nothing waits, and when the channel closes", async () => {
    const channel = createSSEStream(new Request("http://localhost/events"), { pingInterval: 0, highWaterMark: 10 });
    await channel.drain();
    expect(channel.send({ data: "more than ten bytes" })).toBe(false);
    const waiting = channel.drain();
    channel.close();
    await waiting;
    expect(channel.send({ data: "after close" })).toBe(false);
  });
});
