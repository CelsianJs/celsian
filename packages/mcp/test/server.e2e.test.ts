// @celsian/mcp -- end to end: the official MCP SDK client, over stdio, against
// the built server and a project scaffolded from the rest-api template.
//
// Requires a build first (CI runs `pnpm build` before `pnpm test`). To run
// against tarballs, set CELSIAN_MCP_PACKED_CONSUMER to a directory with the
// packed MCP, CLI, and fixture dependencies installed, including tsx.

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scaffold } from "../../create-celsian/src/scaffold.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const packedConsumer = process.env.CELSIAN_MCP_PACKED_CONSUMER;
const packedModules = packedConsumer && resolve(packedConsumer, "node_modules");
const SERVER = packedModules
  ? join(packedModules, "@celsian/mcp/dist/index.js")
  : join(REPO_ROOT, "packages/mcp/dist/index.js");
const TIMEOUT = 120_000;

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

let workRoot: string;
let projectDir: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args }, undefined, { timeout: TIMEOUT })) as ToolResult;
}

const parse = (result: ToolResult) => JSON.parse(result.content[0]?.text ?? "null");

function structuredAnswer(result: ToolResult) {
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toBeDefined();
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent, null, 2) }]);
  return parse(result);
}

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
  if (packedModules) {
    symlinkSync(packedModules, join(projectDir, "node_modules"), "junction");
  } else {
    mkdirSync(join(projectDir, "node_modules/@celsian"), { recursive: true });
    symlinkSync(join(REPO_ROOT, "packages/celsian"), join(projectDir, "node_modules/celsian"));
    for (const name of ["core", "schema", "cli"]) {
      symlinkSync(join(REPO_ROOT, "packages", name), join(projectDir, "node_modules/@celsian", name));
    }
  }
  // A second entry, to check per-call entry selection.
  writeFileSync(
    join(projectDir, "src/admin.ts"),
    "import { createApp } from 'celsian';\nexport const app = createApp();\napp.delete('/cache', () => null);\n",
  );
  for (const entry of ["custom", "invalid"]) {
    copyFileSync(
      join(REPO_ROOT, "packages/cli/test/fixtures/openapi-plugin/src", `${entry}.ts`),
      join(projectDir, "src", `${entry}.ts`),
    );
  }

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
      } else {
        expect(tool.outputSchema).toBeUndefined();
      }
    }
    const schemas = Object.fromEntries(tools.map((tool) => [tool.name, tool.outputSchema]));
    expect(schemas.list_routes).toMatchObject({
      type: "object",
      properties: {
        routes: {
          type: "array",
          items: {
            type: "object",
            properties: { schemas: { type: "array" }, description: { type: "string" } },
            required: ["method", "url", "kind", "schemas"],
          },
        },
      },
      required: ["ok", "entry", "export", "routes"],
    });
    expect(schemas.get_openapi).toMatchObject({
      type: "object",
      properties: {
        source: { enum: ["served", "generated"] },
        url: { type: "string" },
        note: { type: "string" },
        document: { type: "object", required: ["openapi", "info", "paths"], additionalProperties: {} },
      },
      required: ["ok", "entry", "source", "document"],
    });
    expect(schemas.validate_request).toMatchObject({
      type: "object",
      properties: {
        params: { type: "object", additionalProperties: { type: "string" } },
        checked: {
          properties: {
            body: {
              required: ["valid", "issues"],
              properties: { issues: { items: { required: ["path", "message"] } } },
            },
          },
        },
      },
      required: ["ok", "entry", "matched", "route", "params", "valid", "checked"],
    });
    const validate = tools.find((t) => t.name === "validate_request");
    expect(validate?.inputSchema.required).toEqual(["method", "path"]);
  });

  it(
    "list_routes returns the scaffolded app's route table",
    async () => {
      const result = await call("list_routes");
      const { ok, entry, routes } = structuredAnswer(result);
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
      const { routes } = structuredAnswer(await call("list_routes", { entry: "src/admin.ts" }));
      expect(routes).toEqual([{ method: "DELETE", url: "/cache", kind: "serverless", schemas: [] }]);
    },
    TIMEOUT,
  );

  it(
    "get_openapi returns the document with the body schema",
    async () => {
      const { ok, source, document } = structuredAnswer(await call("get_openapi"));
      expect(ok).toBe(true);
      expect(source).toBe("generated");
      expect(document.openapi).toBe("3.1.0");
      const schema = document.paths["/users"].post.requestBody.content["application/json"].schema;
      expect(schema.required).toEqual(["name", "email"]);
    },
    TIMEOUT,
  );

  it(
    "get_openapi preserves the served URL and generation fallback note",
    async () => {
      const served = structuredAnswer(await call("get_openapi", { entry: "src/custom.ts" }));
      expect(served).toMatchObject({
        source: "served",
        url: "/v1/spec",
        document: { info: { title: "Custom API" } },
      });

      const fallback = structuredAnswer(await call("get_openapi", { entry: "src/invalid.ts" }));
      expect(fallback).toMatchObject({
        source: "generated",
        note: "GET /v1/docs/openapi.json did not return an OpenAPI document",
      });
    },
    TIMEOUT,
  );

  it(
    "validate_request reports valid, invalid, and unchecked matches",
    async () => {
      const valid = await call("validate_request", {
        method: "POST",
        path: "/users",
        body: { name: "Ada", email: "ada@example.com" },
      });
      expect(structuredAnswer(valid)).toMatchObject({ ok: true, matched: true, valid: true, route: { url: "/users" } });

      // The same body sent as a JSON-encoded string, as many clients do.
      const encoded = await call("validate_request", {
        method: "POST",
        path: "/users",
        body: JSON.stringify({ name: "Ada", email: "ada@example.com" }),
      });
      expect(structuredAnswer(encoded)).toEqual(parse(valid));

      // Failing validation is an answer, not a tool error.
      const invalid = await call("validate_request", { method: "POST", path: "/users", body: { name: "Ada" } });
      const result = structuredAnswer(invalid);
      expect(result.ok).toBe(false);
      expect(result.valid).toBe(false);
      expect(result.checked.body.issues.map((i: { path: string }) => i.path)).toContain("email");

      const noSchema = await call("validate_request", { method: "GET", path: "/users/1" });
      expect(structuredAnswer(noSchema)).toMatchObject({ params: { id: "1" }, checked: {} });
    },
    TIMEOUT,
  );

  it(
    "CLI tool failures preserve their text JSON error and isError",
    async () => {
      const unknown = await call("validate_request", { method: "PATCH", path: "/users/1" });
      expect(unknown.isError).toBe(true);
      expect(unknown.structuredContent).toBeUndefined();
      expect(parse(unknown).error).toEqual({
        code: "NO_ROUTE",
        message: "No PATCH route for /users/1 (it accepts GET, HEAD, PUT, DELETE)",
      });

      for (const name of ["list_routes", "get_openapi", "validate_request"]) {
        const args = name === "validate_request" ? { method: "GET", path: "/" } : {};
        const missing = await call(name, { ...args, entry: "src/missing.ts" });
        expect(missing.isError).toBe(true);
        expect(missing.structuredContent).toBeUndefined();
        expect(parse(missing)).toEqual({
          ok: false,
          error: { code: "ENTRY_NOT_FOUND", message: "Entry file not found: src/missing.ts" },
        });
      }
    },
    TIMEOUT,
  );

  it("search_docs labels excerpts from the project's AGENTS.md and core README once", async () => {
    const result = await call("search_docs", { query: "inject payload" });
    const text = result.content[0]?.text ?? "";
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toBeUndefined();
    const [core, guide] = text.split("\n\n---\n\n");
    expect(core).toMatch(/^## @celsian\/core: Testing with `inject\(\)`\n\n`app\.inject\(\)` runs a request/);
    expect(core).toContain("payload");
    expect(guide).toMatch(/^## AGENTS\.md: Testing\n\n```ts\n/);
    expect(guide).toContain("payload: { name: 'Ada' }");
  });

  it("read_doc returns a README by short name and lists docs for an unknown name", async () => {
    const core = await call("read_doc", { name: "core" });
    expect(core.structuredContent).toBeUndefined();
    expect(core.content[0]?.text).toContain("# @celsian/core");
    expect(core.content[0]?.text).toMatch(/<!-- @celsian\/core@\d+\.\d+\.\d+ -->/);

    const missing = await call("read_doc", { name: "nope" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain("AGENTS.md");
    expect(missing.content[0]?.text).toContain("@celsian/core");
  });
});
