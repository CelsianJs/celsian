// @celsian/core -- the body readers work after the framework parsed the body
//
// The body parser reads the request body before the handler runs. It keeps the
// bytes, so `text()`, `json()`, `formData()`, `arrayBuffer()`, `blob()`,
// `bytes()`, `body` and `clone()` replay them instead of failing with "Body is
// unusable". Checked on serve() over a real socket and on the fetch path that
// Bun, Deno and Workers use (app.handle / app.inject). adapter-node has the
// same test in its own package.

import { afterEach, describe, it } from "vitest";
import { bodyRereadApp, expectBodyReread } from "./helpers/body-reread.js";
import { startServer, type TestServer } from "./helpers/raw-http.js";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("reading the body after the framework parsed it", () => {
  it("works on serve() over a real socket", async () => {
    server = await startServer(bodyRereadApp(), { shutdownTimeout: 200 });
    const live = server;
    await expectBodyReread(async (method, path, headers, body) => {
      const res = await live.send({ method, path, headers, body });
      return { status: res.status, body: res.body };
    });
  });

  it("works on the fetch path (app.handle with a Web Request)", async () => {
    const app = bodyRereadApp();
    await expectBodyReread(async (method, path, headers, body) => {
      const res = await app.handle(new Request(`http://localhost${path}`, { method, headers, body }));
      return { status: res.status, body: await res.text() };
    });
  });

  it("works through app.inject()", async () => {
    const app = bodyRereadApp();
    await expectBodyReread(async (method, url, headers, payload) => {
      const res = await app.inject({ method: method as "POST", url, headers, payload });
      return { status: res.status, body: await res.text() };
    });
  });
});
