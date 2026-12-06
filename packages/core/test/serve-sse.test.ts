// @celsian/core -- SSE responses under serve() on Node, over real sockets
//
// Pins what a client receives from createSSEStream and createSSEHub: the
// exact bytes (headers, event framing, one HTTP chunk per event), events sent
// before and after the handler returns, custom and hook headers, heartbeats,
// onClose and hub membership when the client leaves, a slow reader that
// stalls the socket, a channel closed before the handler returns followed by
// another request on the same socket, and HEAD.

import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";
import { createSSEHub, createSSEStream } from "../src/sse.js";

let server: ServeResult | undefined;
let port = 0;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

async function listen(app: CelsianApp): Promise<void> {
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    handleFatalErrors: false,
    shutdownTimeout: 200,
    onReady: (info) => {
      port = info.port;
    },
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Open a socket, send the request, and collect the reply as latin1 text with the Date header removed. */
function open(request: string): {
  socket: Socket;
  text: () => string;
  until: (fn: (t: string) => boolean) => Promise<string>;
} {
  const socket = connect(port, "127.0.0.1");
  let text = "";
  const waiters: Array<() => void> = [];
  socket.on("data", (data) => {
    text += data.toString("latin1");
    for (const wake of waiters.splice(0)) wake();
  });
  socket.on("error", () => {});
  socket.write(request);
  const clean = () => text.replace(/\r\ndate: [^\r]*/gi, "");
  return {
    socket,
    text: clean,
    until: (fn) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out, got: ${JSON.stringify(clean())}`)), 3000);
        const check = () => {
          if (fn(clean())) {
            clearTimeout(timer);
            resolve(clean());
          } else waiters.push(check);
        };
        check();
      }),
  };
}

const GET = (path: string) => `GET ${path} HTTP/1.1\r\nhost: x\r\n\r\n`;

describe("SSE on the wire", () => {
  it("sends headers and one chunk per event, before and after the handler returns", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("x-hook", "1");
    });
    app.get("/sse", (req) => {
      const channel = createSSEStream(req as unknown as Request, { pingInterval: 0, headers: { "x-custom": "yes" } });
      channel.send({ event: "first", id: "1", retry: 2500, data: { n: 1 } });
      channel.send({ data: "two\r\nlines" });
      setTimeout(() => {
        channel.sendData("late");
        channel.close();
      }, 20);
      return channel.response;
    });
    await listen(app);
    const client = open(GET("/sse"));
    const text = await client.until((t) => t.endsWith("0\r\n\r\n"));
    client.socket.destroy();
    expect(text).toMatchInlineSnapshot(`
      "HTTP/1.1 200 OK
      cache-control: no-cache
      connection: keep-alive
      content-type: text/event-stream
      x-custom: yes
      x-hook: 1
      Transfer-Encoding: chunked

      45
      event: first
      id: 1
      retry: 2500
      data: {"n":1}

      data: two
      data: lines


      c
      data: late


      0

      "
    `);
  });

  it("closed before the handler returns: ends the response and serves the next request on the socket", async () => {
    const app = createApp();
    app.get("/done", (req) => {
      const channel = createSSEStream(req as unknown as Request, { pingInterval: 0 });
      channel.sendData("only");
      channel.close();
      return channel.response;
    });
    app.get("/next", () => "next");
    await listen(app);
    const client = open(GET("/done") + GET("/next"));
    const text = await client.until((t) => t.endsWith("next"));
    client.socket.destroy();
    expect(text).toMatchInlineSnapshot(`
      "HTTP/1.1 200 OK
      cache-control: no-cache
      connection: keep-alive
      content-type: text/event-stream
      Transfer-Encoding: chunked

      c
      data: only


      0

      HTTP/1.1 200 OK
      content-type: text/plain; charset=utf-8
      content-length: 4
      Connection: keep-alive
      Keep-Alive: timeout=5

      next"
    `);
  });

  it("answers HEAD with the headers and no body", async () => {
    const app = createApp();
    app.get("/sse", (req) => {
      const channel = createSSEStream(req as unknown as Request, { pingInterval: 0 });
      channel.sendData("hidden");
      channel.close();
      return channel.response;
    });
    await listen(app);
    const client = open("HEAD /sse HTTP/1.1\r\nhost: x\r\n\r\n");
    const text = await client.until((t) => t.endsWith("\r\n\r\n"));
    await sleep(50);
    client.socket.destroy();
    expect(client.text()).toBe(text);
    expect(text).toMatchInlineSnapshot(`
      "HTTP/1.1 200 OK
      cache-control: no-cache
      connection: keep-alive
      content-type: text/event-stream

      "
    `);
  });
});

describe("SSE connection lifetime", () => {
  it("sends heartbeats, and closes the channel once when the client leaves", async () => {
    const app = createApp();
    const onClose = vi.fn();
    let channel: ReturnType<typeof createSSEStream> | undefined;
    app.get("/sse", (req) => {
      channel = createSSEStream(req as unknown as Request, { pingInterval: 25, onClose });
      return channel.response;
    });
    await listen(app);
    const client = open(GET("/sse"));
    const text = await client.until((t) => t.split(": ping\n\n").length > 2);
    expect(text.slice(text.indexOf("\r\n\r\n") + 4)).toMatch(/^(8\r\n: ping\n\n\r\n){2,}$/);
    expect(onClose).not.toHaveBeenCalled();
    client.socket.destroy();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(channel?.open).toBe(false);
    await sleep(60);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hub.subscribe(request).response: broadcasts to every client and drops the ones that leave", async () => {
    const app = createApp();
    const hub = createSSEHub();
    app.get("/events", (req) => hub.subscribe(req as unknown as Request, { pingInterval: 0 }).response);
    await listen(app);
    const a = open(GET("/events"));
    const b = open(GET("/events"));
    await vi.waitFor(() => expect(hub.size).toBe(2));
    hub.broadcast({ event: "update", data: { count: 42 } });
    const frame = 'event: update\ndata: {"count":42}\n\n';
    await a.until((t) => t.includes(frame));
    await b.until((t) => t.includes(frame));
    a.socket.destroy();
    await vi.waitFor(() => expect(hub.size).toBe(1));
    hub.broadcastData("after");
    hub.closeAll();
    const rest = await b.until((t) => t.endsWith("0\r\n\r\n"));
    b.socket.destroy();
    expect(rest.slice(rest.indexOf("\r\n\r\n") + 4)).toMatchInlineSnapshot(`
      "22
      event: update
      data: {"count":42}


      d
      data: after


      0

      "
    `);
  });

  it("delivers every event in order to a reader that stalls the socket", async () => {
    const app = createApp();
    const count = 3000;
    const payload = "p".repeat(1000);
    let sentAll = false;
    app.get("/flood", (req) => {
      const channel = createSSEStream(req as unknown as Request, { pingInterval: 0 });
      setTimeout(() => {
        for (let i = 0; i < count; i++) channel.send({ id: String(i), data: payload });
        sentAll = true;
        channel.close();
      }, 10);
      return channel.response;
    });
    await listen(app);
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    const chunks: Buffer[] = [];
    socket.write(GET("/flood"));
    socket.pause();
    socket.on("data", (data) => chunks.push(data as Buffer));
    await vi.waitFor(() => expect(sentAll).toBe(true));
    await sleep(50);
    socket.resume();
    await vi.waitFor(() => expect(Buffer.concat(chunks).toString("latin1").endsWith("0\r\n\r\n")).toBe(true), {
      timeout: 5000,
    });
    socket.destroy();
    const text = Buffer.concat(chunks).toString("latin1");
    const ids = [...text.matchAll(/id: (\d+)\n/g)].map((m) => Number(m[1]));
    expect(ids.length).toBe(count);
    expect(ids.every((id, i) => id === i)).toBe(true);
  });

  it("once finished, does not hold up a graceful shutdown", async () => {
    const app = createApp();
    app.get("/sse", (req) => {
      const channel = createSSEStream(req as unknown as Request, { pingInterval: 0 });
      setTimeout(() => {
        channel.sendData("bye");
        channel.close();
      }, 10);
      return channel.response;
    });
    server = await serve(app, {
      port: 0,
      host: "127.0.0.1",
      handleFatalErrors: false,
      shutdownTimeout: 5000,
      onReady: (info) => {
        port = info.port;
      },
    });
    const client = open(GET("/sse"));
    await client.until((t) => t.endsWith("0\r\n\r\n"));
    client.socket.destroy();
    const started = Date.now();
    await server.close();
    server = undefined;
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("SSE read as a Web stream", () => {
  it("keeps every frame in order through inject()", async () => {
    const app = createApp();
    app.get("/sse", (req) => {
      const channel = createSSEStream(req as unknown as Request, { pingInterval: 0 });
      channel.sendData("a");
      channel.sendData("b");
      setTimeout(() => {
        channel.sendData("c");
        channel.close();
      }, 10);
      return channel.response;
    });
    const res = await app.inject({ method: "GET", url: "/sse" });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toBe("data: a\n\ndata: b\n\ndata: c\n\n");
  });
});
