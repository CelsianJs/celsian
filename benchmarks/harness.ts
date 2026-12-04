// benchmarks/harness.ts - Response contract, result checks and server process control for run.ts.
//
// Everything that decides whether a benchmark number is trustworthy lives here,
// so benchmarks/test/harness.test.ts can exercise it against the real fixture
// servers and against deliberately broken ones.

import { type ChildProcess, spawn } from "node:child_process";
import { Agent, request as httpRequest } from "node:http";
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

function sendOn(agent: Agent, baseUrl: string, s: Scenario, timeoutMs: number): Promise<[RawResponse, boolean]> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      `${baseUrl}${s.path}`,
      { method: s.method, headers: s.headers, agent, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve([
            { status: res.statusCode ?? 0, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) },
            req.reusedSocket,
          ]),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`request to ${s.path} timed out after ${timeoutMs}ms`)));
    req.on("error", reject);
    req.end(s.body);
  });
}

export interface ProbeResult {
  responses: RawResponse[];
  /** True when the second request was sent on the first request's connection. */
  reusedConnection: boolean;
}

/**
 * Two requests on one persistent connection, the way autocannon sends load:
 * HTTP/1.1 with `Connection: keep-alive` and the scenario's method, path,
 * headers and body. A `Connection: close` probe can take a different server
 * path from the load traffic (framing, headers), so it cannot vouch for it.
 */
export async function probe(baseUrl: string, s: Scenario, timeoutMs = 5000): Promise<ProbeResult> {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const [first] = await sendOn(agent, baseUrl, s, timeoutMs);
    // Let the agent take the socket back before reusing it.
    await new Promise((r) => setImmediate(r));
    const [second, reused] = await sendOn(agent, baseUrl, s, timeoutMs);
    return { responses: [first, second], reusedConnection: reused };
  } finally {
    agent.destroy();
  }
}

