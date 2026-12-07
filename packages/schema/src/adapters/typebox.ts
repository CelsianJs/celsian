// @celsian/schema, TypeBox adapter (first-class)
// Uses top-level await to load TypeBox dynamically (ESM-safe, no require())

import type { TSchema } from "@sinclair/typebox";
import type { Value as TypeBoxValue } from "@sinclair/typebox/value";
import { SchemaError } from "../errors.js";
import type { SchemaResult, StandardSchema } from "../standard.js";

// Pre-load TypeBox Value module at import time via top-level await.
// If @sinclair/typebox is not installed, Value stays null and
// validate() throws a descriptive error on first use.
let Value: typeof TypeBoxValue | null = null;
try {
  const mod = await import("@sinclair/typebox/value");
  Value = mod.Value;
} catch {
  // @sinclair/typebox not installed, will error at validate time
}

/** TypeBox's `Kind` symbol, without importing TypeBox where it is not installed. */
const TYPEBOX_KIND: symbol = Symbol.for("TypeBox.Kind");

/** Options for {@link fromTypeBox}. */
export interface TypeBoxAdapterOptions {
  /**
   * Strip properties the schema does not declare. Defaults to `true`.
   *
   * TypeBox's own default is to let unknown keys through, while Zod and Valibot
   * strip them. Because Celsian presents all three as interchangeable behind
   * `fromSchema()`, that divergence made a library swap silently change whether
   * `db.user.update({ data: validated })` was a mass-assignment hole. Celsian
   * therefore normalizes on the stripping behavior.
   *
   * Set to `false` to keep raw TypeBox semantics (unknown keys pass through).
   */
  stripUnknown?: boolean;
}

export function fromTypeBox<T>(typeboxSchema: unknown, options?: TypeBoxAdapterOptions): StandardSchema<T, T> {
  const stripUnknown = options?.stripUnknown ?? true;
  // A TypeBox schema is a JSON Schema object carrying TypeBox's Kind symbol.
  const schema = typeboxSchema as TSchema & Record<symbol, unknown>;

  return {
    validate(input: unknown): SchemaResult<T> {
      if (!Value) {
        throw new SchemaError(
          "@sinclair/typebox is required for TypeBox schema validation. Install it with: npm install @sinclair/typebox",
        );
      }
      try {
        // Value.Check is TypeBox's own verdict and much cheaper than walking
        // Value.Errors to completion, so the error list is only built for
        // input that fails. Both throw the same error for a schema they
        // cannot run, which the catch below reports.
        const errors = Value.Check(schema, input) ? [] : [...Value.Errors(schema, input)];
        if (errors.length === 0) {
          // Cast is only ever reached once Errors() is empty, so it upcasts a
          // value already known to conform, it never rescues invalid input.
          // For an Object schema it checks the value again and returns it as
          // it is, so that call is skipped.
          const cast = schema?.[TYPEBOX_KIND] === "Object" ? input : Value.Cast(schema, input);
          if (!stripUnknown) {
            return { success: true, data: cast as T };
          }
          // Cast returns the SAME reference when the input already conforms and
          // Clean mutates in place, so clone first: validation must never
          // mutate the caller's request body.
          return { success: true, data: Value.Clean(schema, Value.Clone(cast)) as T };
        }
        return {
          success: false,
          issues: errors.map((e) => ({
            message: e.message,
            path: e.path?.split("/").filter(Boolean),
          })),
        };
      } catch (e) {
        return { success: false, issues: [{ message: (e as Error).message }] };
      }
    },
    toJsonSchema(): Record<string, unknown> {
      // TypeBox schemas ARE JSON Schema
      return schema;
    },
    _input: undefined as unknown as T,
    _output: undefined as unknown as T,
  };
}
