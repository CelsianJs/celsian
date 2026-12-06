// @celsian/core -- request.signal under a timeout, built lazily
//
// The combined transport+timeout signal is created on first read (building it
// eagerly with AbortSignal.any() cost ~5µs on every request). These cases pin
// that a late first read sees exactly what an eagerly built signal would have.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";

afterEach(() => vi.unstubAllGlobals());

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.each([false, true])("request.signal read late (AbortSignal.any missing: %s)", (fallback) => {
  it("is already aborted with the 504 when first read after the timeout fired", async () => {
    if (fallback) vi.stubGlobal("AbortSignal", { any: undefined });
    const app = createApp({ requestTimeout: 20 });
    let seen: AbortSignal | undefined;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    app.get("/late", async (req) => {
      await gate;
      seen = req.signal; // first read, after the timeout
      return "late";
    });

    const response = await app.handle(new Request("http://localhost/late"));
    expect(response.status).toBe(504);
    release();
    await tick(5);
    expect(seen?.aborted).toBe(true);
    expect((seen?.reason as { statusCode?: number } | undefined)?.statusCode).toBe(504);
  });

  it("reports the transport's reason when the client left before the timeout", async () => {
    if (fallback) vi.stubGlobal("AbortSignal", { any: undefined });
    const app = createApp({ requestTimeout: 30 });
    const transport = new AbortController();
    let seen: AbortSignal | undefined;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    app.get("/gone", async (req) => {
      await gate;
      seen = req.signal;
      return "late";
    });

    const pending = app.handle(new Request("http://localhost/gone", { signal: transport.signal }));
    transport.abort("client disconnected");
    expect((await pending).status).toBe(504);
    release();
    await tick(5);
    expect(seen?.aborted).toBe(true);
    expect(seen?.reason).toBe("client disconnected");
  });

  it("reports the timeout's reason when the client left after the timeout", async () => {
    if (fallback) vi.stubGlobal("AbortSignal", { any: undefined });
    const app = createApp({ requestTimeout: 10 });
    const transport = new AbortController();
    let seen: AbortSignal | undefined;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    app.get("/order", async (req) => {
      await gate;
      seen = req.signal;
      return "late";
    });

    const response = await app.handle(new Request("http://localhost/order", { signal: transport.signal }));
    expect(response.status).toBe(504);
    transport.abort("client disconnected");
    release();
    await tick(5);
    expect((seen?.reason as { statusCode?: number } | undefined)?.statusCode).toBe(504);
  });
});

describe("request.signal without a timeout firing", () => {
  it("is the transport's signal state when read, and not aborted on a normal request", async () => {
    const app = createApp();
    app.get("/ok", (req) => ({ aborted: req.signal.aborted }));
    const res = await app.handle(new Request("http://localhost/ok"));
    expect(await res.json()).toEqual({ aborted: false });
  });

  it("can be replaced by assignment, as an own property could", async () => {
    const app = createApp();
    const replacement = AbortSignal.abort("replaced");
    app.addHook("onRequest", (req) => {
      (req as { signal: AbortSignal }).signal = replacement;
    });
    app.get("/swap", (req) => ({ same: req.signal === replacement }));
    const res = await app.handle(new Request("http://localhost/swap"));
    expect(await res.json()).toEqual({ same: true });
  });
});
