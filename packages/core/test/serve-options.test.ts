// @celsian/core -- serve() parsePort, HOST/env defaults, and Bun/Deno runtime dispatch branches

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { serve } from "../src/serve.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("serve() parsePort and runtime dispatch", () => {
  it("resolves PORT env var across empty, valid, NaN, negative, and >65535 values via Bun runtime path", async () => {
    const app = createApp();
    app.ws("/chat", { open() {} });
    await app.ready();

    const seen: Array<{ port: number; hostname: string }> = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const globals = globalThis as Record<string, unknown>;
    const prevBun = globals.Bun;
    const prevPort = process.env.PORT;
    const prevHost = process.env.HOST;
    const prevNodeEnv = process.env.NODE_ENV;

    globals.Bun = {
      serve(opts: { port: number; hostname: string; fetch: unknown }) {
        seen.push({ port: opts.port, hostname: opts.hostname });
        return {
          port: opts.port,
          stop: vi.fn(async () => {}),
        };
      },
    };

    try {
      delete process.env.HOST;
      process.env.NODE_ENV = "development";

      for (const raw of ["", "4567", "not-a-port", "-1", "70000"]) {
        process.env.PORT = raw;
        const onReady = vi.fn();
        const handle = await serve(app, { handleFatalErrors: false, onReady });
        expect(onReady).toHaveBeenCalledTimes(1);
        await handle.close();
      }

      // Production default host is 0.0.0.0; explicit HOST overrides it
      delete process.env.PORT;
      process.env.NODE_ENV = "production";
      const prodHandle = await serve(app, { handleFatalErrors: false });
      await prodHandle.close();

      process.env.HOST = "127.0.0.2";
      const hostHandle = await serve(app, { handleFatalErrors: false, shutdownTimeout: 0 });
      await hostHandle.close();

      expect(warnSpy).toHaveBeenCalled();
    } finally {
      if (prevBun === undefined) delete globals.Bun;
      else globals.Bun = prevBun;
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
      if (prevHost === undefined) delete process.env.HOST;
      else process.env.HOST = prevHost;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }

    expect(seen).toEqual([
      { port: 3000, hostname: "127.0.0.1" },
      { port: 4567, hostname: "127.0.0.1" },
      { port: 3000, hostname: "127.0.0.1" },
      { port: 3000, hostname: "127.0.0.1" },
      { port: 3000, hostname: "127.0.0.1" },
      { port: 3000, hostname: "0.0.0.0" },
      { port: 3000, hostname: "127.0.0.2" },
    ]);
  });

  it("dispatches to Deno.serve with signal registration, teardown, and abort signal", async () => {
    const app = createApp();
    app.ws("/live", { open() {} });
    await app.ready();

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const globals = globalThis as Record<string, unknown>;
    const prevDeno = globals.Deno;
    const added: string[] = [];
    const removed: string[] = [];
    let aborted = false;

    globals.Deno = {
      addSignalListener(sig: string) {
        added.push(sig);
      },
      removeSignalListener(sig: string) {
        removed.push(sig);
      },
      serve(opts: { port: number; hostname: string; signal: AbortSignal; onListen: () => void }) {
        opts.onListen();
        const finished = new Promise<void>((resolve) => {
          opts.signal.addEventListener("abort", () => {
            aborted = true;
            resolve();
          });
        });
        return { addr: { port: opts.port, hostname: opts.hostname }, finished };
      },
    };

    try {
      const onShutdown = vi.fn();
      const onReady = vi.fn();
      const handle = await serve(app, {
        port: 8123,
        host: "127.0.0.1",
        handleFatalErrors: false,
        onReady,
        onShutdown,
      });
      expect(onReady).toHaveBeenCalledWith({ port: 8123, host: "127.0.0.1" });
      expect(added).toEqual(["SIGTERM", "SIGINT"]);

      await handle.close();
      expect(aborted).toBe(true);
      expect(removed).toEqual(["SIGTERM", "SIGINT"]);
      expect(onShutdown).toHaveBeenCalledTimes(1);
    } finally {
      if (prevDeno === undefined) delete globals.Deno;
      else globals.Deno = prevDeno;
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
