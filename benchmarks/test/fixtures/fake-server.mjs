// benchmarks/test/fixtures/fake-server.mjs - Misbehaving stand-ins for server-runner.ts.
//
// Usage: node fake-server.mjs <mode> <port>
//   clean   serves GET /json correctly and prints the ready line
//   noisy   like clean, but writes a log line to stderr on every request
//   flood   writes 1 MiB to stderr before becoming ready, then serves quietly
//   silent  listens and serves, but never prints the ready line
//   squat   tries to listen on a port someone else already holds, so it crashes

import { createServer } from "node:http";

const [mode, portArg] = process.argv.slice(2);
const port = Number(portArg);
const body = '{"message":"Hello, World!"}';

const server = createServer((_req, res) => {
  if (mode === "noisy") console.error(`[noisy] handled ${_req.method} ${_req.url}`);
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
});

if (mode === "flood") process.stderr.write("x".repeat(1024 * 1024));

server.listen(port, "127.0.0.1", () => {
  if (mode !== "silent") console.log(`ready ${port}`);
});

process.on("SIGTERM", () => server.close(() => process.exit(0)));
