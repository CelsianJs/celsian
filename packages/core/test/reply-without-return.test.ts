// @celsian/core -- a reply helper called without `return` still answers
//
// `reply.status(201).json(x)` with no `return` (a Fastify habit) used to send
// the status with an EMPTY body: the lifecycle saw `reply.sent` and built a
// fresh bodiless Response, discarding the one the helper had made. The same
// happened in hooks, so a guard calling `reply.unauthorized()` sent a 401
// without its JSON error document.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("reply helper called without return", () => {
  it("a handler's reply.json() is sent with its status, body and content-type", async () => {
    const app = createApp();
    app.get("/items", (_req, reply) => {
      reply.status(201).json({ id: 1 });
    });

    const res = await app.inject({ url: "/items" });
    expect(res.status).toBe(201);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({ id: 1 });
  });

  it("an async handler's reply.send() is sent", async () => {
    const app = createApp();
    app.get("/text", async (_req, reply) => {
      reply.header("x-extra", "1").send("hi");
    });

    const res = await app.inject({ url: "/text" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-extra")).toBe("1");
    expect(await res.text()).toBe("hi");
  });

  it("an onRequest hook's reply.unauthorized() ends the request with its JSON error", async () => {
    const app = createApp();
    let ran = false;
    app.route({
      method: "GET",
      url: "/private",
      onRequest: [
        (_req, reply) => {
          reply.unauthorized();
        },
      ],
      handler: () => {
        ran = true;
        return { secret: true };
      },
    });

    const res = await app.inject({ url: "/private" });
    expect(ran).toBe(false);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized", statusCode: 401, code: "UNAUTHORIZED" });
  });

  it("a returned Response still wins over one built and not returned", async () => {
    const app = createApp();
    app.get("/both", (_req, reply) => {
      reply.json({ discarded: true });
      return new Response("chosen", { status: 202 });
    });

    const res = await app.inject({ url: "/both" });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("chosen");
  });

  it("marking the reply sent by hand still answers with the reply's status and no body", async () => {
    const app = createApp();
    app.get("/manual", (_req, reply) => {
      reply.status(202);
      reply.sent = true;
    });

    const res = await app.inject({ url: "/manual" });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });
});

describe("auto-serialized return values", () => {
  it("a returned string is text/plain and a returned object is JSON", async () => {
    const app = createApp();
    app.get("/s", () => "plain");
    app.get("/o", () => ({ a: 1 }));

    const s = await app.inject({ url: "/s" });
    expect(s.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await s.text()).toBe("plain");

    const o = await app.inject({ url: "/o" });
    expect(o.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await o.json()).toEqual({ a: 1 });
  });
});

describe("preSerialization hooks", () => {
  it("run after the handler, and headers they set reach the response with or without onSend hooks", async () => {
    // A header set here used to reach the response only when some onSend hook
    // was also registered, because only the onSend step merged reply headers.
    for (const withOnSend of [false, true]) {
      const app = createApp();
      const order: string[] = [];
      app.addHook("preSerialization", (_req, reply) => {
        order.push("preSerialization");
        reply.header("x-pre", "1");
      });
      if (withOnSend) app.addHook("onSend", () => void order.push("onSend"));
      app.get("/x", () => {
        order.push("handler");
        return { ok: true };
      });

      const res = await app.inject({ url: "/x" });
      expect(res.headers.get("x-pre"), `withOnSend=${withOnSend}`).toBe("1");
      expect(order).toEqual(withOnSend ? ["handler", "preSerialization", "onSend"] : ["handler", "preSerialization"]);
      expect(await res.json()).toEqual({ ok: true });
    }
  });
});
