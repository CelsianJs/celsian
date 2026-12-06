import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { coerceQueryParams, coerceString, coerceToSchema } from "../src/coerce.js";

describe("coerceString", () => {
  it("should coerce string to number", () => {
    expect(coerceString("42", "number")).toBe(42);
    expect(coerceString("3.14", "number")).toBe(3.14);
    expect(coerceString("-10", "number")).toBe(-10);
    expect(coerceString("0", "number")).toBe(0);
  });

  it("should throw for invalid number", () => {
    expect(() => coerceString("abc", "number")).toThrow('Cannot coerce "abc" to number');
  });

  it("should coerce string to boolean", () => {
    expect(coerceString("true", "boolean")).toBe(true);
    expect(coerceString("1", "boolean")).toBe(true);
    expect(coerceString("false", "boolean")).toBe(false);
    expect(coerceString("0", "boolean")).toBe(false);
    expect(coerceString("", "boolean")).toBe(false);
  });

  it("should throw for invalid boolean", () => {
    expect(() => coerceString("yes", "boolean")).toThrow('Cannot coerce "yes" to boolean');
  });

  it("should coerce string to date", () => {
    const date = coerceString("2026-01-15", "date") as Date;
    expect(date).toBeInstanceOf(Date);
    expect(date.getFullYear()).toBe(2026);
  });

  it("should throw for invalid date", () => {
    expect(() => coerceString("not-a-date", "date")).toThrow('Cannot coerce "not-a-date" to Date');
  });

  it("should return string as-is for unknown type", () => {
    expect(coerceString("hello", "string")).toBe("hello");
    expect(coerceString("hello", "unknown")).toBe("hello");
  });
});

describe("coerceQueryParams", () => {
  it("should coerce multiple query params", () => {
    const result = coerceQueryParams(
      { page: "1", limit: "10", active: "true", name: "john" },
      { page: "number", limit: "number", active: "boolean", name: "string" },
    );

    expect(result).toEqual({
      page: 1,
      limit: 10,
      active: true,
      name: "john",
    });
  });

  it("should leave unspecified params as strings", () => {
    const result = coerceQueryParams({ page: "1", extra: "value" }, { page: "number" });

    expect(result).toEqual({
      page: 1,
      extra: "value",
    });
  });
});

describe("coerceToSchema", () => {
  const Query = Type.Object({
    page: Type.Number(),
    limit: Type.Optional(Type.Integer()),
    active: Type.Optional(Type.Boolean()),
    ids: Type.Optional(Type.Array(Type.Number())),
    q: Type.Optional(Type.String()),
  });

  it("converts the strings a TypeBox schema declares as numbers, integers and booleans", () => {
    expect(coerceToSchema({ page: "3", limit: "10", active: "true", q: "7" }, Query)).toEqual({
      page: 3,
      limit: 10,
      active: true,
      q: "7",
    });
    expect(coerceToSchema({ page: "0", active: "0" }, Query)).toEqual({ page: 0, active: false });
  });

  it("converts each element of an array, and wraps a single value", () => {
    expect(coerceToSchema({ page: "1", ids: ["1", "2"] }, Query)).toEqual({ page: 1, ids: [1, 2] });
    expect(coerceToSchema({ page: "1", ids: "5" }, Query)).toEqual({ page: 1, ids: [5] });
  });

  it("leaves what does not convert as the string, for the validator to reject", () => {
    expect(coerceToSchema({ page: "abc", active: "yes" }, Query)).toEqual({ page: "abc", active: "yes" });
    expect(coerceToSchema({ page: "" }, Query)).toEqual({ page: "" });
    expect(coerceToSchema({ page: "Infinity" }, Query)).toEqual({ page: "Infinity" });
  });

  it("returns the same object when nothing converts, and never mutates the input", () => {
    const strings = { q: "x" };
    expect(coerceToSchema(strings, Type.Object({ q: Type.String() }))).toBe(strings);
    const input = { page: "2" };
    coerceToSchema(input, Query);
    expect(input).toEqual({ page: "2" });
  });

  it("keeps a null-prototype query object null-prototype", () => {
    const query = Object.assign(Object.create(null), { page: "4" }) as Record<string, unknown>;
    const out = coerceToSchema(query, Query);
    expect(Object.getPrototypeOf(out)).toBe(null);
    expect(out.page).toBe(4);
  });

  it("leaves values alone for schemas that are not JSON Schema objects", () => {
    const zodLike = { _def: {}, shape: { page: {} } };
    const values = { page: "3" };
    expect(coerceToSchema(values, zodLike)).toBe(values);
    expect(coerceToSchema(values, null)).toBe(values);
  });
});
