// @celsian/ws-redis, two nodes fanning out through a real Redis
//
// ws-redis.test.ts mocks ioredis, so it cannot see a wrong channel name, a
// subscription that never reaches the server, or a message that does not
// survive the trip. This file runs two adapters, each with its own registry
// (two app instances), against a real server. It self-skips without one
// locally and fails in CI, like queue-redis.

import { type WSConnection, WSRegistry } from "@celsian/core";
import Redis from "ioredis";
import { afterEach, describe, expect, it } from "vitest";
import { RedisWSAdapter } from "../src/index.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const IN_CI = Boolean(process.env.CI);

async function probeRedis(url: string): Promise<boolean> {
  const client = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 2000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return (await client.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}

const reachable = await probeRedis(REDIS_URL);

if (!reachable && !IN_CI) {
  console.warn(`[celsian:ws-redis] SKIPPING Redis integration tests: no server at ${REDIS_URL}.`);
}
if (!reachable && IN_CI) {
  describe("RedisWSAdapter integration", () => {
    it("requires a reachable Redis in CI", () => {
      throw new Error(`No Redis at ${REDIS_URL}. CI must provide a Redis service for ws-redis.`);
    });
  });
}

const describeRedis = reachable ? describe : describe.skip;

/** A connection that records what it was sent. */
function connection(id: string): WSConnection & { received: (string | ArrayBuffer)[] } {
  const received: (string | ArrayBuffer)[] = [];
  return { id, received, send: (data) => received.push(data), close: () => {}, metadata: {} };
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describeRedis("RedisWSAdapter over a real Redis", () => {
  const adapters: RedisWSAdapter[] = [];
  // Unique per run, so parallel runs against one server do not cross.
  const path = `/chat-${process.pid}-${Date.now()}`;

  afterEach(async () => {
    await Promise.all(adapters.splice(0).map((adapter) => adapter.close()));
  });

  /** One app instance: a registry serving `path` and `${path}/other`, as app.ws() would register them. */
  async function node(): Promise<RedisWSAdapter> {
    const registry = new WSRegistry();
    registry.register(path, {});
    registry.register(`${path}/other`, {});
    const adapter = new RedisWSAdapter(registry, { url: REDIS_URL });
    adapters.push(adapter);
    await adapter.subscribePath(path);
    return adapter;
  }

  it("delivers a broadcast to the other node once, and to the sender's node once", async () => {
    const a = await node();
    const b = await node();
    const onA = connection("a1");
    const onB = connection("b1");
    a.addConnection(path, onA);
    b.addConnection(path, onB);
    // Both subscriptions are in place once a probe gets through.
    await a.broadcast(path, "probe");
    await until(() => onB.received.length === 1, "the probe on node B");

    await a.broadcast(path, "hello");
    await until(() => onB.received.length === 2, "the message on node B");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onB.received).toEqual(["probe", "hello"]);
    // Node A sent locally and ignored its own echo from Redis.
    expect(onA.received).toEqual(["probe", "hello"]);
  });

  it("carries binary data and the exclude id across nodes", async () => {
    const a = await node();
    const b = await node();
    const keep = connection("keep");
    const skip = connection("skip");
    b.addConnection(path, keep);
    b.addConnection(path, skip);
    await a.broadcast(path, "probe");
    await until(() => keep.received.length === 1, "the probe");

    const bytes = new Uint8Array([0, 1, 254, 255]).buffer;
    await a.broadcast(path, bytes, "skip");
    await until(() => keep.received.length === 2, "the binary message");

    expect(new Uint8Array(keep.received[1] as ArrayBuffer)).toEqual(new Uint8Array([0, 1, 254, 255]));
    expect(skip.received).toEqual(["probe"]);
  });

  it("broadcastAll reaches a path that only the other node serves", async () => {
    const a = await node();
    const b = await node();
    const onlyOnB = connection("b-only");
    b.addConnection(`${path}/other`, onlyOnB);
    const probe = connection("probe");
    b.addConnection(path, probe);
    await a.broadcast(path, "probe");
    await until(() => probe.received.length === 1, "the probe");

    await a.broadcastAll("to everyone");
    await until(() => onlyOnB.received.length === 1, "the fan-out");

    expect(onlyOnB.received).toEqual(["to everyone"]);
  });

  it("a closed node stops relaying", async () => {
    const a = await node();
    const b = await node();
    const onB = connection("b1");
    b.addConnection(path, onB);
    await a.broadcast(path, "probe");
    await until(() => onB.received.length === 1, "the probe");

    await b.close();
    adapters.splice(adapters.indexOf(b), 1);
    await a.broadcast(path, "after close");
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(onB.received).toEqual(["probe"]);
  });
});
