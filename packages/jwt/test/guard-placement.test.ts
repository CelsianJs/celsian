// @celsian/jwt, the guard belongs in onRequest, and the docs say so
//
// Schema validation runs before preHandler. A guard there let an anonymous
// request with a bad body reach validation, which answered 400 with the
// schema's issues: a description of the API, handed to a caller with no token.

import { readFileSync } from "node:fs";
import { cors, createApp, security } from "@celsian/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createJWTGuard, jwt } from "../src/index.js";

const SECRET = "test-secret-key-for-testing-only-min-32-chars";

async function orderApp(placement: "onRequest" | "preHandler") {
  const app = createApp({ logger: false });
  await app.register(jwt({ secret: SECRET }), { encapsulate: false });
  app.route({
    method: "POST",
    url: "/orders",
    [placement]: [createJWTGuard()],
    schema: { body: z.object({ sku: z.string(), qty: z.number().int() }) },
    handler: () => ({ ok: true }),
  });
  return app;
}

describe("JWT guard placement", () => {
  it("an onRequest guard answers 401 before validation sees the body", async () => {
    const app = await orderApp("onRequest");
    const res = await app.inject({ method: "POST", url: "/orders", payload: { nope: true } });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("sku");
  });

  it("a preHandler guard lets validation answer first (why the docs say onRequest)", async () => {
    const app = await orderApp("preHandler");
    const res = await app.inject({ method: "POST", url: "/orders", payload: { nope: true } });
    expect(res.status).toBe(400);
  });

  it("an onRequest guard still lets a valid, authenticated request through", async () => {
    const app = await orderApp("onRequest");
    await app.ready();
    const token = await app.jwt.sign({ sub: "u1" });
    const res = await app.inject({
      method: "POST",
      url: "/orders",
      headers: { authorization: `Bearer ${token}` },
      payload: { sku: "a", qty: 1 },
    });
    expect(res.status).toBe(200);
  });

  it("preserves security() and cors() headers on 401 JWT rejections", async () => {
    const app = createApp({ logger: false });
    await app.register(security(), { encapsulate: false });
    await app.register(cors({ origin: "https://app.example.com", credentials: true }), { encapsulate: false });
    await app.register(jwt({ secret: SECRET }), { encapsulate: false });
    app.route({
      method: "GET",
      url: "/me",
      onRequest: [createJWTGuard()],
      handler: () => ({ ok: true }),
    });

    const res = await app.inject({
      url: "/me",
      headers: { origin: "https://app.example.com" },
    });

    expect(res.status).toBe(401);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it.each([
    "packages/jwt/README.md",
    "docs/hooks.md",
    "docs/quickstart.md",
    "docs/plugins.md",
    "docs/migration-from-fastify.md",
    "README.md",
  ])("%s never registers an authentication guard as preHandler", (path) => {
    const text = readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
    const guardInPreHandler =
      /preHandler['"]?\s*[:,]\s*\[?\s*(createJWTGuard|requireAuth|requireAdmin|authHook|guard|\w+\.guard\()/;
    expect(text).not.toMatch(guardInPreHandler);
  });
});
