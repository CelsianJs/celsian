// @celsian/core, request and reply decorations applied per request, over a real socket
//
// Each matched request gets the decorations of its route's scope: a function
// value is called for every request (so a factory gives each request its own
// object), a plain value is shared, and a decoration never replaces a property
// the request or reply already has.

import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("decorations under serve()", () => {
  it("calls factories per request, shares plain values and keeps own properties", async () => {
    const app = createApp();
    const seen: unknown[] = [];
    app.decorateRequest("bag", () => ({ items: [] as string[] }));
    app.decorateRequest("label", "shared");
    app.decorateRequest("method", "decorated");
    app.decorateReply("tag", () => "reply-tag");
    app.get("/d", (req, reply) => {
      const r = req as unknown as { bag: { items: string[] }; label: string };
      r.bag.items.push("x");
      seen.push(r.bag);
      return {
        items: r.bag.items.length,
        label: r.label,
        method: req.method,
        tag: (reply as unknown as { tag: string }).tag,
      };
    });
    server = await startServer(app, { shutdownTimeout: 200 });

    const first = JSON.parse((await server.send({ path: "/d" })).body);
    const second = JSON.parse((await server.send({ path: "/d" })).body);

    const expected = { items: 1, label: "shared", method: "GET", tag: "reply-tag" };
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
    expect(seen[0]).not.toBe(seen[1]);
  });
});
