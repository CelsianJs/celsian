// @celsian/core -- request bodies read by the body parser under serve() on Node
//
// Pins, over real sockets, what the JSON and text parsers do with a body that
// arrives from a Node IncomingMessage: the exact 413 for a body over the limit
// (declared, chunked in one write, chunked over time), what the keep-alive
// socket does next, a body read again or cloned after parsing, a clone taken
// before parsing, an upload the client abandons, and decoding (BOM, invalid
// UTF-8, a character split across chunks).

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { type ServeResult, serve } from "../src/serve.js";

let server: ServeResult | undefined;
let port = 0;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

async function listen(app: CelsianApp): Promise<void> {
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    handleFatalErrors: false,
    shutdownTimeout: 200,
    onReady: (info) => {
      port = info.port;
    },
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Drop what changes between runs: the Date header, the dev-only stack, chunk sizes that include it. */
function normalize(text: string): string {
  return text
    .replace(/\r\ndate: [^\r]*/gi, "")
    .replace(/,"stack":"(?:[^"\\]|\\.)*"/g, "")
    .replace(/\r\n\r\n[0-9a-f]+\r\n/g, "\r\n\r\n<chunk>\r\n");
}

/**
 * Write the pieces on one socket (a number is a pause in ms) and collect what
 * comes back until `done(text)`, the socket closes, or `quietMs` pass with no data.
 */
function exchange(
  pieces: Array<string | Buffer | number>,
  done: (text: string) => boolean,
  quietMs = 600,
): Promise<{ text: string; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    let text = "";
    let closed = false;
    let quiet: NodeJS.Timeout | undefined;
    const finish = () => {
      clearTimeout(quiet);
      socket.destroy();
      resolve({ text: normalize(text), closed });
    };
    const arm = () => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, quietMs);
    };
    socket.on("data", (data) => {
      text += data.toString("latin1");
      if (done(text)) finish();
      else arm();
    });
    socket.on("close", () => {
      closed = true;
      finish();
    });
    socket.on("error", () => {});
    socket.on("connect", async () => {
      arm();
      for (const piece of pieces) {
        if (typeof piece === "number") await sleep(piece);
        else if (!socket.destroyed) socket.write(piece);
      }
    });
  });
}

function limitedApp(): CelsianApp {
  const app = createApp({ bodyLimit: 1024 });
  app.post("/json", (req) => ({ got: req.parsedBody }));
  app.post("/text", (req) => ({ length: (req.parsedBody as string).length }));
  app.get("/next", () => "next");
  return app;
}

const big = JSON.stringify({ data: "y".repeat(4096) });
const chunk = (s: string) => `${Buffer.byteLength(s).toString(16)}\r\n${s}\r\n`;

describe("a body over the limit", () => {
  it("with content-length: 413 before reading, and the socket serves the next request", async () => {
    await listen(limitedApp());
    const { text, closed } = await exchange(
      [
        `POST /json HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${big.length}\r\n\r\n`,
        big,
        "GET /next HTTP/1.1\r\nhost: x\r\n\r\n",
      ],
      (t) => t.endsWith("next"),
    );
    expect(text).toMatchInlineSnapshot(`
      "HTTP/1.1 413 Payload Too Large
      content-type: application/json; charset=utf-8
      Connection: keep-alive
      Keep-Alive: timeout=5
      Transfer-Encoding: chunked

      <chunk>
      {"error":"Payload Too Large: request body exceeds the 1024 byte limit (received at least 4107 bytes). Raise it with createApp({ bodyLimit: <bytes> }) or lower the payload size.","statusCode":413,"code":"PAYLOAD_TOO_LARGE"}
      0

      HTTP/1.1 200 OK
      content-type: text/plain; charset=utf-8
      content-length: 4
      Connection: keep-alive
      Keep-Alive: timeout=5

      next"
    `);
    expect(closed).toBe(false);
  });

  it("chunked in one write: 413 counting every chunk that had arrived, then the socket", async () => {
    await listen(limitedApp());
    const { text, closed } = await exchange(
      [
        "POST /json HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n" +
          chunk(big.slice(0, 1100)) +
          chunk(big.slice(1100)) +
          "0\r\n\r\n",
        50,
        "GET /next HTTP/1.1\r\nhost: x\r\n\r\n",
      ],
      (t) => t.endsWith("next"),
    );
    expect(text).toMatchInlineSnapshot(`
      "HTTP/1.1 413 Payload Too Large
      content-type: application/json; charset=utf-8
      Connection: keep-alive
      Keep-Alive: timeout=5
      Transfer-Encoding: chunked

      <chunk>
      {"error":"Payload Too Large: request body exceeds the 1024 byte limit (received at least 1100 bytes). Raise it with createApp({ bodyLimit: <bytes> }) or lower the payload size.","statusCode":413,"code":"PAYLOAD_TOO_LARGE"}
      0

      HTTP/1.1 200 OK
      content-type: text/plain; charset=utf-8
      content-length: 4
      Connection: keep-alive
      Keep-Alive: timeout=5

      next"
    `);
    expect(closed).toBe(false);
  });

  it("chunked over time: 413 at the chunk that crosses the limit, then the socket", async () => {
    await listen(limitedApp());
    const { text, closed } = await exchange(
      [
        "POST /text HTTP/1.1\r\nhost: x\r\ncontent-type: text/plain\r\ntransfer-encoding: chunked\r\n\r\n",
        chunk("a".repeat(600)),
        40,
        chunk("b".repeat(600)),
        40,
        chunk("c".repeat(600)),
        40,
        "0\r\n\r\n",
        40,
        "GET /next HTTP/1.1\r\nhost: x\r\n\r\n",
      ],
      (t) => t.endsWith("next"),
    );
    expect(text).toMatchInlineSnapshot(`
      "HTTP/1.1 413 Payload Too Large
      content-type: application/json; charset=utf-8
      Connection: keep-alive
      Keep-Alive: timeout=5
      Transfer-Encoding: chunked

      <chunk>
      {"error":"Payload Too Large: request body exceeds the 1024 byte limit (received at least 1200 bytes). Raise it with createApp({ bodyLimit: <bytes> }) or lower the payload size.","statusCode":413,"code":"PAYLOAD_TOO_LARGE"}
      0

      HTTP/1.1 200 OK
      content-type: text/plain; charset=utf-8
      content-length: 4
      Connection: keep-alive
      Keep-Alive: timeout=5

      next"
    `);
    expect(closed).toBe(false);
  });
});

