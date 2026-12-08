// @celsian/core -- Request builder

import { parseCookies } from "./cookie.js";
import type { TimeoutEntry } from "./timeout-queue.js";
import type { CelsianRequest, ClientIpOptions } from "./types.js";

// Shared empty query object for requests with no query string
const EMPTY_QUERY: Record<string, string | string[]> = Object.freeze(Object.create(null));

// Keys that must never be set via user input (prototype pollution prevention)
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

// Symbol holding the source Web Request on the wrapper (excluded from Object.keys/JSON).
const SRC = Symbol("celsian.srcRequest");

// Symbol holding what `request.signal` reports when it is not simply the source
// Request's signal: an AbortSignal someone assigned, or a DeferredSignal.
const SIGNAL = Symbol("celsian.signal");

/**
 * The request signal when a timeout applies: the transport's signal combined
 * with the timeout's own abort, built only when something reads it.
 *
 * `AbortSignal.any()` costs about 5µs per call on Node 26, a quarter of the
 * framework's whole in-process cost for a simple route, and almost no handler
 * reads `request.signal`. So the combined signal is created on first read, and
 * a timeout that fires first is replayed onto it then.
 */
export class DeferredSignal implements TimeoutEntry<DeferredSignal> {
  // Links and deadline for the app's TimeoutQueue, which holds this request
  // while it runs, so a timeout costs no timer, closure or queue node of its own.
  deadline = 0;
  prev: DeferredSignal | null = null;
  next: DeferredSignal | null = null;
  queued = false;
  reject: ((error: unknown) => void) | null = null;

  private combined: AbortSignal | null = null;
  private controller: AbortController | null = null;
  private timedOut = false;
  private reason: unknown;
  /** Whether the transport had already aborted when the timeout fired. */
  private transportFirst = false;

  // The source's signal is read only when needed: on Node, serve() builds it
  // lazily too (see NodeRequest).
  constructor(private readonly source: Request) {}

  get(): AbortSignal {
    if (this.combined !== null) return this.combined;
    const controller = new AbortController();
    this.controller = controller;
    const incoming = this.source.signal;
    // Whichever aborted first decides the reason, exactly as with a signal
    // combined eagerly at the start of the request.
    const timeoutFirst = this.timedOut && !this.transportFirst;

    if (typeof AbortSignal.any === "function") {
      if (this.timedOut) controller.abort(this.reason);
      this.combined = AbortSignal.any(timeoutFirst ? [controller.signal, incoming] : [incoming, controller.signal]);
      return this.combined;
    }

    // Node 20.0 and older edge runtimes predate AbortSignal.any(): one
    // controller carries both sources. Each source is request-local, so normal
    // completion is garbage-collectable.
    if (timeoutFirst) controller.abort(this.reason);
    else if (incoming.aborted) controller.abort(incoming.reason);
    else {
      const abort = () => controller.abort(incoming.reason);
      incoming.addEventListener("abort", abort, { once: true });
      controller.signal.addEventListener("abort", () => incoming.removeEventListener("abort", abort), { once: true });
    }
    this.combined = controller.signal;
    return this.combined;
  }

  abort(reason: unknown): void {
    if (this.timedOut) return;
    this.timedOut = true;
    this.reason = reason;
    this.transportFirst = transportAborted(this.source);
    this.controller?.abort(reason);
  }
}

/**
 * Method a source Request may carry to report whether its client has gone
 * away without building its signal (NodeRequest does).
 */
export const PEEK_ABORTED = Symbol("celsian.peekAborted");

/**
 * Method a source Request may carry to hand the body parser its body as the
 * transport delivers it (an async iterator of byte chunks), skipping the Web
 * body stream. It returns undefined when that is not possible, and once it has
 * returned an iterator the body counts as used. serve() on Node provides it.
 */
export const TAKE_BODY_CHUNKS = Symbol("celsian.takeBodyChunks");

/** The hidden slots on the requests {@link buildRequestFast} builds. */
interface WrapperSlots {
  /** The Request the wrapper was built from. */
  [SRC]?: Request;
  /** What `signal` reports when it is not the source's: an assigned signal or a DeferredSignal. */
  [SIGNAL]?: AbortSignal | DeferredSignal;
  /** The body bytes the body parser read, replayed by the body readers. */
  [KEPT_BODY]?: Uint8Array;
}

