// @celsian/core -- bodyLimit at its exact boundary, over a real socket
//
// A body of exactly bodyLimit bytes is allowed and one byte more is refused,
// both when the client declares Content-Length (checked before reading) and
// when it streams chunked (checked while reading). app.inject() sends no
// Content-Length, so only a real socket reaches the declared-length check.

import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

const LIMIT = 1024;

async function boot(): Promise<TestServer> {
  const app = createApp({ bodyLimit: LIMIT });
  app.post("/echo", (req) => ({ length: String(req.parsedBody).length }));
  server = await startServer(app, { shutdownTimeout: 200 });
  return server;
}

describe("bodyLimit boundary with a declared Content-Length", () => {
  it("accepts exactly bodyLimit bytes", async () => {
    const { send } = await boot();
    const body = "a".repeat(LIMIT);
    const res = await send({
      method: "POST",
      path: "/echo",
      headers: { "content-type": "text/plain", "content-length": String(LIMIT) },
      body,
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ length: LIMIT });
  });

  it("refuses bodyLimit + 1 bytes before reading them", async () => {
    const { send } = await boot();
    const res = await send({
      method: "POST",
      path: "/echo",
      headers: { "content-type": "text/plain", "content-length": String(LIMIT + 1) },
      body: "a".repeat(LIMIT + 1),
    });
    expect(res.status).toBe(413);
    expect(res.body).toContain(`received at least ${LIMIT + 1} bytes`);
  });
});
