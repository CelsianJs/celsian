# @celsian/mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets a coding agent inspect a [CelsianJS](https://github.com/CelsianJs/celsian) project without starting it: the route table, the OpenAPI document, schema validation of a request, and the docs for the Celsian versions the project installs.

It runs over stdio and only reads. Every tool loads the project's current source from disk.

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
| `validate_request` | `method`, `path`, `body?`, `query?`, `entry?` | The matched route, its params, and per-part `{ valid, issues: [{ path, message }] }`. No hook or handler runs |
| `search_docs` | `query`, `limit?` | The best-matching sections of the installed Celsian package READMEs and the project's `AGENTS.md` |
| `read_doc` | `name` | One README in full (`@celsian/core`, or just `core`) or `AGENTS.md` |

All tools are annotated read-only. A request that fails validation is a normal result with `valid: false`. A missing entry, an app that fails to load, or a path no route matches comes back as an error result carrying the CLI's `{ code, message }`.

## How it works

The route, OpenAPI and validation tools run [`@celsian/cli`](../cli/README.md) with `--json` in the project directory, so they behave exactly like `npx celsian routes --json`, `npx celsian openapi --json` and `npx celsian validate ... --json`. The app is imported with `tsx` in a child process, so guard any top-level `serve()` call behind an entry-point check, as the scaffolded templates do.

The docs tools read the `README.md` of each Celsian package resolvable from the project, so they match the installed versions.

## License

MIT
