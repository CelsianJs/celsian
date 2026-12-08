# create-celsian

## 0.8.0

### Minor Changes

- 7f6dadd: Generated projects ship an `AGENTS.md` for coding agents (commands, layout, and the API rules that are easy to get wrong), with a one-line `CLAUDE.md` that imports it. Its examples are compiled and run against the real packages in CI. The Node templates add `@celsian/cli` as a dev dependency, so `npx celsian routes --json`, `openapi` and `validate` work without a download.
- 09538f3: `celsian create --json` reports why scaffolding failed: `INVALID_NAME`, `UNKNOWN_TEMPLATE` or `DIRECTORY_NOT_EMPTY`. All three used to share one code, `SCAFFOLD_FAILED`. `ScaffoldError` from `create-celsian` carries the same value as `code`.

  Behaviour change: scripts that matched `SCAFFOLD_FAILED` from `celsian create --json` now see the specific code.

- 31377d3: The `full` template keys rate limiting on `request.ip`, the address that opened the connection, with `createApp({ clientIp })` read from a new `CLIENT_IP_HEADER` variable (`fly-client-ip` on Fly.io). It used to require `TRUST_PROXY=true` with a hop count, which trusted `X-Forwarded-For` without checking who sent it, and it refused to boot in production without it. `TRUST_PROXY` and `TRUSTED_PROXY_HOPS` are gone from the template.

### Patch Changes

- 7f62aa2: In production (`NODE_ENV` or `CELSIAN_ENV` is `production`), `csrf()` throws when no `secret` (or an empty one) is configured. A random per-process secret made tokens fail across instances behind a load balancer and after every restart or serverless cold start. Pass `allowEphemeralSecret: true` to keep the per-process secret on a single long-running instance. The full template reads `CSRF_SECRET`, and its `.env.example` documents it.
- 30b7e05: Runtime and tooling fixes:

  - `@celsian/adapter-lambda`: return `400` on malformed host/URL headers, preserve empty-string header values, and add a default export.
  - `@celsian/core`: export the `./plugins/upload` subpath, guard `process` access in `serve()` and `loadConfig()` for edge runtimes, and support RFC 9110 `If-None-Match` lists, wildcards, and weak comparisons in `withETag()`.
  - `@celsian/ws-redis`: clear the pending subscribe promise on failure so transient Redis subscription failures can be retried.
  - `@celsian/cache`: make `CacheError` extend `CelsianError`.
  - `@celsian/adapter-bun`, `@celsian/adapter-deno`, and `@celsian/adapter-node`: tighten Bun WebSocket per-IP connection slot release, validate `PORT` env parsing against `NaN` and out-of-range values, and give `serveDeno()` a typed `DenoHttpServer` return handle.
  - `@celsian/cli` and `create-celsian`: install production-only dependencies in generated Dockerfiles, debounce `celsian dev` restarts and keep watching after non-signal child exits, declare optional `esbuild` peerDependency, and align `AGENTS.md` error-hiding wording with `exposesErrorDetails()`.

