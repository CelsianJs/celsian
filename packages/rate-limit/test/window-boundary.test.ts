// @celsian/rate-limit -- the window ends exactly at resetAt (M08)
//
// A window opened at t covers [t, t + window). At t + window the counter is a
// fresh window, not one more hit in the old one.

import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRateLimitStore } from "../src/index.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("MemoryRateLimitStore window boundary", () => {
  it("one millisecond before resetAt still counts in the old window", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const store = new MemoryRateLimitStore();
    const first = await store.increment("k", 1000);
    expect(first).toEqual({ count: 1, resetAt: 1_001_000 });
    vi.setSystemTime(1_000_999);
    expect(await store.increment("k", 1000)).toEqual({ count: 2, resetAt: 1_001_000 });
  });

  it("at exactly resetAt a new window starts", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const store = new MemoryRateLimitStore();
    await store.increment("k", 1000);
    await store.increment("k", 1000);
    vi.setSystemTime(1_001_000);
    expect(await store.increment("k", 1000)).toEqual({ count: 1, resetAt: 1_002_000 });
  });
});
