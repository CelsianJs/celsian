// @celsian/cli -- argv parsing, per-command help, exit codes and JSON output

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, runCli } from "../src/cli.js";
import { parseCommandArgs, UsageError } from "../src/utils/args.js";
import { shouldUseColor } from "../src/utils/logger.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const TMP_DIR = join(import.meta.dirname, ".tmp-cli-dispatch");
const SPAWN_TIMEOUT = 120_000;

/** Run the CLI in-process with stdout/stderr captured. */
async function cli(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const original = process.cwd();
  const exitCode = process.exitCode;
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(`${a.join(" ")}\n`));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(`${a.join(" ")}\n`));
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out.push(String(chunk));
    return true;
  });
  if (cwd) process.chdir(cwd);
  try {
    const code = await runCli(args);
    return { code, stdout: out.join(""), stderr: err.join("") };
  } finally {
    process.chdir(original);
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  }
}

describe("parseCommandArgs", () => {
  const spec = {
    name: "demo",
    summary: "",
    positionals: [{ name: "entry", description: "" }],
    flags: [
      { name: "out", short: "o", value: "file", description: "" },
      { name: "host", short: "H", value: "host", description: "" },
      { name: "json", description: "" },
    ],
  };

  it("reads long, short, inline and boolean flags plus positionals", () => {
    const parsed = parseCommandArgs(spec, ["src/app.ts", "--out", "a.json", "-H=0.0.0.0", "--json"]);
    expect(parsed.positionals).toEqual(["src/app.ts"]);
    expect(Object.fromEntries(parsed.flags)).toEqual({ out: "a.json", host: "0.0.0.0", json: true });
    expect(parsed.help).toBe(false);
  });

  it("rejects an unknown flag instead of ignoring it", () => {
    expect(() => parseCommandArgs(spec, ["--minfy"])).toThrow(UsageError);
    expect(() => parseCommandArgs(spec, ["--minfy"])).toThrow('Unknown option "--minfy" for `celsian demo`.');
  });

  it("rejects a value flag with no value, including one followed by another flag", () => {
    expect(() => parseCommandArgs(spec, ["--out"])).toThrow("--out needs a value");
    expect(() => parseCommandArgs(spec, ["--out", "--json"])).toThrow("--out needs a value");
    expect(() => parseCommandArgs(spec, ["--out="])).toThrow("--out needs a value");
  });

  it("rejects a value on a boolean flag and an extra positional", () => {
    expect(() => parseCommandArgs(spec, ["--json=yes"])).toThrow("does not take a value");
    expect(() => parseCommandArgs(spec, ["a.ts", "b.ts"])).toThrow('Unexpected argument "b.ts"');
  });

  it("treats --help and -h as help on every command", () => {
    expect(parseCommandArgs(spec, ["--help", "--bogus"]).help).toBe(true);
    expect(parseCommandArgs(spec, ["-h", "x"]).help).toBe(true);
    expect(parseCommandArgs({ name: "x", summary: "" }, ["-h"]).help).toBe(true);
  });

  it("leaves -h free on every real command, so it always means help", () => {
    for (const command of COMMANDS) {
      expect(
        command.spec.flags?.some((flag) => flag.short === "h"),
        command.spec.name,
      ).not.toBe(true);
    }
  });

  it("celsian dev -h prints help instead of asking for a host", async () => {
    const { code, stdout, stderr } = await cli(["dev", "-h"]);
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("--host, -H <host>");
  });

  it("stops option parsing at --", () => {
    expect(parseCommandArgs(spec, ["--", "--json"]).positionals).toEqual(["--json"]);
  });

  it("reports a missing required positional", () => {
    const required = { name: "x", summary: "", positionals: [{ name: "name", required: true, description: "" }] };
    expect(() => parseCommandArgs(required, [])).toThrow("Missing required argument <name>.");
  });
});

