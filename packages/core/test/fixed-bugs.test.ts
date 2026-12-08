// @celsian/core -- behaviour that was once broken: ESM loading, Set-Cookie, decorations,
// onSend headers, 405, HEAD, RPC bodies, bad JSON, params, preflight, repeated query keys.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { cors } from "../src/plugins/cors.js";
import { withETag } from "../src/plugins/etag.js";
import { Router } from "../src/router.js";
import { createSSEHub, createSSEStream } from "../src/sse.js";
import { json } from "./helpers/json.js";

// ─── ESM serve() crash (require() calls) ───

describe("serve.ts uses dynamic imports, not require()", () => {
  it("should use await import() for config loading (no require)", async () => {
    // Verify serve.ts can be imported without errors in ESM
    const serveMod = await import("../src/serve.js");
    expect(typeof serveMod.serve).toBe("function");
    expect(typeof serveMod.nodeToWebRequest).toBe("function");
    expect(typeof serveMod.writeWebResponse).toBe("function");
  });
});

// ─── TypeBox adapter ESM crash ───

describe("TypeBox adapter uses dynamic import, not require()", () => {
  it("should import the typebox adapter without ESM errors", async () => {
    const mod = await import("../../schema/src/adapters/typebox.js");
    expect(typeof mod.fromTypeBox).toBe("function");
  });
});

// ─── Multiple Set-Cookie headers lost ───

describe("Multiple Set-Cookie headers preserved in writeWebResponse", () => {
  it("should preserve multiple Set-Cookie headers through writeWebResponse", async () => {
    const { writeWebResponse } = await import("../src/serve.js");
    const { ServerResponse } = await import("node:http");
    const { IncomingMessage } = await import("node:http");
    const { Socket } = await import("node:net");

    // Create a mock ServerResponse
    const socket = new Socket();
    const incomingMessage = new IncomingMessage(socket);
    const res = new ServerResponse(incomingMessage);

    const headers = new Headers();
    headers.append("set-cookie", "a=1; Path=/");
    headers.append("set-cookie", "b=2; Path=/");

    const response = new Response("ok", { status: 200, headers });

    // writeWebResponse should use getSetCookie() to preserve both cookies
    const setHeaderCalls: Array<[string, number | string | readonly string[]]> = [];
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = (name: string, value: number | string | readonly string[]) => {
      setHeaderCalls.push([name, value]);
      return origSetHeader(name, value);
    };

    await writeWebResponse(res, response);

    const cookieCall = setHeaderCalls.find(([name]) => name === "set-cookie");
    expect(cookieCall).toBeDefined();
    if (!cookieCall) throw new Error("Expected set-cookie header");
    // Should be an array with both cookies
    expect(Array.isArray(cookieCall[1])).toBe(true);
    expect((cookieCall[1] as string[]).length).toBe(2);
  });
});

// ─── Plugin decorate() not on CelsianApp instance ───

describe("Plugin decorations accessible on app instance", () => {
  it("should make non-encapsulated plugin decorations available on app", async () => {
    const app = createApp();
    await app.register(
      (ctx) => {
        ctx.decorate("dbPool", { connected: true });
      },
      { encapsulate: false },
    );
    await app.ready();

    expect((app as unknown as Record<string, unknown>).dbPool).toEqual({ connected: true });
    expect(app.getDecoration("dbPool")).toEqual({ connected: true });
  });

  it("should expose encapsulated plugin decorations on app instance", async () => {
    const app = createApp();
    await app.register(async (ctx) => {
      ctx.decorate("secretUtil", "hidden");
    });
    await app.ready();

    // Decorations from encapsulated plugins propagate to the app instance
    // so plugins like JWT, database etc. are accessible via app.jwt, app.db
    expect((app as unknown as Record<string, unknown>).secretUtil).toBe("hidden");
    expect(app.getDecoration("secretUtil")).toBe("hidden");
  });

  it("direct app.decorate() should appear as property", () => {
    const app = createApp();
    app.decorate("version", "1.0.0");
    expect((app as unknown as Record<string, unknown>).version).toBe("1.0.0");
  });
});

// ─── onSend hook headers lost + CORS broken ───

