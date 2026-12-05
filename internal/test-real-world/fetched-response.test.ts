import { createHash } from "node:crypto";
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createResponseCache } from "../../packages/cache/src/response-cache.js";
import { MemoryKVStore } from "../../packages/cache/src/store.js";
import { createApp } from "../../packages/core/src/app.js";
import { serve, type ServeResult } from "../../packages/core/src/serve.js";
import { createEdgeRouter } from "../../packages/edge-router/src/router.js";

const text = "ordinary fixture ".repeat(16);
// Fixed compressed bytes allow Node versions without a zstd encoder to run this test.
const zstd = Buffer.from("KLUv/WAQAMUAAIhvcmRpbmFyeSBmaXh0dXJlIAEA+UTNJQ==", "base64");
const representations = new Map([
  ["gzip", gzipSync(text)],
  ["zstd", zstd],
  ["zstd, gzip", gzipSync(zstd)],
  ["gzip, zstd", Buffer.from("KLUv/SAoQQEAH4sIAAAAAAAAA8svSsnMSyyqVEjLrCgpLUpVyB/ZAgD5zStoEAEAAA==", "base64")],
  ["fixture, gzip", gzipSync(text)],
  ["gzip, fixture", gzipSync(text)],
]);
let releaseTail: (() => void) | undefined;
const origin = createServer((req, res) => {
  const coding = decodeURIComponent(req.url!.slice(1));
  if (coding === "stream") {
    res.setHeader("content-encoding", "gzip");
    res.write(gzipSync("first"));
    releaseTail = () => res.end(gzipSync("second"));
    return;
  }
  const partial = coding === "partial" || coding === "opaque-partial";
  const bytes = coding === "invalid" ? Buffer.from("ordinary fixture") : representations.get(coding) ?? gzipSync(text);
  const digest = "sha-256=:" + createHash("sha256").update(bytes).digest("base64") + ":";
  res.writeHead(partial ? 206 : 200, {
    "content-encoding": coding === "opaque-partial" ? "fixture" : representations.has(coding) ? coding : "gzip",
    "content-length": bytes.length,
    "accept-ranges": "bytes",
    ...(partial ? { "content-range": `bytes 0-${bytes.length - 1}/${bytes.length * 2}` } : {}),
    "content-digest": digest,
    "repr-digest": digest,
    etag: coding === "weak" ? 'W/"fixture"' : '"origin-bytes"',
    ...(coding === "invalid" ? { "set-cookie": "fixture=1", "cache-control": "public, max-age=90" } : {}),
  });
  res.end(bytes);
});
let upstream: string;
let downstream: string;
let service: ServeResult;
const store = new MemoryKVStore({ cleanupIntervalMs: 0 });

beforeAll(async () => {
  await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
  upstream = "http://127.0.0.1:" + (origin.address() as AddressInfo).port;
  const app = createApp();
  app.get("/merge/:coding", (req, reply) => {
    reply.header("x-route", "fixture");
    return fetch(upstream + "/" + encodeURIComponent(req.params.coding));
  });
  app.get("/direct/:coding", (req) => fetch(upstream + "/" + encodeURIComponent(req.params.coding)));
  app.get("/edit/:mode", async (req) => {
    const response = await app.inject({ url: "/merge/gzip" });
    if (req.params.mode === "clone") return response.clone();
    if (req.params.mode === "remove") response.headers.delete("content-encoding");
    else response.headers.set("content-encoding", req.params.mode);
    return response;
  });
  const cache = createResponseCache({ store });
  app.get("/cache", () => cache.cached(new Request("http://fixture.test/item"), () => fetch(upstream + "/gzip")));
  service = await serve(app, { port: 0, host: "127.0.0.1", onReady({ port }) {
    downstream = "http://127.0.0.1:" + port;
  } });
});

afterAll(async () => {
  releaseTail?.();
  await service?.close();
  origin.closeAllConnections();
  await new Promise<void>((resolve) => origin.close(() => resolve()));
  store.destroy();
});

function readWire(path: string) {
  return new Promise<{ status?: number; body: Buffer; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
    get(downstream + path, (res) => {
      const parts: Buffer[] = [];
      res.on("data", chunk => parts.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    }).on("error", reject);
  });
}

