// @celsian/queue-redis, client-ownership and error-handling unit tests
//
// There is deliberately NO in-memory fake of Redis here any more. The previous
// fake hand-reimplemented the Lua scripts in JavaScript, so the real Lua in
// src/index.ts was executed by nothing and the fake happily "passed" while the
// shipped promoteDelayed was non-atomic. All queue behaviour is now verified
// against a real Redis in redis-queue.test.ts; this file only covers wiring
// that involves no Redis commands at all.

import { describe, expect, it, vi } from "vitest";
import { RedisQueue } from "../src/index.js";

/** Captures instances created via `new Redis(...)` so we can inspect their listeners. */
const ownedInstances: Array<{
  on: ReturnType<typeof vi.fn>;
  status: string;
  url: string;
  options: { lazyConnect?: boolean };
}> = [];

vi.mock("ioredis", () => {
  return {
    default: class {
      constructor(url: string, options: { lazyConnect?: boolean }) {
        const stub = { on: vi.fn(), status: "wait", url, options };
        ownedInstances.push(stub);
        // biome-ignore lint/correctness/noConstructorReturn: test double returns the stub
        return stub as unknown as object;
      }
    },
  };
});

describe("RedisQueue client ownership", () => {
  it("constructs the Redis client with the configured URL and lazy connection", () => {
    const url = "redis://127.0.0.1:19379";
    new RedisQueue({ url });
    expect(ownedInstances.at(-1)).toMatchObject({ url, options: { lazyConnect: true } });
  });

  it("uses the configured prefix for Redis calls", async () => {
    const llen = vi.fn(async () => 2);
    const zcard = vi.fn(async () => 1);
    const queue = new RedisQueue({ client: { status: "ready", llen, zcard } as never, prefix: "custom:queue" });
    expect(await queue.size()).toBe(3);
    expect(llen).toHaveBeenCalledExactlyOnceWith("custom:queue:pending");
    expect(zcard).toHaveBeenCalledExactlyOnceWith("custom:queue:delayed");
  });

  it("does NOT attach an 'error' listener to a caller-owned client", () => {
    const external = { on: vi.fn(), status: "ready" };
    new RedisQueue({ client: external as never });
    expect(external.on).not.toHaveBeenCalledWith("error", expect.any(Function));
  });

  it("attaches an 'error' listener to an owned client and routes errors to onError", () => {
    ownedInstances.length = 0;
    const onError = vi.fn();
    new RedisQueue({ url: "redis://localhost:6379", onError });

    expect(ownedInstances).toHaveLength(1);
    const errCall = ownedInstances[0]?.on.mock.calls.find((c) => c[0] === "error");
    expect(errCall).toBeDefined();

    // Invoking the registered handler (as ioredis would on a connection error)
    // must be handled gracefully, it routes to onError, never throwing.
    const handler = errCall?.[1] as (e: Error) => void;
    expect(() => handler(new Error("ECONNREFUSED"))).not.toThrow();
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it("falls back to console.error when no onError is supplied", () => {
    ownedInstances.length = 0;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    new RedisQueue({ url: "redis://localhost:6379" });

    const handler = ownedInstances[0]?.on.mock.calls.find((c) => c[0] === "error")?.[1] as (e: Error) => void;
    handler(new Error("ECONNREFUSED"));

    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[celsian:queue-redis]"), "ECONNREFUSED");
    consoleError.mockRestore();
  });
});

describe("RedisQueue: entries it deletes are reported", () => {
  it("reports an unparseable dead letter it drops while re-driving", async () => {
    const raws = ["{not json"];
    const external = {
      on: vi.fn(),
      status: "ready",
      lindex: vi.fn(async () => raws[0] ?? null),
      lrem: vi.fn(async () => (raws.shift() === undefined ? 0 : 1)),
      eval: vi.fn(async () => 1),
    };
    const onError = vi.fn();
    const queue = new RedisQueue({ client: external as never, onError });

    expect(await queue.redriveDeadLetters()).toBe(0);
    expect(external.eval).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect((onError.mock.calls[0][0] as Error).message).toBe(
      "queue-redis dropped an unparseable dead-letter entry: {not json",
    );
  });

  it("executes nack() and redriveDeadLetters() via atomic Lua eval rather than separate remove + push calls", async () => {
    const rawMsg = JSON.stringify({
      id: "job-1",
      taskName: "send-email",
      payload: { to: "a@example.com" },
      attempt: 1,
      maxRetries: 3,
      createdAt: 1000,
      availableAt: 1000,
    });
    const leased = `lease-tok-1|${rawMsg}`;
    const deadEntry = JSON.stringify({
      message: JSON.parse(rawMsg),
      error: "boom",
      failedAt: 2000,
    });
    let deadRemaining: string | null = deadEntry;
    const external = {
      on: vi.fn(),
      status: "ready",
      lrange: vi.fn(async () => [leased]),
      lindex: vi.fn(async () => deadRemaining),
      lrem: vi.fn(),
      lpush: vi.fn(),
      zadd: vi.fn(),
      eval: vi.fn(async (_script: string, _numKeys: number, key1: string) => {
        if (key1 === "atomic:q:dead") deadRemaining = null;
        return 1;
      }),
    };
    const queue = new RedisQueue({ client: external as never, prefix: "atomic:q" });

    await queue.nack("job-1", 0, "lease-tok-1");
    expect(external.eval).toHaveBeenCalledTimes(1);
    expect(external.lrem).not.toHaveBeenCalled();
    expect(external.lpush).not.toHaveBeenCalled();
    expect(external.zadd).not.toHaveBeenCalled();

    const moved = await queue.redriveDeadLetters();
    expect(moved).toBe(1);
    expect(external.eval).toHaveBeenCalledTimes(2);
    expect(external.lrem).not.toHaveBeenCalled();
    expect(external.lpush).not.toHaveBeenCalled();
  });
});
