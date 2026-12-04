// Run after pnpm build. Use the Wrangler installed with the Workers example.
import { fork, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./workerd-smoke-worker.mjs", import.meta.url));
const require = createRequire(new URL("../examples/cloudflare-worker/package.json", import.meta.url));
const host = "127.0.0.1";
const port = Number(process.env.WORKERD_SMOKE_PORT ?? 0);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid WORKERD_SMOKE_PORT");

const runId = randomUUID();
const grouped = process.platform !== "win32";
const child = fork(require.resolve("wrangler"), [
  "dev", worker, "--local", "--ip", host, "--port", String(port), "--inspector-port", "0",
  "--compatibility-date", "2025-05-01", "--var", `SMOKE_RUN:${runId}`,
], {
  detached: grouped,
  stdio: ["ignore", "inherit", "inherit", "ipc"],
  env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false" },
});

const stop = new AbortController();
const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]);
const interrupt = () => stop.abort(new Error("Smoke interrupted"));
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
child.once("error", error => stop.abort(error));
child.once("exit", (code, reason) => stop.abort(new Error(`Wrangler exited (${reason ?? code})`)));

// The ready event comes over this child's IPC channel and includes its bound port.
async function verify() {
  while (true) {
    const [raw] = await once(child, "message", { signal });
    const message = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (message.event !== "DEV_SERVER_READY") continue;
    if (message.ip !== host || !Number.isInteger(message.port) || message.port <= 0 ||
        message.port > 65535 || (port && message.port !== port)) {
      throw new Error("Wrangler bound an unexpected address");
    }
    const response = await fetch(`http://${host}:${message.port}/health`, { signal, redirect: "error" });
    const body = await response.json();
    if (response.status !== 200 || body.ok !== true || body.runtime !== "workerd" || body.runId !== runId) {
      throw new Error("Unexpected worker health response or run ID");
    }
    signal.throwIfAborted();
    return;
  }
}

async function cleanup() {
  if (!child.pid) return;
  if (!grouped) {
    if (child.exitCode === null && child.signalCode === null) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
    }
    return;
  }
  // Allow Wrangler to reap its workers first. Its group can still exist after
  // the CLI exits (including on startup errors), so also check for descendants.
  child.kill("SIGTERM");
  const deadline = Date.now() + 2000;
  while (true) {
    const force = Date.now() >= deadline;
    try {
      process.kill(-child.pid, force ? "SIGKILL" : 0);
    } catch (error) {
      if (error.code === "ESRCH") return;
      throw error;
    }
    if (force) return;
    await sleep(50);
  }
}

try {
  await verify();
} catch (error) {
  console.error("[workerd-smoke] FAIL:", signal.reason?.message ?? error.message);
  process.exitCode = 1;
} finally {
  await cleanup();
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
if (!process.exitCode) console.log("[workerd-smoke] PASS: launched worker returned its run ID and healthy status");
