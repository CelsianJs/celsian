// @celsian/core -- the Web Request that serve() hands the app on Node (internal)
//
// Internal: exported as `@celsian/core/internal/node-request` for
// @celsian/adapter-node only. Not public API; it can change in any release.

import type { IncomingMessage } from "node:http";
import { HttpError } from "./errors.js";
import { DEFER_RESPONSE_BODY, replaceHeaders, syncContentType } from "./fast-response.js";
import { PEEK_ABORTED, setRemoteAddress, TAKE_BODY_CHUNKS } from "./request.js";

const INCOMING = Symbol("celsian.incoming");
const URL_STRING = Symbol("celsian.url");
const METHOD = Symbol("celsian.method");
const HEADERS = Symbol("celsian.headers");
const REAL = Symbol("celsian.realRequest");
const CONTROLLER = Symbol("celsian.controller");
const DETACH = Symbol("celsian.detach");
const DONE = Symbol("celsian.done");
const ABORTED_AT_DONE = Symbol("celsian.abortedAtDone");
const BODY_CHUNKS = Symbol("celsian.bodyChunks");

/** Methods undici refuses in `new Request()`; they are answered 400. */
const FORBIDDEN_METHODS = new Set(["CONNECT", "TRACE", "TRACK"]);

/**
 * A Web `Request` for a Node `IncomingMessage` that builds the expensive parts
 * only when something uses them.
 *
 * `url`, `method` and `headers` are plain values read straight from the
 * `IncomingMessage`. The real undici `Request` (with its body stream) and the
 * abort signal that follows the client connection are created on first use:
 * `signal`, `body`, a body method (`text()`, `json()`, ...), `clone()`, or any
 * other `Request` member. Building them eagerly cost about a quarter of the
 * framework's CPU per request on a small route, and passing a `signal` to
 * `new Request()` registers the request in a FinalizationRegistry, which
 * promotes per-request objects to the old generation.
 *
 * The prototype chains to `Request.prototype`, so `instanceof Request` holds.
 * Each `Request` member is either defined here or named in
 * {@link DELEGATED_GETTERS} / {@link DELEGATED_METHODS}, which forward to the
 * real `Request`. test/undici-contract.test.ts fails when undici's
 * `Request.prototype` gains a member that is in neither place, so a Node
 * upgrade breaks a test instead of leaving the member reading `undefined`.
 */
export class NodeRequest {
  declare [INCOMING]: IncomingMessage;
  declare [URL_STRING]: string;
  declare [METHOD]: string;
  declare [HEADERS]: Headers;
  declare [REAL]: Request | undefined;
  declare [CONTROLLER]: AbortController | undefined;
  declare [DETACH]: (() => void) | undefined;
  declare [DONE]: boolean;
  declare [ABORTED_AT_DONE]: boolean;
  declare [BODY_CHUNKS]: AsyncIterator<Uint8Array> | undefined;

  constructor(incoming: IncomingMessage, url: string, method: string, headers: Headers) {
    this[INCOMING] = incoming;
    this[URL_STRING] = url;
    this[METHOD] = method;
    this[HEADERS] = headers;
    this[REAL] = undefined;
    this[CONTROLLER] = undefined;
    this[DETACH] = undefined;
    this[DONE] = false;
    this[ABORTED_AT_DONE] = false;
    this[BODY_CHUNKS] = undefined;
  }

  get url(): string {
    return this[URL_STRING];
  }

  get method(): string {
    return this[METHOD];
  }

  get headers(): Headers {
    return this[HEADERS];
  }

  /**
   * Aborts when the client goes away while the request is in flight: the
   * request is aborted or its socket closes. Once the response is written the
   * signal stops following the connection (see finishNodeRequest).
   */
  get signal(): AbortSignal {
    let controller = this[CONTROLLER];
    if (controller === undefined) {
      controller = new AbortController();
      this[CONTROLLER] = controller;
      if (this[DONE]) {
        if (this[ABORTED_AT_DONE]) controller.abort();
      } else {
        const incoming = this[INCOMING];
        const socket = incoming.socket;
        const ctrl = controller;
        const abort = () => {
          ctrl.abort();
          detach();
        };
        const detach = () => {
          incoming.off("aborted", abort);
          socket.off("close", abort);
          this[DETACH] = undefined;
        };
        this[DETACH] = detach;
        incoming.once("aborted", abort);
        socket.once("close", abort);
        if (incoming.aborted || socket.destroyed) abort();
      }
    }
    return controller.signal;
  }

  get body(): ReadableStream<Uint8Array> | null {
    if (this[REAL] === undefined && !hasBody(this[METHOD])) return null;
    return materialize(this).body;
  }

