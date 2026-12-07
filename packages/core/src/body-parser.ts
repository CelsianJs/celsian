// @celsian/core -- Body parsing with content-type detection and streaming size limits

import { HttpError } from "./errors.js";
import { contentTypeParserKey, isFormMediaType, isJsonMediaType, mediaTypeEssence } from "./media-type.js";
import { keepBody, takeBodyChunks } from "./request.js";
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

const EMPTY_BODY = new Uint8Array(0);
const utf8 = new TextDecoder();

/**
 * Read the request body, enforcing a byte limit while it streams (none when
 * `limit` is 0 or less). Rejects with 413 as soon as the declared
 * Content-Length or the bytes read so far exceed the limit.
 */
async function readBody(request: CelsianRequest, limit: number): Promise<Uint8Array> {
  const max = limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const contentLength = request.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > max) {
    throw payloadTooLarge(limit, parseInt(contentLength, 10));
  }

  const parts: Uint8Array[] = [];
  let totalBytes = 0;

  // On Node, read the IncomingMessage directly instead of through a Web stream.
  const chunks = takeBodyChunks(request);
  if (chunks !== undefined) {
    for (;;) {
      const { done, value } = await chunks.next();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > max) throw payloadTooLarge(limit, totalBytes);
      parts.push(value);
    }
  } else {
    const body = request.body;
    if (body === null) return EMPTY_BODY;
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > max) throw payloadTooLarge(limit, totalBytes);
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  if (parts.length === 1) return parts[0];
  if (parts.length === 0) return EMPTY_BODY;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Read the body and keep the bytes on the request, so its body readers can replay them (see keepBody). */
async function readAndKeepBody(request: CelsianRequest, limit: number): Promise<Uint8Array> {
  const bytes = await readBody(request, limit);
  keepBody(request, bytes);
  return bytes;
}

/** A Request over bytes already read, for a parser that takes a Request. */
function requestOver(request: CelsianRequest, headers: Headers | Record<string, string>, bytes: Uint8Array): Request {
  return new Request(request.url, { method: request.method, headers, body: bytes });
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

  // Check custom content-type parsers before the built-in parsers.
  // bodyLimit is enforced for custom parsers too: the body is pre-read through
  // the capped reader (413 on overflow) and the parser receives a Request
  // carrying the already-bounded bytes, so its body methods are all capped.
  // With no limit (0 or less) the parser gets the request itself and may stream
  // the body; the framework then keeps nothing.
  const essence = mediaTypeEssence(contentType);
  if (contentTypeParsers.size > 0) {
    const key = contentTypeParserKey(contentType, essence);
    let parser = key === essence ? undefined : contentTypeParsers.get(key);
    let fallback: typeof parser;
    if (!parser) {
      for (const [registeredType, registeredParser] of contentTypeParsers) {
        if (registeredType.includes(";")) {
          if (!key.startsWith(registeredType)) continue;
          let boundary = registeredType.length;
          while (key[boundary] === " " || key[boundary] === "\t") boundary++;
          if (key[boundary] === ";") {
            parser = registeredParser;
            break;
          }
        } else if (!fallback && essence.startsWith(registeredType)) {
          fallback = registeredParser;
        }
      }
      parser ??= fallback;
    }
    if (parser) {
      const source =
        bodyLimit <= 0 ? request : requestOver(request, request.headers, await readAndKeepBody(request, bodyLimit));
      request.parsedBody = await parser(source);
      return;
    }
  }

  try {
    if (isJsonMediaType(essence)) {
      try {
        const text = utf8.decode(await readAndKeepBody(request, bodyLimit));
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
    } else if (isFormMediaType(essence)) {
      const bytes = await readAndKeepBody(request, bodyLimit);
      request.parsedBody = await requestOver(request, { "content-type": contentType }, bytes).formData();
    } else if (essence.startsWith("text/")) {
      request.parsedBody = utf8.decode(await readAndKeepBody(request, bodyLimit));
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
