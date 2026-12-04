// benchmarks/test/fixtures/fake-server.mjs - Stand-in for server-runner.ts, correct or deliberately broken.
//
// Usage: node fake-server.mjs <id> <port>      (port 0 = let the OS choose)
// Same arguments as server-runner.ts, so run.ts can start it through
// BENCH_SERVER_RUNNER. The behavior comes from FAKE_SERVER_MODE, or from <id>
// when that is unset:
//   clean     answers every benchmark scenario exactly like a real fixture
//   noisy     like clean, but writes a log line to stderr on every request
//   buffered  like clean, but queues a log line per request and only writes
//             them while shutting down (a buffered logger flushing on exit)
//   flood     writes 1 MiB to stderr before becoming ready, then is clean
//   after-ready  writes a line to stdout in the same write as the ready line
//   poll-noise   writes to stderr on its first request only (the readiness poll)
//   silent    listens and serves, but never prints the ready line
//   squat     tries to listen on a port someone else holds, so it crashes
//   no-info   like clean, but never reports its environment (the fixture line)
//   wrong-identity  reports framework "wrong"
//   unresolved      reports its package version as "unknown"
//   array-packages  reports `packages: [false]`
//   drift     reports a different NODE_ENV and package version on every start
//             after the first (FAKE_DRIFT_FILE marks that a start happened)
//
// Unless a mode says otherwise, it reports the packages the real fixture for
// <id> would report, at version 0.0.0-fake.

import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const mode = process.env.FAKE_SERVER_MODE || process.argv[2];
const port = Number(process.argv[3]);

const routes = {
  "GET /json": [200, '{"message":"Hello, World!"}'],
  "GET /user/42": [200, '{"id":"42","name":"User 42","email":"user42@test.com"}'],
  "GET /middleware": [200, '{"middleware":"ok"}'],
  "GET /error": [500, '{"error":"Intentional benchmark error"}'],
};
const middleware = { "x-mw-1": "true", "x-mw-2": "true", "x-mw-3": "true", "x-mw-4": "true", "x-mw-5": "true" };
const buffered = [];

const expectedPackages = {
  celsian: ["@celsian/core"],
  express: ["express"],
  fastify: ["fastify"],
  hono: ["hono", "@hono/node-server"],
};

function fixtureInfo() {
  const id = process.argv[2];
  let version = "0.0.0-fake";
  let nodeEnv = process.env.NODE_ENV ?? null;
  if (mode === "unresolved") version = "unknown";
  if (mode === "drift" && process.env.FAKE_DRIFT_FILE) {
    if (existsSync(process.env.FAKE_DRIFT_FILE)) {
      version = "9.9.9-drifted";
      nodeEnv = "drifted";
    } else writeFileSync(process.env.FAKE_DRIFT_FILE, "started");
  }
  const packages = Object.fromEntries((expectedPackages[id] ?? [id]).map((p) => [p, version]));
  return {
    framework: mode === "wrong-identity" ? "wrong" : id,
    nodeEnv,
    node: process.version,
    packages: mode === "array-packages" ? [false] : packages,
  };
}
let requests = 0;

function send(res, status, body, extra = {}) {
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...extra });
  res.end(body);
}

const server = createServer((req, res) => {
  const line = `[${mode}] handled ${req.method} ${req.url}`;
  if (mode === "noisy") console.error(line);
  if (mode === "buffered") buffered.push(line);
  if (mode === "poll-noise" && requests++ === 0) console.error(line);

  const key = `${req.method} ${req.url}`;
  if (key === "POST /echo") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => send(res, 200, Buffer.concat(chunks).toString("utf8")));
    return;
  }
  const route = routes[key];
  if (!route) return send(res, 404, '{"error":"not found"}');
  send(res, route[0], route[1], req.url === "/middleware" ? middleware : {});
});

if (mode === "flood") process.stderr.write("x".repeat(1024 * 1024));

server.listen(port, "127.0.0.1", () => {
  if (mode !== "no-info") console.log(`fixture ${JSON.stringify(fixtureInfo())}`);
  if (mode === "after-ready") process.stdout.write(`ready ${server.address().port}\nAFTER_READY_SENTINEL\n`);
  else if (mode !== "silent") console.log(`ready ${server.address().port}`);
});

process.on("SIGTERM", () => {
  if (buffered.length > 0) process.stderr.write(`${buffered.join("\n")}\n`);
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
