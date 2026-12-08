// @celsian/mcp -- MCP server exposing a Celsian project to coding agents

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { collectDocs, findDoc, runCelsian, searchDocs } from "./project.js";

export interface CelsianMcpOptions {
  /** Project directory the tools inspect (default: process.cwd()). */
  cwd?: string;
  /** Entry file exporting the app, relative to `cwd`. Default: the CLI's lookup (src/index.ts, ...). */
  entry?: string;
  /** Reported in the MCP handshake. */
  version?: string;
}

const INSTRUCTIONS = `Inspect a trusted CelsianJS project.
list_routes, get_openapi and validate_request execute the entry module and plugin registration with the server's environment and permissions. get_openapi can also run request hooks and the document handler. Use these tools only with project code and entry files you trust to run locally.
- list_routes: every registered route with the parts it validates (params, querystring, body, response).
- get_openapi: the OpenAPI document with request and response schemas.
- validate_request: check a method, path, query and JSON body against the matched route's schemas without dispatching a request.
- search_docs / read_doc: read the installed Celsian package READMEs and the project's AGENTS.md from disk.`;

const projectExecution = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

const loadsProject = "Use with trusted projects only. Executes the entry module and plugin registration.";

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError } : {}) };
}

/** Run a CLI command; a failure the CLI reported is returned to the agent as an error result. */
async function cli(args: string[], cwd: string): Promise<CallToolResult> {
  try {
    const { exitCode, json: result } = await runCelsian(args, cwd);
    // validate exits 1 for a request that fails validation, which is an
    // answer, not a tool failure. Only `{ ok: false, error }` is an error.
    const isError = exitCode !== 0 && "error" in result;
    const legacy = text(JSON.stringify(result, null, 2), isError);
    // The advertised schemas describe answers. CLI and transport failures keep their text error payload.
    return isError ? legacy : { ...legacy, structuredContent: result };
  } catch (error) {
    return text((error as Error).message, true);
  }
}

const entryParam = z
  .string()
  .optional()
  .describe("Entry file that exports the app, relative to the project (default: src/index.ts, src/app.ts, ...)");

const routeSummary = z.strictObject({
  method: z.string(),
  url: z.string(),
  kind: z.string(),
  schemas: z.array(z.enum(["params", "querystring", "body", "response"])),
  description: z.string().optional(),
});

const requestPartCheck = z.strictObject({
  valid: z.boolean(),
  issues: z.array(z.strictObject({ path: z.string(), message: z.string() })),
});