it.each([...representations])("forwards the bytes and coding exposed by this runtime for %s", async (coding, encoded) => {
  const path = "/" + encodeURIComponent(coding);
  const reference = Buffer.from(await (await fetch(upstream + path)).arrayBuffer());
  const wire = await readWire("/merge" + path);
  expect(wire.body).toEqual(reference);
  if (reference.equals(encoded)) {
    expect(wire.headers["content-encoding"]).toBe(coding);
    expect(wire.headers["content-length"]).toBe(String(encoded.length));
    expect(wire.headers.etag).toBe('"origin-bytes"');
    expect(wire.headers["content-digest"]).toBe(wire.headers["repr-digest"]);
    expect(wire.headers["content-digest"]).toBeDefined();
  } else {
    expect(reference.toString()).toBe(text);
    expect(wire.headers["content-encoding"]).toBeUndefined();
    expect(wire.headers["content-length"]).toBeUndefined();
    for (const key of ["etag", "content-digest", "repr-digest", "accept-ranges"]) {
      expect(wire.headers[key]).toBeUndefined();
    }
  }
});

it.each(["remove", "identity", "GZIP", "clone"])("keeps merged bytes correctly framed after %s", async mode => {
  const wire = await readWire("/edit/" + mode);
  expect(wire.body.toString()).toBe(text);
  expect(wire.headers["content-length"]).toBeUndefined();
  expect(wire.headers["content-encoding"]).toBeUndefined();
});

it("caches and replays the delivered representation", async () => {
  for (const state of ["MISS", "HIT"]) {
    const wire = await readWire("/cache");
    expect(wire.headers["x-cache"]).toBe(state);
    expect(wire.headers["content-encoding"]).toBeUndefined();
    expect(wire.headers["content-length"]).toBeUndefined();
    for (const key of ["etag", "content-digest", "repr-digest", "accept-ranges"]) {
      expect(wire.headers[key]).toBeUndefined();
    }
    expect(wire.body.toString()).toBe(text);
  }
});

it("keeps CORS and representation headers consistent on the router's rebuilt response", async () => {
  const router = createEdgeRouter({ routes: [{ origin: "https://fixture.example", pattern: "/item", methods: ["GET"] }],
    cors: { origin: "*" } });
  const nativeFetch = globalThis.fetch;
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(() => nativeFetch(upstream + "/gzip"));
  try {
    const res = await router.fetch(new Request("https://app.example/item", { headers: { origin: "https://site.example" } }));
    expect(res.headers.has("access-control-allow-origin")).toBe(true);
    expect(res.headers.has("content-length")).toBe(false);
    expect(res.headers.has("content-encoding")).toBe(false);
    expect(await res.text()).toBe(text);
  } finally {
    transport.mockRestore();
  }
});

it("delivers a decoded chunk before the origin ends its stream", async () => {
  try {
    const response = await fetch(downstream + "/merge/stream", { signal: AbortSignal.timeout(4000) });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
    releaseTail!();
    releaseTail = undefined;
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("second");
    expect((await reader.read()).done).toBe(true);
  } finally {
    releaseTail?.();
    releaseTail = undefined;
  }
});

it("preserves a weak validator on decoded content", async () => {
  const wire = await readWire("/direct/weak");
  expect(wire.body.toString()).toBe(text);
  expect(wire.headers.etag).toBe('W/"fixture"');
});

it.each(["direct", "merge"])("rejects a decoded partial response through %s", async path => {
  const wire = await readWire("/" + path + "/partial");
  expect(wire.status).toBe(502);
  expect(wire.headers["cache-control"]).toBe("no-store");
  expect(wire.headers["content-range"]).toBeUndefined();
  expect(wire.headers["accept-ranges"]).toBeUndefined();
  expect(wire.body.toString()).toBe("Bad Gateway");
});

it("forwards unchanged range coordinates for untouched bytes", async () => {
  const bytes = gzipSync(text);
  const wire = await readWire("/merge/opaque-partial");
  expect(wire.status).toBe(206);
  expect(wire.headers["content-range"]).toBe(`bytes 0-${bytes.length - 1}/${bytes.length * 2}`);
  expect(wire.headers["accept-ranges"]).toBe("bytes");
  expect(wire.body).toEqual(bytes);
});

it("uses independent error headers if decoding fails before the first write", async () => {
  const wire = await readWire("/direct/invalid");
  expect(wire.status).toBe(500);
  expect(wire.body.toString()).toBe("Internal Server Error");
  for (const key of ["content-encoding", "content-digest", "repr-digest", "etag", "cache-control", "set-cookie"]) {
    expect(wire.headers[key]).toBeUndefined();
  }
});

it("refuses decoded ranges even when 206 is configured as cacheable", async () => {
  const rangeStore = new MemoryKVStore({ cleanupIntervalMs: 0 });
  try {
    const cache = createResponseCache({ store: rangeStore, statusCodes: [200, 206] });
    const response = await cache.cached(new Request("http://fixture.test/range"), () => fetch(upstream + "/partial"));
    expect(response.status).toBe(502);
    expect(response.headers.has("content-range")).toBe(false);
    expect(await rangeStore.keys()).toEqual([]);
  } finally {
    rangeStore.destroy();
  }
});
