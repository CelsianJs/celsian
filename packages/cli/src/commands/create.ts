// @celsian/cli: celsian create command
// Delegates to create-celsian's scaffolder so `celsian create` and
// `npm create celsian` produce identical projects (all templates).

import { relative } from "node:path";
import { detectPackageManager, nextStepsLines, ScaffoldError, scaffold } from "create-celsian";
import { CliError, printJson } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

export type Template = "full" | "basic" | "rest-api" | "rpc-api" | "bun";

export interface CreateOptions {
  /** Scaffold into an existing non-empty directory. */
  force?: boolean;
  /** Print `{ ok, dir, projectName, template, files }` instead of progress lines. */
  json?: boolean;
}

export async function createCommand(
  name: string,
  template: Template = "full",
  options: CreateOptions = {},
): Promise<void> {
  let result: ReturnType<typeof scaffold>;
  try {
    result = scaffold(name, template, {
      force: options.force,
      log: options.json ? () => {} : (msg) => console.log(msg),
    });
  } catch (error) {
    if (error instanceof ScaffoldError) throw new CliError("SCAFFOLD_FAILED", error.message);
    throw error;
  }
  if (options.json) {
    printJson({
      ok: true,
      dir: relative(process.cwd(), result.dir) || ".",
      projectName: result.projectName,
      template,
      files: result.files,
    });
    return;
  }
  const pm = detectPackageManager();
  logger.success(`Project created at ${result.dir}`);
  for (const line of nextStepsLines(result.dir, template, pm)) {
    console.log(line);
  }
}
