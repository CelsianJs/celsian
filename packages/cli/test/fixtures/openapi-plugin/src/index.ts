// Fixture app for `celsian openapi`: registers the openapi() plugin with its
// own title, so the CLI must return the SERVED document, not a generated one.

import { createApp, openapi } from "@celsian/core";

export const app = createApp();
await app.register(openapi({ title: "Fixture API", version: "9.9.9", ui: false }));
app.get("/ping", () => ({ pong: true }));
