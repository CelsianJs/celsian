// @celsian/cli -- A document endpoint returning JSON with the wrong shape

import { createApp, openapi } from "@celsian/core";

export const app = createApp();
app.get("/ping", () => ({ pong: true }));
await app.register(
  async (ctx) => {
    ctx.addHook("onRequest", () =>
      Response.json({ openapi: "3.1.0", info: { title: "Fixture", version: "1" }, paths: [] }),
    );
    await ctx.register(openapi(), { encapsulate: false });
  },
  { prefix: "/v1" },
);
