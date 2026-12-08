// @celsian/adapter-node -- the body readers work after the framework parsed the body

import type { Server } from "node:http";
import { request as httpRequest } from "node:http";
import { afterEach, describe, it, vi } from "vitest";
import { bodyRereadApp, expectBodyReread } from "../../core/test/helpers/body-reread.js";

const servers: Server[] = [];
vi.mock("node:http", async (importOriginal) => {
  const http = await importOriginal<typeof import("node:http")>();
  return {
    ...http,
    createServer: (...args: Parameters<typeof http.createServer>) => {
      const server = http.createServer(...args);
      servers.push(server);
      return server;
    },
  };
});

const { serve } = await import("../src/index.js");

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe("adapter-node: reading the body after the framework parsed it", () => {
  it("replays the parsed body to every reader", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    serve(bodyRereadApp(), { host: "127.0.0.1", port: 0 });
    const server = servers[servers.length - 1];
    if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
    log.mockRestore();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no address");

    await expectBodyReread(
      (method, path, headers, body) =>
        new Promise((resolve, reject) => {
          const req = httpRequest({ host: "127.0.0.1", port: address.port, method, path, headers }, (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              text += chunk;
            });
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          });
          req.on("error", reject);
          req.end(body);
        }),
    );
  });
});
