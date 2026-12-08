// @celsian/core -- Request timeout tests

import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { json } from "./helpers/json.js";

describe("Request Timeout", () => {
  it.each([false, true])(
    "preserves upstream cancellation after a streaming handler returns (fallback: %s)",
    async (fallback) => {
      const app = createApp();
      const controller = new AbortController();
      const request = new Request("http://localhost/stream", { signal: controller.signal });
      let observed: AbortSignal | undefined;
      app.get("/stream", (req) => {
        observed = req.signal;
        return new Response(new ReadableStream());
      });
      if (fallback) vi.stubGlobal("AbortSignal", { any: undefined });
      try {
        const response = await app.handle(request);
        const reason = new Error("transport closed");
        controller.abort(reason);
        expect(observed?.aborted).toBe(true);
        expect(observed?.reason).toBe(reason);
        await response.body?.cancel();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("preserves an already-aborted transport signal", async () => {
    const app = createApp();
    const controller = new AbortController();
    controller.abort("disconnected");
    app.get("/aborted", (req) => Response.json({ aborted: req.signal.aborted, reason: req.signal.reason }));
    const response = await app.handle(new Request("http://localhost/aborted", { signal: controller.signal }));
    expect(await response.json()).toEqual({ aborted: true, reason: "disconnected" });
  });

  it("aborts the handler on timeout without aborting its upstream signal", async () => {
    const app = createApp({ requestTimeout: 10 });
    const source = new AbortController();
    let observed: AbortSignal | undefined;
    let finish: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    app.get("/timeout-signal", async (req) => {
      observed = req.signal;
      await pending;
      return new Response("late");
    });
    try {
      const response = await app.handle(new Request("http://localhost/timeout-signal", { signal: source.signal }));
      expect(response.status).toBe(504);
      expect(observed?.aborted).toBe(true);
      expect(observed?.reason.statusCode).toBe(504);
      expect(source.signal.aborted).toBe(false);
    } finally {
      finish?.();
    }
  });

  it("should return 504 when handler exceeds timeout", async () => {
    const app = createApp({ requestTimeout: 100 });
    app.get("/slow", async (_req, reply) => {
      await new Promise((r) => setTimeout(r, 500));
      return reply.json({ ok: true });
    });

    const response = await app.inject({ url: "/slow" });
    expect(response.status).toBe(504);
    const body = await json<{ error: string }>(response);
    expect(body.error).toContain("Gateway Timeout");
  });

  it("should not timeout fast handlers", async () => {
    const app = createApp({ requestTimeout: 1000 });
    app.get("/fast", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({ url: "/fast" });
    expect(response.status).toBe(200);
  });

  it("should allow disabling timeout with 0", async () => {
    const app = createApp({ requestTimeout: 0 });
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({ url: "/test" });
    expect(response.status).toBe(200);
  });

  it("default requestTimeout is 30000ms", async () => {
    // It used to check that a fast handler returned 200, which any default
    // (or none) passes. Drive the clock instead.
    vi.useFakeTimers();
    try {
      const app = createApp();
      app.get("/hang", () => new Promise<Response>(() => {}));

      let settled = false;
      const pending = app.inject({ url: "/hang" }).then((response) => {
        settled = true;
        return response;
      });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      // Checked before awaiting, so a wrong default fails here instead of
      // hanging with fake timers still installed.
      expect(settled).toBe(true);
      expect((await pending).status).toBe(504);
    } finally {
      vi.useRealTimers();
    }
  });

  it("504 response includes Gateway Timeout error code", async () => {
    const app = createApp({ requestTimeout: 50 });
    app.get("/timeout-code", async (_req, reply) => {
      await new Promise((r) => setTimeout(r, 300));
      return reply.json({ ok: true });
    });

    const response = await app.inject({ url: "/timeout-code" });
    expect(response.status).toBe(504);
    const body = await json<{ statusCode: number }>(response);
    expect(body.statusCode).toBe(504);
  });

  it("timeout does not affect subsequent requests", async () => {
    const app = createApp({ requestTimeout: 100 });

    app.get("/slow-first", async (_req, reply) => {
      await new Promise((r) => setTimeout(r, 500));
      return reply.json({ ok: true });
    });

    app.get("/fast-second", (_req, reply) => reply.json({ ok: true }));

    // First request times out
    const slowRes = await app.inject({ url: "/slow-first" });
    expect(slowRes.status).toBe(504);

    // Second request should still work fine
    const fastRes = await app.inject({ url: "/fast-second" });
    expect(fastRes.status).toBe(200);
  });

  it("timeout with requestTimeout: 0 allows long-running handlers", async () => {
    const app = createApp({ requestTimeout: 0 });
    app.get("/long", async (_req, reply) => {
      // With timeout disabled, even a 200ms handler should complete
      await new Promise((r) => setTimeout(r, 200));
      return reply.json({ ok: true });
    });

    const response = await app.inject({ url: "/long" });
    expect(response.status).toBe(200);
    const body = await json<{ ok: boolean }>(response);
    expect(body.ok).toBe(true);
  });
});
