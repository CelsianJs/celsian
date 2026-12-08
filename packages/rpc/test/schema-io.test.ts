// @celsian/rpc -- the handler sees validated input; output schemas are enforced
//
// Both were untested at the handler boundary: handing the handler the RAW input
// (skipping the schema's output), or skipping output validation, left the whole
// suite green.

import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { json } from "../../core/test/helpers/json.js";
import { procedure } from "../src/procedure.js";
import { RPCHandler, router } from "../src/router.js";
import { encode } from "../src/wire.js";

const call = (handler: RPCHandler, path: string, input: unknown) =>
  handler.handle(
    new Request(`http://localhost/_rpc/${path}?input=${encodeURIComponent(JSON.stringify(encode(input)))}`),
  );

describe("RPC schema input and output", () => {
  it("passes the schema's OUTPUT to the handler: defaults applied, unknown keys stripped", async () => {
    let seen: unknown;
    const handler = new RPCHandler(
      router({
        zod: procedure.input(z.object({ page: z.number().default(1) })).query(({ input }) => {
          seen = input;
          return input;
        }),
        typebox: procedure.input(Type.Object({ name: Type.String() })).query(({ input }) => {
          seen = input;
          return input;
        }),
      }),
    );

    expect((await call(handler, "zod", {})).status).toBe(200);
    expect(seen).toEqual({ page: 1 });

    // A mass-assignment guard: `role` is not in the schema and must not reach the handler.
    expect((await call(handler, "typebox", { name: "Ada", role: "admin" })).status).toBe(200);
    expect(seen).toEqual({ name: "Ada" });
  });

  it("answers 500 OUTPUT_VALIDATION_ERROR when the handler returns what .output() forbids", async () => {
    const handler = new RPCHandler(
      router({
        good: procedure.output(z.object({ id: z.number() })).query(() => ({ id: 1 })),
        bad: procedure.output(z.object({ id: z.number() })).query(() => ({ id: "not-a-number" }) as never),
      }),
    );

    expect((await call(handler, "good", undefined)).status).toBe(200);
    const bad = await call(handler, "bad", undefined);
    expect(bad.status).toBe(500);
    expect((await json<{ error: { code: string } }>(bad)).error.code).toBe("OUTPUT_VALIDATION_ERROR");
  });
});
