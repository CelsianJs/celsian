// @celsian/cli -- OpenAPI at a custom path inside a plugin prefix

import { createApp, openapi } from "@celsian/core";

export const app = createApp();
app.get("/assets/openapi.json", () => ({
  openapi: "3.1.0",
  info: { title: "Archived API", version: "1" },
  paths: {},
}));
await app.register(openapi({ jsonPath: "/spec", uiPath: "/reference", title: "Custom API" }), { prefix: "/v1" });
app.get("/ping", () => ({ pong: true }));
