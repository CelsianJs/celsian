// @celsian/cli -- Simulate an app from core before OpenAPI route metadata

import { createApp, type InjectOptions, openapi } from "@celsian/core";

const project = createApp();
project.get("/assets/openapi.json", () => ({ asset: "pending" }));
await project.register(openapi({ title: "Legacy API", jsonPath: "/api-openapi.json", ui: false }));

export const app = {
  getRoutes: () => project.getRoutes(),
  inject: (options: InjectOptions) => project.inject(options),
};
