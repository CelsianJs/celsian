// @celsian/core -- fast responses under serve() on Node build their body lazily
//
// The Node writer sends a fast response from its payload, so under serve() the
// reply builds its Response without a body stream and builds one only when
// something reads the body. These tests read it every way user code can, over
// a real server, and check the wire. inject() (and so Bun, Deno and Workers,
// which do not use NodeRequest) keeps the eager body.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { getFastPayload } from "../src/fast-response.js";
import { type ServeResult, serve } from "../src/serve.js";

let server: ServeResult | undefined;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

async function listen(app: CelsianApp): Promise<string> {
  let port = 0;
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    handleFatalErrors: false,
    onReady: (info) => {
      port = info.port;
    },
  });
  return `http://127.0.0.1:${port}`;
}

describe("a deferred response body", () => {
  it("is only deferred under serve(), never through inject()", async () => {
    const deferred: Record<string, boolean | undefined> = {};
    const app = createApp();
    app.get("/j", (req, reply) => {
      const res = reply.json({ a: 1 });
      deferred[req.headers.get("x-via") ?? "?"] = getFastPayload(res)?.deferred;
      return res;
    });
    const base = await listen(app);
    await (await fetch(`${base}/j`, { headers: { "x-via": "serve" } })).text();
    await (await app.inject({ url: "/j", headers: { "x-via": "inject" } })).text();
    expect(deferred).toEqual({ serve: true, inject: false });
  });

  it("reads as text, json, bytes and a stream in a handler, and still goes out whole", async () => {
    const seen: Record<string, unknown> = {};
    const app = createApp();
    app.get("/read", async (_req, reply) => {
      const res = reply.json({ hello: "world" });
      seen.usedBefore = res.bodyUsed;
      seen.clone = await res.clone().json();
      seen.text = await res.clone().text();
      seen.bytes = (await res.clone().arrayBuffer()).byteLength;
      const reader = res.clone().body?.getReader();
      seen.streamed = reader ? (await reader.read()).value?.byteLength : -1;
      seen.text2 = await res.text();
      seen.usedAfter = res.bodyUsed;
      return res;
    });
    const base = await listen(app);
    const res = await fetch(`${base}/read`);
    expect(await res.json()).toEqual({ hello: "world" });
    expect(seen).toEqual({
      usedBefore: false,
      clone: { hello: "world" },
      text: '{"hello":"world"}',
      bytes: 17,
      streamed: 17,
      text2: '{"hello":"world"}',
      usedAfter: true,
    });
  });

  it("can be read and rewrapped with its own status and headers", async () => {
    const app = createApp();
    app.get("/t", async (_req, reply) => {
      const res = reply.status(202).header("x-k", "v").send("body");
      const text = await res.clone().text();
      return new Response(`${text}!`, res);
    });
    const base = await listen(app);
    const res = await fetch(`${base}/t`);
    expect(res.status).toBe(202);
    expect(res.headers.get("x-k")).toBe("v");
    expect(await res.text()).toBe("body!");
  });

  it("is rebuilt from response.body by code that passes the stream on", async () => {
    const app = createApp();
    app.get("/s", (_req, reply) => {
      const res = reply.json({ via: "stream" });
      return new Response(res.body, { status: 202, headers: { "content-type": "application/json" } });
    });
    const base = await listen(app);
    const res = await fetch(`${base}/s`);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ via: "stream" });
  });

  it("parses formData() by the content-type set on response.headers", async () => {
    let field: unknown;
    const app = createApp();
    app.get("/f", async (_req, reply) => {
      const res = reply.send("a=1&b=2");
      res.headers.set("content-type", "application/x-www-form-urlencoded");
      field = (await res.clone().formData()).get("b");
      return res;
    });
    const base = await listen(app);
    const res = await fetch(`${base}/f`);
    expect(res.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(await res.text()).toBe("a=1&b=2");
    expect(field).toBe("2");
  });

  it("keeps a clone's headers in step with response.headers", async () => {
    let cloned: string | null = null;
    const app = createApp();
    app.get("/c", async (_req, reply) => {
      const res = reply.json({});
      await res.clone().text();
      res.headers.set("x-late", "1");
      cloned = res.clone().headers.get("x-late");
      return res;
    });
    const base = await listen(app);
    const res = await fetch(`${base}/c`);
    expect(res.headers.get("x-late")).toBe("1");
    expect(cloned).toBe("1");
  });

  it("still refuses a body on a status that cannot carry one", async () => {
    const app = createApp();
    app.get("/nb", (_req, reply) => reply.status(204).json({ not: "allowed" }));
    const base = await listen(app);
    const viaServe = await fetch(`${base}/nb`);
    const viaInject = await app.inject({ url: "/nb" });
    expect(viaServe.status).toBe(500);
    expect(viaInject.status).toBe(500);
  });

  it("sends status, headers, cookies and body exactly as an eager one", async () => {
    const app = createApp();
    app.get("/all", (_req, reply) =>
      reply.status(201).header("x-a", "1").cookie("c", "v", { secure: false }).json([1]),
    );
    app.get("/auto", () => ({ auto: true }));
    app.get("/text", () => "plain");
    const base = await listen(app);
    for (const [path, body, type] of [
      ["/all", "[1]", "application/json; charset=utf-8"],
      ["/auto", '{"auto":true}', "application/json; charset=utf-8"],
      ["/text", "plain", "text/plain; charset=utf-8"],
    ] as const) {
      const viaServe = await fetch(`${base}${path}`);
      const viaInject = await app.inject({ url: path });
      expect(await viaServe.text(), path).toBe(body);
      expect(await viaInject.text(), path).toBe(body);
      expect(viaServe.status).toBe(viaInject.status);
      expect(viaServe.headers.get("content-type")).toBe(type);
      expect(viaServe.headers.get("content-length")).toBe(String(body.length));
      expect(viaServe.headers.get("set-cookie")).toBe(viaInject.headers.get("set-cookie"));
    }
  });
});

describe("a fast response that gains headers in onSend", () => {
  function hookedApp(): CelsianApp {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("x-app", "bench");
      reply.header("x-version", "2");
      reply.cookie("seen", "1", { path: "/" });
    });
    app.get("/hooked", (_req, reply) => reply.header("x-version", "1").json({ ok: true }));
    return app;
  }

  it("is still written in one piece with its length, the hook's headers and cookie", async () => {
    const base = await listen(hookedApp());
    const res = await fetch(`${base}/hooked`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("11");
    expect(res.headers.get("transfer-encoding")).toBeNull();
    expect(res.headers.get("x-app")).toBe("bench");
    expect(res.headers.get("x-version")).toBe("2");
    expect(res.headers.getSetCookie()).toEqual(["seen=1; HttpOnly; Path=/; SameSite=Lax"]);
    expect(await res.text()).toBe('{"ok":true}');
  });

  it("matches what inject() returns", async () => {
    const app = hookedApp();
    const injected = await app.inject({ method: "GET", url: "/hooked" });
    const base = await listen(app);
    const served = await fetch(`${base}/hooked`);
    for (const name of ["content-type", "x-app", "x-version"]) {
      expect(served.headers.get(name)).toBe(injected.headers.get(name));
    }
    expect(served.headers.getSetCookie()).toEqual(injected.headers.getSetCookie());
    expect(await served.text()).toBe(await injected.text());
  });
});
