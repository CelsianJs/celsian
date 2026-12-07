# @celsian/mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets a coding agent inspect a [CelsianJS](https://github.com/CelsianJs/celsian) project over stdio. It exposes the route table, the OpenAPI document, request schema checks, and documentation for the installed Celsian versions.

## Project trust

Use `list_routes`, `get_openapi` and `validate_request` only with projects and entry files you trust to run locally. They import the entry and run plugin registration in a child process with the MCP server's permissions and inherited environment. The entry can start a server, use the network or change files. `get_openapi` can also run the document route's handler and hooks through a synthetic request. Only `search_docs` and `read_doc` are annotated read-only.

## Install

```bash
npm install -D @celsian/mcp
```

Register it with your agent. For Claude Code, from the project directory:

```bash
claude mcp add celsian -- npx celsian-mcp --cwd .
```

Any MCP client that launches stdio servers works the same way: the command is `npx celsian-mcp`, with `--cwd <project>` when it does not start in the project directory.

| Flag | Description |
|------|-------------|
| `--cwd <dir>` | Project to inspect (default: the current directory) |
| `--entry <file>` | Entry file that exports the app (default: the first of `src/index.ts`, `src/app.ts`, `src/server.ts`, `index.ts`) |

## Tools

| Tool | Input | Returns |
|------|-------|---------|
| `list_routes` | `entry?` | `{ ok, entry, export, routes }`, each route `{ method, url, kind, schemas }` |
| `get_openapi` | `entry?` | `{ ok, source, document }`: the document the app serves when it registers `openapi()`, otherwise one generated from the route table |
| `validate_request` | `method`, `path`, `body?`, `query?`, `entry?` | The matched route, its params, and per-part `{ valid, issues: [{ path, message }] }`. Checks schemas without dispatching a request |
| `search_docs` | `query`, `limit?` | The best-matching sections of the installed Celsian package READMEs and the project's `AGENTS.md` |
| `read_doc` | `name` | One README in full (`@celsian/core`, or just `core`) or `AGENTS.md` |

`list_routes`, `get_openapi` and `validate_request` advertise an `outputSchema` and return their answers in `structuredContent`. The same JSON is still available as a text block in `content` for clients that read text. The documentation tools return text.

A matched request that fails validation is a normal result with `ok: false` and `valid: false`. A missing entry, an app that fails to load, or a path no route matches comes back with `isError: true` and the CLI's `{ ok: false, error: { code, message } }` as text.

## How it works

The route, OpenAPI and validation tools run [`@celsian/cli`](../cli/README.md) with `--json` in the project directory, so they behave exactly like `npx celsian routes --json`, `npx celsian openapi --json` and `npx celsian validate ... --json`. The app is imported with `tsx` in a child process, so guard any top-level `serve()` call behind an entry-point check, as the scaffolded templates do.

The docs tools read the `README.md` of each Celsian package resolvable from the project, so they match the installed versions.

## License

MIT
