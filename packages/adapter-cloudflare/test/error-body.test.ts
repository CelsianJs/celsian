// @celsian/adapter-cloudflare -- the 500 fallback body carries a `code`

import { createApp } from "@celsian/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCloudflareHandler } from "../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("adapter-cloudflare error body", () => {
  it("the worker's 500 fallback", async () => {
    const app = createApp();
    await app.ready();
    vi.spyOn(app, "handle").mockRejectedValueOnce(new Error("kaboom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await createCloudflareHandler(app).fetch(
      new Request("https://worker.example/a"),
      {},
      { waitUntil: () => {}, passThroughOnException: () => {} },
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Internal Server Error",
      statusCode: 500,
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
