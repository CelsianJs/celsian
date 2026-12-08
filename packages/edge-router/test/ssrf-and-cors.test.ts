// @celsian/edge-router -- SSRF protection, rewrite hardening, CORS preflight, and multi-Set-Cookie preservation

import { afterEach, describe, expect, it, vi } from "vitest";
import { corsHeaders, preflightResponse } from "../src/cors.js";
import { applyRewrite, compileRoute, compileRoutes, MalformedUriError, matchRoute } from "../src/match.js";
import { isInternalUrl, proxyRequest } from "../src/proxy.js";
import { createEdgeRouter } from "../src/router.js";
import { handleUpdateRoutes } from "../src/update-routes.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isInternalUrl SSRF protection", () => {
  it.each([
    // Bad / non-HTTP(S) schemes
    "ftp://8.8.8.8/file",
    "file:///etc/passwd",
    "gopher://example.com/1",
    "ws://example.com/socket",
    "javascript:alert(1)",
    // Loopback & "this host"
    "http://localhost/admin",
    "http://localhost./admin",
    "http://app.localhost/admin",
    "http://127.0.0.1/admin",
    "http://127.255.255.254/admin",
    "http://0.0.0.0/admin",
    "http://0.1.2.3/admin",
    // RFC 1918 private
    "http://10.0.0.1/internal",
    "http://172.16.0.1/internal",
    "http://172.31.255.254/internal",
    "http://192.168.1.1/internal",
    // IETF protocol assignments (192.0.0.0/24) & benchmark (198.18.0.0/15)
    "http://192.0.0.1/",
    "http://198.18.0.1/",
    "http://198.19.255.254/",
    // Cloud IMDS & link-local (169.254.0.0/16)
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.0.1/",
    // CGNAT (100.64.0.0/10)
    "http://100.64.0.1/",
    "http://100.127.255.254/",
    // Multicast, reserved & broadcast
    "http://224.0.0.1/",
    "http://240.0.0.1/",
    "http://255.255.255.255/",
    // IPv6 unspecified, loopback, unique-local, link-local, site-local, discard, multicast
    "http://[::]/",
    "http://[0:0:0:0:0:0:0:0]/",
    "http://[::1]/",
    "http://[0:0:0:0:0:0:0:1]/",
    "http://[100::1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456:789a::1]/",
    "http://[fe80::1]/",
    "http://[febf::1]/",
    "http://[fec0::1]/",
    "http://[ff02::1]/",
    // IPv4-mapped, IPv4-compatible & NAT64 IPv6 private/IMDS bypasses
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://[::ffff:10.0.0.1]/",
    "http://[::ffff:192.168.1.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::169.254.169.254]/",
    "http://[64:ff9b::10.0.0.1]/",
    "http://[64:ff9b:1::8.8.8.8]/",
    // 6to4 (2002::/16) embedding private/loopback/IMDS IPv4
    "http://[2002:7f00:1::]/",
    "http://[2002:a9fe:a9fe::]/latest/meta-data/",
    "http://[2002:0a00:0001::1]/",
    "http://[2002:c0a8:0101::]/",
    // Teredo (2001:0000::/32) embedding obfuscated private/IMDS client IPv4 or private server IPv4
    "http://[2001:0:4136:e378:8000:63bf:80ff:fffe]/", // client 127.0.0.1
    "http://[2001:0::5601:5601]/", // client 169.254.169.254
    "http://[2001:0:4136:e378::f5ff:fffe]/", // client 10.0.0.1
    "http://[2001:0:7f00:1::f7f7:f7f7]/", // Teredo server 127.0.0.1
    // Local / cloud internal hostnames
    "http://service.local/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://metadata.goog/",
  ])("blocks internal or disallowed origin %s", (raw) => {
    expect(isInternalUrl(new URL(raw))).toBe(true);
  });

  it.each([
    "https://api.example.com/v1",
    "http://8.8.8.8/",
    "http://1.1.1.1/",
    "http://172.15.255.255/",
    "http://172.32.0.1/",
    "http://100.63.255.255/",
    "http://100.128.0.1/",
    "http://192.0.2.1/",
    "http://[2606:4700:4700::1111]/",
    "http://[2001:4860:4860:0:0:0:0:8888]/",
    "http://[::ffff:8.8.8.8]/",
    "http://[::8.8.8.8]/",
    "http://[64:ff9b::8.8.8.8]/",
    "http://[2002:0808:0808::]/", // 6to4 embedding public 8.8.8.8
    "http://[2001:0:4136:e378:8000:63bf:f7f7:f7f7]/", // Teredo public server + public client 8.8.8.8
  ])("allows public origin %s", (raw) => {
    expect(isInternalUrl(new URL(raw))).toBe(false);
  });

  it("handles IPv6 zone IDs and fails closed on malformed IPv6 hostnames", () => {
    expect(isInternalUrl({ protocol: "http:", hostname: "[fe80::1%eth0]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[1::2::3]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[1:2:3:4:5:6:7]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[1:2:3:4:5:6:7:8::9]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[::zzzz]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[::ffff:999.0.0.1]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[::ffff:1.2.3.4.5]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[::ffff:1.a.3.4]" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "" } as URL)).toBe(true);
    expect(isInternalUrl({ protocol: "http:", hostname: "[1:2:3:4:5:6:8.8.8.8]" } as URL)).toBe(false);
  });
});

