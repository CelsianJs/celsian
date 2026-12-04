// benchmarks/frameworks.ts - Single registry of benchmark target servers.
//
// Shared by run.ts (spawns one child process per framework), server-runner.ts
// (the child entry point) and mem.ts (isolated RSS measurement).

import { startBenchServer } from "./server.js";
import { startExpressServer } from "./server-express.js";
import { startFastifyServer } from "./server-fastify.js";
import { startHonoServer } from "./server-hono.js";

/** A started fixture. `port` is the port its listening socket actually bound. */
export interface StartedServer {
  port: number;
  close: () => Promise<void>;
}

/** Start a fixture on `port`, or on a free port the OS picks when `port` is 0. Rejects if it cannot bind. */
export type ServerStarter = (port: number) => Promise<StartedServer>;

export interface FrameworkDef {
  /** argv-friendly id, e.g. "celsian" */
  id: string;
  /** display name used in tables */
  label: string;
  start: ServerStarter;
  /** npm packages whose versions the fixture reports, as the child process resolves them. */
  packages: string[];
}

export const frameworks: FrameworkDef[] = [
  { id: "celsian", label: "CelsianJS", start: startBenchServer, packages: ["@celsian/core"] },
  { id: "express", label: "Express", start: startExpressServer, packages: ["express"] },
  { id: "fastify", label: "Fastify", start: startFastifyServer, packages: ["fastify"] },
  { id: "hono", label: "Hono", start: startHonoServer, packages: ["hono", "@hono/node-server"] },
];

export function getFramework(id: string): FrameworkDef | undefined {
  return frameworks.find((f) => f.id === id);
}
