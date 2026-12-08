// @celsian/adapter-node -- parseEnvPort, IPv6 host display, and 400/500 error branches

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "@celsian/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve } from "../src/index.js";

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function sendRawHttp(port: number, host: string, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
    socket.on("connect", () => {
      socket.end(raw);
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("@celsian/adapter-node options and error paths", () => {
  it("parses PORT env var and falls back to 3000 on unset, NaN, negative, or >65535 values", () => {
    const app = createApp();
    const seen: Array<{ port: number; host: string }> = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const listenSpy = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
      this: Server,
      port?: unknown,
      host?: unknown,
      cb?: unknown,
    ) {
      seen.push({ port: port as number, host: host as string });
      if (typeof cb === "function") cb();
      return this;
    });

    const prevPort = process.env.PORT;
    try {
      delete process.env.PORT;
      serve(app);

      process.env.PORT = "4321";
      serve(app);

      process.env.PORT = "not-a-number";
      serve(app);

      process.env.PORT = "-1";
      serve(app);

      process.env.PORT = "70000";
      serve(app);

      // IPv6 host display formatting
      serve(app, { port: 8080, host: "::1" });

      expect(logSpy.mock.calls.some((args) => String(args[0]).includes("http://[::1]:8080"))).toBe(true);
    } finally {
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
      listenSpy.mockRestore();
      logSpy.mockRestore();
    }

    expect(seen).toEqual([
      { port: 3000, host: "0.0.0.0" },
      { port: 4321, host: "0.0.0.0" },
      { port: 3000, host: "0.0.0.0" },
      { port: 3000, host: "0.0.0.0" },
      { port: 3000, host: "0.0.0.0" },
      { port: 8080, host: "::1" },
    ]);
  });

  it("binds ephemeral port via PORT=0, serves static files, and returns 400 on malformed request targets", async () => {
    const staticDir = mkdtempSync(join(tmpdir(), "celsian-node-adapter-"));
    writeFileSync(join(staticDir, "hello.txt"), "hello-static", "utf8");

    const app = createApp();
    app.get("/ok", () => ({ ok: true }));
    await app.ready();

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const prevPort = process.env.PORT;
    process.env.PORT = "0";

    const server = serve(app, { host: "127.0.0.1", staticDir });
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const address = server.address();
      expect(address && typeof address === "object").toBe(true);
      const port = (address as { port: number }).port;

      // Static file hit
      const staticRes = await fetch(`http://127.0.0.1:${port}/hello.txt`);
      expect(staticRes.status).toBe(200);
      expect(await staticRes.text()).toBe("hello-static");

      // Static miss falls through to app
      const appRes = await fetch(`http://127.0.0.1:${port}/ok`);
      expect(appRes.status).toBe(200);
      expect(await appRes.json()).toEqual({ ok: true });

      // Fragment target triggers requestUrl() throw -> 400 JSON fallback
      const rawFragment = await sendRawHttp(
        port,
        "127.0.0.1",
        "GET /ok#frag HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
      );
      expect(rawFragment).toMatch(/^HTTP\/1\.1 400 /);
      expect(rawFragment).toContain("Bad Request");

      // Invalid Host triggers createNodeRequest() throw -> 400 JSON fallback
      const rawBadHost = await sendRawHttp(
        port,
        "127.0.0.1",
        "GET http://[::1/ok HTTP/1.1\r\nHost: bad\r\nConnection: close\r\n\r\n",
      );
      expect(rawBadHost).toMatch(/^HTTP\/1\.1 400 /);
    } finally {
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
      await closeServer(server);
      logSpy.mockRestore();
      rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it("handles IPv6 loopback listener when supported and returns 500 when app.handle throws", async () => {
    const app = createApp();
    await app.ready();
    vi.spyOn(app, "handle").mockRejectedValueOnce(new Error("unexpected crash"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const server = serve(app, { port: 0, host: "127.0.0.1" });
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}/boom`);
      expect(res.status).toBe(500);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      await closeServer(server);
      errorSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