/** What an adapter may add to the source Request it hands the app (serve() on Node adds all three). */
interface TransportSlots {
  [PEEK_ABORTED]?: () => boolean;
  [TAKE_BODY_CHUNKS]?: () => AsyncIterator<Uint8Array> | undefined;
  [REMOTE_ADDRESS]?: string;
}

/** The source Request's body chunks for the body parser, when its transport can provide them. */
export function takeBodyChunks(request: CelsianRequest): AsyncIterator<Uint8Array> | undefined {
  const wrapper: CelsianRequest & WrapperSlots = request;
  const source: (Request & TransportSlots) | undefined = wrapper[SRC];
  const take = source?.[TAKE_BODY_CHUNKS];
  return typeof take === "function" ? take.call(source) : undefined;
}

function transportAborted(source: Request & TransportSlots): boolean {
  const peek = source[PEEK_ABORTED];
  return typeof peek === "function" ? peek.call(source) : source.signal.aborted;
}

/**
 * Make `request.signal` also abort when the request times out, without paying
 * for a combined signal unless something reads it. Returns the DeferredSignal
 * whose `abort()` fires the timeout's abort, or null for a request this module
 * did not build with {@link buildRequestFast} (the caller then combines eagerly).
 */
export function deferTimeoutSignal(request: CelsianRequest): DeferredSignal | null {
  const req: CelsianRequest & WrapperSlots = request;
  const source = req[SRC];
  if (source === undefined || req[SIGNAL] !== undefined) return null;
  const deferred = new DeferredSignal(source);
  req[SIGNAL] = deferred;
  return deferred;
}

/**
 * Descriptor for `request.cookies` on the requests handle() builds: an own,
 * enumerable accessor that parses the source Request's `Cookie` header on
 * first read and then keeps the result as a read-only own value. One shared
 * descriptor and getter, so defining it allocates nothing per request.
 */
export const LAZY_COOKIES: PropertyDescriptor = {
  get(this: Record<string | symbol, unknown>): Record<string, string> {
    const parsed = parseCookies((this[SRC] as Request).headers.get("cookie") ?? "");
    Object.defineProperty(this, "cookies", { value: parsed, writable: false, enumerable: true, configurable: true });
    return parsed;
  },
  configurable: true,
  enumerable: true,
};

/**
 * Where the body parser keeps the bytes it read. The body readers on the
 * requests handle() builds replay them, so `text()`, `json()`, `formData()`
 * and the rest still work after the framework parsed the body, as often as
 * they are called. Set only on requests whose body was parsed.
 */
export const KEPT_BODY = Symbol("celsian.keptBody");

/** Keep the body bytes the parser read on `request`, for its body readers to replay. */
export function keepBody(request: CelsianRequest, bytes: Uint8Array): void {
  const wrapper: CelsianRequest & WrapperSlots = request;
  wrapper[KEPT_BODY] = bytes;
}

/** A request wrapper as REQUEST_PROTO's members see `this`. */
type RequestWrapper = { headers: Headers; [SRC]: Request } & WrapperSlots;

/** `this` inside a REQUEST_PROTO member: a wrapper buildRequestFast made. */
function wrapperOf(self: object): RequestWrapper {
  return self as RequestWrapper;
}

/** A Response over the kept body with the request's content-type, whose readers decode it as the Request's would. */
function keptBody(request: RequestWrapper): Response | undefined {
  const kept = request[KEPT_BODY];
  if (kept === undefined) return undefined;
  const type = request.headers.get("content-type");
  return new Response(kept, type === null ? undefined : { headers: { "content-type": type } });
}

/** What a body reader on a request wrapper reads: the kept body, or else the source Request. */
function bodySource(self: object): Request | Response {
  const wrapper = wrapperOf(self);
  return keptBody(wrapper) ?? wrapper[SRC];
}

