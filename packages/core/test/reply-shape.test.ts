// @celsian/core -- what user code can observe about the reply object
//
// Pins the reply's behaviour as handlers and plugins use it: helpers pulled
// off it by destructuring, method identity, chaining, JSON.stringify, the own
// keys, decorations, and plugins that wrap a helper by assignment (what
// @celsian/compress does). The destructuring test runs over real HTTP.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createReply } from "../src/reply.js";
import { type ServeResult, serve } from "../src/serve.js";
import type { CelsianReply } from "../src/types.js";

let server: ServeResult | undefined;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

const HELPERS = [
  "status",
  "header",
  "send",
  "html",
  "json",
  "stream",
  "redirect",
  "cookie",
  "clearCookie",
  "sendFile",
  "download",
  "notFound",
  "badRequest",
  "unauthorized",
  "forbidden",
  "conflict",
  "gone",
  "tooManyRequests",
  "internalServerError",
  "serviceUnavailable",
] as const;

describe("reply helpers", () => {
  it("work when destructured, over a real server", async () => {
    const app = createApp();
    app.get("/json", (_req, reply) => {
      const { status, header, cookie, json } = reply;
      header("x-a", "1");
      cookie("c", "v", { secure: false });
      status(201);
      return json({ ok: true });
    });
    app.get("/missing", (_req, reply) => {
      const { notFound } = reply;
      return notFound("nope");
    });
    app.get("/go", (_req, { redirect }) => redirect("/json", 307));
    app.get("/send", (_req, { send }) => send("text"));
    app.get("/html", (_req, { html }) => html("<p>x</p>"));
    let port = 0;
    server = await serve(app, {
      port: 0,
      host: "127.0.0.1",
      handleFatalErrors: false,
      onReady: (info) => {
        port = info.port;
      },
    });
    const base = `http://127.0.0.1:${port}`;

    const json = await fetch(`${base}/json`);
    expect(json.status).toBe(201);
    expect(json.headers.get("x-a")).toBe("1");
    expect(json.headers.get("set-cookie")).toContain("c=v");
    expect(await json.json()).toEqual({ ok: true });

    const missing = await fetch(`${base}/missing`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "nope", statusCode: 404, code: "NOT_FOUND" });

    const go = await fetch(`${base}/go`, { redirect: "manual" });
    expect(go.status).toBe(307);
    expect(go.headers.get("location")).toBe("/json");

    expect(await (await fetch(`${base}/send`)).text()).toBe("text");
    expect(await (await fetch(`${base}/html`)).text()).toBe("<p>x</p>");
  });

  it("keep their identity and chain back to the same reply", () => {
    const reply = createReply("http://localhost/");
    expect(reply.json).toBe(reply.json);
    expect(reply.status).toBe(reply.status);
    const { status, header } = reply;
    expect(status(201)).toBe(reply);
    expect(header("x-a", "1")).toBe(reply);
    expect(reply.statusCode).toBe(201);
    const other = createReply("http://localhost/");
    expect(other.json).not.toBe(reply.json);
  });

  it("are all present on every reply", () => {
    const reply = createReply("http://localhost/");
    for (const name of HELPERS) {
      expect(name in reply, name).toBe(true);
      expect(typeof reply[name], name).toBe("function");
    }
  });
});

describe("reply state", () => {
  it("serializes to its status, headers and sent flag", () => {
    const reply = createReply("http://localhost/");
    reply.status(201).header("X-A", "1");
    expect(JSON.stringify(reply)).toBe('{"statusCode":201,"headers":{"x-a":"1"},"sent":false}');
    reply.json({});
    expect(JSON.parse(JSON.stringify(reply)).sent).toBe(true);
  });

  it("lists statusCode, headers and sent as its first own keys, and spreads their values", () => {
    const reply = createReply("http://localhost/");
    reply.status(202);
    expect(Object.keys(reply).slice(0, 3)).toEqual(["statusCode", "headers", "sent"]);
    const copy = { ...reply };
    expect(copy.statusCode).toBe(202);
    expect(copy.headers).toBe(reply.headers);
    expect(copy.sent).toBe(false);
  });

  it("keeps its helpers on the prototype, off its own keys, until one is assigned", () => {
    const reply = createReply("http://localhost/");
    expect(Object.keys(reply)).toEqual(["statusCode", "headers", "sent"]);
    expect(Object.hasOwn(reply, "json")).toBe(false);
    reply.json = () => new Response("wrapped");
    expect(Object.keys(reply)).toEqual(["statusCode", "headers", "sent", "json"]);
  });

  it("lets statusCode and sent be assigned", async () => {
    const app = createApp();
    app.get("/x", (_req, reply) => {
      reply.statusCode = 203;
      const response = reply.send("body");
      return response;
    });
    let seen: boolean | undefined;
    app.get("/sent", (_req, reply) => {
      reply.sent = true;
      seen = reply.sent;
      return { ignored: true };
    });
    const res = await app.inject({ url: "/x" });
    expect(res.status).toBe(203);
    // A reply marked sent by hand: the handler's return value is not sent.
    expect(await (await app.inject({ url: "/sent" })).text()).toBe("");
    expect(seen).toBe(true);
  });
});

describe("plugins", () => {
  it("can wrap a helper by assignment, and the wrapper is what handlers call", async () => {
    const app = createApp();
    app.addHook("onRequest", (_req, reply) => {
      const original = reply.json.bind(reply);
      reply.json = (data: unknown) => original({ wrapped: data });
      const originalSend = reply.send;
      reply.send = (data: unknown) => originalSend(typeof data === "string" ? data.toUpperCase() : data);
    });
    app.get("/json", (_req, reply) => reply.json({ a: 1 }));
    app.get("/send", (_req, reply) => reply.send("loud"));
    expect(await (await app.inject({ url: "/json" })).json()).toEqual({ wrapped: { a: 1 } });
    expect(await (await app.inject({ url: "/send" })).text()).toBe("LOUD");
  });

  it("add reply decorations as own properties next to the helpers", async () => {
    const app = createApp();
    app.decorateReply("tenant", "acme");
    app.decorateReply("greet", () => (name: string) => `hi ${name}`);
    let keys: string[] = [];
    app.get("/d", (_req, reply: CelsianReply) => {
      keys = Object.keys(reply);
      return { tenant: reply.tenant, greeting: (reply.greet as (n: string) => string)("ada") };
    });
    expect(await (await app.inject({ url: "/d" })).json()).toEqual({ tenant: "acme", greeting: "hi ada" });
    expect(keys).toContain("tenant");
    expect(keys).toContain("greet");
  });

  it("cannot shadow a helper with a decoration", async () => {
    const app = createApp();
    app.decorateReply("json", "not a function");
    app.get("/j", (_req, reply) => reply.json({ still: "works" }));
    expect(await (await app.inject({ url: "/j" })).json()).toEqual({ still: "works" });
  });
});
