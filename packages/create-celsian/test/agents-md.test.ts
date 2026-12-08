// create-celsian -- the AGENTS.md written into every generated project
//
// AGENTS.md teaches coding agents the API. A wrong claim there is worse than
// none: the agent writes code against it with confidence. So the claims that
// can drift are checked against the real packages:
//   - every `celsian` command and flag it names exists in @celsian/cli;
//   - its TypeScript examples compile against the built packages;
//   - the route example behaves the way the test example says it does.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS } from "../../cli/src/cli.js";
import { CELSIAN_VERSION, scaffold, templates } from "../src/scaffold.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const TSC = join(REPO_ROOT, "node_modules/.bin/tsc");
const VITEST = join(REPO_ROOT, "node_modules/.bin/vitest");
const NODE_TEMPLATES = Object.keys(templates).filter((name) => name !== "bun");

/** Fenced code blocks of a given language. */
function codeBlocks(markdown: string, lang: string): string[] {
  return [...markdown.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\`\`\``, "g"))].map((m) => m[1] as string);
}

describe("AGENTS.md in generated projects", () => {
  it.each(Object.keys(templates))("%s ships AGENTS.md and a CLAUDE.md that imports it", (name) => {
    const files = templates[name] as Record<string, string>;
    expect(files["AGENTS.md"]).toContain("# Working on {{name}}");
    expect(files["CLAUDE.md"]).toBe("@AGENTS.md\n");
    // The entry file it names is the one the template really has.
    const entry = name === "bun" ? "src/index.js" : "src/index.ts";
    expect(Object.keys(files)).toContain(entry);
    expect(files["AGENTS.md"]).toContain(`\`${entry}\``);
    // Every file it lists in the layout exists.
    for (const [, path] of (files["AGENTS.md"] as string).matchAll(/^- `([^`*]+\.[jt]s)`/gm)) {
      expect(Object.keys(files), `${name} AGENTS.md lists ${path}`).toContain(path);
    }
  });

  it.each(NODE_TEMPLATES)("%s installs the CLI that AGENTS.md tells agents to run", (name) => {
    const pkg = JSON.parse((templates[name] as Record<string, string>)["package.json"] as string);
    expect(pkg.devDependencies["@celsian/cli"]).toBe(CELSIAN_VERSION);
  });

  it.each(NODE_TEMPLATES)("%s: every `celsian` command and flag in AGENTS.md exists", (name) => {
    const markdown = (templates[name] as Record<string, string>)["AGENTS.md"] as string;
    const invocations = [...markdown.matchAll(/npx celsian ([a-z]+)([^`|\n]*)/g)];
    expect(invocations.length).toBeGreaterThan(0);
    for (const [, command, rest] of invocations) {
      const spec = COMMANDS.find((c) => c.spec.name === command)?.spec;
      expect(spec, `celsian ${command}`).toBeDefined();
      for (const [, flag] of (rest as string).matchAll(/--([a-z-]+)/g)) {
        expect(
          spec?.flags?.some((f) => f.name === flag),
          `celsian ${command} --${flag}`,
        ).toBe(true);
      }
    }
  });
});

describe("AGENTS.md examples against the real packages", () => {
  const markdown = (templates["rest-api"] as Record<string, string>)["AGENTS.md"] as string;
  const [routeExample, testExample] = codeBlocks(markdown, "ts");
  let workRoot: string;
  let projectDir: string;
  let originalCwd: string;

  beforeAll(() => {
    originalCwd = process.cwd();
    // scaffold() writes under process.cwd(); keep the scratch dir in the repo
    // so TypeBox and Vitest resolve from the root node_modules.
    workRoot = mkdtempSync(join(REPO_ROOT, ".tmp-agents-md-"));
    process.chdir(workRoot);
    scaffold("agents", "rest-api", { log: () => {} });
    projectDir = join(workRoot, "agents");
    writeFileSync(join(projectDir, "src/items.ts"), routeExample as string);
    writeFileSync(join(projectDir, "src/items.test.ts"), testExample as string);
    // Resolve `celsian` to this checkout's build, as an installed project would.
    mkdirSync(join(projectDir, "node_modules"), { recursive: true });
    symlinkSync(join(REPO_ROOT, "packages/celsian"), join(projectDir, "node_modules/celsian"));
  });

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(workRoot, { recursive: true, force: true });
  });

  it("has a route example and a test example", () => {
    expect(routeExample).toContain("app.post('/items'");
    expect(testExample).toContain("app.inject(");
  });

  it("compiles both examples with the project's strict tsconfig", () => {
    const tsconfigPath = join(projectDir, "tsconfig.json");
    const tsconfig = JSON.parse(readFileSync(tsconfigPath, "utf8"));
    tsconfig.compilerOptions = {
      ...tsconfig.compilerOptions,
      noEmit: true,
      types: ["node"],
      paths: {
        celsian: [join(REPO_ROOT, "packages/celsian/dist/index.d.ts")],
        "@celsian/*": [join(REPO_ROOT, "packages/*/dist/index.d.ts")],
      },
    };
    tsconfig.compilerOptions.outDir = undefined;
    writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2));

    // --listFiles still type-checks the project and shows which files were checked.
    const output = execFileSync(TSC, ["-p", projectDir, "--listFiles"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const compiledFiles = output.trim().split(/\r?\n/).map(normalize);
    expect(compiledFiles).toContain(join(projectDir, "src/items.ts"));
    expect(compiledFiles).toContain(join(projectDir, "src/items.test.ts"));
  }, 120_000);

  it("the test example passes against the route example", () => {
    // Its own config: otherwise Vitest walks up and finds this repo's.
    writeFileSync(
      join(projectDir, "vitest.config.mjs"),
      "export default { test: { include: ['src/**/*.test.ts'] } };\n",
    );
    const output = execFileSync(VITEST, ["run", "--config", "vitest.config.mjs", "--reporter=json"], {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    });
    expect(JSON.parse(output)).toMatchObject({
      numPassedTests: 1,
      testResults: [{ assertionResults: [{ title: "creates an item", status: "passed" }] }],
    });
  }, 120_000);

  it("the route example behaves as the prose describes", async () => {
    const { app } = (await import(pathToFileURL(join(projectDir, "src/items.ts")).href)) as {
      app: import("@celsian/core").CelsianApp;
    };

    const created = await app.inject({ method: "POST", url: "/items", payload: { name: "Ada" } });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: "1", name: "Ada" });

    const fetched = await app.inject({ url: "/items/1" });
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toContain("application/json");
    expect(await fetched.json()).toEqual({ id: "1", name: "Ada" });

    expect((await app.inject({ url: "/items/9" })).status).toBe(404);

    const invalid = await app.inject({ method: "POST", url: "/items", payload: { name: "" } });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { issues?: unknown }).issues).toBeDefined();

    // `body:` is another name for `payload:`, as the AGENTS.md says.
    const aliased = await app.inject({ method: "POST", url: "/items", body: { name: "Bo" } });
    expect(aliased.status).toBe(201);
  });
});
