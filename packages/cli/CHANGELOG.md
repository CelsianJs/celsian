# @celsian/cli

## 0.8.0

### Minor Changes

- 371c9f1: `celsian build --json` prints one JSON document: the entry, the options used, each output file with its size, esbuild's warnings, the count of elided side-effect-only imports and the duration. A failure prints `{ ok: false, error }` with the new codes `ESBUILD_NOT_INSTALLED` or `BUILD_FAILED`, and exits 1. Output without `--json` is unchanged.
- 8184afe: `celsian deploy --json` prints one document: `{ ok, target, generated, skipped, adapterPackage, nextStep, warnings }`, and failures report `NO_PLATFORM`, `UNKNOWN_TARGET`, `PLATFORM_CLI_NOT_FOUND`, `BUILD_FAILED` or `DEPLOY_FAILED`. `--json` cannot be combined with `--deploy`, because the platform CLI writes to the same stdout. The docker next-step hint names the image after the project's package.json name (or its directory) instead of `my-api`.
- 07b48d0: `celsian dev -h` prints help, like `-h` on every other command. The short form of `--host` is now `-H`.

  Behaviour change: `celsian dev -h 0.0.0.0` used to set the host. Use `-H 0.0.0.0` or `--host 0.0.0.0`.

- dc62b62: Make the CLI dependable for scripts and coding agents. Every command now has its own `--help` that prints its flags and does nothing else (`celsian dev --help` used to start the dev server and `celsian build --help` ran a build). Unknown flags are errors instead of being ignored, and every failure exits 1: a missing entry for `routes` or `dev`, an app that fails to load, or a file `generate` will not overwrite all used to exit 0. New commands: `celsian openapi` prints the app's OpenAPI document (the served one when the app registers `openapi()`, generated otherwise) and `celsian validate <method> <path>` checks a request against its route's schemas without running hooks or handlers. `routes`, `openapi`, `validate`, `generate` and `create` take `--json`, and colors respect `NO_COLOR`, `FORCE_COLOR` and non-terminal output. `celsian generate` turns `user-profile` into the identifier `userProfile` (it used to write a file that did not parse) and rejects names that are not a safe file name. `@celsian/core` exports `generateOpenAPISpec(routes, options)`, the generator behind the `openapi()` plugin.
- 09538f3: `celsian create --json` reports why scaffolding failed: `INVALID_NAME`, `UNKNOWN_TEMPLATE` or `DIRECTORY_NOT_EMPTY`. All three used to share one code, `SCAFFOLD_FAILED`. `ScaffoldError` from `create-celsian` carries the same value as `code`.

  Behaviour change: scripts that matched `SCAFFOLD_FAILED` from `celsian create --json` now see the specific code.

### Patch Changes

- 8726f8a: `celsian build --format cjs` and `--format iife` now stop before bundling with a usage error that says why: Celsian packages are ESM and `@celsian/schema` loads TypeBox with a top-level await, which a cjs or iife bundle cannot contain. Both formats used to fail every time with `BUILD_FAILED` after a full esbuild run. `esm` stays the default and the only format.
- 029a05a: Run the dev app directly with the project's TypeScript loader. Close the watcher when the app exits, preserve its exit status, and wait for it to stop on reload, SIGINT, or SIGTERM.
- 545ddc8: Run app inspection with the project's installed TypeScript loader. The probe flushes its answer before exiting, so large route tables and app startup output no longer truncate results.
- bd4e5df: `celsian deploy` output runs the app in production and reachable. The generated Dockerfile (docker, fly, railway) sets `NODE_ENV=production` and `HOST=0.0.0.0`; before, the container listened on 127.0.0.1 only, which `docker run -p` cannot reach, and sent error stacks. The Lambda `template.yaml` and Cloudflare `wrangler.toml` set `NODE_ENV=production`. Railway now builds the generated Dockerfile instead of Nixpacks, and its Procfile sets the same variables.
- 23c8ece: `celsian generate route` and `generate rpc` import `PluginFunction` from `celsian` in a project that depends on the umbrella package and not on `@celsian/core`, as the basic, rest-api and rpc-api scaffolds do. The generated file used to import `@celsian/core`, which those projects do not install, so it did not type-check.
- 3e4f51b: `celsian generate route` and `generate rpc` say how to register the generated plugin, in the file and on stdout. The `@celsian/mcp` usage text names `npx celsian-mcp`, as its README does.
- 30b7e05: Runtime and tooling fixes:

  - `@celsian/adapter-lambda`: return `400` on malformed host/URL headers, preserve empty-string header values, and add a default export.
  - `@celsian/core`: export the `./plugins/upload` subpath, guard `process` access in `serve()` and `loadConfig()` for edge runtimes, and support RFC 9110 `If-None-Match` lists, wildcards, and weak comparisons in `withETag()`.
  - `@celsian/ws-redis`: clear the pending subscribe promise on failure so transient Redis subscription failures can be retried.
  - `@celsian/cache`: make `CacheError` extend `CelsianError`.
  - `@celsian/adapter-bun`, `@celsian/adapter-deno`, and `@celsian/adapter-node`: tighten Bun WebSocket per-IP connection slot release, validate `PORT` env parsing against `NaN` and out-of-range values, and give `serveDeno()` a typed `DenoHttpServer` return handle.
  - `@celsian/cli` and `create-celsian`: install production-only dependencies in generated Dockerfiles, debounce `celsian dev` restarts and keep watching after non-signal child exits, declare optional `esbuild` peerDependency, and align `AGENTS.md` error-hiding wording with `exposesErrorDetails()`.