describe("shouldUseColor", () => {
  it("is on for a TTY and off otherwise", () => {
    expect(shouldUseColor({}, true)).toBe(true);
    expect(shouldUseColor({}, false)).toBe(false);
    expect(shouldUseColor({}, undefined)).toBe(false);
  });

  it("honors NO_COLOR over a TTY and FORCE_COLOR over a pipe", () => {
    expect(shouldUseColor({ NO_COLOR: "1" }, true)).toBe(false);
    expect(shouldUseColor({ NO_COLOR: "" }, true)).toBe(true);
    expect(shouldUseColor({ FORCE_COLOR: "1" }, false)).toBe(true);
    expect(shouldUseColor({ FORCE_COLOR: "0" }, true)).toBe(false);
    expect(shouldUseColor({ NO_COLOR: "1", FORCE_COLOR: "1" }, true)).toBe(false);
  });
});

describe("runCli: help and dispatch", () => {
  it("prints the top-level help listing every command, exit 0", async () => {
    const { code, stdout } = await cli(["--help"]);
    expect(code).toBe(0);
    for (const { spec } of COMMANDS) expect(stdout).toContain(`    ${spec.name}`);
  });

  it.each(COMMANDS.map((c) => c.spec.name))(
    "`%s --help` prints that command's usage and does nothing else",
    async (name) => {
      // Regression: `dev --help` started the dev server, `build --help` ran a
      // build and `routes --help` reported "Entry file not found: --help".
      const { code, stdout, stderr } = await cli([name, "--help"], FIXTURES);
      expect(code).toBe(0);
      expect(stdout).toContain(`Usage: celsian ${name}`);
      expect(stdout).toContain("--help");
      expect(stdout).not.toContain("╔═╗"); // no banner: the command did not start
      expect(stderr).toBe("");
    },
  );

  it("`help <command>` matches `<command> --help`", async () => {
    expect((await cli(["help", "routes"])).stdout).toBe((await cli(["routes", "--help"])).stdout);
  });

  it("fails with exit 1 on an unknown command or flag, naming it", async () => {
    const unknown = await cli(["deplyo"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Unknown command: deplyo");

    const flag = await cli(["build", "--minfy"]);
    expect(flag.code).toBe(1);
    expect(flag.stderr).toContain('Unknown option "--minfy"');
    expect(flag.stderr).toContain("celsian build --help");
  });

  it("rejects a non-numeric or out-of-range --port before starting anything", async () => {
    for (const port of ["abc", "70000", "-1", "1.5"]) {
      const { code, stderr } = await cli(["dev", `--port=${port}`], FIXTURES);
      expect(code, port).toBe(1);
      expect(stderr, port).toContain("--port must be an integer");
    }
  });

  it("rejects an unknown build format before loading esbuild", async () => {
    const { code, stderr } = await cli(["build", "--format", "umd"]);
    expect(code).toBe(1);
    expect(stderr).toContain("--format must be one of esm");
  });

  it("refuses cjs and iife up front, with the reason, instead of failing mid-build", async () => {
    for (const format of ["cjs", "iife"]) {
      const { code, stderr } = await cli(["build", "--format", format]);
      expect(code, format).toBe(1);
      expect(stderr, format).toContain(`--format ${format} is not supported`);
      expect(stderr, format).toContain("top-level await");
    }
  });

  it("build --json prints one document with the output files", async () => {
    const dir = join(TMP_DIR, "build-json");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "export const answer: number = 42;\n");
    const { code, stdout } = await cli(["build", "--json"], dir).finally(() =>
      rmSync(TMP_DIR, { recursive: true, force: true }),
    );
    expect(code).toBe(0);
    const doc = JSON.parse(stdout);
    expect(doc).toMatchObject({ ok: true, entry: join("src", "index.ts"), outdir: "dist", format: "esm" });
    expect(doc.outputs).toEqual([{ file: join("dist", "index.js"), bytes: expect.any(Number) }]);
    expect(doc.outputs[0].bytes).toBeGreaterThan(0);
  });

  it("build --json reports a failed build as BUILD_FAILED with exit 1", async () => {
    const dir = join(TMP_DIR, "build-json-fail");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "export const = ;\n");
    const { code, stdout } = await cli(["build", "--json"], dir).finally(() =>
      rmSync(TMP_DIR, { recursive: true, force: true }),
    );
    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual({
      ok: false,
      error: { code: "BUILD_FAILED", message: expect.stringContaining("index.ts") },
    });
  });

  it("prints usage errors as JSON under --json", async () => {
    const { code, stdout } = await cli(["routes", "--bogus", "--json"]);
    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual({
      ok: false,
      error: { code: "USAGE", message: expect.stringContaining("--bogus") },
    });
  });
});

