// @celsian/core, what a route handler returns, synchronously or not, over a real socket
//
// The lifecycle awaits a handler's result only when it is a thenable, the way
// `await` would treat it. These cases pin that every shape still answers the
// same: a plain value, a custom thenable, an async handler, a synchronous
// throw, and a reply helper called without `return`.

import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { HttpError } from "../src/errors.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("handler results", () => {
  it("answers every result shape the same way", async () => {
    const app = createApp();
    app.get("/plain", () => ({ shape: "plain" }));
    app.get("/text", () => "just text");
    app.get("/thenable", () => {
      // Not a Promise: only `then`, as `await` accepts.
      const thenable = {
        // biome-ignore lint/suspicious/noThenProperty: a non-Promise thenable is the case under test
        then(resolve: (value: unknown) => void) {
          setTimeout(() => resolve({ shape: "thenable" }), 2);
        },
      };
      return thenable as unknown as Record<string, string>;
    });
    app.get("/async", async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      return new Response("late", { status: 202 });
    });
    app.get("/throws", () => {
      throw new HttpError(418, "teapot");
    });
    app.get("/rejects", async () => {
      throw new HttpError(409, "conflict");
    });
    app.get("/unreturned", (_req, reply) => {
      reply.status(201).json({ shape: "unreturned" });
    });
    server = await startServer(app, { shutdownTimeout: 200 });

    const get = (path: string) => (server as TestServer).send({ path });
    const plain = await get("/plain");
    expect([plain.status, JSON.parse(plain.body)]).toEqual([200, { shape: "plain" }]);
    const text = await get("/text");
    expect([text.status, text.body, text.headers["content-type"]]).toEqual([
      200,
      "just text",
      "text/plain; charset=utf-8",
    ]);
    const thenable = await get("/thenable");
    expect([thenable.status, JSON.parse(thenable.body)]).toEqual([200, { shape: "thenable" }]);
    const late = await get("/async");
    expect([late.status, late.body]).toEqual([202, "late"]);
    expect((await get("/throws")).status).toBe(418);
    expect((await get("/rejects")).status).toBe(409);
    const unreturned = await get("/unreturned");
    expect([unreturned.status, JSON.parse(unreturned.body)]).toEqual([201, { shape: "unreturned" }]);
  });
});