  get bodyUsed(): boolean {
    const real = this[REAL];
    return real === undefined ? this[BODY_CHUNKS] !== undefined : real.bodyUsed;
  }

  /** A clone carries the headers as they are now and a signal that follows this request's. */
  clone(): Request {
    const copy = new Request(materialize(this).clone(), { signal: this.signal });
    replaceHeaders(this[HEADERS], copy.headers);
    return copy;
  }

  // `formData()` and `blob()` parse by the real Request's own `content-type`,
  // which must follow a change made through `request.headers`.
  formData(): Promise<FormData> {
    const real = materialize(this);
    syncContentType(this[HEADERS], real.headers);
    return real.formData();
  }

  blob(): Promise<Blob> {
    const real = materialize(this);
    syncContentType(this[HEADERS], real.headers);
    return real.blob();
  }

  /**
   * The body for the body parser, from the same async iterator undici's body
   * stream pulls (so the same chunks), without the stream. Only while no real
   * Request exists; afterwards the body counts as used (see materialize).
   * The iterator is never returned early: that would destroy the socket.
   */
  [TAKE_BODY_CHUNKS](): AsyncIterator<Uint8Array> | undefined {
    if (this[REAL] !== undefined || this[BODY_CHUNKS] !== undefined || !hasBody(this[METHOD])) return undefined;
    const chunks = this[INCOMING][Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
    this[BODY_CHUNKS] = chunks;
    return chunks;
  }

  /** Whether the client has gone away, without creating the signal. */
  [PEEK_ABORTED](): boolean {
    const controller = this[CONTROLLER];
    if (controller !== undefined) return controller.signal.aborted;
    if (this[DONE]) return this[ABORTED_AT_DONE];
    const incoming = this[INCOMING];
    return incoming.aborted || incoming.socket.destroyed;
  }
}

/**
 * Freeze the signal once the response is written: stop watching the
 * connection, and remember whether the client had gone away by then so a
 * signal first read later reports the same state.
 */
export function finishNodeRequest(request: NodeRequest): void {
  if (request[DONE]) return;
  request[DONE] = true;
  const detach = request[DETACH];
  if (detach !== undefined) detach();
  else if (request[CONTROLLER] === undefined) {
    const incoming = request[INCOMING];
    request[ABORTED_AT_DONE] = incoming.aborted || incoming.socket.destroyed;
  }
}

function hasBody(method: string): boolean {
  return method !== "GET" && method !== "HEAD";
}

function materialize(request: NodeRequest): Request {
  let real = request[REAL];
  if (real === undefined) {
    const method = request[METHOD];
    const withBody = hasBody(method);
    const taken = request[BODY_CHUNKS];
    // No `signal`: undici would register the Request in a FinalizationRegistry
    // for it. Nothing reads the real Request's signal (NodeRequest serves its
    // own), except a clone, which gets the signal in clone().
    real = new Request(request[URL_STRING], {
      method,
      headers: request[HEADERS],
      body: !withBody ? undefined : taken === undefined ? iterableBody(request[INCOMING]) : continuedBody(taken),
      duplex: withBody ? "half" : undefined,
    } as RequestInit);
    if (taken !== undefined) {
      // The parser already read from the body: mark it used by taking the
      // empty first chunk.
      const reader = (real.body as ReadableStream<Uint8Array>).getReader();
      void reader.read();
      reader.releaseLock();
    }
    request[REAL] = real;
  }
  return real;
}

/**
 * A body stream that continues where the body parser stopped reading, led by
 * one empty chunk that materialize() reads to mark the body used.
 */
function continuedBody(chunks: AsyncIterator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controller.enqueue(new Uint8Array(0));
      },
      async pull(controller) {
        const { value, done } = await chunks.next();
        if (done) controller.close();
        else controller.enqueue(new Uint8Array(value));
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * undici behaviour relied on: `new Request(url, { body, duplex: "half" })`
 * accepts any async iterable of byte chunks as the body (an IncomingMessage is
 * one) and pulls from it only when the body is read. The `RequestInit` body type
 * does not list async iterables, so this is the one place that says so.
 * Pinned by test/undici-contract.test.ts.
 */
export function iterableBody(source: AsyncIterable<Uint8Array>): NonNullable<RequestInit["body"]> {
  return source as unknown as NonNullable<RequestInit["body"]>;
}

/** `Request` getters that NodeRequest answers from the real Request. */
export const DELEGATED_GETTERS = [
  "cache",
  "credentials",
  "destination",
  "duplex",
  "integrity",
  "isHistoryNavigation",
  "isReloadNavigation",
  "keepalive",
  "mode",
  "redirect",
  "referrer",
  "referrerPolicy",
] as const;

/**
 * `Request` methods that NodeRequest answers from the real Request.
 * `textStream` exists from Node 26; a member the platform lacks is not defined.
 */
export const DELEGATED_METHODS = ["arrayBuffer", "bytes", "json", "text", "textStream"] as const;

for (const name of DELEGATED_GETTERS) {
  if (!(name in Request.prototype)) continue;
  Object.defineProperty(NodeRequest.prototype, name, {
    get(this: NodeRequest): unknown {
      return Reflect.get(materialize(this), name);
    },
    configurable: true,
    enumerable: true,
  });
}
for (const name of DELEGATED_METHODS) {
  if (!(name in Request.prototype)) continue;
  Object.defineProperty(NodeRequest.prototype, name, {
    value(this: NodeRequest, ...args: unknown[]): unknown {
      const real = materialize(this);
      return Reflect.apply(Reflect.get(real, name), real, args);
    },
    configurable: true,
    writable: true,
    enumerable: true,
  });
}
Object.setPrototypeOf(NodeRequest.prototype, Request.prototype);
// serve() writes fast responses from their payload, so replies to these
// requests need not build a body stream (see fastResponse).
Object.defineProperty(NodeRequest.prototype, DEFER_RESPONSE_BODY, { value: true });

/**
 * Characters the WHATWG URL parser rewrites in a path or query (percent-encode
 * sets, `\` as a separator, fragments), plus `/.` and `%2e`, which may be dot
 * segments. A target free of all of them serializes to itself.
 */
function needsUrlParsing(target: string, from: number): boolean {
  for (let i = from; i < target.length; i++) {
    const code = target.charCodeAt(i);
    if (code <= 0x20 || code >= 0x7f) return true;
    switch (code) {
      case 0x22: // "
      case 0x23: // #
      case 0x27: // '
      case 0x3c: // <
      case 0x3e: // >
      case 0x5b: // [
      case 0x5c: // \
      case 0x5d: // ]
      case 0x5e: // ^
      case 0x60: // `
      case 0x7b: // {
      case 0x7c: // |
      case 0x7d: // }
        return true;
      case 0x2e: // .
        if (target.charCodeAt(i - 1) === 0x2f /* / */) return true;
        break;
      case 0x25: // %
        if (target.charCodeAt(i + 1) === 0x32 /* 2 */ && (target.charCodeAt(i + 2) | 0x20) === 0x65 /* e */) {
          return true;
        }
        break;
    }
  }
  return false;
}

/**
 * The origin as the WHATWG URL serializer writes it (default port dropped,
 * host lowercased, IPv6 compressed), so `origin + path` is the URL a
 * `new Request()` reports for a path that needs no rewriting.
 */
export function normalizedOrigin(origin: string): string {
  try {
    return new URL(origin).origin;
  } catch {
    return origin;
  }
}

/**
 * The URL undici's `new Request()` reports for `url`: an origin-form target
 * appended to the server's normalized origin, which ends at `pathStart`.
 * Throws HttpError 400 where `new Request()` threw.
 */
export function nodeTargetUrl(url: string, pathStart: number): string {
  if (!needsUrlParsing(url, pathStart)) return url;
  try {
    return new URL(url).href;
  } catch {
    throw new HttpError(400, "Bad Request");
  }
}

/**
 * The lazy request for `req`. `url` is the request URL (see {@link nodeTargetUrl})
 * or the parsed URL of an absolute-form target, whose authority replaces `Host`.
 * Throws where `new Request()` would: a method undici refuses, or a header
 * value it rejects.
 */
export function createNodeRequest(req: IncomingMessage, url: string | URL): NodeRequest & Request {
  const method = req.method ?? "GET";
  if (FORBIDDEN_METHODS.has(method)) throw new HttpError(400, "Bad Request");
  const raw = req.headers;
  const headers = new Headers();
  for (const key in raw) {
    const value = raw[key];
    if (typeof value === "string") headers.append(key, value);
    else if (Array.isArray(value)) for (const v of value) headers.append(key, v);
  }
  let href: string;
  if (typeof url === "string") href = url;
  else {
    headers.set("host", url.host);
    href = url.href;
  }
  // A NodeRequest is a Request: its prototype chains to Request.prototype and
  // it answers every member (see the delegated lists above).
  const request = new NodeRequest(req, href, method, headers) as NodeRequest & Request;
  setRemoteAddress(request, req.socket?.remoteAddress);
  return request;
}
