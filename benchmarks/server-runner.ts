// benchmarks/server-runner.ts - Child-process entry point for one benchmark server.
//
// Usage: tsx benchmarks/server-runner.ts <framework-id> <port>
//        (port 0 lets the OS choose a free port)
//
// run.ts spawns this so that each framework is measured in a FRESH process that
// does not share a V8 heap, JIT state or an event loop with the load generator
// or with any other framework.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getFramework } from "./frameworks.js";

/** The version of `name` this process actually loads: resolve it, then walk up to its package.json. */
function packageVersion(name: string): string {
  try {
    let dir = dirname(fileURLToPath(import.meta.resolve(name)));
    for (;;) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
        if (pkg.name === name) return pkg.version ?? "unknown";
      } catch {
        // no package.json at this level
      }
      const up = dirname(dir);
      if (up === dir) return "unknown";
      dir = up;
    }
  } catch {
    return "unknown";
  }
}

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

// The environment this fixture really runs under, for the report. Printed
// before the ready line, so it is not counted as output under load.
const info = {
  framework: fw.id,
  nodeEnv: process.env.NODE_ENV ?? null,
  node: process.version,
  packages: Object.fromEntries(fw.packages.map((p) => [p, packageVersion(p)])),
};
console.log(`fixture ${JSON.stringify(info)}`);

// Tell the parent which port this process's own socket is bound to. The parent
// requires this line, then polls the port and checks this process is alive.
console.log(`ready ${server.port}`);
