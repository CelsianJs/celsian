// @celsian/edge-router -- API key check on POST /__routes

import { afterEach, describe, expect, it, vi } from "vitest";
import { createEdgeRouter } from "../src/router.js";
import { handleUpdateRoutes } from "../src/update-routes.js";

const KEY = "s3cret-key-0123456789";
const ROUTES = [{ pattern: "/v2/health", methods: ["GET"], origin: "http://new-svc:4000" }];
const UNAUTHORIZED = { success: false, error: "Unauthorized", routeCount: 0 };

function update(authorization?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (authorization !== undefined) headers.Authorization = authorization;
  return new Request("https://edge.example.com/__routes", {
    method: "POST",
    headers,
    body: JSON.stringify({ routes: ROUTES }),
  });
}

/** Expect a 401 with the usual body, no new routes, and the request body left unread. */
async function expectRejected(authorization: string | undefined, apiKey = KEY): Promise<void> {
  const request = update(authorization);
  const result = await handleUpdateRoutes(request, [], apiKey);
  expect(result.response.status).toBe(401);
  expect(await result.response.json()).toEqual(UNAUTHORIZED);
  expect(result.routes).toBeUndefined();
  expect(request.bodyUsed).toBe(false);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /__routes with an API key", () => {
  it("rejects a request with no Authorization header", async () => {
    await expectRejected(undefined);
  });

  it("rejects another scheme and a bare key without the scheme", async () => {
    await expectRejected(`Basic ${KEY}`);
    await expectRejected(`Token ${KEY}`);
    await expectRejected(KEY);
    await expectRejected(`Bearer${KEY}`);
  });

  it("rejects a wrong key of the same length", async () => {
    const wrong = `${KEY.slice(0, -1)}X`;
    expect(wrong.length).toBe(KEY.length);
    await expectRejected(`Bearer ${wrong}`);
  });

  it("rejects a wrong key of a different length, a prefix of the key included", async () => {
    await expectRejected(`Bearer ${KEY.slice(0, 4)}`);
    await expectRejected(`Bearer ${KEY}extra`);
    await expectRejected("Bearer x");
  });

  it.each(["Bearer", "bearer", "BEARER", "bEaReR"])(
    "accepts the right key with the scheme written %s",
    async (scheme) => {
      const result = await handleUpdateRoutes(update(`${scheme} ${KEY}`), [], KEY);
      expect(result.response.status).toBe(200);
      expect(await result.response.json()).toEqual({ success: true, routeCount: 1 });
      expect(result.routes).toHaveLength(1);
    },
  );

  it("authorizes nothing when the configured key is empty", async () => {
    await expectRejected(undefined, "");
    await expectRejected("Bearer ", "");
    await expectRejected("Bearer x", "");
    await expectRejected("", "");
  });

  it("hashes both values, so the comparison takes the same work whatever the token's length", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    await expectRejected(`Bearer ${KEY.slice(0, 4)}`);
    await expectRejected(`Bearer ${KEY.slice(0, -1)}X`);
    expect(digest).toHaveBeenCalledTimes(4);
    for (const [algorithm] of digest.mock.calls) expect(algorithm).toBe("SHA-256");
  });

  it("leaves the routing table unchanged when the key is wrong, through the Worker", async () => {
    const router = createEdgeRouter({ routes: [] });
    const env = { ROUTER_API_KEY: KEY };
    const denied = await router.fetch(update(KEY), env);
    expect(denied.status).toBe(401);
    const listed = await router.fetch(new Request("https://edge.example.com/__routes"), env);
    expect(((await listed.json()) as { routes: unknown[] }).routes).toEqual([]);

    const allowed = await router.fetch(update(`bearer ${KEY}`), env);
    expect(allowed.status).toBe(200);
    const after = await router.fetch(new Request("https://edge.example.com/__routes"), env);
    expect(((await after.json()) as { routes: unknown[] }).routes).toHaveLength(1);
  });
});
