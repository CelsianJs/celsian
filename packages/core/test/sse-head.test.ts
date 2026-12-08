// @celsian/core -- An SSE route answered under HEAD closes its channel
//
// HEAD gets the GET route's headers and no body. The body the route built is
// dropped, so it has to be cancelled: an SSE channel whose body is never read
// or cancelled stays open after the response and after the client leaves.
// `onClose` never ran, every later `send()` queued a frame nobody would read,
// and a hub kept the subscriber (and broadcast to it) for good.
//
// Each case reads the dropped body afterwards: a closed channel's body reports
// done, while a leaked one hands back every frame sent since.

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";
import { createSSEHub, createSSEStream, type SSEChannel, type SSEHub } from "../src/sse.js";

let server: ServeResult | undefined;
let hub: SSEHub | undefined;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  hub?.closeAll();
  hub = undefined;
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

/** Serve `app` and send one HEAD request over a socket; resolves with the response head once it arrives. */
async function headOverSocket(app: CelsianApp, path: string): Promise<string> {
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
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  let text = "";
  const head = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out, got: ${JSON.stringify(text)}`)), 3000);
    socket.on("data", (data) => {
      text += data.toString("latin1");
      if (text.includes("\r\n\r\n")) {
        clearTimeout(timer);
        resolve(text);
      }
    });
  });
  socket.write(`HEAD ${path} HTTP/1.1\r\nhost: x\r\n\r\n`);
  const result = await head;
  socket.destroy();
  return result;
}

/** A GET route that opens a channel, sends one frame, and leaves the channel open. */
function sseApp(onClose: () => void): { app: CelsianApp; channel: () => SSEChannel } {
  const app = createApp();
  let channel: SSEChannel | undefined;
  app.get("/sse", (req) => {
    channel = createSSEStream(req as unknown as Request, { pingInterval: 0, onClose });
    channel.sendData("before");
    return channel.response;
  });
  return {
    app,
    channel: () => {
      if (channel === undefined) throw new Error("route did not run");
      return channel;
    },
  };
}

/** After HEAD: the channel is closed, `send()` is a no-op, and the dropped body has nothing queued. */
async function expectClosed(channel: SSEChannel, onClose: ReturnType<typeof vi.fn>): Promise<void> {
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(channel.open).toBe(false);
  channel.sendData("after");
  channel.sendData("after again");
  const body = channel.response.body;
  if (body === null) throw new Error("SSE response has no body");
  const read = await body.getReader().read();
  expect(read.done).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
}

describe("SSE route under HEAD", () => {
  it("closes the channel once over a real socket", async () => {
    const onClose = vi.fn();
    const { app, channel } = sseApp(onClose);
    const head = await headOverSocket(app, "/sse");
    expect(head).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(head.toLowerCase()).toContain("content-type: text/event-stream");
    expect(head.endsWith("\r\n\r\n")).toBe(true);
    await expectClosed(channel(), onClose);
  });

  it("closes the channel once through inject()", async () => {
    const onClose = vi.fn();
    const { app, channel } = sseApp(onClose);
    const res = await app.inject({ method: "HEAD", url: "/sse" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toBe("");
    await expectClosed(channel(), onClose);
  });

  it("closes the channel once through the fetch handler", async () => {
    const onClose = vi.fn();
    const { app, channel } = sseApp(onClose);
    const res = await app.fetch(new Request("http://localhost/sse", { method: "HEAD" }));
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    await expectClosed(channel(), onClose);
  });

  it("closes the channel when the GET route fails and its error handler returns an SSE body", async () => {
    const onClose = vi.fn();
    const app = createApp();
    let channel: SSEChannel | undefined;
    app.setErrorHandler((_error, req) => {
      channel = createSSEStream(req as unknown as Request, { pingInterval: 0, onClose });
      return channel.response;
    });
    app.get("/sse", () => {
      throw new Error("boom");
    });
    const res = await app.inject({ method: "HEAD", url: "/sse" });
    expect(res.status).toBe(200);
    if (channel === undefined) throw new Error("error handler did not run");
    await expectClosed(channel, onClose);
  });

  it("drops the subscriber from a hub over a real socket", async () => {
    hub = createSSEHub();
    const app = createApp();
    const onClose = vi.fn();
    let channel: SSEChannel | undefined;
    app.get("/events", (req) => {
      channel = (hub as SSEHub).subscribe(req as unknown as Request, { pingInterval: 0, onClose });
      return channel.response;
    });
    await headOverSocket(app, "/events");
    await vi.waitFor(() => expect(hub?.size).toBe(0));
    if (channel === undefined) throw new Error("route did not run");
    hub.broadcastData("to nobody");
    await expectClosed(channel, onClose);
  });

  it("drops the subscriber from a hub through inject()", async () => {
    hub = createSSEHub();
    const app = createApp();
    const onClose = vi.fn();
    let channel: SSEChannel | undefined;
    app.get("/events", (req) => {
      channel = (hub as SSEHub).subscribe(req as unknown as Request, { pingInterval: 0, onClose });
      return channel.response;
    });
    await app.inject({ method: "HEAD", url: "/events" });
    expect(hub.size).toBe(0);
    if (channel === undefined) throw new Error("route did not run");
    hub.broadcastData("to nobody");
    await expectClosed(channel, onClose);
  });

  it("leaves GET alone: the channel stays open until the client reads or leaves", async () => {
    const onClose = vi.fn();
    const { app, channel } = sseApp(onClose);
    const res = await app.inject({ method: "GET", url: "/sse" });
    expect(channel().open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    const reader = res.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toBe("data: before\n\n");
    await reader?.cancel();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
