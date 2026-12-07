import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { cors } from "../src/plugins/cors.js";

describe("CORS Plugin", () => {
  it("should handle OPTIONS preflight with 204", async () => {
    const app = createApp();
    await app.register(cors());
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/api/data",
      headers: { origin: "http://example.com" },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("should set CORS headers on regular requests", async () => {
    const app = createApp();
    await app.register(cors());
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      url: "/api/data",
      headers: { origin: "http://example.com" },
    });
    expect(response.status).toBe(200);
    // The title's promise: it used to check only the 200.
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("should respect specific origin", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }));
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const allowed = await app.inject({
      method: "OPTIONS",
      url: "/api/data",
      headers: { origin: "http://allowed.com" },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://allowed.com");
  });

  it("should support array of origins", async () => {
    const app = createApp();
    await app.register(
      cors({
        origin: ["http://a.com", "http://b.com"],
      }),
    );
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://b.com" },
    });
    expect(response.headers.get("access-control-allow-origin")).toBe("http://b.com");
  });

  it("should support origin function", async () => {
    const app = createApp();
    await app.register(
      cors({
        origin: (o) => o.endsWith(".example.com"),
      }),
    );
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://app.example.com" },
    });
    expect(response.headers.get("access-control-allow-origin")).toBe("http://app.example.com");
  });

  it("should include credentials header when enabled", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://example.com", credentials: true }));
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://example.com" },
    });
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("varies allowed preflight headers only when they are reflected", async () => {
    for (const allowedHeaders of [[], ["x-fixed"]]) {
      const app = createApp();
      await app.register(cors({ origin: "https://example.com", allowedHeaders }));
      const res = await app.inject({
        method: "OPTIONS",
        url: "/resource",
        headers: { origin: "https://example.com", "access-control-request-headers": "x-requested" },
      });
      expect(res.headers.get("access-control-allow-headers")).toBe(allowedHeaders[0] ?? "x-requested");
      expect(res.headers.get("vary")).toBe(allowedHeaders.length ? "Origin" : "Origin, Access-Control-Request-Headers");
    }
  });

  it("should include max-age on preflight", async () => {
    const app = createApp();
    await app.register(cors({ maxAge: 3600 }));
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://example.com" },
    });
    expect(response.headers.get("access-control-max-age")).toBe("3600");
  });

  it("should include allowed methods", async () => {
    const app = createApp();
    await app.register(cors({ methods: ["GET", "POST"] }));
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://example.com" },
    });
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST");
  });

  // ─── BUG-12: CORS should not leak headers to disallowed origins ───

  it("should not leak CORS headers for disallowed origins on preflight", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }));
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      method: "OPTIONS",
      url: "/test",
      headers: { origin: "http://evil.com" },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("access-control-allow-methods")).toBeNull();
  });

  it("should not set CORS headers on actual requests from disallowed origins", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }), { encapsulate: false });
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      url: "/test",
      headers: { origin: "http://evil.com" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("should apply CORS headers to actual requests from allowed origins", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }), { encapsulate: false });
    app.get("/test", (_req, reply) => reply.json({ ok: true }));

    const response = await app.inject({
      url: "/test",
      headers: { origin: "http://allowed.com" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://allowed.com");
  });
});

describe("CORS Vary: Origin (CORE-05)", () => {
  it("sets Vary: Origin on actual responses when origin is a specific string", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }));
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const res = await app.inject({ url: "/api/data", headers: { origin: "http://allowed.com" } });
    expect(res.headers.get("vary")).toContain("Origin");
    expect(res.headers.get("access-control-allow-origin")).toBe("http://allowed.com");
  });

  it("sets Vary: Origin on preflight responses for non-wildcard origins", async () => {
    const app = createApp();
    await app.register(cors({ origin: ["http://a.com", "http://b.com"] }));
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/data",
      headers: { origin: "http://a.com" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("vary")).toContain("Origin");
  });

  it("sets Vary: Origin even when the request origin is disallowed (cache safety)", async () => {
    const app = createApp();
    await app.register(cors({ origin: "http://allowed.com" }));
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const actual = await app.inject({ url: "/api/data", headers: { origin: "http://evil.com" } });
    expect(actual.headers.get("vary")).toContain("Origin");
    expect(actual.headers.get("access-control-allow-origin")).toBeNull();

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/api/data",
      headers: { origin: "http://evil.com" },
    });
    expect(preflight.headers.get("vary")).toContain("Origin");
  });

  it("sets Vary: Origin for function-based origins", async () => {
    const app = createApp();
    await app.register(cors({ origin: (o) => o.endsWith(".trusted.com") }));
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const res = await app.inject({ url: "/api/data", headers: { origin: "http://x.trusted.com" } });
    expect(res.headers.get("vary")).toContain("Origin");
    expect(res.headers.get("access-control-allow-origin")).toBe("http://x.trusted.com");
  });

  it("does NOT set Vary: Origin for the literal wildcard origin", async () => {
    const app = createApp();
    await app.register(cors()); // origin: "*"
    app.get("/api/data", (_req, reply) => reply.json({ ok: true }));

    const actual = await app.inject({ url: "/api/data", headers: { origin: "http://anyone.com" } });
    expect(actual.headers.get("vary")).toBeNull();

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/api/data",
      headers: { origin: "http://anyone.com" },
    });
    expect(preflight.headers.get("vary")).toBe("Access-Control-Request-Headers");
  });
});