- ae88fa6: Use the application's live router and TypeBox URL input coercion when validating requests with the CLI.
- eb3cf86: Document which inspection commands execute project code. Mark MCP project inspection tools as capable of side effects and keep the documentation tools read-only.
- 430f095: Generated Dockerfiles and the SAM template use Node 24 (`node:24-alpine`, `node:24-slim`, `nodejs24.x`), an LTS line. Node 20 reached end of life on 2026-04-30. `flyAdapter()` and `railwayAdapter()` default `nodeVersion` to `"24"` and `healthCheckPath` to `/health`, the route `app.health()` serves (it was `/api/health`, which no template serves). The Railway Dockerfile's `HEALTHCHECK` uses `healthCheckPath` instead of a fixed `/api/health`, and installs with `--omit=dev`.
- a3e2443: Discover the OpenAPI plugin's registered document endpoint, including custom paths and prefixes, and check the served JSON shape before returning it from the CLI.
- 7c2137f: Check for an installed RPC dependency before generating an RPC route. If it is missing, the CLI prints setup instructions using the project's installed Celsian core version when available and exits before writing a file.
- f963b56: Generate starter-specific validation examples and document the exit codes and JSON for schema rejections and command errors. Show each section heading once in MCP docs search.
- c16b3cc: `celsian validate` (and the MCP `validate_request` tool, which runs it) matches the path with core's own `Router`, loaded from the project's `@celsian/core`, instead of a copy of its rules. It now agrees with the app on every path: `//users/me` and `/users//12` are no route (the copy matched them while the app answers 404), `/users/./me` is `/users/me` as in a real request, and the "it accepts ..." list is the `Allow` header core sends, so it names `HEAD` wherever `GET` is registered.
- Updated dependencies [7f6dadd]
- Updated dependencies [99ea00f]
- Updated dependencies [a711cf3]
- Updated dependencies [840d890]
- Updated dependencies [dc62b62]
- Updated dependencies [26c2491]
- Updated dependencies [09538f3]
- Updated dependencies [6176c2d]
- Updated dependencies [7f62aa2]
- Updated dependencies [f8af5be]
- Updated dependencies [c6d4fc5]
- Updated dependencies [2413453]
- Updated dependencies [31377d3]
- Updated dependencies [30b7e05]
- Updated dependencies [30b7e05]
- Updated dependencies [ada1a39]
- Updated dependencies [1f62a02]
- Updated dependencies [d8c92e6]
- Updated dependencies [27480df]
- Updated dependencies [8cfb363]
- Updated dependencies [ae88fa6]
- Updated dependencies [eb3cf86]
- Updated dependencies [b998ce8]
- Updated dependencies [430f095]
- Updated dependencies [474603b]
- Updated dependencies [4eb943c]
- Updated dependencies [55b1800]
- Updated dependencies [26b5813]
- Updated dependencies [a3e2443]
- Updated dependencies [4a46df7]
- Updated dependencies [703eaf3]
- Updated dependencies [a318970]
- Updated dependencies [6e9f9cc]
- Updated dependencies [79c114d]
- Updated dependencies [24c3de9]
- Updated dependencies [b237431]
- Updated dependencies [ab088c0]
- Updated dependencies [85559e4]
- Updated dependencies [3fbadea]
- Updated dependencies [2c42135]
- Updated dependencies [f963b56]
- Updated dependencies [09bb4ec]
- Updated dependencies [d039228]
- Updated dependencies [8df648e]
- Updated dependencies [0507dde]
- Updated dependencies [dc09a7f]
- Updated dependencies [423608f]
- Updated dependencies [6b3d7e4]
- Updated dependencies [e69129c]
- Updated dependencies [77c368c]
- Updated dependencies [af3da23]
- Updated dependencies [cbdef8d]
- Updated dependencies [099020c]
- Updated dependencies [9dffcc2]
- Updated dependencies [923e8d0]
- Updated dependencies [26b43af]
- Updated dependencies [df9e476]
- Updated dependencies [4c7f0e6]
  - create-celsian@0.8.0
  - @celsian/core@0.8.0
  - @celsian/schema@0.8.0

