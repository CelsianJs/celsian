import type { InferOutput, StandardSchema } from "@celsian/schema";
import { Type } from "@sinclair/typebox";
import * as v from "valibot";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.js";
import type { UploadedFile } from "../src/plugins/upload.js";
import type {
  CelsianReply,
  CelsianRequest,
  ExtractRouteParams,
  InferQuery,
  TypedCelsianRequest,
} from "../src/types.js";

// ─── ExtractRouteParams utility type tests ───

describe("ExtractRouteParams", () => {
  it("should extract a single param", () => {
    expectTypeOf<ExtractRouteParams<"/users/:id">>().toEqualTypeOf<{ id: string }>();
  });

  it("should extract multiple params", () => {
    expectTypeOf<ExtractRouteParams<"/users/:id/posts/:postId">>().toEqualTypeOf<{ id: string; postId: string }>();
  });

  it("should extract wildcard param", () => {
    expectTypeOf<ExtractRouteParams<"/static/*">>().toEqualTypeOf<{ "*": string }>();
  });

  it("should return empty object for no params", () => {
    expectTypeOf<ExtractRouteParams<"/no-params">>().toEqualTypeOf<Record<never, never>>();
  });

  it("should handle root path", () => {
    expectTypeOf<ExtractRouteParams<"/">>().toEqualTypeOf<Record<never, never>>();
  });

  it("should handle three params", () => {
    expectTypeOf<ExtractRouteParams<"/a/:x/b/:y/c/:z">>().toEqualTypeOf<{ x: string; y: string; z: string }>();
  });

  it("should handle param at the start", () => {
    expectTypeOf<ExtractRouteParams<"/:id">>().toEqualTypeOf<{ id: string }>();
  });
});

// ─── CelsianRequest generic param tests ───

describe("CelsianRequest generic params", () => {
  it("should default to Record<string, string>", () => {
    type DefaultReq = CelsianRequest;
    expectTypeOf<DefaultReq["params"]>().toEqualTypeOf<Record<string, string>>();
  });

  it("should accept a custom params type", () => {
    type CustomReq = CelsianRequest<{ id: string }>;
    expectTypeOf<CustomReq["params"]>().toEqualTypeOf<{ id: string }>();
  });
});

// ─── Route handler type inference tests ───

describe("Route handler type inference", () => {
  it("should infer single param from route string", () => {
    const app = createApp();
    app.get("/users/:id", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ id: req.params.id });
    });
  });

  it("should infer multiple params from route string", () => {
    const app = createApp();
    app.get("/users/:id/posts/:postId", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string; postId: string }>();
      return reply.json({ id: req.params.id, postId: req.params.postId });
    });
  });

  it("should infer wildcard param", () => {
    const app = createApp();
    app.get("/static/*", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ "*": string }>();
      return reply.json({ path: req.params["*"] });
    });
  });

  it("should infer empty params for parameterless routes", () => {
    const app = createApp();
    app.get("/no-params", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<Record<never, never>>();
      return reply.json({ ok: true });
    });
  });

  it("should work with POST routes", () => {
    const app = createApp();
    app.post("/users/:id", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ id: req.params.id });
    });
  });

  it("should work with PUT routes", () => {
    const app = createApp();
    app.put("/users/:id", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ id: req.params.id });
    });
  });

  it("should work with PATCH routes", () => {
    const app = createApp();
    app.patch("/users/:id", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ id: req.params.id });
    });
  });

  it("should work with DELETE routes", () => {
    const app = createApp();
    app.delete("/users/:id", (req, reply) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ id: req.params.id });
    });
  });

  it("should still allow accessing query and parsedBody", () => {
    const app = createApp();
    app.get("/users/:id", (req, reply) => {
      expectTypeOf(req.query).toEqualTypeOf<Record<string, string | string[]>>();
      expectTypeOf(req.parsedBody).toEqualTypeOf<unknown>();
      return reply.json({ ok: true });
    });
  });
});

