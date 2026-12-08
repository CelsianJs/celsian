// @celsian/core -- the Node adapter's lazy Web Request behaves like an eager one
//
// serve() on Node hands the app a Request whose undici Request, body stream and
// abort signal are built only when something uses them (NodeRequest). Every
// test here runs a real listening server and real sockets, and checks what a
// handler could do with the eager Request: read it late (after an await, in
// every hook, in the error and not-found handlers, after the response), read
// the body twice or clone it, leave it unread, watch the signal, time out.

import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { NodeRequest, nodeTargetUrl } from "../src/node-request.js";
import { type ServeResult, serve } from "../src/serve.js";

let server: ServeResult | undefined;
let port = 0;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

async function listen(app: CelsianApp): Promise<string> {
  server = await serve(app, {
    port: 0,
    host: "127.0.0.1",
    handleFatalErrors: false,
    onReady: (info) => {
      port = info.port;
    },
  });
  return `http://127.0.0.1:${port}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Send raw bytes on one socket and collect everything until `done(text)` or close. */
function rawExchange(
  chunks: Array<string | Buffer | number>,
  done: (text: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let text = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`timed out, got: ${JSON.stringify(text)}`));
    }, timeoutMs);
    socket.on("data", (data) => {
      text += data.toString("latin1");
      if (done(text)) {
        clearTimeout(timer);
        socket.destroy();
        resolve(text);
      }
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(text);
    });
    socket.on("error", () => {});
    socket.on("connect", async () => {
      for (const chunk of chunks) {
        if (typeof chunk === "number") await sleep(chunk);
        else socket.write(chunk);
      }
    });
  });
}

function responses(text: string): number {
  return text.split("HTTP/1.1 ").length - 1;
}

describe("the Web Request read late", () => {
  it("serves url, method, headers and an unparsed body after an await", async () => {
    const app = createApp();
    app.post("/late", async (req) => {
      await sleep(20);
      return {
        url: req.url,
        method: req.method,
        header: req.headers.get("x-a"),
        bodyUsed: req.bodyUsed,
        text: await req.text(),
        bodyUsedAfter: req.bodyUsed,
      };
    });
    const base = await listen(app);
    const res = await fetch(`${base}/late?q=1`, {
      method: "POST",
      headers: { "x-a": "1", "content-type": "application/octet-stream" },
      body: "payload-bytes",
    });
    expect(await res.json()).toEqual({
      url: `${base}/late?q=1`,
      method: "POST",
      header: "1",
      bodyUsed: false,
      text: "payload-bytes",
      bodyUsedAfter: true,
    });
  });

  it("serves url, method, headers and cookies to work that outlives the response", async () => {
    let later: Promise<Record<string, unknown>> | undefined;
    const app = createApp();
    app.get("/detached", (req) => {
      later = sleep(30).then(() => ({
        url: req.url,
        method: req.method,
        header: req.headers.get("x-a"),
        cookie: req.cookies.sid,
      }));
      return "sent";
    });
    const base = await listen(app);
    const res = await fetch(`${base}/detached`, { headers: { "x-a": "1", cookie: "sid=abc" } });
    expect(await res.text()).toBe("sent");
    expect(await later).toEqual({ url: `${base}/detached`, method: "GET", header: "1", cookie: "abc" });
  });

  it("works in every hook, the error handler and the not-found handler", async () => {
    const seen: Record<string, unknown> = {};
    const look = (req: Request) => ({
      url: new URL(req.url).pathname,
      method: req.method,
      header: req.headers.get("x-a"),
      aborted: req.signal.aborted,
      isSignal: req.signal instanceof AbortSignal,
    });
    const app = createApp();
    app.addHook("onRequest", async (req) => {
      await sleep(1);
      seen.onRequest = look(req);
    });
    app.addHook("preParsing", (req) => {
      seen.preParsing = look(req);
    });
    app.addHook("preValidation", (req) => {
      seen.preValidation = look(req);
    });
    app.addHook("preHandler", async (req) => {
      await sleep(1);
      seen.preHandler = { ...look(req), text: await req.clone().text() };
    });
    app.addHook("preSerialization", (req) => {
      seen.preSerialization = look(req);
    });
    app.addHook("onSend", async (req) => {
      await sleep(1);
      seen.onSend = look(req);
    });
    app.addHook("onResponse", async (req) => {
      await sleep(5);
      seen.onResponse = look(req);
    });
    app.addHook("onError", async (_error, req, reply) => {
      await sleep(1);
      seen.onError = look(req);
      return reply.status(418).json({ handled: true });
    });
    // Returns no Response, so the onError hook runs next and answers.
    app.setErrorHandler(async (_error, req) => {
      await sleep(1);
      seen.errorHandler = { ...look(req), text: await req.text() };
      return undefined as never;
    });
    app.setNotFoundHandler(async (req, reply) => {
      await sleep(1);
      seen.notFound = { ...look(req), text: await req.text() };
      return reply.status(404).json({ missing: true });
    });
    app.post("/ok", async (req) => ({ text: await req.text() }));
    app.post("/fail", () => {
      throw new Error("boom");
    });
    const base = await listen(app);
    const init = (body: string) => ({
      method: "POST",
      headers: { "x-a": "v", "content-type": "application/octet-stream" },
      body,
    });

    const ok = await fetch(`${base}/ok`, init("one"));
    expect(await ok.json()).toEqual({ text: "one" });
    await sleep(30);
    const expected = { method: "POST", header: "v", aborted: false, isSignal: true };
    for (const hook of ["onRequest", "preParsing", "preValidation", "preSerialization", "onSend", "onResponse"]) {
      expect(seen[hook], hook).toEqual({ url: "/ok", ...expected });
    }
    expect(seen.preHandler).toEqual({ url: "/ok", ...expected, text: "one" });

    const fail = await fetch(`${base}/fail`, init("two"));
    expect(fail.status).toBe(418);
    expect(seen.onError).toEqual({ url: "/fail", ...expected });
    expect(seen.errorHandler).toEqual({ url: "/fail", ...expected, text: "two" });

    const missing = await fetch(`${base}/nowhere`, init("three"));
    expect(missing.status).toBe(404);
    expect(seen.notFound).toEqual({ url: "/nowhere", ...expected, text: "three" });
  });

  it("reads the signal after the response was written, and it never aborts later", async () => {
    let lateSignal: AbortSignal | undefined;
    let liveSignal: AbortSignal | undefined;
    const app = createApp();
    app.get("/early", (req) => {
      liveSignal = req.signal;
      return "early";
    });
    app.get("/late", () => "late");
    app.addHook("onResponse", async (req) => {
      if (new URL(req.url).pathname !== "/late") return;
      await sleep(20);
      lateSignal = req.signal;
    });
    await listen(app);
    const request = (path: string) => `GET ${path} HTTP/1.1\r\nhost: x\r\n\r\n`;
    await rawExchange([request("/early"), request("/late")], (text) => responses(text) === 2 && text.endsWith("late"));
    // The client has closed the keep-alive socket by now.
    await sleep(60);
    expect(liveSignal?.aborted).toBe(false);
    expect(lateSignal?.aborted).toBe(false);
  });
});

describe("the body", () => {
  it("can be cloned, read once, and refuses a second read", async () => {
    const app = createApp();
    app.post("/twice", async (req) => {
      const copy = req.clone();
      const first = await req.text();
      let second: string;
      try {
        await req.text();
        second = "read again";
      } catch (error) {
        second = (error as Error).name;
      }
      return { first, copy: await copy.text(), second, used: req.bodyUsed };
    });
    const base = await listen(app);
    const res = await fetch(`${base}/twice`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: "same bytes",
    });
    expect(await res.json()).toEqual({ first: "same bytes", copy: "same bytes", second: "TypeError", used: true });
  });

  it("clone() and formData() see headers changed through request.headers", async () => {
    const app = createApp();
    app.post("/headers", async (req) => {
      // Touch the body first, so the real Request already exists.
      const stream = req.body;
      req.headers.set("x-added", "1");
      req.headers.set("content-type", "application/x-www-form-urlencoded");
      const copy = req.clone();
      const form = await req.formData();
      return { hasStream: stream !== null, added: copy.headers.get("x-added"), a: form.get("a") };
    });
    const base = await listen(app);
    const res = await fetch(`${base}/headers`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: "a=1",
    });
    expect(await res.json()).toEqual({ hasStream: true, added: "1", a: "1" });
  });

  it("left unread keeps the keep-alive socket usable", async () => {
    const app = createApp();
    app.post("/ignore", () => "ignored");
    app.get("/next", () => "next");
    await listen(app);
    const body = "x".repeat(200_000);
    const text = await rawExchange(
      [
        `POST /ignore HTTP/1.1\r\nhost: x\r\ncontent-type: application/octet-stream\r\ncontent-length: ${body.length}\r\n\r\n`,
        body,
        `GET /next HTTP/1.1\r\nhost: x\r\n\r\n`,
      ],
      (t) => responses(t) === 2 && t.endsWith("next"),
    );
    expect(text).toContain("ignored");
    expect(text.endsWith("next")).toBe(true);
  });

  it("still enforces the body limit, with and without content-length", async () => {
    const app = createApp({ bodyLimit: 1024 });
    app.post("/json", (req) => ({ got: req.parsedBody }));
    app.post("/raw", async (req) => ({ length: (await req.text()).length }));
    const base = await listen(app);
    const big = JSON.stringify({ data: "y".repeat(4096) });

    const declared = await fetch(`${base}/json`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: big,
    });
    expect(declared.status).toBe(413);

    const chunked = await rawExchange(
      [
        "POST /json HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n",
        `${big.length.toString(16)}\r\n${big}\r\n0\r\n\r\n`,
      ],
      (t) => t.includes("\r\n\r\n") && t.includes("}"),
    );
    expect(chunked).toContain("HTTP/1.1 413");

    const small = await fetch(`${base}/json`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(await small.json()).toEqual({ got: { a: 1 } });
  });

  it("streams a request body in chunks", async () => {
    const app = createApp();
    app.post("/count", async (req) => {
      if (req.body === null) return { bytes: -1, many: false };
      const reader = req.body.getReader();
      let bytes = 0;
      let chunks = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        chunks++;
      }
      return { bytes, many: chunks > 1 };
    });
    await listen(app);
    const piece = "z".repeat(1000);
    const chunk = `${piece.length.toString(16)}\r\n${piece}\r\n`;
    const text = await rawExchange(
      [
        "POST /count HTTP/1.1\r\nhost: x\r\ncontent-type: application/octet-stream\r\ntransfer-encoding: chunked\r\n\r\n",
        chunk,
        20,
        chunk,
        20,
        chunk,
        "0\r\n\r\n",
      ],
      (t) => t.includes('"many"'),
    );
    expect(text).toContain('{"bytes":3000,"many":true}');
  });
});

describe("the abort signal", () => {
  it("fires when the client disconnects mid-request", async () => {
    let fired = false;
    let resolveFired: () => void = () => {};
    const firedPromise = new Promise<void>((resolve) => {
      resolveFired = resolve;
    });
    const app = createApp();
    app.get("/hang", async (req) => {
      await new Promise<void>((resolve) => {
        req.signal.addEventListener("abort", () => {
          fired = true;
          resolveFired();
          resolve();
        });
      });
      return "never sent";
    });
    await listen(app);
    const socket: Socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    await new Promise((resolve) => socket.on("connect", resolve));
    socket.write("GET /hang HTTP/1.1\r\nhost: x\r\n\r\n");
    await sleep(50);
    socket.destroy();
    await Promise.race([firedPromise, sleep(2000)]);
    expect(fired).toBe(true);
  });

  it("fires when the signal is first read after the client already left", async () => {
    let aborted: boolean | undefined;
    const app = createApp();
    app.get("/slow", async (req) => {
      await sleep(150);
      aborted = req.signal.aborted;
      return "late";
    });
    await listen(app);
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    await new Promise((resolve) => socket.on("connect", resolve));
    socket.write("GET /slow HTTP/1.1\r\nhost: x\r\n\r\n");
    await sleep(30);
    socket.destroy();
    await sleep(300);
    expect(aborted).toBe(true);
  });

  it("fires mid-response and stops a streaming producer", async () => {
    let cancelled = false;
    let aborted = false;
    const app = createApp();
    app.get("/stream", (req) => {
      req.signal.addEventListener("abort", () => {
        aborted = true;
      });
      let timer: ReturnType<typeof setInterval> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          timer = setInterval(() => controller.enqueue(new TextEncoder().encode("tick\n")), 5);
        },
        cancel() {
          cancelled = true;
          clearInterval(timer);
        },
      });
      return new Response(body, { headers: { "content-type": "text/plain" } });
    });
    await listen(app);
    await rawExchange([`GET /stream HTTP/1.1\r\nhost: x\r\n\r\n`], (t) => t.includes("tick"));
    await sleep(100);
    expect(aborted).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("aborts with the 504 when a route times out, read before or after", async () => {
    const reasons: Record<string, unknown> = {};
    const app = createApp({ requestTimeout: 40 });
    app.get("/early", async (req) => {
      const signal = req.signal;
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      reasons.early = (signal.reason as { statusCode?: number }).statusCode;
      return "too late";
    });
    app.get("/late", async (req) => {
      await sleep(120);
      reasons.late = req.signal.aborted ? (req.signal.reason as { statusCode?: number }).statusCode : "not aborted";
      return "too late";
    });
    const base = await listen(app);
    const early = await fetch(`${base}/early`);
    const late = await fetch(`${base}/late`);
    expect(early.status).toBe(504);
    expect(late.status).toBe(504);
    await sleep(150);
    expect(reasons).toEqual({ early: 504, late: 504 });
  });
});

describe("the request line and headers", () => {
  it("answers HEAD from the GET route with headers and no body", async () => {
    const app = createApp();
    app.get("/doc", (_req, reply) => reply.header("x-doc", "1").json({ hello: "world" }));
    const base = await listen(app);
    const get = await fetch(`${base}/doc`);
    const head = await fetch(`${base}/doc`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("x-doc")).toBe("1");
    expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
    expect(await head.text()).toBe("");
  });

  it("keeps duplicate and multi-value request headers as Node delivers them", async () => {
    const app = createApp();
    app.get("/h", (req) => ({
      dup: req.headers.get("x-dup"),
      cookie: req.headers.get("cookie"),
      agent: req.headers.get("user-agent"),
      setCookie: req.headers.getSetCookie(),
      entries: [...req.headers].filter(([key]) => key.startsWith("x-")),
    }));
    await listen(app);
    const text = await rawExchange(
      [
        "GET /h HTTP/1.1\r\nhost: x\r\nx-dup: a\r\nX-Dup: b\r\ncookie: a=1\r\ncookie: b=2\r\n" +
          "user-agent: first\r\nuser-agent: second\r\nset-cookie: s=1\r\nset-cookie: t=2\r\nx-one: 1\r\n\r\n",
      ],
      (t) => t.includes("}"),
    );
    expect(JSON.parse(text.slice(text.indexOf("{")))).toEqual({
      dup: "a, b",
      cookie: "a=1; b=2",
      agent: "first",
      setCookie: ["s=1", "t=2"],
      entries: [
        ["x-dup", "a, b"],
        ["x-one", "1"],
      ],
    });
  });

  it("routes a dot-segment path where the URL parser resolves it", async () => {
    const app = createApp();
    app.get("/ok", (req) => ({ url: new URL(req.url).pathname }));
    await listen(app);
    for (const target of ["/a/../ok", "/a/./b/../../ok", "/%2e%2e/ok", "/x/%2E%2E/ok"]) {
      const text = await rawExchange([`GET ${target} HTTP/1.1\r\nhost: x\r\n\r\n`], (t) => t.includes("}"));
      expect(text, target).toContain('{"url":"/ok"}');
    }
  });

  it("answers 400 to a method undici refuses", async () => {
    const app = createApp();
    app.route({ method: "TRACE" as never, url: "/t", handler: () => "traced" });
    await listen(app);
    const text = await rawExchange(["TRACE /t HTTP/1.1\r\nhost: x\r\n\r\n"], (t) => t.includes("\r\n\r\n"));
    expect(text).toContain("HTTP/1.1 400");
  });
});

describe("nodeTargetUrl", () => {
  it("matches the URL new Request() reports for any target", () => {
    const origin = "http://127.0.0.1:3000";
    const alphabet = ["a", "/", ".", "%", "2", "e", "E", "?", "#", "&", "=", "\\", " ", '"', "'", "<", ">", "^", "`"];
    alphabet.push("{", "|", "}", "[", "]", "~", "+", "\t", "é", "\u0000", ";", ":", "@", "!", "$", "*");
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let n = 0; n < 5000; n++) {
      let target = "/";
      const length = Math.floor(random() * 12);
      for (let i = 0; i < length; i++) target += alphabet[Math.floor(random() * alphabet.length)];
      let expected: string;
      try {
        expected = new Request(origin + target).url;
      } catch {
        expected = "throws";
      }
      let actual: string;
      try {
        actual = nodeTargetUrl(origin + target, origin.length);
      } catch {
        actual = "throws";
      }
      expect(actual, JSON.stringify(target)).toBe(expected);
    }
  });
});

