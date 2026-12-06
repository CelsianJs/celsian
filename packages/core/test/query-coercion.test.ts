// @celsian/core -- query strings and path params meet a TypeBox schema's types
//
// They arrive as strings. A TypeBox (JSON Schema) querystring or params schema
// that declares a number, integer or boolean gets them converted before
// validation, so `?page=3` passes `Type.Number()` and the handler sees 3.
// A value that does not convert still fails with 400. Zod and Valibot keep
// their own coercion (`z.coerce.number()`), so a plain `z.number()` still
// rejects the string.

import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.js";

function app() {
  const a = createApp();
  a.get(
    "/items",
    {
      schema: {
        querystring: Type.Object({
          page: Type.Number(),
          limit: Type.Optional(Type.Integer({ maximum: 100 })),
          archived: Type.Optional(Type.Boolean()),
          tag: Type.Optional(Type.Array(Type.String())),
        }),
      },
    },
    (req) => ({ query: req.query, parsed: req.parsedQuery }),
  );
  a.get("/users/:id", { schema: { params: Type.Object({ id: Type.Integer() }) } }, (req) => ({
    id: req.params.id,
    type: typeof req.params.id,
  }));
  a.get("/zod", { schema: { querystring: z.object({ page: z.number() }) } }, (req) => req.query);
  a.get("/zod-coerce", { schema: { querystring: z.object({ page: z.coerce.number() }) } }, (req) => req.query);
  return a;
}

describe("query string coercion for TypeBox schemas", () => {
  it("passes ?page=3 to Type.Number() as the number 3", async () => {
    const res = await app().inject({ url: "/items?page=3&limit=20&archived=false" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { query: unknown; parsed: unknown };
    expect(body.query).toEqual({ page: 3, limit: 20, archived: false });
    expect(body.parsed).toEqual(body.query);
  });

  it("still rejects a value that is not a number, and a number the schema refuses", async () => {
    const a = app();
    expect((await a.inject({ url: "/items?page=abc" })).status).toBe(400);
    expect((await a.inject({ url: "/items?page=1&limit=2.5" })).status).toBe(400);
    expect((await a.inject({ url: "/items?page=1&limit=500" })).status).toBe(400);
    expect((await a.inject({ url: "/items?page=1&archived=maybe" })).status).toBe(400);
  });

  it("leaves string properties as strings", async () => {
    const res = await app().inject({ url: "/items?page=1&tag=1&tag=2" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { query: unknown }).query).toEqual({ page: 1, tag: ["1", "2"] });
  });

  it("converts a path param declared Type.Integer()", async () => {
    const a = app();
    const res = await a.inject({ url: "/users/42" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 42, type: "number" });
    expect((await a.inject({ url: "/users/forty-two" })).status).toBe(400);
  });

  it("leaves Zod to its own coercion", async () => {
    const a = app();
    expect((await a.inject({ url: "/zod?page=3" })).status).toBe(400);
    const coerced = await a.inject({ url: "/zod-coerce?page=3" });
    expect(coerced.status).toBe(200);
    expect(await coerced.json()).toEqual({ page: 3 });
  });
});