// ─── Backwards compatibility tests ───

describe("Backwards compatibility", () => {
  it("should allow untyped CelsianRequest (default generic)", () => {
    // Simulate existing code that uses CelsianRequest without generics
    const handler = (req: CelsianRequest, _reply: CelsianReply) => {
      // With default generic, params is Record<string, string>
      // Any string key access should work
      const _id: string = req.params.anything;
      const _name: string = req.params.whatever;
    };
    expectTypeOf(handler).toBeFunction();
  });

  it("should work with plugin context route methods", async () => {
    const app = createApp();
    await app.register(async (ctx) => {
      ctx.get("/items/:itemId", (req, reply) => {
        expectTypeOf(req.params).toEqualTypeOf<{ itemId: string }>();
        return reply.json({ itemId: req.params.itemId });
      });
    });
  });
});

// ─── InferOutput utility type tests ───

describe("InferOutput", () => {
  it("should infer output from StandardSchema", () => {
    type Result = InferOutput<StandardSchema<string, number>>;
    expectTypeOf<Result>().toEqualTypeOf<number>();
  });

  it("should infer output from _output phantom type", () => {
    type SchemaLike = { _output: { name: string; age: number } };
    type Result = InferOutput<SchemaLike>;
    expectTypeOf<Result>().toEqualTypeOf<{ name: string; age: number }>();
  });

  it("should infer output from _type phantom type (TypeBox-style)", () => {
    type TypeBoxLike = { _type: { id: string } };
    type Result = InferOutput<TypeBoxLike>;
    expectTypeOf<Result>().toEqualTypeOf<{ id: string }>();
  });

  it("should fall back to unknown for unrecognized schemas", () => {
    type Result = InferOutput<{ validate: () => void }>;
    expectTypeOf<Result>().toEqualTypeOf<unknown>();
  });
});

// ─── TypedCelsianRequest tests ───

describe("TypedCelsianRequest", () => {
  it("should type parsedBody", () => {
    type Req = TypedCelsianRequest<Record<string, string>, { name: string }>;
    expectTypeOf<Req["parsedBody"]>().toEqualTypeOf<{ name: string }>();
  });

  it("should type parsedQuery", () => {
    type Req = TypedCelsianRequest<Record<string, string>, unknown, { page: string }>;
    expectTypeOf<Req["parsedQuery"]>().toEqualTypeOf<{ page: string }>();
  });

  it("should type params", () => {
    type Req = TypedCelsianRequest<{ id: string }, unknown>;
    expectTypeOf<Req["params"]>().toEqualTypeOf<{ id: string }>();
  });
});

// ─── Schema-based route type inference tests ───

