// benchmarks/run.ts - Comparative benchmark: CelsianJS vs Express vs Fastify vs Hono
//
// Usage: npx tsx benchmarks/run.ts
//        npx tsx benchmarks/run.ts --frameworks celsian,express
//        BENCH_REPS=7 BENCH_DURATION=10 npx tsx benchmarks/run.ts
//
// Methodology (see RESULTS.md for the write-up):
//   1. Every framework runs in its OWN child process (server-runner.ts), so the
//      server never shares a V8 heap, JIT state or event loop with autocannon.
//   2. The OS picks each server's port. The server reports the port its own
//      socket bound, then is polled until it answers. No sleeping.
//   3. Every measured pass is preceded by a discarded warmup pass on the SAME
//      endpoint. The warmup also audits the full response contract on every
//      response it receives (BENCH_WARMUP=0 runs a short fixed-count audit
//      instead).
//   4. Each (framework, scenario) pair is measured BENCH_REPS times (default 5).
//      We report the median, the sample standard deviation and a 95% confidence
//      interval of the mean (Student t). Numbers are rounded to the nearest 100
//      req/s: the harness cannot resolve finer than that.
//   5. Framework order is reshuffled every repetition, so no framework
//      systematically absorbs thermal or warm-up bias.
//   6. Every response in every pass must carry the scenario's exact status and
//      body. Keep-alive probes before the warmup, between the passes and after
//      the measured pass check headers and framing as well (harness.ts).
//      Errors, timeouts, resets, a sent/answered gap larger than the requests
//      a pass can legitimately leave in flight, contract breaks, or
//      any fixture output on stdout/stderr from ready until its pipes close
//      (unequal logging) make the run invalid. An invalid run prints the
//      failures and exits non-zero, with no result tables, per-repetition
//      numbers or verdict.
//   7. A valid run also prints every repetition's req/s, p50 and p99, and each
//      fixture's effective NODE_ENV, Node version and package versions, as the
//      fixture process itself reports them. Fixtures must agree on NODE_ENV.
//
// BENCH_SERVER_RUNNER replaces server-runner.ts with another entry point that
// takes the same arguments. The harness self-tests use it to run broken servers.
//
// Memory is deliberately NOT measured here. All load runs against a child
// process while autocannon lives in this one, and a per-framework RSS number is
// only meaningful in a fresh, isolated process: use `benchmarks/mem.ts`.

import os from "node:os";
import { fileURLToPath } from "node:url";
import autocannon from "autocannon";
import { frameworks as allFrameworks, type FrameworkDef } from "./frameworks.js";
import {
  auditedLoadOptions,
  checkFixtureInfo,
  checkLoadResult,
  checkProbe,
  diffFixtureInfo,
  distinctNodeEnvs,
  type FixtureInfo,
  formatNodeEnv,
  type HarnessConfig,
  inFlightAllowance,
  loadOptions,
  newAudit,
  probe,
  readConfig,
  type Scenario,
  type ServerProcess,
  scenarios,
  selectFrameworks,
  startServerProcess,
} from "./harness.js";

// --- Configuration ---

