// @celsian/cli: celsian build command

import { relative, resolve } from "node:path";
import { CliError, printJson } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

export interface BuildOptions {
  entry: string;
  outdir: string;
  /** Always `esm`; see `buildFormat` in cli.ts. */
  format: string;
  target: string;
  minify: boolean;
  platform: string;
  /** Print each elided side-effect-only import instead of just a count. */
  verbose?: boolean;
  /** Print one JSON document instead of progress output. */
  json?: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function buildCommand(options: BuildOptions): Promise<void> {
  const cwd = process.cwd();
  const entryPath = resolve(cwd, options.entry);
  const outdir = resolve(cwd, options.outdir);
  const json = options.json === true;

  /** Report a failure: one CliError under --json, otherwise each message on stderr and exit 1. */
  const fail = (code: string, messages: string[]): never => {
    if (json) throw new CliError(code, messages.join("\n"));
    for (const message of messages) logger.error(message);
    process.exit(1);
  };

  if (!json) {
    logger.info(`Building ${relative(cwd, entryPath)}`);
    logger.dim(
      `  format: ${options.format}  target: ${options.target}  platform: ${options.platform}${options.minify ? "  minify: on" : ""}`,
    );
  }

  let esbuild: typeof import("esbuild");
  try {
    esbuild = await import("esbuild");
  } catch {
    return fail("ESBUILD_NOT_INSTALLED", ["esbuild is required but not installed. Run: pnpm add -D esbuild"]);
  }

  const startTime = performance.now();

  try {
    const result = await esbuild.build({
      entryPoints: [entryPath],
      outdir,
      bundle: true,
      format: "esm",
      target: options.target,
      platform: options.platform as "node" | "browser" | "neutral",
      minify: options.minify,
      external: ["node:*"],
      metafile: true,
      logLevel: "silent",
    });

    const elapsed = performance.now() - startTime;

    // Gather output file info
    const outputs = Object.entries(result.metafile?.outputs);
    // esbuild emits `ignored-bare-import` for every side-effect-only import of a
    // package marked `"sideEffects": false` -- which is every Celsian package.
    // It is expected and harmless (the import is elided because the package
    // declares it has no side effects), but as a raw warning it reads like a
    // build problem. Count them instead of printing each one.
    const elidedImports = result.warnings.filter((w) => w.id === "ignored-bare-import");
    const realWarnings = result.warnings.filter((w) => w.id !== "ignored-bare-import");

    if (json) {
      printJson({
        ok: true,
        entry: relative(cwd, entryPath),
        outdir: relative(cwd, outdir),
        format: options.format,
        target: options.target,
        platform: options.platform,
        minify: options.minify,
        outputs: outputs.map(([file, meta]) => ({ file: relative(cwd, resolve(cwd, file)), bytes: meta.bytes })),
        warnings: realWarnings.map((w) => w.text),
        elidedImports: elidedImports.length,
        durationMs: Math.round(elapsed),
      });
      return;
    }

    if (outputs.length === 0) {
      logger.warn("Build produced no output files.");
      return;
    }

    console.log("");
    for (const [file, meta] of outputs) {
      const relPath = relative(cwd, resolve(cwd, file));
      const size = formatBytes(meta.bytes);
      logger.success(`${relPath}  ${size}`);
    }

    console.log("");
    logger.dim(`  Done in ${elapsed.toFixed(0)}ms`);

    if (realWarnings.length > 0) {
      console.log("");
      for (const warning of realWarnings) {
        logger.warn(`${warning.text}`);
      }
    }

    if (elidedImports.length > 0) {
      console.log("");
      logger.dim(
        `  ${elidedImports.length} side-effect-only import${elidedImports.length === 1 ? "" : "s"} elided ` +
          `(the package declares "sideEffects": false). This is expected -- run with --verbose for details.`,
      );
      if (options.verbose) {
        for (const warning of elidedImports) {
          logger.dim(`    ${warning.text}`);
        }
      }
    }
  } catch (error) {
    if (error && typeof error === "object" && "errors" in error) {
      const buildError = error as { errors: Array<{ text: string; location?: { file?: string; line?: number } }> };
      return fail(
        "BUILD_FAILED",
        buildError.errors.map((err) => {
          const loc = err.location ? ` (${err.location.file}:${err.location.line})` : "";
          return `${err.text}${loc}`;
        }),
      );
    }
    return fail("BUILD_FAILED", [`Build failed: ${error instanceof Error ? error.message : String(error)}`]);
  }
}
