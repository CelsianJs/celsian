# @celsian/cli

Command-line tools for [CelsianJS](https://github.com/CelsianJs/celsian) projects: dev server, route listing, bundling, scaffolding, code generation, and deployment config.

## Install

```bash
npm install -D @celsian/cli
```

Then run it with `npx celsian <command>`, or without installing anything:

```bash
npx @celsian/cli --help
```

## Commands

| Command | What it does |
|---------|--------------|
| `celsian dev` | Run your app with tsx, reload on file changes, load `.env` |
| `celsian create <name>` | Scaffold a new project |
| `celsian routes [entry]` | Print every route your app registered |
| `celsian openapi [entry]` | Print the app's OpenAPI 3.1 document |
| `celsian validate <method> <path>` | Check a request against its route's schemas |
| `celsian build` | Bundle the app for production with esbuild |
| `celsian generate <route\|rpc> <name>` | Write a starter route or RPC procedure file |
| `celsian deploy` | Generate platform config and a handler that imports your app |

Global flags: `--version` / `-v`, `--help`. Every command also takes `--help` (`celsian routes --help`, or `celsian help routes`), which prints its flags and does nothing else.

### Exit codes, errors and JSON

- Exit code `0` on success and `1` on any failure: an unknown command or flag, a missing entry file, an app that fails to load, an existing file `generate` will not overwrite, or a request `validate` rejects.
- Unknown flags are errors, so a typo such as `--minfy` fails instead of being ignored.
- `routes`, `openapi`, `validate`, `build`, `generate`, `create` and `deploy` take `--json`. stdout then carries exactly one JSON document. Command failures print `{ "ok": false, "error": { "code": "ENTRY_NOT_FOUND", "message": "..." } }` there too. A matched request that fails a `validate` schema check instead returns the validation result described below. Error codes include `USAGE`, `ENTRY_NOT_FOUND`, `NO_APP_EXPORT`, `LOAD_FAILED`, `BAD_OUTPUT`, `NO_ROUTE`, `FILE_EXISTS`, `RPC_DEPENDENCY_MISSING`, `INVALID_NAME`, `UNKNOWN_TEMPLATE`, `DIRECTORY_NOT_EMPTY`, `NO_PLATFORM`, `UNKNOWN_TARGET`, `PLATFORM_CLI_NOT_FOUND`, `DEPLOY_FAILED`, `ENV_FILE_NOT_FOUND`, `WRITE_FAILED`, `ESBUILD_NOT_INSTALLED`, `BUILD_FAILED`.
- Colors are used only when the output is a terminal. `NO_COLOR=1` turns them off and `FORCE_COLOR=1` turns them on.

---

### `celsian dev`

Starts your entry file under [tsx](https://tsx.is) and restarts it when any `.ts`/`.js` file under `src/` changes.

| Flag | Default | Description |
|------|---------|-------------|
| `--entry`, `-e <path>` | `src/index.ts` | Entry file |
| `--port`, `-p <port>` | (unset) | Exported to the child as `PORT` |
| `--host`, `-H <host>` | (unset) | Exported to the child as `HOST` |
| `--env-file <path>` | `.env` | Env file to load |

`.env` is loaded automatically when it exists (via Node's `--env-file`), so `celsian dev` matches the `npm run dev` script in the scaffolded templates. **Real environment variables win over the file** and are never overwritten. If `.env` is absent, the command runs without it rather than failing. Passing `--env-file` explicitly makes the file required.

Changes to TypeScript and JavaScript files under `src/` are debounced (50 ms) and stop the current app before starting its replacement. When file watching is active, a non-signal child exit logs waiting for changes and restarts on the next edit; when file watching is unavailable, the command returns the child's exit status. Ctrl+C and SIGTERM stop the watcher and give the app time to shut down before falling back to `SIGKILL`.

```bash
npx celsian dev
npx celsian dev --port 8080 --entry src/server.ts
npx celsian dev --env-file .env.local
```

### `celsian create <name>`

Scaffolds a project into the named directory using the same generator as [`create-celsian`](https://www.npmjs.com/package/create-celsian). Pass `.` to scaffold into the current directory or a path such as `apps/my-api` to scaffold into a nested directory. The final directory name becomes the npm package name.

| Flag | Default | Description |
|------|---------|-------------|
| `--template`, `-t <id>` | `full` | `full`, `basic`, `rest-api`, `rpc-api`, or `bun` |
| `--force` | off | Allow scaffolding into a non-empty directory, overwriting files supplied by the template |
| `--json` | off | Print `{ ok, dir, projectName, template, files }` instead of progress output |

```bash
npx @celsian/cli create my-api --template rest-api
cd my-api && npm install && npm run dev
```

### `celsian routes`

Loads your entry file, finds the exported app (`export default app` or `export const app`), and prints its route table. Takes the entry as a positional argument or `--entry`. Without one it uses the first of `src/index.ts`, `src/app.ts`, `src/server.ts` and `index.ts` that exists.

| Flag | Description |
|------|-------------|
| `--entry`, `-e <path>` | Entry file (same as the positional) |
| `--json` | Print `{ ok, entry, export, routes }` |

```bash
npx celsian routes
npx celsian routes src/server.ts --json
```

```
  METHOD   URL          KIND        SCHEMAS
  ───────  ───────────  ──────────  ───────
  POST     /users       serverless  body
  GET      /users/:id   serverless  params
  OPTIONS  /*path       serverless  -

  3 routes registered
```

`SCHEMAS` lists which parts of the request (`params`, `querystring`, `body`) and the `response` the route validates. Under `--json` each route is `{ method, url, kind, schemas }`, plus `description` when the route sets `openapi.description`.

Use `routes`, `openapi` and `validate` only with projects and entry files you trust to run locally. Each imports the entry and runs plugin registration in a child process with your permissions and inherited environment. `openapi` can also run request hooks and the document handler. Guard `serve()` with an entry-point check to keep it from running during import, as the scaffolded templates do.

### `celsian openapi`

Prints the app's OpenAPI 3.1 document. When the app registers the `openapi()` plugin, the CLI requests its registered JSON endpoint, including any custom path or prefix. A usable response contains an OpenAPI version, document info and a paths object. When the endpoint is absent, unavailable or returns an invalid document, the CLI generates a document from the route table with default metadata and reports the fallback on stderr. For older core releases, discovery tries paths ending in `openapi.json`. stdout is always just the document, so it can be redirected.

| Flag | Description |
|------|-------------|
| `--entry`, `-e <path>` | Entry file (same as the positional) |
| `--out`, `-o <file>` | Write the document to a file instead of stdout |
| `--json` | Print `{ ok, entry, source, url?, note?, document }`. `source` is `served` or `generated`. With `--out`, `document` is replaced by `out` |

```bash
npx celsian openapi > openapi.json
npx celsian openapi --out docs/openapi.json
```

### `celsian validate <method> <path>`

Checks a request against the matched route's schemas. It uses the app's configured router and schema adapters, including TypeBox coercion for path and query values. The JSON result's `params` field contains the strings extracted by the router. The checks run without dispatching a request, so they do not include request hooks, handlers or HTTP body parsing. A passing check exits 0. A matched request that fails a schema check exits 1 with `ok: false`, `matched: true`, `valid: false` and details in `checked.<part>.issues`. A missing route exits 1 with the command error code `NO_ROUTE`.

For older core releases without live route inspection, the CLI reconstructs the route table with the router's default options.

| Flag | Description |
|------|-------------|
| `--entry`, `-e <path>` | Entry file |
| `--body`, `-b <json>` | JSON request body, or `@file` to read it from a file |
| `--query`, `-q <string>` | Query string, e.g. `page=2&limit=10` (or put it in the path) |
| `--json` | Print `{ ok, entry, matched, route, params, valid, checked }` for a matched route. Each checked part has `valid` and an `issues` array of `{ path, message }` objects |

```bash
npx celsian validate POST /users --body '{"name":"Ada","email":"ada@example.com"}'
npx celsian validate GET '/users/42?expand=posts' --json
```

### `celsian build`

Bundles with esbuild. Install it first: `npm install -D esbuild`.

| Flag | Default | Description |
|------|---------|-------------|
| `--entry`, `-e <path>` | `src/index.ts` | Entry file |
| `--outdir`, `-o <path>` | `dist/` | Output directory |
| `--format`, `-f <fmt>` | `esm` | `esm` only. Celsian packages use top-level await, which a `cjs` or `iife` bundle cannot contain |
| `--target <target>` | `es2022` | esbuild target |
| `--platform <p>` | `node` | `node`, `browser`, or `neutral` |
| `--minify` | off | Minify output |
| `--verbose` | off | List each elided side-effect-only import |
| `--json` | off | Print `{ ok, entry, outdir, format, target, platform, minify, outputs, warnings, elidedImports, durationMs }`, where `outputs` is a list of `{ file, bytes }` |

```bash
npm install -D esbuild
npx celsian build --minify
```

```
ℹ Building src/index.ts
  format: esm  target: es2022  platform: node

✓ dist/index.js  462.1 KB

  Done in 46ms

  1 side-effect-only import elided (the package declares "sideEffects": false). This is expected -- run with --verbose for details.
```

Every Celsian package sets `"sideEffects": false`, so esbuild drops side-effect-only imports of them (for example `import '@celsian/jwt'` for its type augmentation). That is expected and is summarised as a count rather than printed as a warning per import.

### `celsian generate <type> <name>`

Aliased as `celsian g`. Writes a starter file into `src/routes/` (RPC procedure files live there too, matching the scaffold's `src/routes/rpc.ts`). Existing files are not overwritten: the command fails with exit 1 instead. Names may use letters, digits, `-` and `_`, starting with a letter; `user-profile` writes `src/routes/user-profile.ts` exporting `userProfileRoutes`. `--json` prints `{ ok, type, file }`.

```bash
npx celsian generate route products   # -> src/routes/products.ts
```

RPC generation requires an installed `@celsian/rpc` in the app. Starters such as
`rest-api` omit it until you need RPC. If the package is missing, the generator
exits with code 1 (`RPC_DEPENDENCY_MISSING` under `--json`) before creating the
route. The check uses ESM import resolution from the generated file’s directory.
If that directory is a symlink, install RPC where the real directory can resolve
it. Generation leaves dependencies and lockfiles untouched.

For a fresh REST starter, install the starter dependencies first:

```bash
npx create-celsian billing-api --template rest-api
cd billing-api
npm install
npx celsian g rpc billing
```

Use the version shown by the generator in place of `X.Y.Z` below. An app that
depends on the `celsian` umbrella package should add `@celsian/core` explicitly
to satisfy RPC's runtime peer dependency across package managers. If your app
already declares and installs `@celsian/core`, add only the matching RPC
package. With pnpm, Bun or Yarn, use `pnpm add`, `bun add` or `yarn add` in
the app. If RPC is already declared, run your package manager's install
command. If it is already installed, go straight to generation.

```bash
npm install @celsian/rpc@X.Y.Z @celsian/core@X.Y.Z
npx celsian g rpc billing             # -> src/routes/billing.ts
```

Add the generated plugin to `src/index.ts` before the server starts:

```ts
import billingRpc from './routes/billing.js';
await app.register(billingRpc);
```

Run `npm run lint` to type-check the REST starter, then `npm run dev`. The
generated list procedure responds to `GET /_rpc/billing.list`.

If the app already has an RPC handler at `/_rpc`, choose a separate base path
in the generated file, for example `new RPCHandler(billingRouter).mount(app, '/_billing')`.
The generated list procedure is then at `/_billing/billing.list`.

### `celsian deploy`

Generates the config files and the platform entrypoint for a target. The entrypoint **imports the app your entry file exports**, so what you deploy is your real app.

| Flag | Description |
|------|-------------|
| `--platform`, `-p <target>` | `vercel`, `lambda`, `cloudflare`, `fly`, `railway`, `docker` |
| `--deploy` | Also run the platform CLI (`vercel deploy`, `wrangler deploy`, ...) |
| `--json` | Print `{ ok, target, generated, skipped, adapterPackage, nextStep, warnings }`. Not with `--deploy` |

With no `--platform`, the target is inferred from an existing `wrangler.toml`, `fly.toml`, `vercel.json`, `railway.json`, or `template.yaml`. Existing files are never overwritten.

| Target | Files written |
|--------|---------------|
| `vercel` | `api/index.ts`, `vercel.json` |
| `lambda` | `lambda.ts`, `template.yaml` |
| `cloudflare` | `worker.ts`, `wrangler.toml` |
| `fly` | `Dockerfile`, `fly.toml`, `.dockerignore` |
| `railway` | `Dockerfile`, `railway.json`, `Procfile` |
| `docker` | `Dockerfile`, `.dockerignore` |

```bash
npx celsian deploy --platform vercel
```

```
ℹ Locating your app entry...
✓ Generated 2 file(s) for vercel:
  + api/index.ts
  + vercel.json

ℹ Install the platform adapter (required by the generated handler):
  npm install @celsian/adapter-vercel
```

The generated `api/index.ts`:

```ts
// Generated by: celsian deploy --platform vercel
// Imports the app exported from your entry file.

import { createVercelHandler } from "@celsian/adapter-vercel";
import { app } from "../src/index.js";

await app.ready();

export default createVercelHandler(app);
```

If your entry uses `export default app`, the generated import is a default import instead. The serverless targets also warn when your entry calls `serve()` at module scope, because the handler imports that file and would otherwise start a listening server on every cold start. Generated Dockerfiles for `fly`, `railway`, and `docker` install production-only dependencies (`--prod` / `--omit=dev`) and copy artifacts with `--chown=celsian:celsian` for the non-root `celsian` user.

## Worked example

```bash
npx @celsian/cli create shop --template rest-api
cd shop
npm install

npx celsian routes          # inspect the route table
npx celsian openapi > openapi.json
npm test                    # run the scaffolded Vitest suite
npx celsian dev --port 8080 # dev server on :8080, .env loaded

npm install -D esbuild
npx celsian build --minify  # bundle to dist/
npx celsian deploy --platform docker
```

## Notes

- Requires Node.js 20 or newer.
- `dev`, `routes`, `openapi` and `validate` use the project's installed `tsx` loader. The scaffolded templates include it as a dev dependency.
- `build` requires `esbuild` as a devDependency in your project.

## License

MIT
