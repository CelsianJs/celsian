// @celsian/compress -- a body of exactly `threshold` bytes is compressed (M13)
//
// The option is documented as the minimum size to compress, so the threshold
// itself is included and one byte less is not.

import { createApp } from "@celsian/core";
import { describe, expect, it } from "vitest";
import { compress } from "../src/index.js";

async function encodingFor(bodyBytes: number, threshold: number): Promise<string | null> {
  const app = createApp();
  await app.register(compress({ threshold }), { encapsulate: false });
  app.get("/body", (_req, reply) => reply.send("x".repeat(bodyBytes)));
  const response = await app.inject({ url: "/body", headers: { "accept-encoding": "gzip" } });
  expect(response.status).toBe(200);
  return response.headers.get("content-encoding");
}

describe("compress threshold boundary", () => {
  it("compresses a body of exactly threshold bytes", async () => {
    expect(await encodingFor(64, 64)).toBe("gzip");
  });

  it("leaves a body one byte under the threshold alone", async () => {
    expect(await encodingFor(63, 64)).toBeNull();
  });
});
