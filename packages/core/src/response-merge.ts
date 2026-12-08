// @celsian/core -- Carry the reply's headers and cookies onto a finished Response

import { type FastPayload, fastResponse, getFastPayload, peekHeaders, withFastHeaders } from "./fast-response.js";
import { copyResponseWithHeaders } from "./fetch-representation.js";
import { replyCookies } from "./reply.js";
import type { CelsianReply } from "./types.js";

/** Union of two `Vary` values, keeping the first value's spelling and order. */
function unionVary(current: string, extra: string): string {
  const tokens = current
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
  const seen = new Set(tokens.map((t) => t.toLowerCase()));
  if (seen.has("*")) return current;
  let result = current;
  for (const raw of extra.split(",")) {
    const token = raw.trim();
    if (token === "") continue;
    if (token === "*") return "*";
    if (seen.has(token.toLowerCase())) continue;
    seen.add(token.toLowerCase());
    result = result.trim() === "" ? token : `${result}, ${token}`;
  }
  return result;
}

function setCookiesOf(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  return typeof getSetCookie === "function" ? getSetCookie.call(headers) : [];
}

/**
 * Put the headers and cookies set on `reply` onto `response`.
 *
 * A header the Response does not carry is added. When both carry one, the
 * Response keeps its own value: whoever set the reply header could not see the
 * Response, so it cannot have meant to replace it. The one exception is an
 * onSend override, which `shown` detects: it is the snapshot of `reply.headers`
 * the onSend chain started from, and a hook that replaced the exact value the
 * Response carries was shown that value and chose to change it. Pass `null`
 * outside onSend.
 *
 * `Vary` is a list, so the two sides' tokens are united. Set-Cookie values are
 * appended, each at most once, never overwritten.
 *
 * Returns `response` itself when there is nothing to add, so the common path
 * allocates nothing and keeps the Node adapter's fast-write payload. A
 * deferred fast response that gains headers stays a fast response.
 */
export function mergeReplyIntoResponse(
  response: Response,
  reply: CelsianReply,
  shown: Record<string, string> | null,
): Response {
  const payload = getFastPayload(response);
  if (payload !== undefined && plainMergeable(payload, reply)) {
    const plain = mergeIntoPlain(payload.headers, reply.headers, shown);
    if (plain === null) return response;
    if (plain !== undefined) return fastResponse(payload.body, response.status, plain, [], true);
  }
  return mergeThroughHeaders(response, reply, shown);
}

// A header token, lower case: what `Headers` accepts as a name once lowered.
const LOWER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/;
// A value `Headers` would refuse (NUL, CR, LF, above U+00FF) or change (SP or
// HTAB at either end, which it strips).
const UNSTABLE_VALUE = /[\0\r\n\u0100-\uffff]|^[\t ]|[\t ]$/;

/**
 * True when `payload` still describes its Response exactly and the merge needs
 * no cookie work, so it can be done on plain objects: a deferred, unread fast
 * response (the Node adapter writes it from `payload.headers`) whose headers
 * are all lower-case tokens with values `Headers` stores unchanged, and no
 * Set-Cookie on either side. Anything else goes through `Headers`.
 */
function plainMergeable(payload: FastPayload, reply: CelsianReply): boolean {
  if (!payload.deferred || payload.materialized !== undefined || payload.headersExposed) return false;
  if (payload.cookies.length > 0 || replyCookies(reply).length > 0) return false;
  if (typeof reply.headers["set-cookie"] === "string") return false;
  const headers = payload.headers;
  for (const name in headers) {
    const value = headers[name];
    if (typeof value !== "string" || name === "set-cookie" || !LOWER_TOKEN.test(name) || UNSTABLE_VALUE.test(value)) {
      return false;
    }
  }
  return true;
}

/**
 * The header loop of {@link mergeThroughHeaders} on plain objects. Returns the
 * merged headers in the order `Headers` iterates them (sorted by name), null
 * when nothing changes, or undefined when a reply header needs `Headers` to
 * normalize or refuse it.
 */
function mergeIntoPlain(
  base: Record<string, string>,
  replyHeaders: Record<string, string>,
  shown: Record<string, string> | null,
): Record<string, string> | null | undefined {
  let next: Record<string, string> | null = null;
  for (const key in replyHeaders) {
    const value = replyHeaders[key];
    if (typeof value !== "string") continue;
    const name = key.toLowerCase();
    if (name === "set-cookie") continue;
    if (!LOWER_TOKEN.test(name) || UNSTABLE_VALUE.test(value)) return undefined;
    const source = next ?? base;
    const current = Object.hasOwn(source, name) ? (source[name] as string) : null;
    if (current === value) continue;
    if (current === null) {
      next ??= { ...base };
      next[name] = value;
    } else if (name === "vary") {
      const union = unionVary(current, value);
      if (union !== current) {
        next ??= { ...base };
        next[name] = union;
      }
    } else if (shown !== null && shown[key] === current) {
      next ??= { ...base };
      next[name] = value;
    }
  }
  if (next === null) return null;
  // Insertion sort in place: a response has a handful of headers, and
  // Array.prototype.sort allocates a work copy for each call.
  const names = Object.keys(next);
  for (let i = 1; i < names.length; i++) {
    const name = names[i] as string;
    let j = i - 1;
    for (; j >= 0 && (names[j] as string) > name; j--) names[j + 1] = names[j] as string;
    names[j + 1] = name;
  }
  const sorted: Record<string, string> = {};
  for (const name of names) sorted[name] = next[name] as string;
  return sorted;
}

function mergeThroughHeaders(response: Response, reply: CelsianReply, shown: Record<string, string> | null): Response {
  const replyHeaders = reply.headers;
  let merged: Headers | null = null;
  // The Response's own headers are only ever READ below (a change is always
  // made on a copy), so they are peeked at: these lookups must not mark a fast
  // response's headers as handed out and push it off the Node fast write.

  for (const key in replyHeaders) {
    const value = replyHeaders[key];
    if (typeof value !== "string") continue;
    const name = key.toLowerCase();
    if (name === "set-cookie") continue;
    const current = (merged ?? peekHeaders(response)).get(name);
    if (current === value) continue;
    if (current === null) {
      merged ??= new Headers(peekHeaders(response));
      merged.set(name, value);
    } else if (name === "vary") {
      const union = unionVary(current, value);
      if (union !== current) {
        merged ??= new Headers(peekHeaders(response));
        merged.set(name, union);
      }
    } else if (shown !== null && shown[key] === current) {
      merged ??= new Headers(peekHeaders(response));
      merged.set(name, value);
    }
  }

  const headerCookie = replyHeaders["set-cookie"];
  const cookies = replyCookies(reply);
  if (typeof headerCookie === "string" || cookies.length > 0) {
    const present = setCookiesOf(merged ?? peekHeaders(response));
    const pending = typeof headerCookie === "string" ? [headerCookie, ...cookies] : cookies;
    for (const cookie of pending) {
      if (present.includes(cookie)) continue;
      present.push(cookie);
      merged ??= new Headers(peekHeaders(response));
      merged.append("set-cookie", cookie);
    }
  }

  if (merged === null) return response;
  return withFastHeaders(response, merged) ?? copyResponseWithHeaders(response, merged);
}
