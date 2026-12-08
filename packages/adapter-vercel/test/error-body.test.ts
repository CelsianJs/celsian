// @celsian/adapter-vercel -- fallback and cron error bodies carry a `code`

import { createApp } from "@celsian/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createVercelCronHandler, createVercelEdgeHandler } from "../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("adapter-vercel error bodies", () => {
  it("the Edge handler's 500 fallback", async () => {
    const app = createApp();
    await app.ready();
    vi.spyOn(app, "handle").mockRejectedValueOnce(new Error("kaboom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await createVercelEdgeHandler(app)(new Request("https://x.vercel.app/a"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Internal Server Error",
      statusCode: 500,
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("the cron handler's 401 and 503", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp();
    const denied = await createVercelCronHandler(app, "s3cret")(new Request("https://x.vercel.app/api/cron"));
    expect(await denied.json()).toEqual({ error: "Unauthorized", statusCode: 401, code: "UNAUTHORIZED" });
    const unset = await createVercelCronHandler(app, " ")(new Request("https://x.vercel.app/api/cron"));
    expect(await unset.json()).toEqual({ error: "Service Unavailable", statusCode: 503, code: "SERVICE_UNAVAILABLE" });
  });
});