/** Build the server. Connect it to a transport with `server.connect(transport)`. */
export function createCelsianMcpServer(options: CelsianMcpOptions = {}): McpServer {
  const cwd = options.cwd ?? process.cwd();
  const defaultEntry = options.entry;
  const entryArgs = (entry: string | undefined) => {
    const chosen = entry ?? defaultEntry;
    return chosen ? ["--entry", chosen] : [];
  };

  const server = new McpServer(
    { name: "celsian", version: options.version ?? "0.0.0" },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "list_routes",
    {
      title: "List routes",
      description: `List registered routes with methods, URL patterns, kinds and schemas. ${loadsProject}`,
      inputSchema: { entry: entryParam },
      outputSchema: z.strictObject({
        ok: z.literal(true),
        entry: z.string(),
        export: z.enum(["default", "app"]),
        routes: z.array(routeSummary),
      }),
      annotations: projectExecution,
    },
    async ({ entry }) => cli(["routes", ...entryArgs(entry)], cwd),
  );

  server.registerTool(
    "get_openapi",
    {
      title: "Get OpenAPI document",
      description: `Read the app's OpenAPI document or generate it from the route table. ${loadsProject} May run the document handler and request hooks.`,
      inputSchema: { entry: entryParam },
      outputSchema: z.strictObject({
        ok: z.literal(true),
        entry: z.string(),
        source: z.enum(["served", "generated"]),
        url: z.string().optional(),
        note: z.string().optional(),
        // Match the CLI's document envelope and allow full OpenAPI objects and vendor extensions.
        document: z.looseObject({
          openapi: z.string().regex(/^3\.\d+\.\d+$/),
          info: z.looseObject({ title: z.string(), version: z.string() }),
          paths: z.record(z.string(), z.unknown()),
        }),
      }),
      annotations: projectExecution,
    },
    async ({ entry }) => cli(["openapi", ...entryArgs(entry)], cwd),
  );

  server.registerTool(
    "validate_request",
    {
      title: "Validate a request",
      description: `Validate inputs against the matched route's schemas without dispatching a request. Returns the route, raw params, and per-part issues. ${loadsProject}`,
      inputSchema: {
        method: z.string().describe("HTTP method, e.g. POST"),
        path: z.string().describe("Request path starting with /, optionally with ?query"),
        body: z
          .unknown()
          .optional()
          .describe('JSON request body: a value, or a string holding a JSON document such as \'{"name":"Ada"}\''),
        query: z.string().optional().describe("Query string, e.g. page=2&limit=10"),
        entry: entryParam,
      },
      outputSchema: z.strictObject({
        ok: z.boolean(),
        entry: z.string(),
        matched: z.literal(true),
        route: routeSummary,
        params: z.record(z.string(), z.string()),
        valid: z.boolean(),
        checked: z.strictObject({
          params: requestPartCheck.optional(),
          querystring: requestPartCheck.optional(),
          body: requestPartCheck.optional(),
        }),
      }),
      annotations: projectExecution,
    },
    async ({ method, path, body, query, entry }) => {
      const args = ["validate", method, path, ...entryArgs(entry)];
      if (body !== undefined) args.push("--body", bodyArgument(body));
      if (query !== undefined && query !== "") args.push("--query", query);
      return cli(args, cwd);
    },
  );

  server.registerTool(
    "search_docs",
    {
      title: "Search Celsian docs",
      description:
        "Search the READMEs of the Celsian packages installed in this project (matching its versions) and the project's AGENTS.md. Returns the best-matching sections.",
      inputSchema: {
        query: z.string().min(1).describe("Words to look for, e.g. 'inject payload cookies'"),
        limit: z.number().int().min(1).max(20).optional().describe("Sections to return (default 5)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      const docs = collectDocs(cwd);
      const matches = searchDocs(docs, query, limit ?? 5);
      if (matches.length === 0) {
        return text(`No section matches "${query}". Available docs: ${docs.map((d) => d.name).join(", ")}.`);
      }
      const excerpts = matches.map(({ doc, heading, text }) => {
        // The label carries the heading. Keep the original section for ranking.
        const body = text.replace(/^#{1,4} [^\n]*(?:\n|$)/, "").replace(/^(?:[ \t\r]*\n)+/, "");
        return `## ${doc}: ${heading}\n\n${body}`;
      });
      return text(excerpts.join("\n\n---\n\n"));
    },
  );

  server.registerTool(
    "read_doc",
    {
      title: "Read a Celsian doc",
      description:
        "Read one doc in full: a package README by name (@celsian/core, or just core) or AGENTS.md. Unknown names list what is available.",
      inputSchema: { name: z.string().min(1).describe("e.g. @celsian/core, rpc, AGENTS.md") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const docs = collectDocs(cwd);
      const doc = findDoc(docs, name);
      if (!doc) return text(`No doc named "${name}". Available: ${docs.map((d) => d.name).join(", ")}.`, true);
      return text(`${doc.version ? `<!-- ${doc.name}@${doc.version} -->\n` : ""}${doc.text}`);
    },
  );

  return server;
}

/**
 * The `--body` argument for `celsian validate`. Clients often send the body as
 * a JSON-encoded string rather than a value; stringifying that again turned
 * `'{"name":"Ada"}'` into a JSON string literal, which every object schema
 * rejects. A string that parses as JSON is passed through as the document it
 * is. Any other string is a string value and is encoded as one.
 */
export function bodyArgument(body: unknown): string {
  if (typeof body === "string") {
    try {
      JSON.parse(body);
      return body;
    } catch {
      // Not a JSON document: send it as a JSON string value.
    }
  }
  return JSON.stringify(body);
}
