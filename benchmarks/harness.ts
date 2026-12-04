// benchmarks/harness.ts - Response contract, result checks and server process control for run.ts.
//
// Everything that decides whether a benchmark number is trustworthy lives here,
// so benchmarks/test/harness.test.ts can exercise it against the real fixture
// servers and against deliberately broken ones.

import { type ChildProcess, spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import type autocannon from "autocannon";

// --- Scenarios ---

export interface Scenario {
  name: string;
  method: "GET" | "POST";
  path: string;
  body?: string;
  headers?: Record<string, string>;
  expectedStatus: 200 | 500;
  expectedBody: string;
  /** Headers this scenario must send, beyond the transport headers every response carries. */
  expectedHeaders?: Record<string, string>;
}

const echoBody = JSON.stringify({ name: "benchmark", value: 12345, tags: ["perf", "test"], nested: { ok: true } });
const middlewareHeaders = { "x-mw-1": "true", "x-mw-2": "true", "x-mw-3": "true", "x-mw-4": "true", "x-mw-5": "true" };

export const scenarios: Scenario[] = [
  {
    name: "JSON response",
    method: "GET",
    path: "/json",
    expectedStatus: 200,
    expectedBody: '{"message":"Hello, World!"}',
  },
  {
    name: "Route params",
    method: "GET",
    path: "/user/42",
    expectedStatus: 200,
    expectedBody: '{"id":"42","name":"User 42","email":"user42@test.com"}',
  },
  {
    name: "Middleware chain (5)",
    method: "GET",
    path: "/middleware",
    expectedStatus: 200,
    expectedBody: '{"middleware":"ok"}',
    expectedHeaders: middlewareHeaders,
  },
  {
    name: "JSON body parsing",
    method: "POST",
    path: "/echo",
    body: echoBody,
    headers: { "content-type": "application/json" },
    expectedStatus: 200,
    expectedBody: echoBody,
  },
  {
    name: "Error handling",
    method: "GET",
    path: "/error",
    expectedStatus: 500,
    expectedBody: '{"error":"Intentional benchmark error"}',
  },
];

// --- Response contract ---

/**
 * The only response headers a fixture may send besides its scenario's
 * `expectedHeaders`. Anything else (an ETag, X-Powered-By, a request id,
 * security headers, compression) is per-response work or bytes that only one
 * framework pays for, so the comparison stops being like-for-like.
 */
export const TRANSPORT_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "content-length",
  "date",
  "connection",
  "keep-alive",
]);

export interface RawResponse {
  status: number;
  /** Alternating name/value pairs, exactly as received (node:http `rawHeaders`). */
  rawHeaders: string[];
  body: Buffer;
}

/** One request outside the load generator, with headers left exactly as the server sent them. */
export function rawRequest(baseUrl: string, s: Scenario, timeoutMs = 5000): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      `${baseUrl}${s.path}`,
      { method: s.method, headers: s.headers, agent: false, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`request to ${s.path} timed out after ${timeoutMs}ms`)));
    req.on("error", reject);
    req.end(s.body);
  });
}

/**
 * Every way a single response can differ from the scenario contract.
 * An empty array means the response is exactly what every fixture must send.
 */
