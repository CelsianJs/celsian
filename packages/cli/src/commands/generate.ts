// @celsian/cli: celsian generate command

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { moduleResolve } from "import-meta-resolve";
import { UsageError } from "../utils/args.js";
import { CliError } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

/** Letters, digits, `-` and `_`, starting with a letter: safe as a file name, a URL segment and (camelCased) an identifier. */
const GENERATOR_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * The JavaScript identifier for a generator name: `user-profile` becomes
 * `userProfile`. Throws UsageError for a name that cannot be one, such as
 * `../x` or `2fa`, which would otherwise be written straight into the file as
 * a module that does not parse.
 */
export function generatorIdentifier(name: string): string {
  if (!GENERATOR_NAME.test(name)) {
    throw new UsageError(
      `Invalid name "${name}": use letters, digits, "-" and "_", starting with a letter (e.g. products, user-profile).`,
    );
  }
  return name.replace(/[-_]+([A-Za-z0-9])/g, (_m, c: string) => c.toUpperCase()).replace(/[-_]+$/, "");
}

type CorePackage = "celsian" | "@celsian/core";

interface PackageManifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function readManifest(path: string): PackageManifest | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The generated module may not exist yet. Node imports it from the real path of its directory. */
function prospectiveModulePath(filePath: string): string {
  let ancestor = dirname(filePath);
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  return join(realpathSync(ancestor), relative(ancestor, filePath));
}

// Match the standard Node ESM export conditions on the running Node version.
const importConditions = new Set(["node", "import", "node-addons"]);
if (process.features.require_module) importConditions.add("module-sync");

/** Use ESM package exports without executing the project dependency. */
function resolveFrom(parent: string, specifier: string): string | undefined {
  try {
    if (process.versions.pnp) {
      const pnp = createRequire(parent)("pnpapi");
      return pnp.resolveRequest(specifier, parent, { conditions: importConditions }) ?? undefined;
    }
    return fileURLToPath(moduleResolve(specifier, pathToFileURL(parent), importConditions));
  } catch {
    return undefined;
  }
}

