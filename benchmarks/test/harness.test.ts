// benchmarks/test/harness.test.ts - The benchmark harness must reject every result it cannot vouch for.
//
// Three layers (run.ts end to end is in run-cli.test.ts):
//   1. Pure checks against hand-built responses and autocannon results.
//   2. The four real fixture servers, each in its own child process exactly as
//      run.ts starts them, held to the shared response contract.
//   3. Broken loopback servers that earlier versions of the harness passed.
//
// All load here is fixed-count or one second long. Nothing records timings.

import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import autocannon from "autocannon";
import { frameworks } from "../frameworks.js";
import {
  auditedLoadOptions,
  checkFixtureInfo,
  checkLoadResult,
  checkProbe,
  checkResponse,
  diffFixtureInfo,
  distinctNodeEnvs,
  formatNodeEnv,
  inFlightAllowance,
  type LoadResult,
  loadOptions,
  newAudit,
  OutputTail,
  parseFixtureInfo,
  probe,
  type RawResponse,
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
    if ((base.rawHeaders[i] as string).toLowerCase() !== name) {
      raw.push(base.rawHeaders[i] as string, base.rawHeaders[i + 1] as string);
    }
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
    requests: { total: 1000, sent: 1000 },
    ...overrides,
  };
}

async function listen(handler: (req: import("node:http").IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function close(server: Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  server.closeAllConnections();
  return new Promise<void>((r) => server.close(() => r()));
}

function sendJson(res: ServerResponse, body: string, extra: Record<string, string> = {}) {
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...extra });
  res.end(body);
}

function fixed(opts: autocannon.Options): Promise<autocannon.Result> {
  return autocannon(opts);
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

  it("rejects chunked, compressed, mislabelled, duplicated or connection-closing framing", () => {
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
    expect(checkResponse(json, withHeader(json, "connection", "close"))).toEqual([
      "connection: close on a keep-alive request",
    ]);
  });

  it("requires a probe's second request to reuse the first one's connection", () => {
    const good = { responses: [response(json), response(json)], reusedConnection: true };
    expect(checkProbe(json, good)).toEqual([]);
    expect(checkProbe(json, { ...good, reusedConnection: false })).toEqual([
      "the server did not keep the connection open for a second request",
    ]);
    expect(checkProbe(json, { ...good, responses: [response(json), response(json, { status: 503 })] })).toEqual([
      "probe request 2: status 503, expected 200",
    ]);
  });
});

