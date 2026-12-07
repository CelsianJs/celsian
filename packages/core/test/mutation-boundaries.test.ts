// @celsian/core -- boundary values the round 3 mutation run showed no test held
//
// Each case sits exactly on a comparison's edge, so flipping `<=` to `<` (or
// `>=` to `>`, or dropping a character class member) changes the result.

import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSecureDefault, serializeCookie } from "../src/cookie.js";
import { HttpError } from "../src/errors.js";
import { createApp } from "../src/index.js";
import { Router } from "../src/router.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cookie names: every C0 control character is refused (M01)", () => {
  it("refuses 0x1f, the last C0 control character", () => {
    expect(() => serializeCookie("a\x1fb", "v")).toThrow(/Invalid cookie name/);
  });

  it("refuses 0x00 and 0x7f, and accepts 0x20's neighbour 0x21", () => {
    expect(() => serializeCookie("a\x00b", "v")).toThrow(/Invalid cookie name/);
    expect(() => serializeCookie("a\x7fb", "v")).toThrow(/Invalid cookie name/);
    expect(serializeCookie("a!b", "v")).toMatch(/^a!b=v/);
  });
});

describe("strictParams refuses a backslash as well as a slash (M04)", () => {
  const router = new Router({ strictParams: true });
  router.addRoute("GET", "/files/:name", () => new Response("ok"));

  it("%5C (a backslash) in a param is a 400", () => {
    expect(() => router.match("GET", "/files/..%5Cetc")).toThrow(HttpError);
  });

  it("%2F and %00 are 400s, and a plain name still matches", () => {
    expect(() => router.match("GET", "/files/..%2Fetc")).toThrow(HttpError);
    expect(() => router.match("GET", "/files/a%00b")).toThrow(HttpError);
    expect(router.match("GET", "/files/report.pdf")?.params.name).toBe("report.pdf");
  });
});

describe("an HttpError of exactly 500 is reported like any other 5xx (M06)", () => {
  async function reported(status: number): Promise<boolean> {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp();
    app.get("/fail", () => {
      throw new HttpError(status, "intentional");
    });
    const response = await app.inject({ url: "/fail" });
    expect(response.status).toBe(status);
    const wasReported = errorSpy.mock.calls.some((call) => String(call[0]).includes(`failed with ${status}`));
    errorSpy.mockRestore();
    return wasReported;
  }

  it("500 is reported on stderr when the app has no logger", async () => {
    expect(await reported(500)).toBe(true);
  });

  it("499 is the client's error and is not reported; 503 is", async () => {
    expect(await reported(499)).toBe(false);
    expect(await reported(503)).toBe(true);
  });
});

describe("172.16.0.0/12 ends at 172.31 (M02)", () => {
  it("172.31.x is private, so cookies default to not Secure over http", () => {
    expect(resolveSecureDefault("http://172.31.0.5/")).toBe(false);
  });

  it("172.32.x is public, so cookies default to Secure", () => {
    expect(resolveSecureDefault("http://172.32.0.5/")).toBe(true);
  });
});