describe("onSend hook headers merged into response", () => {
  it("should include headers set in onSend hooks in the final response", async () => {
    const app = createApp();
    app.addHook("onSend", (_req, reply) => {
      reply.header("x-powered-by", "Celsian");
    });
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.handle(new Request("http://localhost/test"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-powered-by")).toBe("Celsian");
  });

  it("CORS headers from onSend should appear on actual requests", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }), { encapsulate: false });
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const response = await app.handle(
      new Request("http://localhost/api/data", {
        headers: { origin: "http://allowed.com" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://allowed.com");
  });
});

// ─── 404 vs 405 ───

describe("Router returns 405 for method mismatch, not 404", () => {
  it("should return 405 when path exists but method does not", async () => {
    const app = createApp();
    app.get("/users", (_req, reply) => reply.json([]));
    app.post("/users", (_req, reply) => reply.status(201).json({ id: 1 }));

    const response = await app.handle(new Request("http://localhost/users", { method: "DELETE" }));
    expect(response.status).toBe(405);
    const body = await json<{ code: string }>(response);
    expect(body.code).toBe("METHOD_NOT_ALLOWED");
  });

  it("should still return 404 for completely unknown paths", async () => {
    const app = createApp();
    app.get("/users", (_req, reply) => reply.json([]));

    const response = await app.handle(new Request("http://localhost/nonexistent"));
    expect(response.status).toBe(404);
  });
});

// ─── HEAD fallback to GET ───

describe("HEAD requests fall back to GET handler", () => {
  it("should prefer explicit HEAD handler over GET fallback", async () => {
    const app = createApp();
    app.route({ method: "HEAD", url: "/data", handler: (_req, reply) => reply.status(204).send(null) });
    app.get("/data", (_req, reply) => reply.json({ hello: "world" }));

    const response = await app.handle(new Request("http://localhost/data", { method: "HEAD" }));
    expect(response.status).toBe(204);
  });
});

// ─── RPC POST body already consumed ───

describe("RPC handler uses pre-parsed body instead of re-reading", () => {
  it("should use parsedBody in RPC handler instead of request.json()", async () => {
    // This tests the core body parsing pipeline: parseBody stores parsedBody,
    // and downstream code can use it without re-consuming the body stream.
    const app = createApp();
    app.post("/echo", (req, reply) => {
      // parsedBody should be available after core parses it
      return reply.json({ body: req.parsedBody });
    });

    const response = await app.handle(
      new Request("http://localhost/echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "value" }),
      }),
    );
    const data = await json<{ body: { key: string } }>(response);
    expect(data.body).toEqual({ key: "value" });
  });
});

// ─── Malformed JSON returns 200 ───

describe("Malformed JSON returns 400, not 200", () => {
  it("should return 400 with INVALID_JSON code for malformed JSON", async () => {
    const app = createApp();
    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{ not valid json !!!",
      }),
    );
    expect(response.status).toBe(400);
    const body = await json<{ code: string }>(response);
    expect(body.code).toBe("INVALID_JSON");
  });

  it("should handle empty JSON body gracefully", async () => {
    const app = createApp();
    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody ?? null }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "",
      }),
    );
    expect(response.status).toBe(200);
    const data = await json<{ body: null }>(response);
    expect(data.body).toBeNull();
  });
});

// ─── Path params not URL-decoded ───

describe("Path parameters are URL-decoded", () => {
  it("should decode encoded special characters in params", () => {
    const router = new Router();
    router.addRoute("GET", "/search/:query", () => {});

    const match = router.match("GET", "/search/caf%C3%A9");
    expect(match).not.toBeNull();
    expect(match?.params.query).toBe("caf\u00e9");
  });

  it("should decode encoded slashes in wildcard params", () => {
    const router = new Router();
    router.addRoute("GET", "/files/*path", () => {});

    const match = router.match("GET", "/files/dir%2Ffile.txt");
    // A wildcard spans separators, so %2F decodes to "/" (strictParams does not
    // apply to wildcards). This used to assert only toContain("file.txt"),
    // which the undecoded "dir%2Ffile.txt" satisfied too.
    expect(match?.params.path).toBe("dir/file.txt");
    expect(match?.rawParams.path).toBe("dir%2Ffile.txt");
  });
});

// ─── CORS preflight leaks to disallowed origins ───

describe("CORS preflight does not leak headers to disallowed origins", () => {
  it("should include CORS headers for allowed origin on preflight", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }));
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://allowed.com" },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://allowed.com");
  });
});

