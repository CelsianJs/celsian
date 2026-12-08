// @celsian/core -- one timer per app times every request (TimeoutQueue)
//
// The request timeout used to be a setTimeout per request. The queue keeps
// the running requests in deadline order behind one timer. These tests check
// what the per-request timers guaranteed: each request times out on its own
// deadline and only then, a request that finishes first is unaffected, and no
// timer is left behind to keep the process alive.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { DeferredSignal } from "../src/request.js";
import { type ServeResult, serve } from "../src/serve.js";
import { TimeoutQueue } from "../src/timeout-queue.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function entry(ms: number): DeferredSignal {
  const signal = new DeferredSignal(new Request("http://localhost/"));
  signal.deadline = TimeoutQueue.deadline(ms);
  return signal;
}

function settle(promise: Promise<Response>): Promise<string> {
  return promise.then(
    (response) => `ok ${response.status}`,
    (error: { statusCode?: number }) => `rejected ${error.statusCode}`,
  );
}

function pendingTimer(queue: TimeoutQueue<DeferredSignal>): unknown {
  return (queue as unknown as { timer: unknown }).timer;
}

describe("TimeoutQueue", () => {
  it("settles with the work when it finishes first, and releases its timer", async () => {
    const queue = new TimeoutQueue<DeferredSignal>();
    const result = settle(
      queue.run(
        entry(200),
        sleep(10).then(() => new Response(null, { status: 201 })),
      ),
    );
    expect(pendingTimer(queue)).not.toBeNull();
    expect(await result).toBe("ok 201");
    expect(pendingTimer(queue)).toBeNull();
  });

  it("rejects with a 504 and aborts the signal at the deadline, then ignores the work", async () => {
    const queue = new TimeoutQueue<DeferredSignal>();
    const timed = entry(20);
    let finish: (response: Response) => void = () => {};
    const work = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const result = settle(queue.run(timed, work));
    expect(await result).toBe("rejected 504");
    const signal = timed.get();
    expect(signal.aborted).toBe(true);
    expect((signal.reason as { statusCode?: number }).statusCode).toBe(504);
    finish(new Response("late"));
    await sleep(5);
    expect(pendingTimer(queue)).toBeNull();
  });

  it("fires each request on its own deadline, also when a shorter one arrives later", async () => {
    const queue = new TimeoutQueue<DeferredSignal>();
    const never = new Promise<Response>(() => {});
    const started = performance.now();
    const at: Record<string, number> = {};
    const track = (name: string, promise: Promise<Response>) =>
      settle(promise).then((outcome) => {
        at[name] = performance.now() - started;
        return outcome;
      });
    const long = track("long", queue.run(entry(300), never));
    const short = track("short", queue.run(entry(30), never));
    const done = track(
      "done",
      queue.run(
        entry(60),
        sleep(5).then(() => new Response("x")),
      ),
    );
    expect(await short).toBe("rejected 504");
    expect(at.short).toBeLessThan(200);
    expect(await done).toBe("ok 200");
    expect(at.long).toBeUndefined();
    expect(await long).toBe("rejected 504");
    expect(at.long).toBeGreaterThanOrEqual(295);
    expect(pendingTimer(queue)).toBeNull();
  });
});

describe("TimeoutQueue with a timeout longer than setTimeout allows", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("neither fires early nor spins its timer", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const queue = new TimeoutQueue<DeferredSignal>();
    const result = settle(
      queue.run(
        entry(Number.POSITIVE_INFINITY),
        sleep(40).then(() => new Response("done")),
      ),
    );
    expect(await result).toBe("ok 200");
    const queueTimers = timers.mock.calls.filter(([, delay]) => (delay as number) > 1000);
    expect(queueTimers.length).toBe(1);
    expect(timers.mock.calls.filter(([, delay]) => delay === 0 || delay === 1).length).toBe(0);
    expect(pendingTimer(queue)).toBeNull();
  });
});

describe("the request timeout under load", () => {
  let server: ServeResult | undefined;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.restoreAllMocks();
  });

  it("times out only the requests that run past it, among many in flight", async () => {
    const app = createApp({ requestTimeout: 100 });
    app.get("/wait/:ms", async (req) => {
      await sleep(Number(req.params.ms));
      return { waited: Number(req.params.ms) };
    });
    let port = 0;
    server = await serve(app, {
      port: 0,
      host: "127.0.0.1",
      handleFatalErrors: false,
      onReady: (info) => {
        port = info.port;
      },
    });
    const waits = [300, 0, 250, 10, 200, 20, 400, 30, 5, 350];
    const statuses = await Promise.all(
      waits.map(async (ms) => (await fetch(`http://127.0.0.1:${port}/wait/${ms}`)).status),
    );
    expect(statuses).toEqual(waits.map((ms) => (ms < 100 ? 200 : 504)));
  });
});
