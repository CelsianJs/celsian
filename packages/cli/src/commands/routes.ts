// @celsian/cli -- celsian routes command

import { relative } from "node:path";
import { probeApp, type RouteInfo } from "../utils/app-entry.js";
import { printJson, probeError, resolveEntry } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

export interface RoutesOptions {
  /** Print `{ ok, entry, export, routes }` as JSON instead of a table. */
  json?: boolean;
}

/**
 * Print the route table of the app exported by `entry` (default: the first of
 * src/index.ts, src/app.ts, src/server.ts, index.ts that exists).
 * Throws CliError when the entry is missing or exports no app.
 */
export async function routesCommand(entry?: string, options: RoutesOptions = {}): Promise<void> {
  const cwd = process.cwd();
  const entryPath = resolveEntry(cwd, entry);

  let routes: RouteInfo[];
  let exportName: string;
  try {
    ({ routes, exportName } = await probeApp(entryPath, cwd));
  } catch (error) {
    throw probeError(error, cwd, entryPath);
  }

  if (options.json) {
    printJson({ ok: true, entry: relative(cwd, entryPath), export: exportName, routes });
    return;
  }

  if (routes.length === 0) {
    logger.info("No routes registered.");
    return;
  }

  const methodWidth = 7;
  const urlWidth = Math.max(4, ...routes.map((r) => r.url.length));
  const kindWidth = Math.max(4, ...routes.map((r) => r.kind.length));

  console.log("");
  console.log(`  ${"METHOD".padEnd(methodWidth)}  ${"URL".padEnd(urlWidth)}  ${"KIND".padEnd(kindWidth)}  SCHEMAS`);
  console.log(`  ${"─".repeat(methodWidth)}  ${"─".repeat(urlWidth)}  ${"─".repeat(kindWidth)}  ${"─".repeat(7)}`);

  for (const route of routes) {
    const schemas = route.schemas.length > 0 ? route.schemas.join(", ") : "-";
    console.log(
      `  ${route.method.padEnd(methodWidth)}  ${route.url.padEnd(urlWidth)}  ${route.kind.padEnd(kindWidth)}  ${schemas}`,
    );
  }

  console.log("");
  logger.dim(`  ${routes.length} route${routes.length === 1 ? "" : "s"} registered`);
}
