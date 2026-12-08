import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { createProcedure, procedure } from "../src/procedure.js";

describe("ProcedureBuilder", () => {
  it("should build a query procedure", () => {
    const proc = procedure.query(async ({ input }) => {
      return { echo: input };
    });

    expect(proc.type).toBe("query");
    expect(proc.handler).toBeTypeOf("function");
    expect(proc.middlewares).toEqual([]);
  });

  it("should build a mutation procedure", () => {
    const proc = procedure.mutation(async ({ input }) => {
      return { created: input };
    });

    expect(proc.type).toBe("mutation");
  });

  it("should add input schema via auto-detect", () => {
    const zodLike = {
      safeParse(input: unknown) {
        return { success: true, data: input };
      },
      parse(input: unknown) {
        return input;
      },
    };

    const proc = procedure.input(zodLike).query(async ({ input }) => input);
    expect(proc.inputSchema?.validate("test")).toMatchObject({ success: true, data: "test" });
  });

  it("should add output schema", () => {
    const zodLike = {
      safeParse(input: unknown) {
        return { success: true, data: input };
      },
      parse(input: unknown) {
        return input;
      },
    };

    const proc = procedure.output(zodLike).query(async () => "test");
    expect(proc.outputSchema?.validate("test")).toMatchObject({ success: true, data: "test" });
  });

  it("should add middleware", () => {
    const mw = async ({ next }: { ctx: Record<string, unknown>; next: () => Promise<unknown> }) => next();

    const proc = procedure.use(mw).query(async () => "test");
    expect(proc.middlewares).toHaveLength(1);
  });

  it("should chain multiple middlewares", () => {
    const mw1 = async ({ next }: { ctx: Record<string, unknown>; next: () => Promise<unknown> }) => next();
    const mw2 = async ({ next }: { ctx: Record<string, unknown>; next: () => Promise<unknown> }) => next();

    const proc = procedure
      .use(mw1)
      .use(mw2)
      .query(async () => "test");
    expect(proc.middlewares).toHaveLength(2);
  });

  it("should execute handler", async () => {
    const proc = procedure.query(async ({ input }) => {
      return { result: ((input as { value?: number } | undefined)?.value ?? 0) * 2 };
    });

    const result = await proc.handler({
      input: { value: 21 } as unknown as void,
      ctx: { request: new Request("http://localhost/") },
    });
    expect(result).toEqual({ result: 42 });
  });

  it("should create procedure with shared middlewares", () => {
    const mw = async ({ next }: { ctx: Record<string, unknown>; next: () => Promise<unknown> }) => next();
    const builder = createProcedure(mw);

    const proc1 = builder.query(async () => "a");
    const proc2 = builder.mutation(async () => "b");

    expect(proc1.middlewares).toHaveLength(1);
    expect(proc2.middlewares).toHaveLength(1);
  });
});

// ─── RPC Type Inference Tests ───

describe("RPC procedure type inference", () => {
  // These used to read `procedure.input<{ name: string }>(zodLike)`, an explicit
  // annotation that hid the defect: `input<T>(schema: unknown)` had no inference
  // site, so `T` collapsed to `unknown` for every caller who did NOT annotate,
  // which is every caller in the docs. Passing a real schema is the spelling the
  // README ships, so it is the spelling under test.

  it("should type input in query handler from a real schema", () => {
    const proc = procedure.input(z.object({ name: z.string() })).query(async ({ input }) => {
      expectTypeOf(input).toEqualTypeOf<{ name: string }>();
      return { greeting: `Hello, ${input.name}` };
    });

    expectTypeOf(proc.type).toEqualTypeOf<"query">();
    expectTypeOf(proc.handler).returns.resolves.toEqualTypeOf<{ greeting: string }>();
  });

  it("should type output in mutation handler from a real .output() schema", () => {
    const proc = procedure
      .input(z.object({ a: z.number(), b: z.number() }))
      .output(z.object({ result: z.number() }))
      .mutation(async ({ input }) => {
        expectTypeOf(input).toEqualTypeOf<{ a: number; b: number }>();
        return { result: input.a + input.b };
      });

    expectTypeOf(proc.type).toEqualTypeOf<"mutation">();
    expectTypeOf(proc.handler).returns.resolves.toEqualTypeOf<{ result: number }>();
  });

  it("should default to unknown input when no .input() is called", () => {
    const proc = procedure.query(async ({ input }) => {
      expectTypeOf(input).toEqualTypeOf<unknown>();
      return { ok: true };
    });
    expect(proc.inputSchema).toBeUndefined();
  });
});