- 1f62a02: `app.inject({ body })` now sends the body, as another name for `payload` (Fastify's inject accepts it too). It used to be ignored, so the request went out empty and the route saw no body. Passing both `payload` and `body` throws. llms.txt, the scaffolded AGENTS.md and CLAUDE.md say so.
- eb3cf86: Document which inspection commands execute project code. Mark MCP project inspection tools as capable of side effects and keep the documentation tools read-only.
- 430f095: Generated Dockerfiles and the SAM template use Node 24 (`node:24-alpine`, `node:24-slim`, `nodejs24.x`), an LTS line. Node 20 reached end of life on 2026-04-30. `flyAdapter()` and `railwayAdapter()` default `nodeVersion` to `"24"` and `healthCheckPath` to `/health`, the route `app.health()` serves (it was `/api/health`, which no template serves). The Railway Dockerfile's `HEALTHCHECK` uses `healthCheckPath` instead of a fixed `/api/health`, and installs with `--omit=dev`.
- 703eaf3: `register(plugin, { prefix, encapsulate: false })` now throws instead of silently registering the plugin's routes without the prefix. Drop `encapsulate: false` to mount the plugin under the prefix, or drop `prefix` to make it app-wide. The plugin scoping rule is now stated the same way in llms.txt, the scaffolded AGENTS.md, the READMEs, docs/plugins.md, docs/hooks.md and the `PluginOptions` JSDoc: only a prefix scopes a plugin, and an unprefixed plugin is app-wide with or without `encapsulate: true`.
- 85559e4: Complete the REST starter's user CRUD routes with validated PUT and DELETE endpoints, and exercise both in the starter tests.
- f963b56: Generate starter-specific validation examples and document the exit codes and JSON for schema rejections and command errors. Show each section heading once in MCP docs search.
- 6b3d7e4: Newly generated full, basic, rest-api and rpc-api Node projects run `npm start` with host-provided settings. The default is production error handling and a `0.0.0.0` listener. Set `HOST` to override the address. The full Docker image uses the same startup command. The full starter requires deployment settings unless the host explicitly selects development.

  For local development, `npm run dev` loads the generated `.env`, which sets `NODE_ENV=development` in all four templates. Existing projects must update their own startup scripts and configuration to adopt these changes.

- af3da23: The rest-api and rpc-api templates answer `GET /health`, which the Fly and Railway configs from `celsian deploy` probe. Every template now has it.

## 0.7.0

### Minor Changes

- e182fa5: Add a Bun HTTP starter to both create commands with a health route and Bun tests.

## 0.6.9

### Patch Changes

- 778ecf0: Fix scaffolding instructions for current and nested directories. Both create commands now skip the `cd` step when scaffolding into `.` and show the full relative destination for nested projects.

  The full starter now refuses short or placeholder JWT signing secrets in production. Unknown template names are rejected before creating project files.

  The Docker and Fly deployment instructions now use production settings and configure rate limiting for the documented proxy topology.

## 0.6.8

## 0.6.7

### Patch Changes

- 051a5a2: Scaffolded projects now install on npm 10, the version bundled with Node 20 and 22. `npm install` in a fresh `npm create celsian@latest` project crashed with "Cannot read properties of null (reading 'edgesOut')" while resolving vitest's optional peer dependencies. Every template now ships an `.npmrc` with `legacy-peer-deps=true`, and the `full` template's Dockerfile copies it before `npm ci`.

## 0.6.6

## 0.6.5

## 0.6.4

## 0.6.3

### Patch Changes

- Make the full scaffold's protected operations usable from Swagger UI. Declare
  HTTP or API-key schemes with `openapi({ securitySchemes })` and per-route
  `openapi.security`, `openapi.parameters`, and `openapi.description` metadata.
  The full template documents Bearer JWT requirements on PUT/DELETE and the
  matching `x-csrf-token` header on POST/PUT/DELETE, with a complete development
  token and Swagger authorization walkthrough.

  Documentation is declarative only: it does not install authentication hooks,
  bypass JWT/CSRF enforcement, or alter runtime schema validation. Public routes
  remain public. Parameters merge by `(in, name)`; later explicit fields override
  earlier/inferred fields, unspecified fields persist, explicit schemas replace
  whole schemas, and path parameters always remain required.

  All public packages ship together at 0.6.3, and generated projects require at
  least this patch so the new metadata types resolve against the matching core.

## 0.6.2

### Patch Changes

- bc87e6e: Three first-run fixes, two of which change behaviour. Read those two before upgrading.

  **BEHAVIOUR CHANGE: the dev server now binds `127.0.0.1` instead of the name
  `localhost`.** Node stopped reordering resolver results in v17, so
  `listen("localhost")` binds whichever family DNS returns first, in practice
  `::1` alone. The server printed `http://[::1]:3000` and answered
  `http://localhost:3000`, while `curl http://127.0.0.1:3000` was refused, which
  is the address most tooling, documentation and muscle memory reaches for. The
  `basic` template sets no `HOST`, so the simplest template was the one that
  broke. Binding the IPv4 literal serves both spellings: a client that resolves
  `localhost` to `::1` first falls back to `127.0.0.1` when that connection is
  refused. Anything binding the dev default and then connecting to `::1`
  explicitly must now set `HOST=::1`. Production is untouched: `0.0.0.0` under
  `NODE_ENV=production`, and the loopback-in-production warning still fires.

  **BEHAVIOUR CHANGE: `create-celsian` now refuses an argv it used to accept
  silently.** `npm create celsian@latest my-api --template basic` never delivers
  the flag. npm claims every flag after the package name unless a `--` separates
  them, so it ate `--template` and passed the value through as a bare positional.
  That positional was discarded and the default `full` template was scaffolded
  instead, with no warning: a user who asked for a minimal server got JWT, CSRF
  and a Dockerfile. A second positional is now an error that names the likely
  cause and prints both invocations that survive npm's parsing, and nothing is
  written to disk. Inferring the template from the leftover would only move the
  guess one level up, where a wrong guess is invisible again. `--template=<id>`,
  `-t <id>` and `-t=<id>` are now honoured (the README already documented `-t`,
  and both spellings previously fell through to `full`), and an unknown flag is
  an error rather than being ignored.

  **A port that is already in use now explains itself.** `PORT=3000 npm run dev`
  against a taken port surfaced as `unhandledRejection, shutting down` plus a
  `node:net` stack, which reads like the framework crashed. `serve()` now rejects
  with a `ServeListenError` carrying one plain line ("Port 3000 is already in
  use ... pick another port with PORT=3001"), the original Node error is kept as
  `cause`, and the fatal handler prints that line on its own without the crash
  framing. `EACCES` on a privileged port and `EADDRNOTAVAIL` on a host this
  machine does not own get the same treatment. The exit code is still non-zero
  and unrecognised listen failures are passed through untouched.

## 0.6.1

## 0.6.0

### Minor Changes

- 0042f48: Make the scaffolds boot, test and typecheck, and make the CLI work against a real app.

  Sprint tracks shipped these without a changeset, so none of them reached a
  generated changelog.

  **create-celsian**

  - **The `full` template could not start.** Its `cleanup` task declared
    `timeout: 30_000` against a default queue visibility timeout of `30_000`, and
    `startWorker()` rejects an equal-or-greater value, so `npm run dev`, the first
    command the generated README gives you, threw at boot. All ten generated tests
    passed anyway, because they drive the app through `app.inject()`, which never
    calls `startWorker()`. The timeout is now `15_000`, and a test asserts the
    invariant against the generated source so the template fails instead of the
    user's first run.
  - **`DELETE /users/:id` returned a 500.** It called
    `reply.status(204).json({ deleted: true })`; the `Response` constructor
    rejects a body on 204/304. It now uses `send(null)`, and a test rejects the
    `.status(204).json(` shape in every template.
  - **RPC procedures in the `full` and `rpc-api` templates did not compile.** They
    emitted the 0.5.x `procedure.input<{ name: string }>(Type.Object(...))`
    spelling, which is a TS2345 plus TS18046 against 0.6.0's re-typed
    `input<TSchema>`. They now use the inferring `procedure.input(Type.Object(...))`
    form. A new test scaffolds each template to disk and runs the real `tsc` over
    it, so a template that does not compile now fails the build rather than the
    user's.
  - **Scaffolded projects pin the current release.** The shared Celsian pin moved
    from `^0.5.0` to `^0.6.0`; `^0.5.0` does not include 0.6.0, so
    `create-celsian@0.6.0` would have generated a project installing the previous
    release.
  - Every template now ships a `test/` suite, a `test` script and a `lint`
    (`tsc --noEmit`) script, loads `.env` through `--env-file` in both `dev` and
    `start`, exports its `app` so `celsian routes` and serverless handlers can
    find it, and only calls `serve()` when the entry file is the process entry
    point, so importing it in a test no longer binds a port.
  - The scaffold no longer ships a single global rate-limit bucket or the obsolete
    CSRF workaround code.

  **@celsian/cli**

  - **`celsian dev` now loads `.env`**, the same way the scaffold's own `dev`
    script does, via Node's `--env-file` (which tsx forwards). The two previously
    diverged, so a scaffolded project run through `celsian dev` silently fell back
    to its placeholder `JWT_SECRET`. Real environment variables still win, and a
    new `--env-file <path>` flag selects a different file (a missing file that was
    asked for explicitly is now an error rather than a silent fallback).
  - **`celsian deploy` generates entrypoints that import your app.** The Vercel,
    Lambda and Cloudflare handlers previously emitted a fresh `createApp()` with a
    `// TODO: Import your routes here` comment, so deploying the generated file
    shipped an app with one health route and none of the user's. The generated
    file now imports the real app, discovered by loading the entry the same way
    `celsian routes` does, with the export style (`default` or named `app`)
    detected rather than guessed. When the entry cannot be found or loaded it
    falls back to the old conventional import and says so. It also warns when the
    entry calls `serve()` at module scope, which would start a listening server on
    every serverless cold start.
  - **`celsian build` no longer reports normal output as warnings.** esbuild emits
    `ignored-bare-import` for every side-effect-only import of a package marked
    `"sideEffects": false`, which is every Celsian package, so an ordinary build
    printed a wall of warnings that looked like failures. They are now summarised
    as a count, with `--verbose` to list them.
  - `celsian routes` and `celsian deploy` share one app-probing helper
    (`utils/app-entry.ts`) instead of `routes` carrying its own inline tsx loader
    script, and its failure modes (`no-app`, `bad-output`, load failure) are now
    distinguished in the error message.
  - `celsian --help` documents the dev options and `--verbose`, which were
    undocumented.

### Patch Changes

- 0042f48: Stop shipping broken source maps, and fix the `@celsian/cli` package shape.

  **Source maps are no longer published.** Every package ships `files: ["dist"]`
  and deliberately does not ship `src`, but the build emitted `.js.map` and
  `.d.ts.map` files whose `sources` is `["../src/index.ts"]`, a path that is never
  in the tarball. Consumers got a debugger that could not step into anything and a
  "Go to Definition" that landed on a missing file, while the maps carried real
  weight: `@celsian/core`'s tarball drops from 172.5 kB to 113.0 kB (-34.5%) with
  them removed, 30.1 kB of which was `app.js.map` alone. Without a map, tooling
  falls back to the emitted `.js` / `.d.ts`, which is correct rather than broken.
  Shipping `src` instead would have made the maps work at the cost of roughly
  doubling every tarball for a debugging affordance the project has never offered.

  **`@celsian/cli` is declared as the bin-only package it is.** Its `main` and
  `types` pointed at `dist/index.js`, which is the shebang'd CLI entry, so
  `await import("@celsian/cli")` **executed the CLI** and printed the help banner
  as a side effect of importing it. It also declared `"sideEffects": false`, which
  was untrue of that same entry. `main`, `types` and `sideEffects` are removed and
  no `exports` map is added: the package is consumed through its `celsian` binary,
  and importing it now fails cleanly instead of running a program.

  **`celsian` and `create-celsian` declare `publishConfig.access: "public"`**, the
  only two publishable packages that were missing it.

  **`@celsian/adapter-bun` and `@celsian/adapter-deno` widen their `@celsian/core`
  peer range** from the exact current version to `>=0.5.0 <1.0.0`. An exact peer
  pin meant every consumer had to match the adapter's core version to the patch,
  and it also forced the release tooling to treat every minor as a breaking change
  for those two packages. See `.changeset/README.md`.

## 0.5.5

## 0.5.4

## 0.5.3

## 0.5.2

### Patch Changes

- 05eb2b4: CLI & scaffolding hardening (0.5.2 sprint, Track 4):

  - `celsian routes` works again: the loader script is written to a temp `.mts` file instead of `tsx --eval` (which compiled to CJS and always crashed on top-level await, misreported as "Could not find a CelsianApp export"). Real stderr is now propagated on load failures, the loader exits cleanly even when the entry calls `serve()`, and it binds an ephemeral port to avoid EADDRINUSE.
  - `celsian create` now reuses create-celsian's actual scaffolder (new `create-celsian` scaffold API + `workspace:*` dependency): all 4 templates (`full`, `basic`, `rest-api`, `rpc-api`) work identically from both entry points, and the stale `celsian@^0.3.18` pin is gone.
  - create-celsian refuses to scaffold into an existing non-empty directory unless `--force` is passed, and validates project names against npm package-name rules (e.g. "Bad Name!" is now rejected).
  - rest-api template: email validation uses a self-contained regex pattern instead of the unregistered TypeBox `format: 'email'` (every valid POST previously failed with 400 "Unknown format 'email'").
  - full template: CSRF `excludePaths` now lists each scaffolded RPC procedure path (core <=0.5.1 matches exactly), plus `/_rpc/*` for cores with prefix matching -- scaffolded RPC mutations no longer 403. A scaffolded test asserts the RPC mutate POST passes the full security stack.
  - full template: `.env` is scaffolded (alongside `.env.example`) and actually loaded -- dev script uses `tsx --env-file=.env --watch`, start uses `node --env-file=.env` (tsx pin bumped to `^4.16.0`). PORT/JWT_SECRET are honored now.
  - full template: dev-only `GET /auth/token` route mints a JWT for the seeded demo user; README documents the CSRF double-submit flow (the #1 beginner trap) next to the endpoint table plus a full curl recipe for the JWT-guarded routes.
  - basic/rest-api/rpc-api templates now ship `.gitignore` and a README.
  - `celsian deploy`: generated wrangler.toml gains `compatibility_flags = ["nodejs_compat"]` and a current `compatibility_date = "2026-01-01"`; the exact `npm install @celsian/adapter-<platform>` command is printed after generation; generated header comments use the correct `--platform` flag.

## 0.5.1
