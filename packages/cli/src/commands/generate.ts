// @celsian/cli: celsian generate command

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { UsageError } from "../utils/args.js";
import { CliError } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

/** Letters, digits, `-` and `_`, starting with a letter: safe as a file name, a URL segment and (camelCased) an identifier. */
const GENERATOR_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * The JavaScript identifier for a generator name: `user-profile` becomes
 * `userProfile`. Throws UsageError for a name that cannot be one, such as
 * `../x` or `2fa`, which used to be written straight into the file and
 * produced a module that did not parse.
 */
export function generatorIdentifier(name: string): string {
  if (!GENERATOR_NAME.test(name)) {
    throw new UsageError(
      `Invalid name "${name}": use letters, digits, "-" and "_", starting with a letter (e.g. products, user-profile).`,
    );
  }
  return name.replace(/[-_]+([A-Za-z0-9])/g, (_m, c: string) => c.toUpperCase()).replace(/[-_]+$/, "");
}

/**
 * The package a generated file imports Celsian's types from: `celsian` when
 * the project in the cwd depends on the umbrella package and not on
 * `@celsian/core` (the basic, rest-api and rpc-api scaffolds), otherwise
 * `@celsian/core`. A generated file that imported `@celsian/core` in a
 * project without it did not type-check.
 */
export function coreImportSpecifier(cwd: string = process.cwd()): "celsian" | "@celsian/core" {
  let manifest: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  } catch {
    return "@celsian/core";
  }
  const deps = { ...manifest?.devDependencies, ...manifest?.dependencies };
  return "celsian" in deps && !("@celsian/core" in deps) ? "celsian" : "@celsian/core";
}

/** Create `src/routes/<name>.ts`, refusing to overwrite. Returns the path relative to the cwd. */
function writeGenerated(name: string, content: string): string {
  const relPath = `src/routes/${name}.ts`;
  const filePath = join(process.cwd(), relPath);
  if (existsSync(filePath)) {
    throw new CliError("FILE_EXISTS", `File already exists: ${relPath}`, ["Pick another name or delete the file."]);
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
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
  const relPath = writeGenerated(
    name,
    `import type { PluginFunction } from '${coreImportSpecifier()}';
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
  );

  if (!options.quiet) {
    logger.success(`Generated RPC procedure: ${relPath}`);
    logger.info(
      `Register it in src/index.ts: import ${id}Rpc from './routes/${name}.js'; await app.register(${id}Rpc);`,
    );
  }
  return relPath;
}
