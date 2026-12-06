#!/usr/bin/env node

// @celsian/cli: Developer CLI (bin entry). Commands live in cli.ts.

import { runCli } from "./cli.js";
import { logger } from "./utils/logger.js";

runCli(process.argv.slice(2)).then(
  (code) => {
    // Set, not exit: `celsian dev` keeps its child process and watcher alive.
    if (code !== 0) process.exitCode = code;
  },
  (error: unknown) => {
    logger.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