export function checkResponse(s: Scenario, res: RawResponse): string[] {
  const problems: string[] = [];
  const expected = s.expectedHeaders ?? {};

  const headers = new Map<string, string[]>();
  for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
    const name = (res.rawHeaders[i] as string).toLowerCase();
    const list = headers.get(name);
    if (list) list.push(res.rawHeaders[i + 1] as string);
    else headers.set(name, [res.rawHeaders[i + 1] as string]);
  }
  const one = (name: string): string | undefined => headers.get(name)?.[0];

  if (res.status !== s.expectedStatus) problems.push(`status ${res.status}, expected ${s.expectedStatus}`);

  const text = res.body.toString("utf8");
  if (text !== s.expectedBody) problems.push(`body ${JSON.stringify(text.slice(0, 200))}, expected ${s.expectedBody}`);

  for (const [name, values] of headers) {
    if (values.length > 1) problems.push(`header ${name} sent ${values.length} times`);
    if (!TRANSPORT_HEADERS.has(name) && !(name in expected)) {
      problems.push(`unexpected header ${name}: ${values.join(", ")}`);
    }
  }

  // JSON is UTF-8 by definition (RFC 8259), so "application/json" and
  // "application/json; charset=utf-8" carry the same meaning. Anything else
  // does not.
  const contentType = one("content-type");
  const [mediaType = "", ...params] = (contentType ?? "").split(";").map((p) => p.trim().toLowerCase());
  const paramsOk = params.length === 0 || (params.length === 1 && params[0]?.replace(/"/g, "") === "charset=utf-8");
  if (mediaType !== "application/json" || !paramsOk) {
    problems.push(`content-type ${contentType ?? "(missing)"}, expected application/json`);
  }

  // A fixed Content-Length is part of the contract: a fixture that streams
  // (chunked) or compresses is doing different work from the others.
  const contentLength = one("content-length");
  if (contentLength === undefined) problems.push("content-length missing");
  else if (Number(contentLength) !== res.body.length) {
    problems.push(`content-length ${contentLength}, but the body is ${res.body.length} bytes`);
  }

  for (const [name, value] of Object.entries(expected)) {
    if (one(name) !== value) problems.push(`header ${name}=${one(name) ?? "(missing)"}, expected ${value}`);
  }

  return problems;
}

// --- Load results ---

/** autocannon options for one pass. `expectBody` makes autocannon compare every response body. */
export function loadOptions(baseUrl: string, s: Scenario, duration: number, connections: number): autocannon.Options {
  const opts: autocannon.Options = {
    url: `${baseUrl}${s.path}`,
    connections,
    duration,
    method: s.method,
    expectBody: s.expectedBody,
  };
  if (s.body) opts.body = s.body;
  if (s.headers) opts.headers = s.headers;
  return opts;
}

/** The subset of an autocannon result that decides whether a pass is valid. */
export type LoadResult = Pick<
  autocannon.Result,
  "errors" | "timeouts" | "mismatches" | "resets" | "statusCodeStats" | "non2xx"
> & { requests: Pick<autocannon.Result["requests"], "total"> };

/**
 * Every way a load pass can fail to be a clean measurement of the scenario.
 * Status and body are checked on every response, headers only by the probes
 * either side of the pass (autocannon cannot check them cheaply).
 */
export function checkLoadResult(s: Scenario, r: LoadResult): string[] {
  const problems: string[] = [];
  const total = r.requests.total;

  if (!(total > 0)) problems.push("zero requests completed");
  if (r.errors > 0) problems.push(`errors=${r.errors}`);
  if (r.timeouts > 0) problems.push(`timeouts=${r.timeouts}`);
  if (r.mismatches > 0) problems.push(`${r.mismatches} responses did not match the expected body`);
  if (r.resets > 0) problems.push(`resets=${r.resets}`);

  const codes = Object.entries(r.statusCodeStats ?? {}).filter(([, v]) => (v?.count ?? 0) > 0);
  const onlyExpected = codes.length === 1 && codes[0]?.[0] === String(s.expectedStatus);
  if (total > 0 && (!onlyExpected || codes[0]?.[1]?.count !== total)) {
    problems.push(
      `expected ${total} responses with HTTP ${s.expectedStatus}, got ${JSON.stringify(r.statusCodeStats)}`,
    );
  }

  return problems;
}

// --- Configuration ---

export interface HarnessConfig {
  connections: number;
  duration: number;
  warmup: number;
  reps: number;
}

function intSetting(env: Record<string, string | undefined>, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`${name} must be an integer >= ${min}, got ${JSON.stringify(raw)}`);
  }
  return n;
}

/**
 * Read BENCH_* settings. Invalid values fail loudly: `BENCH_REPS=0` used to run
 * nothing at all and still report "all results clean".
 */
export function readConfig(env: Record<string, string | undefined>): HarnessConfig {
  return {
    connections: intSetting(env, "BENCH_CONNECTIONS", 10, 1),
    duration: intSetting(env, "BENCH_DURATION", 5, 1),
    warmup: intSetting(env, "BENCH_WARMUP", 2, 0),
    reps: intSetting(env, "BENCH_REPS", 5, 1),
  };
}

