// @celsian/core -- CORS preflight on the root path
//
// cors() registered its preflight route as OPTIONS /*path, which needs at
// least one path segment, so a preflight to `/` got 405 with no CORS headers
// and the browser blocked the real request.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { cors } from "../src/plugins/cors.js";

const preflight = { origin: "https://a.com", "access-control-request-method": "POST" };

describe("cors() preflight on /", () => {
  it("answers 204 with the CORS headers, like any other path", async () => {
    const app = createApp();
    await app.register(cors({ origin: "https://a.com" }));
    app.post("/", () => ({ ok: true }));
    app.post("/login", () => ({ ok: true }));

    for (const url of ["/", "/login"]) {
      const res = await app.inject({ method: "OPTIONS", url, headers: preflight });
      expect(res.status, url).toBe(204);
      expect(res.headers.get("access-control-allow-origin"), url).toBe("https://a.com");
      expect(res.headers.get("access-control-allow-methods"), url).toContain("POST");
    }
  });

  it("keeps an OPTIONS / route the app registered first", async () => {
    const app = createApp();
    app.route({ method: "OPTIONS", url: "/", handler: () => new Response("mine", { status: 200 }) });
    await app.register(cors({ origin: "https://a.com" }));
    const res = await app.inject({ method: "OPTIONS", url: "/", headers: preflight });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("mine");
  });

  it("leaves a Vary: * header as it is on an actual response", async () => {
    const app = createApp();
    await app.register(cors({ origin: "https://a.com" }));
    app.get("/v", (_req, reply) => reply.header("vary", "*").json({ ok: true }));
    const res = await app.inject({ method: "GET", url: "/v", headers: { origin: "https://a.com" } });
    expect(res.headers.get("vary")).toBe("*");
  });
});
