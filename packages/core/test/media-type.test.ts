// @celsian/core -- every Content-Type check compares media-type essences
//
// A substring test is not a media-type test: `text/plain; charset=application/json`
// contains "application/json" but is text/plain, which a cross-origin page can
// send without a CORS preflight. Media types are also case-insensitive, and
// `+json` types are JSON.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp, isJsonMediaType, mediaTypeEssence, upload } from "../src/index.js";

describe("mediaTypeEssence", () => {
  it.each([
    ["application/json", "application/json"],
    ["application/json; charset=utf-8", "application/json"],
    ["  Application/JSON ; charset=UTF-8", "application/json"],
    ["text/plain; charset=application/json", "text/plain"],
    ["", ""],
    [null, ""],
  ])("%j is %j", (input, essence) => {
    expect(mediaTypeEssence(input)).toBe(essence);
  });

  it("returns a canonical value itself, without a copy", () => {
    const value = "application/json";
    expect(mediaTypeEssence(value)).toBe(value);
  });

  it.each([
    ["application/json", true],
    ["application/merge-patch+json", true],
    ["application/vnd.api+json", true],
    ["text/plain", false],
    ["application/jsonp", false],
    ["+json", false],
  ])("isJsonMediaType(%j) is %s", (essence, json) => {
    expect(isJsonMediaType(essence)).toBe(json);
  });
});

describe("body parsing goes by the essence", () => {
  function transferApp() {
    const app = createApp({ logger: false });
    app.route({
      method: "POST",
      url: "/transfer",
      schema: { body: z.object({ to: z.string(), amount: z.number() }) },
      handler: (req, reply) => reply.json({ body: req.parsedBody }),
    });
    return app;
  }
  const payload = '{"to":"eve","amount":100}';

  it("SECURITY: a CORS-safelisted text/plain body is not parsed as JSON", async () => {
    const app = transferApp();
    const res = await app.inject({
      method: "POST",
      url: "/transfer",
      headers: { "content-type": "text/plain; charset=application/json" },
      payload,
    });
    expect(res.status).toBe(400);
  });

  it.each(["Application/JSON", "APPLICATION/JSON; charset=utf-8", "application/merge-patch+json"])(
    "parses %s as JSON",
    async (contentType) => {
      const app = transferApp();
      const res = await app.inject({
        method: "POST",
        url: "/transfer",
        headers: { "content-type": contentType },
        payload,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ body: { to: "eve", amount: 100 } });
    },
  );

  it("parses a form body whose type is spelled in capitals", async () => {
    const app = createApp({ logger: false });
    app.post("/form", (req) => ({ name: (req.parsedBody as FormData).get("name") }));
    const res = await app.inject({
      method: "POST",
      url: "/form",
      headers: { "content-type": "Application/X-WWW-Form-Urlencoded" },
      payload: "name=Ada",
    });
    expect(await res.json()).toEqual({ name: "Ada" });
  });

  it("matches a custom parser on the essence, in any case, with parameters", async () => {
    const app = createApp({ logger: false });
    app.addContentTypeParser("application/xml", async (request) => ({ xml: await request.text() }));
    app.post("/x", (req) => ({ parsed: req.parsedBody }));
    const res = await app.inject({
      method: "POST",
      url: "/x",
      headers: { "content-type": "Application/XML; charset=utf-8" },
      payload: "<a/>",
    });
    expect(await res.json()).toEqual({ parsed: { xml: "<a/>" } });

    // The registered type inside a parameter does not select the parser.
    const smuggled = await app.inject({
      method: "POST",
      url: "/x",
      headers: { "content-type": "text/plain; x=application/xml" },
      payload: "<a/>",
    });
    expect(await smuggled.json()).toEqual({ parsed: "<a/>" });
  });

  it("upload() takes a multipart body whose type is spelled in capitals", async () => {
    const app = createApp({ logger: false });
    await app.register(upload(), { encapsulate: false });
    app.post("/u", (req) => ({ files: (req.files as unknown[]).length }));
    const form = new FormData();
    form.append("f", new Blob(["hello"]), "a.txt");
    const probe = new Request("http://x/", { method: "POST", body: form });
    const boundaryType = probe.headers.get("content-type")!;
    const res = await app.handle(
      new Request("http://localhost/u", {
        method: "POST",
        headers: { "content-type": boundaryType.replace("multipart/form-data", "Multipart/Form-Data") },
        body: await probe.arrayBuffer(),
      }),
    );
    expect(await res.json()).toEqual({ files: 1 });
  });
});