describe("runCli: generate", () => {
  let dir: string;

  function linkRpc(): void {
    const scope = join(dir, "node_modules", "@celsian");
    mkdirSync(scope, { recursive: true });
    symlinkSync(join(import.meta.dirname, "../../rpc"), join(scope, "rpc"), "junction");
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "celsian-generate-test-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each(["route", "rpc"])("turns a kebab-case %s name into a valid identifier", async (type) => {
    // Regression: `generate route user-profile` wrote `const user-profileRoutes`,
    // a file that did not parse.
    if (type === "rpc") linkRpc();
    const { code } = await cli(["generate", type, "user-profile"], dir);
    expect(code).toBe(0);
    const source = readFileSync(join(dir, "src/routes/user-profile.ts"), "utf8");
    expect(source).toContain("userProfile");
    expect(source).not.toMatch(/user-profile(Routes|Rpc|Router)/);
    const { diagnostics } = ts.transpileModule(source, { reportDiagnostics: true, fileName: "x.ts" });
    expect(diagnostics ?? []).toEqual([]);
  });

  it("refuses a name that is not a safe file and identifier, writing nothing", async () => {
    for (const name of ["../escape", "2fa", "a b", "a.b"]) {
      const { code, stderr } = await cli(["generate", "route", name], dir);
      expect(code, name).toBe(1);
      expect(stderr, name).toContain("Invalid name");
    }
    expect(existsSync(join(dir, "src"))).toBe(false);
    expect(existsSync(join(import.meta.dirname, "escape.ts"))).toBe(false);
  });

  it("exits 1 when the file exists (it used to report the error and exit 0)", async () => {
    expect((await cli(["g", "route", "items"], dir)).code).toBe(0);
    const again = await cli(["g", "route", "items", "--json"], dir);
    expect(again.code).toBe(1);
    expect(JSON.parse(again.stdout).error.code).toBe("FILE_EXISTS");
  });

  it("reports the actual installed release and its core peer for a REST project without RPC", async () => {
    const manifest = '{"dependencies":{"celsian":"file:../celsian.tgz"}}\n';
    const lockfile = '{"lockfileVersion":3}\n';
    writeFileSync(join(dir, "package.json"), manifest);
    writeFileSync(join(dir, "package-lock.json"), lockfile);
    // Model a strict layout: core is available from celsian, not the project.
    const core = join(dir, "node_modules/celsian/node_modules/@celsian/core");
    mkdirSync(core, { recursive: true });
    writeFileSync(join(core, "package.json"), '{"name":"@celsian/core","version":"0.6.7","main":"index.js"}');
    writeFileSync(join(core, "index.js"), "");
    writeFileSync(join(dir, "node_modules/celsian/index.js"), "");

    const result = await cli(["g", "rpc", "billing", "--json"], dir);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      error: {
        code: "RPC_DEPENDENCY_MISSING",
        message: expect.stringContaining("Add @celsian/rpc@0.6.7 and @celsian/core@0.6.7"),
      },
    });
    expect(existsSync(join(dir, "src"))).toBe(false);
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(manifest);
    expect(readFileSync(join(dir, "package-lock.json"), "utf8")).toBe(lockfile);
  });

  it.each(["import", "require"])("checks the %s export condition before writing", async (condition) => {
    const rpc = join(dir, "node_modules", "@celsian", "rpc");
    mkdirSync(rpc, { recursive: true });
    writeFileSync(join(rpc, "package.json"), JSON.stringify({ exports: { [condition]: "./only.js" } }));
    writeFileSync(join(rpc, "only.js"), "throw new Error('preflight executed RPC');");
    const result = await cli(["g", "rpc", "billing", "--json"], dir);
    expect(result.code).toBe(condition === "import" ? 0 : 1);
    expect(existsSync(join(dir, "src/routes/billing.ts"))).toBe(condition === "import");
    if (condition === "require") expect(JSON.parse(result.stdout).error.code).toBe("RPC_DEPENDENCY_MISSING");
  });

  it("resolves RPC from the real output directory, including missing child directories", async () => {
    linkRpc();
    const sibling = mkdtempSync(join(tmpdir(), "celsian-routes-target-"));
    try {
      symlinkSync(sibling, join(dir, "src"), "junction");
      const result = await cli(["g", "rpc", "billing", "--json"], dir);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).error.code).toBe("RPC_DEPENDENCY_MISSING");
      expect(existsSync(join(sibling, "routes"))).toBe(false);

      const scope = join(sibling, "node_modules/@celsian");
      mkdirSync(scope, { recursive: true });
      symlinkSync(join(import.meta.dirname, "../../rpc"), join(scope, "rpc"), "junction");
      expect((await cli(["g", "rpc", "billing", "--json"], dir)).code).toBe(0);
      expect(existsSync(join(sibling, "routes/billing.ts"))).toBe(true);
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  it("points declared but uninstalled RPC dependencies to the normal install step", async () => {
    writeFileSync(join(dir, "package.json"), '{"dependencies":{"@celsian/rpc":"workspace:*"}}');
    const result = await cli(["g", "rpc", "billing"], dir);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("already declared in package.json");
    expect(result.stderr).toContain("package manager install");
    expect(result.stderr).not.toContain("@celsian/rpc@");
    expect(existsSync(join(dir, "src"))).toBe(false);
  });

  it("preserves the file-exists error even when RPC is missing", async () => {
    expect((await cli(["g", "route", "billing"], dir)).code).toBe(0);
    const file = join(dir, "src/routes/billing.ts");
    const before = readFileSync(file, "utf8");
    const result = await cli(["g", "rpc", "billing", "--json"], dir);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).error.code).toBe("FILE_EXISTS");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("reports the written file under --json", async () => {
    linkRpc();
    const { code, stdout } = await cli(["generate", "rpc", "billing", "--json"], dir);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ ok: true, type: "rpc", file: "src/routes/billing.ts" });
  });
});

