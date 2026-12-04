#!/usr/bin/env node

// @celsian/cli: Developer CLI

import { buildCommand } from "./commands/build.js";
import { createCommand, type Template } from "./commands/create.js";
import { deployCommand } from "./commands/deploy.js";
import { devCommand } from "./commands/dev.js";
import { generateRoute, generateRpc } from "./commands/generate.js";
import { routesCommand } from "./commands/routes.js";
import { getVersion, printBanner } from "./utils/banner.js";
import { logger } from "./utils/logger.js";

const args = process.argv.slice(2);
const command = args[0];

async function main(): Promise<void> {
  switch (command) {
    case "dev": {
      printBanner();
      const port = getFlag(args, "--port", "-p");
      const host = getFlag(args, "--host", "-h");
      const entry = getFlag(args, "--entry", "-e");
      const envFile = getFlag(args, "--env-file");
      await devCommand({
        entry: entry ?? undefined,
        port: port ? parseInt(port, 10) : undefined,
        host: host ?? undefined,
        envFile: envFile ?? undefined,
      });
      break;
    }

    case "create": {
      const name = args[1];
      if (!name || name.startsWith("-")) {
        console.log("");
        console.log("  Usage: celsian create <name> [--template full|basic|rest-api|rpc-api|bun] [--force]");
        console.log("");
        console.log("  Templates:");
        console.log("    full        Full-stack API with auth, CRUD, RPC, tasks, cron, OpenAPI, Docker (default)");
        console.log("    bun         Bun HTTP server with a health route");
        console.log("    basic       Minimal API server");
        console.log("    rest-api    REST API with TypeBox schemas");
        console.log("    rpc-api     RPC-first with typed client");
        console.log("");
        console.log("  Options:");
        console.log("    --force     Scaffold into an existing non-empty directory");
        console.log("");
        console.log("  Use . as the project name to scaffold into the current directory.");
        console.log("");
        process.exit(name === "--help" || name === "-h" ? 0 : 1);
      }
      const template = (getFlag(args, "--template", "-t") ?? "full") as Template;
      await createCommand(name, template, { force: args.includes("--force") });
      break;
    }

    case "generate":
    case "g": {
      const type = args[1];
      const name = args[2];
      if (!type || !name) {
        logger.error("Usage: celsian generate <route|rpc> <name>");
        process.exit(1);
      }
      if (type === "route") {
        generateRoute(name);
      } else if (type === "rpc") {
        generateRpc(name);
      } else {
        logger.error(`Unknown generator: ${type}. Use "route" or "rpc".`);
        process.exit(1);
      }
      break;
    }

    case "routes": {
      const entry = args[1];
      await routesCommand(entry);
      break;
    }

    case "build": {
      printBanner();
      const entry = getFlag(args, "--entry", "-e") ?? "src/index.ts";
      const outdir = getFlag(args, "--outdir", "-o") ?? "dist/";
      const format = getFlag(args, "--format", "-f") ?? "esm";
      const target = getFlag(args, "--target") ?? "es2022";
      const minify = args.includes("--minify");
      const platform = getFlag(args, "--platform") ?? "node";
      const verbose = args.includes("--verbose");
      await buildCommand({ entry, outdir, format, target, minify, platform, verbose });
      break;
    }

    case "deploy": {
      const target = getFlag(args, "--platform", "-p") ?? getFlag(args, "--target", "-t") ?? args[1] ?? null;
      const shouldDeploy = args.includes("--deploy");
      await deployCommand(target, { deploy: shouldDeploy });
      break;
    }

    case "--version":
    case "-v": {
      console.log(getVersion());
      break;
    }

    case "--help":
    case "help":
    case undefined: {
      printBanner();
      console.log("  Commands:");
      console.log("");
      console.log("    dev                      Start dev server with file watching");
      console.log("    create <name>            Scaffold a new Celsian project");
      console.log("    generate route <name>    Generate a route file");
      console.log("    generate rpc <name>      Generate an RPC procedure");
      console.log("    routes                   Print registered routes");
      console.log("    build                    Bundle app for production");
      console.log("    deploy --platform <target>  Generate deployment files (auto-detects if omitted)");
      console.log("");
      console.log("  Dev options:");
      console.log("");
      console.log("    --entry, -e <path>       Entry point (default: src/index.ts)");
      console.log("    --port, -p <port>        Port to pass through as PORT");
      console.log("    --host, -h <host>        Host to pass through as HOST");
      console.log("    --env-file <path>        Env file to load (default: .env when present)");
      console.log("");
      console.log("  Build options:");
      console.log("");
      console.log("    --entry, -e <path>       Entry point (default: src/index.ts)");
      console.log("    --outdir, -o <path>      Output directory (default: dist/)");
      console.log("    --format, -f esm|cjs     Module format (default: esm)");
      console.log("    --target <target>        Build target (default: es2022)");
      console.log("    --platform node|browser  Target platform (default: node)");
      console.log("    --minify                 Minify output");
      console.log("    --verbose                List every elided side-effect-only import");
      console.log("");
      console.log("  Deploy targets:");
      console.log("");
      console.log("    vercel, lambda, cloudflare, fly, railway, docker");
      console.log("");
      console.log("  Options:");
      console.log("");
      console.log("    --version, -v            Show version");
      console.log("    --help                   Show this help");
      console.log("");
      break;
    }

    default: {
      logger.error(`Unknown command: ${command}`);
      logger.dim('Run "celsian --help" for usage.');
      process.exit(1);
    }
  }
}

function getFlag(args: string[], long: string, short?: string): string | null {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === long || (short && args[i] === short)) {
      return args[i + 1] ?? null;
    }
    if (args[i].startsWith(`${long}=`)) {
      return args[i].slice(long.length + 1);
    }
    if (short && args[i].startsWith(`${short}=`)) {
      return args[i].slice(short.length + 1);
    }
  }
  return null;
}

main().catch((error) => {
  logger.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
