// @celsian/mcp -- In-process MCP server tool tests over InMemoryTransport

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createCelsianMcpServer } from "../src/server.js";

const tempDirs: string[] = [];

function createDocProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "celsian-mcp-inproc-"));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "AGENTS.md"),
    "# Project Guide\n\n## Routing\n\nUse `app.get()` and `app.inject()` for testing.\n",
    "utf8",
  );
  mkdirSync(join(dir, "node_modules/@celsian/core"), { recursive: true });
  writeFileSync(
    join(dir, "node_modules/@celsian/core/package.json"),
    JSON.stringify({ name: "@celsian/core", version: "0.7.0" }),
    "utf8",
  );
  writeFileSync(
    join(dir, "node_modules/@celsian/core/README.md"),
    "# @celsian/core\n\n## Hooks\n\nLifecycle hooks run on every request.\n",
    "utf8",
  );
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe("createCelsianMcpServer in-process", () => {
  it("serves search_docs, read_doc, and CLI-backed error paths over InMemoryTransport", async () => {
    const dir = createDocProject();
    const server = createCelsianMcpServer({ cwd: dir, version: "0.7.0-test" });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual([
        "get_openapi",
        "list_routes",
        "read_doc",
        "search_docs",
        "validate_request",
      ]);

      // search_docs hit
      const found = await client.callTool({ name: "search_docs", arguments: { query: "hooks lifecycle", limit: 3 } });
      expect(found.isError).toBeFalsy();
      expect(JSON.stringify(found.content)).toContain("Hooks");

      // search_docs miss
      const missed = await client.callTool({ name: "search_docs", arguments: { query: "zzzz_no_match_999" } });
      expect(JSON.stringify(missed.content)).toContain("No section matches");

      // read_doc hit (with version comment) & AGENTS.md (without version)
      const coreDoc = await client.callTool({ name: "read_doc", arguments: { name: "core" } });
      expect(coreDoc.isError).toBeFalsy();
      expect(JSON.stringify(coreDoc.content)).toMatch(/@celsian\/core@\d+\.\d+\.\d+/);

      const agentsDoc = await client.callTool({ name: "read_doc", arguments: { name: "AGENTS.md" } });
      expect(agentsDoc.isError).toBeFalsy();
      expect(JSON.stringify(agentsDoc.content)).toContain("Project Guide");

      // read_doc miss
      const badDoc = await client.callTool({ name: "read_doc", arguments: { name: "nonexistent" } });
      expect(badDoc.isError).toBe(true);
      expect(JSON.stringify(badDoc.content)).toContain("No doc named");

      // CLI-backed tools on a project with no entry file return structured tool errors (not crashes)
      const routesErr = await client.callTool({ name: "list_routes", arguments: { entry: "missing.ts" } });
      expect(routesErr.isError).toBe(true);

      const openApiErr = await client.callTool({ name: "get_openapi", arguments: {} });
      expect(openApiErr.isError).toBe(true);

      const validateErr = await client.callTool({
        name: "validate_request",
        arguments: { method: "POST", path: "/users", body: { name: "Ada" }, query: "page=1", entry: "missing.ts" },
      });
      expect(validateErr.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
