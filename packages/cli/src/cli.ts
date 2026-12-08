// @celsian/cli -- Command registry and dispatcher
//
// Every command is declared once (its flags, positionals and help text) and
// parsed by the same code, so `celsian <command> --help` always matches what
// the command accepts, and an unknown flag is an error instead of being
// silently ignored.

import { buildCommand } from "./commands/build.js";
import { createCommand, type Template } from "./commands/create.js";
import { deployCommand } from "./commands/deploy.js";
import { devCommand } from "./commands/dev.js";
import { generateRoute, generateRpc } from "./commands/generate.js";
import { openapiCommand } from "./commands/openapi.js";
import { routesCommand } from "./commands/routes.js";
import { validateCommand } from "./commands/validate.js";
import {
  booleanFlag,
  type CommandSpec,
  commandHelp,
  JSON_FLAG,
  type ParsedCommandArgs,
  parseCommandArgs,
  stringFlag,
  UsageError,
} from "./utils/args.js";
import { getVersion, printBanner } from "./utils/banner.js";
import { CliError, printJson } from "./utils/cli-error.js";
import { logger } from "./utils/logger.js";

interface Command {
  spec: CommandSpec;
  run(args: ParsedCommandArgs): Promise<number | void>;
}

const ENTRY_FLAG = { name: "entry", short: "e", value: "path", description: "Entry file that exports the app" };

function parsePort(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new UsageError(`--port must be an integer from 0 to 65535 (got "${raw}").`);
  }
  return port;
}

function oneOf(flag: string, value: string, allowed: readonly string[]): string {
  if (!allowed.includes(value)) {
    throw new UsageError(`--${flag} must be one of ${allowed.join(", ")} (got "${value}").`);
  }
  return value;
}

/**
 * `celsian build` emits ESM only. `@celsian/schema` loads TypeBox with a
 * top-level await, which esbuild cannot express in a cjs or iife bundle, so
 * those formats failed on every Celsian app after a full build attempt.
 */
function buildFormat(value: string | undefined): string {
  if (value === "cjs" || value === "iife") {
    throw new UsageError(
      `--format ${value} is not supported: Celsian packages are ESM and use top-level await, which a ${value} bundle cannot contain. Build with the default esm.`,
    );
  }
  return oneOf("format", value ?? "esm", ["esm"]);
}

