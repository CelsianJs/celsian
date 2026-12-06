// @celsian/core -- Body parsing with content-type detection and streaming size limits

import { HttpError } from "./errors.js";
import { takeBodyChunks } from "./request.js";
import type { CelsianRequest } from "./types.js";

/**
 * Keys that must never be set via user input (prototype pollution prevention).
 * Shared so every user-controlled key/value map in core rejects the same set.
 */
export const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Actionable 413: names the byte limit and the config key that raises it. */
function payloadTooLarge(limit: number, actual?: number): HttpError {
  const seen = actual === undefined ? "" : ` (received at least ${actual} bytes)`;
  return new HttpError(
    413,
    `Payload Too Large: request body exceeds the ${limit} byte limit${seen}. ` +
      `Raise it with createApp({ bodyLimit: <bytes> }) or lower the payload size.`,
  );
}

/**
 * Strip blocked keys from the private tree returned by JSON.parse, including
 * objects nested inside arrays. Work in place to avoid copying the whole body.
 */
function scrubPrototypePollution(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) scrubPrototypePollution(item);
  } else if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    for (const key of Object.keys(object)) {
      if (BLOCKED_KEYS.has(key)) delete object[key];
      else scrubPrototypePollution(object[key]);
    }
  }
}

/**
 * Read the request body as text, enforcing a byte limit during streaming.
 * Rejects with 413 if the body exceeds the limit before reading completes.
 */
export async function readBodyText(request: Request, limit: number): Promise<string> {
  if (limit <= 0) return request.text();

  const contentLength = request.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > limit) {
    throw payloadTooLarge(limit, parseInt(contentLength, 10));
  }

  // On Node, read the IncomingMessage directly instead of through a Web stream.
  const chunks = takeBodyChunks(request as unknown as CelsianRequest);
  if (chunks !== undefined) return readChunksText(chunks, limit);

  if (!request.body) {
    return request.text();
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let result = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > limit) {
        throw payloadTooLarge(limit, totalBytes);
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  return result;
}

const utf8 = new TextDecoder();

/** readBodyText over the transport's chunks: the same limit check per chunk and the same decoding. */
async function readChunksText(chunks: AsyncIterator<Uint8Array>, limit: number): Promise<string> {
  const parts: Uint8Array[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await chunks.next();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > limit) {
      throw payloadTooLarge(limit, totalBytes);
    }
    parts.push(value);
  }
  return utf8.decode(parts.length === 1 ? parts[0] : concatBytes(parts, totalBytes));
}

function concatBytes(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Read the request body into a Uint8Array, enforcing a byte limit during
 * streaming. Rejects with 413 if the body exceeds the limit. Used to cap
 * multipart/urlencoded bodies before handing them to formData().
 */
async function readBodyBytes(request: Request, limit: number): Promise<Uint8Array> {
  const contentLength = request.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > limit) {
    throw payloadTooLarge(limit, parseInt(contentLength, 10));
  }

  if (!request.body) {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > limit) {
      throw payloadTooLarge(limit, buf.byteLength);
    }
    return new Uint8Array(buf);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > limit) {
        throw payloadTooLarge(limit, totalBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return concatBytes(chunks, totalBytes);
}

/**
 * Parse multipart/urlencoded form data while enforcing the byte limit.
 * Buffers the body (capped) and reconstructs a Request so formData() runs
 * against the bounded payload, returning 413 for oversized bodies.
 */
async function parseFormData(request: CelsianRequest, bodyLimit: number): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";

  // When no limit is configured, defer to the native parser.
  if (bodyLimit <= 0) {
    return request.formData();
  }

  const bytes = await readBodyBytes(request, bodyLimit);
  const reconstructed = new Request(request.url, {
    method: request.method,
    headers: { "content-type": contentType },
    body: bytes,
  });
  return reconstructed.formData();
}

/**
 * Enforce the bodyLimit for custom content-type parsers: read the body through
 * the capped reader (throws 413 HttpError on overflow), then rebuild a Request
 * with the bounded bytes so the parser's `text()`/`json()`/`arrayBuffer()` etc.
 * all operate on capped data. With no limit (<= 0), the original request is
 * handed through untouched.
 */
async function capRequestBody(request: CelsianRequest, bodyLimit: number): Promise<Request> {
  if (bodyLimit <= 0) {
    return request as unknown as Request;
  }
  const bytes = await readBodyBytes(request as unknown as Request, bodyLimit);
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: bytes,
  });
}

/**
 * Parse the request body based on Content-Type header.
 * Supports JSON, form-urlencoded, multipart, and plain text.
 * Skips parsing for GET/HEAD or missing Content-Type.
 */
export async function parseBody(
  request: CelsianRequest,
  bodyLimit: number,
  contentTypeParsers: Map<string, (request: Request) => Promise<unknown>>,
): Promise<void> {
  const contentType = request.headers.get("content-type") ?? "";

  if (request.method === "GET" || request.method === "HEAD") {
    return;
  }

  // Check custom content-type parsers (exact match then prefix match).
  // bodyLimit is enforced for custom parsers too: the body is pre-read through
  // the capped reader (413 on overflow) and the parser receives a reconstructed
  // Request carrying the already-bounded bytes, its body methods are all capped.
  if (contentTypeParsers.size > 0) {
    for (const [registeredType, parser] of contentTypeParsers) {
      if (contentType === registeredType || contentType.startsWith(registeredType)) {
        request.parsedBody = await parser(await capRequestBody(request, bodyLimit));
        return;
      }
    }
  }

  try {
    if (contentType.includes("application/json")) {
      try {
        const text = await readBodyText(request, bodyLimit);
        if (!text.trim()) return;
        const parsed: unknown = JSON.parse(text);
        scrubPrototypePollution(parsed);
        request.parsedBody = parsed;
      } catch (parseErr) {
        if (parseErr instanceof HttpError) throw parseErr;
        throw new HttpError(400, `Invalid JSON (content-type: ${contentType}): ${(parseErr as Error).message}`, {
          code: "INVALID_JSON",
          cause: parseErr as Error,
        });
      }
    } else if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      request.parsedBody = await parseFormData(request, bodyLimit);
    } else if (contentType.includes("text/")) {
      request.parsedBody = await readBodyText(request, bodyLimit);
    } else if (!contentType) {
      // No Content-Type header, skip parsing.
      // Callers must set Content-Type to get automatic body parsing.
      return;
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    // Surface parse failures (malformed form/multipart, etc.) as a 400 instead
    // of swallowing them and letting the handler run with an undefined body.
    throw new HttpError(400, `Failed to parse request body (content-type: ${contentType}): ${(e as Error).message}`, {
      code: "INVALID_BODY",
      cause: e as Error,
    });
  }
}
