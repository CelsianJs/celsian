// create-celsian, the bin end to end
//
// Why this file exists on top of args.test.ts: a correct parser is worthless if
// the bin does not consult it before scaffolding. This runs the real entry
// point in a real process and asserts on the exit code, the message the user
// reads, and whether a directory appeared on disk.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
// Exercise both published entry points after the workspace build.
const BIN = resolve(HERE, "../dist/index.js");
const CLI_BIN = resolve(HERE, "../../cli/dist/index.js");

let workRoot: string;

beforeAll(() => {
  // scaffold() refuses to write outside its cwd, so the scratch root is the cwd.
  workRoot = mkdtempSync(join(REPO_ROOT, ".tmp-bin-first-run-"));
});

afterAll(() => {
  if (workRoot) rmSync(workRoot, { recursive: true, force: true });
});

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runBin(args: string[], cwd = workRoot, bin = BIN): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [bin, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, npm_config_user_agent: "npm" },
      stdio: "pipe",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

describe("create-celsian bin", () => {
  it("scaffolds the template that was asked for when the flag survives", () => {
    const result = runBin(["ok-basic", "--template", "basic"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Template: basic");
    expect(result.stdout).toContain("  cd ok-basic\n");
    expect(existsSync(join(workRoot, "ok-basic/src/index.ts"))).toBe(true);
    expect(existsSync(join(workRoot, "ok-basic/Dockerfile"))).toBe(false);
  });

  it("refuses the argv `npm create celsian@latest x --template basic` produces, and writes nothing", () => {
    // npm swallows --template and hands the bin a bare `basic` positional.
    const result = runBin(["flag-basic", "basic"]);

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("Template: full");
    expect(result.stderr).toContain("npm create celsian@latest flag-basic -- --template basic");
    expect(existsSync(join(workRoot, "flag-basic"))).toBe(false);
  });
});

describe.each([
  { name: "create-celsian", bin: BIN, args: [] },
  { name: "celsian-create", bin: CLI_BIN, args: ["create"] },
])("$name destination guidance", ({ name, bin, args }) => {
  it("scaffolds in the current directory and prints commands that can run there", () => {
    const cwd = join(workRoot, name);
    mkdirSync(cwd);

    const result = runBin([...args, ".", "--template", "basic"], cwd, bin);

    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).name).toBe(name);
    expect(result.stdout).not.toMatch(/^\s+cd /m);
    expect(result.stdout).toContain("  npm install\n  npm run dev\n");

    const retry = runBin([...args, ".", "--template", "basic"], cwd, bin);
    expect(retry.status).toBe(1);
    expect(retry.stderr).toContain("already exists and is not empty");
  });

  it("prints the full relative path to a nested project", () => {
    const target = `${name}-workspace/my-api`;
    const result = runBin([...args, target, "--template", "basic"], workRoot, bin);

    expect(result.status).toBe(0);
    expect(existsSync(join(workRoot, target, "package.json"))).toBe(true);
    expect(result.stdout).toContain(`  cd ${target}\n`);
  });

  it("gives directory guidance when the parent path contains a space", () => {
    const target = `${name} workspace/my-api`;
    const result = runBin([...args, target, "--template", "basic"], workRoot, bin);

    expect(result.status).toBe(0);
    expect(existsSync(join(workRoot, target, "package.json"))).toBe(true);
    expect(result.stdout).toContain(`Change to the project directory (${target})`);
  });
});