// Shared prototype for fast request wrappers: body-consuming methods and the
// live body/bodyUsed accessors delegate to the source Request via `this[SRC]`,
// or replay the body the parser kept. Using a prototype avoids per-request
// `.bind()` (x6) and `Object.defineProperty` (x2), about ten times cheaper to
// construct than per-request property definition.
const REQUEST_PROTO = {
  get signal(): AbortSignal {
    const self = wrapperOf(this);
    const own = self[SIGNAL];
    if (own === undefined) return self[SRC].signal;
    return own instanceof DeferredSignal ? own.get() : own;
  },
  set signal(value: AbortSignal) {
    wrapperOf(this)[SIGNAL] = value;
  },
  get body() {
    return bodySource(this).body;
  },
  get bodyUsed() {
    const self = wrapperOf(this);
    return self[KEPT_BODY] === undefined ? self[SRC].bodyUsed : false;
  },
  json() {
    return bodySource(this).json();
  },
  text() {
    return bodySource(this).text();
  },
  formData() {
    return bodySource(this).formData();
  },
  arrayBuffer() {
    return bodySource(this).arrayBuffer();
  },
  blob() {
    return bodySource(this).blob();
  },
  bytes(): Promise<Uint8Array> {
    const self = wrapperOf(this);
    const kept = self[KEPT_BODY];
    return kept === undefined ? self[SRC].bytes() : Promise.resolve(new Uint8Array(kept));
  },
  clone() {
    const self = wrapperOf(this);
    const source = self[SRC];
    const kept = self[KEPT_BODY];
    if (kept === undefined) return source.clone();
    return new Request(source.url, {
      method: source.method,
      headers: self.headers as Headers,
      body: new Uint8Array(kept),
      signal: (this as { signal: AbortSignal }).signal,
    });
  },
};

/**
 * A syntactically safe authority: `host[:port]`, or a bracketed IPv6 literal.
 *
 * `Host` and `x-forwarded-host` are attacker-controlled strings. Splicing one
 * into a URL unchecked lets `Host: evil.com@real.com` (userinfo), `Host: a/b`
 * (path) or a `Host` with a stray `?`/`#` re-point the parsed URL, or produce a
 * string that throws on the next `new URL()`. Anything not matching is ignored
 * and the transport-level authority is kept.
 */
const SAFE_AUTHORITY = /^(?:[a-zA-Z0-9._-]+|\[[0-9a-fA-F:.]+\])(?::\d{1,5})?$/;

/** A URL scheme token, per RFC 3986: `ALPHA *( ALPHA / DIGIT / "+" / "-" / "." )`. */
const SAFE_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

/** Options controlling how far `x-forwarded-*` is trusted. See `CelsianAppOptions`. */
export interface ForwardedTrustOptions {
  trustProxy?: boolean;
  trustedHosts?: string[];
  clientIp?: ClientIpOptions;
}

/**
 * Where an adapter records the connection's peer address on a Web Request.
 * `Symbol.for` so an adapter and an app bundled with separate copies of this
 * module still agree on it.
 */
const REMOTE_ADDRESS = Symbol.for("celsian.remoteAddress");

/**
 * Record the address of the peer that opened the connection on `request`, so
 * the app reports it as `request.ip`. Adapters call this with what their runtime
 * reports: Node's `socket.remoteAddress`, Bun's `server.requestIP()`, Deno's
 * `info.remoteAddr`. A missing or empty address is ignored. Returns `request`.
 */
export function setRemoteAddress(request: Request, address: string | null | undefined): Request {
  if (typeof address === "string" && address !== "") {
    const target: Request & TransportSlots = request;
    target[REMOTE_ADDRESS] = address;
  }
  return request;
}

/** Read the adapter's peer address independently of the app's `clientIp` setting. */
export function getRemoteAddress(request: Request): string | undefined {
  const wrapper: Request & WrapperSlots & { [SIGNAL_SOURCE]?: Request } = request;
  const source: Request & TransportSlots = wrapper[SRC] ?? wrapper[SIGNAL_SOURCE] ?? request;
  return source[REMOTE_ADDRESS];
}

/**
 * The peer address a runtime passes a fetch handler as its second argument:
 * Bun's `server.requestIP(request)` or Deno's `info.remoteAddr.hostname`.
 * Anything else, Cloudflare's bindings object for one, yields `undefined`.
 */
export function remoteAddressFromServeContext(request: Request, context: unknown): string | undefined {
  if (context === null || typeof context !== "object") return undefined;
  const requestIP = (context as { requestIP?: unknown }).requestIP;
  if (typeof requestIP === "function") {
    try {
      const info = requestIP.call(context, request) as { address?: unknown } | null | undefined;
      return typeof info?.address === "string" ? info.address : undefined;
    } catch {
      return undefined;
    }
  }
  const remoteAddr = (context as { remoteAddr?: unknown }).remoteAddr;
  if (remoteAddr !== null && typeof remoteAddr === "object") {
    const hostname = (remoteAddr as { hostname?: unknown }).hostname;
    return typeof hostname === "string" ? hostname : undefined;
  }
  return undefined;
}

