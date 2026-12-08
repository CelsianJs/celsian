// @celsian/core -- a file gets the same content type from serve()'s staticDir
// as from reply.sendFile()
//
// staticDir had its own ten-entry MIME table without charsets, so the same
// file was `text/html` from staticDir and `text/html; charset=utf-8` from
// sendFile(), and a .gif, .pdf, .csv or .txt was application/octet-stream.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";

const FILES = ["index.html", "app.js", "data.csv", "notes.txt", "pic.gif", "PHOTO.PNG", "doc.pdf", "blob.bin"];

let dir: string;
let server: ServeResult | undefined;
let port = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "celsian-static-type-"));
  for (const name of FILES) await writeFile(join(dir, name), "x");
  const app = createApp();
  app.get("/send/:name", (req, reply) => reply.sendFile(join(dir, req.params.name), { root: dir }));
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    staticDir: dir,
    handleFatalErrors: false,
    shutdownTimeout: 200,
    onReady: (info) => {
      port = info.port;
    },
  });
});

afterAll(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("staticDir content types", () => {
  it.each(FILES)("serves %s with the type sendFile() gives it", async (name) => {
    const fromStatic = await fetch(`http://127.0.0.1:${port}/${name}`);
    const fromSendFile = await fetch(`http://127.0.0.1:${port}/send/${name}`);
    expect(fromStatic.status).toBe(200);
    expect(fromSendFile.status).toBe(200);
    expect(fromStatic.headers.get("content-type")).toBe(fromSendFile.headers.get("content-type"));
    await fromStatic.arrayBuffer();
    await fromSendFile.arrayBuffer();
  });

  it("names the charset for text and the real type for images", async () => {
    const html = await fetch(`http://127.0.0.1:${port}/index.html`);
    const gif = await fetch(`http://127.0.0.1:${port}/pic.gif`);
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(gif.headers.get("content-type")).toBe("image/gif");
    await html.arrayBuffer();
    await gif.arrayBuffer();
  });

  it("does not mark HTML files immutable while keeping immutable cache-control on non-HTML assets", async () => {
    const html = await fetch(`http://127.0.0.1:${port}/index.html`);
    const js = await fetch(`http://127.0.0.1:${port}/app.js`);
    expect(html.headers.get("cache-control")).toBe("no-cache");
    expect(js.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    await html.arrayBuffer();
    await js.arrayBuffer();
  });
});
