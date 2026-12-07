// @celsian/schema -- Valibot adapter

import { valibotToJsonSchema } from "../json-schema.js";
import type { SchemaResult, StandardSchema } from "../standard.js";

/** A Valibot issue as this adapter reads it. */
interface ValibotIssue {
  message: string;
  path?: unknown[];
}

/** The parts of a Valibot schema this adapter reads: the Standard Schema hook, or the pre-0.31 methods. */
interface ValibotLike {
  "~standard"?: {
    validate?: (input: unknown) => { value?: unknown; issues?: readonly ValibotIssue[] } | Promise<unknown>;
  };
  _parse?: (input: unknown) => LegacyResult | undefined;
  safeParse?: (input: unknown) => LegacyResult | undefined;
}

interface LegacyResult {
  success?: boolean;
  output?: unknown;
  data?: unknown;
  issues?: ValibotIssue[];
}

/** The key of a Valibot path item (`{ key }`), or the item itself. */
function pathKey(item: unknown): unknown {
  return typeof item === "object" && item !== null ? (item as { key?: unknown }).key : item;
}

export function fromValibot<T>(valibotSchema: unknown): StandardSchema<T, T> {
  const schema = valibotSchema as ValibotLike;
  return {
    validate(input: unknown): SchemaResult<T> {
      // Modern valibot (>=0.31, including the 1.x series) schemas expose NEITHER
      // `_parse` NOR `safeParse` as methods on the schema -- they only implement the
      // Standard Schema spec via `~standard.validate()`. detect.ts routes schemas here
      // specifically because `~standard` is present, so it must be tried first; the
      // `_parse`/`safeParse` branch below only exists for legacy/custom valibot-like
      // objects that predate the Standard Schema contract.
      const standard = schema?.["~standard"];
      if (standard && typeof standard.validate === "function") {
        const result = standard.validate(input);
        if (result instanceof Promise) {
          // Async valibot schemas (e.g. async `check`/`checkAsync` pipe actions)
          // can't be resolved through this synchronous interface -- fail loud
          // instead of returning a bogus result or leaving a dangling Promise.
          return {
            success: false,
            issues: [{ message: "Async Valibot schemas are not supported by validate() -- use a synchronous schema." }],
          };
        }
        if (result.issues) {
          return {
            success: false,
            issues: result.issues.map((i) => ({
              message: i.message,
              path: i.path?.map(pathKey) as (string | number)[] | undefined,
            })),
          };
        }
        return { success: true, data: result.value as T };
      }

      try {
        const result = schema._parse?.(input) ?? schema.safeParse?.(input);
        if (!result) {
          return { success: false, issues: [{ message: "Unknown valibot schema format" }] };
        }
        if (result.success !== false && !result.issues) {
          return { success: true, data: (result.output ?? result.data) as T };
        }
        return {
          success: false,
          issues: (result.issues || []).map((i) => ({
            message: i.message,
            path: i.path?.map((p) => (p as { key: string | number }).key),
          })),
        };
      } catch (e) {
        return { success: false, issues: [{ message: (e as Error).message }] };
      }
    },
    toJsonSchema(): Record<string, unknown> {
      // Valibot's own JSON Schema converter lives in a separate package
      // (`@valibot/to-json-schema`), which Celsian cannot depend on, so this
      // reads Valibot's internal schema representation directly. It used to
      // return a bare `{ type: "object" }`, which documented no fields at all.
      return valibotToJsonSchema(schema);
    },
    _input: undefined as unknown as T,
    _output: undefined as unknown as T,
  };
}