describe("request.cookies", () => {
  it("parses on first read, from the headers as they are then, and stays an own enumerable key", async () => {
    const seen: Record<string, unknown> = {};
    const app = createApp();
    app.addHook("onRequest", (req) => {
      seen.keyBeforeRead = Object.keys(req).includes("cookies");
      req.headers.set("cookie", `${req.headers.get("cookie")}; added=2; __proto__=x`);
    });
    app.get("/c", (req) => {
      const first = req.cookies;
      seen.same = req.cookies === first;
      seen.json = JSON.parse(JSON.stringify(req)).cookies;
      seen.keyAfterRead = Object.keys(req).includes("cookies");
      try {
        (req as { cookies: unknown }).cookies = {};
        seen.assign = "allowed";
      } catch (error) {
        seen.assign = (error as Error).name;
      }
      seen.polluted = ({} as Record<string, unknown>).x;
      return { ...first };
    });
    const base = await listen(app);
    const res = await fetch(`${base}/c`, { headers: { cookie: "a=1" } });
    expect(await res.json()).toEqual({ a: "1", added: "2" });
    expect(seen).toEqual({
      keyBeforeRead: true,
      same: true,
      json: { a: "1", added: "2" },
      keyAfterRead: true,
      assign: "TypeError",
      polluted: undefined,
    });
  });

  it("refuses assignment before the first read too", async () => {
    let outcome: string | undefined;
    const app = createApp();
    app.get("/c", (req) => {
      try {
        (req as { cookies: unknown }).cookies = {};
        outcome = "allowed";
      } catch (error) {
        outcome = (error as Error).name;
      }
      return { a: req.cookies.a };
    });
    const base = await listen(app);
    expect(await (await fetch(`${base}/c`, { headers: { cookie: "a=1" } })).json()).toEqual({ a: "1" });
    expect(outcome).toBe("TypeError");
  });
});

