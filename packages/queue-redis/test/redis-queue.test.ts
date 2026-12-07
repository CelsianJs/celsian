// @celsian/queue-redis, integration tests against a REAL Redis server.
//
// These are the only tests that execute the Lua in src/index.ts. They must not
// be allowed to skip silently: in CI a missing Redis is a hard failure, because
// a permanently-skipped suite is how the non-atomic promoteDelayed bug survived.
// Locally they fall back to redis://127.0.0.1:6379 and skip with a loud notice.

import Redis from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type QueueMessage, RedisQueue, type RedisQueueOptions } from "../src/index.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const IN_CI = Boolean(process.env.CI);

async function probeRedis(url: string): Promise<boolean> {
  const client = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 2000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  client.on("error", () => {
    /* handled by the try/catch below */
  });
  try {
    await client.connect();
    await client.ping();
    return true;
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}

const reachable = await probeRedis(REDIS_URL);

if (!reachable && !IN_CI) {
  console.warn(
    `[celsian:queue-redis] SKIPPING Redis integration tests: no server at ${REDIS_URL}. ` +
      "The Lua scripts are NOT covered by this run. Start one with: docker run --rm -p 6379:6379 redis:7-alpine",
  );
}

if (!reachable && IN_CI) {
  describe("RedisQueue integration", () => {
    it("requires a reachable Redis in CI", () => {
      throw new Error(
        `No Redis at ${REDIS_URL}. The queue-redis Lua scripts are executed by nothing without it, ` +
          "so CI must provide a Redis service container rather than skipping these tests.",
      );
    });
  });
}

const describeRedis = reachable ? describe : describe.skip;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The ioredis commands RedisQueue sends. */
const QUEUE_COMMANDS = new Set([
  "eval",
  "lpush",
  "rpush",
  "rpop",
  "lrem",
  "lrange",
  "lindex",
  "llen",
  "zadd",
  "zcard",
  "hset",
  "hdel",
  "ltrim",
  "del",
]);

/**
 * A real Redis client whose N-th queue command, counted from failCall(N),
 * rejects as a dropped connection would. failCall(0) disarms it.
 */
function flakyClient(): { client: Redis; failCall: (n: number) => void } {
  const real = new Redis(REDIS_URL);
  let failAt = 0;
  let calls = 0;
  const client = new Proxy(real, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      if (typeof key !== "string" || !QUEUE_COMMANDS.has(key)) return value.bind(target);
      return async (...args: unknown[]) => {
        if (failAt > 0 && ++calls === failAt) throw new Error("simulated connection reset");
        return Reflect.apply(value, target, args);
      };
    },
  });
  return {
    client,
    failCall(n: number) {
      failAt = n;
      calls = 0;
    },
  };
}

let prefixCounter = 0;

