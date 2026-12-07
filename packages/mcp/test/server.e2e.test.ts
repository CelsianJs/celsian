// @celsian/mcp -- end to end: the official MCP SDK client, over stdio, against
// the built server and a project scaffolded from the rest-api template.
//
// Requires a build first (CI runs `pnpm build` before `pnpm test`): the server
// is started from dist exactly as `npx @celsian/mcp` would start it.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scaffold } from "../../create-celsian/src/scaffold.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const SERVER = join(REPO_ROOT, "packages/mcp/dist/index.js");
const TIMEOUT = 120_000;

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

let workRoot: string;
let projectDir: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args }, undefined, { timeout: TIMEOUT })) as ToolResult;
}

const parse = (result: ToolResult) => JSON.parse(result.content[0]?.text ?? "null");

beforeAll(async () => {
  const originalCwd = process.cwd();
  workRoot = mkdtempSync(join(REPO_ROOT, ".tmp-mcp-e2e-"));
  process.chdir(workRoot);
  try {
    scaffold("app", "rest-api", { log: () => {} });
  } finally {
    process.chdir(originalCwd);
  }
  projectDir = join(workRoot, "app");
  // Resolve the workspace builds, as `npm install` would resolve released ones.
  mkdirSync(join(projectDir, "node_modules/@celsian"), { recursive: true });
  symlinkSync(join(REPO_ROOT, "packages/celsian"), join(projectDir, "node_modules/celsian"));
  for (const name of ["core", "schema", "cli"]) {
    symlinkSync(join(REPO_ROOT, "packages", name), join(projectDir, "node_modules/@celsian", name));
  }
  // A second entry, to check per-call entry selection.
  writeFileSync(
    join(projectDir, "src/admin.ts"),
    "import { createApp } from 'celsian';\nexport const app = createApp();\napp.delete('/cache', () => null);\n",
  );

  client = new Client({ name: "celsian-mcp-e2e", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [SERVER, "--cwd", projectDir], stderr: "pipe" }),
  );
}, TIMEOUT);

afterAll(async () => {
  await client?.close();
  rmSync(workRoot, { recursive: true, force: true });
});

describe("@celsian/mcp over stdio", () => {
  it("identifies itself and distinguishes project execution from docs reads", async () => {
    expect(client.getServerVersion()?.name).toBe("celsian");
    expect(client.getInstructions()).toContain("validate_request");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_openapi",
      "list_routes",
      "read_doc",
      "search_docs",
      "validate_request",
    ]);
    for (const tool of tools) {
      const readsDocs = tool.name === "read_doc" || tool.name === "search_docs";
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: readsDocs, openWorldHint: !readsDocs });
      if (!readsDocs) {
        expect(tool.annotations).toMatchObject({ destructiveHint: true, idempotentHint: false });
        expect(tool.description).toContain("trusted projects");
      }
    }
    const validate = tools.find((t) => t.name === "validate_request");
    expect(validate?.inputSchema.required).toEqual(["method", "path"]);
  });

  it(
    "list_routes returns the scaffolded app's route table",
    async () => {
      const result = await call("list_routes");
      expect(result.isError).toBeUndefined();
      const { ok, entry, routes } = parse(result);
      expect(ok).toBe(true);
      expect(entry).toBe("src/index.ts");
      expect(routes).toEqual(
        expect.arrayContaining([
          { method: "GET", url: "/users", kind: "serverless", schemas: [] },
          { method: "POST", url: "/users", kind: "serverless", schemas: ["body"] },
          { method: "GET", url: "/users/:id", kind: "serverless", schemas: [] },
        ]),
      );
    },
    TIMEOUT,
  );

  it(
    "list_routes honours a per-call entry",
    async () => {
      const { routes } = parse(await call("list_routes", { entry: "src/admin.ts" }));
      expect(routes).toEqual([{ method: "DELETE", url: "/cache", kind: "serverless", schemas: [] }]);
    },
    TIMEOUT,
  );

  it(
    "get_openapi returns the document with the body schema",
    async () => {
      const { ok, source, document } = parse(await call("get_openapi"));
      expect(ok).toBe(true);
      expect(source).toBe("generated");
      expect(document.openapi).toBe("3.1.0");
      const schema = document.paths["/users"].post.requestBody.content["application/json"].schema;
      expect(schema.required).toEqual(["name", "email"]);
    },
    TIMEOUT,
  );

  it(
    "validate_request reports a valid body, an invalid one, and an unknown route",
    async () => {
      const valid = await call("validate_request", {
        method: "POST",
        path: "/users",
        body: { name: "Ada", email: "ada@example.com" },
      });
      expect(valid.isError).toBeUndefined();
      expect(parse(valid)).toMatchObject({ ok: true, matched: true, valid: true, route: { url: "/users" } });

      // The same body sent as a JSON-encoded string, as many clients do.
      const encoded = await call("validate_request", {
        method: "POST",
        path: "/users",
        body: JSON.stringify({ name: "Ada", email: "ada@example.com" }),
      });
      expect(parse(encoded)).toMatchObject({ ok: true, matched: true, valid: true });

      // Failing validation is an answer, not a tool error.
      const invalid = await call("validate_request", { method: "POST", path: "/users", body: { name: "Ada" } });
      expect(invalid.isError).toBeUndefined();
      const result = parse(invalid);
      expect(result.valid).toBe(false);
      expect(result.checked.body.issues.map((i: { path: string }) => i.path)).toContain("email");

      const unknown = await call("validate_request", { method: "PATCH", path: "/users/1" });
      expect(unknown.isError).toBe(true);
      expect(parse(unknown).error).toEqual({
        code: "NO_ROUTE",
        message: "No PATCH route for /users/1 (it accepts GET, HEAD, PUT, DELETE)",
      });
    },
    TIMEOUT,
  );

  it("search_docs labels excerpts from the project's AGENTS.md and core README once", async () => {
    const result = await call("search_docs", { query: "inject payload" });
    const text = result.content[0]?.text ?? "";
    expect(result.isError).toBeUndefined();
    const [core, guide] = text.split("\n\n---\n\n");
    expect(core).toMatch(/^## @celsian\/core: Testing with `inject\(\)`\n\n`app\.inject\(\)` runs a request/);
    expect(core).toContain("payload");
    expect(guide).toMatch(/^## AGENTS\.md: Testing\n\n```ts\n/);
    expect(guide).toContain("payload: { name: 'Ada' }");
  });

  it("read_doc returns a README by short name and lists docs for an unknown name", async () => {
    const core = await call("read_doc", { name: "core" });
    expect(core.content[0]?.text).toContain("# @celsian/core");
    expect(core.content[0]?.text).toMatch(/<!-- @celsian\/core@\d+\.\d+\.\d+ -->/);

    const missing = await call("read_doc", { name: "nope" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain("AGENTS.md");
    expect(missing.content[0]?.text).toContain("@celsian/core");
  });
});
