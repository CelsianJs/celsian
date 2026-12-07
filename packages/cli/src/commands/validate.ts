// @celsian/cli -- celsian validate command

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ValidateResult } from "../probe/protocol.js";
import { runProbe } from "../utils/app-entry.js";
import { UsageError } from "../utils/args.js";
import { CliError, printJson, probeError, resolveEntry } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

export interface ValidateOptions {
  entry?: string;
  /** JSON text, or `@path` to read it from a file. */
  body?: string;
  /** Query string, with or without the leading `?`. */
  query?: string;
  json?: boolean;
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function schemaUrl(): string {
  const require = createRequire(import.meta.url);
  return pathToFileURL(require.resolve("@celsian/schema")).href;
}

function coreUrl(): string {
  const require = createRequire(import.meta.url);
  return pathToFileURL(require.resolve("@celsian/core")).href;
}

function readBody(raw: string, cwd: string): unknown {
  let text = raw;
  if (raw.startsWith("@")) {
    const file = resolve(cwd, raw.slice(1));
    if (!existsSync(file)) throw new UsageError(`Body file not found: ${raw.slice(1)}`);
    text = readFileSync(file, "utf-8");
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`--body is not valid JSON: ${(error as Error).message}`);
  }
}

/**
 * Check a request against the schemas of the route it would reach, without
 * running any hook or handler. Sets exit code 1 when it does not match a route
 * or fails validation, so it can gate scripts.
 */
export async function validateCommand(method: string, path: string, options: ValidateOptions = {}): Promise<void> {
  const verb = method.toUpperCase();
  if (!METHODS.has(verb)) {
    throw new UsageError(`Unknown HTTP method "${method}". Use one of ${[...METHODS].join(", ")}.`);
  }
  if (!path.startsWith("/")) {
    throw new UsageError(`The path must start with "/" (got "${path}").`);
  }

  const cwd = process.cwd();
  const body = options.body === undefined ? undefined : readBody(options.body, cwd);
  const entryPath = resolveEntry(cwd, options.entry);

  let result: ValidateResult;
  try {
    ({ result } = await runProbe<ValidateResult>(entryPath, cwd, {
      mode: "validate",
      schemaUrl: schemaUrl(),
      coreUrl: coreUrl(),
      method: verb,
      path,
      body,
      hasBody: options.body !== undefined,
      query: (options.query ?? "").replace(/^\?/, ""),
    }));
  } catch (error) {
    throw probeError(error, cwd, entryPath);
  }

  if (!result.matched) {
    throw new CliError("NO_ROUTE", result.error);
  }

  if (options.json) {
    printJson({ ok: result.valid, entry: relative(cwd, entryPath), ...result });
  } else {
    const label = `${result.route.method} ${result.route.url}`;
    const parts = Object.entries(result.checked);
    if (parts.length === 0) {
      logger.info(`${verb} ${path} matches ${label}, which declares no request schema.`);
    } else if (result.valid) {
      logger.success(`${verb} ${path} matches ${label}: ${parts.map(([p]) => p).join(", ")} valid.`);
    } else {
      logger.error(`${verb} ${path} matches ${label} and fails validation:`);
      for (const [part, check] of parts) {
        if (!check || check.valid) continue;
        for (const issue of check.issues) {
          console.error(`    ${part}${issue.path ? `.${issue.path}` : ""}: ${issue.message}`);
        }
      }
    }
  }
  if (!result.valid) process.exitCode = 1;
}