describe("checkLoadResult", () => {
  it("accepts a pass where every response had the expected status and body", () => {
    for (const s of scenarios) expect(checkLoadResult(s, loadResult(s), 0)).toEqual([]);
  });

  it("rejects body mismatches even when every status was right", () => {
    expect(checkLoadResult(json, loadResult(json, { mismatches: 3 }), 0)).toEqual([
      "3 responses did not match the expected body",
    ]);
  });

  it("separates unanswered requests from the ones still in flight when a timed pass stops", () => {
    // A timed pass with 10 connections stops with up to 10 requests outstanding.
    const inFlight = { total: 1000, sent: 1010 };
    expect(checkLoadResult(json, loadResult(json, { requests: inFlight }), 10)).toEqual([]);
    expect(checkLoadResult(json, loadResult(json, { requests: { total: 1000, sent: 1011 } }), 10)).toEqual([
      "1 more requests sent than answered beyond the allowed gap (sent 1011, completed 1000, allowed gap 10)",
    ]);
    // A fixed-count pass waits for every response.
    expect(checkLoadResult(json, loadResult(json, { requests: inFlight }), 0)).toEqual([
      expect.stringMatching(/^10 more requests sent than answered/),
    ]);
  });

  it("rejects transport failures and empty passes", () => {
    expect(checkLoadResult(json, loadResult(json, { errors: 2, timeouts: 1, resets: 4 }), 0)).toEqual([
      "errors=2",
      "timeouts=1",
      "resets=4",
    ]);
    const empty = loadResult(json, {
      requests: { total: 0, sent: 0 },
      statusCodeStats: {} as LoadResult["statusCodeStats"],
    });
    expect(checkLoadResult(json, empty, 0)).toEqual(["zero requests completed"]);
  });

  it("rejects any status other than the expected one, in either direction", () => {
    const mixed = { 200: { count: 990 }, 500: { count: 10 } } as LoadResult["statusCodeStats"];
    expect(checkLoadResult(json, loadResult(json, { statusCodeStats: mixed }), 0)).toHaveLength(1);
    // The error scenario cannot pass by skipping its error path.
    const ok = { 200: { count: 1000 } } as LoadResult["statusCodeStats"];
    expect(checkLoadResult(errorScenario, loadResult(errorScenario, { statusCodeStats: ok }), 0)).toHaveLength(1);
    const short = { 200: { count: 999 } } as LoadResult["statusCodeStats"];
    expect(checkLoadResult(json, loadResult(json, { statusCodeStats: short }), 0)).toHaveLength(1);
  });

  it("rejects an audit that failed or did not see every response", () => {
    const failed = { checked: 1000, failed: 2, samples: ["unexpected header etag: x"] };
    expect(checkLoadResult(json, loadResult(json), 0, failed)).toEqual([
      "2 responses broke the response contract: unexpected header etag: x",
    ]);
    expect(checkLoadResult(json, loadResult(json), 0, { checked: 900, failed: 0, samples: [] })).toEqual([
      "audited 900 of 1000 responses",
    ]);
  });

  it("builds a lean measured pass and an audited warmup pass", () => {
    for (const s of scenarios) {
      const measured = loadOptions("http://x", s, { duration: 1 }, 3);
      expect(measured.expectBody).toBe(s.expectedBody);
      expect(measured.requests).toBeUndefined();
      expect(inFlightAllowance(measured)).toBe(3);
      const audited = auditedLoadOptions("http://x", s, { amount: 50 }, 3, newAudit());
      expect(audited.requests?.[0]?.onResponse).toBeTypeOf("function");
      expect(inFlightAllowance(audited)).toBe(0);
    }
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
  it("counts every byte and keeps an exact copy of at most the limit", () => {
    const tail = new OutputTail(16);
    let expected = 0;
    for (let i = 0; i < 100; i++) {
      tail.push(Buffer.from(`line ${i}\n`));
      expected += `line ${i}\n`.length;
    }
    const big = Buffer.alloc(1024 * 1024, "y");
    tail.push(big);
    tail.push(Buffer.from("end"));
    expect(tail.total).toBe(expected + big.length + 3);
    expect(tail.retained).toBe(16);
    expect(tail.bytes().toString()).toBe("yyyyyyyyyyyyyend");
    // Storage is a copy: the 1 MiB chunk's allocation is not kept alive.
    const stored = (tail as unknown as { tail: Buffer }).tail;
    expect(stored.buffer.byteLength).toBe(16);
  });

  it("counts retained bytes, not rendered characters, for invalid UTF-8", () => {
    const tail = new OutputTail(4);
    tail.push(Buffer.from("ab€", "utf8")); // € is 3 bytes, so the tail cuts it
    tail.push(Buffer.from([0xe2, 0x82]));
    expect(tail.retained).toBe(4);
    expect(tail.bytes()).toEqual(Buffer.from([0x82, 0xac, 0xe2, 0x82]));
    expect(tail.text()).toContain("�");
  });
});

// --- 2. Real fixtures ---

/** The version on disk for a package the fixtures load. */
function installedVersion(name: string): string {
  const path =
    name === "@celsian/core"
      ? new URL("../../packages/core/package.json", import.meta.url)
      : new URL(`../node_modules/${name}/package.json`, import.meta.url);
  return (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;
}

describe("parseFixtureInfo", () => {
  it("accepts a complete report and rejects malformed ones", () => {
    const ok = { framework: "x", nodeEnv: null, node: "v26.0.0", packages: { x: "1.0.0" } };
    expect(parseFixtureInfo(JSON.stringify(ok))).toEqual(ok);
    expect(parseFixtureInfo(JSON.stringify({ ...ok, nodeEnv: "production" }))?.nodeEnv).toBe("production");
    expect(parseFixtureInfo("{")).toBeNull();
    expect(parseFixtureInfo(JSON.stringify({ ...ok, packages: null }))).toBeNull();
    expect(parseFixtureInfo(JSON.stringify({ ...ok, nodeEnv: 3 }))).toBeNull();
    expect(parseFixtureInfo(JSON.stringify({ ...ok, packages: [false] }))).toBeNull();
  });
});

describe("fixture environment checks", () => {
  const celsian = { id: "celsian", packages: ["@celsian/core"] };
  const good = { framework: "celsian", nodeEnv: null, node: "v26.12.0", packages: { "@celsian/core": "0.6.9" } };

  it("accepts a report with the right identity and every expected package resolved", () => {
    expect(checkFixtureInfo(good, celsian)).toEqual([]);
  });

  it("rejects a missing report, the wrong framework, and missing, extra or unresolved packages", () => {
    expect(checkFixtureInfo(null, celsian)).toEqual(["the fixture did not report its environment"]);
    expect(checkFixtureInfo({ ...good, framework: "wrong" }, celsian)).toEqual([
      'reported framework "wrong", expected "celsian"',
    ]);
    expect(checkFixtureInfo({ ...good, node: "" }, celsian)).toEqual(['reported Node version ""']);
    expect(checkFixtureInfo({ ...good, packages: {} }, celsian)).toEqual([
      'reported packages [], expected ["@celsian/core"]',
      "package @celsian/core version undefined is missing or unresolved",
    ]);
    expect(checkFixtureInfo({ ...good, packages: { "@celsian/core": "0.6.9", extra: "1" } }, celsian)).toEqual([
      'reported packages ["@celsian/core","extra"], expected ["@celsian/core"]',
    ]);
    for (const v of ["", "   ", " 1.0.0", "unknown"]) {
      expect(checkFixtureInfo({ ...good, packages: { "@celsian/core": v } }, celsian)).toEqual([
        `package @celsian/core version ${JSON.stringify(v)} is missing or unresolved`,
      ]);
    }
    const notString = { ...good, packages: { "@celsian/core": false as unknown as string } };
    expect(checkFixtureInfo(notString, celsian)).toEqual([
      "package @celsian/core version false is missing or unresolved",
    ]);
  });

  it("reports every way a later start differs from the first", () => {
    expect(diffFixtureInfo(good, { ...good })).toEqual([]);
    const later = { ...good, nodeEnv: "(unset)", node: "v27.0.0", packages: { "@celsian/core": "0.7.0" } };
    expect(diffFixtureInfo(good, later)).toEqual([
      'NODE_ENV "(unset)", was (unset)',
      "Node v27.0.0, was v26.12.0",
      "@celsian/core 0.7.0, was 0.6.9",
    ]);
  });

  it("treats unset NODE_ENV as different from the literal string (unset)", () => {
    expect(distinctNodeEnvs([good, { ...good, nodeEnv: "(unset)" }])).toEqual([null, "(unset)"]);
    expect(distinctNodeEnvs([good, { ...good }])).toEqual([null]);
    expect(formatNodeEnv(null)).toBe("(unset)");
    expect(formatNodeEnv("(unset)")).toBe('"(unset)"');
  });
});

describe.each(frameworks.map((f) => [f.label, f.id] as const))("%s fixture", (label, id) => {
  let server: ServerProcess;
  let baseUrl: string;

  beforeAll(async () => {
    server = await startServerProcess({
      label,
      args: ["--import", "tsx", RUNNER, id, "0"],
      port: 0,
      readyPath: "/json",
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  }, 30_000);

  afterAll(async () => {
    await server?.kill();
  });

  it("reports its effective NODE_ENV, Node version and package versions", () => {
    const def = frameworks.find((f) => f.id === id);
    expect(checkFixtureInfo(server.info, def as (typeof frameworks)[number])).toEqual([]);
    expect(server.info).toEqual({
      framework: id,
      nodeEnv: process.env.NODE_ENV ?? null,
      node: process.version,
      packages: Object.fromEntries((def?.packages ?? []).map((p) => [p, installedVersion(p)])),
    });
  });

  it.each(scenarios.map((s) => [s.name, s] as const))(
    "%s meets the contract on a keep-alive connection",
    async (_n, s) => {
      expect(checkProbe(s, await probe(baseUrl, s))).toEqual([]);
    },
  );

  it("passes an audited and a measured fixed-count load on every scenario", async () => {
    // Scenarios run side by side: autocannon finishes a fixed-count pass on its
    // one-second tick, so running them in turn would cost seconds, not load.
    const problems = await Promise.all(
      scenarios.map(async (s) => {
        const audit = newAudit();
        const audited = auditedLoadOptions(baseUrl, s, { amount: 200 }, 4, audit);
        const auditedProblems = checkLoadResult(s, await fixed(audited), 0, audit);
        if (audit.checked !== 200) auditedProblems.push(`audited ${audit.checked} of 200`);
        const lean = loadOptions(baseUrl, s, { amount: 200 }, 4);
        return [s.name, auditedProblems, checkLoadResult(s, await fixed(lean), 0)];
      }),
    );
    expect(problems).toEqual(scenarios.map((s) => [s.name, [], []]));
  }, 30_000);

  it("writes nothing from ready until its pipes close", async () => {
    await server.kill();
    expect(server.exited()).toBe(true);
    expect(server.outputSinceReady(), server.describeOutput()).toBe(0);
  }, 10_000);

  it("refuses to report ready on a port another process holds", async () => {
    const { server: squatter, baseUrl: taken } = await listen((_req, res) => sendJson(res, json.expectedBody));
    const port = Number(new URL(taken).port);
    try {
      await expect(
        startServerProcess({ label, args: ["--import", "tsx", RUNNER, id, String(port)], port, readyPath: "/json" }),
      ).rejects.toThrow(/exited \(code 1\) before becoming ready[\s\S]*(EADDRINUSE|already in use)/);
    } finally {
      await close(squatter);
    }
  }, 30_000);
});

// --- 3. Broken servers earlier harness versions passed ---

describe("false passes", () => {
  let foreign: Server | undefined;

  afterEach(async () => {
    await close(foreign);
    foreign = undefined;
  });

  it("catches a body that goes wrong under load while every status stays 200", async () => {
    let n = 0;
    const started = await listen((_req, res) =>
      sendJson(res, n++ % 2 === 0 ? json.expectedBody : '{"message":"Hello, World?"}'),
    );
    foreign = started.server;

    const result = await fixed(loadOptions(started.baseUrl, json, { amount: 200 }, 2));
    expect(result.statusCodeStats?.["200"]?.count).toBe(result.requests.total);
    expect(checkLoadResult(json, result, 0)).toEqual([
      expect.stringMatching(/responses did not match the expected body/),
    ]);
  });

  it("catches requests dropped by a clean connection close, which no autocannon error counter sees", async () => {
    let n = 0;
    const started = await listen((req, res) => {
      if (n++ % 2 === 1) {
        req.socket.end(); // graceful FIN, no response
        return;
      }
      sendJson(res, json.expectedBody);
    });
    foreign = started.server;

    const opts = loadOptions(started.baseUrl, json, { amount: 8 }, 1);
    const result = await fixed(opts);
    expect(result.errors + result.timeouts + result.resets + result.mismatches).toBe(0);
    expect(result.requests.total).toBeLessThan(result.requests.sent);
    expect(checkLoadResult(json, result, inFlightAllowance(opts))).toEqual([
      expect.stringMatching(/^\d+ more requests sent than answered beyond the allowed gap \(sent 8, completed \d+/),
    ]);
  });

  it("allows only the requests in flight when a clean timed pass stops", async () => {
    const started = await listen((_req, res) => sendJson(res, json.expectedBody));
    foreign = started.server;
    const opts = loadOptions(started.baseUrl, json, { duration: 1 }, 4);
    const result = await fixed(opts);
    expect(result.requests.sent - result.requests.total).toBeLessThanOrEqual(4);
    expect(checkLoadResult(json, result, inFlightAllowance(opts))).toEqual([]);
  });

  it("catches headers and framing that only appear on keep-alive load connections", async () => {
    const started = await listen((req, res) => {
      if (req.headers.connection === "close") return sendJson(res, json.expectedBody);
      res.writeHead(200, { "content-type": "application/json", "x-extra-work": "1" }); // chunked
      res.end(json.expectedBody);
    });
    foreign = started.server;

    // The previous probe: one request with Connection: close. It looked clean.
    const closeProbe = await new Promise<RawResponse>((resolve, reject) => {
      httpRequest(`${started.baseUrl}/json`, { agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }),
        );
      })
        .on("error", reject)
        .end();
    });
    // Its only fault is its own Connection: close. Headers and framing look clean.
    expect(checkResponse(json, closeProbe)).toEqual(["connection: close on a keep-alive request"]);

    const probeProblems = checkProbe(json, await probe(started.baseUrl, json));
    expect(probeProblems).toContain("probe request 1: unexpected header x-extra-work: 1");
    expect(probeProblems).toContain("probe request 1: content-length missing");

    const audit = newAudit();
    const audited = auditedLoadOptions(started.baseUrl, json, { amount: 20 }, 2, audit);
    expect(checkLoadResult(json, await fixed(audited), 0, audit)).toEqual([
      expect.stringMatching(/^20 responses broke the response contract: .*x-extra-work/),
    ]);
  });

  it("rejects a header named after an inherited object property", async () => {
    // `name in expected` accepted "constructor", since every object inherits it.
    const started = await listen((_req, res) => sendJson(res, json.expectedBody, { Constructor: "extra" }));
    foreign = started.server;

    expect(checkProbe(json, await probe(started.baseUrl, json))).toContain(
      "probe request 1: unexpected header constructor: extra",
    );
    const audit = newAudit();
    const audited = auditedLoadOptions(started.baseUrl, json, { amount: 8 }, 2, audit);
    expect(checkLoadResult(json, await fixed(audited), 0, audit)).toEqual([
      "8 responses broke the response contract: unexpected header constructor: extra",
    ]);
  });

  it("does not accept a port answered by another process as the fixture being ready", async () => {
    const started = await listen((_req, res) => res.end("{}"));
    foreign = started.server;
    const port = Number(new URL(started.baseUrl).port);
    await expect(
      startServerProcess({ label: "squat", args: [FAKE, "squat", String(port)], port, readyPath: "/json" }),
    ).rejects.toThrow(/exited \(code 1\) before becoming ready[\s\S]*EADDRINUSE/);
  });

  it("rejects a ready line for a port the child was not asked to bind", async () => {
    await expect(
      startServerProcess({ label: "clean", args: [FAKE, "clean", "0"], port: 1, readyPath: "/json" }),
    ).rejects.toThrow(/reported ready on port \d+, but was asked for 1/);
  });

  it("does not treat a listening server as ready until it reports ready itself", async () => {
    await expect(
      startServerProcess({
        label: "silent",
        args: [FAKE, "silent", "0"],
        port: 0,
        readyPath: "/json",
        timeoutMs: 1500,
      }),
    ).rejects.toThrow(/did not become ready within 1500ms/);
  });

  it("counts output a fixture writes while serving", async () => {
    const noisy = await startServerProcess({ label: "noisy", args: [FAKE, "noisy", "0"], port: 0, readyPath: "/json" });
    try {
      await probe(`http://127.0.0.1:${noisy.port}`, json);
    } finally {
      await noisy.kill();
    }
    // The readiness poll and both probe requests each logged a line.
    expect(noisy.outputSinceReady()).toBeGreaterThan(0);
    expect(noisy.describeOutput()).toContain("[noisy] handled GET /json");
  });

  it("counts output written in the same chunk as the ready line", async () => {
    const child = await startServerProcess({
      label: "after",
      args: [FAKE, "after-ready", "0"],
      port: 0,
      readyPath: "/json",
    });
    await child.kill();
    expect(child.outputSinceReady()).toBe("AFTER_READY_SENTINEL\n".length);
  });

  it("counts output written while answering the readiness poll", async () => {
    const child = await startServerProcess({
      label: "poll",
      args: [FAKE, "poll-noise", "0"],
      port: 0,
      readyPath: "/json",
    });
    await child.kill();
    expect(child.outputSinceReady()).toBeGreaterThan(0);
    expect(child.describeOutput()).toContain("[poll-noise] handled GET /json");
  });

  it("counts output a fixture buffers and only writes while shutting down", async () => {
    const late = await startServerProcess({
      label: "buffered",
      args: [FAKE, "buffered", "0"],
      port: 0,
      readyPath: "/json",
    });
    await probe(`http://127.0.0.1:${late.port}`, json);
    // Nothing has been written yet, so a check at this point sees silence.
    expect(late.outputSinceReady()).toBe(0);
    await late.kill();
    expect(late.outputSinceReady()).toBeGreaterThan(0);
    expect(late.describeOutput()).toContain("[buffered] handled GET /json");
  });

  it("keeps a bounded tail of a child that floods stderr", async () => {
    const flood = await startServerProcess({
      label: "flood",
      args: [FAKE, "flood", "0"],
      port: 0,
      readyPath: "/json",
      tailBytes: 1024,
    });
    await flood.kill();
    const text = flood.describeOutput();
    expect(text).toContain("stderr (1048576 bytes, last 1024 kept)");
    expect(text.length).toBeLessThan(4096);
  });
});
