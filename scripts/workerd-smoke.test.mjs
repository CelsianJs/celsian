// Local controls for the readiness protocol. The CI workerd job covers real Wrangler.
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

let directory;
let server;
let port;
let requests;
beforeEach(async () => {
  requests = 0;
  server = createServer((_req, res) => {
    requests++;
    res.end(JSON.stringify({ ok: true, runtime: "workerd" }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
  directory = await mkdtemp(join(tmpdir(), "workerd-smoke-"));
  await mkdir(join(directory, "scripts"));
  await copyFile(new URL("./workerd-smoke.mjs", import.meta.url), join(directory, "scripts/workerd-smoke.mjs"));
  await mkdir(join(directory, "examples/cloudflare-worker/node_modules/wrangler"), { recursive: true });
});

afterEach(async () => {
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
});

async function attempt(launcher) {
  await writeFile(join(directory, "examples/cloudflare-worker/node_modules/wrangler/index.js"), launcher);
  return promisify(execFile)(process.execPath, ["scripts/workerd-smoke.mjs"], {
    cwd: directory,
    env: { ...process.env, WORKERD_SMOKE_PORT: String(port) },
    timeout: 8000,
  });
}

it("reports a bind failure without probing the existing listener", async () => {
  await expect(attempt(`
    const server = require('node:net').createServer();
    server.on('error', err => process.exit(err.code === 'EADDRINUSE' ? 23 : 24));
    server.listen(Number(process.env.WORKERD_SMOKE_PORT), '127.0.0.1');
  `)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("Wrangler exited (23)") });
  expect(requests).toBe(0);
});

it("rejects a ready address serving another run's healthy response", async () => {
  await expect(attempt(`
    process.send(JSON.stringify({ event: 'DEV_SERVER_READY', ip: '127.0.0.1', port: Number(process.env.WORKERD_SMOKE_PORT) }));
    setInterval(() => {}, 1000);
  `)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("Unexpected worker health response") });
  expect(requests).toBe(1);
});
