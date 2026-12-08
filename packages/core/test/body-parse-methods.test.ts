// @celsian/core, which methods have their body parsed, over a real socket
//
// The lifecycle skips the body parser for GET and HEAD, which never read a
// body. Every other method still parses one, DELETE and OPTIONS included,
// and a GET that carries a JSON body still sees no parsed body.

import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

const JSON_HEADERS = { "content-type": "application/json" };

describe("body parsing by method", () => {
  it("parses the body of every method but GET and HEAD", async () => {
    const app = createApp();
    const seen: Record<string, unknown> = {};
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      app.route({
        method,
        url: "/b",
        handler: (req, reply) => {
          seen[method] = req.parsedBody;
          return reply.json({ method });
        },
      });
    }
    server = await startServer(app, { shutdownTimeout: 200 });

    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const res = await server.send({ method, path: "/b", headers: JSON_HEADERS, body: '{"n":1}' });
      expect(res.status).toBe(200);
    }
    expect(seen).toEqual({
      GET: undefined,
      POST: { n: 1 },
      PUT: { n: 1 },
      PATCH: { n: 1 },
      DELETE: { n: 1 },
      OPTIONS: { n: 1 },
    });
  });

  it("still answers 400 for a malformed JSON body on POST but not on GET", async () => {
    const app = createApp();
    app.get("/m", () => ({ ok: true }));
    app.post("/m", () => ({ ok: true }));
    server = await startServer(app, { shutdownTimeout: 200 });

    const post = await server.send({ method: "POST", path: "/m", headers: JSON_HEADERS, body: "{nope" });
    const get = await server.send({ method: "GET", path: "/m", headers: JSON_HEADERS, body: "{nope" });
    expect(post.status).toBe(400);
    expect(get.status).toBe(200);
  });
});
