// @celsian/adapter-node -- serve() hands back its server so the caller can shut it down

import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../core/src/app.js";
import { serve } from "../src/index.js";

describe("adapter-node serve() handle", () => {
  it("returns the listening server, which closes cleanly", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = createApp();
    app.get("/ok", (_req, reply) => reply.json({ ok: true }));

    const server = serve(app, { port: 0, host: "127.0.0.1" });
    if (!server.listening) await once(server, "listening");
    const { port } = server.address() as AddressInfo;

    const res = await fetch(`http://127.0.0.1:${port}/ok`);
    expect(await res.json()).toEqual({ ok: true });

    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    expect(server.listening).toBe(false);
    await expect(fetch(`http://127.0.0.1:${port}/ok`)).rejects.toThrow();
    vi.restoreAllMocks();
  });
});
