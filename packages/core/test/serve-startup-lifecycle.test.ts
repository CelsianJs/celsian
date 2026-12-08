// @celsian/core, ownership of resources across listen, rollback and shutdown

import { getEventListeners } from "node:events";
import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { ServeListenError, type ServeResult, serve } from "../src/serve.js";

const events = ["SIGINT", "SIGTERM", "uncaughtException", "unhandledRejection"] as const;
const listeners = () => events.map((event) => process.listeners(event));
const host = "127.0.0.1";

it("leaves queued work and user listeners alone on bind failure, then starts on retry", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, host, resolve);
  });
  const address = blocker.address();
  if (address === null || typeof address === "string") throw new Error("expected a TCP listener");

  const userSignal = () => {};
  const userAbort = () => {};
  process.on("SIGTERM", userSignal);
  const controller = new AbortController();
  controller.signal.addEventListener("abort", userAbort);

  const before = listeners();
  const app = createApp();
  const worked = vi.fn(async () => {});
  app.task({ name: "work", handler: worked });
  const pop = vi.spyOn(app.queue, "pop");
  const startCron = vi.spyOn(app, "startCron");
  const onReady = vi.fn();
  const onShutdown = vi.fn();
  let server: ServeResult | undefined;

  try {
    await app.enqueue("work", { value: 1 });
    await expect(
      serve(app, { host, port: address.port, signal: controller.signal, onReady, onShutdown }),
    ).rejects.toBeInstanceOf(ServeListenError);
    expect(listeners()).toEqual(before);
    expect(getEventListeners(controller.signal, "abort")).toEqual([userAbort]);
    expect(pop).not.toHaveBeenCalled();
    expect(worked).not.toHaveBeenCalled();
    expect(startCron).not.toHaveBeenCalled();
    expect(await app.queue.size()).toBe(1);
    expect(onReady).not.toHaveBeenCalled();
    expect(onShutdown).not.toHaveBeenCalled();

    app.get("/health", () => ({ ok: true }));
    server = await serve(app, { host, port: 0, signal: controller.signal, onReady, onShutdown });
    expect(onReady).toHaveBeenCalledOnce();
    expect(startCron).toHaveBeenCalledOnce();
    expect(listeners().map((list, index) => list.length - before[index].length)).toEqual([1, 1, 1, 1]);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(2);
    const response = await fetch(`http://${host}:${onReady.mock.calls[0][0].port}/health`);
    expect(await response.json()).toEqual({ ok: true });
    await vi.waitFor(() => expect(worked).toHaveBeenCalledOnce());

    controller.abort();
    await server.close();
    expect(onShutdown).toHaveBeenCalledOnce();
    expect(listeners()).toEqual(before);
    expect(getEventListeners(controller.signal, "abort")).toEqual([userAbort]);
  } finally {
    await server?.close();
    await app.stopWorker();
    app.stopCron();
    process.off("SIGTERM", userSignal);
    controller.signal.removeEventListener("abort", userAbort);
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

it("closes the listener and detaches its handlers when onReady throws", async () => {
  const app = createApp();
  const controller = new AbortController();
  const before = listeners();
  const failure = new Error("ready callback failed");
  let port = 0;
  await expect(
    serve(app, {
      host,
      port,
      signal: controller.signal,
      onReady(info) {
        port = info.port;
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(port).toBeGreaterThan(0);
  expect(listeners()).toEqual(before);
  expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  const retry = await serve(app, { host, port });
  await retry.close();
});

it("detaches handlers even when the shutdown hook rejects", async () => {
  const before = listeners();
  const controller = new AbortController();
  const failure = new Error("shutdown callback failed");
  const server = await serve(createApp(), {
    host,
    port: 0,
    signal: controller.signal,
    onShutdown: () => {
      throw failure;
    },
  });
  await expect(server.close()).rejects.toBe(failure);
  expect(listeners()).toEqual(before);
  expect(getEventListeners(controller.signal, "abort")).toEqual([]);
});
