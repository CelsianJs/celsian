// @celsian/core -- router matching rules the exact-path fast path cannot cover
//
// A path made only of static segments is answered from a map before the radix
// tree is walked, so tests that use such paths never exercise the tree's
// priority and backtracking rules. Each case below needs the tree walk.

import { describe, expect, it } from "vitest";
import { Router } from "../src/router.js";
import type { RouteHandler } from "../src/types.js";

const noop = (() => undefined) as unknown as RouteHandler;

describe("Router tree walk", () => {
  it("prefers a static segment over a param at the same position", () => {
    const router = new Router();
    router.addRoute("GET", "/users/:id/:tab", noop);
    router.addRoute("GET", "/users/me/:tab", noop);

    const match = router.match("GET", "/users/me/posts");
    expect(match?.route.url).toBe("/users/me/:tab");
    expect(match?.params).toEqual({ tab: "posts" });
  });

  it("drops params captured on a branch it backtracks out of", () => {
    const router = new Router();
    router.addRoute("GET", "/files/:name/meta", noop);
    router.addRoute("GET", "/files/*path", noop);

    // `:name` captures "a", then "b" is not "meta", so the walk backs out
    // and the wildcard matches. The abandoned capture must not leak.
    const match = router.match("GET", "/files/a/b");
    expect(match?.route.url).toBe("/files/*path");
    expect(match?.params).toEqual({ path: "a/b" });
    expect(match?.rawParams).toEqual({ path: "a/b" });
  });

  it("does not let a wildcard for another method hide a shallower wildcard", () => {
    const router = new Router();
    router.addRoute("GET", "/static/*path", noop);
    router.addRoute("POST", "/static/upload/*path", noop);

    const get = router.match("GET", "/static/upload/x.png");
    expect(get?.route.url).toBe("/static/*path");
    expect(get?.params).toEqual({ path: "upload/x.png" });

    expect(router.match("POST", "/static/upload/x.png")?.route.url).toBe("/static/upload/*path");
  });

  it("rejects empty segments, so a param never matches an empty string", () => {
    const router = new Router();
    router.addRoute("GET", "/users/:id", noop);
    router.addRoute("GET", "/:section/admin", noop);

    expect(router.match("GET", "/users//")).toBeNull();
    expect(router.match("GET", "//admin")).toBeNull();
    expect(router.match("GET", "/users/1")?.params).toEqual({ id: "1" });
  });
});