let config: HarnessConfig;
try {
  config = readConfig(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}
const { connections: CONNECTIONS, duration: DURATION, warmup: WARMUP, reps: REPS } = config;

const RUNNER = process.env.BENCH_SERVER_RUNNER || fileURLToPath(new URL("./server-runner.ts", import.meta.url));

/** Fixed request count for the contract audit when BENCH_WARMUP=0. */
const AUDIT_REQUESTS = Math.max(200, CONNECTIONS * 20);

// --- Statistics ---

/** Student t, two-sided 95%, indexed by degrees of freedom. */
const T95: Record<number, number> = {
  1: 12.706,
  2: 4.303,
  3: 3.182,
  4: 2.776,
  5: 2.571,
  6: 2.447,
  7: 2.365,
  8: 2.306,
  9: 2.262,
  10: 2.228,
  11: 2.201,
  12: 2.179,
  13: 2.16,
  14: 2.145,
  15: 2.131,
  20: 2.086,
  25: 2.06,
  30: 2.042,
};

function tCritical(df: number): number {
  if (df <= 0) return Number.NaN;
  if (T95[df] !== undefined) return T95[df];
  const keys = Object.keys(T95)
    .map(Number)
    .sort((a, b) => a - b);
  for (const k of keys) if (df < k) return T95[k] as number;
  return 1.96;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Sample standard deviation (n-1). */
function stddev(xs: number[]): number {
  if (xs.length < 2) return Number.NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** Half-width of the 95% confidence interval of the mean. */
function ci95(xs: number[]): number {
  if (xs.length < 2) return Number.NaN;
  return (tCritical(xs.length - 1) * stddev(xs)) / Math.sqrt(xs.length);
}

interface Stats {
  n: number;
  median: number;
  mean: number;
  sd: number;
  ci: number;
  min: number;
  max: number;
  /** relative standard deviation, as a percentage of the mean */
  rsdPct: number;
}

function summarize(xs: number[]): Stats {
  const m = mean(xs);
  const sd = stddev(xs);
  return {
    n: xs.length,
    median: median(xs),
    mean: m,
    sd,
    ci: ci95(xs),
    min: Math.min(...xs),
    max: Math.max(...xs),
    rsdPct: (sd / m) * 100,
  };
}

// --- Formatting ---

/** Round to the nearest 100 req/s. Reporting finer than that is false precision. */
function rps(n: number): string {
  if (!Number.isFinite(n)) return "n/a";
  return (Math.round(n / 100) * 100).toLocaleString("en-US");
}

function num(n: number, d = 1): string {
  if (!Number.isFinite(n)) return "n/a";
  return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function pad(s: string, len: number, right = true): string {
  return right ? s + " ".repeat(Math.max(0, len - s.length)) : " ".repeat(Math.max(0, len - s.length)) + s;
}

// --- Process + readiness helpers ---

/** Loader flags this process was started with (tsx), reused for the child. */
function childExecArgv(): string[] {
  const argv = [...process.execArgv];
  const evalIdx = argv.indexOf("--eval");
  return evalIdx >= 0 ? argv.slice(0, evalIdx) : argv;
}

function startFixture(fw: FrameworkDef): Promise<ServerProcess> {
  return startServerProcess({
    label: fw.label,
    args: [...childExecArgv(), RUNNER, fw.id, "0"],
    port: 0,
    readyPath: "/json",
  });
}

// --- Load generation ---

interface Sample {
  rep: number;
  /** 1-based position of this framework in that repetition's shuffled order. */
  slot: number;
  requestsPerSec: number;
  latencyP50: number;
  latencyP99: number;
  throughputMBps: number;
}

interface Violation {
  framework: string;
  scenario: string;
  rep: number;
  detail: string;
}

const violations: Violation[] = [];

function record(fw: FrameworkDef, scenario: string, rep: number, phase: string, problems: string[]): void {
  if (problems.length > 0) {
    violations.push({ framework: fw.label, scenario, rep, detail: `${phase}: ${problems.join(", ")}` });
  }
}

async function measure(
  fw: FrameworkDef,
  server: ServerProcess,
  s: Scenario,
  rep: number,
  slot: number,
): Promise<Sample> {
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const outputBefore = server.outputSinceReady();
  const boundary = async (phase: string) => {
    if (server.exited()) throw new Error(`${fw.label} server exited during "${s.name}".\n${server.describeOutput()}`);
    record(fw, s.name, rep, phase, checkProbe(s, await probe(baseUrl, s)));
  };

  const before = checkProbe(s, await probe(baseUrl, s));
  if (before.length > 0) {
    throw new Error(`${fw.label} ${s.name}: response does not match the scenario contract: ${before.join("; ")}`);
  }

  // Discarded warmup pass on the exact endpoint we are about to measure. Its
  // numbers are thrown away, its failures are not: it checks the full response
  // contract on every response the load connections receive.
  const audit = newAudit();
  const warmup = auditedLoadOptions(
    baseUrl,
    s,
    WARMUP > 0 ? { duration: WARMUP } : { amount: AUDIT_REQUESTS },
    CONNECTIONS,
    audit,
  );
  record(fw, s.name, rep, "warmup", checkLoadResult(s, await autocannon(warmup), inFlightAllowance(warmup), audit));
  await boundary("probe after warmup");

  const measured = loadOptions(baseUrl, s, { duration: DURATION }, CONNECTIONS);
  const r = await autocannon(measured);
  record(fw, s.name, rep, "measured", checkLoadResult(s, r, inFlightAllowance(measured)));
  await boundary("probe after measured pass");

  // Fixtures are configured not to log per request. Output under load means
  // one framework is paying for logging the others are not. Output that
  // arrives later is caught when the fixture stops.
  const written = server.outputSinceReady() - outputBefore;
  if (written > 0) {
    record(fw, s.name, rep, "output", [
      `server wrote ${written} bytes to stdout/stderr during this scenario:\n${server.describeOutput()}`,
    ]);
  }

  return {
    rep,
    slot,
    requestsPerSec: r.requests.average,
    latencyP50: r.latency.p50,
    latencyP99: r.latency.p99,
    throughputMBps: r.throughput.average / 1024 / 1024,
  };
}

// --- Orchestration ---

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/** samples[frameworkLabel][scenarioName] = one Sample per repetition */
type SampleStore = Map<string, Map<string, Sample[]>>;

function push(store: SampleStore, fw: string, scenario: string, sample: Sample): void {
  let byScenario = store.get(fw);
  if (!byScenario) {
    byScenario = new Map();
    store.set(fw, byScenario);
  }
  const list = byScenario.get(scenario);
  if (list) list.push(sample);
  else byScenario.set(scenario, [sample]);
}

function statsFor(store: SampleStore, fw: string, scenario: string): Stats | undefined {
  const samples = store.get(fw)?.get(scenario);
  if (!samples || samples.length === 0) return undefined;
  return summarize(samples.map((s) => s.requestsPerSec));
}

function latencyMedians(store: SampleStore, fw: string, scenario: string): { p50: number; p99: number } {
  const samples = store.get(fw)?.get(scenario) ?? [];
  return { p50: median(samples.map((s) => s.latencyP50)), p99: median(samples.map((s) => s.latencyP99)) };
}

// --- Reporting ---

function printFixtures(selected: FrameworkDef[], infos: Map<string, FixtureInfo>): void {
  console.log("### Fixture environment\n");
  console.log("As reported by each fixture process.\n");
  for (const fw of selected) {
    const info = infos.get(fw.id);
    if (!info) continue;
    const pkgs = Object.entries(info.packages)
      .map(([name, v]) => `${name} ${v}`)
      .join(", ");
    console.log(`  ${pad(fw.label, 10)} NODE_ENV=${formatNodeEnv(info.nodeEnv)}, Node ${info.node}, ${pkgs}`);
  }
  console.log("");
}

function printPerRep(store: SampleStore, selected: FrameworkDef[]): void {
  console.log("### Per-repetition results\n");
  console.log("Slot is the framework's position in that repetition's shuffled order. req/s rounded to 100.\n");
  for (const scenario of scenarios) {
    console.log(`#### ${scenario.name}\n`);
    console.log("| Framework  | Rep | Slot |    req/s | p50 ms | p99 ms |");
    console.log("| ---------- | --: | ---: | -------: | -----: | -----: |");
    for (const fw of selected) {
      for (const s of store.get(fw.label)?.get(scenario.name) ?? []) {
        console.log(
          `| ${pad(fw.label, 10)} | ${pad(String(s.rep), 3, false)} | ${pad(String(s.slot), 4, false)} | ${pad(rps(s.requestsPerSec), 8, false)} | ${pad(num(s.latencyP50), 6, false)} | ${pad(num(s.latencyP99), 6, false)} |`,
        );
      }
    }
    console.log("");
  }
}

function printTables(store: SampleStore, selected: FrameworkDef[]): void {
  console.log("\n===================================================");
  console.log("  COMPARATIVE BENCHMARK RESULTS");
  console.log(`  ${CONNECTIONS} connections, ${DURATION}s measured (+${WARMUP}s discarded warmup), n=${REPS}`);
  console.log("  req/s rounded to the nearest 100. CI = 95% confidence interval of the mean.");
  console.log("===================================================\n");

  for (const scenario of scenarios) {
    console.log(`### ${scenario.name}\n`);
    console.log("| Framework  | Median req/s |  +/- CI | SD (%) | Min .. Max          | p50 ms | p99 ms |");
    console.log("| ---------- | -----------: | ------: | -----: | ------------------- | -----: | -----: |");

    const rows = selected
      .map((fw) => ({ fw, st: statsFor(store, fw.label, scenario.name) }))
      .filter((r): r is { fw: FrameworkDef; st: Stats } => r.st !== undefined)
      .sort((a, b) => b.st.median - a.st.median);

    for (const { fw, st } of rows) {
      const lat = latencyMedians(store, fw.label, scenario.name);
      console.log(
        `| ${pad(fw.label, 10)} | ${pad(rps(st.median), 12, false)} | ${pad(rps(st.ci), 7, false)} | ${pad(num(st.rsdPct), 6, false)} | ${pad(`${rps(st.min)} .. ${rps(st.max)}`, 19, false)} | ${pad(num(lat.p50), 6, false)} | ${pad(num(lat.p99), 6, false)} |`,
      );
    }
    console.log("");
  }

  // Head-to-head vs Express, with an explicit overlap check.
  const celsian = selected.find((f) => f.id === "celsian");
  const express = selected.find((f) => f.id === "express");
  if (celsian && express) {
    console.log("### CelsianJS vs Express (per scenario)\n");
    console.log("| Scenario             |    Ratio | Verdict                       |");
    console.log("| -------------------- | -------: | ----------------------------- |");
    for (const s of scenarios) {
      const c = statsFor(store, celsian.label, s.name);
      const e = statsFor(store, express.label, s.name);
      if (!c || !e) continue;
      const ratio = c.median / e.median;
      const overlap = c.mean - c.ci <= e.mean + e.ci && e.mean - e.ci <= c.mean + c.ci;
      const verdict = overlap ? "inconclusive (CIs overlap)" : ratio > 1 ? "CelsianJS faster" : "Express faster";
      console.log(`| ${pad(s.name, 20)} | ${pad(`${num(ratio, 2)}x`, 8, false)} | ${pad(verdict, 29)} |`);
    }
    console.log("");
  }

  console.log("### Memory Usage\n");
  console.log("Measured separately (isolated process, absolute RSS). Run:");
  console.log(
    "  for fw in celsian express fastify hono; do NODE_OPTIONS=--expose-gc npx tsx benchmarks/mem.ts $fw; done\n",
  );
}

function printReliability(store: SampleStore, selected: FrameworkDef[], load: number[][]): void {
  console.log("### Measurement conditions\n");
  console.log(`  CPUs: ${os.cpus().length} (${os.cpus()[0]?.model ?? "unknown"})`);
  console.log(`  Load average at start: ${load[0]?.map((n) => n.toFixed(2)).join(", ")}`);
  console.log(`  Load average at end:   ${load[1]?.map((n) => n.toFixed(2)).join(", ")}`);

  let worst = 0;
  let unmeasurable = false;
  for (const fw of selected) {
    for (const s of scenarios) {
      const st = statsFor(store, fw.label, s.name);
      if (!st) continue;
      if (Number.isFinite(st.rsdPct)) worst = Math.max(worst, st.rsdPct);
      else unmeasurable = true;
    }
  }

  if (unmeasurable) {
    console.log("  Spread: NOT MEASURABLE (fewer than 2 repetitions per cell).");
    console.log("  VERDICT: a single pass proves nothing. Re-run with BENCH_REPS>=5 before quoting anything.\n");
    return;
  }

  console.log(`  Worst relative standard deviation across all cells: ${num(worst)}%`);
  if (worst > 10) {
    console.log("  VERDICT: spread is too wide. These numbers are NOT publishable as precise claims.");
  } else if (worst > 5) {
    console.log("  VERDICT: moderate spread. Only differences larger than ~15% should be claimed.");
  } else {
    console.log("  VERDICT: spread is tight enough to compare frameworks that differ by more than the CIs.");
  }
  console.log("");
}

// --- Main ---

async function main(): Promise<void> {
  let selected: FrameworkDef[];
  try {
    selected = selectFrameworks(process.argv, allFrameworks);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(2);
  }

  console.log(`Node.js ${process.version}`);
  console.log(`Platform: ${process.platform} ${process.arch}`);
  console.log(`Frameworks: ${selected.map((f) => f.label).join(", ")}`);
  console.log(`Connections: ${CONNECTIONS}, measured ${DURATION}s, warmup ${WARMUP}s, repetitions ${REPS}`);
  console.log("Each framework runs in its own child process; order is reshuffled every repetition.\n");

  const loadStart = os.loadavg();
  const store: SampleStore = new Map();
  const infos = new Map<string, FixtureInfo>();

  for (let rep = 1; rep <= REPS; rep++) {
    const order = shuffle(selected);
    console.log(`--- repetition ${rep}/${REPS} (order: ${order.map((f) => f.label).join(" > ")}) ---`);

    for (const [index, fw] of order.entries()) {
      const child = await startFixture(fw);
      // Every start is checked: each repetition runs a fresh process, and its
      // report must be well formed and match the framework's first report.
      const envProblems = checkFixtureInfo(child.info, fw);
      if (child.info && envProblems.length === 0) {
        const first = infos.get(fw.id);
        if (first) {
          envProblems.push(...diffFixtureInfo(first, child.info).map((d) => `changed since its first start: ${d}`));
        } else {
          infos.set(fw.id, child.info);
          const pkgs = Object.entries(child.info.packages)
            .map(([name, v]) => `${name} ${v}`)
            .join(", ");
          console.log(
            `  ${pad(fw.label, 10)} NODE_ENV=${formatNodeEnv(child.info.nodeEnv)}, Node ${child.info.node}, ${pkgs}`,
          );
        }
      }
      record(fw, "(fixture start)", rep, "environment", envProblems);
      let scenarioOutput = 0;
      try {
        for (const s of scenarios) {
          const violationsBefore = violations.length;
          const outputBefore = child.outputSinceReady();
          const sample = await measure(fw, child, s, rep, index + 1);
          scenarioOutput += child.outputSinceReady() - outputBefore;
          push(store, fw.label, s.name, sample);
          // No numbers until the whole run is known to be valid.
          console.log(
            `  ${pad(fw.label, 10)} ${pad(s.name, 21)} ${violations.length === violationsBefore ? "ok" : "INVALID"}`,
          );
        }
      } finally {
        // Waits for the process to exit and both pipes to close, so output a
        // fixture buffered or wrote while shutting down is counted too.
        await child.kill();
      }
      // The final gate is the cumulative total from the ready line until both
      // pipes closed. Scenario deltas above only attribute what they can.
      const outside = child.outputSinceReady() - scenarioOutput;
      if (outside > 0) {
        record(fw, "(outside scenario checks)", rep, "output", [
          `server wrote ${outside} bytes to stdout/stderr outside the scenario checks ` +
            `(readiness poll, between scenarios or shutdown):\n${child.describeOutput()}`,
        ]);
      }
    }
    console.log("");
  }

  const loadEnd = os.loadavg();

  // A NODE_ENV difference changes what the frameworks do per request.
  const envs = distinctNodeEnvs(infos.values());
  if (envs.length > 1) {
    violations.push({
      framework: "(all)",
      scenario: "(fixture start)",
      rep: 0,
      detail: `environment: fixtures ran with different NODE_ENV values: ${envs.map(formatNodeEnv).join(", ")}`,
    });
  }

  // Every fixture has stopped and its pipes have closed by now, so this is the
  // final word on validity. An invalid run reports no aggregate numbers.
  if (violations.length > 0) {
    console.error("### RUN INVALID\n");
    for (const v of violations) {
      console.error(`  ${v.framework} / ${v.scenario} / rep ${v.rep}: ${v.detail}`);
    }
    console.error("\nNo results are reported for an invalid run. Fix the failures and re-run.");
    process.exit(1);
  }

  printTables(store, selected);
  printPerRep(store, selected);
  printFixtures(selected, infos);
  printReliability(store, selected, [loadStart, loadEnd]);

  console.log(
    "All passes were clean: every response had the expected status and body, every warmup response and probe met the full contract, no pass sent more requests than it got answers for beyond one in flight per connection, and no fixture wrote output.",
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
