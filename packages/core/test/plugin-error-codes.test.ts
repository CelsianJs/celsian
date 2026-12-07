// @celsian/core -- the built-in plugins' error bodies carry a `code`
//
// docs/errors.md promises a machine-readable `code` on every error response.
// The CSRF 403s were built by hand without one. The JWT 401, the rate-limit
// 429 and the adapters' 500 fallbacks are tested in their own packages.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import { csrf } from "../src/plugins/csrf.js";

async function csrfApp() {
  const app = createApp();
  await app.register(csrf({ secret: "a".repeat(32) }));
  app.post("/form", () => ({ ok: true }));
  return app;
}

describe("csrf() error bodies", () => {
  it("a missing token is CSRF_TOKEN_MISMATCH", async () => {
    const res = await (await csrfApp()).inject({ method: "POST", url: "/form" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CSRF token mismatch", statusCode: 403, code: "CSRF_TOKEN_MISMATCH" });
  });

  it("a cross-site request is CSRF_ORIGIN_MISMATCH", async () => {
    const res = await (await csrfApp()).inject({
      method: "POST",
      url: "/form",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CSRF origin mismatch", statusCode: 403, code: "CSRF_ORIGIN_MISMATCH" });
  });
});
