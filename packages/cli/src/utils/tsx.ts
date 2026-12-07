// @celsian/cli -- Resolve the application's installed TypeScript loader

import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The loader URL for Node's --import option, resolved from the project directory. */
export function resolveTsxImport(cwd: string): string {
  const projectRequire = createRequire(resolve(cwd, "package.json"));
  try {
    return pathToFileURL(projectRequire.resolve("tsx")).href;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
    throw new Error("Cannot find tsx in this project. Install it with npm install -D tsx.", { cause: error });
  }
}
