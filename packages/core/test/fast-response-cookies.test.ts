// @celsian/core, a fast response's headers and Set-Cookie, without the reply merge behind it
//
// A deferred fast response (the Node adapter's) appends its plain headers to
// its own Headers instead of handing the object to the constructor. Its
// headers must be exactly what the constructor would make of the same object.
//
// fastResponse() puts the cookies on the Response's own headers, after the
// plain ones, and keeps them out of the plain payload headers the Node writer
// sends with `cookies` beside them. The lifecycle's merge re-adds missing reply
// cookies, which would hide a fast response that dropped them, so these cases
// call fastResponse() directly.

import { describe, expect, it } from "vitest";
import { fastResponse, getFastPayload } from "../src/fast-response.js";

describe("fastResponse with cookies", () => {
  for (const deferBody of [false, true]) {
    it(`carries every cookie in order on its own headers (deferBody: ${deferBody})`, async () => {
      const res = fastResponse(
        '{"ok":true}',
        201,
        { "content-type": "application/json", "x-a": "1" },
        ["a=1", "b=2; Path=/"],
        deferBody,
      );

      expect(res.status).toBe(201);
      expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2; Path=/"]);
      expect(res.headers.get("x-a")).toBe("1");
      expect([...res.headers.keys()]).toEqual(["content-type", "set-cookie", "set-cookie", "x-a"]);
      expect(await res.text()).toBe('{"ok":true}');

      const payload = getFastPayload(res);
      expect(payload?.headers).toEqual({ "content-type": "application/json", "x-a": "1" });
      expect(payload?.cookies).toEqual(["a=1", "b=2; Path=/"]);
    });
  }

  it("still refuses an invalid header value", () => {
    expect(() => fastResponse("x", 200, { "x-bad": "a\nb" }, ["a=1"])).toThrow(TypeError);
  });
});

describe("a deferred fast response's own headers", () => {
  const constructed = (headers: Record<string, string>) => [...new Response(null, { status: 200, headers }).headers];

  it("equal what the Response constructor makes of the same object", () => {
    const cases: Array<Record<string, string>> = [
      { "content-type": "application/json; charset=utf-8" },
      { "content-type": "text/plain", "X-Mixed": "1", "x-mixed": "2", "123": "numeric", vary: "a" },
      {},
      { "x-empty": "", "x-obs": "caf\u00e9" },
    ];
    for (const headers of cases) {
      const res = fastResponse("body", 200, { ...headers }, [], true);
      expect([...res.headers]).toEqual(constructed(headers));
    }
  });

  it("adds no Content-Type when the object has none", () => {
    expect(fastResponse("body", 200, { "x-a": "1" }, [], true).headers.get("content-type")).toBeNull();
  });

  it("refuses what the constructor refuses", () => {
    expect(() => fastResponse("x", 200, { "x-bad": "a\nb" }, [], true)).toThrow(TypeError);
    expect(() => fastResponse("x", 200, { "bad name": "1" }, [], true)).toThrow(TypeError);
    expect(() => fastResponse("x", 200, { "x-wide": "\u0100" }, [], true)).toThrow(TypeError);
    const withSymbol = { "x-a": "1", [Symbol("s")]: "2" } as unknown as Record<string, string>;
    expect(() => fastResponse("x", 200, withSymbol, [], true)).toThrow(TypeError);
  });
});