describe("credentialed CORS", () => {
  async function credentialedApp(encapsulate: boolean) {
    const app = createApp({ logger: false });
    await app.register(cors({ origin: "https://app.example", credentials: true, allowedHeaders: ["content-type"] }), {
      encapsulate,
    });
    app.post("/api/data", () => ({ ok: true }));
    return app;
  }

  it.each([true, false])(
    "a preflight from an allowed origin allows credentials (encapsulate: %s)",
    async (encapsulate) => {
      const app = await credentialedApp(encapsulate);
      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/data",
        headers: { origin: "https://app.example", "access-control-request-method": "POST" },
      });

      // Without this header the browser blocks every credentialed cross-origin call.
      expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");
      expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.example");
      expect(preflight.headers.get("vary")).toBe("Origin");
    },
  );

  it("a preflight from another origin gets no CORS headers", async () => {
    const app = await credentialedApp(true);
    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/api/data",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("Vary on reflected origins", () => {
  it("leaves Vary: * alone, since it already covers Origin", async () => {
    const app = createApp({ logger: false });
    await app.register(cors({ origin: ["https://app.example"] }), { encapsulate: false });
    app.get("/any", (_req, reply) => reply.header("vary", "*").json({ ok: true }));
    // A hook after cors (a response cache, say) must still see the lone "*",
    // which means "never cache"; "*, Origin" is not a valid Vary value.
    const seen: unknown[] = [];
    app.addHook("onSend", (_req, reply) => {
      seen.push(reply.headers.vary);
    });

    const res = await app.inject({ url: "/any", headers: { origin: "https://app.example" } });

    expect(res.headers.get("vary")).toBe("*");
    expect(seen).toEqual(["*"]);
  });

  it("appends Origin to an existing Vary once", async () => {
    const app = createApp({ logger: false });
    await app.register(cors({ origin: ["https://app.example"] }), { encapsulate: false });
    app.get("/enc", (_req, reply) => reply.header("vary", "Accept-Encoding").json({ ok: true }));
    app.get("/both", (_req, reply) => reply.header("vary", "accept-encoding, ORIGIN").json({ ok: true }));

    const enc = await app.inject({ url: "/enc", headers: { origin: "https://app.example" } });
    const both = await app.inject({ url: "/both", headers: { origin: "https://app.example" } });

    expect(enc.headers.get("vary")).toBe("Accept-Encoding, Origin");
    expect(both.headers.get("vary")).toBe("accept-encoding, ORIGIN");
  });
});

describe("cors() next to an app's own root wildcard", () => {
  it("names the application route in a wildcard conflict", async () => {
    const app = createApp({ logger: false });
    await app.register(cors());
    app.get("/*file", () => "ok");
    expect(() => app.post("/*rest", () => "ok")).toThrow(/"\/\*file" already declares/);
  });

  it.each([true, false])("allows a SPA fallback whether CORS registers first (%s)", async (corsFirst) => {
    const app = createApp({ logger: false });
    const configureCors = () => app.register(cors({ origin: "https://app.example" }), { encapsulate: false });
    if (corsFirst) await configureCors();
    app.get("/*", (req) => ({ fallback: req.params["*"] }));
    if (!corsFirst) await configureCors();

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/deep/link",
      headers: { origin: "https://app.example", "access-control-request-method": "GET" },
    });
    const page = await app.inject({ url: "/deep/link" });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.example");
    expect(await page.json()).toEqual({ fallback: "deep/link" });
  });
});
