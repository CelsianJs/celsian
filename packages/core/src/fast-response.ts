// @celsian/core -- Fast response payload (Node write fast-path)
//
// reply.json()/html()/send() and the auto-serializer build a fully valid Web
// `Response`, but they ALSO stash the already-serialized body + plain headers on
// it via a non-enumerable symbol. The Node adapter reads that payload and writes
// the response in a single `res.writeHead() + res.end(body)` -- skipping the
// `response.body.getReader()` stream drain (and the extra socket write) that a
// generic Response requires.
//
// This is purely additive: the Response is still spec-correct, so Bun/Deno/CF
// and any user code that inspects `response.body` are unaffected -- only the Node
// adapter opts into the fast path.

/** Already-serialized response parts, captured at creation time. */
export interface FastPayload {
  body: string | Uint8Array | null;
  headers: Record<string, string>;
  status: number;
  cookies: string[];
  /**
   * True once anything outside core has read the Response's `headers`.
   *
   * `headers` and `cookies` above are a snapshot taken when the Response was
   * built. The Response's own `Headers` object stays mutable, and it is what
   * `inject()` and every non-Node runtime read. So code that added a header
   * afterwards (`const res = reply.json(x); res.headers.set("x-late", "1")`)
   * saw it in tests and on Bun, Deno and Workers, while the Node writer sent
   * the snapshot and silently dropped it.
   *
   * A header cannot be changed without first reading `response.headers`, so
   * the getter below records that read here, and the Node writer takes its
   * headers from the live object whenever this is set. An untouched Response
   * still writes from the snapshot, with no per-request cost.
   */
  headersExposed: boolean;
  /**
   * The Response was built without its body (see `fastResponse`'s `deferBody`):
   * `body` above is all there is until something reads the Response's body,
   * which then builds `materialized`, a plain Response carrying it.
   */
  deferred: boolean;
  materialized: Response | undefined;
}

/**
 * Marker a source Request carries when the adapter that built it writes fast
 * responses from their payload and never reads their body: the Node adapter.
 * Replies for such a request build their Responses without a body stream.
 */
export const DEFER_RESPONSE_BODY = Symbol.for("celsian.deferResponseBody");

/** Whether replies to `request` may build their Responses without a body stream (see DEFER_RESPONSE_BODY). */
export function defersResponseBody(request: Request): boolean {
  const marked: Request & { [DEFER_RESPONSE_BODY]?: boolean } = request;
  return marked[DEFER_RESPONSE_BODY] === true;
}

/** Statuses `new Response()` refuses a body for. */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

/** Symbol key for the fast payload. `Symbol.for` so it survives multiple module copies. */
const FAST = Symbol.for("celsian.fastResponse");

/** Where a fast response keeps its payload (see {@link getFastPayload}). */
interface FastSlot {
  [FAST]?: FastPayload;
}

/**
 * undici behaviour relied on: `headers`, `body` and `bodyUsed` are accessors
 * on `Response.prototype`, so a subclass can define its own and still reach the
 * platform's with `.call(this)`. Pinned by test/undici-contract.test.ts. On a
 * runtime where one is missing, FastResponse keeps the platform member.
 */
function nativeGetter<T>(name: "headers" | "body" | "bodyUsed"): ((this: Response) => T) | undefined {
  return Object.getOwnPropertyDescriptor(Response.prototype, name)?.get;
}
const readHeaders = nativeGetter<Headers>("headers");
const readBody = nativeGetter<ReadableStream<Uint8Array> | null>("body");
const readBodyUsed = nativeGetter<boolean>("bodyUsed");

/**
 * The `Response` methods that read or copy the body. FastResponse answers each
 * from the materialized Response when the body was deferred. `textStream`
 * exists from Node 26; a member the platform lacks is not defined.
 * test/undici-contract.test.ts fails when `Response.prototype` gains a body
 * member missing here.
 */
export const FAST_BODY_READERS = ["arrayBuffer", "blob", "bytes", "formData", "json", "text", "textStream"] as const;

/**
 * A `Response` that knows when its headers have been handed out, and that
 * builds a deferred body on first use.
 *
 * A subclass rather than a per-instance property: the members live on the
 * prototype, so building a fast response costs nothing extra.
 */
class FastResponse extends Response {}

function defineGetter(name: string, get: (this: Response) => unknown): void {
  Object.defineProperty(FastResponse.prototype, name, { configurable: true, enumerable: true, get });
}

function defineMethod(name: string, value: (this: Response, ...args: unknown[]) => unknown): void {
  Object.defineProperty(FastResponse.prototype, name, { configurable: true, enumerable: true, writable: true, value });
}

// Headers: record that code outside core has seen them (see headersExposed).
if (readHeaders) {
  defineGetter("headers", function (this: Response): Headers {
    const payload = getFastPayload(this);
    if (payload !== undefined) payload.headersExposed = true;
    return readHeaders.call(this);
  });
}

// A deferred body is invisible to code that reads it through the Response's
// own members: each body member builds the real body on first use. A
// Response whose body was built eagerly uses the platform's members.
if (readBody && readBodyUsed) {
  defineGetter("body", function (this: Response) {
    const real = materialized(this);
    return real === undefined ? readBody.call(this) : real.body;
  });
  defineGetter("bodyUsed", function (this: Response) {
    const payload = getFastPayload(this);
    if (payload === undefined || !payload.deferred) return readBodyUsed.call(this);
    return payload.materialized === undefined ? false : payload.materialized.bodyUsed;
  });
}

