// benchmarks/test/harness.test.ts - The benchmark harness must reject every result it cannot vouch for.
//
// Three layers:
//   1. Pure checks against hand-built responses and autocannon results.
//   2. The four real fixture servers, each in its own child process exactly as
//      run.ts starts them, held to the shared response contract.
//   3. Broken servers that the previous harness reported as clean.

import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import autocannon from "autocannon";
import { frameworks } from "../frameworks.js";
import {
  checkLoadResult,
  checkResponse,
  type LoadResult,
  loadOptions,
  OutputTail,
  type RawResponse,
  rawRequest,
  readConfig,
  type Scenario,
  type ServerProcess,
  scenarios,
  selectFrameworks,
  startServerProcess,
} from "../harness.js";

const RUNNER = fileURLToPath(new URL("../server-runner.ts", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/fake-server.mjs", import.meta.url));

const json = scenarios.find((s) => s.path === "/json") as Scenario;
const middleware = scenarios.find((s) => s.path === "/middleware") as Scenario;
const errorScenario = scenarios.find((s) => s.path === "/error") as Scenario;

function response(s: Scenario, overrides: Partial<RawResponse> = {}, extraHeaders: string[] = []): RawResponse {
  const body = Buffer.from(s.expectedBody);
  const rawHeaders = [
    "Content-Type",
    "application/json; charset=utf-8",
    "Content-Length",
    String(body.length),
    "Date",
    "Fri, 04 Dec 2026 00:00:00 GMT",
    "Connection",
    "keep-alive",
    "Keep-Alive",
    "timeout=5",
    ...Object.entries(s.expectedHeaders ?? {}).flat(),
    ...extraHeaders,
  ];
  return { status: s.expectedStatus, rawHeaders, body, ...overrides };
}

function withHeader(s: Scenario, name: string, value: string | null): RawResponse {
  const base = response(s);
  const raw: string[] = [];
  for (let i = 0; i < base.rawHeaders.length; i += 2) {
    if ((base.rawHeaders[i] as string).toLowerCase() !== name)
      raw.push(base.rawHeaders[i] as string, base.rawHeaders[i + 1] as string);
  }
  if (value !== null) raw.push(name, value);
  return { ...base, rawHeaders: raw };
}

function loadResult(s: Scenario, overrides: Partial<LoadResult> = {}): LoadResult {
  return {
    errors: 0,
    timeouts: 0,
    mismatches: 0,
    resets: 0,
    non2xx: s.expectedStatus === 200 ? 0 : 1000,
    statusCodeStats: { [s.expectedStatus]: { count: 1000 } } as LoadResult["statusCodeStats"],
    requests: { total: 1000 },
    ...overrides,
  };
}

async function freePort(): Promise<number> {
  const srv = createNetServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address() as AddressInfo;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

// --- 1. Pure checks ---

describe("checkResponse", () => {
  it("accepts a response that matches the contract, with or without a charset", () => {
    for (const s of scenarios) expect(checkResponse(s, response(s))).toEqual([]);
    expect(checkResponse(json, withHeader(json, "content-type", "application/json"))).toEqual([]);
    expect(checkResponse(json, withHeader(json, "content-type", 'Application/JSON; Charset="UTF-8"'))).toEqual([]);
  });

  it("rejects a wrong status or body", () => {
    expect(checkResponse(json, response(json, { status: 201 }))).toEqual([
      expect.stringContaining("status 201, expected 200"),
    ]);
    const body = Buffer.from('{"message":"Hello, World?"}');
    expect(checkResponse(json, response(json, { body }))).toEqual([expect.stringContaining("body ")]);
  });

  it("rejects per-response extras only one framework would pay for", () => {
    const express = response(json, {}, ["X-Powered-By", "Express", "ETag", 'W/"1b-abc"']);
    const problems = checkResponse(json, express);
    expect(problems).toContain("unexpected header x-powered-by: Express");
    expect(problems).toContain('unexpected header etag: W/"1b-abc"');
    expect(checkResponse(json, response(json, {}, ["x-request-id", "abc"]))).toEqual([
      "unexpected header x-request-id: abc",
    ]);
  });

  it("rejects middleware headers on the wrong route and requires them on the right one", () => {
    expect(checkResponse(json, response(json, {}, ["x-mw-1", "true"]))).toEqual(["unexpected header x-mw-1: true"]);
    expect(checkResponse(middleware, withHeader(middleware, "x-mw-3", null))).toEqual([
      "header x-mw-3=(missing), expected true",
    ]);
    expect(checkResponse(middleware, withHeader(middleware, "x-mw-3", "false"))).toEqual([
      "header x-mw-3=false, expected true",
    ]);
  });

  it("rejects chunked, compressed, mislabelled or duplicated framing", () => {
    expect(checkResponse(json, withHeader(json, "content-length", null))).toEqual(["content-length missing"]);
    expect(checkResponse(json, withHeader(json, "content-length", "99"))).toEqual([
      "content-length 99, but the body is 27 bytes",
    ]);
    const chunked = withHeader(json, "content-length", null);
    chunked.rawHeaders.push("Transfer-Encoding", "chunked");
    expect(checkResponse(json, chunked)).toContain("unexpected header transfer-encoding: chunked");
    expect(checkResponse(json, response(json, {}, ["Content-Encoding", "gzip"]))).toContain(
      "unexpected header content-encoding: gzip",
    );
    expect(checkResponse(json, withHeader(json, "content-type", "text/plain"))).toEqual([
      "content-type text/plain, expected application/json",
    ]);
    expect(checkResponse(json, withHeader(json, "content-type", "application/json; charset=latin1"))).toEqual([
      "content-type application/json; charset=latin1, expected application/json",
    ]);
    expect(checkResponse(json, response(json, {}, ["Content-Type", "application/json"]))).toEqual([
      "header content-type sent 2 times",
    ]);
  });
});

describe("checkLoadResult", () => {
  it("accepts a pass where every response had the expected status and body", () => {
    for (const s of scenarios) expect(checkLoadResult(s, loadResult(s))).toEqual([]);
  });

  it("rejects body mismatches even when every status was right", () => {
    // The previous harness checked status codes only, so this passed.
    expect(checkLoadResult(json, loadResult(json, { mismatches: 3 }))).toEqual([
      "3 responses did not match the expected body",
    ]);
  });

  it("rejects transport failures and empty passes", () => {
    expect(checkLoadResult(json, loadResult(json, { errors: 2, timeouts: 1, resets: 4 }))).toEqual([
      "errors=2",
      "timeouts=1",
      "resets=4",
    ]);
    expect(
      checkLoadResult(
        json,
        loadResult(json, { requests: { total: 0 }, statusCodeStats: {} as LoadResult["statusCodeStats"] }),
      ),
    ).toEqual(["zero requests completed"]);
  });

  it("rejects any status other than the expected one, in either direction", () => {
    const mixed = { 200: { count: 990 }, 500: { count: 10 } } as LoadResult["statusCodeStats"];
    expect(checkLoadResult(json, loadResult(json, { statusCodeStats: mixed }))).toHaveLength(1);
    // The error scenario cannot pass by skipping its error path.
    const ok = { 200: { count: 1000 } } as LoadResult["statusCodeStats"];
    expect(checkLoadResult(errorScenario, loadResult(errorScenario, { statusCodeStats: ok }))).toHaveLength(1);
    const short = { 200: { count: 999 } } as LoadResult["statusCodeStats"];
    expect(checkLoadResult(json, loadResult(json, { statusCodeStats: short }))).toHaveLength(1);
  });

  it("asks autocannon to compare every response body", () => {
    for (const s of scenarios) expect(loadOptions("http://x", s, 1, 1).expectBody).toBe(s.expectedBody);
  });
});

describe("readConfig and selectFrameworks", () => {
  it("rejects settings that would run nothing and still report a clean run", () => {
    expect(() => readConfig({ BENCH_REPS: "0" })).toThrow(/BENCH_REPS/);
    expect(() => readConfig({ BENCH_DURATION: "abc" })).toThrow(/BENCH_DURATION/);
    expect(() => readConfig({ BENCH_CONNECTIONS: "1.5" })).toThrow(/BENCH_CONNECTIONS/);
    expect(() => readConfig({ BENCH_WARMUP: "-1" })).toThrow(/BENCH_WARMUP/);
    expect(readConfig({})).toEqual({ connections: 10, duration: 5, warmup: 2, reps: 5 });
    expect(readConfig({ BENCH_WARMUP: "0", BENCH_REPS: "7" })).toMatchObject({ warmup: 0, reps: 7 });
  });

  it("rejects unknown framework ids instead of silently dropping them", () => {
    expect(() => selectFrameworks(["--frameworks", "celsian,expres"], frameworks)).toThrow(/expres/);
    expect(() => selectFrameworks(["--frameworks"], frameworks)).toThrow(/comma-separated/);
    expect(selectFrameworks(["--frameworks", "hono,celsian"], frameworks).map((f) => f.id)).toEqual([
      "celsian",
      "hono",
    ]);
    expect(selectFrameworks([], frameworks)).toBe(frameworks);
  });
});

describe("OutputTail", () => {
  it("counts every byte but retains at most the limit", () => {
    const tail = new OutputTail(16);
    for (let i = 0; i < 100; i++) tail.push(Buffer.from(`line ${i}\n`));
    tail.push(Buffer.alloc(10_000, "y"));
    tail.push(Buffer.from("end"));
    expect(tail.total).toBe(Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join("").length + 10_003);
    expect(Buffer.byteLength(tail.text())).toBeLessThanOrEqual(16);
    expect(tail.text().endsWith("yyyend")).toBe(true);
  });
});

// --- 2. Real fixtures ---

describe.each(frameworks.map((f) => [f.label, f.id] as const))("%s fixture", (label, id) => {
  let server: ServerProcess;
  let baseUrl: string;

  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    server = await startServerProcess({
      label,
      args: ["--import", "tsx", RUNNER, id, String(port)],
      port,
      readyPath: "/json",
    });
  }, 30_000);

  afterAll(async () => {
    await server?.kill();
  });

  it.each(scenarios.map((s) => [s.name, s] as const))("%s matches the shared contract", async (_name, s) => {
    expect(checkResponse(s, await rawRequest(baseUrl, s))).toEqual([]);
  });

  it("passes a short load run on every scenario and writes nothing while serving", async () => {
    const before = server.outputSinceReady();
    for (const s of scenarios) {
      const { duration: _duration, ...opts } = loadOptions(baseUrl, s, 1, 4);
      const result = await autocannon({ ...opts, amount: 200 });
      expect(checkLoadResult(s, result), s.name).toEqual([]);
    }
    expect(server.outputSinceReady() - before, server.describeOutput()).toBe(0);
    expect(server.exited()).toBe(false);
  }, 30_000);
});

// --- 3. Broken servers the previous harness passed ---

describe("false passes", () => {
  let foreign: Server | undefined;

  afterEach(async () => {
    if (foreign) await new Promise<void>((r) => foreign?.close(() => r()));
    foreign = undefined;
  });

  it("catches a body that goes wrong under load while every status stays 200", async () => {
    let n = 0;
    foreign = createServer((_req, res) => {
      // Same length, same status, same headers: only the body changes.
      const body = n++ % 2 === 0 ? json.expectedBody : '{"message":"Hello, World?"}';
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    });
    await new Promise<void>((r) => foreign?.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}`;

    expect(checkResponse(json, await rawRequest(baseUrl, json))).toEqual([]);
    const { duration: _duration, ...opts } = loadOptions(baseUrl, json, 1, 2);
    const result = await autocannon({ ...opts, amount: 200 });

    expect(result.statusCodeStats?.["200"]?.count).toBe(result.requests.total);
    expect(checkLoadResult(json, result)).toEqual([expect.stringMatching(/responses did not match the expected body/)]);
  });

  it("does not accept a port answered by another process as the fixture being ready", async () => {
    foreign = createServer((_req, res) => res.end("{}"));
    await new Promise<void>((r) => foreign?.listen(0, "127.0.0.1", r));
    const port = (foreign.address() as AddressInfo).port;

    await expect(
      startServerProcess({ label: "squat", args: [FAKE, "squat", String(port)], port, readyPath: "/json" }),
    ).rejects.toThrow(/exited \(code 1\) before becoming ready[\s\S]*EADDRINUSE/);
  });

  it("does not treat a listening server as ready until it reports ready itself", async () => {
    const port = await freePort();
    await expect(
      startServerProcess({
        label: "silent",
        args: [FAKE, "silent", String(port)],
        port,
        readyPath: "/json",
        timeoutMs: 1500,
      }),
    ).rejects.toThrow(/did not become ready within 1500ms/);
  });

  it("counts output a fixture writes while serving, which run.ts treats as unequal logging", async () => {
    const port = await freePort();
    const noisy = await startServerProcess({
      label: "noisy",
      args: [FAKE, "noisy", String(port)],
      port,
      readyPath: "/json",
    });
    try {
      const before = noisy.outputSinceReady();
      await rawRequest(`http://127.0.0.1:${port}`, json);
      await new Promise((r) => setTimeout(r, 100));
      expect(noisy.outputSinceReady()).toBeGreaterThan(before);
      expect(noisy.describeOutput()).toContain("[noisy] handled GET /json");
    } finally {
      await noisy.kill();
    }
  });

  it("keeps a bounded tail of a child that floods stderr", async () => {
    const port = await freePort();
    const flood = await startServerProcess({
      label: "flood",
      args: [FAKE, "flood", String(port)],
      port,
      readyPath: "/json",
      tailBytes: 1024,
    });
    try {
      await new Promise((r) => setTimeout(r, 100));
      const text = flood.describeOutput();
      expect(text).toContain("stderr (1048576 bytes, last 1024 kept)");
      expect(text.length).toBeLessThan(4096);
    } finally {
      await flood.kill();
    }
  });
});
