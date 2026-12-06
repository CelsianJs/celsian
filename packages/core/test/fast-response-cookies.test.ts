// @celsian/core, Set-Cookie on a fast response, without the reply merge behind it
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