export const COMMANDS: Command[] = [
  {
    spec: {
      name: "dev",
      summary: "Run the app with tsx, restart on changes under src/, load .env",
      flags: [
        { name: "entry", short: "e", value: "path", description: "Entry file (default: src/index.ts)" },
        { name: "port", short: "p", value: "port", description: "Exported to the app as PORT" },
        { name: "host", short: "H", value: "host", description: "Exported to the app as HOST" },
        { name: "env-file", value: "path", description: "Env file to load (default: .env when present)" },
      ],
    },
    async run(args) {
      printBanner();
      return devCommand({
        entry: stringFlag(args, "entry"),
        port: parsePort(stringFlag(args, "port")),
        host: stringFlag(args, "host"),
        envFile: stringFlag(args, "env-file"),
      });
    },
  },
  {
    spec: {
      name: "create",
      summary: "Scaffold a new Celsian project",
      positionals: [{ name: "name", required: true, description: "Directory to create (. for the current one)" }],
      flags: [
        {
          name: "template",
          short: "t",
          value: "id",
          description: "full (default), basic, rest-api, rpc-api or bun",
        },
        { name: "force", description: "Scaffold into a non-empty directory, overwriting template files" },
        JSON_FLAG,
      ],
      notes: [
        "Templates:",
        "  full        Full-stack API with auth, CRUD, RPC, tasks, cron, OpenAPI, Docker",
        "  bun         Bun HTTP server with a health route",
        "  basic       Minimal API server",
        "  rest-api    REST API with TypeBox schemas",
        "  rpc-api     RPC-first with typed client",
      ],
    },
    async run(args) {
      const template = (stringFlag(args, "template") ?? "full") as Template;
      await createCommand(args.positionals[0] as string, template, {
        force: booleanFlag(args, "force"),
        json: booleanFlag(args, "json"),
      });
    },
  },
  {
    spec: {
      name: "generate",
      aliases: ["g"],
      summary: "Write a starter route or RPC file to src/routes/<name>.ts",
      positionals: [
        { name: "type", required: true, description: "route or rpc" },
        { name: "name", required: true, description: "Letters, digits, - and _ (e.g. products, user-profile)" },
      ],
      flags: [JSON_FLAG],
      notes: [
        "Existing files are never overwritten.",
        "RPC generation requires @celsian/rpc installed in the project.",
      ],
    },
    async run(args) {
      const [type, name] = args.positionals as [string, string];
      const json = booleanFlag(args, "json");
      let file: string;
      if (type === "route") file = generateRoute(name, { quiet: json });
      else if (type === "rpc") file = generateRpc(name, { quiet: json });
      else throw new UsageError(`Unknown generator "${type}". Use "route" or "rpc".`);
      if (json) printJson({ ok: true, type, file });
    },
  },
  {
    spec: {
      name: "routes",
      summary: "Print every route the app registers",
      positionals: [
        { name: "entry", description: "Entry file (default: src/index.ts, src/app.ts, src/server.ts, index.ts)" },
      ],
      flags: [ENTRY_FLAG, JSON_FLAG],
      notes: [
        "The entry is imported to read the table. Guard any top-level serve() call",
        "behind an entry-point check, as the scaffolded templates do.",
      ],
    },
    async run(args) {
      await routesCommand(args.positionals[0] ?? stringFlag(args, "entry"), { json: booleanFlag(args, "json") });
    },
  },
  {
    spec: {
      name: "openapi",
      summary: "Print the app's OpenAPI 3.1 document",
      positionals: [
        { name: "entry", description: "Entry file (default: src/index.ts, src/app.ts, src/server.ts, index.ts)" },
      ],
      flags: [
        ENTRY_FLAG,
        { name: "out", short: "o", value: "file", description: "Write the document to a file instead of stdout" },
        JSON_FLAG,
      ],
      notes: [
        "Uses the document the app serves when it registers openapi(), otherwise",
        "generates one from the route table with default metadata.",
      ],
    },
    async run(args) {
      await openapiCommand(args.positionals[0] ?? stringFlag(args, "entry"), {
        out: stringFlag(args, "out"),
        json: booleanFlag(args, "json"),
      });
    },
  },
  {
    spec: {
      name: "validate",
      summary: "Check a request against its route's schemas without running hooks or handlers",
      positionals: [
        { name: "method", required: true, description: "HTTP method, e.g. POST" },
        { name: "path", required: true, description: "Request path, may include ?query" },
      ],
      flags: [
        ENTRY_FLAG,
        { name: "body", short: "b", value: "json", description: "JSON request body, or @file to read it from a file" },
        { name: "query", short: "q", value: "string", description: "Query string, e.g. page=2&limit=10" },
        JSON_FLAG,
      ],
      notes: [
        "Exits 1 when no route matches or validation fails.",
        "",
        "Example:",
        `  celsian validate POST /users --body '{"name":"Ada","email":"ada@example.com"}'`,
      ],
    },
    async run(args) {
      const [method, path] = args.positionals as [string, string];
      await validateCommand(method, path, {
        entry: stringFlag(args, "entry"),
        body: stringFlag(args, "body"),
        query: stringFlag(args, "query"),
        json: booleanFlag(args, "json"),
      });
    },
  },
  {
    spec: {
      name: "build",
      summary: "Bundle the app for production with esbuild",
      flags: [
        { name: "entry", short: "e", value: "path", description: "Entry file (default: src/index.ts)" },
        { name: "outdir", short: "o", value: "path", description: "Output directory (default: dist/)" },
        { name: "format", short: "f", value: "fmt", description: "esm (the only format Celsian apps can bundle to)" },
        { name: "target", value: "target", description: "esbuild target (default: es2022)" },
        { name: "platform", value: "platform", description: "node (default), browser or neutral" },
        { name: "minify", description: "Minify output" },
        { name: "verbose", description: "List each elided side-effect-only import" },
        JSON_FLAG,
      ],
      notes: ["Requires esbuild: npm install -D esbuild"],
    },
    async run(args) {
      const json = booleanFlag(args, "json");
      if (!json) printBanner();
      await buildCommand({
        entry: stringFlag(args, "entry") ?? "src/index.ts",
        outdir: stringFlag(args, "outdir") ?? "dist/",
        format: buildFormat(stringFlag(args, "format")),
        target: stringFlag(args, "target") ?? "es2022",
        minify: booleanFlag(args, "minify"),
        platform: oneOf("platform", stringFlag(args, "platform") ?? "node", ["node", "browser", "neutral"]),
        verbose: booleanFlag(args, "verbose"),
        json,
      });
    },
  },
  {
    spec: {
      name: "deploy",
      summary: "Generate platform config and a handler that imports your app",
      positionals: [{ name: "target", description: "Same as --platform" }],
      flags: [
        {
          name: "platform",
          short: "p",
          value: "target",
          description: "vercel, lambda, cloudflare, fly, railway or docker (auto-detected from config files)",
        },
        { name: "target", short: "t", value: "target", description: "Alias of --platform" },
        { name: "deploy", description: "Also build and run the platform CLI (not with --json)" },
        JSON_FLAG,
      ],
      notes: ["Existing files are never overwritten."],
    },
    async run(args) {
      const target = stringFlag(args, "platform") ?? stringFlag(args, "target") ?? args.positionals[0] ?? null;
      await deployCommand(target, { deploy: booleanFlag(args, "deploy"), json: booleanFlag(args, "json") });
    },
  },
];

