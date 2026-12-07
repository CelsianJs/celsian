// @celsian/cli -- Validation parity fixture with asynchronous registration

import { createApp } from "@celsian/core";
import { Type } from "@sinclair/typebox";

export const app = createApp({ router: { ignoreTrailingSlash: false } });

void app.register(
  async (ctx) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    ctx.get(
      "/numbers/:id",
      {
        schema: {
          params: Type.Object({ id: Type.Integer() }),
          querystring: Type.Object({ rows: Type.Array(Type.Integer()), active: Type.Boolean() }),
        },
      },
      (req) => ({ params: req.params, query: req.parsedQuery }),
    );
    ctx.get("/fixed", () => "fixed");
  },
  { prefix: "/v1" },
);
