// @celsian/core, hook chains that mix synchronous and async hooks, over a real socket
//
// The lifecycle runs a chain of synchronous hooks without making a promise per
// hook, and switches to awaiting at the first hook that returns a thenable.
// These cases pin what that must not change: registration order, every async
// hook awaited before the next one runs, a hook that answers (by returning a
// Response or by sending through the reply) stops the chain and the handler,
// a throw or rejection in any hook reaches the error handler (onSend included:
// the chain then runs once more on the error response), and onResponse runs
// once, after the status is final.

import { afterEach, describe, expect, it } from "vitest";
import { type CelsianApp, createApp } from "../src/app.js";
import { HttpError } from "../src/errors.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function serveApp(app: CelsianApp): Promise<TestServer> {
  server = await startServer(app, { shutdownTimeout: 200 });
  return server;
}

const later = <T>(value: T, ms = 5) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("mixed sync and async hook chains", () => {
  it("runs every hook in order and awaits each async hook before the next", async () => {
    const app = createApp();
    const order: string[] = [];
    app.decorateRequest("trail", null);
    app.addHook("onRequest", (req) => {
      order.push("onRequest:sync");
      (req as unknown as { trail: string[] }).trail = ["sync"];
    });
    app.addHook("onRequest", async (req) => {
      await later(undefined);
      order.push("onRequest:async");
      (req as unknown as { trail: string[] }).trail.push("async");
    });
    app.addHook("onRequest", (req) => {
      // Must see what the async hook before it wrote after its timer.
      order.push(`onRequest:after:${(req as unknown as { trail: string[] }).trail.join("+")}`);
    });
    app.addHook("preHandler", async () => {
      await later(undefined);
      order.push("preHandler:async");
    });
    app.addHook("preHandler", () => {
      order.push("preHandler:sync");
    });
    app.addHook("onSend", async (_req, reply) => {
      await later(undefined);
      order.push("onSend:async");
      reply.header("x-first", "1");
    });
    app.addHook("onSend", (_req, reply) => {
      order.push("onSend:sync");
      reply.header("x-second", reply.headers["x-first"] === "1" ? "saw-first" : "missed-first");
    });
    app.addHook("onResponse", (_req, reply) => {
      order.push(`onResponse:${reply.statusCode}`);
    });
    app.get("/chain", (req, reply) => {
      order.push("handler");
      return reply.json({ trail: (req as unknown as { trail: string[] }).trail });
    });

    const { send } = await serveApp(app);
    const res = await send({ path: "/chain" });
    await settle();

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ trail: ["sync", "async"] });
    expect(res.headers["x-first"]).toBe("1");
    expect(res.headers["x-second"]).toBe("saw-first");
    expect(order).toEqual([
      "onRequest:sync",
      "onRequest:async",
      "onRequest:after:sync+async",
      "preHandler:async",
      "preHandler:sync",
      "handler",
      "onSend:async",
      "onSend:sync",
      "onResponse:200",
    ]);
  });

  it("stops the chain at a synchronous hook that returns a Response", async () => {
    const app = createApp();
    const ran: string[] = [];
    app.addHook("onRequest", () => {
      ran.push("first");
      return new Response("stopped", { status: 418 });
    });
    app.addHook("onRequest", () => {
      ran.push("second");
    });
    app.addHook("onResponse", (_req, reply) => {
      ran.push(`onResponse:${reply.statusCode}`);
    });
    app.get("/stop", () => {
      ran.push("handler");
      return { ok: true };
    });

    const { send } = await serveApp(app);
    const res = await send({ path: "/stop" });
    await settle();

    expect(res.status).toBe(418);
    expect(res.body).toBe("stopped");
    expect(ran).toEqual(["first", "onResponse:418"]);
  });

  it("stops the chain at a synchronous hook that sends through the reply without returning", async () => {
    const app = createApp();
    const ran: string[] = [];
    app.addHook("preHandler", (_req, reply) => {
      ran.push("guard");
      reply.status(401).json({ error: "no" });
    });
    app.addHook("preHandler", () => {
      ran.push("after-guard");
    });
    app.get("/guarded", () => {
      ran.push("handler");
      return { ok: true };
    });

    const { send } = await serveApp(app);
    const res = await send({ path: "/guarded" });

    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)).toEqual({ error: "no" });
    expect(ran).toEqual(["guard"]);
  });

  it("stops the chain at an async hook that answers after synchronous ones ran", async () => {
    const app = createApp();
    const ran: string[] = [];
    app.addHook("onRequest", () => {
      ran.push("sync");
    });
    app.addHook("onRequest", async () => {
      ran.push("async");
      return later(new Response("late answer", { status: 409 }));
    });
    app.addHook("onRequest", () => {
      ran.push("never");
    });
    app.get("/late", () => {
      ran.push("handler");
      return { ok: true };
    });

    const { send } = await serveApp(app);
    const res = await send({ path: "/late" });

    expect(res.status).toBe(409);
    expect(res.body).toBe("late answer");
    expect(ran).toEqual(["sync", "async"]);
  });

  for (const hook of ["onRequest", "preParsing", "preValidation", "preHandler"] as const) {
    for (const kind of ["throws", "rejects"] as const) {
      it(`sends a ${hook} hook that ${kind} to the error handler`, async () => {
        const app = createApp();
        const seen: string[] = [];
        app.setErrorHandler((error, _req, reply) => {
          seen.push(error.message);
          return reply.status(error instanceof HttpError ? error.statusCode : 500).json({ handled: error.message });
        });
        app.addHook(hook, () => {
          seen.push("before");
        });
        app.addHook(
          hook,
          kind === "throws"
            ? () => {
                throw new HttpError(422, `${hook} sync failure`);
              }
            : async () => {
                await later(undefined);
                throw new HttpError(422, `${hook} async failure`);
              },
        );
        app.addHook(hook, () => {
          seen.push("after");
        });
        app.get("/fail", () => {
          seen.push("handler");
          return { ok: true };
        });

        const { send } = await serveApp(app);
        const res = await send({ path: "/fail" });
        const message = `${hook} ${kind === "throws" ? "sync" : "async"} failure`;

        expect(res.status).toBe(422);
        expect(JSON.parse(res.body)).toEqual({ handled: message });
        expect(seen).toEqual(["before", message]);
      });
    }
  }

  for (const kind of ["throws", "rejects"] as const) {
    it(`sends the error handler's response when an onSend hook ${kind}`, async () => {
      const app = createApp();
      const ran: string[] = [];
      app.addHook("onSend", () => {
        ran.push("onSend:first");
      });
      app.addHook(
        "onSend",
        kind === "throws"
          ? () => {
              throw new Error("onSend sync failure");
            }
          : async () => {
              await later(undefined);
              throw new Error("onSend async failure");
            },
      );
      app.addHook("onSend", () => {
        ran.push("onSend:never");
      });
      app.addHook("onResponse", (_req, reply) => {
        ran.push(`onResponse:${reply.statusCode}`);
      });
      app.setErrorHandler((error, _req, reply) => reply.status(503).json({ failed: error.message }));
      app.get("/send", (_req, reply) => reply.status(201).json({ ok: true }));

      const { send } = await serveApp(app);
      const res = await send({ path: "/send" });
      await settle();

      // The chain ran on the 201, threw, and ran again on the error response,
      // throwing again; that second failure is logged and the 503 is sent.
      expect(res.status).toBe(503);
      expect(JSON.parse(res.body)).toEqual({ failed: `onSend ${kind === "throws" ? "sync" : "async"} failure` });
      expect(ran).toEqual(["onSend:first", "onSend:first", "onResponse:503"]);
    });
  }
});