function installedCoreVersion(from: string, corePackage: CorePackage): string | undefined {
  const entry = resolveFrom(from, corePackage);
  if (!entry) return undefined;
  const core = corePackage === "celsian" ? resolveFrom(entry, "@celsian/core") : entry;
  if (!core) return undefined;

  // The package exports its entry point, but not package.json.
  for (let dir = dirname(core); ; dir = dirname(dir)) {
    const pkg = readManifest(join(dir, "package.json"));
    if (pkg?.name === "@celsian/core") {
      // Only suggest registry version specs, even for linked or packed installs.
      const version = pkg.version;
      return typeof version === "string" && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)
        ? version
        : undefined;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

function requireRpc(filePath: string, corePackage: CorePackage): void {
  const importer = prospectiveModulePath(filePath);
  if (resolveFrom(importer, "@celsian/rpc")) return;

  const manifest = readManifest(join(process.cwd(), "package.json"));
  const deps = {
    ...manifest?.dependencies,
    ...manifest?.devDependencies,
    ...manifest?.optionalDependencies,
    ...manifest?.peerDependencies,
  };
  const retry = "then rerun the generator.";
  let setup: string;
  if ("@celsian/rpc" in deps) {
    setup = `It is already declared in package.json. Run your project's package manager install command, ${retry}`;
  } else {
    const version = installedCoreVersion(importer, corePackage);
    if (version) {
      const spec =
        corePackage === "celsian" ? `@celsian/rpc@${version} and @celsian/core@${version}` : `@celsian/rpc@${version}`;
      setup = `Add ${spec} as runtime dependencies with your project's package manager, ${retry}`;
    } else {
      setup = `Install your project's Celsian dependencies, add @celsian/rpc from the same release as @celsian/core, ${retry}`;
    }
  }
  if (importer !== filePath) {
    setup += ` The linked output directory must be able to import @celsian/rpc from ${dirname(importer)}.`;
  }
  throw new CliError("RPC_DEPENDENCY_MISSING", `Cannot resolve @celsian/rpc from this project. ${setup}`);
}

/**
 * The package a generated file imports Celsian's types from: `celsian` when
 * the project in the cwd depends on the umbrella package and not on
 * `@celsian/core` (the basic, rest-api and rpc-api scaffolds), otherwise
 * `@celsian/core`. A generated file that imported `@celsian/core` in a
 * project without it did not type-check.
 */
export function coreImportSpecifier(cwd: string = process.cwd()): CorePackage {
  const manifest = readManifest(join(cwd, "package.json"));
  const deps = { ...manifest?.devDependencies, ...manifest?.dependencies };
  return "celsian" in deps && !("@celsian/core" in deps) ? "celsian" : "@celsian/core";
}

/** Create `src/routes/<name>.ts`, refusing to overwrite. Returns the path relative to the cwd. */
function writeGenerated(name: string, content: string, preflight?: (filePath: string) => void): string {
  const relPath = `src/routes/${name}.ts`;
  const filePath = join(process.cwd(), relPath);
  const fileExistsError = () =>
    new CliError("FILE_EXISTS", `File already exists: ${relPath}`, ["Pick another name or delete the file."]);
  if (existsSync(filePath)) throw fileExistsError();
  preflight?.(filePath);

  mkdirSync(dirname(filePath), { recursive: true });
  let fd: number;
  try {
    fd = openSync(filePath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw fileExistsError();
    throw error;
  }
  try {
    try {
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(filePath);
    throw error;
  }
  return relPath;
}

export function generateRoute(name: string, options: { quiet?: boolean } = {}): string {
  const id = generatorIdentifier(name);
  const relPath = writeGenerated(
    name,
    `import type { PluginFunction } from '${coreImportSpecifier()}';

// Register on your Celsian app. In src/index.ts:
//   import ${id}Routes from './routes/${name}.js';
//   await app.register(${id}Routes);
// Pass { prefix: '/api' } to mount it under a path; a prefix also keeps any
// hook added here off the rest of the app.
const ${id}Routes: PluginFunction = async (app) => {
  app.get('/${name}', (req, reply) => {
    return reply.json({ message: '${name} route' });
  });

  app.get('/${name}/:id', (req, reply) => {
    return reply.json({ id: req.params.id });
  });
};

export default ${id}Routes;
`,
  );

  if (!options.quiet) {
    logger.success(`Generated route: ${relPath}`);
    logger.info(
      `Register it in src/index.ts: import ${id}Routes from './routes/${name}.js'; await app.register(${id}Routes);`,
    );
  }
  return relPath;
}

export function generateRpc(name: string, options: { quiet?: boolean } = {}): string {
  // RPC procedures live alongside routes in `src/routes/` to match the
  // convention shipped by the create-celsian scaffold (e.g. src/routes/rpc.ts).
  const id = generatorIdentifier(name);
  const corePackage = coreImportSpecifier();
  const relPath = writeGenerated(
    name,
    `import type { PluginFunction } from '${corePackage}';
import { procedure, RPCHandler, router } from '@celsian/rpc';

// RPC procedures for the "${id}" namespace. Add \`.input(schema)\` (Zod,
// TypeBox, or Valibot) before \`.query\`/\`.mutation\` to validate and type \`input\`.
// Without a schema, \`input\` is \`unknown\`.
export const ${id}Router = router({
  ${id}: {
    list: procedure.query(async () => {
      return [] as Array<{ id: string }>;
    }),

    getById: procedure
      // .input(z.object({ id: z.string() }))
      .query(async ({ input }) => {
        return { item: input };
      }),

    create: procedure
      // .input(z.object({ name: z.string() }))
      .mutation(async ({ input }) => {
        return { created: true, data: input };
      }),
  },
});

// Register on your Celsian app. In src/index.ts:
//   import ${id}Rpc from './routes/${name}.js';
//   await app.register(${id}Rpc);
// Procedures are served under \`/_rpc/*\`: GET for queries, POST for mutations
// (e.g. GET /_rpc/${id}.list).
const ${id}Rpc: PluginFunction = async (app) => {
  new RPCHandler(${id}Router).mount(app);
};

export default ${id}Rpc;
`,
    (filePath) => requireRpc(filePath, corePackage),
  );

  if (!options.quiet) {
    logger.success(`Generated RPC procedure: ${relPath}`);
    logger.info(
      `Register it in src/index.ts: import ${id}Rpc from './routes/${name}.js'; await app.register(${id}Rpc);`,
    );
  }
  return relPath;
}
