// @celsian/core -- inject() sends non-JSON payloads the way fetch() would
//
// It used to JSON.stringify every non-string payload: FormData and Blob became
// `{}` sent as application/json, and a Uint8Array became `{"0":1,"1":2,"2":3}`.

import { describe, expect, it } from "vitest";
import { createApp, upload } from "../src/index.js";

async function echoApp() {
  const app = createApp({ logger: false });
  await app.register(upload(), { encapsulate: false });
  app.post("/echo", async (req) => ({
    contentType: req.headers.get("content-type"),
    bytes: Array.from(await req.bytes()),
  }));
  app.post("/upload", (req) => ({
    files: req.files?.map((f) => [f.fileName, f.size]),
    fields: req.fields,
  }));
  app.post("/form", (req) => Object.fromEntries(req.parsedBody as FormData));
  return app;
}

describe("inject() payload types", () => {
  it("sends FormData as multipart, so upload() sees the file", async () => {
    const app = await echoApp();
    const form = new FormData();
    form.append("note", "hi");
    form.append("f", new Blob(["hello"]), "a.txt");

    const res = await app.inject({ method: "POST", url: "/upload", payload: form });

    expect(await res.json()).toEqual({ files: [["a.txt", 5]], fields: { note: "hi" } });
  });

  it("sends URLSearchParams as a urlencoded form", async () => {
    const app = await echoApp();
    const res = await app.inject({ method: "POST", url: "/form", payload: new URLSearchParams({ a: "1", b: "two" }) });
    expect(await res.json()).toEqual({ a: "1", b: "two" });
  });

  it.each([
    ["Uint8Array", new Uint8Array([1, 2, 255])],
    ["ArrayBuffer", new Uint8Array([1, 2, 255]).buffer],
    ["DataView", new DataView(new Uint8Array([1, 2, 255]).buffer)],
  ])("sends a %s as its bytes, as application/octet-stream", async (_label, payload) => {
    const app = await echoApp();
    const res = await app.inject({ method: "POST", url: "/echo", payload });
    expect(await res.json()).toEqual({ contentType: "application/octet-stream", bytes: [1, 2, 255] });
  });

  it("sends a Blob with its own type, and a content-type header still wins", async () => {
    const app = await echoApp();
    const typed = await app.inject({
      method: "POST",
      url: "/echo",
      payload: new Blob([new Uint8Array([7])], { type: "image/png" }),
    });
    expect(await typed.json()).toEqual({ contentType: "image/png", bytes: [7] });

    const overridden = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/x-custom" },
      payload: new Uint8Array([8]),
    });
    expect(await overridden.json()).toEqual({ contentType: "application/x-custom", bytes: [8] });
  });

  it("streams a ReadableStream body", async () => {
    const app = await echoApp();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([4, 5]));
        controller.close();
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/octet-stream" },
      payload: stream,
    });
    expect(await res.json()).toEqual({ contentType: "application/octet-stream", bytes: [4, 5] });
  });

  it("still sends a plain object as JSON", async () => {
    const app = await echoApp();
    const res = await app.inject({ method: "POST", url: "/echo", payload: { a: 1 } });
    const body = (await res.json()) as { contentType: string; bytes: number[] };
    expect(body.contentType).toBe("application/json");
    expect(Buffer.from(body.bytes).toString()).toBe('{"a":1}');
  });
});