/** Resolve `--frameworks a,b`. Unknown ids are an error, not a silently shorter run. */
export function selectFrameworks<T extends { id: string }>(argv: string[], all: T[]): T[] {
  const idx = argv.indexOf("--frameworks");
  if (idx < 0) return all;
  const wanted = (argv[idx + 1] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (wanted.length === 0) throw new Error("--frameworks needs a comma-separated list of framework ids");
  const unknown = wanted.filter((id) => !all.some((f) => f.id === id));
  if (unknown.length > 0) {
    throw new Error(`unknown framework id(s): ${unknown.join(", ")}. Known: ${all.map((f) => f.id).join(", ")}`);
  }
  return all.filter((f) => wanted.includes(f.id));
}

// --- Child process output ---

/** Counts every byte a stream produced and retains only the last `limit` of them. */
export class OutputTail {
  total = 0;
  private chunks: Buffer[] = [];
  private kept = 0;

  constructor(private readonly limit = 8192) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    const piece = chunk.length > this.limit ? chunk.subarray(chunk.length - this.limit) : chunk;
    this.chunks.push(piece);
    this.kept += piece.length;
    while (this.kept - (this.chunks[0]?.length ?? 0) >= this.limit) {
      this.kept -= (this.chunks.shift() as Buffer).length;
    }
  }

  /** Retained bytes, never more than `limit`, decoded as UTF-8. */
  text(): string {
    const buf = Buffer.concat(this.chunks);
    return buf.subarray(Math.max(0, buf.length - this.limit)).toString("utf8");
  }
}

export interface ServerProcess {
  /** Bytes written to stdout or stderr since the server reported ready. */
  outputSinceReady(): number;
  /** Bounded tails of both streams, for error messages. */
  describeOutput(): string;
  exited(): boolean;
  kill(): Promise<void>;
}

export interface StartOptions {
  label: string;
  /** Arguments to `node`. The child must print `ready <port>` on stdout once it is listening. */
  args: string[];
  port: number;
  /** Polled after the ready line, must answer 2xx. */
  readyPath: string;
  timeoutMs?: number;
  /** Bytes of each stream retained for diagnostics. */
  tailBytes?: number;
}

/**
 * Spawn one fixture server and wait until it is the process answering `port`.
 *
 * Readiness needs both the child's own `ready <port>` line (printed after its
 * listen callback, so the port is bound by the child) and a successful HTTP
 * poll. Polling alone could be answered by an unrelated process that grabbed
 * the port between allocation and spawn.
 */
export async function startServerProcess(opts: StartOptions): Promise<ServerProcess> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const stdout = new OutputTail(opts.tailBytes);
  const stderr = new OutputTail(opts.tailBytes);
  const child: ChildProcess = spawn(process.execPath, opts.args, { stdio: ["ignore", "pipe", "pipe"] });

  let exitInfo: string | null = null;
  let readyLineSeen = false;
  let outputAtReady = 0;
  let pending = "";
  const readyLine = `ready ${opts.port}`;

  child.stdout?.on("data", (chunk: Buffer) => {
    stdout.push(chunk);
    if (readyLineSeen) return;
    // Only the unterminated tail of a line is kept, and it is capped, so a
    // child that floods stdout without newlines cannot grow this buffer.
    const lines = (pending + chunk.toString("utf8")).split("\n");
    pending = (lines.pop() ?? "").slice(-256);
    if (lines.some((l) => l.trim() === readyLine)) {
      readyLineSeen = true;
      outputAtReady = stdout.total + stderr.total;
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
  const exitPromise = new Promise<void>((resolve) => {
    child.on("exit", (code, signal) => {
      exitInfo = signal ? `signal ${signal}` : `code ${code}`;
      resolve();
    });
  });

  const describeOutput = () =>
    [
      `stdout (${stdout.total} bytes, last ${Buffer.byteLength(stdout.text())} kept):\n${stdout.text()}`,
      `stderr (${stderr.total} bytes, last ${Buffer.byteLength(stderr.text())} kept):\n${stderr.text()}`,
    ].join("\n");

  const kill = async (): Promise<void> => {
    if (exitInfo !== null) return;
    const force = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.kill("SIGTERM");
    await exitPromise;
    clearTimeout(force);
  };

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exitInfo !== null) {
      throw new Error(`${opts.label} server process exited (${exitInfo}) before becoming ready.\n${describeOutput()}`);
    }
    if (Date.now() > deadline) {
      await kill();
      throw new Error(`${opts.label} server did not become ready within ${timeoutMs}ms.\n${describeOutput()}`);
    }
    if (readyLineSeen) {
      try {
        const res = await fetch(`http://127.0.0.1:${opts.port}${opts.readyPath}`, {
          signal: AbortSignal.timeout(500),
        });
        await res.arrayBuffer();
        if (res.ok) break;
      } catch {
        // not answering yet
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  return {
    outputSinceReady: () => stdout.total + stderr.total - outputAtReady,
    describeOutput,
    exited: () => exitInfo !== null,
    kill,
  };
}
