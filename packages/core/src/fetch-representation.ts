// @celsian/core -- how Node Fetch represents a decoded body (internal)
//
// Internal: exported as `@celsian/core/internal/fetch-representation` for
// @celsian/cache and @celsian/edge-router only. Not public API; it can change
// in any release. The older `@celsian/core/fetch-representation` path is a
// deprecated alias kept for packages built against 0.7.0.

// Node's built-in Fetch exposes decoded bytes with the original HTTP headers.
// Undici 7.11 added zstd decoding when node:zlib provides the decoder.
const undiciVersion = typeof process === "undefined" ? undefined : process.versions?.undici;
const [major, minor] = (undiciVersion ?? "").split(".").map(Number);
const decodesZstd =
  (major > 7 || (major === 7 && minor >= 11)) &&
  typeof process.getBuiltinModule?.("node:zlib")?.createZstdDecompress === "function";

// If a hook edits the headers on a framework copy, its body is still decoded.
const decodedCopies = new WeakSet<Response>();

/** Whether the origin's coding and length describe bytes that Node Fetch has already decoded. */
export function hasDecodedFetchBody(response: Response): boolean {
  if (decodedCopies.has(response)) return true;
  if (
    !undiciVersion ||
    (response.type !== "basic" && response.type !== "cors") ||
    !/^https?:\/\//i.test(response.url)
  ) {
    return false;
  }
  const encoding = response.headers.get("content-encoding");
  if (!encoding || !response.body) return false;
  // Undici abandons the entire decoder chain if any coding is unrecognized.
  return encoding
    .toLowerCase()
    .split(",")
    .every((value) => {
      const coding = value.trim();
      return /^(gzip|x-gzip|deflate|br)$/.test(coding) || (coding === "zstd" && decodesZstd);
    });
}

/** A decoded slice cannot be mapped back to the origin's encoded byte offsets. */
export function decodedRangeError(response: Response): Response | undefined {
  if (response.status !== 206 || !hasDecodedFetchBody(response)) return;
  void response.body?.cancel().catch(() => {});
  return new Response("Bad Gateway", { status: 502, headers: { "cache-control": "no-store" } });
}

/** Drop obsolete representation metadata on a framework-owned copy of the headers. */
export function removeEncodedMetadata(headers: Headers): void {
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("content-digest");
  headers.delete("repr-digest");
  headers.delete("digest");
  headers.delete("content-md5");
  headers.delete("accept-ranges");
  headers.delete("content-range");
  // Weak validators may span semantically equivalent content codings.
  const etag = headers.get("etag");
  if (etag !== null && !etag.startsWith("W/")) headers.delete("etag");
}

/** Rebuild with new headers and the same, unbuffered body. */
export function copyResponseWithHeaders(response: Response, headers: Headers): Response {
  const rangeError = decodedRangeError(response);
  if (rangeError) return rangeError;
  const decoded = hasDecodedFetchBody(response);
  if (decoded) removeEncodedMetadata(headers);
  const copy = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  if (decoded) decodedCopies.add(copy);
  return copy;
}