describe("a fast response written more than once", () => {
  it("goes out whole with the same length each time", async () => {
    let cached: Response | undefined;
    const app = createApp();
    app.get("/cached", (_req, reply) => {
      cached ??= reply.header("x-c", "1").json({ cached: true });
      return cached;
    });
    const base = await listen(app);
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${base}/cached`);
      expect(res.headers.get("content-length")).toBe("15");
      expect(res.headers.get("x-c")).toBe("1");
      expect(await res.text()).toBe('{"cached":true}');
    }
  });
});

describe("a clone of the request", () => {
  it("has a signal that fires when the client disconnects, after the body was read", async () => {
    let fired = false;
    let text: string | undefined;
    let resolveFired: () => void = () => {};
    const firedPromise = new Promise<void>((resolve) => {
      resolveFired = resolve;
    });
    const app = createApp();
    app.post("/clone", async (req) => {
      const copy = req.clone();
      text = await req.text();
      await new Promise<void>((resolve) => {
        copy.signal.addEventListener("abort", () => {
          fired = true;
          resolveFired();
          resolve();
        });
      });
      return "never sent";
    });
    await listen(app);
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    await new Promise((resolve) => socket.on("connect", resolve));
    socket.write(
      "POST /clone HTTP/1.1\r\nhost: x\r\ncontent-type: application/octet-stream\r\ncontent-length: 4\r\n\r\nbody",
    );
    await sleep(50);
    socket.destroy();
    await Promise.race([firedPromise, sleep(2000)]);
    expect(text).toBe("body");
    expect(fired).toBe(true);
  });
});

describe("a request that matches no route", () => {
  it("builds the transport signal only when something reads it", async () => {
    const signalGetter = vi.spyOn(NodeRequest.prototype, "signal", "get");
    const app = createApp();
    app.get("/known", () => "known");
    const base = await listen(app);
    const miss = await fetch(`${base}/missing`);
    expect(miss.status).toBe(404);
    await miss.text();
    expect(signalGetter).not.toHaveBeenCalled();

    app.setNotFoundHandler((req, reply) => reply.status(404).json({ aborted: req.signal.aborted }));
    const read = await fetch(`${base}/missing`);
    expect(await read.json()).toEqual({ aborted: false });
    expect(signalGetter).toHaveBeenCalled();
  });

  it("keeps request.signal an enumerable key that a hook can replace", async () => {
    const app = createApp();
    const replacement = new AbortController().signal;
    let listedBefore = false;
    app.addHook("onRequest", (req) => {
      listedBefore = Object.keys(req).includes("signal");
      (req as { signal: AbortSignal }).signal = replacement;
    });
    app.setNotFoundHandler((req, reply) =>
      reply.status(404).json({ listed: Object.keys(req).includes("signal"), replaced: req.signal === replacement }),
    );
    const base = await listen(app);
    const res = await fetch(`${base}/missing`);
    expect(await res.json()).toEqual({ listed: true, replaced: true });
    expect(listedBefore).toBe(true);
  });
});
