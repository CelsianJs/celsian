// @celsian/core -- Real Bun shutdown coverage. Run after pnpm build.
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp, serve } from "./dist/index.js";

const host = "127.0.0.1";
const events = ["SIGINT", "SIGTERM", "uncaughtException", "unhandledRejection"] as const;
const listeners = () => events.map((event) => process.listeners(event));

for (const mode of ["hook", "natural", "deadline", "zero"] as const) {
  const app = createApp();
  const arrived = Promise.withResolvers<void>();
  const requestGate = Promise.withResolvers<void>();
  const hookStarted = Promise.withResolvers<void>();
  const hookGate = Promise.withResolvers<void>();
  const controller = new AbortController();
  const before = listeners();
  const stops: string[] = [];
  const stopWorker = app.stopWorker.bind(app);
  const stopCron = app.stopCron.bind(app);
  app.stopWorker = async () => {
    await stopWorker();
    stops.push("worker");
  };
  app.stopCron = () => {
    stopCron();
    stops.push("cron");
  };
  app.cron("tick", "* * * * *", () => {});
  app.get("/", async () => {
    arrived.resolve();
    await requestGate.promise;
    return "drained";
  });

  let port = 0;
  const server = await serve(app, {
    host,
    port,
    signal: controller.signal,
    shutdownTimeout: { hook: 1000, natural: undefined, deadline: 150, zero: 0 }[mode],
    onReady: (info) => {
      port = info.port;
    },
    async onShutdown() {
      stops.push("hook");
      hookStarted.resolve();
      if (mode === "hook") requestGate.resolve();
      if (mode === "deadline") await hookGate.promise;
    },
  });
  const response = fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(3000) });
  void response.catch(() => {});

  try {
    await Promise.race([arrived.promise, response]);
    const started = performance.now();
    if (mode === "natural") controller.abort();
    const closed = server.close();
    void closed.catch(() => {});
    assert.equal(server.close(), closed);

    if (mode === "deadline" || mode === "zero") {
      await assert.rejects(response, (error: unknown) => error instanceof Error && error.name !== "TimeoutError");
      if (mode === "deadline") {
        assert.ok(performance.now() - started >= 120, "the active socket closed before its grace period");
        await hookStarted.promise;
        assert.equal(await Promise.race([closed, Promise.resolve("hook still running")]), "hook still running");
        hookGate.resolve();
      }
    } else {
      if (mode === "natural") {
        await sleep(25);
        requestGate.resolve();
      }
      const result = await response;
      assert.equal(result.status, 200);
      assert.equal(await result.text(), "drained");
    }

    await closed;
    assert.equal(server.close(), closed);
    assert.deepEqual(stops, ["worker", "cron", "hook"]);
    assert.deepEqual(listeners(), before);
    assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
  } finally {
    requestGate.resolve();
    hookGate.resolve();
    await server.close();
  }
  console.log(`[core] Bun shutdown: ${mode} OK`);
}
