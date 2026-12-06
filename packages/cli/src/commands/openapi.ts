// @celsian/cli -- celsian openapi command

import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { OpenAPIResult } from "../probe/protocol.js";
import { runProbe } from "../utils/app-entry.js";
import { CliError, printJson, probeError, resolveEntry } from "../utils/cli-error.js";

export interface OpenAPIOptions {
  /** Write the document to this file instead of stdout. */
  out?: string;
  /** Print `{ ok, source, document }` (or the error) as JSON. */
  json?: boolean;
}

/** URL of this CLI's own core OpenAPI generator, used when the app serves no document. */
export function generatorUrl(): string {
  const require = createRequire(import.meta.url);
  return pathToFileURL(require.resolve("@celsian/core/plugins/openapi")).href;
}

/**
 * Print the app's OpenAPI 3.1 document. When the app registers the openapi()
 * plugin, this is the document it serves (title, servers and security schemes
 * included). Otherwise it is generated from the route table with defaults.
 */
export async function openapiCommand(entry: string | undefined, options: OpenAPIOptions = {}): Promise<void> {
  const cwd = process.cwd();
  const entryPath = resolveEntry(cwd, entry);

  let result: OpenAPIResult;
  try {
    ({ result } = await runProbe<OpenAPIResult>(entryPath, cwd, { mode: "openapi", generatorUrl: generatorUrl() }));
  } catch (error) {
    throw probeError(error, cwd, entryPath);
  }

  const text = `${JSON.stringify(result.document, null, 2)}\n`;
  if (options.out) {
    const outPath = resolve(cwd, options.out);
    try {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, text, "utf-8");
    } catch (error) {
      throw new CliError("WRITE_FAILED", `Could not write ${options.out}: ${(error as Error).message}`);
    }
  }

  if (options.json) {
    printJson({
      ok: true,
      entry: relative(cwd, entryPath),
      source: result.source,
      ...(result.url ? { url: result.url } : {}),
      ...(result.note ? { note: result.note } : {}),
      ...(options.out ? { out: options.out } : { document: result.document }),
    });
    return;
  }

  // Status goes to stderr so stdout stays a clean document for `> openapi.json`.
  if (result.source === "generated") {
    const why = result.note ? ` (${result.note})` : " (the app does not register the openapi() plugin)";
    console.error(`Generated from the route table with default metadata${why}.`);
  }
  if (options.out) {
    console.error(`Wrote ${options.out}`);
  } else {
    process.stdout.write(text);
  }
}
