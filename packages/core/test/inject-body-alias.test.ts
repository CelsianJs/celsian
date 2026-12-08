// @celsian/core -- inject({ body }) sends the body
//
// `body` was not an inject option, so `app.inject({ body: {...} })` sent an
// empty request and the route saw no body: a test failure that looks like a
// framework bug. Fastify's inject accepts `body` as another name for
// `payload`, and so does this one now.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";

function echo() {
  const app = createApp();
  app.post("/echo", (req) => ({ got: req.parsedBody ?? null, type: req.headers.get("content-type") }));
  return app;
}

describe("inject({ body })", () => {
  it("sends an object as JSON, like payload", async () => {
    const res = await echo().inject({ method: "POST", url: "/echo", body: { name: "Ada" } });
    expect(await res.json()).toEqual({ got: { name: "Ada" }, type: "application/json" });
  });

  it("sends a string as text, like payload", async () => {
    const res = await echo().inject({ method: "POST", url: "/echo", body: "hi" });
    expect(await res.json()).toEqual({ got: "hi", type: "text/plain" });
  });

  it("refuses payload and body together", async () => {
    await expect(echo().inject({ method: "POST", url: "/echo", payload: { a: 1 }, body: { b: 2 } })).rejects.toThrow(
      /`payload` or as `body`, not both/,
    );
  });
});