for (const name of FAST_BODY_READERS) {
  const native: unknown = Reflect.get(Response.prototype, name);
  if (typeof native !== "function") continue;
  // formData() and blob() parse by the Response's own content-type, which
  // must follow a change made through `response.headers`.
  const parsesByType = name === "blob" || name === "formData";
  defineMethod(name, function (this: Response, ...args: unknown[]) {
    const real = materialized(this);
    if (real === undefined) return Reflect.apply(native, this, args);
    if (parsesByType) syncContentType(peekHeaders(this), real.headers);
    return Reflect.apply(Reflect.get(real, name), real, args);
  });
}

// A clone carries the headers as they are now.
{
  const nativeClone = Response.prototype.clone;
  defineMethod("clone", function (this: Response) {
    const real = materialized(this);
    if (real === undefined) return nativeClone.call(this);
    const copy = real.clone();
    replaceHeaders(peekHeaders(this), copy.headers);
    return copy;
  });
}

/**
 * The plain Response carrying a deferred body, built on first use, or
 * undefined when `response` built its body eagerly.
 */
function materialized(response: Response): Response | undefined {
  const payload = getFastPayload(response);
  if (payload === undefined || !payload.deferred) return undefined;
  let real = payload.materialized;
  if (real === undefined) {
    real = new Response(payload.body, {
      status: response.status,
      statusText: response.statusText,
      headers: peekHeaders(response),
    });
    payload.materialized = real;
  }
  return real;
}

/** Give `to` the headers of `from`, in order, replacing all of its own. */
export function replaceHeaders(from: Headers, to: Headers): void {
  for (const key of [...to.keys()]) to.delete(key);
  for (const [key, value] of from) to.append(key, value);
}

/** Give `to` the `content-type` of `from`, for the body readers that parse by it. */
export function syncContentType(from: Headers, to: Headers): void {
  const wanted = from.get("content-type");
  if (to.get("content-type") !== wanted) {
    if (wanted === null) to.delete("content-type");
    else to.set("content-type", wanted);
  }
}

/**
 * Read a Response's headers without recording the read.
 *
 * For core's own READ-ONLY lookups on the request path (merging reply headers,
 * response validation). Anything that might mutate the result must use
 * `response.headers`, or the Node writer will not see the change.
 */
export function peekHeaders(response: Response): Headers {
  return readHeaders ? readHeaders.call(response) : response.headers;
}

/**
 * Build a Web `Response` and tag it with a fast-write payload for the Node adapter.
 * `headers` must be a fresh plain object owned by the caller (not shared/mutated later).
 */
export function fastResponse(
  body: string | Uint8Array | null,
  status: number,
  headers: Record<string, string>,
  cookies: string[] = [],
  deferBody = false,
): Response {
  // With `deferBody` (the Node adapter, which writes `body` straight from the
  // payload) the Response gets no body stream: encoding the string and
  // wrapping it in a ReadableStream nobody reads cost 3 to 4% of a small
  // request. A status that cannot carry a body still goes through the
  // constructor with it, so it throws as it does without `deferBody`.
  const deferred = deferBody && body !== null && !NULL_BODY_STATUS.has(status);
  let res: Response;
  if (deferred && Object.getOwnPropertySymbols(headers).length === 0) {
    // No body, so no Content-Type the constructor would add: append the
    // headers to the Response's own, in the order and with the checks the
    // constructor's record conversion uses, without its intermediate record
    // and property descriptors. A symbol key keeps the constructor, which
    // refuses it.
    res = new FastResponse(null, { status });
    const own = peekHeaders(res);
    for (const name in headers) {
      if (Object.hasOwn(headers, name)) own.append(name, headers[name] as string);
    }
  } else {
    res = new FastResponse(deferred ? null : body, { status, headers });
  }
  // Cookies go straight onto the Response's own headers, after the plain ones
  // as before, instead of through a Headers built only to be copied.
  if (cookies.length > 0) {
    const own = peekHeaders(res);
    for (const c of cookies) own.append("set-cookie", c);
  }
  Object.defineProperty(res, FAST, {
    value: {
      body,
      headers,
      status,
      cookies,
      headersExposed: false,
      deferred,
      materialized: undefined,
    } satisfies FastPayload,
    enumerable: false,
  });
  return res;
}

/**
 * `response` with `headers` instead of its own, still written from its payload
 * by the Node adapter. Only for a deferred fast response whose body nobody has
 * built (otherwise undefined, and the caller copies the Response as usual).
 */
export function withFastHeaders(response: Response, headers: Headers): Response | undefined {
  const payload = getFastPayload(response);
  if (payload === undefined || !payload.deferred || payload.materialized !== undefined) return undefined;
  const plain: Record<string, string> = {};
  for (const [key, value] of headers) {
    if (key !== "set-cookie") plain[key] = value;
  }
  return fastResponse(payload.body, response.status, plain, headers.getSetCookie(), true);
}

/** Retrieve the fast-write payload from a Response, or undefined if it has none. */
export function getFastPayload(res: Response): FastPayload | undefined {
  return (res as Response & FastSlot)[FAST];
}
