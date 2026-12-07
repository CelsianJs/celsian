// @celsian/core -- behaviours no test pinned, found by a mutation sweep:
// each case here failed to notice a one-line change to the code it names.
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { cors } from "../src/plugins/cors.js";
import { createSSEStream } from "../src/sse.js";

describe("cors exposedHeaders", () => {
  // Mutant: `exposedHeaders.length > 1` sent nothing for a one-entry list.
  it("exposes a single configured header", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com", exposedHeaders: ["x-request-id"] }), {
      encapsulate: false,
    });
    app.get("/data", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({ url: "/data", headers: { origin: "http://allowed.com" } });

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-expose-headers")).toBe("x-request-id");
  });

  it("sends no expose header when none is configured", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }), { encapsulate: false });
    app.get("/data", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({ url: "/data", headers: { origin: "http://allowed.com" } });

    expect(response.headers.get("access-control-expose-headers")).toBeNull();
  });
});

describe("onRequest hook that answers without returning, on an unrouted path", () => {
  // Mutant: runHooks sent `reply.send(null)` instead of the Response the hook
  // built, so a 404/405 path lost the hook's error body.
  it("sends the body the hook built for a path with no route", async () => {
    const app = createApp();
    app.addHook("onRequest", (_req, reply) => {
      reply.unauthorized("no token");
    });
    app.get("/known", () => ({ ok: true }));

    const response = await app.inject({ url: "/missing" });

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ error: "no token" });
  });

  it("sends the body the hook built for a method mismatch", async () => {
    const app = createApp();
    app.addHook("onRequest", (_req, reply) => {
      reply.unauthorized("no token");
    });
    app.get("/known", () => ({ ok: true }));

    const response = await app.inject({ method: "DELETE", url: "/known" });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "no token" });
  });
});

describe("SSE retry field", () => {
  async function firstFrame(event: Parameters<ReturnType<typeof createSSEStream>["send"]>[0]): Promise<string> {
    const channel = createSSEStream(new Request("http://localhost/events"), { pingInterval: 0 });
    const body = channel.response.body;
    if (!body) throw new Error("Expected an SSE response body");
    const reader = body.getReader();
    try {
      channel.send(event);
      const { value } = await reader.read();
      return new TextDecoder().decode(value);
    } finally {
      await reader.cancel();
      channel.close();
    }
  }

  // Mutant: dropping the Number.isFinite check wrote `retry: NaN` into the frame.
  it("omits a non-numeric retry instead of writing it into the frame", async () => {
    const frame = await firstFrame({ data: "ok", retry: "soon" as unknown as number });
    expect(frame).toBe("data: ok\n\n");
  });

  it("writes a numeric retry as a whole number of milliseconds", async () => {
    const frame = await firstFrame({ data: "ok", retry: 2500.7 });
    expect(frame).toBe("retry: 2500\ndata: ok\n\n");
  });
});
