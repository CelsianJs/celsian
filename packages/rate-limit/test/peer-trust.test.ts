// @celsian/rate-limit, trustedProxies starts its walk at the connecting peer
//
// X-Forwarded-For is only evidence when a proxy we run wrote it. A client that
// connects directly controls the whole header, so the limiter must key on the
// connection's address unless that address is one of the declared proxies.

import { type CelsianApp, createApp, type ServeResult, serve } from "@celsian/core";
import { afterEach, describe, expect, it } from "vitest";
import { type RateLimitOptions, rateLimit } from "../src/index.js";

async function buildApp(options: RateLimitOptions): Promise<CelsianApp> {
  const app = createApp({ logger: false });
  await app.register(rateLimit(options), { encapsulate: false });
  app.get("/api", (req) => ({ ip: req.ip }));
  return app;
}

async function statuses(
  app: CelsianApp,
  n: number,
  remoteAddress: string,
  forwardedFor: (i: number) => string,
): Promise<number[]> {
  const result: number[] = [];
  for (let i = 0; i < n; i++) {
    const res = await app.inject({ url: "/api", remoteAddress, headers: { "x-forwarded-for": forwardedFor(i) } });
    result.push(res.status);
  }
  return result;
}

describe("trustedProxies: an untrusted peer is the client", () => {
  it("SECURITY: a direct client rotating X-Forwarded-For keys on its own address", async () => {
    const app = await buildApp({ max: 3, window: 60_000, trustedProxies: ["10.0.0.0/8"] });

    const seen = await statuses(app, 6, "198.51.100.7", (i) => `203.0.113.${i}`);

    expect(seen).toEqual([200, 200, 200, 429, 429, 429]);
  });

  it("SECURITY: a direct client cannot burn the bucket of the address it names", async () => {
    const app = await buildApp({ max: 3, window: 60_000, trustedProxies: ["10.0.0.0/8"] });

    // The attacker connects directly and claims to be the victim.
    await statuses(app, 5, "198.51.100.7", () => "203.0.113.9");

    // The victim arrives through our proxy and finds an untouched bucket.
    const victim = await app.inject({
      url: "/api",
      remoteAddress: "10.0.0.9",
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(victim.status).toBe(200);
    expect(victim.headers.get("x-ratelimit-remaining")).toBe("2");
  });

  it("reads the header when the peer is a declared proxy, and stops at the first untrusted hop", async () => {
    const app = await buildApp({ max: 1, window: 60_000, trustedProxies: ["10.0.0.0/8"] });

    // 10.0.0.9 (peer) and 10.0.0.7 are ours; 203.0.113.5 is the client; the
    // rotating left-most entry is what the client wrote, and is ignored.
    const seen = await statuses(app, 3, "10.0.0.9", (i) => `9.9.9.${i}, 203.0.113.5, 10.0.0.7`);

    expect(seen).toEqual([200, 429, 429]);
  });

  it("treats an IPv4-mapped peer as the IPv4 proxy it is", async () => {
    const app = await buildApp({ max: 1, window: 60_000, trustedProxies: ["10.0.0.0/8"] });

    expect(await statuses(app, 1, "::ffff:10.0.0.9", () => "203.0.113.1")).toEqual([200]);
    expect(await statuses(app, 1, "::ffff:10.0.0.9", () => "203.0.113.2")).toEqual([200]);
    expect(await statuses(app, 1, "::ffff:10.0.0.9", () => "203.0.113.1")).toEqual([429]);
  });
});

describe("trustedProxies over a real socket", () => {
  let server: ServeResult | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function fetchStatuses(app: CelsianApp, n: number): Promise<number[]> {
    let port = 0;
    server = await serve(app, {
      port: 0,
      host: "127.0.0.1",
      handleFatalErrors: false,
      shutdownTimeout: 200,
      onReady: (info) => {
        port = info.port;
      },
    });
    const result: number[] = [];
    for (let i = 0; i < n; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/api`, { headers: { "x-forwarded-for": `203.0.113.${i}` } });
      await res.arrayBuffer();
      result.push(res.status);
    }
    return result;
  }

  it("SECURITY: a forged header from an undeclared peer does not mint buckets", async () => {
    const app = await buildApp({ max: 3, window: 60_000, trustedProxies: ["10.0.0.0/8"] });

    expect(await fetchStatuses(app, 6)).toEqual([200, 200, 200, 429, 429, 429]);
  });

  it("follows the header when the loopback peer is declared as a proxy", async () => {
    const app = await buildApp({ max: 3, window: 60_000, trustedProxies: ["127.0.0.1"] });

    // Each request names a different client through a trusted proxy.
    expect(await fetchStatuses(app, 6)).toEqual([200, 200, 200, 200, 200, 200]);
  });
});