describe("runCli: create --json", () => {
  beforeEach(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
  });
  afterEach(() => rmSync(TMP_DIR, { recursive: true, force: true }));

  it("prints the created project as JSON and nothing else", async () => {
    const { code, stdout } = await cli(["create", "my-api", "--template", "basic", "--json"], TMP_DIR);
    expect(code).toBe(0);
    const result = JSON.parse(stdout);
    expect(result).toMatchObject({ ok: true, dir: "my-api", projectName: "my-api", template: "basic" });
    expect(result.files).toContain("src/index.ts");
    expect(existsSync(join(TMP_DIR, "my-api/src/index.ts"))).toBe(true);
  });

  it("reports each scaffold failure with its own code and exit 1", async () => {
    const failures: Array<[string[], string]> = [
      [["create", "My_API", "--json"], "INVALID_NAME"],
      [["create", "my-api", "--template", "nope", "--json"], "UNKNOWN_TEMPLATE"],
    ];
    for (const [argv, expected] of failures) {
      const { code, stdout } = await cli(argv, TMP_DIR);
      expect(code, expected).toBe(1);
      expect(JSON.parse(stdout).error.code, expected).toBe(expected);
    }
    mkdirSync(join(TMP_DIR, "taken"), { recursive: true });
    writeFileSync(join(TMP_DIR, "taken", "README.md"), "mine\n");
    const { code, stdout } = await cli(["create", "taken", "--json"], TMP_DIR);
    expect(code).toBe(1);
    expect(JSON.parse(stdout).error.code).toBe("DIRECTORY_NOT_EMPTY");
  });
});