describe("Schema-based route type inference", () => {
  // Mock schema that looks like a Zod schema with _output phantom type
  type MockBodySchema = { _output: { name: string; email: string }; safeParse: unknown; parse: unknown };

  it("should infer parsedBody type from schema.body", () => {
    const app = createApp();
    app.post(
      "/users",
      {
        schema: { body: {} as MockBodySchema },
      },
      (req, reply) => {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ created: req.parsedBody.name });
      },
    );
  });

  it("should have unknown parsedBody without schema", () => {
    const app = createApp();
    app.post("/users", (req, reply) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<unknown>();
      return reply.json({ ok: true });
    });
  });

  it("should infer params from route string with schema", () => {
    const app = createApp();
    app.put(
      "/users/:id",
      {
        schema: { body: {} as MockBodySchema },
      },
      (req, reply) => {
        expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ id: req.params.id, name: req.parsedBody.name });
      },
    );
  });

  it("should work with PATCH method and schema", () => {
    const app = createApp();
    app.patch(
      "/items/:itemId",
      {
        schema: { body: {} as MockBodySchema },
      },
      (req, reply) => {
        expectTypeOf(req.params).toEqualTypeOf<{ itemId: string }>();
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ updated: true });
      },
    );
  });

  it("should work with DELETE method and schema", () => {
    const app = createApp();
    app.delete(
      "/items/:itemId",
      {
        schema: { body: {} as MockBodySchema },
      },
      (req, reply) => {
        expectTypeOf(req.params).toEqualTypeOf<{ itemId: string }>();
        return reply.json({ deleted: true });
      },
    );
  });

  it("should work with GET method and schema (for query)", () => {
    const app = createApp();
    app.get(
      "/search",
      {
        schema: {},
      },
      (req, reply) => {
        expectTypeOf(req.params).toEqualTypeOf<Record<never, never>>();
        return reply.json({ ok: true });
      },
    );
  });

  it("should still infer params correctly from complex routes with schema", () => {
    const app = createApp();
    app.post(
      "/orgs/:orgId/teams/:teamId/members",
      {
        schema: { body: {} as MockBodySchema },
      },
      (req, reply) => {
        expectTypeOf(req.params).toEqualTypeOf<{ orgId: string; teamId: string }>();
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ ok: true });
      },
    );
  });

  it("old two-arg signature still compiles and works alongside new three-arg", () => {
    const app = createApp();
    // Old API, still works
    app.post("/old-way", (req, reply) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<unknown>();
      return reply.json({ ok: true });
    });
    // New API, typed
    app.post(
      "/new-way",
      {
        schema: { body: {} as MockBodySchema },
      },
      (req, reply) => {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ ok: true });
      },
    );
  });

  it("should work in plugin context with schema overload", async () => {
    const app = createApp();
    await app.register(async (ctx) => {
      ctx.post(
        "/plugin-route/:id",
        {
          schema: { body: {} as MockBodySchema },
        },
        (req, reply) => {
          expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
          expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
          return reply.json({ ok: true });
        },
      );
    });
  });

  it("should handle schema with no body (empty schema object)", () => {
    const app = createApp();
    app.post(
      "/no-body-schema",
      {
        schema: {},
      },
      (req, reply) => {
        // No body schema means parsedBody stays unknown
        expectTypeOf(req.parsedBody).toEqualTypeOf<unknown>();
        return reply.json({ ok: true });
      },
    );
  });
});

// ─── app.route() typed schema inference tests ───

describe("app.route() typed schema inference", () => {
  type MockBodySchema = { _output: { name: string; email: string }; safeParse: unknown; parse: unknown };

  it("route() with schema.body infers parsedBody type", () => {
    const app = createApp();
    app.route({
      method: "POST",
      url: "/users",
      schema: { body: {} as MockBodySchema },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json(req.parsedBody);
      },
    });
  });

  it("route() without schema keeps parsedBody as unknown", () => {
    const app = createApp();
    app.route({
      method: "GET",
      url: "/users",
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<unknown>();
        return reply.json({});
      },
    });
  });

  it("route() with schema.body works with PUT method", () => {
    const app = createApp();
    app.route({
      method: "PUT",
      url: "/users",
      schema: { body: {} as MockBodySchema },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ updated: req.parsedBody.name });
      },
    });
  });

  it("route() with schema.body works with multiple methods", () => {
    const app = createApp();
    app.route({
      method: ["POST", "PUT"],
      url: "/users",
      schema: { body: {} as MockBodySchema },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ ok: true });
      },
    });
  });

  it("route() with kind option still infers types", () => {
    const app = createApp();
    app.route({
      method: "POST",
      url: "/users",
      kind: "serverless",
      schema: { body: {} as MockBodySchema },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ ok: true });
      },
    });
  });

  it("route() with hooks and schema still infers types", () => {
    const app = createApp();
    app.route({
      method: "POST",
      url: "/users",
      schema: { body: {} as MockBodySchema },
      onRequest: (_req, _reply) => {},
      preHandler: (_req, _reply) => {},
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        return reply.json({ ok: true });
      },
    });
  });
});