describe("a parsed body", () => {
  it("refuses a second read, a clone and reports bodyUsed, as the eager Request did", async () => {
    const app = createApp();
    app.post("/again", async (req) => {
      const outcome = async (fn: () => unknown) => {
        try {
          await fn();
          return "ok";
        } catch (error) {
          return `${(error as Error).name}: ${(error as Error).message}`;
        }
      };
      return {
        got: req.parsedBody,
        used: req.bodyUsed,
        hasBody: req.body !== null,
        text: await outcome(() => req.text()),
        json: await outcome(() => req.json()),
        clone: await outcome(() => req.clone()),
      };
    });
    await listen(app);
    const res = await fetch(`http://127.0.0.1:${port}/again`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(await res.json()).toMatchInlineSnapshot(`
      {
        "clone": "TypeError: unusable",
        "got": {
          "a": 1,
        },
        "hasBody": true,
        "json": "TypeError: Body is unusable: Body has already been read",
        "text": "TypeError: Body is unusable: Body has already been read",
        "used": true,
      }
    `);
  });

  it("can be cloned in a hook before parsing, and both read", async () => {
    const app = createApp();
    let copy: Request | undefined;
    app.addHook("onRequest", (req) => {
      copy = req.clone();
    });
    app.post("/cloned", async (req) => ({ got: req.parsedBody, copy: await copy?.text() }));
    await listen(app);
    const res = await fetch(`http://127.0.0.1:${port}/cloned`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"b":2}',
    });
    expect(await res.json()).toEqual({ got: { b: 2 }, copy: '{"b":2}' });
  });

  it("decodes a BOM, invalid UTF-8 and a character split across chunks as before", async () => {
    const app = createApp();
    app.post("/json", (req) => ({ got: req.parsedBody }));
    app.post("/text", (req) => ({ got: req.parsedBody }));
    await listen(app);
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"bom":true}')]);
    const one = await exchange(
      [
        `POST /json HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${bom.length}\r\nconnection: close\r\n\r\n`,
        bom,
      ],
      () => false,
    );
    expect(one.text).toContain('{"got":{"bom":true}}');
    const bad = Buffer.from([0x61, 0xff, 0xc3, 0x28, 0xe2, 0x82, 0x62]);
    const two = await exchange(
      [
        `POST /text HTTP/1.1\r\nhost: x\r\ncontent-type: text/plain\r\ncontent-length: ${bad.length}\r\nconnection: close\r\n\r\n`,
        bad,
      ],
      () => false,
    );
    expect(two.text).toMatchInlineSnapshot(`
      "HTTP/1.1 200 OK
      content-type: application/json; charset=utf-8
      content-length: 22
      Connection: close

      {"got":"aï¿½ï¿½(ï¿½b"}"
    `);
    const e = Buffer.from("é", "utf8");
    const three = await exchange(
      [
        "POST /text HTTP/1.1\r\nhost: x\r\ncontent-type: text/plain\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n",
        Buffer.concat([Buffer.from("1\r\n"), e.subarray(0, 1), Buffer.from("\r\n")]),
        30,
        Buffer.concat([Buffer.from("1\r\n"), e.subarray(1), Buffer.from("\r\n")]),
        30,
        "0\r\n\r\n",
      ],
      () => false,
    );
    expect(Buffer.from(three.text, "latin1").toString("utf8")).toContain('{"got":"é"}');
  });
});

describe("an upload the client abandons", () => {
  it("reaches onError as a 400 INVALID_JSON with the transport's message, and the server stays up", async () => {
    const app = createApp();
    const seen: unknown[] = [];
    app.addHook("onError", (error) => {
      const e = error as { statusCode?: number; code?: string; message: string };
      seen.push({ status: e.statusCode, code: e.code, message: e.message });
    });
    let handled = false;
    app.post("/json", () => {
      handled = true;
      return "never";
    });
    app.get("/next", () => "next");
    await listen(app);
    await exchange(
      [
        "POST /json HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n",
        '{"partial":',
        30,
      ],
      () => true,
      100,
    );
    await vi.waitFor(() => expect(seen.length).toBe(1));
    expect(seen).toMatchInlineSnapshot(`
      [
        {
          "code": "INVALID_JSON",
          "message": "Invalid JSON (content-type: application/json): aborted",
          "status": 400,
        },
      ]
    `);
    expect(handled).toBe(false);
    const after = await fetch(`http://127.0.0.1:${port}/next`);
    expect(await after.text()).toBe("next");
  });
});
