// @celsian/cli -- Failures a command reports to the user, and JSON output

import { existsSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { AppProbeError, DEFAULT_ENTRY_CANDIDATES, describeProbeFailure, findDefaultEntry } from "./app-entry.js";

/**
 * A command failed for a reason the user can act on. The top-level handler
 * prints `message` (or, under `--json`, `{ ok: false, error: { code, message } }`)
 * and exits 1. `code` is stable and meant for scripts and agents.
 */
export class CliError extends Error {
  readonly code: string;
  /** Extra lines printed after the message in human output. */
  readonly hints: string[];

  constructor(code: string, message: string, hints: string[] = []) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.hints = hints;
  }
}

/** Write one JSON document to stdout. */
export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Resolve the entry file a command should load: the one given, or the first
 * of the conventional candidates that exists.
 */
export function resolveEntry(cwd: string, entry: string | undefined): string {
  if (entry !== undefined) {
    const abs = resolve(cwd, entry);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      throw new CliError("ENTRY_NOT_FOUND", `Entry file not found: ${entry}`);
    }
    return abs;
  }
  const found = findDefaultEntry(cwd);
  if (!found) {
    throw new CliError("ENTRY_NOT_FOUND", `No entry file found. Looked for ${DEFAULT_ENTRY_CANDIDATES.join(", ")}.`, [
      "Pass the file that exports your app, e.g. src/main.ts.",
    ]);
  }
  return found;
}

/** Turn a probe failure into a CliError with a stable code. */
export function probeError(error: unknown, cwd: string, entryPath: string): unknown {
  if (!(error instanceof AppProbeError)) return error;
  const entry = relative(cwd, entryPath) || entryPath;
  const code =
    error.failure.reason === "no-app"
      ? "NO_APP_EXPORT"
      : error.failure.reason === "bad-output"
        ? "BAD_OUTPUT"
        : "LOAD_FAILED";
  return new CliError(code, describeProbeFailure(error, entry));
}