describe("runCli: deploy --json and next steps", () => {
  const dir = join(TMP_DIR, "Shop API");
  beforeEach(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
  });
  afterEach(() => rmSync(TMP_DIR, { recursive: true, force: true }));

  it("prints one document describing what it wrote", async () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@acme/Shop_API" }));
    const { code, stdout } = await cli(["deploy", "docker", "--json"], dir);
    expect(code).toBe(0);
    const result = JSON.parse(stdout);
    expect(result).toEqual({
      ok: true,
      target: "docker",
      generated: ["Dockerfile", ".dockerignore"],
      skipped: [],
      adapterPackage: null,
      nextStep: "Run `docker build -t acme-shop_api .` then `docker run -p 3000:3000 acme-shop_api`.",
      warnings: [],
    });
    expect(existsSync(join(dir, "Dockerfile"))).toBe(true);

    const again = JSON.parse((await cli(["deploy", "docker", "--json"], dir)).stdout);
    expect(again).toMatchObject({ ok: true, generated: [], skipped: ["Dockerfile", ".dockerignore"] });
  });

  it("names the docker image after the project, not a placeholder", async () => {
    const { code, stdout } = await cli(["deploy", "docker"], dir);
    expect(code).toBe(0);
    // No package.json: the directory name, folded to a valid image name.
    expect(stdout).toContain("docker build -t shop-api .");
    expect(stdout).not.toContain("my-api");
  });

  it("reports failures with their own codes", async () => {
    const cases: Array<[string[], string]> = [
      [["deploy", "heroku", "--json"], "UNKNOWN_TARGET"],
      [["deploy", "--json"], "NO_PLATFORM"],
      [["deploy", "docker", "--deploy", "--json"], "USAGE"],
    ];
    for (const [argv, expected] of cases) {
      const { code, stdout } = await cli(argv, dir);
      expect(code, expected).toBe(1);
      expect(JSON.parse(stdout), expected).toMatchObject({ ok: false, error: { code: expected } });
    }
  });
});

