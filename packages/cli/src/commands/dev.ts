// @celsian/cli: celsian dev command

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, type FSWatcher, watch } from "node:fs";
import { constants } from "node:os";
import { resolve } from "node:path";
import { CliError } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";
import { resolveTsxImport } from "../utils/tsx.js";

// Allow the default HTTP and task-worker shutdown deadlines to finish.
const CHILD_STOP_TIMEOUT = 25_000;

export interface DevOptions {
  entry?: string;
  port?: number;
  host?: string;
  /** Env file to load into the child process. Default: ".env". */
  envFile?: string;
}

export async function devCommand(options: DevOptions = {}): Promise<number> {
  const entry = options.entry ?? "src/index.ts";
  const cwd = process.cwd();
  const entryPath = resolve(cwd, entry);
  const envFile = options.envFile ?? ".env";
  const envFilePath = resolve(cwd, envFile);
  // Load .env exactly the way the scaffold's own `npm run dev` does, via Node's
  // --env-file. Without this, `celsian dev` and `npm run dev`
  // behave differently and a scaffolded project silently falls back to its
  // placeholder JWT_SECRET. Real environment variables still win: Node's
  // --env-file never overwrites a variable that is already set.
  const hasEnvFile = existsSync(envFilePath);
  // An explicitly requested env file that does not exist is a user error, not
  // something to silently ignore.
  if (!hasEnvFile && options.envFile) {
    throw new CliError("ENV_FILE_NOT_FOUND", `Env file not found: ${envFile}`);
  }

  // Fail with a clear, actionable message before spawning tsx: otherwise a
  // missing entry (wrong directory, or a project using `server.ts`) surfaces as
  // a raw "Cannot find module" stack trace from tsx. Mirrors `celsian routes`.
  if (!existsSync(entryPath)) {
    throw new CliError("ENTRY_NOT_FOUND", `Entry file not found: ${entry}`, [
      "Usage: celsian dev [--entry <file>] (default: src/index.ts)",
    ]);
  }

  let tsxImport: string;
  try {
    tsxImport = resolveTsxImport(cwd);
  } catch (error) {
    throw new CliError("TSX_NOT_FOUND", error instanceof Error ? error.message : String(error));
  }

  logger.info(`Starting dev server: ${entry}`);
  if (hasEnvFile) logger.dim(`  Loading environment from ${envFile}`);

  const args = ["--import", tsxImport, ...(hasEnvFile ? [`--env-file=${envFilePath}`] : []), entryPath];
  const env = {
    ...process.env,
    ...(options.port !== undefined ? { PORT: String(options.port) } : {}),
    ...(options.host ? { HOST: options.host } : {}),
  };

  return new Promise<number>((complete, reject) => {
    let watcher: FSWatcher | undefined;
    let child: ChildProcess | undefined;
    let forceStop: ReturnType<typeof setTimeout> | undefined;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let restarting = false;
    let signalExitCode: number | undefined;

    function dispose(): void {
      clearTimeout(forceStop);
      clearTimeout(debounceTimer);
      watcher?.close();
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
    }

    function stopChild(): void {
      const running = child;
      if (!running || forceStop) return;
      running.kill("SIGTERM");
      forceStop = setTimeout(() => {
        logger.warn("Dev server did not stop after SIGTERM, sending SIGKILL");
        running.kill("SIGKILL");
      }, CHILD_STOP_TIMEOUT);
    }

    function shutdown(code: number): void {
      if (signalExitCode !== undefined) return;
      signalExitCode = code;
      watcher?.close();
      if (child) {
        stopChild();
      } else {
        dispose();
        complete(code);
      }
    }

    const onInterrupt = () => shutdown(0);
    const onTerminate = () => shutdown(128 + constants.signals.SIGTERM);

    function onExit(code: number | null, signal: NodeJS.Signals | null): void {
      child = undefined;
      clearTimeout(forceStop);
      forceStop = undefined;
      if (signalExitCode === undefined && restarting) {
        restarting = false;
        start();
        return;
      }

      if (signalExitCode !== undefined) {
        dispose();
        complete(signalExitCode);
        return;
      }

      if (signal) {
        dispose();
        logger.error(`Dev server terminated by ${signal}`);
        complete(128 + constants.signals[signal]);
        return;
      }

      if (watcher) {
        if (code) logger.error(`Dev server exited with code ${code}`);
        else logger.dim("Dev server exited.");
        logger.dim("Waiting for changes...");
        return;
      }

      dispose();
      if (code) logger.error(`Dev server exited with code ${code}`);
      complete(code ?? 1);
    }

    function onError(error: Error): void {
      dispose();
      reject(new CliError("DEV_PROCESS_FAILED", `Could not run the dev server: ${error.message}`));
    }

    function start(): void {
      try {
        child = spawn(process.execPath, args, { cwd, stdio: "inherit", env });
      } catch (error) {
        onError(error as Error);
        return;
      }
      child.once("error", onError);
      child.once("exit", onExit);
    }

    function warnNoWatcher(): void {
      watcher?.close();
      watcher = undefined;
      logger.warn("File watching not available, running without auto-restart");
    }

    process.on("SIGINT", onInterrupt);
    process.on("SIGTERM", onTerminate);
    try {
      watcher = watch(resolve(cwd, "src"), { recursive: true }, (_event, filename) => {
        if (signalExitCode !== undefined || restarting) return;
        if (filename && (filename.endsWith(".ts") || filename.endsWith(".js"))) {
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (signalExitCode !== undefined || restarting) return;
            restarting = true;
            logger.dim("Restarting...");
            if (child) {
              stopChild();
            } else {
              restarting = false;
              start();
            }
          }, 50);
        }
      });
      watcher.once("error", () => {
        warnNoWatcher();
        if (!child && signalExitCode === undefined) {
          dispose();
          complete(1);
        }
      });
    } catch {
      warnNoWatcher();
    }

    start();
  });
}
