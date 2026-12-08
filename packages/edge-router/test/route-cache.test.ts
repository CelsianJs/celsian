// @celsian/edge-router -- the route-match cache never holds more than MAX_CACHE_SIZE entries

import { describe, expect, it } from "vitest";
import { MAX_CACHE_SIZE, RouteCache } from "../src/router.js";

describe("RouteCache", () => {
  it("holds exactly MAX_CACHE_SIZE entries, evicting the oldest on the next insert", () => {
    const cache = new RouteCache<string, number>();
    for (let i = 0; i < MAX_CACHE_SIZE; i++) cache.set(`k${i}`, i);
    expect(cache.size).toBe(MAX_CACHE_SIZE);
    expect(cache.get("k0")).toBe(0);

    cache.set("one-more", -1);

    expect(cache.size).toBe(MAX_CACHE_SIZE);
    expect(cache.get("k0")).toBeUndefined();
    expect(cache.get("k1")).toBe(1);
    expect(cache.get("one-more")).toBe(-1);
  });

  it("updating a key does not evict anything", () => {
    const cache = new RouteCache<string, number>();
    for (let i = 0; i < MAX_CACHE_SIZE; i++) cache.set(`k${i}`, i);
    cache.set("k0", 100);
    expect(cache.size).toBe(MAX_CACHE_SIZE);
    expect(cache.get("k0")).toBe(100);
    expect(cache.get("k1")).toBe(1);
  });
});
