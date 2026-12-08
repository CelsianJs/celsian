// Fixture app for `celsian validate` / `celsian openapi`: routes with Zod
// schemas, a static route that outranks a param route, a wildcard catch-all,
// and no openapi() plugin (so the document is generated).

import { createApp } from "@celsian/core";
import { z } from "zod";

export default (() => {
  const app = createApp();
  app.post(
    "/users",
    { schema: { body: z.object({ name: z.string().min(1), email: z.string().email() }) } },
    (req) => req.parsedBody,
  );
  app.get(
    "/users/:id",
    {
      schema: {
        params: z.object({ id: z.string().regex(/^\d+$/) }),
        querystring: z.object({ expand: z.enum(["posts"]).optional() }),
      },
    },
    (req) => ({ id: req.params.id }),
  );
  app.get("/users/me", () => ({ me: true }));
  app.route({ method: "OPTIONS", url: "/*path", handler: () => new Response(null, { status: 204 }) });
  return app;
})();