/** Longest textual IP address: an IPv6 address with an embedded IPv4 tail. */
const MAX_IP_LENGTH = 45;
const IP_CHARS = /^[0-9A-Fa-f:.]+$/;

/**
 * True for text that can be an IPv4 or IPv6 address. Deliberately loose (it
 * does not validate octets): it exists to keep arbitrary header text, which the
 * client may have written, out of `request.ip`.
 */
function looksLikeIp(value: string): boolean {
  return value.length <= MAX_IP_LENGTH && IP_CHARS.test(value) && (value.includes(".") || value.includes(":"));
}

/**
 * The client address Celsian reports as `request.ip` for `request`.
 *
 * Without `clientIp` this is the peer address an adapter recorded with
 * {@link setRemoteAddress}, and no header is read. With it, the named header's
 * entry `hops` from the right is used when present and address-shaped, and the
 * peer address otherwise. `undefined` when neither is available.
 */
export function resolveClientIp(request: Request, clientIp?: ClientIpOptions): string | undefined {
  const source: Request & TransportSlots = request;
  const peer = source[REMOTE_ADDRESS];
  if (clientIp === undefined) return peer;
  const raw = request.headers.get(clientIp.header);
  if (raw === null) return peer;
  const entries = raw.split(",");
  const entry = entries[entries.length - (clientIp.hops ?? 1)]?.trim();
  return entry !== undefined && looksLikeIp(entry) ? entry : peer;
}

/**
 * The URL the *client* addressed, rebuilt from `rawUrl` plus the request headers.
 *
 * Adapters synthesize `request.url` from the address the server is bound to
 * (`serve()` uses `http://${host}:${port}`), so on a real deployment it reads
 * `http://0.0.0.0:3000/...` no matter what the browser asked for. Every
 * host-sensitive control downstream, the CSRF same-origin check, response-cache
 * keys, absolute redirects, then compares against the bind address instead of
 * the site. This restores the browser's view:
 *
 * - the `Host` header replaces the bind authority (this is what the client sent);
 * - with `trustProxy`, `x-forwarded-proto` sets the scheme;
 * - with `trustProxy`, `x-forwarded-host` replaces the authority *only* when it
 *   appears in the `trustedHosts` allowlist. Un-allowlisted values are ignored,
 *   which is the host-header-injection guard.
 *
 * Deliberately string surgery rather than `new URL()`: this runs on every
 * request, and it returns `rawUrl` itself (same reference, no allocation) in the
 * common case where nothing overrides the transport authority.
 *
 * @param rawUrl The adapter's URL. Relative URLs are returned untouched.
 * @param authorityStart Index of the first authority character (after `://`), or -1.
 * @param authorityEnd Index one past the last authority character.
 */
export function applyForwardedAuthority(
  rawUrl: string,
  authorityStart: number,
  authorityEnd: number,
  headers: Headers,
  options: ForwardedTrustOptions,
): string {
  if (authorityStart < 3) return rawUrl;

  const authority = rawUrl.slice(authorityStart, authorityEnd);
  const scheme = rawUrl.slice(0, authorityStart - 3);
  let nextAuthority = authority;
  let nextScheme = scheme;

  const hostHeader = headers.get("host");
  if (hostHeader !== null && SAFE_AUTHORITY.test(hostHeader)) nextAuthority = hostHeader;

  if (options.trustProxy) {
    // A proxy chain appends, so the left-most entry is the original client's.
    const proto = headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim();
    if (proto && SAFE_SCHEME.test(proto)) nextScheme = proto;

    const forwardedHost = headers.get("x-forwarded-host")?.split(",", 1)[0]?.trim();
    if (forwardedHost && SAFE_AUTHORITY.test(forwardedHost) && options.trustedHosts?.includes(forwardedHost) === true) {
      nextAuthority = forwardedHost;
    }
  }

  if (nextAuthority === authority && nextScheme === scheme) return rawUrl;
  return `${nextScheme}://${nextAuthority}${rawUrl.slice(authorityEnd)}`;
}