## 0.7.0

### Minor Changes

- e182fa5: Add a Bun HTTP starter to both create commands with a health route and Bun tests.

### Patch Changes

- Updated dependencies [e182fa5]
- Updated dependencies [0a8bbe3]
- Updated dependencies [b95eb20]
  - create-celsian@0.7.0
  - @celsian/core@0.7.0
  - @celsian/schema@0.7.0

## 0.6.9

### Patch Changes

- 778ecf0: Fix scaffolding instructions for current and nested directories. Both create commands now skip the `cd` step when scaffolding into `.` and show the full relative destination for nested projects.

  The full starter now refuses short or placeholder JWT signing secrets in production. Unknown template names are rejected before creating project files.

  The Docker and Fly deployment instructions now use production settings and configure rate limiting for the documented proxy topology.

- Updated dependencies [778ecf0]
- Updated dependencies [778ecf0]
- Updated dependencies [778ecf0]
- Updated dependencies [778ecf0]
- Updated dependencies [860f5ba]
  - @celsian/core@0.6.9
  - create-celsian@0.6.9
  - @celsian/schema@0.6.9

## 0.6.8

### Patch Changes

- Updated dependencies [f74a9f2]
- Updated dependencies [8fe3f5d]
- Updated dependencies [e8e1d79]
- Updated dependencies [ef8953c]
- Updated dependencies [d813e46]
- Updated dependencies [6abc1b5]
  - @celsian/core@0.6.8
  - @celsian/schema@0.6.8
  - create-celsian@0.6.8

## 0.6.7

### Patch Changes

- Updated dependencies [051a5a2]
  - create-celsian@0.6.7
  - @celsian/core@0.6.7
  - @celsian/schema@0.6.7

## 0.6.6

### Patch Changes

- Updated dependencies [e79f5ff]
  - @celsian/core@0.6.6
  - create-celsian@0.6.6
  - @celsian/schema@0.6.6

## 0.6.5

### Patch Changes

- Updated dependencies [879fd05]
  - @celsian/core@0.6.5
  - create-celsian@0.6.5
  - @celsian/schema@0.6.5

## 0.6.4

### Patch Changes

- Updated dependencies [48fb11d]
  - @celsian/core@0.6.4
  - create-celsian@0.6.4
  - @celsian/schema@0.6.4

## 0.6.3

### Patch Changes

- Updated dependencies
  - @celsian/core@0.6.3
  - create-celsian@0.6.3
  - @celsian/schema@0.6.3

## 0.6.2

### Patch Changes

- Updated dependencies [4246e07]
- Updated dependencies [bc87e6e]
- Updated dependencies [d1e677e]
  - @celsian/core@0.6.2
  - create-celsian@0.6.2
  - @celsian/schema@0.6.2

## 0.6.1

### Patch Changes

- 225834a: Widen the app-probe cold-start budget from 30s to 120s.

  `celsian routes` and friends load your entry through `npx tsx` in a child
  process. The old 30s ceiling covered that cold start (module resolution plus a
  TypeScript transpile), which is sub-second on an idle machine but was observed
  timing out on a loaded CI runner or a laptop mid-build, failing an otherwise
  green run. The probe exits as soon as it has answered, so a larger ceiling costs
  nothing in the normal case and is only ever reached when something is genuinely
  stuck.

  - create-celsian@0.6.1
  - @celsian/core@0.6.1
  - @celsian/schema@0.6.1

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

