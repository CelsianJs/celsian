// @celsian/cli -- Locate and inspect the user's exported CelsianApp

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { NO_APP_MARKER, type ProbeRequest, RESULT_MARKER, type RouteSummary } from "../probe/protocol.js";

const execFileAsync = promisify(execFile);

/** Entry files probed, in order, when no explicit entry is given. */
export const DEFAULT_ENTRY_CANDIDATES = ["src/index.ts", "src/app.ts", "src/server.ts", "index.ts"];

export type RouteInfo = RouteSummary;

export interface AppProbeResult {
  /** Absolute path of the entry file that was loaded. */
  entryPath: string;
  /** Which export holds the app: the default export, or the named `app` export. */
  exportName: "default" | "app";
  routes: RouteInfo[];
}

/** Why a probe failed, so callers can print an appropriate message. */
export type AppProbeFailure =
  | { reason: "no-app" }
  | { reason: "load-failed"; detail: string }
  | { reason: "bad-output" };

export class AppProbeError extends Error {
  readonly failure: AppProbeFailure;

  constructor(failure: AppProbeFailure) {
    super(failure.reason === "load-failed" ? failure.detail : failure.reason);
    this.name = "AppProbeError";
    this.failure = failure;
  }
}

/**
 * Pick the first existing entry candidate. Returns null when none exist.
 */
export function findDefaultEntry(cwd: string): string | null {
  for (const candidate of DEFAULT_ENTRY_CANDIDATES) {
    const abs = resolve(cwd, candidate);
    if (existsSync(abs)) return abs;
  }
  return null;
}

/**
 * The loader that runs inside the project. From `dist/` it is the compiled
 * `.js`; when this module runs from source (the test suite), the `.ts`.
 */
function loaderPath(): string {
  const js = fileURLToPath(new URL("../probe/loader.js", import.meta.url));
  return existsSync(js) ? js : fileURLToPath(new URL("../probe/loader.ts", import.meta.url));
}

/**
 * Load the user's entry module with tsx in a child process and answer one
 * query about the CelsianApp it exports.
 *
 * A child process because the entry is TypeScript, may use top-level await,
 * and commonly calls `serve()` on import.
 */
export async function runProbe<T>(
  entryPath: string,
  cwd: string,
  request: ProbeRequest,
): Promise<{ exportName: "default" | "app"; result: T }> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync("npx", ["tsx", loaderPath()], {
      cwd,
      encoding: "utf-8",
      // This budget covers an `npx tsx` COLD START, not the user's app doing
      // work, so it has to absorb module resolution and a TypeScript transpile
      // on a machine that may be busy. Unloaded it completes in well under a
      // second; on a loaded CI runner (or a laptop mid-build) it was observed
      // hitting the old 30s ceiling and failing a green build for no reason.
      // Overshooting here costs nothing in the normal case: the process exits
      // as soon as it has answered, and the timeout is only ever reached when
      // something is genuinely wrong.
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        // If the entry calls serve(), bind an ephemeral port so this never
        // fails with EADDRINUSE while the real dev server is running.
        PORT: "0",
        CELSIAN_PROBE_ENTRY: pathToFileURL(entryPath).href,
        CELSIAN_PROBE_REQUEST: JSON.stringify(request),
      },
    }));
  } catch (error) {
    const err = error as Error & { stderr?: string };
    const stderr = err.stderr ?? "";
    if (stderr.includes(NO_APP_MARKER)) {
      throw new AppProbeError({ reason: "no-app" });
    }
    throw new AppProbeError({ reason: "load-failed", detail: stderr.trim() || err.message });
  }

  // Find our marked JSON line; other lines may be console output from the
  // user's app initialization.
  const jsonLine = stdout
    .split("\n")
    .reverse()
    .find((line) => line.startsWith(RESULT_MARKER));

  if (!jsonLine) throw new AppProbeError({ reason: "bad-output" });

  try {
    return JSON.parse(jsonLine.slice(RESULT_MARKER.length)) as { exportName: "default" | "app"; result: T };
  } catch {
    throw new AppProbeError({ reason: "bad-output" });
  }
}

/** Which export holds the app, and the routes it registered. */
export async function probeApp(entryPath: string, cwd: string): Promise<AppProbeResult> {
  const { exportName, result } = await runProbe<{ routes: RouteInfo[] }>(entryPath, cwd, { mode: "routes" });
  return { entryPath, exportName, routes: result.routes };
}

/** A one-line, actionable description of a probe failure. */
export function describeProbeFailure(error: AppProbeError, entry: string): string {
  switch (error.failure.reason) {
    case "no-app":
      return `${entry} does not export a CelsianApp. Export it as the default export or as a named "app" export.`;
    case "bad-output":
      return `Loaded ${entry} but could not read its route table from the output.`;
    default:
      return `Failed to load ${entry}:\n${error.failure.detail}`;
  }
}