// ─── parsedBody + parsedQuery across every registration form (real Zod schemas) ───
//
// These assertions guard TASK-1.8: the CelsianApp route-method overloads used to
// declare TBody/TQuery and then never reference them, and the query type was
// written as `TQuery extends unknown ? raw : InferOutput<TQuery>`, always true,
// so the typed branch was unreachable and no schema could ever type parsedQuery.

describe("parsedBody and parsedQuery inference (Zod)", () => {
  const Body = z.object({ name: z.string(), age: z.number() });
  const Query = z.object({ page: z.coerce.number(), tag: z.string() });

  type BodyOut = { name: string; age: number };
  type QueryOut = { page: number; tag: string };
  type RawQuery = Record<string, string | string[]>;

  it("app.post(path, opts, handler) types both parsedBody and parsedQuery", () => {
    const app = createApp();
    app.post("/users/:id", { schema: { body: Body, querystring: Query } }, (req, reply) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
      expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ ok: true });
    });
  });

  it("app.post(path, { schema, handler }) types both parsedBody and parsedQuery", () => {
    const app = createApp();
    app.post("/users/:id", {
      schema: { body: Body, querystring: Query },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
        expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
        expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
        return reply.json({ ok: true });
      },
    });
  });

  it("app.route({ ... }) types both parsedBody and parsedQuery", () => {
    const app = createApp();
    app.route({
      method: "POST",
      url: "/users",
      schema: { body: Body, querystring: Query },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
        expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
        return reply.json({ ok: true });
      },
    });
  });

  it("the plugin form types both parsedBody and parsedQuery", async () => {
    const app = createApp();
    await app.register(async (ctx) => {
      ctx.post("/plugin/:id", { schema: { body: Body, querystring: Query } }, (req, reply) => {
        expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
        expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
        expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
        return reply.json({ ok: true });
      });
      ctx.route({
        method: "PUT",
        url: "/plugin-route",
        schema: { body: Body, querystring: Query },
        handler(req, reply) {
          expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
          expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
          return reply.json({ ok: true });
        },
      });
    });
  });

  it("falls back to the raw string record when no querystring schema is given", () => {
    const app = createApp();
    app.post("/body-only", { schema: { body: Body } }, (req, reply) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
      expectTypeOf(req.parsedQuery).toEqualTypeOf<RawQuery>();
      return reply.json({ ok: true });
    });
  });

  it("types parsedQuery with a querystring schema and no body schema", () => {
    const app = createApp();
    app.get("/search", { schema: { querystring: Query } }, (req, reply) => {
      expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
      return reply.json({ ok: true });
    });
  });

  it("types parsedBody on every verb", () => {
    const app = createApp();
    app.put("/p", { schema: { body: Body } }, (req) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
    });
    app.patch("/p", { schema: { body: Body } }, (req) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
    });
    app.delete("/p", { schema: { body: Body } }, (req) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
    });
  });

  it("InferQuery resolves the schema output, not the raw record", () => {
    expectTypeOf<InferQuery<typeof Query>>().toEqualTypeOf<QueryOut>();
    expectTypeOf<InferQuery<unknown>>().toEqualTypeOf<RawQuery>();
  });
});

// ─── parsedBody + parsedQuery across every registration form (real Valibot schemas) ───
//
// Valibot carries its output type on `~types` (and on `~standard.types`), which
// matched none of `InferOutput`'s four original carriers (`StandardSchema`,
// `_output`, `_type`, `static`). Every form below inferred `unknown`, so any
// read off `req.parsedBody` raised TS18046 even though runtime validation was
// working perfectly. Runtime-only correctness is what made this invisible.