- Updated dependencies [408f4af]
- Updated dependencies [a1ef683]
- Updated dependencies [509e696]
- Updated dependencies [509e696]
- Updated dependencies [1a066de]
- Updated dependencies [0042f48]
- Updated dependencies [0042f48]
- Updated dependencies [1e92ae8]
- Updated dependencies [1e92ae8]
- Updated dependencies [0d3097c]
- Updated dependencies [0042f48]
- Updated dependencies [e75e588]
- Updated dependencies [7e85b5a]
- Updated dependencies [d668e87]
  - @celsian/core@0.6.0
  - @celsian/schema@0.6.0
  - create-celsian@0.6.0

## 0.5.5

### Patch Changes

- Updated dependencies [d574a13]
  - @celsian/core@0.5.5
  - create-celsian@0.5.5
  - @celsian/schema@0.5.5

## 0.5.4

### Patch Changes

- Updated dependencies [74898eb]
  - @celsian/schema@0.5.4
  - @celsian/core@0.5.4
  - create-celsian@0.5.4

## 0.5.3

### Patch Changes

- a60b3e4: Production-readiness DX fixes and dependency maintenance (0.5.3).

  - **@celsian/core (fail-loud config):** `loadConfig()` no longer swallows a broken `celsian.config.*` with a bare `catch`. A genuinely absent config still falls back to defaults, but a config that exists and fails to load (syntax/runtime error, or a missing import it depends on) now throws the new exported `ConfigLoadError` naming the file and cause. `serve()` surfaces it instead of silently binding defaults -- fixing the "why won't my config apply" black hole where a typo in the config left the server on port 3000 with no diagnostic.
  - **@celsian/cli (`celsian dev`):** checks the entry file exists before spawning `tsx`, printing `Entry file not found: <entry>` plus usage (mirroring `celsian routes`) instead of a raw "Cannot find module" stack trace on first run.
  - **@celsian/cli (`celsian generate rpc`):** now scaffolds a mountable, type-correct starting point -- wrapped in `router()`, exported as a registerable `PluginFunction` that calls `new RPCHandler(...).mount(app)`, with `.input(schema)` guidance -- instead of a bare object that had no path to a live endpoint and destructured an always-`undefined` `input`.
  - **@celsian/jwt:** bump `jose` `5.10.0` → `6.2.2` (major). No API changes; sign/verify/expiry/algorithm selection and cross-app guard isolation are all covered by the existing jwt test suite under jose 6.
  - **@celsian/ws-redis, @celsian/queue-redis:** bump `ioredis` `5.9.3` → `5.11.1` (minor).

- Updated dependencies [a60b3e4]
  - @celsian/core@0.5.3
  - create-celsian@0.5.3
  - @celsian/schema@0.5.3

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

- Updated dependencies [05eb2b4]
- Updated dependencies [05eb2b4]
  - create-celsian@0.5.2
  - @celsian/core@0.5.2
  - @celsian/schema@0.5.2

## 0.5.1

### Patch Changes

- Updated dependencies [0c69589]
  - @celsian/core@0.5.1
  - @celsian/schema@0.5.1

## 0.4.0

### Minor Changes

- dec80a7: Production hardening release: security fixes (rate-limit IP spoofing, JWT secret scoping, session regeneration, lambda proto validation, error stack guards), app.ts decomposition into body-parser and error-handler modules, file upload plugin, Bun and Deno adapters, ws-redis distributed WebSocket, deploy command with platform auto-detection, integration and stress tests, Fastify migration guide.

### Patch Changes

- Updated dependencies [dec80a7]
  - @celsian/core@0.4.0

## 0.3.18

### Patch Changes

- Republish the CLI version-display fix with resolved package dependencies after `0.3.17` was deprecated for unresolved `workspace:*` metadata.

## 0.3.17

### Patch Changes

- e2133f8: Fix the CLI banner/version output so registry-installed `celsian --help` reports the package manifest version instead of the stale hard-coded `0.1.0` string.

## 0.3.16

### Patch Changes

- Updated dependencies
  - @celsian/core@0.3.16

## 0.3.3

### Patch Changes

- Updated dependencies [5d0dc35]
  - @celsian/core@0.3.3
