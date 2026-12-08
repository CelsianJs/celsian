// @celsian/edge-router -- SSRF protection, CORS preflight, and multi-Set-Cookie preservation

import { afterEach, describe, expect, it, vi } from "vitest";
import { corsHeaders, preflightResponse } from "../src/cors.js";
import { isInternalUrl } from "../src/proxy.js";
import { createEdgeRouter } from "../src/router.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isInternalUrl SSRF protection", () => {
  it.each([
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
    // Cloud IMDS & link-local (169.254.0.0/16)
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.0.1/",
    // CGNAT (100.64.0.0/10)
    "http://100.64.0.1/",
    "http://100.127.255.254/",
    // Multicast & reserved
    "http://224.0.0.1/",
    "http://255.255.255.255/",
    // IPv6 unspecified, loopback, unique-local, link-local
    "http://[::]/",
    "http://[0:0:0:0:0:0:0:0]/",
    "http://[::1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456:789a::1]/",
    "http://[fe80::1]/",
    "http://[febf::1]/",
    "http://[ff02::1]/",
    // IPv4-mapped & NAT64 IPv6 private/IMDS bypasses
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://[::ffff:10.0.0.1]/",
    "http://[::ffff:192.168.1.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::169.254.169.254]/",
    "http://[64:ff9b::10.0.0.1]/",
    // Local / cloud internal hostnames
    "http://service.local/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://metadata.goog/",
  ])("blocks internal origin %s", (raw) => {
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
    "http://[2606:4700:4700::1111]/",
    "http://[::ffff:8.8.8.8]/",
  ])("allows public origin %s", (raw) => {
    expect(isInternalUrl(new URL(raw))).toBe(false);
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
});