/** Contract problems across both probe responses, plus a closed persistent connection. */
export function checkProbe(s: Scenario, p: ProbeResult): string[] {
  const problems = p.responses.flatMap((r, i) => checkResponse(s, r).map((x) => `probe request ${i + 1}: ${x}`));
  if (!p.reusedConnection) problems.push("the server did not keep the connection open for a second request");
  return problems;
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
    // Own properties only: `in` would also accept inherited names such as
    // "constructor", which is also a valid header name.
    if (!TRANSPORT_HEADERS.has(name) && !Object.hasOwn(expected, name)) {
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

  // Closing after each response would make every load request pay for a new
  // TCP connection, which the other fixtures do not.
  if (one("connection")?.toLowerCase() === "close") problems.push("connection: close on a keep-alive request");

  for (const [name, value] of Object.entries(expected)) {
    if (one(name) !== value) problems.push(`header ${name}=${one(name) ?? "(missing)"}, expected ${value}`);
  }

  return problems;
}

// --- Load passes ---

export type PassLength = { duration: number } | { amount: number };

/**
 * Options for a measured pass. `expectBody` makes autocannon compare every
 * response body, which costs one string comparison per response. Headers are
 * not inspected here, so the measured pass is as cheap for the client as it
 * can be; the audited pass and the probes around it cover them.
 */
export function loadOptions(baseUrl: string, s: Scenario, length: PassLength, connections: number): autocannon.Options {
  const opts: autocannon.Options = {
    url: `${baseUrl}${s.path}`,
    connections,
    method: s.method,
    expectBody: s.expectedBody,
    ...length,
  };
  if (s.body) opts.body = s.body;
  if (s.headers) opts.headers = s.headers;
  return opts;
}

export interface ResponseAudit {
  checked: number;
  failed: number;
  /** Up to three distinct failure descriptions. */
  samples: string[];
}

export function newAudit(): ResponseAudit {
  return { checked: 0, failed: 0, samples: [] };
}

/**
 * Options for an audited pass: the full response contract (status, body,
 * headers, framing, persistent connection) is checked on every response, as
 * received on the load connections themselves. That costs client CPU per
 * response, so run.ts audits the warmup pass, whose numbers are discarded.
 */
export function auditedLoadOptions(
  baseUrl: string,
  s: Scenario,
  length: PassLength,
  connections: number,
  audit: ResponseAudit,
): autocannon.Options {
  return {
    url: `${baseUrl}${s.path}`,
    connections,
    ...length,
    requests: [
      {
        method: s.method,
        path: s.path,
        headers: s.headers,
        body: s.body,
        onResponse: (status, body, _context, headers) => {
          audit.checked++;
          const rawHeaders: string[] = [];
          for (const [name, value] of Object.entries(headers ?? {})) {
            for (const v of [value].flat()) rawHeaders.push(name, String(v));
          }
          const problems = checkResponse(s, { status, rawHeaders, body: Buffer.from(body) });
          if (problems.length > 0) {
            audit.failed++;
            const text = problems.join("; ");
            if (audit.samples.length < 3 && !audit.samples.includes(text)) audit.samples.push(text);
          }
        },
      },
    ],
  };
}

/** The subset of an autocannon result that decides whether a pass is valid. */
export type LoadResult = Pick<
  autocannon.Result,
  "errors" | "timeouts" | "mismatches" | "resets" | "statusCodeStats" | "non2xx"
> & { requests: Pick<autocannon.Result["requests"], "total" | "sent"> };

/**
 * The largest gap between autocannon's `requests.sent` and `requests.total`
 * that a clean pass can show. Both are client-side counters: requests the
 * client wrote, and responses the client finished parsing. "Outstanding"
 * below means not yet completed by the client; the server may already have
 * sent the response. This assumes autocannon's defaults as run.ts uses them:
 * no pipelining, no rate limit and no per-connection request cap. A timed pass
 * then stops with exactly one request outstanding on each connection, and a
 * fixed-count pass waits for every response.
 */
export function inFlightAllowance(opts: autocannon.Options): number {
  if (opts.amount) return 0;
  return (opts.connections ?? 10) * (opts.pipelining ?? 1);
}

/**
 * Every way a load pass can fail to be a clean measurement of the scenario.
 * Status and body are checked on every response.
 *
 * autocannon reconnects quietly when a server closes a connection cleanly, so
 * a request dropped that way shows up in no error counter. The only trace is
 * the gap between the client's sent and completed counters. This check bounds
 * that gap by `allowance`. It does not track each request: under the settings
 * `inFlightAllowance` assumes, any gap beyond the allowance means requests
 * got no response, but other autocannon options (such as a per-connection
 * request cap) could let a drop hide inside the allowance.
 */
export function checkLoadResult(s: Scenario, r: LoadResult, allowance: number, audit?: ResponseAudit): string[] {
  const problems: string[] = [];
  const total = r.requests.total;
  const sent = r.requests.sent;

  if (!(total > 0)) problems.push("zero requests completed");
  if (r.errors > 0) problems.push(`errors=${r.errors}`);
  if (r.timeouts > 0) problems.push(`timeouts=${r.timeouts}`);
  if (r.mismatches > 0) problems.push(`${r.mismatches} responses did not match the expected body`);
  if (r.resets > 0) problems.push(`resets=${r.resets}`);
  if (!Number.isFinite(sent) || sent - total > allowance) {
    problems.push(
      `${sent - total - allowance} more requests sent than answered beyond the allowed gap ` +
        `(sent ${sent}, completed ${total}, allowed gap ${allowance})`,
    );
  }

  const codes = Object.entries(r.statusCodeStats ?? {}).filter(([, v]) => (v?.count ?? 0) > 0);
  const onlyExpected = codes.length === 1 && codes[0]?.[0] === String(s.expectedStatus);
  if (total > 0 && (!onlyExpected || codes[0]?.[1]?.count !== total)) {
    problems.push(
      `expected ${total} responses with HTTP ${s.expectedStatus}, got ${JSON.stringify(r.statusCodeStats)}`,
    );
  }

  if (audit) {
    if (audit.checked !== total) problems.push(`audited ${audit.checked} of ${total} responses`);
    if (audit.failed > 0) {
      problems.push(`${audit.failed} responses broke the response contract: ${audit.samples.join(" | ")}`);
    }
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

/**
 * Counts every byte a stream produced and keeps a copy of at most the last
 * `limit` bytes. The copy matters: a view into a large chunk would keep that
 * chunk's whole backing allocation alive.
 */
export class OutputTail {
  total = 0;
  private tail: Buffer = Buffer.alloc(0);

  constructor(readonly limit = 8192) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    const keep = Math.min(this.limit, this.tail.length + chunk.length);
    const fromChunk = Math.min(chunk.length, keep);
    const fromTail = keep - fromChunk;
    const next = Buffer.allocUnsafeSlow(keep);
    this.tail.copy(next, 0, this.tail.length - fromTail);
    chunk.copy(next, fromTail, chunk.length - fromChunk);
    this.tail = next;
  }

  /** Number of bytes retained, never more than `limit`. */
  get retained(): number {
    return this.tail.length;
  }

  /** A copy of the retained bytes. */
  bytes(): Buffer {
    return Buffer.from(this.tail);
  }

  /**
   * The retained bytes rendered for a message. Invalid UTF-8 (such as a
   * character cut at the start of the tail) renders as U+FFFD, so the text can
   * encode to more bytes than `retained`. The limit applies to the bytes.
   */
  text(): string {
    return this.tail.toString("utf8");
  }
}

/** What a fixture reports about itself before its ready line (`fixture {json}`). */
export interface FixtureInfo {
  framework: string;
  /** `process.env.NODE_ENV` inside the fixture, null when unset. */
  nodeEnv: string | null;
  node: string;
  /** Package name to the version the fixture process resolved. */
  packages: Record<string, string>;
}

export function parseFixtureInfo(json: string): FixtureInfo | null {
  try {
    const v = JSON.parse(json) as Partial<FixtureInfo>;
    if (typeof v.framework !== "string" || typeof v.node !== "string") return null;
    if (v.nodeEnv !== null && typeof v.nodeEnv !== "string") return null;
    if (typeof v.packages !== "object" || v.packages === null || Array.isArray(v.packages)) return null;
    return v as FixtureInfo;
  } catch {
    return null;
  }
}

/** `NODE_ENV` for display. Unset is shown as (unset), any set value is quoted, so the two never look alike. */
export function formatNodeEnv(nodeEnv: string | null): string {
  return nodeEnv === null ? "(unset)" : JSON.stringify(nodeEnv);
}

/**
 * Problems with one fixture start's self-report: missing, the wrong framework,
 * or package versions that are not exactly the expected packages, each with a
 * resolved, non-empty version.
 */
export function checkFixtureInfo(info: FixtureInfo | null, expected: { id: string; packages: string[] }): string[] {
  if (!info) return ["the fixture did not report its environment"];
  const problems: string[] = [];
  if (info.framework !== expected.id) {
    problems.push(`reported framework ${JSON.stringify(info.framework)}, expected ${JSON.stringify(expected.id)}`);
  }
  if (!/^v\d+\.\d+\.\d+/.test(info.node)) problems.push(`reported Node version ${JSON.stringify(info.node)}`);
  const reported = Object.keys(info.packages).sort();
  const wanted = [...expected.packages].sort();
  if (JSON.stringify(reported) !== JSON.stringify(wanted)) {
    problems.push(`reported packages ${JSON.stringify(reported)}, expected ${JSON.stringify(wanted)}`);
  }
  for (const name of wanted) {
    const v: unknown = info.packages[name];
    // A version is one non-blank token, so "", "   " and "unknown" (what the
    // runner prints when it cannot resolve the package) are all rejected.
    if (typeof v !== "string" || !/^\S+$/.test(v) || v === "unknown") {
      problems.push(`package ${name} version ${JSON.stringify(v)} is missing or unresolved`);
    }
  }
  return problems;
}

/** How a later start of the same fixture differs from its first report. */
export function diffFixtureInfo(first: FixtureInfo, later: FixtureInfo): string[] {
  const problems: string[] = [];
  if (later.nodeEnv !== first.nodeEnv) {
    problems.push(`NODE_ENV ${formatNodeEnv(later.nodeEnv)}, was ${formatNodeEnv(first.nodeEnv)}`);
  }
  if (later.node !== first.node) problems.push(`Node ${later.node}, was ${first.node}`);
  for (const name of new Set([...Object.keys(first.packages), ...Object.keys(later.packages)])) {
    if (later.packages[name] !== first.packages[name]) {
      problems.push(`${name} ${String(later.packages[name])}, was ${String(first.packages[name])}`);
    }
  }
  return problems;
}

/** Distinct raw NODE_ENV values. Unset (null) is distinct from every string, including "(unset)". */
export function distinctNodeEnvs(infos: Iterable<FixtureInfo>): (string | null)[] {
  return [...new Set([...infos].map((i) => i.nodeEnv))];
}

export interface ServerProcess {
  /** The port the child reported it bound. */
  port: number;
  /** The `fixture {json}` line the child printed before ready, if any. */
  info: FixtureInfo | null;
  /** Bytes written to stdout or stderr after the ready line, including the readiness poll. */
  outputSinceReady(): number;
  /** Bounded tails of both streams, for error messages. */
  describeOutput(): string;
  exited(): boolean;
  /**
   * SIGTERM (SIGKILL after 3s), then wait until the process has exited AND
   * both pipes have closed, so every byte it wrote has been counted.
   */
  kill(): Promise<void>;
}

export interface StartOptions {
  label: string;
  /**
   * Arguments to `node`. Once listening, the child must print `ready <port>`
   * on stdout with the port its own server bound.
   */
  args: string[];
  /** The port the child was asked to bind, or 0 to let the OS choose. */
  port: number;
  /** Polled after the ready line, must answer 2xx. */
  readyPath: string;
  timeoutMs?: number;
  /** Bytes of each stream retained for diagnostics. */
  tailBytes?: number;
}

/**
 * Spawn one fixture server and wait until it is the process answering its port.
 *
 * Readiness needs the child's own `ready <port>` line, printed with the port
 * its listening socket actually has, then a successful HTTP poll, and the
 * child must still be alive after that poll. With port 0 the OS assigns a port
 * no other process holds. An HTTP poll on its own could be answered by
 * whatever else is listening there.
 */
export async function startServerProcess(opts: StartOptions): Promise<ServerProcess> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const stdout = new OutputTail(opts.tailBytes);
  const stderr = new OutputTail(opts.tailBytes);
  const child: ChildProcess = spawn(process.execPath, opts.args, { stdio: ["ignore", "pipe", "pipe"] });

  let exitInfo: string | null = null;
  let readyPort: number | null = null;
  let badReady: string | null = null;
  let info: FixtureInfo | null = null;
  // Output baselines. stdout's is exact: the byte after the ready line's
  // newline. stderr's is the count the parent had READ when it read the ready
  // line. The two are separate pipes, so that is not a globally ordered point
  // in the child's writes: stderr written just before the ready line can be
  // read after it (counted, so a false failure at worst), and stderr written
  // just after it can be read first (not counted). Anything the child writes
  // once the parent has acted on the ready line (readiness poll, scenarios,
  // shutdown) is always counted.
  let stdoutAtReady = 0;
  let stderrAtReady = 0;
  let pending: Buffer = Buffer.alloc(0);

  child.stdout?.on("data", (chunk: Buffer) => {
    const chunkStart = stdout.total;
    stdout.push(chunk);
    if (readyPort !== null || badReady !== null) return;
    let lineStart = 0;
    for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, lineStart)) {
      const line = Buffer.concat([pending, chunk.subarray(lineStart, nl)]).toString("utf8");
      pending = Buffer.alloc(0);
      lineStart = nl + 1;
      const fixture = /^fixture (\{.*\})$/.exec(line.trim());
      if (fixture) info = parseFixtureInfo(fixture[1] as string) ?? info;
      const m = /^ready (\d+)$/.exec(line.trim());
      if (!m) continue;
      const port = Number(m[1]);
      if (port > 0 && port < 65536 && (opts.port === 0 || port === opts.port)) {
        readyPort = port;
        // The baseline ends at the ready line's newline, not at the end of the
        // chunk, so output written in the same chunk after it still counts.
        stdoutAtReady = chunkStart + lineStart;
        stderrAtReady = stderr.total;
      } else {
        badReady = `reported ready on port ${m[1]}, but was asked for ${opts.port || "any free port"}`;
      }
      return;
    }
    // Only the unterminated tail of a line is kept, and it is capped, so a
    // child that floods stdout without newlines cannot grow this buffer.
    const rest = Buffer.concat([pending, chunk.subarray(lineStart)]);
    pending = Buffer.from(rest.subarray(Math.max(0, rest.length - 256)));
  });
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
  // "close" fires after "exit" and after both pipes have ended, so every byte
  // the child wrote has been through the handlers above.
  const closed = new Promise<void>((resolve) => {
    child.on("close", (code, signal) => {
      exitInfo ??= signal ? `signal ${signal}` : `code ${code}`;
      resolve();
    });
  });
  child.on("exit", (code, signal) => {
    exitInfo = signal ? `signal ${signal}` : `code ${code}`;
  });

  const describeOutput = () =>
    [
      `stdout (${stdout.total} bytes, last ${stdout.retained} kept):\n${stdout.text()}`,
      `stderr (${stderr.total} bytes, last ${stderr.retained} kept):\n${stderr.text()}`,
    ].join("\n");

  const kill = async (): Promise<void> => {
    if (exitInfo === null) {
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      child.kill("SIGTERM");
      await closed;
      clearTimeout(force);
    } else {
      await closed;
    }
  };

  const fail = async (why: string): Promise<never> => {
    await kill();
    throw new Error(`${opts.label} server ${why}.\n${describeOutput()}`);
  };

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exitInfo !== null) await fail(`process exited (${exitInfo}) before becoming ready`);
    if (badReady !== null) await fail(badReady);
    if (Date.now() > deadline) await fail(`did not become ready within ${timeoutMs}ms`);
    if (readyPort !== null) {
      let ok = false;
      try {
        const res = await fetch(`http://127.0.0.1:${readyPort}${opts.readyPath}`, { signal: AbortSignal.timeout(500) });
        await res.arrayBuffer();
        ok = res.ok;
      } catch {
        // not answering yet
      }
      if (ok) {
        // Whoever answered, the child has to be alive to own the port.
        await new Promise((r) => setTimeout(r, 50));
        if (exitInfo !== null) await fail(`process exited (${exitInfo}) while its port was answering`);
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  return {
    port: readyPort ?? 0,
    info,
    outputSinceReady: () => stdout.total - stdoutAtReady + (stderr.total - stderrAtReady),
    describeOutput,
    exited: () => exitInfo !== null,
    kill,
  };
}
