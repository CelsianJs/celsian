#!/usr/bin/env node

// @celsian/mcp: stdio MCP server (bin entry). stdout carries the protocol, so
// everything human-readable goes to stderr.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createCelsianMcpServer } from "./server.js";

const USAGE = `Usage: celsian-mcp [--cwd <project dir>] [--entry <file>]

Model Context Protocol server (stdio) for a CelsianJS project.

  --cwd <dir>     Project to inspect (default: the current directory)
  --entry <file>  Entry file that exports the app (default: src/index.ts, src/app.ts, src/server.ts, index.ts)
  --version       Print the version
  --help          Show this help

Register it with your agent, e.g. for Claude Code:
  claude mcp add celsian -- npx @celsian/mcp --cwd .
`;

function version(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version?: string;
    };
    return manifest.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function parse(argv: string[]): { cwd?: string; entry?: string } {
  const out: { cwd?: string; entry?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--help" || arg === "-h") {
      process.stderr.write(USAGE);
      process.exit(0);
    }
    if (arg === "--version" || arg === "-v") {
      process.stderr.write(`${version()}\n`);
      process.exit(0);
    }
    const [flag, inline] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg];
    if (flag === "--cwd" || flag === "--entry") {
      const value = inline ?? argv[++i];
      if (!value) {
        process.stderr.write(`${flag} needs a value.\n\n${USAGE}`);
        process.exit(1);
      }
      if (flag === "--cwd") out.cwd = resolve(value);
      else out.entry = value;
      continue;
    }
    process.stderr.write(`Unknown option "${arg}".\n\n${USAGE}`);
    process.exit(1);
  }
  return out;
}

const options = parse(process.argv.slice(2));
const server = createCelsianMcpServer({ ...options, version: version() });
await server.connect(new StdioServerTransport());
