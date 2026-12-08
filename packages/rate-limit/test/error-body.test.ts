// @celsian/rate-limit -- the 429 body carries a `code`, as docs/errors.md promises

import { createApp } from "@celsian/core";
import { describe, expect, it } from "vitest";
import { rateLimit } from "../src/index.js";

describe("rate-limit 429 body", () => {
  it("has code TOO_MANY_REQUESTS next to retryAfter", async () => {
    const app = createApp();
    await app.register(rateLimit({ max: 1, window: 60_000, keyGenerator: () => "one" }));
    app.get("/", () => ({ ok: true }));
    await app.inject({ url: "/" });
    const res = await app.inject({ url: "/" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: "Too Many Requests",
      statusCode: 429,
      code: "TOO_MANY_REQUESTS",
      retryAfter: 60,
    });
  });
});
