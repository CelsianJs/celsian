// @celsian/core -- early hook short-circuits still run onSend (security() and cors() headers)

import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { cors } from "../src/plugins/cors.js";
import { csrf } from "../src/plugins/csrf.js";
import { security } from "../src/plugins/security.js";

describe("early hook short-circuits run onSend hooks", () => {
  it("preserves security() and cors() headers on 403 CSRF rejections", async () => {
    const app = createApp();
    await app.register(security(), { encapsulate: false });
    await app.register(cors({ origin: "https://app.example.com", credentials: true }), { encapsulate: false });
    await app.register(csrf({ secret: "test-csrf-secret" }), { encapsulate: false });
    app.post("/items", () => ({ created: true }));

    const res = await app.inject({
      method: "POST",
      url: "/items",
      headers: { origin: "https://app.example.com" },
    });

    expect(res.status).toBe(403);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("vary")).toContain("Origin");
  });

  it("preserves security() and cors() headers on early returns from every lifecycle hook phase", async () => {
    const phases = ["onRequest", "preParsing", "preValidation", "preHandler"] as const;

    for (const phase of phases) {
      const app = createApp();
      await app.register(security({ contentSecurityPolicy: "default-src 'self'" }), { encapsulate: false });
      await app.register(cors({ origin: "https://web.example.com" }), { encapsulate: false });

      app.addHook(phase, (_req, reply) => {
        return reply.status(401).header("www-authenticate", "Bearer").json({ error: "Unauthorized" });
      });
      app.post("/protected", () => ({ secret: true }));

      const res = await app.inject({
        method: "POST",
        url: "/protected",
        headers: {
          origin: "https://web.example.com",
          "content-type": "application/json",
        },
        payload: { a: 1 },
      });

      expect(res.status, phase).toBe(401);
      expect(res.headers.get("www-authenticate"), phase).toBe("Bearer");
      expect(res.headers.get("x-content-type-options"), phase).toBe("nosniff");
      expect(res.headers.get("content-security-policy"), phase).toBe("default-src 'self'");
      expect(res.headers.get("access-control-allow-origin"), phase).toBe("https://web.example.com");
      expect(res.headers.get("vary"), phase).toContain("Origin");
    }
  });

  it("preserves security() and cors() headers when onRequest short-circuits an unrouted path", async () => {
    const app = createApp();
    await app.register(security(), { encapsulate: false });
    await app.register(cors({ origin: "https://app.example.com" }), { encapsulate: false });
    app.addHook("onRequest", (_req, reply) => reply.tooManyRequests("Slow down"));

    const res = await app.inject({
      url: "/does-not-exist",
      headers: { origin: "https://app.example.com" },
    });

    expect(res.status).toBe(429);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
  });

  it("turns a throwing onSend hook during an early return into a 500 error response", async () => {
    const app = createApp();
    app.addHook("onRequest", () => new Response("blocked", { status: 429 }));
    app.addHook("onSend", (_req, reply) => {
      if (reply.statusCode === 429) throw new Error("onSend boom");
    });
    app.get("/limited", () => ({ ok: true }));

    const res = await app.inject({ url: "/limited" });
    expect(res.status).toBe(500);
  });

  it("merges reply headers on early hook returns even when no onSend hooks are registered", async () => {
    const app = createApp();
    app.addHook("onRequest", (_req, reply) => {
      reply.header("x-early-trace", "abc-123");
      return new Response("blocked", { status: 403 });
    });
    app.get("/secret", () => ({ ok: true }));

    const res = await app.inject({ url: "/secret" });
    expect(res.status).toBe(403);
    expect(res.headers.get("x-early-trace")).toBe("abc-123");
  });
});
