// @celsian/rate-limit -- the docs' rate-limit examples identify clients safely
//
// docs/plugins.md and docs/hooks.md showed `trustProxy: true` in every example.
// That trusts X-Forwarded-For from anyone, which the plugin's own error calls
// a last resort: a client that reaches the app directly rotates the header and
// gets a fresh bucket. Copied examples should use `trustedProxies` or a
// `keyGenerator`.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rateLimit } from "../src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function rateLimitCalls(path: string): string[] {
  return [...readFileSync(join(ROOT, path), "utf8").matchAll(/rateLimit\(\{[^}]*\}\)/g)].map((m) => m[0]);
}

describe("rate-limit examples in the docs", () => {
  it.each(["docs/plugins.md", "docs/hooks.md"])("%s uses trustedProxies or a keyGenerator", (path) => {
    const calls = rateLimitCalls(path);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call).not.toContain("trustProxy: true");
      expect(call).toMatch(/trustedProxies|keyGenerator/);
    }
  });

  it("the example options construct a limiter", () => {
    expect(() => rateLimit({ max: 5, window: 60_000, trustedProxies: ["10.0.0.0/8"] })).not.toThrow();
  });
});
