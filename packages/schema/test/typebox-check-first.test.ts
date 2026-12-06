// @celsian/schema -- the TypeBox adapter checks before it builds errors
//
// validate() used to walk Value.Errors to completion on every input, valid or
// not. It now asks Value.Check first and builds the error list only for input
// that fails. The verdict, the issues, the stripping and the no-mutation
// guarantee must be exactly what they were.

import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { fromTypeBox } from "../src/adapters/typebox.js";

const User = Type.Object({
  name: Type.String({ minLength: 1 }),
  age: Type.Integer({ minimum: 0 }),
  role: Type.Union([Type.Literal("admin"), Type.Literal("user")]),
  tags: Type.Array(Type.String({ pattern: "^[a-z]+$" })),
  address: Type.Object({ city: Type.String() }),
});

describe("fromTypeBox validate()", () => {
  it("accepts valid input, strips unknown keys, and leaves the input alone", () => {
    const input = { name: "Ada", age: 36, role: "admin", tags: ["x"], address: { city: "L", zip: "1" }, extra: true };
    const result = fromTypeBox(User).validate(input);
    expect(result).toEqual({
      success: true,
      data: { name: "Ada", age: 36, role: "admin", tags: ["x"], address: { city: "L" } },
    });
    expect(input.extra).toBe(true);
    expect(input.address.zip).toBe("1");
  });

  it("rejects invalid input with every issue Value.Errors reports, in order", () => {
    const input = { name: "", age: -1.5, role: "root", tags: ["X1"], address: {} };
    const expected = [...Value.Errors(User, input)].map((e) => ({
      message: e.message,
      path: e.path.split("/").filter(Boolean),
    }));
    const result = fromTypeBox(User).validate(input);
    expect(result.success).toBe(false);
    expect(expected.length).toBeGreaterThan(4);
    expect(result.issues).toEqual(expected);
  });

  it("agrees with Value.Check on a spread of near-valid inputs", () => {
    const base = { name: "a", age: 1, role: "user", tags: ["a"], address: { city: "c" } };
    const variants: unknown[] = [
      base,
      { ...base, age: 1.5 },
      { ...base, role: "admin" },
      { ...base, role: "x" },
      { ...base, tags: [] },
      { ...base, tags: ["A"] },
      { ...base, address: { city: 1 } },
      { ...base, name: undefined },
      null,
      [],
      "string",
    ];
    for (const input of variants) {
      const result = fromTypeBox(User).validate(input);
      expect(result.success, JSON.stringify(input)).toBe(Value.Check(User, input));
      expect(result.success, JSON.stringify(input)).toBe([...Value.Errors(User, input)].length === 0);
    }
  });
});
