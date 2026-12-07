// @celsian/adapter-lambda -- the 500 fallback body carries a `code`

import { createApp } from "@celsian/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLambdaHandler, type LambdaEvent } from "../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("adapter-lambda error body", () => {
  it("the handler's 500 fallback", async () => {
    const app = createApp();
    await app.ready();
    vi.spyOn(app, "handle").mockRejectedValueOnce(new Error("kaboom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const event = {
      version: "2.0",
      rawPath: "/a",
      rawQueryString: "",
      headers: { host: "x.execute-api.us-east-1.amazonaws.com" },
      requestContext: { http: { method: "GET", path: "/a", sourceIp: "203.0.113.7" } },
      isBase64Encoded: false,
    } as unknown as LambdaEvent;
    const result = await createLambdaHandler(app)(event);
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body ?? "")).toEqual({
      error: "Internal Server Error",
      statusCode: 500,
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
