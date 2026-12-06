// @celsian/core -- A header value with a character from U+0080 to U+00FF goes
// out as one byte on every Node path
//
// fetch `Headers` holds a header value as a ByteString, and Node's own header
// writer sends each character as one Latin-1 byte, so `reply.header("x-name",
// "café")` means the byte 0xE9 on the wire. `inject()` and the other runtimes
// agree. On serve()'s single-write fast path, though, a string body made Node
// join the header block and the body into one string and write it as UTF-8,
// so the same header went out as the two bytes 0xC3 0xA9. A Uint8Array body,
// a streamed body and an empty body already sent the single byte.

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";
import type { CelsianReply } from "../src/types.js";

let server: ServeResult | undefined;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

/** Serve `app`, send one GET over a raw socket, and return the raw reply bytes. */
async function rawGet(app: CelsianApp, path: string): Promise<{ head: Buffer; body: Buffer }> {
  let port = 0;
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    handleFatalErrors: false,
    shutdownTimeout: 200,
    onReady: (info) => {
      port = info.port;
    },
  });
  const raw = await new Promise<Buffer>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => reject(new Error("timed out")), 3000);
    socket.on("data", (data: Buffer) => chunks.push(data));
    socket.on("error", reject);
    socket.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    socket.write(`GET ${path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`);
  });
  const split = raw.indexOf("\r\n\r\n");
  return { head: raw.subarray(0, split), body: raw.subarray(split + 4) };
}

/** The bytes of one header line as sent, found by its lowercase name. */
function headerLine(head: Buffer, name: string): Buffer | undefined {
  let start = 0;
  while (start < head.length) {
    let end = head.indexOf("\r\n", start);
    if (end === -1) end = head.length;
    const line = head.subarray(start, end);
    if (line.toString("latin1").toLowerCase().startsWith(`${name}:`)) return line;
    start = end + 2;
  }
  return undefined;
}

function dechunk(body: Buffer): Buffer {
  const parts: Buffer[] = [];
  let rest = body;
  while (rest.length > 0) {
    const lineEnd = rest.indexOf("\r\n");
    const size = Number.parseInt(rest.subarray(0, lineEnd).toString("latin1"), 16);
    if (size === 0) break;
    parts.push(rest.subarray(lineEnd + 2, lineEnd + 2 + size));
    rest = rest.subarray(lineEnd + 2 + size + 2);
  }
  return Buffer.concat(parts);
}

const VALUE = "café  ÿ";
const EXPECTED_LINE = Buffer.from(`x-name: ${VALUE}`, "latin1");

const BODIES: Array<{ name: string; send: (reply: CelsianReply) => unknown; body: Buffer }> = [
  { name: "an ASCII string body", send: (reply) => reply.send("hello"), body: Buffer.from("hello") },
  {
    name: "a JSON body",
    send: () => ({ ok: true }),
    body: Buffer.from(JSON.stringify({ ok: true })),
  },
  {
    name: "a non-ASCII string body",
    send: (reply) => reply.send("héllo ☃"),
    body: Buffer.from("héllo ☃", "utf8"),
  },
  {
    name: "a Uint8Array body",
    send: (reply) => reply.send(new Uint8Array([1, 2, 3, 0xe9])),
    body: Buffer.from([1, 2, 3, 0xe9]),
  },
  {
    name: "a streamed body",
    send: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("stréam"));
            controller.close();
          },
        }),
        { headers: { "x-name": VALUE } },
      ),
    body: Buffer.from("stréam", "utf8"),
  },
  { name: "an empty body", send: (reply) => reply.status(204).send(null), body: Buffer.alloc(0) },
];

describe("serve(): Latin-1 header values over a real socket", () => {
  for (const { name, send, body } of BODIES) {
    it(`sends each character as one byte with ${name}`, async () => {
      const app = createApp();
      app.get("/h", (_req, reply) => {
        reply.header("x-name", VALUE);
        return send(reply);
      });
      const res = await rawGet(app, "/h");
      expect(headerLine(res.head, "x-name")).toEqual(EXPECTED_LINE);
      const chunked = /transfer-encoding: chunked/i.test(res.head.toString("latin1"));
      expect(chunked ? dechunk(res.body) : res.body).toEqual(body);
      const length = /content-length: (\d+)/i.exec(res.head.toString("latin1"));
      if (length) expect(Number(length[1])).toBe(body.length);
    });
  }

  it("sends the single byte when the headers were read after the Response was built", async () => {
    const app = createApp();
    app.get("/h", (_req, reply) => {
      const res = reply.header("x-name", VALUE).send("h\u00e9llo");
      void res.headers.get("x-name");
      return res;
    });
    const res = await rawGet(app, "/h");
    expect(headerLine(res.head, "x-name")).toEqual(EXPECTED_LINE);
    expect(res.body).toEqual(Buffer.from("h\u00e9llo", "utf8"));
  });

  it("sends the single byte in a Set-Cookie list with a UTF-8 body", async () => {
    const app = createApp();
    app.get("/h", (_req, reply) => {
      reply.header("set-cookie", `a=${VALUE}`).cookie("b", "1");
      return reply.send("h\u00e9llo");
    });
    const res = await rawGet(app, "/h");
    expect(headerLine(res.head, "set-cookie")).toEqual(Buffer.from(`set-cookie: a=${VALUE}`, "latin1"));
    expect(res.body).toEqual(Buffer.from("h\u00e9llo", "utf8"));
  });

  it("matches inject(), which reports the value as set", async () => {
    const app = createApp();
    app.get("/h", (_req, reply) => {
      reply.header("x-name", VALUE);
      return reply.send("hello");
    });
    const injected = await app.inject({ method: "GET", url: "/h" });
    expect(injected.headers.get("x-name")).toBe(VALUE);
    const res = await rawGet(app, "/h");
    expect(headerLine(res.head, "x-name")?.toString("latin1")).toBe(`x-name: ${injected.headers.get("x-name")}`);
  });
});