/**
 * `applyForwardedAuthority` for callers that hold only the URL string, i.e. the
 * paths (WebSocket upgrade, adapters) that are not the request hot path and so
 * have not already scanned it. Locates the authority, then delegates.
 */
export function resolveEffectiveUrl(rawUrl: string, headers: Headers, options: ForwardedTrustOptions): string {
  const schemeSep = rawUrl.indexOf("://");
  if (schemeSep === -1) return rawUrl;
  const authorityStart = schemeSep + 3;
  let authorityEnd = rawUrl.length;
  for (let i = authorityStart; i < rawUrl.length; i++) {
    const code = rawUrl.charCodeAt(i);
    if (code === 47 /* '/' */ || code === 63 /* '?' */ || code === 35 /* '#' */) {
      authorityEnd = i;
      break;
    }
  }
  return applyForwardedAuthority(rawUrl, authorityStart, authorityEnd, headers, options);
}

// The Request whose signal `request.signal` reports, on requests built by buildRequest.
const SIGNAL_SOURCE = Symbol("celsian.signalSource");

/**
 * `signal` on requests built by buildRequest: the source Request's signal,
 * read only when something asks for it (on Node, building it costs an
 * AbortController and two listeners). Assigning replaces it with a plain
 * value, as with the data property it stands in for.
 */
const LAZY_SIGNAL: PropertyDescriptor = {
  get(this: Record<symbol, Request>): AbortSignal {
    return this[SIGNAL_SOURCE].signal;
  },
  set(this: object, value: AbortSignal) {
    Object.defineProperty(this, "signal", { value, writable: true, enumerable: true, configurable: true });
  },
  enumerable: true,
  configurable: true,
};

/**
 * Build a CelsianRequest from a Web Standard Request, parsed URL, and route params.
 * Body-consuming methods are bound to the original Request to preserve internal slots.
 *
 * `url` is authoritative for `request.url`: callers pass the *effective* URL (see
 * {@link resolveEffectiveUrl}), not the adapter's bind-address URL.
 */
export function buildRequest(request: Request, url: URL, params: Record<string, string>): CelsianRequest {
  // Use frozen empty object when there's no query string to avoid per-request allocation
  let query: Record<string, string | string[]>;
  const searchStr = url.search;
  if (!searchStr || searchStr === "?") {
    query = EMPTY_QUERY as Record<string, string | string[]>;
  } else {
    query = Object.create(null);
    for (const [key, value] of url.searchParams) {
      if (BLOCKED_KEYS.has(key)) continue;
      const existing = query[key];
      if (existing !== undefined) {
        query[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
      } else {
        query[key] = value;
      }
    }
  }

  // Direct property assignment -- avoids per-property getter closures.
  // Delegate only body-consuming methods that need the original Request's `this`.
  const celsianRequest = Object.create(null) as CelsianRequest;
  const req = celsianRequest as Record<string, unknown>;
  req.headers = request.headers;
  req.method = request.method;
  req.url = url.href;
  (req as Record<symbol, unknown>)[SIGNAL_SOURCE] = request;
  Object.defineProperty(req, "signal", LAZY_SIGNAL);
  req.params = params;
  req.query = query;
  req.parsedBody = undefined;

  // Bind body-consuming methods (they check internal slots on the original Request)
  req.json = request.json.bind(request);
  req.text = request.text.bind(request);
  req.formData = request.formData.bind(request);
  req.arrayBuffer = request.arrayBuffer.bind(request);
  req.blob = request.blob.bind(request);
  req.clone = request.clone.bind(request);

  // Lazy getters for rarely-accessed properties
  Object.defineProperty(celsianRequest, "body", { get: () => request.body, configurable: true, enumerable: true });
  Object.defineProperty(celsianRequest, "bodyUsed", {
    get: () => request.bodyUsed,
    configurable: true,
    enumerable: true,
  });

  // Copy any custom properties set on the request (e.g., env/ctx from Cloudflare adapter)
  for (const key of Object.keys(request)) {
    if (!(key in celsianRequest)) {
      (celsianRequest as Record<string, unknown>)[key] = Reflect.get(request, key);
    }
  }

  return celsianRequest;
}

/** Add one query pair the way every parser here does: blocked keys dropped, repeats collected. */
function addQueryPair(query: Record<string, string | string[]>, key: string, value: string): void {
  if (BLOCKED_KEYS.has(key)) return;
  const existing = query[key];
  if (existing === undefined) query[key] = value;
  else if (Array.isArray(existing)) existing.push(value);
  else query[key] = [existing, value];
}

/** Parse a query string with URLSearchParams (handles encoding, `+`, malformed escapes). */
function parseQueryWithSearchParams(queryString: string): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = Object.create(null);
  for (const [key, value] of new URLSearchParams(queryString)) addQueryPair(query, key, value);
  return query;
}