describe("edge-router rewrite SSRF, path traversal, and malformed URI hardening", () => {
  it.each([".attacker.example/latest", "@169.254.169.254/x", "//169.254.169.254/latest"])(
    "returns 403 in proxyRequest when rewrite %s escapes the configured origin",
    async (rewrite) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const compiled = compileRoute({
        pattern: "/api",
        methods: ["GET"],
        origin: "https://api.example.com",
        rewrite,
      });

      const res = await proxyRequest(new Request("https://edge.example.com/api"), {
        route: compiled,
        params: {},
      });

      expect(res.status).toBe(403);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("blocks protocol-like or host-prefix rewrites in proxyRequest", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const compiled = compileRoute({
      pattern: "/api",
      methods: ["GET"],
      origin: "https://api.example.com",
      rewrite: "https://evil.example/x",
    });

    const res = await proxyRequest(new Request("https://edge.example.com/api"), {
      route: compiled,
      params: {},
    });

    expect(res.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("percent-encodes matched params in applyRewrite to block path traversal and query injection", async () => {
    expect(applyRewrite("/v2/items/:id", { id: "../../admin?debug=1" })).toBe("/v2/items/..%2F..%2Fadmin%3Fdebug%3D1");
    expect(applyRewrite("/v2/items/:missing", {})).toBe("/v2/items/");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const router = createEdgeRouter({
      routes: [
        {
          pattern: "/api/:id",
          methods: ["GET"],
          origin: "https://api.example.com",
          rewrite: "/v2/items/:id",
          headers: { "X-Custom": "1", Host: "evil.internal" },
        },
      ],
    });

    const res = await router.fetch(new Request("https://edge.example.com/api/..%2F..%2Fadmin%3Fdebug=1"));
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const proxiedReq = fetchSpy.mock.calls[0]?.[0] as Request;
    const proxiedUrl = new URL(proxiedReq.url);
    expect(proxiedUrl.origin).toBe("https://api.example.com");
    expect(proxiedUrl.pathname).toBe("/v2/items/..%2F..%2Fadmin%3Fdebug%3D1");
    expect(proxiedUrl.search).toBe("");
    expect(proxiedReq.headers.get("x-custom")).toBe("1");
    expect(proxiedReq.headers.get("host")).toBeNull();
  });

  it("throws MalformedUriError in matchRoute and returns 400 from router on malformed percent-encoding", async () => {
    const routes = compileRoutes([{ pattern: "/api/:id", methods: ["GET"], origin: "https://api.example.com" }]);
    expect(() => matchRoute(routes, "/api/%E0%A4%A", "GET")).toThrow(MalformedUriError);

    const router = createEdgeRouter({
      routes: [{ pattern: "/api/:id", methods: ["GET"], origin: "https://api.example.com" }],
    });

    const res = await router.fetch(new Request("https://edge.example.com/api/%E0%A4%A"));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("malformed") });
  });

  it("rejects invalid rewrite, Host header override, and malformed route fields in handleUpdateRoutes", async () => {
    const key = "validation-key";
    const post = (body: unknown) =>
      handleUpdateRoutes(
        new Request("https://edge.example.com/__routes", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        [],
        key,
      );

    expect((await post("not json")).response.status).toBe(400);
    expect((await post({ notRoutes: [] })).response.status).toBe(400);
    expect(
      (await post({ routes: [{ pattern: 123, methods: ["GET"], origin: "https://api.example.com" }] })).response.status,
    ).toBe(400);
    expect(
      (await post({ routes: [{ pattern: "/a", methods: "GET", origin: "https://api.example.com" }] })).response.status,
    ).toBe(400);
    expect((await post({ routes: [{ pattern: "/a", methods: ["GET"], origin: 123 }] })).response.status).toBe(400);

    // Rewrite validation
    for (const badRewrite of [123, ".attacker.example/latest", "@169.254.169.254/x", "//169.254.169.254/latest"]) {
      const r = await post({
        routes: [{ pattern: "/api/:id", methods: ["GET"], origin: "https://api.example.com", rewrite: badRewrite }],
      });
      expect(r.response.status, `rewrite=${String(badRewrite)}`).toBe(400);
    }

    // Host header rejection (case-insensitive) & headers type validation
    for (const badHeaders of [
      null,
      ["x"],
      { host: "evil.com" },
      { Host: "evil.com" },
      { HOST: "evil.com" },
      { "X-Num": 42 },
    ]) {
      const r = await post({
        routes: [{ pattern: "/api", methods: ["GET"], origin: "https://api.example.com", headers: badHeaders }],
      });
      expect(r.response.status, `headers=${JSON.stringify(badHeaders)}`).toBe(400);
    }

    // Valid rewrite + custom headers
    const ok = await post({
      routes: [
        {
          pattern: "/api/:id",
          methods: ["GET"],
          origin: "https://api.example.com",
          rewrite: "/v2/items/:id",
          headers: { "X-Edge": "true" },
        },
      ],
    });
    expect(ok.response.status).toBe(200);
  });
});

describe("edge-router CORS hardening & Set-Cookie preservation", () => {
  it("omits Access-Control-Allow-* headers on rejected preflights while keeping Vary: Origin", () => {
    const res = preflightResponse("https://evil.example", {
      origin: "https://app.example",
      methods: ["GET", "POST"],
      allowHeaders: ["Authorization"],
      maxAge: 3600,
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Access-Control-Allow-Methods")).toBeNull();
    expect(res.headers.get("Access-Control-Allow-Headers")).toBeNull();
    expect(res.headers.get("Access-Control-Max-Age")).toBeNull();
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("sets Vary: Origin on corsHeaders even when origin is disallowed", () => {
    const headers = corsHeaders("https://evil.example", { origin: ["https://app.example"] });
    expect(headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(headers.Vary).toBe("Origin");
  });

  it("preserves multiple Set-Cookie headers and merges Vary when adding CORS headers", async () => {
    const upstreamHeaders = new Headers({
      "content-type": "application/json",
      vary: "Accept-Encoding",
    });
    upstreamHeaders.append("set-cookie", "a=1; Path=/; HttpOnly");
    upstreamHeaders.append("set-cookie", "b=2; Path=/; Secure");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: upstreamHeaders }),
    );

    const router = createEdgeRouter({
      routes: [{ pattern: "/api/login", methods: ["POST"], origin: "https://api.example.com" }],
      cors: { origin: "https://app.example.com", credentials: true },
    });

    const res = await router.fetch(
      new Request("https://edge.example.com/api/login", {
        method: "POST",
        headers: { Origin: "https://app.example.com" },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/; HttpOnly", "b=2; Path=/; Secure"]);
  });

  it("sets Vary: Origin when absent and avoids duplicating Vary when Origin or * is already present", async () => {
    const router = createEdgeRouter({
      routes: [{ pattern: "/api/data", methods: ["GET"], origin: "https://api.example.com" }],
      cors: { origin: "https://app.example.com" },
    });

    // 1) No Vary header upstream -> sets Vary: Origin
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const res1 = await router.fetch(
      new Request("https://edge.example.com/api/data", { headers: { Origin: "https://app.example.com" } }),
    );
    expect(res1.headers.get("Vary")).toBe("Origin");

    // 2) Upstream already sends Vary: Origin -> keeps single Origin
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("ok", { status: 200, headers: { vary: "Origin" } }),
    );
    const res2 = await router.fetch(
      new Request("https://edge.example.com/api/data", { headers: { Origin: "https://app.example.com" } }),
    );
    expect(res2.headers.get("Vary")).toBe("Origin");

    // 3) Upstream sends Vary: * -> preserves *
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("ok", { status: 200, headers: { vary: "*" } }));
    const res3 = await router.fetch(
      new Request("https://edge.example.com/api/data", { headers: { Origin: "https://app.example.com" } }),
    );
    expect(res3.headers.get("Vary")).toBe("*");
  });
});
