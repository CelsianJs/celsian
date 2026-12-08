# @celsian/ws-redis

## 0.8.0

### Minor Changes

- 9dd9c5a: Plugins and adapters declare `@celsian/core` as a peer dependency instead of pinning their own copy. On version skew npm installed two copies of core, and `instanceof HttpError` in the app's error handler failed for errors a plugin threw. Install `@celsian/core` (or `celsian`) next to them, as every template already does. npm 7+ and pnpm install a missing peer automatically.

### Patch Changes

- 30b7e05: Runtime and tooling fixes:

  - `@celsian/adapter-lambda`: return `400` on malformed host/URL headers, preserve empty-string header values, and add a default export.
  - `@celsian/core`: export the `./plugins/upload` subpath, guard `process` access in `serve()` and `loadConfig()` for edge runtimes, and support RFC 9110 `If-None-Match` lists, wildcards, and weak comparisons in `withETag()`.
  - `@celsian/ws-redis`: clear the pending subscribe promise on failure so transient Redis subscription failures can be retried.
  - `@celsian/cache`: make `CacheError` extend `CelsianError`.
  - `@celsian/adapter-bun`, `@celsian/adapter-deno`, and `@celsian/adapter-node`: tighten Bun WebSocket per-IP connection slot release, validate `PORT` env parsing against `NaN` and out-of-range values, and give `serveDeno()` a typed `DenoHttpServer` return handle.
  - `@celsian/cli` and `create-celsian`: install production-only dependencies in generated Dockerfiles, debounce `celsian dev` restarts and keep watching after non-signal child exits, declare optional `esbuild` peerDependency, and align `AGENTS.md` error-hiding wording with `exposesErrorDetails()`.

- ada1a39: Failures that cannot reach the client are no longer silent. A throwing `onSend` or `onResponse` hook, `onError` hook or custom error handler is logged through the app's logger with the request id, or on stderr with the request line when the app has no logger. With the default `createApp()` an `onResponse` hook error and an `onSend` hook error used to go to the silent no-op logger and vanish. `@celsian/ws-redis` reports a message from Redis it could not parse or deliver and a rejected fan-out subscription to `onError` (they were ignored), and `@celsian/queue-redis` reports an unparseable entry it deletes while re-driving dead letters or reclaiming an expired lease.

## 0.7.0

### Patch Changes

- Updated dependencies [0a8bbe3]
- Updated dependencies [b95eb20]
  - @celsian/core@0.7.0

## 0.6.9

### Patch Changes

- Updated dependencies [778ecf0]
- Updated dependencies [778ecf0]
- Updated dependencies [860f5ba]
  - @celsian/core@0.6.9

## 0.6.8

### Patch Changes

- Updated dependencies [f74a9f2]
- Updated dependencies [8fe3f5d]
- Updated dependencies [e8e1d79]
- Updated dependencies [ef8953c]
- Updated dependencies [d813e46]
  - @celsian/core@0.6.8

## 0.6.7

### Patch Changes

- @celsian/core@0.6.7

## 0.6.6

### Patch Changes

- Updated dependencies [e79f5ff]
  - @celsian/core@0.6.6

## 0.6.5

### Patch Changes

- Updated dependencies [879fd05]
  - @celsian/core@0.6.5

## 0.6.4

### Patch Changes

- Updated dependencies [48fb11d]
  - @celsian/core@0.6.4

## 0.6.3

### Patch Changes

- Updated dependencies
  - @celsian/core@0.6.3

## 0.6.2

### Patch Changes

- Updated dependencies [4246e07]
- Updated dependencies [bc87e6e]
- Updated dependencies [d1e677e]
  - @celsian/core@0.6.2

## 0.6.1

### Patch Changes

- @celsian/core@0.6.1

## 0.6.0

### Patch Changes

- 0042f48: Correct the deploy-adapter usage docs and clean up the published comment surface.

  - **`flyAdapter()` and `railwayAdapter()` documented an API that does not
    exist.** Both JSDoc examples showed
    `defineConfig({ build: { adapter: flyAdapter(...) } })`, but `CelsianConfig`
    has no `build` key and nothing reads one, so following the doc produced a
    config object that was silently ignored and no `fly.toml` / `Procfile` was
    ever written. Both now document the path that works: call `buildEnd()` from a
    post-build script, with its real argument shape.
  - Em-dashes are removed from every published source comment and generated file
    header across these packages, so the text in the shipped `.d.ts` files and in
    generated `fly.toml` / `Dockerfile` output is plain ASCII.

  No runtime behaviour changes in any of these packages. They are versioned only
  to keep the release line in lockstep and to give each one an accurate changelog
  entry for what actually changed.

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
- Updated dependencies [e75e588]
- Updated dependencies [7e85b5a]
- Updated dependencies [d668e87]
  - @celsian/core@0.6.0

## 0.5.5

### Patch Changes

- Updated dependencies [d574a13]
  - @celsian/core@0.5.5

## 0.5.4

### Patch Changes

- @celsian/core@0.5.4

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

## 0.5.2

### Patch Changes

- Updated dependencies [05eb2b4]
  - @celsian/core@0.5.2

## 0.5.1

### Patch Changes

- Updated dependencies [0c69589]
  - @celsian/core@0.5.1

## 0.4.0

### Minor Changes

- dec80a7: Production hardening release: security fixes (rate-limit IP spoofing, JWT secret scoping, session regeneration, lambda proto validation, error stack guards), app.ts decomposition into body-parser and error-handler modules, file upload plugin, Bun and Deno adapters, ws-redis distributed WebSocket, deploy command with platform auto-detection, integration and stress tests, Fastify migration guide.

### Patch Changes

- Updated dependencies [dec80a7]
  - @celsian/core@0.4.0
