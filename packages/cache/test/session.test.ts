// @celsian/cache -- Session tests

import { describe, expect, it, vi } from "vitest";
import { createSessionManager } from "../src/session.js";
import { MemoryKVStore } from "../src/store.js";

describe("Session Manager", () => {
  function makeManager(opts?: { ttlMs?: number }) {
    const store = new MemoryKVStore({ cleanupIntervalMs: 0 });
    const manager = createSessionManager({ store, ...opts });
    return { store, manager };
  }

  it("creates a new session", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    expect(session.id).toBeTruthy();
    expect(session.id.length).toBeGreaterThan(20);
  });

  it("stores and retrieves session data", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    session.set("user", { name: "Alice" });
    session.set("role", "admin");
    await session.save();

    const loaded = await manager.load(session.id);
    expect(loaded).toBeDefined();
    expect(loaded?.get("user")).toEqual({ name: "Alice" });
    expect(loaded?.get("role")).toBe("admin");
  });

  it("all() returns a copy of session data", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    session.set("a", 1);
    session.set("b", 2);
    await session.save();

    const loaded = await manager.load(session.id);
    if (!loaded) throw new Error("the session that was just saved did not load back");
    const data = loaded.all();
    expect(data).toEqual({ a: 1, b: 2 });

    // Modifying the returned object doesn't affect the session
    data.c = 3;
    expect(loaded.get("c")).toBeUndefined();
  });

  it("delete removes a session key", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    session.set("temp", "value");
    session.delete("temp");
    await session.save();

    const loaded = await manager.load(session.id);
    expect(loaded?.get("temp")).toBeUndefined();
  });

  it("destroy removes the session from store", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    session.set("data", "important");
    await session.save();

    await session.destroy();

    const loaded = await manager.load(session.id);
    expect(loaded).toBeUndefined();
  });

  it("regenerate creates a new session ID", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    session.set("user", "Alice");
    await session.save();

    const oldId = session.id;
    const newSession = await session.regenerate();

    expect(newSession.id).not.toBe(oldId);
    expect(newSession.get("user")).toBe("Alice");

    // Old session should be destroyed
    const oldLoaded = await manager.load(oldId);
    expect(oldLoaded).toBeUndefined();

    // New session should exist
    const newLoaded = await manager.load(newSession.id);
    expect(newLoaded).toBeDefined();
    expect(newLoaded?.get("user")).toBe("Alice");
  });

  it("load returns undefined for nonexistent sessions", async () => {
    const { manager } = makeManager();
    const loaded = await manager.load("nonexistent");
    expect(loaded).toBeUndefined();
  });

  it("respects session TTL", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = makeManager({ ttlMs: 100 });

      const session = await manager.create();
      session.set("data", "temp");
      await session.save();

      // Within TTL
      let loaded = await manager.load(session.id);
      expect(loaded).toBeDefined();

      // After TTL
      vi.advanceTimersByTime(101);
      loaded = await manager.load(session.id);
      expect(loaded).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fromRequest loads session from cookie", async () => {
    const { manager } = makeManager();

    // Create a session first
    const session = await manager.create();
    session.set("user", "Bob");
    await session.save();

    // Simulate a request with the session cookie
    const request = new Request("http://localhost/profile", {
      headers: { cookie: `sid=${session.id}; other=value` },
    });

    const loaded = await manager.fromRequest(request);
    expect(loaded.id).toBe(session.id);
    expect(loaded.get("user")).toBe("Bob");
  });

  it("fromRequest creates new session when no cookie", async () => {
    const { manager } = makeManager();

    const request = new Request("http://localhost/profile");
    const session = await manager.fromRequest(request);

    expect(session.id).toBeTruthy();
    expect(session.all()).toEqual({});
  });

  it("fromRequest loads the first same-name cookie in header order", async () => {
    const { manager } = makeManager();
    const pathSession = await manager.create({ theme: "blue" });
    const rootSession = await manager.create({ theme: "green" });
    const request = new Request("http://localhost/settings/profile", {
      headers: { cookie: `sid=${pathSession.id}; layout=wide; sid=${rootSession.id}` },
    });

    const loaded = await manager.fromRequest(request);
    expect(loaded.id).toBe(pathSession.id);
    expect(loaded.get("theme")).toBe("blue");
  });

  it("fromRequest creates new session when cookie is invalid", async () => {
    const { manager } = makeManager();

    const request = new Request("http://localhost/profile", {
      headers: { cookie: "sid=invalid-session-id" },
    });

    const session = await manager.fromRequest(request);
    expect(session.id).not.toBe("invalid-session-id");
  });

  it("cookie generates a Set-Cookie header", () => {
    const { manager } = makeManager();

    const cookie = manager.cookie("abc123");
    expect(cookie).toContain("sid=abc123");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=");
  });

  it("cookie respects options", () => {
    const { manager } = makeManager();

    const cookie = manager.cookie("abc", {
      secure: true,
      sameSite: "Strict",
      httpOnly: false,
    });

    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).not.toContain("HttpOnly");
  });

  it("encodes a session id with cookie-injection characters in the cookie value", () => {
    // A malicious/custom generateId returning attribute-injection chars must
    // not break out of the cookie value.
    const { store } = makeManager();
    const manager = createSessionManager({
      store,
      generateId: () => "evil; Domain=attacker.com",
    });

    const cookie = manager.cookie("evil; Domain=attacker.com");

    // The raw `;` must not appear inside the value as an injected attribute.
    expect(cookie).not.toContain("evil; Domain=attacker.com");
    // Only our own attributes are present after the (single) value segment.
    expect(cookie.toLowerCase()).not.toContain("domain=attacker.com");
    // Value is percent-encoded.
    expect(cookie).toContain(`sid=${encodeURIComponent("evil; Domain=attacker.com")}`);
  });

  it("refuses SameSite=None without Secure, which browsers would drop", () => {
    const { manager } = makeManager();
    expect(manager.cookie("abc", { sameSite: "None" })).toContain("SameSite=None; Secure");
    expect(() => manager.cookie("abc", { sameSite: "None", secure: false })).toThrow(/SameSite=None/);
  });

  it("reads the id back from a header with other cookies and spaces around it", async () => {
    const { manager } = makeManager();
    const session = await manager.create();
    session.set("user", "Ada");
    await session.save();
    const request = new Request("http://localhost/", { headers: { cookie: `a=1;  sid=${session.id} ; b=2` } });
    expect((await manager.fromRequest(request)).id).toBe(session.id);
  });

  it("rejects an empty session id", () => {
    const { manager } = makeManager();
    expect(() => manager.cookie("")).toThrow();
  });

  it("does not encode a normal hex session id", async () => {
    const { manager } = makeManager();
    const session = await manager.create();
    const cookie = manager.cookie(session.id);
    expect(cookie).toContain(`sid=${session.id}`);
  });

  it("destroy by ID removes session", async () => {
    const { manager } = makeManager();

    const session = await manager.create();
    await session.save();

    await manager.destroy(session.id);

    const loaded = await manager.load(session.id);
    expect(loaded).toBeUndefined();
  });
});
