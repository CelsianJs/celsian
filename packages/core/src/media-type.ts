// @celsian/core -- Content-Type classification and custom parser keys

/** `type/subtype` already in canonical form: lowercase, no parameters, no whitespace. */
const CANONICAL_ESSENCE = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/;

/**
 * The media-type essence of a `Content-Type` value: `type/subtype`, lowercased,
 * with parameters and surrounding whitespace removed. An absent header is `""`.
 *
 * Compare essences, never substrings. `text/plain; charset=application/json`
 * contains "application/json" but is `text/plain`, a type a cross-origin page
 * can send without a CORS preflight. Media types are case-insensitive, so
 * `Application/JSON` is JSON.
 */
export function mediaTypeEssence(contentType: string | null | undefined): string {
  if (!contentType) return "";
  // The common case allocates nothing.
  if (CANONICAL_ESSENCE.test(contentType)) return contentType;
  const semicolon = contentType.indexOf(";");
  return (semicolon === -1 ? contentType : contentType.slice(0, semicolon)).trim().toLowerCase();
}

/** Normalize the type/subtype for custom parser matching and retain parameter text. */
export function contentTypeParserKey(contentType: string, essence = mediaTypeEssence(contentType)): string {
  const separator = contentType.indexOf(";");
  return separator === -1 ? essence : `${essence};${contentType.slice(separator + 1).trim()}`;
}

/** True for `application/json` and every structured-syntax `+json` type, such as `application/merge-patch+json`. */
export function isJsonMediaType(essence: string): boolean {
  return essence === "application/json" || (essence.endsWith("+json") && CANONICAL_ESSENCE.test(essence));
}

/** True for the two form encodings a browser `<form>` sends. */
export function isFormMediaType(essence: string): boolean {
  return essence === "multipart/form-data" || essence === "application/x-www-form-urlencoded";
}
