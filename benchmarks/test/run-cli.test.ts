// benchmarks/test/run-cli.test.ts - run.ts end to end against a clean and a broken stand-in server.
//
// BENCH_SERVER_RUNNER swaps server-runner.ts for fixtures/fake-server.mjs. One
// repetition, fixed-count audit and a one-second measured pass per scenario.
// The numbers are never looked at.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RUN = fileURLToPath(new URL("../run.ts", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/fake-server.mjs", import.meta.url));

function runCli(
  mode: string,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", RUN, "--frameworks", "celsian"], {
      env: {
        ...process.env,
        BENCH_SERVER_RUNNER: FAKE,
        FAKE_SERVER_MODE: mode,
        BENCH_REPS: "1",
        BENCH_DURATION: "1",
        BENCH_WARMUP: "0",
        BENCH_CONNECTIONS: "2",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe.concurrent("run.ts", () => {
  it("reports results for a clean run", async () => {
    const { code, stdout, stderr } = await runCli("clean");
    expect(code, stderr).toBe(0);
    expect(stdout).toContain("COMPARATIVE BENCHMARK RESULTS");
    expect(stdout).toContain("All passes were clean");
    // Every repetition of every scenario, after validity is established.
    expect(stdout).toContain("### Per-repetition results");
    expect(stdout.match(/^\| CelsianJS {2}\| +1 \| +1 \| +[\d,]+ \|/gm)).toHaveLength(5);
    expect(stdout).toContain("### Fixture environment");
    const env = process.env.NODE_ENV === undefined ? "(unset)" : JSON.stringify(process.env.NODE_ENV);
    expect(stdout).toContain(`NODE_ENV=${env}, Node ${process.version}, @celsian/core 0.0.0-fake`);
  }, 60_000);

  it.each([
    ["no report", "no-info", "the fixture did not report its environment"],
    ["the wrong framework", "wrong-identity", 'reported framework "wrong", expected "celsian"'],
    ["an unresolved package version", "unresolved", 'package @celsian/core version "unknown" is missing or unresolved'],
    ["a malformed package map", "array-packages", "the fixture did not report its environment"],
  ])(
    "rejects a fixture environment report with %s",
    async (_label, mode, message) => {
      const { code, stdout, stderr } = await runCli(mode);
      expect(code).toBe(1);
      expect(stderr).toContain(message);
      expect(stdout).not.toMatch(/^\|/m);
    },
    60_000,
  );

  it("rejects a fixture whose environment changes between repetitions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-drift-"));
    try {
      const { code, stdout, stderr } = await runCli("drift", {
        BENCH_REPS: "2",
        FAKE_DRIFT_FILE: join(dir, "started"),
      });
      expect(code).toBe(1);
      expect(stderr).toContain('changed since its first start: NODE_ENV "drifted"');
      expect(stderr).toContain("@celsian/core 9.9.9-drifted, was 0.0.0-fake");
      expect(stdout).not.toMatch(/^\|/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it.each([
    ["buffered output that only arrives at shutdown", "buffered"],
    ["output written while answering the readiness poll", "poll-noise"],
    ["output written in the same chunk as the ready line", "after-ready"],
  ])(
    "reports no results or verdict for %s",
    async (_label, mode) => {
      const { code, stdout, stderr } = await runCli(mode);
      expect(code).toBe(1);
      expect(stderr).toContain("RUN INVALID");
      expect(stderr).toContain("outside the scenario checks (readiness poll, between scenarios or shutdown)");
      expect(stdout).not.toContain("COMPARATIVE BENCHMARK RESULTS");
      expect(stdout).not.toContain("VERDICT");
      expect(stdout).not.toContain("All passes were clean");
      expect(stdout).not.toMatch(/\d req\/s/);
      // No result table of any kind, including per-repetition rows.
      expect(stdout).not.toMatch(/^\|/m);
      expect(stdout).not.toContain("Per-repetition");
    },
    60_000,
  );
});
