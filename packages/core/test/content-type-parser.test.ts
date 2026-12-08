import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { json } from "./helpers/json.js";

describe("addContentTypeParser", () => {
  it.each([
    ["application/example; profile=v1", "v1"],
    ["application/example; profile=V2", "V2"],
    ["Application/Example; profile=v1", "v1"],
    ["application/example; profile=v1; charset=utf-8", "v1"],
    ["application/example; profile=V2 ; lang=en", "V2"],
    ["application/example; profile=V2\t; lang=en", "V2"],
    ["application/example; profile=v10", "default"],
    ["application/example; profile=v2", "default"],
    ["application/example", "default"],
  ])("selects the custom parser for %s", async (contentType, selected) => {
    const app = createApp();
    app.addContentTypeParser("application/example", async (request) => ({
      profile: "default",
      text: await request.text(),
    }));
    app.addContentTypeParser("application/example; profile=v1", async (request) => ({
      profile: "v1",
      text: await request.text(),
    }));
    app.addContentTypeParser("Application/Example; profile=V2", async (request) => ({
      profile: "V2",
      text: await request.text(),
    }));
    app.post("/data", (req, reply) => reply.json(req.parsedBody));

    const response = await app.inject({
      method: "POST",
      url: "/data",
      headers: { "content-type": contentType },
      payload: "sample",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ profile: selected, text: "sample" });
  });

  it("should use custom parser for exact content-type match", async () => {
    const app = createApp();

    app.addContentTypeParser("application/xml", async (request) => {
      const text = await request.text();
      return { xml: text };
    });

    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/xml" },
        body: "<root><item>hello</item></root>",
      }),
    );

    expect(response.status).toBe(200);
    const body = await json<{ body: { xml: string } }>(response);
    expect(body.body).toEqual({ xml: "<root><item>hello</item></root>" });
  });

  it("should use custom parser for prefix match (with charset)", async () => {
    const app = createApp();

    app.addContentTypeParser("application/xml", async (request) => {
      const text = await request.text();
      return { xml: text };
    });

    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/xml; charset=utf-8" },
        body: "<data/>",
      }),
    );

    expect(response.status).toBe(200);
    const body = await json<{ body: { xml: string } }>(response);
    expect(body.body).toEqual({ xml: "<data/>" });
  });

  it("should not override built-in parsers when no custom parser matches", async () => {
    const app = createApp();

    app.addContentTypeParser("application/xml", async (request) => {
      const text = await request.text();
      return { xml: text };
    });

    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "value" }),
      }),
    );

    expect(response.status).toBe(200);
    const body = await json<{ body: { key: string } }>(response);
    expect(body.body).toEqual({ key: "value" });
  });

  it("should support multiple custom parsers", async () => {
    const app = createApp();

    app.addContentTypeParser("application/xml", async (request) => {
      return { type: "xml", text: await request.text() };
    });

    app.addContentTypeParser("application/yaml", async (request) => {
      return { type: "yaml", text: await request.text() };
    });

    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const xmlResponse = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/yaml" },
        body: "key: value",
      }),
    );

    const body = await json<{ body: { type: string; text: string } }>(xmlResponse);
    expect(body.body).toEqual({ type: "yaml", text: "key: value" });
  });
});

describe("custom parser bodyLimit enforcement (CORE-06)", () => {
  it("rejects bodies over bodyLimit with 413 before the custom parser runs", async () => {
    const app = createApp({ bodyLimit: 16 });
    let parserRan = false;
    app.addContentTypeParser("application/xml", async (request) => {
      parserRan = true;
      return { xml: await request.text() };
    });
    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/xml" },
        body: "x".repeat(1000),
      }),
    );

    expect(response.status).toBe(413);
    expect(parserRan).toBe(false);
  });

  it("hands the custom parser the full body when under the limit", async () => {
    const app = createApp({ bodyLimit: 1024 });
    app.addContentTypeParser("application/xml", async (request) => ({ xml: await request.text() }));
    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/xml" },
        body: "<ok/>",
      }),
    );

    expect(response.status).toBe(200);
    expect((await json<{ body: { xml: string } }>(response)).body).toEqual({ xml: "<ok/>" });
  });

  it("does not cap custom parsers when bodyLimit is 0 (disabled)", async () => {
    const app = createApp({ bodyLimit: 0 });
    app.addContentTypeParser("application/xml", async (request) => ({ len: (await request.text()).length }));
    app.post("/data", (req, reply) => reply.json({ body: req.parsedBody }));

    const response = await app.handle(
      new Request("http://localhost/data", {
        method: "POST",
        headers: { "content-type": "application/xml" },
        body: "y".repeat(5000),
      }),
    );

    expect(response.status).toBe(200);
    expect((await json<{ body: { len: number } }>(response)).body).toEqual({ len: 5000 });
  });
});
