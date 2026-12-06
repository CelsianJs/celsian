// @celsian/schema -- Type coercion for query strings and URL params

export function coerceString(value: string, targetType: "number"): number;
export function coerceString(value: string, targetType: "boolean"): boolean;
export function coerceString(value: string, targetType: "date"): Date;
export function coerceString(value: string, targetType: string): unknown;
export function coerceString(value: string, targetType: string): unknown {
  switch (targetType) {
    case "number": {
      const n = Number(value);
      if (Number.isNaN(n)) {
        throw new TypeError(`Cannot coerce "${value}" to number`);
      }
      return n;
    }
    case "boolean": {
      if (value === "true" || value === "1") return true;
      if (value === "false" || value === "0" || value === "") return false;
      throw new TypeError(`Cannot coerce "${value}" to boolean`);
    }
    case "date": {
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) {
        throw new TypeError(`Cannot coerce "${value}" to Date`);
      }
      return d;
    }
    default:
      return value;
  }
}

export function coerceQueryParams(
  query: Record<string, string>,
  schema: Record<string, "string" | "number" | "boolean" | "date">,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query)) {
    const targetType = schema[key];
    if (targetType && targetType !== "string") {
      result[key] = coerceString(value, targetType);
    } else {
      result[key] = value;
    }
  }
  return result;
}

type Scalar = "number" | "integer" | "boolean";

/** How to convert one key: a scalar, or an array of scalars. */
interface KeyCoercion {
  key: string;
  type: Scalar;
  array: boolean;
}

const SCALARS = new Set<unknown>(["number", "integer", "boolean"]);
const plans = new WeakMap<object, KeyCoercion[]>();

/** The keys of a JSON Schema object (TypeBox builds these) whose strings can be converted. */
function planFor(schema: object): KeyCoercion[] {
  let plan = plans.get(schema);
  if (plan !== undefined) return plan;
  plan = [];
  const properties = (schema as { properties?: unknown }).properties;
  if (properties !== null && typeof properties === "object") {
    for (const [key, property] of Object.entries(properties as Record<string, unknown>)) {
      if (property === null || typeof property !== "object") continue;
      const { type, items } = property as { type?: unknown; items?: { type?: unknown } };
      if (SCALARS.has(type)) plan.push({ key, type: type as Scalar, array: false });
      else if (type === "array" && items && SCALARS.has(items.type)) {
        plan.push({ key, type: items.type as Scalar, array: true });
      }
    }
  }
  plans.set(schema, plan);
  return plan;
}

/** `value` as `type`, or `value` unchanged when it does not read as one (validation then reports it). */
function convert(value: string, type: Scalar): unknown {
  if (type === "boolean") {
    if (value === "true" || value === "1") return true;
    if (value === "false" || value === "0") return false;
    return value;
  }
  if (value.trim() === "") return value;
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
}

/**
 * Convert the strings of a query string or path params to the types a JSON
 * Schema object (as TypeBox builds) declares for them, before validation: a
 * `number` or `integer` property from a numeric string, a `boolean` from
 * `true`/`false`/`1`/`0`, and an array of those from each element (a single
 * value becomes a one-element array). Anything that does not convert is left
 * as the string, so the validator reports it. Returns `values` itself when the
 * schema declares nothing to convert, and a converted copy otherwise.
 *
 * Schemas from other libraries are returned unchanged: Zod has
 * `z.coerce.number()` and Valibot a `transform` for this.
 */
export function coerceToSchema<T extends Record<string, unknown>>(values: T, schema: unknown): T {
  if (schema === null || typeof schema !== "object") return values;
  const plan = planFor(schema);
  if (plan.length === 0) return values;
  let out: Record<string, unknown> | undefined;
  for (const { key, type, array } of plan) {
    const raw = values[key];
    let next: unknown;
    if (typeof raw === "string") next = array ? [convert(raw, type)] : convert(raw, type);
    else if (array && Array.isArray(raw)) next = raw.map((v) => (typeof v === "string" ? convert(v, type) : v));
    else continue;
    if (out === undefined)
      out = Object.assign(Object.create(Object.getPrototypeOf(values)), values) as Record<string, unknown>;
    out[key] = next;
  }
  return (out ?? values) as T;
}