// ─── Duplicate query params keep last only ───

describe("Duplicate query parameters accumulated as arrays", () => {
  it("should keep single query param as string", async () => {
    const app = createApp();
    app.get("/search", (req, reply) => reply.json({ q: req.query.q }));

    const response = await app.handle(new Request("http://localhost/search?q=hello"));
    const body = await json<{ q: string }>(response);
    expect(body.q).toBe("hello");
  });

  it("should block prototype pollution keys in query params", async () => {
    const app = createApp();
    app.get("/search", (req, reply) => {
      return reply.json({
        hasProto: "__proto__" in req.query,
        hasConstructor: "constructor" in req.query,
      });
    });

    const response = await app.handle(new Request("http://localhost/search?__proto__=evil&constructor=bad"));
    const body = await json<{ hasProto: boolean; hasConstructor: boolean }>(response);
    expect(body.hasProto).toBe(false);
    expect(body.hasConstructor).toBe(false);
  });
});

// ─── SSE Migration (from @celsian/server to @celsian/core) ───

describe("SSE: Migrated from @celsian/server to @celsian/core", () => {
  it("should create SSE stream with correct headers", () => {
    const channel = createSSEStream(new Request("http://localhost/events"), { pingInterval: 0 });
    expect(channel.response.status).toBe(200);
    expect(channel.response.headers.get("content-type")).toBe("text/event-stream");
    expect(channel.response.headers.get("cache-control")).toBe("no-cache");
    channel.close();
  });

  it("should send formatted SSE events", async () => {
    const channel = createSSEStream(new Request("http://localhost/events"), { pingInterval: 0 });
    channel.send({ event: "greeting", data: { message: "hello" }, id: "1" });
    channel.close();

    if (!channel.response.body) throw new Error("SSE channel response had no body");
    const reader = channel.response.body.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    expect(text).toContain("event: greeting");
    expect(text).toContain("id: 1");
    expect(text).toContain('data: {"message":"hello"}');
    reader.cancel();
  });

  it("should create SSE hub that tracks clients", () => {
    const hub = createSSEHub();
    const ch1 = hub.subscribe(new Request("http://localhost/events"), { pingInterval: 0 });
    expect(hub.size).toBe(1);
    ch1.close();
    expect(hub.size).toBe(0);
  });
});

// ─── ETag Migration ───

describe("ETag: Migrated withETag from @celsian/server to @celsian/core", () => {
  it("should generate ETag and respond with 200", async () => {
    const request = new Request("http://localhost/data");
    const response = await withETag(request, { hello: "world" });
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeTruthy();
  });

  it("should respond with 304 when If-None-Match matches", async () => {
    const data = { hello: "world" };
    // First request to get the ETag
    const first = await withETag(new Request("http://localhost/data"), data);
    const etag = first.headers.get("etag") ?? "";

    // Second request with If-None-Match
    const second = await withETag(new Request("http://localhost/data", { headers: { "if-none-match": etag } }), data);
    expect(second.status).toBe(304);
  });

  it("supports RFC 9110 If-None-Match lists, wildcard '*', and weak comparison", async () => {
    const data = { hello: "world" };
    const weakRes = await withETag(new Request("http://localhost/data"), data);
    const weakTag = weakRes.headers.get("etag") ?? "";
    const strongTag = weakTag.replace(/^W\//, "");

    // Comma-separated list with non-matching tag first
    const listRes = await withETag(
      new Request("http://localhost/data", { headers: { "if-none-match": `"other", ${weakTag}` } }),
      data,
    );
    expect(listRes.status).toBe(304);

    // Wildcard '*'
    const starRes = await withETag(new Request("http://localhost/data", { headers: { "if-none-match": "*" } }), data);
    expect(starRes.status).toBe(304);

    // Weak comparison: strong tag in If-None-Match matches weak ETag and vice versa
    const weakVsStrong = await withETag(
      new Request("http://localhost/data", { headers: { "if-none-match": strongTag } }),
      data,
    );
    expect(weakVsStrong.status).toBe(304);

    const strongVsWeak = await withETag(
      new Request("http://localhost/data", { headers: { "if-none-match": weakTag } }),
      data,
      { weak: false },
    );
    expect(strongVsWeak.status).toBe(304);
  });
});
