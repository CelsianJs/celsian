// @celsian/schema, fromTypeBox() on an Object schema skips Value.Cast for valid input
//
// TypeBox's Cast of a value that already conforms to an Object schema checks
// it again and returns the same reference, so validate() uses the input as
// the cast for Object schemas. These cases pin that the result still equals
// what the full Cast path gives (Cast, Clone, Clean) for valid input that
// nests every common kind, extra keys included, and that the input is left
// alone. A TypeBox release whose Cast started rewriting conforming objects
// would fail here.

import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { fromTypeBox } from "../src/adapters/typebox.js";

const Inner = Type.Intersect([
  Type.Object({ a: Type.String() }),
  Type.Object({ b: Type.Optional(Type.Number({ default: 5 })) }),
]);

const Schema = Type.Object({
  name: Type.String({ minLength: 1 }),
  tags: Type.Array(Type.String()),
  role: Type.Union([Type.Literal("admin"), Type.Literal("user")]),
  age: Type.Optional(Type.Integer({ default: 18 })),
  meta: Type.Record(Type.String(), Type.Number()),
  pair: Type.Tuple([Type.String(), Type.Number()]),
  inner: Inner,
  nested: Type.Object({ deep: Type.Object({ flag: Type.Boolean() }) }),
});

const VALID = [
  { name: "n", tags: [], role: "user", meta: {}, pair: ["x", 1], inner: { a: "y" }, nested: { deep: { flag: true } } },
  {
    name: "Grace",
    tags: ["a", "b"],
    role: "admin",
    age: 40,
    meta: { k: 1 },
    pair: ["p", 2],
    inner: { a: "z", b: 3, stray: 1 },
    nested: { deep: { flag: false, stray: "x" }, stray: 2 },
    extra: { anything: true },
  },
];

describe("fromTypeBox validate() on an Object schema", () => {
  it.each(VALID.map((input, i) => [i, input]))("matches the full Cast path for valid input %i", (_i, input) => {
    const before = structuredClone(input);
    const expected = Value.Clean(Schema, Value.Clone(Value.Cast(Schema, structuredClone(input))));

    const result = fromTypeBox(Schema).validate(input);

    expect(result.success).toBe(true);
    expect(result.success && result.data).toEqual(expected);
    expect(input).toEqual(before);
    expect(result.success && result.data).not.toBe(input);
  });

  it("keeps unknown keys, unchanged, with stripUnknown: false", () => {
    const input = VALID[1] as Record<string, unknown>;
    const result = fromTypeBox(Schema, { stripUnknown: false }).validate(input);
    expect(result.success && result.data).toEqual(Value.Cast(Schema, structuredClone(input)));
  });
});