describeRedis("RedisQueue (real Redis)", () => {
  let prefix: string;
  let queues: RedisQueue[];

  const makeQueue = (options: Pick<RedisQueueOptions, "maxDeadLetters" | "visibilityTimeout"> = {}): RedisQueue => {
    const q = new RedisQueue({ url: REDIS_URL, prefix, ...options });
    queues.push(q);
    return q;
  };

  const message = (id: string, overrides: Partial<QueueMessage> = {}): QueueMessage => ({
    id,
    taskName: "test-task",
    input: {},
    attempt: 0,
    maxRetries: 3,
    createdAt: Date.now(),
    availableAt: Date.now(),
    deliveries: 0,
    failures: [],
    ...overrides,
  });

  beforeEach(async () => {
    prefixCounter++;
    prefix = `celsian:test:${process.pid}:${prefixCounter}`;
    queues = [];
  });

  afterEach(async () => {
    if (queues.length > 0) {
      await queues[0]?.flush();
      await Promise.all(queues.map((q) => q.close()));
    }
  });

  describe("basics", () => {
    it("pushes and pops a message", async () => {
      const queue = makeQueue();
      await queue.push(message("msg-1", { input: { foo: "bar" } }));

      const msg = await queue.pop();
      expect(msg?.id).toBe("msg-1");
      expect(msg?.taskName).toBe("test-task");
      expect(msg?.input).toEqual({ foo: "bar" });
      expect(msg?.leaseToken).toBeTruthy();
    });

    it("returns null when the queue is empty", async () => {
      expect(await makeQueue().pop()).toBeNull();
    });

    it("acks a message so it is not redelivered", async () => {
      const queue = makeQueue();
      await queue.push(message("msg-2", { maxRetries: 0 }));

      const msg = await queue.pop();
      await queue.ack(msg?.id as string, msg?.leaseToken);

      expect(await queue.pop()).toBeNull();
      expect(await queue.inFlightSize()).toBe(0);
    });

    it("nacks and re-queues a message with an incremented attempt", async () => {
      const queue = makeQueue();
      await queue.push(message("msg-3"));

      const msg = await queue.pop();
      expect(msg?.attempt).toBe(0);
      await queue.nack(msg?.id as string, 0, msg?.leaseToken);

      const retried = await queue.pop();
      expect(retried?.id).toBe("msg-3");
      expect(retried?.attempt).toBe(1);
    });

    it.each([
      [1, 0],
      [2, 0],
      [3, 0],
      [1, 1000],
      [2, 1000],
      [3, 1000],
    ])("a nack whose Redis command %i fails (delay %i) loses nothing", async (failAt, delay) => {
      makeQueue(); // flushed and closed by afterEach
      const flaky = flakyClient();
      const queue = new RedisQueue({ client: flaky.client, prefix, visibilityTimeout: 100 });
      await queue.push(message("nack-fault"));
      const job = await queue.pop();
      expect(job?.id).toBe("nack-fault");

      flaky.failCall(failAt);
      await queue.nack("nack-fault", delay, job?.leaseToken).catch(() => undefined);
      flaky.failCall(0);

      // A failed nack leaves the delivery in flight under its lease, and the
      // reaper hands it out again once the lease expires.
      await sleep(150);
      await queue.reap();
      expect(await queue.inFlightSize()).toBe(0);
      expect(await queue.size()).toBe(1);
      await flaky.client.quit();
    });

    it("records failure history across nacks", async () => {
      const queue = makeQueue();
      await queue.push(message("msg-hist"));

      const first = await queue.pop();
      await queue.nack(first?.id as string, 0, first?.leaseToken, {
        attempt: 0,
        error: "first boom",
        failedAt: Date.now(),
      });

      const second = await queue.pop();
      expect(second?.failures).toHaveLength(1);
      expect(second?.failures?.[0]?.error).toBe("first boom");
    });

    it("reports size including delayed messages", async () => {
      const queue = makeQueue();
      expect(await queue.size()).toBe(0);
      await queue.push(message("s1"));
      await queue.push(message("s2", { availableAt: Date.now() + 60_000 }));
      expect(await queue.size()).toBe(2);
    });

    it("holds delayed messages until they are due", async () => {
      const queue = makeQueue();
      await queue.push(message("msg-delayed", { availableAt: Date.now() + 120 }));

      expect(await queue.pop()).toBeNull();
      await sleep(180);
      expect((await queue.pop())?.id).toBe("msg-delayed");
    });

    it("round-trips payloads that Redis' cjson would corrupt", async () => {
      // The reclaim path deliberately rewrites messages in JavaScript rather
      // than Lua, because cjson cannot tell an empty array from an empty object.
      const queue = makeQueue();
      const input = { emptyArray: [], emptyObject: {}, nested: [1, null, { a: [] }], big: "x".repeat(500) };
      await queue.push(message("fidelity", { input }));

      const popped = await queue.pop();
      await queue.nack(popped?.id as string, 0, popped?.leaseToken);
      const requeued = await queue.pop();

      expect(requeued?.input).toEqual(input);
      expect(Array.isArray((requeued!.input as { emptyArray: unknown }).emptyArray)).toBe(true);
    });
  });

  describe("concurrent delayed-message promotion", () => {
    it("promotes each due message exactly once when many workers promote at the same time", async () => {
      // Regression: promoteDelayed used ioredis pipeline(), which BATCHES but
      // does not make anything atomic. Every worker that read the same
      // zrangebyscore window LPUSHed the same messages, so each concurrent
      // promoter duplicated every delayed retry.
      const producer = makeQueue();
      const total = 50;
      for (let i = 0; i < total; i++) {
        await producer.push(message(`delayed-${i}`, { availableAt: Date.now() + 60 }));
      }
      await sleep(120);

      const workers = Array.from({ length: 8 }, () => makeQueue());
      const seen: string[] = [];
      for (let round = 0; round < total + 5; round++) {
        const popped = await Promise.all(workers.map((w) => w.pop()));
        const ids = popped.filter((m): m is QueueMessage => m !== null).map((m) => m.id);
        seen.push(...ids);
        if (ids.length === 0) break;
      }

      expect(seen).toHaveLength(total);
      expect(new Set(seen).size).toBe(total);
      expect(await producer.size()).toBe(0);
    });

    it("neither loses nor duplicates messages pushed while promotion is running", async () => {
      // Regression: zremrangebyscore(0, now) deleted by SCORE RANGE rather than
      // by the members actually read, so a due message pushed while the
      // (non-atomic) pipeline was in flight was silently deleted and never
      // promoted. Sustaining the race for hundreds of interleaved operations is
      // what makes that window reachable.
      const producer = makeQueue();
      const workers = Array.from({ length: 6 }, () => makeQueue());
      const preloaded = 200;
      const late = 100;
      const total = preloaded + late;
      const seen: string[] = [];

      // A large batch already due in the delayed set, so every concurrent
      // promoter reads an overlapping ready set. A future availableAt is what
      // routes a message through the delayed set at all.
      for (let i = 0; i < preloaded; i++) {
        await producer.push(message(`race-pre-${i}`, { availableAt: Date.now() + 40 }));
      }
      await sleep(60);

      // These land in the delayed set and fall due while promotion is running,
      // i.e. inside the score window the old implementation deleted blindly.
      const pushing = (async () => {
        for (let i = 0; i < late; i++) {
          await producer.push(message(`race-late-${i}`, { availableAt: Date.now() + 2 }));
        }
      })();
      const popping = Promise.all(
        workers.map(async (w) => {
          for (let i = 0; i < total; i++) {
            const msg = await w.pop();
            if (msg) seen.push(msg.id);
          }
        }),
      );
      await Promise.all([pushing, popping]);

      // Drain whatever the racing workers did not take.
      for (let i = 0; i < total + 10; i++) {
        const msg = await producer.pop();
        if (!msg) break;
        seen.push(msg.id);
      }

      // Nothing vanished...
      expect(new Set(seen).size).toBe(total);
      // ...and nothing was promoted twice.
      expect(seen).toHaveLength(total);
      expect(await producer.size()).toBe(0);
    });

    it("hands a given message to exactly one of many concurrent workers", async () => {
      const producer = makeQueue();
      const total = 100;
      for (let i = 0; i < total; i++) {
        await producer.push(message(`c-${i}`));
      }

      const workers = Array.from({ length: 6 }, () => makeQueue());
      const seen: string[] = [];
      for (let round = 0; round < total; round++) {
        const popped = await Promise.all(workers.map((w) => w.pop()));
        const ids = popped.filter((m): m is QueueMessage => m !== null).map((m) => m.id);
        seen.push(...ids);
        if (ids.length === 0) break;
      }

      expect(seen).toHaveLength(total);
      expect(new Set(seen).size).toBe(total);
    });
  });

  describe("lease tokens and heartbeats", () => {
    it("redelivers an abandoned message under a new lease token", async () => {
      const queue = makeQueue({ visibilityTimeout: 100 });
      await queue.push(message("lease-1"));

      const first = await queue.pop();
      await sleep(160);
      const second = await queue.pop();

      expect(second?.id).toBe("lease-1");
      expect(second?.leaseToken).not.toBe(first?.leaseToken);
      expect(second?.attempt).toBe(1);
      expect(second?.failures?.[0]?.error).toContain("Lease expired");
    });

    it("a stale lease cannot ack away the delivery another worker now owns", async () => {
      // Regression: reclaim reused the same job id and the processing entry was
      // the identical payload, so worker A's ack deleted worker B's in-flight
      // entry and B's completion silently vanished.
      const queue = makeQueue({ visibilityTimeout: 100 });
      await queue.push(message("overlap-1"));

      const workerA = await queue.pop();
      await sleep(160);
      const workerB = await queue.pop();
      expect(workerB?.id).toBe(workerA?.id);
      expect(await queue.inFlightSize()).toBe(1);

      await queue.ack("overlap-1", workerA?.leaseToken);
      expect(await queue.inFlightSize()).toBe(1);

      await queue.ack("overlap-1", workerB?.leaseToken);
      expect(await queue.inFlightSize()).toBe(0);
    });

    it("a stale lease cannot nack the delivery another worker now owns", async () => {
      const queue = makeQueue({ visibilityTimeout: 100 });
      await queue.push(message("overlap-2"));

      const workerA = await queue.pop();
      await sleep(160);
      const workerB = await queue.pop();

      await queue.nack("overlap-2", 0, workerA?.leaseToken);
      expect(await queue.inFlightSize()).toBe(1);
      expect(await queue.size()).toBe(0);

      await queue.nack("overlap-2", 0, workerB?.leaseToken);
      expect(await queue.size()).toBe(1);
    });

    it("extend() holds a lease past the visibility timeout and rejects a stale token", async () => {
      const queue = makeQueue({ visibilityTimeout: 150 });
      const reaper = makeQueue({ visibilityTimeout: 150 });
      await queue.push(message("heartbeat-1"));

      const msg = await queue.pop();
      const token = msg?.leaseToken as string;

      for (let i = 0; i < 3; i++) {
        await sleep(100);
        expect(await queue.extend("heartbeat-1", token)).toBe(true);
        expect(await reaper.reap()).toBe(0);
      }
      expect(await reaper.pop()).toBeNull();
      expect(await queue.inFlightSize()).toBe(1);

      expect(await queue.extend("heartbeat-1", "not-a-real-token")).toBe(false);
    });

    it("two concurrent reapers reclaim an expired lease exactly once", async () => {
      const owner = makeQueue({ visibilityTimeout: 80 });
      const reaperA = makeQueue({ visibilityTimeout: 80 });
      const reaperB = makeQueue({ visibilityTimeout: 80 });

      await owner.push(message("reclaim-1"));
      await owner.pop();
      await sleep(140);

      const [a, b] = await Promise.all([reaperA.reap(), reaperB.reap()]);
      expect(a + b).toBe(1);
      expect(await owner.size()).toBe(1);

      expect((await owner.pop())?.id).toBe("reclaim-1");
      expect(await owner.pop()).toBeNull();
    });
  });

  describe("destination write recovery", () => {
    let fixture: Redis;

    beforeEach(() => {
      fixture = new Redis(REDIS_URL);
    });

    afterEach(() => {
      fixture.disconnect();
    });

    function key(suffix: string): string {
      return `${prefix}:${suffix}`;
    }

    function deadLetter(job: QueueMessage) {
      return { message: job, error: "failed", failures: [], deadLetteredAt: Date.now() };
    }

    it.each([true, false])("keeps an unacknowledged job when lease cleanup is rejected (token: %s)", async (leased) => {
      const queue = makeQueue();
      await queue.push(message("ack"));
      const job = await queue.pop();
      const token = leased ? job?.leaseToken : undefined;
      const expiry = await fixture.hgetall(key("leases"));
      await fixture.set(key("leases"), "incompatible fixture data");

      await expect(queue.ack("ack", token)).rejects.toThrow("WRONGTYPE");
      expect(await queue.inFlightSize()).toBe(1);

      await fixture.del(key("leases"));
      await fixture.hset(key("leases"), expiry);
      await queue.ack("ack", token);
      expect(await queue.inFlightSize()).toBe(0);
      expect(await queue.pop()).toBeNull();
    });

    it("keeps the oldest job pending when the lease metadata write is rejected", async () => {
      const queue = makeQueue();
      await queue.push(message("first"));
      await queue.push(message("second"));
      await fixture.set(key("leases"), "incompatible fixture data");

      await expect(queue.pop()).rejects.toThrow("WRONGTYPE");
      expect(await queue.size()).toBe(2);
      expect(await queue.inFlightSize()).toBe(0);

      await fixture.del(key("leases"));
      expect(await queue.pop()).toMatchObject({ id: "first", attempt: 0, deliveries: 1 });
      expect(await queue.pop()).toMatchObject({ id: "second", attempt: 0, deliveries: 1 });
      expect(await queue.pop()).toBeNull();
    });

    it.each([
      ["pending", 0],
      ["delayed", 100],
    ])("keeps the same lease when a nack write to %s is rejected", async (destination, delay) => {
      const queue = makeQueue();
      await queue.push(message("retry", { input: { values: [] } }));
      const job = await queue.pop();
      const token = job?.leaseToken;
      expect(token).toBeTruthy();
      await fixture.set(key(destination), "incompatible fixture data");

      await expect(queue.nack("retry", delay, token)).rejects.toThrow("WRONGTYPE");
      expect(await queue.inFlightSize()).toBe(1);
      expect(await queue.extend("retry", token as string)).toBe(true);

      await fixture.del(key(destination));
      const failure = { attempt: 0, error: "failed", failedAt: Date.now() };
      await Promise.all([queue.nack("retry", delay, token, failure), queue.nack("retry", delay, token, failure)]);
      expect(await queue.size()).toBe(1);
      expect(await queue.inFlightSize()).toBe(0);
      if (delay > 0) await sleep(delay + 20);
      expect(await queue.pop()).toMatchObject({
        id: "retry",
        input: { values: [] },
        attempt: 1,
        deliveries: 2,
        failures: [failure],
      });
      expect(await queue.pop()).toBeNull();
    });

    it("keeps a due job scheduled when promotion to pending is rejected", async () => {
      const queue = makeQueue();
      await queue.push(message("scheduled", { availableAt: Date.now() + 100 }));
      await fixture.set(key("pending"), "incompatible fixture data");
      await sleep(120);

      await expect(queue.pop()).rejects.toThrow("WRONGTYPE");
      expect(await fixture.zcard(key("delayed"))).toBe(1);

      await fixture.del(key("pending"));
      expect(await queue.pop()).toMatchObject({ id: "scheduled", attempt: 0, deliveries: 1 });
      expect(await queue.pop()).toBeNull();
    });

    it("keeps the lease until staging succeeds", async () => {
      const queue = makeQueue();
      await queue.push(message("expired"));
      const job = await queue.pop();
      const token = job?.leaseToken as string;
      expect(await queue.extend("expired", token, 0)).toBe(true);
      await fixture.set(key("reclaim"), "incompatible fixture data");

      await expect(queue.reap()).rejects.toThrow("WRONGTYPE");
      expect(await queue.inFlightSize()).toBe(1);
      expect(await queue.extend("expired", token, 0)).toBe(true);

      await fixture.del(key("reclaim"));
      expect(await queue.reap()).toBe(1);
      expect(await queue.pop()).toMatchObject({ id: "expired", attempt: 1, deliveries: 2 });
      expect(await queue.pop()).toBeNull();
    });

    it.each([
      ["pending", 3],
      ["dead", 0],
    ])("keeps an expired job staged when its write to %s is rejected", async (destination, maxRetries) => {
      const queue = makeQueue({ maxDeadLetters: 1 });
      await queue.push(message("expired", { maxRetries }));
      const job = await queue.pop();
      expect(await queue.extend("expired", job?.leaseToken as string, 0)).toBe(true);
      await fixture.set(key(destination), "incompatible fixture data");

      await expect(queue.reap()).rejects.toThrow("WRONGTYPE");
      expect(await queue.inFlightSize()).toBe(0);
      expect(await fixture.llen(key("reclaim"))).toBe(1);

      await fixture.del(key(destination));
      if (maxRetries === 0) await queue.deadLetter(deadLetter(message("older")));
      expect(await queue.reap()).toBe(1);
      expect(await queue.reap()).toBe(0);
      if (maxRetries === 0) {
        expect(await queue.listDeadLetters()).toMatchObject([
          { message: { id: "expired", attempt: 1, deliveries: 1 }, failures: [{ attempt: 0 }] },
        ]);
        expect(await queue.pop()).toBeNull();
      } else {
        expect(await queue.pop()).toMatchObject({ id: "expired", attempt: 1, deliveries: 2 });
        expect(await queue.pop()).toBeNull();
      }
    });

    it("keeps the current lease when dead-letter insertion is rejected", async () => {
      const queue = makeQueue();
      await queue.push(message("failed"));
      const job = await queue.pop();
      const entry = deadLetter(job as QueueMessage);
      await fixture.set(key("dead"), "incompatible fixture data");

      await expect(queue.deadLetter(entry, job?.leaseToken)).rejects.toThrow("WRONGTYPE");
      expect(await queue.inFlightSize()).toBe(1);
      expect(await queue.extend("failed", job?.leaseToken as string)).toBe(true);

      await fixture.del(key("dead"));
      await queue.deadLetter(entry, job?.leaseToken);
      expect(await queue.inFlightSize()).toBe(0);
      expect(await queue.listDeadLetters()).toEqual([entry]);
    });

    it.each(["single", "bulk"])("keeps dead letters when a %s redrive write is rejected", async (mode) => {
      const queue = makeQueue();
      const oldest = deadLetter(message("oldest", { attempt: 4, deliveries: 5 }));
      const newest = deadLetter(message("newest"));
      await queue.deadLetter(oldest);
      await queue.deadLetter(newest);
      await fixture.set(key("pending"), "incompatible fixture data");
      const redrive = () => (mode === "single" ? queue.redriveDeadLetter("oldest") : queue.redriveDeadLetters(1));

      await expect(redrive()).rejects.toThrow("WRONGTYPE");
      expect(await queue.listDeadLetters()).toEqual([newest, oldest]);

      await fixture.del(key("pending"));
      expect(await redrive()).toBe(mode === "single" ? true : 1);
      expect(await queue.listDeadLetters()).toEqual([newest]);
      expect(await queue.pop()).toMatchObject({ id: "oldest", attempt: 0, deliveries: 1 });
      expect(await queue.pop()).toBeNull();
    });
  });

  // Use only on a disposable server. The worker user has queue commands
  // and its test prefix, while the fixture controls which command is denied.
  describe.skipIf(!IN_CI && !process.env.CELSIAN_TEST_REDIS_ACL)("rejected cleanup commands", () => {
    let admin: Redis;
    let worker: Redis;
    let queue: RedisQueue;
    let user: string;

    const key = (suffix: string) => `${prefix}:${suffix}`;
    const rejectCleanup = async (command: string, move: () => Promise<unknown>) => {
      await admin.acl("SETUSER", user, `-${command}`);
      await expect(move()).rejects.toThrow(/ACL failure|NOPERM|can't (call|run) this command/i);
      await admin.acl("SETUSER", user, `+${command}`);
    };
    const consumeOnce = async (id: string, attempt = 0) => {
      const competitor = makeQueue();
      const deliveries = await Promise.all([queue.pop(), competitor.pop(), queue.pop(), competitor.pop()]);
      expect(deliveries.filter(Boolean)).toEqual([expect.objectContaining({ id, attempt })]);
      await Promise.all(deliveries.map((job) => (job ? queue.ack(job.id, job.leaseToken) : undefined)));
      expect(await queue.size()).toBe(0);
      expect(await queue.inFlightSize()).toBe(0);
      expect(await competitor.pop()).toBeNull();
    };
    const dead = (job: QueueMessage) => ({ message: job, error: "failed", failures: [], deadLetteredAt: 1 });

    beforeEach(async () => {
      admin = new Redis(REDIS_URL);
      user = prefix;
      await admin.acl(
        "SETUSER",
        user,
        "reset",
        "on",
        "nopass",
        `~${prefix}:*`,
        "-@all",
        "+ping",
        "+eval",
        "+lrange",
        "+lindex",
        "+lpush",
        "+rpop",
        "+lrem",
        "+llen",
        "+ltrim",
        "+hget",
        "+hset",
        "+hdel",
        "+zadd",
        "+zcard",
        "+zrangebyscore",
        "+zrem",
      );
      worker = new Redis(REDIS_URL, { username: user, enableReadyCheck: false });
      queue = new RedisQueue({ client: worker, prefix, maxDeadLetters: 1 });
      makeQueue(); // flush via the fixture's unrestricted connection
    });

    afterEach(async () => {
      worker?.disconnect();
      if (admin) {
        try {
          await admin.acl("DELUSER", user);
        } finally {
          admin.disconnect();
        }
      }
    });

    it("promotes a scheduled job once after delayed cleanup is restored", async () => {
      await queue.push(message("scheduled", { availableAt: Date.now() + 60_000 }));
      const [scheduled] = await admin.zrange(key("delayed"), 0, -1);
      await admin.zadd(key("delayed"), 0, scheduled as string);

      await rejectCleanup("zrem", () => queue.pop());
      expect(await queue.size()).toBe(1);
      expect(await admin.zcard(key("delayed"))).toBe(1);
      await consumeOnce("scheduled");
    });

    it("keeps a pending job and leaves no unowned lease when its pop is rejected", async () => {
      await queue.push(message("pending"));
      await rejectCleanup("rpop", () => queue.pop());
      expect(await queue.size()).toBe(1);
      expect(await queue.inFlightSize()).toBe(0);
      expect(await admin.hlen(key("leases"))).toBe(0);
      await consumeOnce("pending");
    });

    it.each(["lrem", "hdel"])("keeps ownership when %s is rejected during ack and nack", async (command) => {
      await queue.push(message("active"));
      const job = await queue.pop();
      const token = job?.leaseToken as string;
      const leases = await admin.hgetall(key("leases"));

      await rejectCleanup(command, () => queue.ack("active", token));
      await rejectCleanup(command, () => queue.nack("active", 0, token));
      expect(await queue.size()).toBe(0);
      expect(await queue.inFlightSize()).toBe(1);
      expect(await admin.hgetall(key("leases"))).toEqual(leases);
      await queue.nack("active", 0, token);
      await consumeOnce("active", 1);
    });

    it("keeps an expired lease in processing until staging can release it", async () => {
      await queue.push(message("expired"));
      const job = await queue.pop();
      expect(await queue.extend("expired", job?.leaseToken as string, 0)).toBe(true);
      const leases = await admin.hgetall(key("leases"));

      await rejectCleanup("hdel", () => queue.reap());
      expect(await queue.inFlightSize()).toBe(1);
      expect(await admin.hgetall(key("leases"))).toEqual(leases);
      expect(await admin.llen(key("reclaim"))).toBe(0);
      await consumeOnce("expired", 1);
    });

    it("keeps a retry staged when reclaim cleanup is rejected", async () => {
      await queue.push(message("staged"));
      const job = await queue.pop();
      expect(await queue.extend("staged", job?.leaseToken as string, 0)).toBe(true);
      await admin.set(key("pending"), "incompatible fixture data");
      await expect(queue.reap()).rejects.toThrow("WRONGTYPE");
      await admin.del(key("pending"));

      await rejectCleanup("lrem", () => queue.reap());
      expect(await queue.size()).toBe(0);
      expect(await admin.llen(key("reclaim"))).toBe(1);
      await consumeOnce("staged", 1);
    });

    it.each(["ltrim", "lrem", "hdel"])(
      "keeps the lease and dead list when %s rejects explicit dead-lettering",
      async (command) => {
        await queue.deadLetter(dead(message("retained")));
        await queue.push(message("active"));
        const job = (await queue.pop()) as QueueMessage;

        await rejectCleanup(command, () => queue.deadLetter(dead(job), job.leaseToken));
        expect(await queue.inFlightSize()).toBe(1);
        expect(await queue.listDeadLetters()).toMatchObject([{ message: { id: "retained" } }]);
        expect(await queue.extend(job.id, job.leaseToken as string)).toBe(true);
        await queue.deadLetter(dead(job), job.leaseToken);
        expect(await queue.inFlightSize()).toBe(0);
        expect(await queue.listDeadLetters()).toEqual([dead(job)]);
      },
    );

    it("keeps an exhausted job staged and the dead list capped when trim is rejected", async () => {
      await queue.deadLetter(dead(message("retained")));
      await queue.push(message("exhausted", { maxRetries: 0 }));
      const job = await queue.pop();
      expect(await queue.extend("exhausted", job?.leaseToken as string, 0)).toBe(true);

      await rejectCleanup("ltrim", () => queue.reap());
      expect(await queue.deadLetterSize()).toBe(1);
      expect((await queue.listDeadLetters())[0]?.message.id).toBe("retained");
      expect(await admin.llen(key("reclaim"))).toBe(1);
      const competitor = makeQueue({ maxDeadLetters: 1 });
      const counts = await Promise.all([queue.reap(), competitor.reap()]);
      expect(counts.sort()).toEqual([0, 1]);
      expect(await queue.deadLetterSize()).toBe(1);
      expect((await queue.listDeadLetters())[0]?.message.id).toBe("exhausted");
      expect(await admin.llen(key("reclaim"))).toBe(0);
    });

    it("keeps a dead letter until redrive can remove it", async () => {
      await queue.deadLetter(dead(message("redrive")));
      await rejectCleanup("lrem", () => queue.redriveDeadLetter("redrive"));
      expect(await queue.size()).toBe(0);
      expect(await queue.deadLetterSize()).toBe(1);
      expect(await queue.redriveDeadLetters(1)).toBe(1);
      expect(await queue.deadLetterSize()).toBe(0);
      await consumeOnce("redrive");
    });
  });

  it("looks up the exact token across pages from a different client", async () => {
    const popper = makeQueue();
    const client = new Redis(REDIS_URL);
    const queue = new RedisQueue({ client, prefix });
    try {
      await popper.push(message("duplicate", { input: { items: [] } }));
      const first = await popper.pop();
      await popper.push(message("duplicate", { input: { items: ["second"] } }));
      const second = await popper.pop();
      expect(first?.leaseToken).toBeDefined();
      expect(second?.leaseToken).toBeDefined();
      expect(first?.leaseToken).not.toBe(second?.leaseToken);
      for (let i = 0; i < 31; i++) {
        await popper.push(message(`filler-${i}`));
        await popper.pop();
      }

      await client.ping();
      const send = vi.spyOn(client, "sendCommand");
      await queue.nack("duplicate", 0, first?.leaseToken);
      expect(send.mock.calls.map(([command]) => command.name)).toEqual(["eval", "eval"]);
      expect(send.mock.calls[1]?.[0].args.at(-1)).toBe("32");
      send.mockClear();
      await queue.nack("duplicate", 0, first?.leaseToken);
      expect(send.mock.calls.map(([command]) => command.name)).toEqual(["eval"]);

      expect(await popper.inFlightSize()).toBe(32);
      expect(await popper.extend("duplicate", second?.leaseToken as string)).toBe(true);
      expect(await popper.pop()).toMatchObject({
        id: "duplicate",
        input: { items: [] },
        attempt: 1,
        deliveries: 2,
      });
      expect(await popper.pop()).toBeNull();
    } finally {
      client.disconnect();
    }
  });

  it("verifies the lease again when its list position changes before nack", async () => {
    const competitor = makeQueue();
    const client = new Redis(REDIS_URL);
    const queue = new RedisQueue({ client, prefix });
    try {
      await queue.push(message("retry"));
      const delivery = await queue.pop();
      await competitor.push(message("other"));
      const evaluate = client.eval.bind(client);
      const evalSpy = vi.spyOn(client, "eval").mockImplementationOnce(async (...args) => {
        const match = await Reflect.apply(evaluate, client, args);
        expect(await competitor.pop()).toMatchObject({ id: "other" });
        return match;
      });
      await queue.nack("retry", 0, delivery?.leaseToken);
      expect(evalSpy.mock.calls[1]?.at(-1)).toBe("0");
      expect(await queue.inFlightSize()).toBe(1);
      expect(await queue.pop()).toMatchObject({ id: "retry", attempt: 1 });
      expect(await queue.pop()).toBeNull();
    } finally {
      client.disconnect();
    }
  });

  it("does not enqueue a second retry after losing a committed nack reply", async () => {
    makeQueue();
    const client = new Redis(REDIS_URL);
    const queue = new RedisQueue({ client, prefix });
    try {
      await queue.push(message("retry"));
      const job = await queue.pop();
      const evaluate = client.eval.bind(client);
      vi.spyOn(client, "eval")
        .mockImplementationOnce(evaluate)
        .mockImplementationOnce(async (...args) => {
          await Reflect.apply(evaluate, client, args);
          throw new Error("simulated lost reply");
        });

      await expect(queue.nack("retry", 0, job?.leaseToken)).rejects.toThrow("simulated lost reply");
      await queue.nack("retry", 0, job?.leaseToken);
      const retry = await queue.pop();
      expect(retry).toMatchObject({ id: "retry", attempt: 1, deliveries: 2 });
      await queue.ack("retry", retry?.leaseToken);
      expect(await queue.inFlightSize()).toBe(0);
      expect(await queue.pop()).toBeNull();
    } finally {
      client.disconnect();
    }
  });

  describe("dead-letter queue", () => {
    it("dead-letters a message that exhausts its retry budget on lease expiry", async () => {
      const queue = makeQueue({ visibilityTimeout: 60 });
      await queue.push(message("poison-1", { maxRetries: 1 }));

      await queue.pop();
      await sleep(100);
      await queue.pop();
      await sleep(100);
      expect(await queue.pop()).toBeNull();

      expect(await queue.deadLetterSize()).toBe(1);
      const [entry] = await queue.listDeadLetters();
      expect(entry?.message.id).toBe("poison-1");
      expect(entry?.error).toContain("Lease expired");
      expect(entry?.failures).toHaveLength(2);
    });

    it("deadLetter() releases the lease it owns and stores the failure history", async () => {
      const queue = makeQueue();
      await queue.push(message("dl-1"));
      const msg = await queue.pop();

      await queue.deadLetter(
        {
          message: msg as QueueMessage,
          error: "final failure",
          failures: [{ attempt: 0, error: "final failure", failedAt: Date.now() }],
          deadLetteredAt: Date.now(),
        },
        msg?.leaseToken,
      );

      expect(await queue.inFlightSize()).toBe(0);
      expect(await queue.deadLetterSize()).toBe(1);
      const [entry] = await queue.listDeadLetters();
      expect(entry?.error).toBe("final failure");
      expect(entry?.failures).toHaveLength(1);
    });

    it("lists retained dead letters newest first and honors the limit", async () => {
      const queue = makeQueue({ maxDeadLetters: 2 });
      for (const id of ["oldest", "older", "newest"]) {
        await queue.deadLetter({
          message: message(id),
          error: "task failed",
          failures: [],
          deadLetteredAt: Date.now(),
        });
      }

      expect((await queue.listDeadLetters()).map((entry) => entry.message.id)).toEqual(["newest", "older"]);
      expect((await queue.listDeadLetters(1)).map((entry) => entry.message.id)).toEqual(["newest"]);
      expect(await queue.listDeadLetters(0)).toEqual([]);
      expect(await queue.deadLetterSize()).toBe(2);
    });

    it("re-drives a single dead-lettered job with a clean retry budget", async () => {
      const queue = makeQueue();
      await queue.deadLetter({
        message: message("redrive-1", { attempt: 4 }),
        error: "boom",
        failures: [],
        deadLetteredAt: Date.now(),
      });

      expect(await queue.redriveDeadLetter("nope")).toBe(false);
      expect(await queue.redriveDeadLetter("redrive-1")).toBe(true);
      expect(await queue.deadLetterSize()).toBe(0);

      const popped = await queue.pop();
      expect(popped?.id).toBe("redrive-1");
      expect(popped?.attempt).toBe(0);
    });

    it("re-drives in bulk and purges", async () => {
      const queue = makeQueue();
      for (const id of ["d1", "d2", "d3"]) {
        await queue.deadLetter({
          message: message(id),
          error: "boom",
          failures: [],
          deadLetteredAt: Date.now(),
        });
      }

      expect(await queue.redriveDeadLetters(2)).toBe(2);
      expect(await queue.size()).toBe(2);
      expect(await queue.deadLetterSize()).toBe(1);
      expect(await queue.purgeDeadLetters()).toBe(1);
      expect(await queue.deadLetterSize()).toBe(0);
    });

    it.each([1, 2, 3])("redriveDeadLetters() keeps a valid entry when its Redis command %i fails", async (failAt) => {
      const errors: string[] = [];
      makeQueue(); // flushed and closed by afterEach
      const flaky = flakyClient();
      const queue = new RedisQueue({ client: flaky.client, prefix, onError: (e) => errors.push(e.message) });
      await queue.deadLetter({ message: message("dlq-fault"), error: "boom", failures: [], deadLetteredAt: 1 });

      flaky.failCall(failAt);
      await queue.redriveDeadLetters().catch(() => 0);
      flaky.failCall(0);

      // The job is either re-queued or still dead-lettered, never neither.
      expect((await queue.size()) + (await queue.deadLetterSize())).toBe(1);
      expect(errors.filter((m) => m.includes("unparseable"))).toEqual([]);
      await flaky.client.quit();
    });

    it.each([1, 2, 3])("redriveDeadLetter(id) keeps the entry when its Redis command %i fails", async (failAt) => {
      makeQueue(); // flushed and closed by afterEach
      const flaky = flakyClient();
      const queue = new RedisQueue({ client: flaky.client, prefix });
      await queue.deadLetter({ message: message("dlq-one"), error: "boom", failures: [], deadLetteredAt: 1 });

      flaky.failCall(failAt);
      await queue.redriveDeadLetter("dlq-one").catch(() => false);
      flaky.failCall(0);

      expect((await queue.size()) + (await queue.deadLetterSize())).toBe(1);
      await flaky.client.quit();
    });

    it("concurrent re-drives of the same job produce exactly one re-queue", async () => {
      const a = makeQueue();
      const b = makeQueue();
      await a.deadLetter({
        message: message("dup-redrive"),
        error: "boom",
        failures: [],
        deadLetteredAt: Date.now(),
      });

      const results = await Promise.all([a.redriveDeadLetter("dup-redrive"), b.redriveDeadLetter("dup-redrive")]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await a.size()).toBe(1);
    });
  });
});

describe("RedisQueue construction", () => {
  it("exposes its visibility timeout so the task worker can validate task timeouts", () => {
    expect(new RedisQueue({ visibilityTimeout: 45_000 }).visibilityTimeoutMs).toBe(45_000);
    expect(new RedisQueue().visibilityTimeoutMs).toBe(30_000);
  });
});