describe("parsedBody and parsedQuery inference (Valibot)", () => {
  const Body = v.object({ name: v.string(), age: v.number() });
  const Query = v.object({ page: v.string(), tag: v.string() });

  type BodyOut = { name: string; age: number };
  type QueryOut = { page: string; tag: string };

  it("InferOutput reads Valibot's `~types` carrier", () => {
    expectTypeOf<InferOutput<typeof Body>>().toEqualTypeOf<BodyOut>();
  });

  it("app.post(path, opts, handler) types both parsedBody and parsedQuery", () => {
    const app = createApp();
    app.post("/v/:id", { schema: { body: Body, querystring: Query } }, (req, reply) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
      expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return reply.json({ name: req.parsedBody.name, tag: req.parsedQuery.tag });
    });
  });

  it("app.post(path, { schema, handler }) types both parsedBody and parsedQuery", () => {
    const app = createApp();
    app.post("/v/:id", {
      schema: { body: Body, querystring: Query },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
        expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
        return reply.json({ age: req.parsedBody.age });
      },
    });
  });

  it("app.route({ ... }) types both parsedBody and parsedQuery", () => {
    const app = createApp();
    app.route({
      method: "POST",
      url: "/v-route",
      schema: { body: Body, querystring: Query },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
        expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
        return reply.json({ name: req.parsedBody.name });
      },
    });
  });

  it("the plugin form types both parsedBody and parsedQuery", async () => {
    const app = createApp();
    await app.register(async (ctx) => {
      ctx.post("/v-plugin/:id", { schema: { body: Body, querystring: Query } }, (req, reply) => {
        expectTypeOf(req.parsedBody).toEqualTypeOf<BodyOut>();
        expectTypeOf(req.parsedQuery).toEqualTypeOf<QueryOut>();
        return reply.json({ name: req.parsedBody.name });
      });
    });
  });
});

// ─── app.route() must not degrade params inference ───
//
// `params` inferred as `{ id: string }` for `app.post('/users/:id', ...)` but
// fell back to `Record<string, string>` for the equivalent `app.route({ url })`,
// because `TypedRouteOptions` had no `url: T extends string` generic to feed
// `ExtractRouteParams<T>`. Same route, same framework, two different types.

describe("app.route() params inference", () => {
  it("infers a single param from the url literal", () => {
    const app = createApp();
    app.route({
      method: "GET",
      url: "/users/:id",
      handler(req, reply) {
        expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
        return reply.json({ id: req.params.id });
      },
    });
  });

  it("infers multiple params and matches the app.get() form exactly", () => {
    const app = createApp();
    app.route({
      method: "GET",
      url: "/users/:id/posts/:postId",
      handler(req, reply) {
        expectTypeOf(req.params).toEqualTypeOf<ExtractRouteParams<"/users/:id/posts/:postId">>();
        expectTypeOf(req.params).toEqualTypeOf<{ id: string; postId: string }>();
        return reply.json({ id: req.params.id, postId: req.params.postId });
      },
    });
  });

  it("infers a wildcard param", () => {
    const app = createApp();
    app.route({
      method: "GET",
      url: "/static/*",
      handler(req, reply) {
        expectTypeOf(req.params).toEqualTypeOf<{ "*": string }>();
        return reply.json({ path: req.params["*"] });
      },
    });
  });

  it("infers params alongside schema-derived body and query", () => {
    const app = createApp();
    app.route({
      method: "PUT",
      url: "/orgs/:orgId/members/:memberId",
      schema: { body: z.object({ role: z.string() }) },
      handler(req, reply) {
        expectTypeOf(req.params).toEqualTypeOf<{ orgId: string; memberId: string }>();
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ role: string }>();
        return reply.json({ org: req.params.orgId, role: req.parsedBody.role });
      },
    });
  });

  it("yields an empty params object for a parameterless url", () => {
    const app = createApp();
    app.route({
      method: "GET",
      url: "/health",
      handler(req, reply) {
        expectTypeOf(req.params).toEqualTypeOf<Record<never, never>>();
        return reply.json({ ok: true });
      },
    });
  });

  it("infers params in the plugin context form too", async () => {
    const app = createApp();
    await app.register(async (ctx) => {
      ctx.route({
        method: "DELETE",
        url: "/items/:itemId",
        handler(req, reply) {
          expectTypeOf(req.params).toEqualTypeOf<{ itemId: string }>();
          return reply.json({ deleted: req.params.itemId });
        },
      });
    });
  });
});

