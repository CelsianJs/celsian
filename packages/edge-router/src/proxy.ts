import { applyRewrite } from "./match.js";
import type { RouteMatch } from "./types.js";

/** Parse a dotted-quad IPv4 string into its 4 octets, or null if invalid. */
function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

/** True when an IPv4 address falls inside any non-public / internal range. */
function isInternalIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this host")
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / RFC 6598)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local + cloud IMDS 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark/testing)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved / broadcast
  return false;
}

/**
 * Parse an IPv6 literal (without brackets) into 8 16-bit groups, supporting
 * `::` compression and trailing IPv4 notation (`::ffff:127.0.0.1`).
 */
function parseIpv6(raw: string): number[] | null {
  // Strip optional zone ID (e.g. fe80::1%eth0)
  const zoneIdx = raw.indexOf("%");
  const host = zoneIdx === -1 ? raw : raw.slice(0, zoneIdx);

  const halves = host.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (allowIpv4Tail && i === tokens.length - 1 && token.includes(".")) {
        const ipv4 = parseIpv4(token);
        if (!ipv4) return null;
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      groups.push(Number.parseInt(token, 16));
    }
    return groups;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0], true);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(halves[0], false);
  const right = parseSide(halves[1], true);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/** True when an IPv6 address falls inside any non-public / internal range. */
function isInternalIpv6(groups: number[]): boolean {
  const g0 = groups[0];
  const g1 = groups[1];
  const g2 = groups[2];
  const g3 = groups[3];
  const g4 = groups[4];
  const g5 = groups[5];
  const g6 = groups[6];
  const g7 = groups[7];

  // Unspecified :: and loopback ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && (g7 === 0 || g7 === 1)) return true;
    // IPv4-compatible ::/96 (deprecated, still maps to IPv4)
    return isInternalIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  // IPv4-mapped ::ffff:0:0/96 (covers ::ffff:127.0.0.1, ::ffff:169.254.169.254, ::ffff:7f00:1, etc.)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isInternalIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  // NAT64 well-known prefix 64:ff9b::/96 -> embedded IPv4
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isInternalIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  // NAT64 local-use 64:ff9b:1::/48
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true;

  // Discard-only 100::/64
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  // Unique local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true;

  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;

  // Deprecated site-local fec0::/10
  if ((g0 & 0xffc0) === 0xfec0) return true;

  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;

  // 6to4 (2002::/16) embeds an IPv4 address in bits 16..47 (g1, g2)
  if (g0 === 0x2002) {
    return isInternalIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
  }

  // Teredo (2001:0000::/32) embeds the obfuscated client IPv4 in g6, g7 (XOR 0xffff)
  // and the Teredo server IPv4 in g2, g3.
  if (g0 === 0x2001 && g1 === 0x0000) {
    if (isInternalIpv4([(g6 >> 8) ^ 0xff, (g6 & 0xff) ^ 0xff, (g7 >> 8) ^ 0xff, (g7 & 0xff) ^ 0xff])) {
      return true;
    }
    if ((g2 !== 0 || g3 !== 0) && isInternalIpv4([g2 >> 8, g2 & 0xff, g3 >> 8, g3 & 0xff])) {
      return true;
    }
  }

  return false;
}

/**
 * Check if a URL hostname resolves to an internal/private IP range or uses a non-HTTP(S) scheme.
 * Prevents SSRF by blocking requests to loopback, private, link-local/IMDS,
 * CGNAT, multicast, IPv6-mapped/6to4/Teredo private, and local/internal hostnames.
 */
export function isInternalUrl(url: URL): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return true;
  }

  const raw = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const hostname = raw.replace(/\.+$/, "");

  if (
    hostname === "" ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.goog"
  ) {
    return true;
  }

  const ipv4 = parseIpv4(hostname);
  if (ipv4) return isInternalIpv4(ipv4);

  if (hostname.includes(":")) {
    const ipv6 = parseIpv6(hostname);
    // Fail closed on unparseable IPv6 literals rather than letting malformed forms bypass SSRF checks.
    return ipv6 === null ? true : isInternalIpv6(ipv6);
  }

  return false;
}

/**
 * Proxy a request to the matched route's origin backend.
 *
 * - Rewrites the URL path if the route has a `rewrite` pattern
 * - Forwards query string and headers
 * - Adds any route-level custom headers
 * - Adds X-Forwarded-* headers
 */
export async function proxyRequest(request: Request, match: RouteMatch): Promise<Response> {
  const { route, params } = match;
  const origin = route.entry.origin;
  const url = new URL(request.url);

  // SSRF protection: reject internal origins
  const originUrl = new URL(origin);
  if (isInternalUrl(originUrl)) {
    return Response.json({ error: "Forbidden: internal origins not allowed" }, { status: 403 });
  }

  // Determine the target path
  let targetPath: string;
  if (route.entry.rewrite) {
    targetPath = applyRewrite(route.entry.rewrite, params);
  } else {
    targetPath = url.pathname;
  }

  // Reject any target path that is not a single-slash relative path (e.g. ".attacker.example", "@169.254.169.254", "//evil.com")
  // and verify the resolved target URL stays on the configured origin.
  if (!targetPath.startsWith("/") || targetPath.startsWith("//")) {
    return Response.json({ error: "Forbidden: target URL origin mismatch" }, { status: 403 });
  }
  const targetUrl = new URL(originUrl.origin + targetPath + url.search);
  if (targetUrl.origin !== originUrl.origin) {
    return Response.json({ error: "Forbidden: target URL origin mismatch" }, { status: 403 });
  }

  // Build forwarded headers
  const headers = new Headers(request.headers);
  headers.set("X-Forwarded-Host", url.hostname);
  headers.set("X-Forwarded-Proto", url.protocol.replace(":", ""));
  headers.set("X-Forwarded-For", request.headers.get("CF-Connecting-IP") ?? "unknown");

  // Add route-level custom headers (never allow overriding Host)
  if (route.entry.headers) {
    for (const [key, value] of Object.entries(route.entry.headers)) {
      if (key.trim().toLowerCase() === "host") continue;
      headers.set(key, value);
    }
  }

  // Proxy the request
  const proxyReq = new Request(targetUrl.toString(), {
    method: request.method,
    headers,
    body: request.method !== "GET" && request.method !== "HEAD" ? request.body : undefined,
    redirect: "manual",
  });

  return fetch(proxyReq);
}