describe("runCli: routes, openapi, validate (integration)", () => {
  it("routes exits 1 with ENTRY_NOT_FOUND for a missing entry (it used to exit 0)", async () => {
    const human = await cli(["routes", "src/nope.ts"], FIXTURES);
    expect(human.code).toBe(1);
    expect(human.stderr).toContain("Entry file not found: src/nope.ts");

    const json = await cli(["routes", "src/nope.ts", "--json"], FIXTURES);
    expect(JSON.parse(json.stdout)).toEqual({
      ok: false,
      error: { code: "ENTRY_NOT_FOUND", message: "Entry file not found: src/nope.ts" },
    });
  });

  it(
    "routes --json lists each route with the schemas it declares",
    async () => {
      const { code, stdout } = await cli(["routes", "--json"], join(FIXTURES, "schema-routes"));
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toEqual({
        ok: true,
        entry: "src/index.ts",
        export: "default",
        routes: [
          { method: "POST", url: "/users", kind: "serverless", schemas: ["body"] },
          { method: "GET", url: "/users/me", kind: "serverless", schemas: [] },
          { method: "GET", url: "/users/:id", kind: "serverless", schemas: ["params", "querystring"] },
          { method: "OPTIONS", url: "/*path", kind: "serverless", schemas: [] },
        ],
      });
    },
    SPAWN_TIMEOUT,
  );

  it(
    "openapi returns the document the app serves when it registers openapi()",
    async () => {
      const { code, stdout } = await cli(["openapi", "--json"], join(FIXTURES, "openapi-plugin"));
      expect(code).toBe(0);
      const result = JSON.parse(stdout);
      expect(result).toMatchObject({ ok: true, source: "served", url: "/docs/openapi.json" });
      expect(result.document.info).toEqual({ title: "Fixture API", version: "9.9.9" });
      expect(Object.keys(result.document.paths)).toEqual(["/ping"]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "openapi uses the registered custom path under a plugin prefix",
    async () => {
      const cwd = join(FIXTURES, "openapi-plugin");
      const { app } = await import("./fixtures/openapi-plugin/src/custom.js");
      const spec = await app.inject({ url: "/v1/spec" });
      const ui = await app.inject({ url: "/v1/reference" });
      expect(await ui.text()).toContain("url: '/v1/spec'");

      const { code, stdout } = await cli(["openapi", "--entry", "src/custom.ts", "--json"], cwd);
      expect(code).toBe(0);
      const result = JSON.parse(stdout);
      expect(result).toMatchObject({ source: "served", url: "/v1/spec", document: await spec.json() });
      expect(Object.keys(result.document.paths)).toEqual(["/assets/openapi.json", "/ping"]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "openapi keeps suffix discovery for older app versions and checks the response shape",
    async () => {
      const cwd = join(FIXTURES, "openapi-plugin");
      const { code, stdout } = await cli(["openapi", "--entry", "src/legacy.ts", "--json"], cwd);
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        ok: true,
        source: "served",
        url: "/api-openapi.json",
        document: { info: { title: "Legacy API" } },
      });
    },
    SPAWN_TIMEOUT,
  );

  it(
    "openapi generates a fallback when the registered endpoint returns malformed OpenAPI JSON",
    async () => {
      const cwd = join(FIXTURES, "openapi-plugin");
      const { code, stdout } = await cli(["openapi", "--entry", "src/invalid.ts", "--json"], cwd);
      expect(code).toBe(0);
      const result = JSON.parse(stdout);
      expect(result).toMatchObject({
        ok: true,
        source: "generated",
        note: "GET /v1/docs/openapi.json did not return an OpenAPI document",
      });
      expect(Object.keys(result.document.paths)).toEqual(["/ping"]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "openapi generates a document from the route table otherwise, with stdout a clean document",
    async () => {
      const { code, stdout, stderr } = await cli(["openapi"], join(FIXTURES, "schema-routes"));
      expect(code).toBe(0);
      expect(stderr).toContain("Generated from the route table");
      const document = JSON.parse(stdout);
      expect(document.openapi).toBe("3.1.0");
      expect(document.paths["/users"].post.requestBody.content["application/json"].schema.required).toEqual([
        "name",
        "email",
      ]);
      expect(document.paths["/users/{id}"].get.parameters).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "id", in: "path", required: true })]),
      );
    },
    SPAWN_TIMEOUT,
  );

  it(
    "openapi --out writes the file",
    async () => {
      const out = join(TMP_DIR, "openapi.json");
      rmSync(TMP_DIR, { recursive: true, force: true });
      try {
        const { code, stdout } = await cli(["openapi", "--out", out], join(FIXTURES, "openapi-plugin"));
        expect(code).toBe(0);
        expect(stdout).toBe("");
        expect(JSON.parse(readFileSync(out, "utf8")).info.title).toBe("Fixture API");
      } finally {
        rmSync(TMP_DIR, { recursive: true, force: true });
      }
    },
    SPAWN_TIMEOUT,
  );

  it(
    "validate accepts a valid body and reports each failing field of an invalid one",
    async () => {
      const cwd = join(FIXTURES, "schema-routes");
      const ok = await cli(["validate", "POST", "/users", "--body", '{"name":"Ada","email":"ada@example.com"}'], cwd);
      expect(ok.code, ok.stderr).toBe(0);
      expect(ok.stdout).toContain("body valid");

      const bad = await cli(["validate", "post", "/users", "--body", '{"name":"","email":"nope"}', "--json"], cwd);
      expect(bad.code).toBe(1);
      const result = JSON.parse(bad.stdout);
      expect(result).toMatchObject({ ok: false, matched: true, valid: false, route: { url: "/users" } });
      expect(result.checked.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(["email", "name"]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "validate picks the route core would (static beats param) and checks params and query",
    async () => {
      const cwd = join(FIXTURES, "schema-routes");
      const me = JSON.parse((await cli(["validate", "GET", "/users/me", "--json"], cwd)).stdout);
      expect(me).toMatchObject({ matched: true, valid: true, route: { url: "/users/me" }, checked: {} });

      const bad = await cli(["validate", "GET", "/users/abc?expand=nope", "--json"], cwd);
      expect(bad.code).toBe(1);
      const result = JSON.parse(bad.stdout);
      expect(result.route.url).toBe("/users/:id");
      expect(result.params).toEqual({ id: "abc" });
      expect(result.checked.params.valid).toBe(false);
      expect(result.checked.querystring.valid).toBe(false);

      const good = await cli(["validate", "GET", "/users/12", "--query", "expand=posts", "--json"], cwd);
      expect(good.code).toBe(0);
      expect(JSON.parse(good.stdout).valid).toBe(true);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "validate uses the live router options and TypeBox coercion",
    async () => {
      const cwd = join(FIXTURES, "typebox-routes");
      const { app } = await import("./fixtures/typebox-routes/src/index.js");
      const url = "/v1/numbers/4?rows=3&rows=5&active=1";
      const response = await app.inject({ url });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ params: { id: 4 }, query: { rows: [3, 5], active: true } });

      const valid = await cli(["validate", "HEAD", url, "--json"], cwd);
      expect((await app.inject({ method: "HEAD", url })).status).toBe(200);
      expect(valid.code).toBe(0);
      expect(JSON.parse(valid.stdout)).toMatchObject({
        valid: true,
        route: { method: "GET", url: "/v1/numbers/:id" },
        params: { id: "4" },
        checked: { params: { valid: true }, querystring: { valid: true } },
      });

      const invalidUrl = "/v1/numbers/four?rows=3.5&active=maybe";
      expect((await app.inject({ url: invalidUrl })).status).toBe(400);
      const invalid = await cli(["validate", "GET", invalidUrl, "--json"], cwd);
      expect(invalid.code).toBe(1);
      expect(JSON.parse(invalid.stdout)).toMatchObject({
        matched: true,
        valid: false,
        checked: { params: { valid: false }, querystring: { valid: false } },
      });

      expect((await app.inject({ url: "/v1/fixed/" })).status).toBe(404);
      const miss = await cli(["validate", "GET", "/v1/fixed/", "--json"], cwd);
      expect(miss.code).toBe(1);
      expect(JSON.parse(miss.stdout)).toMatchObject({ error: { code: "NO_ROUTE" } });
    },
    SPAWN_TIMEOUT,
  );

  it(
    "validate fails with NO_ROUTE, listing the methods the path accepts but not a wildcard catch-all",
    async () => {
      const cwd = join(FIXTURES, "schema-routes");
      const wrongMethod = JSON.parse((await cli(["validate", "DELETE", "/users", "--json"], cwd)).stdout);
      expect(wrongMethod).toEqual({
        ok: false,
        error: { code: "NO_ROUTE", message: "No DELETE route for /users (it accepts POST)" },
      });
      const missing = await cli(["validate", "GET", "/nothing"], cwd);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain("No route matches /nothing");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "validate matches exactly the paths the app routes, aliased paths included",
    async () => {
      // `validate` used to carry its own copy of the router's matching rules.
      // The copy dropped empty segments, so `//users/me` and `/users//12`
      // matched a route while the app answers 404 (core refuses an aliased
      // path, so a guard on `/users/me` cannot be walked around). It now
      // matches with core's Router; this table holds it to the app's answers.
      const cwd = join(FIXTURES, "schema-routes");
      const { default: app } = (await import(join(cwd, "src/index.ts"))) as {
        default: { inject(options: { method: string; url: string }): Promise<Response> };
      };
      const paths = ["/users/me", "/users/12", "/users/12/", "//users/me", "/users//12", "/users/./me", "/nothing"];
      const table: Array<{ path: string; routed: boolean; validateMatched: boolean }> = [];
      for (const path of paths) {
        const response = await app.inject({ method: "GET", url: path });
        const result = JSON.parse((await cli(["validate", "GET", path, "--json"], cwd)).stdout);
        // Every matched path here passes its schemas, so a routed request answers 200.
        table.push({ path, routed: response.status === 200, validateMatched: result.matched === true });
      }
      expect(table.filter((row) => row.routed !== row.validateMatched)).toEqual([]);
      expect(table.find((row) => row.path === "//users/me")).toEqual({
        path: "//users/me",
        routed: false,
        validateMatched: false,
      });
    },
    SPAWN_TIMEOUT,
  );

  it("validate rejects bad input before loading the app", async () => {
    expect((await cli(["validate", "FETCH", "/x"])).stderr).toContain('Unknown HTTP method "FETCH"');
    expect((await cli(["validate", "GET", "x"])).stderr).toContain('must start with "/"');
    expect((await cli(["validate", "POST", "/x", "--body", "{nope"])).stderr).toContain("--body is not valid JSON");
  });
});

describe("README documents the CLI", () => {
  const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");

  it.each(COMMANDS.map((c) => [c.spec.name, c.spec] as const))(
    "documents `%s` and every flag it accepts",
    (name, spec) => {
      expect(readme).toContain(`celsian ${name}`);
      for (const flag of spec.flags ?? []) {
        expect(readme, `--${flag.name} of ${name}`).toContain(`--${flag.name}`);
      }
    },
  );
});
