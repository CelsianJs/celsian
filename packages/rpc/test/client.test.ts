// @celsian/rpc, the client against real Response objects and a real handler

import { createApp, HttpError, serve } from "@celsian/core";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createRPCClient, RPCError } from "../src/client.js";
import { procedure } from "../src/procedure.js";
import { RPCHandler, router } from "../src/router.js";
import type { ProcedureDefinition } from "../src/types.js";
import { encode } from "../src/wire.js";

type MockRouter = {
  greeting: { hello: ProcedureDefinition<{ name: string }, { at: Date }, "query"> };
  users: {
    create: ProcedureDefinition<{ name?: string }, { id: number }, "mutation">;
    list: ProcedureDefinition<void, unknown[], "query">;
  };
};

/** A fetch that answers every call with a fresh Response built by `respond`. */
function fetchReturning(respond: () => Response) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => respond());
}

describe("createRPCClient with real responses", () => {
  it("sends a query as GET with the encoded input, and decodes the result", async () => {
    const fetch = fetchReturning(() => Response.json({ result: encode({ at: new Date(0) }) }));
    const client = createRPCClient<MockRouter>({ baseUrl: "http://api.test/_rpc", fetch });

    const result = await client.greeting.hello.query({ name: "World" });

    expect(result).toEqual({ at: new Date(0) });
    const firstCall = fetch.mock.calls[0];
    if (!firstCall) throw new Error("Expected fetch call");
    const url = new URL(String(firstCall[0]));
    expect(url.pathname).toBe("/_rpc/greeting.hello");
    expect(JSON.parse(url.searchParams.get("input") ?? "")).toEqual({ name: "World" });
  });

  it("sends a mutation as a JSON POST with the default headers", async () => {
    const fetch = fetchReturning(() => Response.json({ result: { id: 1 } }));
    const client = createRPCClient<MockRouter>({
      baseUrl: "http://api.test/_rpc",
      fetch,
      headers: { authorization: "Bearer t" },
    });

    expect(await client.users.create.mutate({ name: "Alice" })).toEqual({ id: 1 });

    const firstCall = fetch.mock.calls[0];
    if (!firstCall) throw new Error("Expected fetch call");
    const [url, init] = firstCall;
    expect(url).toBe("http://api.test/_rpc/users.create");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "content-type": "application/json", authorization: "Bearer t" });
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Alice" });
  });

  it("throws the procedure's error with its code, issues and status", async () => {
    const fetch = fetchReturning(() =>
      Response.json(
        {
          error: {
            message: "Validation failed",
            code: "VALIDATION_ERROR",
            issues: [{ message: "Required", path: ["name"] }],
          },
        },
        { status: 400 },
      ),
    );
    const client = createRPCClient<MockRouter>({ fetch });

    const error = await client.users.create.mutate({}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RPCError);
    expect(error).toMatchObject({
      message: "Validation failed",
      code: "VALIDATION_ERROR",
      status: 400,
      issues: [{ message: "Required", path: ["name"] }],
    });
  });

  it.each([
    [
      "an HTML 404 from a wrong baseUrl",
      () => new Response("<h1>Not Found</h1>", { status: 404, statusText: "Not Found" }),
      404,
    ],
    ["a proxy's empty 502", () => new Response(null, { status: 502 }), 502],
    ["a JSON 401 that is not an RPC error", () => Response.json({ message: "nope" }, { status: 401 }), 401],
  ])("throws HTTP_ERROR with the status for %s", async (_label, respond, status) => {
    const client = createRPCClient<MockRouter>({ fetch: fetchReturning(respond) });

    const error = await client.users.list.query().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RPCError);
    expect(error).toMatchObject({ code: "HTTP_ERROR", status });
    expect((error as Error).message).toContain(`HTTP ${status}`);
  });

  it("throws INVALID_RESPONSE for a 200 that is not an RPC result", async () => {
    const client = createRPCClient<MockRouter>({ fetch: fetchReturning(() => new Response("<html>login</html>")) });

    await expect(client.users.list.query()).rejects.toMatchObject({ code: "INVALID_RESPONSE", status: 200 });
  });

  it("does not expose a then member, so the proxy is not mistaken for a promise", () => {
    const client = createRPCClient<MockRouter>({ fetch: fetchReturning(() => Response.json({ result: null })) });
    expect((client as { then?: unknown }).then).toBeUndefined();
  });
});

describe("createRPCClient against a real RPCHandler", () => {
  const routes = router({
    users: {
      get: procedure.input(z.object({ id: z.number() })).query(async ({ input }) => {
        if (input.id === 404) throw new HttpError(404, "No such user", { code: "USER_NOT_FOUND" });
        return { id: input.id, createdAt: new Date(Date.UTC(2026, 0, 1)) };
      }),
      rename: procedure.input(z.object({ id: z.number(), name: z.string() })).mutation(async ({ input }) => input),
    },
  });

  async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
    const app = createApp({ logger: false });
    const rpc = new RPCHandler(routes);
    app.route({ method: ["GET", "POST"], url: "/_rpc/*path", handler: (req) => rpc.handle(req) });
    let port = 0;
    const server = await serve(app, {
      port: 0,
      host: "127.0.0.1",
      handleFatalErrors: false,
      shutdownTimeout: 200,
      onReady: (info) => {
        port = info.port;
      },
    });
    try {
      await run(`http://127.0.0.1:${port}/_rpc`);
    } finally {
      await server.close();
    }
  }

  it("round-trips queries, mutations, errors and a wrong baseUrl over HTTP", async () => {
    await withServer(async (baseUrl) => {
      type AppRouter = typeof routes;
      const client = createRPCClient<AppRouter>({ baseUrl });

      // Dates survive the wire both ways.
      expect(await client.users.get.query({ id: 7 })).toEqual({ id: 7, createdAt: new Date(Date.UTC(2026, 0, 1)) });
      expect(await client.users.rename.mutate({ id: 7, name: "Ada" })).toEqual({ id: 7, name: "Ada" });

      await expect(client.users.get.query({ id: 404 })).rejects.toMatchObject({
        code: "USER_NOT_FOUND",
        status: 404,
        message: "No such user",
      });
      await expect(
        client.users.rename.mutate({ id: 7 } as unknown as { id: number; name: string }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

      const wrong = createRPCClient<AppRouter>({ baseUrl: baseUrl.replace("/_rpc", "/api") });
      await expect(wrong.users.get.query({ id: 7 })).rejects.toMatchObject({ code: "HTTP_ERROR", status: 404 });
    });
  });
});

describe("RPCError", () => {
  it("carries code, status and issues", () => {
    const err = new RPCError({ message: "Test", code: "TEST_ERROR", issues: [{ message: "Required" }] }, 422);
    expect(err).toMatchObject({ name: "RPCError", message: "Test", code: "TEST_ERROR", status: 422 });
    expect(err.issues).toEqual([{ message: "Required" }]);
  });
});

describe("createRPCClient symbol safety", () => {
  it("returns safe values for symbol/coercion access without invoking fetch", () => {
    let calls = 0;
    const client = createRPCClient<Record<string, unknown>>({
      fetch: (async () => {
        calls++;
        return new Response("{}");
      }) as typeof globalThis.fetch,
    }) as Record<string | symbol, unknown>;
    expect(client[Symbol.toStringTag]).toBeUndefined();
    expect(client[Symbol.for("nodejs.util.inspect.custom")]).toBeUndefined();
    expect(String(client)).toBe("[RPCClient]");
    expect(calls).toBe(0);
  });
});