const NON_ASCII = /[\u0080-\uffff]/;

/** One name or value: `+` is a space, then percent-decoding; undefined when an escape is malformed. */
function decodeQueryPart(part: string): string | undefined {
  const spaced = part.includes("+") ? part.replaceAll("+", " ") : part;
  if (!spaced.includes("%")) return spaced;
  try {
    return decodeURIComponent(spaced);
  } catch {
    return undefined;
  }
}

/**
 * {@link parseQueryWithSearchParams} for an ASCII query string, without the
 * URLSearchParams object and its entry arrays. It splits and decodes the way
 * application/x-www-form-urlencoded parsing does (one leading `?` dropped,
 * empty pairs skipped, a pair without `=` has an empty value). It returns
 * undefined for anything it cannot decode exactly the same way, a non-ASCII
 * string or a malformed or non-UTF-8 escape, which URLSearchParams then parses.
 */
function parseQueryAscii(queryString: string): Record<string, string | string[]> | undefined {
  if (NON_ASCII.test(queryString)) return undefined;
  const query: Record<string, string | string[]> = Object.create(null);
  const end = queryString.length;
  let start = queryString.charCodeAt(0) === 0x3f ? 1 : 0;
  while (start < end) {
    let amp = queryString.indexOf("&", start);
    if (amp === -1) amp = end;
    if (amp > start) {
      const eq = queryString.indexOf("=", start);
      const split = eq !== -1 && eq < amp;
      const key = decodeQueryPart(queryString.slice(start, split ? eq : amp));
      const value = split ? decodeQueryPart(queryString.slice(eq + 1, amp)) : "";
      if (key === undefined || value === undefined) return undefined;
      addQueryPair(query, key, value);
    }
    start = amp + 1;
  }
  return query;
}

/**
 * Fast request builder that accepts pre-parsed pathname and query string,
 * avoiding URL object creation on the hot path.
 *
 * `effectiveUrl` is the URL the client actually addressed, as resolved by
 * `CelsianApp.handle` from the `Host` header (and the trusted `x-forwarded-*`
 * headers). It is what `request.url` reports. Passing the source `Request`'s
 * own `url` here would leak the server's *bind* address instead, because
 * `serve()` builds it as `http://${bindHost}:${port}`, and every same-origin
 * check and cache key downstream would then compare against `0.0.0.0`.
 */
export function buildRequestFast(
  request: Request,
  _pathname: string,
  queryString: string,
  params: Record<string, string>,
  effectiveUrl: string,
): CelsianRequest {
  // Parse query string without creating a URL object
  let query: Record<string, string | string[]>;
  if (!queryString) {
    query = EMPTY_QUERY as Record<string, string | string[]>;
  } else {
    query = parseQueryAscii(queryString) ?? parseQueryWithSearchParams(queryString);
  }

  // Construct from a shared prototype: body/bodyUsed and the body-consuming
  // methods delegate to the source Request via `this[SRC]`. This avoids 6
  // per-request `.bind()` calls and 2 `Object.defineProperty` calls (~10× cheaper).
  const celsianRequest = Object.create(REQUEST_PROTO) as CelsianRequest;
  const req: Record<string, unknown> & WrapperSlots = celsianRequest;
  req[SRC] = request;
  req.headers = request.headers;
  req.method = request.method;
  req.url = effectiveUrl;
  // `signal` is an accessor on REQUEST_PROTO reading the source Request's
  // signal, so a timeout can swap in a combined one lazily (DeferredSignal).
  req.params = params;
  req.query = query;
  req.parsedBody = undefined;

  // Copy any custom properties set on the request (e.g., env/ctx from Cloudflare adapter)
  const requestKeys = Object.keys(request);
  if (requestKeys.length > 0) {
    for (const key of requestKeys) {
      if (!(key in celsianRequest)) {
        (celsianRequest as Record<string, unknown>)[key] = Reflect.get(request, key);
      }
    }
  }

  return celsianRequest;
}
