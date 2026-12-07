import { describe, expect, it } from "vitest";
import { cloneHookStore, createHookStore, runHooks, runHooksFireAndForget } from "../src/hooks.js";
import { createReply } from "../src/reply.js";
import { buildRequest } from "../src/request.js";

function makeRequest(url = "http://localhost/test") {
  const request = new Request(url);
  return buildRequest(request, new URL(url), {});
}

describe("HookStore", () => {
  it("should create empty hook store", () => {
    const store = createHookStore();
    expect(store.onRequest).toEqual([]);
    expect(store.preHandler).toEqual([]);
    expect(store.onError).toEqual([]);
  });

  it("copies all hook arrays while keeping handler references", () => {
    const store = createHookStore();
    const names = Object.keys(store) as Array<keyof typeof store>;
    for (const name of names) store[name].push(() => {});

    const clone = cloneHookStore(store);
    for (const name of names) {
      expect(clone[name], name).toEqual(store[name]);
      expect(clone[name], name).not.toBe(store[name]);
    }
  });
});

describe("runHooks", () => {
  it("should run all hooks in order", async () => {
    const order: number[] = [];
    const hooks = [
      async () => {
        order.push(1);
      },
      async () => {
        order.push(2);
      },
      async () => {
        order.push(3);
      },
    ];

    const result = await runHooks(hooks as any[], makeRequest(), createReply());
    expect(result).toBeNull();
    expect(order).toEqual([1, 2, 3]);
  });

  it("should short-circuit on Response return", async () => {
    const order: number[] = [];
    const hooks = [
      async () => {
        order.push(1);
      },
      async () => {
        order.push(2);
        return new Response("early", { status: 401 });
      },
      async () => {
        order.push(3);
      },
    ];

    const result = await runHooks(hooks as any[], makeRequest(), createReply());
    expect(result).toBeInstanceOf(Response);
    expect(result?.status).toBe(401);
    expect(order).toEqual([1, 2]);
  });
});

describe("runHooksFireAndForget", () => {
  it("should not throw even if hooks fail", () => {
    const hooks = [
      () => {
        throw new Error("fail");
      },
      () => {},
    ];

    expect(() => {
      runHooksFireAndForget(hooks as any[], makeRequest(), createReply());
    }).not.toThrow();
  });
});