// ─── Handlers may return serializable data, not just Response ───

describe("RouteHandler return types", () => {
  it("accepts plain data, strings, Response, void and promises", () => {
    const app = createApp();
    app.get("/object", () => ({ message: "world" }));
    app.get("/string", () => "plain text");
    app.get("/array", () => [1, 2, 3]);
    app.get("/response", () => new Response("hi"));
    app.get("/void", () => {});
    app.get("/async-object", async () => ({ message: "world" }));
    expectTypeOf(app.get).toBeFunction();
  });
});

// ─── The documented forms infer parsedBody without a cast ───
// README.md and docs/quickstart.md (zod through app.route) and the rest-api
// template (TypeBox through app.post's options) used to cast
// `req.parsedBody as {...}`. These are the same calls, without the cast.

describe("documented examples infer parsedBody", () => {
  it("app.route with a zod body schema (README, quickstart)", () => {
    const app = createApp();
    app.route({
      method: "POST",
      url: "/users",
      schema: { body: z.object({ name: z.string().min(1), email: z.string().email() }) },
      handler(req, reply) {
        expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
        const { name, email } = req.parsedBody;
        return reply.status(201).json({ id: "1", name, email });
      },
    });
  });

  it("app.post options with a TypeBox body schema (rest-api template)", () => {
    const app = createApp();
    const CreateUserSchema = Type.Object({ name: Type.String(), email: Type.String() });
    app.post("/users", { schema: { body: CreateUserSchema } }, (req, reply) => {
      expectTypeOf(req.parsedBody).toEqualTypeOf<{ name: string; email: string }>();
      const { name, email } = req.parsedBody;
      return reply.status(201).json({ name, email });
    });
  });
});

// ─── upload() fields on the request ───

describe("upload() request fields", () => {
  it("types req.files and req.fields without a cast", () => {
    expectTypeOf<CelsianRequest["files"]>().toEqualTypeOf<UploadedFile[] | undefined>();
    expectTypeOf<CelsianRequest["fields"]>().toEqualTypeOf<Record<string, string> | undefined>();
  });
});

describe("validated handler params", () => {
  it("preserves callers that explicitly supply the original route type arguments", () => {
    const app = createApp();
    const schema = { params: Type.Object({ id: Type.String() }) };
    app.get<"/numbers/:id", unknown, unknown>("/numbers/:id", { schema }, (req) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
      return req.params;
    });
    app.route<unknown, unknown, "/other/:id">({
      method: "GET",
      url: "/other/:id",
      schema,
      handler(req) {
        expectTypeOf(req.params).toEqualTypeOf<{ id: string }>();
        return req.params;
      },
    });
  });

  it("uses TypeBox output across shorthand routes and transforms in route()", async () => {
    const app = createApp();
    const schema = { params: Type.Object({ id: Type.Integer() }) };
    app.get("/numbers/:id", { schema }, (req) => {
      expectTypeOf(req.params).toEqualTypeOf<{ id: number }>();
      return { id: req.params.id.toFixed(1) };
    });
    await app.register(
      (ctx) => {
        ctx.get("/numbers/:id", {
          schema,
          handler(req) {
            expectTypeOf(req.params).toEqualTypeOf<{ id: number }>();
            return { id: req.params.id.toFixed(1) };
          },
        });
        ctx.route({
          method: "GET",
          url: "/transformed/:id",
          schema: { params: z.object({ id: z.coerce.number() }).transform(({ id }) => ({ serial: id })) },
          handler(req) {
            expectTypeOf(req.params).toEqualTypeOf<{ serial: number }>();
            return req.params;
          },
        });
      },
      { prefix: "/plugin" },
    );

    for (const url of ["/numbers/4", "/plugin/numbers/4"]) {
      const response = await app.inject({ url });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "4.0" });
    }
    const response = await app.inject({ url: "/plugin/transformed/4" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ serial: 4 });
  });
});
