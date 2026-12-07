// @celsian/cache -- an entry is gone at exactly its expiry time (M14)
//
// set(key, value, ttl) at t keeps the value for [t, t + ttl). At t + ttl the
// key reads as missing.

import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryKVStore } from "../src/store.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("MemoryKVStore expiry boundary", () => {
  it("one millisecond before expiry the value is still there", async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const store = new MemoryKVStore({ cleanupIntervalMs: 0 });
    await store.set("k", "v", 1000);
    vi.setSystemTime(5_000_999);
    expect(await store.has("k")).toBe(true);
    expect(await store.get("k")).toBe("v");
  });

  it("at exactly the expiry time the key is missing", async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const store = new MemoryKVStore({ cleanupIntervalMs: 0 });
    await store.set("k", "v", 1000);
    vi.setSystemTime(5_001_000);
    expect(await store.has("k")).toBe(false);
    expect(await store.get("k")).toBeUndefined();
  });
});
