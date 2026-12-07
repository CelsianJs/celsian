// @celsian/core -- csrf() and its signing secret in production
//
// Without a secret, csrf() signed with a random per-process key. Behind a
// load balancer a token issued by one instance failed on another with
// "403 CSRF token mismatch", and every serverless cold start invalidated all
// tokens. In production that is now refused at setup.

import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { csrf } from "../src/plugins/csrf.js";

const saved = process.env.NODE_ENV;
afterEach(() => {
  process.env.NODE_ENV = saved;
});

describe("csrf() secret in production", () => {
  it.each([
    ["no secret", {}],
    ["an empty secret", { secret: "" }],
  ])("refuses %s", (_label, options) => {
    process.env.NODE_ENV = "production";
    expect(() => csrf(options)).toThrow(/needs a `secret` in production/);
  });

  it("accepts a secret, or the per-process one with allowEphemeralSecret", () => {
    process.env.NODE_ENV = "production";
    expect(() => csrf({ secret: "s".repeat(32) })).not.toThrow();
    expect(() => csrf({ allowEphemeralSecret: true })).not.toThrow();
  });

  it("still defaults to a per-process secret outside production", () => {
    process.env.NODE_ENV = "development";
    expect(() => csrf()).not.toThrow();
  });

  it("verifies a token issued by another instance that shares the secret", async () => {
    process.env.NODE_ENV = "production";
    const instance = async () => {
      const app = createApp();
      await app.register(csrf({ secret: "shared-secret-for-both-instances" }), { encapsulate: false });
      app.get("/form", () => ({ ok: true }));
      app.post("/submit", () => ({ ok: true }));
      return app;
    };
    const a = await instance();
    const b = await instance();
    const issued = await a.inject({ url: "/form" });
    const cookie = issued.headers.get("set-cookie") ?? "";
    const token = /_csrf=([^;]+)/.exec(cookie)?.[1] ?? "";
    expect(token).not.toBe("");
    const res = await b.inject({
      method: "POST",
      url: "/submit",
      headers: { cookie: `_csrf=${token}`, "x-csrf-token": decodeURIComponent(token), "sec-fetch-site": "same-origin" },
    });
    expect(res.status).toBe(200);
  });
});