function findCommand(name: string): Command | undefined {
  return COMMANDS.find((c) => c.spec.name === name || c.spec.aliases?.includes(name));
}

/** The top-level `celsian --help` text. */
export function topLevelHelp(): string {
  const width = Math.max(...COMMANDS.map((c) => c.spec.name.length));
  const lines = ["", "  Usage: celsian <command> [options]", "", "  Commands:", ""];
  for (const { spec } of COMMANDS) lines.push(`    ${spec.name.padEnd(width)}  ${spec.summary}`);
  lines.push(
    "",
    "  Options:",
    "",
    "    --version, -v  Show version",
    "    --help         Show this help",
    "",
    '  Run "celsian <command> --help" for a command\'s options.',
    "  routes, openapi, validate, build, generate, create and deploy accept --json for machine-readable output.",
    "",
  );
  return lines.join("\n");
}

function reportFailure(error: CliError | UsageError, command: string | undefined, json: boolean): void {
  const code = error instanceof CliError ? error.code : "USAGE";
  if (json) {
    printJson({ ok: false, error: { code, message: error.message } });
    return;
  }
  logger.error(error.message);
  if (error instanceof CliError) {
    for (const hint of error.hints) logger.hint(`  ${hint}`);
  } else {
    logger.hint(command ? `  Run "celsian ${command} --help" for usage.` : '  Run "celsian --help" for usage.');
  }
}

/**
 * Run the CLI with `argv` (without the node and script paths). Resolves to the
 * exit code; long-running commands (dev) resolve once started.
 */
export async function runCli(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  const json = rest.includes("--json");

  if (name === undefined || name === "--help" || name === "-h" || name === "help") {
    const topic = name === "help" ? rest[0] : undefined;
    const command = topic === undefined ? undefined : findCommand(topic);
    if (topic !== undefined && !command) {
      reportFailure(new UsageError(`Unknown command: ${topic}`), undefined, false);
      return 1;
    }
    if (command) console.log(commandHelp(command.spec));
    else {
      printBanner();
      console.log(topLevelHelp());
    }
    return 0;
  }
  if (name === "--version" || name === "-v") {
    console.log(getVersion());
    return 0;
  }

  const command = findCommand(name);
  if (!command) {
    reportFailure(new UsageError(`Unknown command: ${name}`), undefined, json);
    return 1;
  }

  try {
    const args = parseCommandArgs(command.spec, rest);
    if (args.help) {
      console.log(commandHelp(command.spec));
      return 0;
    }
    const code = await command.run(args);
    return code ?? (typeof process.exitCode === "number" ? process.exitCode : 0);
  } catch (error) {
    if (error instanceof CliError || error instanceof UsageError) {
      reportFailure(error, command.spec.name, json);
      return 1;
    }
    throw error;
  }
}
