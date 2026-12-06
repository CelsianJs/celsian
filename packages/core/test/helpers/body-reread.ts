// @celsian/core -- test helper: an app whose handlers read the request body
// again after the framework parsed it, shared by every transport's test.

import { expect } from "vitest";
import { createApp } from "../../src/app.js";
import type { CelsianRequest } from "../../src/types.js";

export type SendBody = (
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string,
) => Promise<{
  status: number;
  body: string;
}>;

const decoder = new TextDecoder();

/** Every body reader, each read twice where the result can be compared. */
async function readEverything(req: CelsianRequest): Promise<Record<string, unknown>> {
  const contentType = req.headers.get("content-type") ?? "";
  const blob = await req.blob();
  return {
    parsed: req.parsedBody instanceof FormData ? Object.fromEntries(req.parsedBody) : req.parsedBody,
    bodyUsed: req.bodyUsed,
    text: await req.text(),
    textAgain: await req.text(),
    json: contentType.includes("json") ? await req.json() : null,
    arrayBuffer: decoder.decode(await req.arrayBuffer()),
    bytes: decoder.decode(await req.bytes()),
    blob: await blob.text(),
    blobType: blob.type,
    stream: await new Response(req.body).text(),
    form: contentType.includes("form") ? Object.fromEntries(await req.formData()) : null,
    clone: await req.clone().text(),
  };
}

export function bodyRereadApp() {
  const app = createApp({ logger: false });
  app.addContentTypeParser("application/x-upper", async (request) => (await request.text()).toUpperCase());
  app.post("/read", async (req) => readEverything(req));
  // A body the framework does not parse is read straight from the transport:
  // nothing is kept, so a second read fails the way a Web Request's does.
  app.post("/raw", async (req) => {
    const first = await req.text();
    const usedAfterFirst = req.bodyUsed;
    let second: string;
    try {
      await req.text();
      second = "read twice";
    } catch (error) {
      second = (error as Error).name;
    }
    return { first, usedAfterFirst, second };
  });
  return app;
}

const MULTIPART =
  '--b\r\ncontent-disposition: form-data; name="a"\r\n\r\n1\r\n' +
  '--b\r\ncontent-disposition: form-data; name="b"\r\n\r\ntwo\r\n--b--\r\n';

/** The cases, each with what every reader must return. */
export async function expectBodyReread(send: SendBody): Promise<void> {
  const json = await send("POST", "/read", { "content-type": "application/json" }, '{"n":1,"s":"é"}');
  expect(json.status).toBe(200);
  expect(JSON.parse(json.body)).toEqual({
    parsed: { n: 1, s: "é" },
    bodyUsed: false,
    text: '{"n":1,"s":"é"}',
    textAgain: '{"n":1,"s":"é"}',
    json: { n: 1, s: "é" },
    arrayBuffer: '{"n":1,"s":"é"}',
    bytes: '{"n":1,"s":"é"}',
    blob: '{"n":1,"s":"é"}',
    blobType: "application/json",
    stream: '{"n":1,"s":"é"}',
    form: null,
    clone: '{"n":1,"s":"é"}',
  });

  const text = await send("POST", "/read", { "content-type": "text/plain" }, "hello");
  const plain = JSON.parse(text.body);
  expect([text.status, plain.parsed, plain.text, plain.textAgain, plain.stream, plain.clone]).toEqual([
    200,
    "hello",
    "hello",
    "hello",
    "hello",
    "hello",
  ]);

  const urlencoded = await send("POST", "/read", { "content-type": "application/x-www-form-urlencoded" }, "a=1&b=two");
  const form = JSON.parse(urlencoded.body);
  expect([urlencoded.status, form.parsed, form.form, form.text]).toEqual([
    200,
    { a: "1", b: "two" },
    { a: "1", b: "two" },
    "a=1&b=two",
  ]);

  const multipart = await send("POST", "/read", { "content-type": "multipart/form-data; boundary=b" }, MULTIPART);
  const parts = JSON.parse(multipart.body);
  expect([multipart.status, parts.parsed, parts.form, parts.text]).toEqual([
    200,
    { a: "1", b: "two" },
    { a: "1", b: "two" },
    MULTIPART,
  ]);

  const custom = await send("POST", "/read", { "content-type": "application/x-upper" }, "shout");
  const upper = JSON.parse(custom.body);
  expect([custom.status, upper.parsed, upper.text, upper.bytes]).toEqual([200, "SHOUT", "shout", "shout"]);

  const raw = await send("POST", "/raw", { "content-type": "application/octet-stream" }, "bytes");
  expect([raw.status, JSON.parse(raw.body)]).toEqual([
    200,
    { first: "bytes", usedAfterFirst: true, second: "TypeError" },
  ]);
}
