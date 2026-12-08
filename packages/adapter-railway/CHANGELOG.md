# @celsian/adapter-railway

## 0.8.0

### Minor Changes

- 9dd9c5a: Plugins and adapters declare `@celsian/core` as a peer dependency instead of pinning their own copy. On version skew npm installed two copies of core, and `instanceof HttpError` in the app's error handler failed for errors a plugin threw. Install `@celsian/core` (or `celsian`) next to them, as every template already does. npm 7+ and pnpm install a missing peer automatically.
- 30b7e05: Security and runtime behavior hardening for 0.8.0:

  - `@celsian/rpc`: disable `/_rpc/openapi.json` and `/_rpc/manifest.json` introspection by default unless `NODE_ENV`/`CELSIAN_ENV` is `development` or `test` (matching `exposesErrorDetails()`), or explicitly opted in via `introspection: true`.
  - `@celsian/adapter-vercel`: default `createVercelHandler` to `trustProxy: false` and require both `trustProxy: true` and an explicit `trustedHosts` allowlist before accepting `x-forwarded-host` (matching `@celsian/core`), returning `400` on malformed authorities or request targets.
  - `@celsian/core`: use RFC 6265 first-value-wins precedence in `parseCookies()`; roll back `transactionLifecycle()` on any `>= 400` response (not only thrown errors) with `onResponse` safety cleanup; reject `Origin: null` in `csrf()`; run `onSend` hooks on early hook short-circuits and always merge reply headers on early returns; default static HTML responses to `Cache-Control: no-cache`.
  - `@celsian/jwt`: reject empty HMAC secrets in `jwt()`.
  - `@celsian/adapter-fly` and `@celsian/adapter-railway`: honor `buildEnd({ serverEntry })` (defaulting to `dist/index.js`), copy `package.json` and root or nested server entries, validate interpolated config/Dockerfile values, and run Railway Docker images as non-root `celsian`.

- 430f095: Generated Dockerfiles and the SAM template use Node 24 (`node:24-alpine`, `node:24-slim`, `nodejs24.x`), an LTS line. Node 20 reached end of life on 2026-04-30. `flyAdapter()` and `railwayAdapter()` default `nodeVersion` to `"24"` and `healthCheckPath` to `/health`, the route `app.health()` serves (it was `/api/health`, which no template serves). The Railway Dockerfile's `HEALTHCHECK` uses `healthCheckPath` instead of a fixed `/api/health`, and installs with `--omit=dev`.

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

## 0.3.19

### Patch Changes

- Updated dependencies [dec80a7]
  - @celsian/core@0.4.0

## 0.3.16

### Patch Changes

- Updated dependencies
  - @celsian/core@0.3.16

## 0.3.1

### Patch Changes

- Updated dependencies [5d0dc35]
  - @celsian/core@0.3.3
