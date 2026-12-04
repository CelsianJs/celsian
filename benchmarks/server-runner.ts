// benchmarks/server-runner.ts - Child-process entry point for one benchmark server.
//
// Usage: tsx benchmarks/server-runner.ts <framework-id> <port>
//        (port 0 lets the OS choose a free port)
//
// run.ts spawns this so that each framework is measured in a FRESH process that
// does not share a V8 heap, JIT state or an event loop with the load generator
// or with any other framework.

import { getFramework } from "./frameworks.js";

const id = process.argv[2];
const port = Number(process.argv[3]);

if (!id || !Number.isInteger(port) || port < 0 || port > 65535) {
  console.error("usage: server-runner.ts <framework-id> <port>");
  process.exit(2);
}

const fw = getFramework(id);
if (!fw) {
  console.error(`unknown framework "${id}"`);
  process.exit(2);
}

// A bind failure rejects here and the process exits non-zero without ever
// printing the ready line.
const server = await fw.start(port);

if (!Number.isInteger(server.port) || server.port <= 0 || (port !== 0 && server.port !== port)) {
  console.error(`${fw.label} reported bound port ${server.port}, expected ${port || "a free port"}`);
  process.exit(1);
}

const shutdown = () => {
  server
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Tell the parent which port this process's own socket is bound to. The parent
// requires this line, then polls the port and checks this process is alive.
console.log(`ready ${server.port}`);
