// @celsian/core, req.query parses exactly as URLSearchParams does
//
// An ASCII query string is split and decoded without a URLSearchParams object;
// anything that parser cannot decode the same way (non-ASCII text, malformed
// or non-UTF-8 escapes) is handed to URLSearchParams. Either way `req.query`
// must equal what URLSearchParams gives, with prototype keys dropped and
// repeated keys collected into an array.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { startServer } from "./helpers/raw-http.js";

/** What req.query must be: URLSearchParams entries, blocked keys dropped, repeats collected. */
function reference(queryString: string): Array<[string, string | string[]]> {
  const query = new Map<string, string | string[]>();
  for (const [key, value] of new URLSearchParams(queryString)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const existing = query.get(key);
    query.set(key, existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value]);
  }
  return [...query];
}

const CASES = [
  "page=2&limit=50&sort=name&order=desc&q=hello%20world&tags=a&tags=b",
  "?a=1",
  "a",
  "=",
  "=x",
  "&&",
  "a=1&&b=2&",
  "a=&b",
  "a=b=c",
  "tags=a&tags=b&tags=c",
  "q=hello+world&plus=%2B&amp=%26&eq=%3D",
  "%2B=%2B",
  "euro=%E2%82%AC&emoji=%F0%9F%98%80",
  "lone=%ED%A0%80",
  "overlong=%C0%AF",
  "bad=%zz&pct=%&tail=%4",
  "nul=%00",
  "raw=café",
  "hash=a#b=c",
  "__proto__=1&constructor=2&prototype=3&ok=4",
];

describe("req.query", () => {
  it.each(CASES)("parses %j as URLSearchParams does", async (queryString) => {
    const app = createApp();
    app.get("/q", (req) => ({ entries: Object.entries(req.query) }));
    const res = await app.inject({ method: "GET", url: `/q?${queryString}` });
    expect(((await res.json()) as { entries: unknown }).entries).toEqual(reference(queryString));
  });

  it("decodes before collecting, and only after splitting on & and =", async () => {
    const app = createApp();
    app.get("/q", (req) => ({ query: req.query }));
    const res = await app.inject({ method: "GET", url: "/q?q=a+b%2Bc&k%3Dx=1%262&t=1&t=2&t=3" });
    expect(await res.json()).toEqual({ query: { q: "a b+c", "k=x": "1&2", t: ["1", "2", "3"] } });
  });

  it("parses the same over a real socket", async () => {
    const app = createApp();
    app.get("/q", (req) => ({ query: req.query, proto: Object.getPrototypeOf(req.query) }));
    const server = await startServer(app, { shutdownTimeout: 200 });
    try {
      const res = await server.send({ path: "/q?a=1&a=2&b=%E2%82%AC&c=%zz&__proto__=x&d" });
      expect(JSON.parse(res.body)).toEqual({ query: { a: ["1", "2"], b: "€", c: "%zz", d: "" }, proto: null });
    } finally {
      await server.close();
    }
  });
});
