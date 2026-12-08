# @celsian/adapter-node

## 0.8.0

### Minor Changes

- 42ff79b: `serve()` from `@celsian/adapter-node` returns the listening `http.Server`, so the caller can close it. It used to return nothing, leaving no way to shut the server down. The README and JSDoc now describe it as the minimal Node runner, with a shutdown example, and point production processes at `serve()` from `@celsian/core`.
- 9dd9c5a: Plugins and adapters declare `@celsian/core` as a peer dependency instead of pinning their own copy. On version skew npm installed two copies of core, and `instanceof HttpError` in the app's error handler failed for errors a plugin threw. Install `@celsian/core` (or `celsian`) next to them, as every template already does. npm 7+ and pnpm install a missing peer automatically.

### Patch Changes

- 30b7e05: Runtime and tooling fixes:

  - `@celsian/adapter-lambda`: return `400` on malformed host/URL headers, preserve empty-string header values, and add a default export.
  - `@celsian/core`: export the `./plugins/upload` subpath, guard `process` access in `serve()` and `loadConfig()` for edge runtimes, and support RFC 9110 `If-None-Match` lists, wildcards, and weak comparisons in `withETag()`.
  - `@celsian/ws-redis`: clear the pending subscribe promise on failure so transient Redis subscription failures can be retried.
  - `@celsian/cache`: make `CacheError` extend `CelsianError`.
  - `@celsian/adapter-bun`, `@celsian/adapter-deno`, and `@celsian/adapter-node`: tighten Bun WebSocket per-IP connection slot release, validate `PORT` env parsing against `NaN` and out-of-range values, and give `serveDeno()` a typed `DenoHttpServer` return handle.
  - `@celsian/cli` and `create-celsian`: install production-only dependencies in generated Dockerfiles, debounce `celsian dev` restarts and keep watching after non-signal child exits, declare optional `esbuild` peerDependency, and align `AGENTS.md` error-hiding wording with `exposesErrorDetails()`.

- 27480df: Core's cross-package helpers now live under `@celsian/core/internal/*`: `internal/node-request` (used by `@celsian/adapter-node`) and `internal/fetch-representation` (used by `@celsian/cache` and `@celsian/edge-router`). They are not public API. `@celsian/core/fetch-representation` stays as a deprecated alias for packages built against 0.7.0.
- 474603b: Faster request handling under `serve()` on Node, with no API change. The Node adapter now builds the Web `Request`, its body stream and its abort signal only when a handler or hook uses them, instead of on every request. `request.url`, `request.method` and `request.headers` come straight from the Node request. Everything a handler could do with the request before still works, including reading the body or the signal late. A request body the app never reads no longer holds up the next request on a keep-alive connection: Node discards it after the response, as it does for any Node server.

  `serve()` from `@celsian/adapter-node` now hands the app the same lazy request, so it gets the same gain. Its options, its 400 answers for malformed targets and the URL and `Host` it reports are unchanged.

  JSON and text request bodies are now read straight from the Node request instead of through a Web stream. The body limit, the 413 response, what a handler sees when it reads the body again, and the keep-alive behaviour after an oversized body are unchanged.

  Server-Sent Events from `createSSEStream()` and `createSSEHub()` are written straight to the Node response instead of through a Web stream. Headers, event framing, heartbeats, `onClose` when the client leaves and `channel.response` are unchanged, and the response body still works as a Web stream wherever something reads it (`inject()`, Bun, Deno, Workers, a plugin that wraps the body).

  A `reply.json()`, `reply.send()` or `reply.html()` response that an `onSend` hook adds headers or cookies to is still written in one piece on Node, now with a `Content-Length` header instead of chunked transfer encoding.

- 4eb943c: `serve()` and `@celsian/adapter-node` now share one copy of the static-file handler, the fallback error writer and request-target parsing, through the new internal subpath `@celsian/core/internal/node-http`. No behaviour change.
- e69129c: Files served from `staticDir` (core's `serve()` and `@celsian/adapter-node`) get the same content type as `reply.sendFile()` gives them. Text types now name `charset=utf-8` (`text/html; charset=utf-8` instead of `text/html`), the extension is matched in any case, and `.jpeg`, `.gif`, `.webp`, `.pdf`, `.zip`, `.csv`, `.xml`, `.txt` and `.mp4` get their real type instead of `application/octet-stream`.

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

- f74a9f2: `@celsian/adapter-node`'s `serve({ staticDir })` no longer serves files outside `staticDir` through a symlink. A link inside the directory that pointed out of it (for example `public/avatar.png -> ../.env`) was returned with a 200. Core's `serve()` was fixed for this in 0.6.0; the adapter had its own copy of the static-file code without the fix. It now uses the same confined reader as core, so such a request falls through to the app's routes. Symlinks that stay inside `staticDir` are still served.

  `@celsian/core` now exports that reader, `readConfinedFile`, with its `ConfinedRead` and `SendFileOptions` types.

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

- e79f5ff: Handle unsupported request targets and conversion failures safely in the Node adapter, preserve absolute-form authority, and report the bound port correctly.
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

- 4246e07: Preserve stream ownership from request to transport. SSE data now handles CR,
  CRLF and LF safely, and cancelled or pre-aborted subscriptions release hub
  membership and timers. Node response writers respect backpressure, cancel idle
  producers on disconnect, and retain transport cancellation alongside request
  timeouts. The Node adapter shares the core HTTP conversion implementation.

  Response cache keys preserve the order of repeated query parameters while still
  normalizing distinct parameter names. Hashed entries retain their full logical
  key so invalidation works for long paths, including across cache instances.

  **Upgrade note:** clear or rebuild existing persistent response-cache entries
  when deploying this release. Previous entries may have collapsed repeated-query
  ordering or lack the identity metadata needed to invalidate long hashed keys;
  their original identity cannot be reconstructed. Invalidation of hashed entries
  now reads stored metadata, which adds KV reads; ordinary short-key cache hits do
  not add a metadata lookup.

- Updated dependencies [4246e07]
- Updated dependencies [bc87e6e]
- Updated dependencies [d1e677e]
  - @celsian/core@0.6.2

## 0.6.1

### Patch Changes

- @celsian/core@0.6.1

## 0.6.0

### Minor Changes

- 1a066de: Secure WebSocket upgrades, wire Bun WebSockets, remove the unimplemented Node build adapter.

  **@celsian/core, WebSocket upgrades are now gated (security fix).**
  `serve()` accepted every WebSocket handshake that matched an `app.ws()` path: no
  Origin check, and no `onRequest` hook ever ran. Because WebSocket handshakes are
  exempt from the same-origin policy and CORS, any page could open an authenticated
  socket against a cookie-session app (cross-site WebSocket hijacking). Upgrades now
  run an Origin allow-list (same-origin by default), the app's root `onRequest`
  hooks (so auth guards and rate limiters apply), a per-IP connection cap
  (default 64), and a 1 MiB `maxPayload` in place of the `ws` default of 100 MB.
  New `serve()` options: `allowedOrigins`, `allowMissingOrigin`, `skipUpgradeHooks`,
  `maxPayload`, `maxConnectionsPerIP`. New exports: `authorizeWSUpgrade`,
  `checkWSOrigin`, `WSConnectionLimiter`.

  BREAKING: cross-origin and Origin-less handshakes that previously succeeded are
  now rejected with 403. Set `allowedOrigins` for cross-origin browser clients and
  `allowMissingOrigin: true` for non-browser clients.

  **@celsian/core, process safety and logging.** `serve()` installs
  `unhandledRejection`/`uncaughtException` handlers that log with full context,
  drain in-flight requests, and exit non-zero (opt out with
  `handleFatalErrors: false`), and detaches all of its process listeners on close.
  The startup line is no longer printed twice: the plain-text line is emitted only
  when the structured logger is disabled. `ws` is now declared as an optional peer
  dependency, and the missing-`ws` warning names the exact install command.

  **@celsian/adapter-bun, WebSocket support now actually works.**
  `createBunServeOptions()` never set the `websocket` key, so `server.upgrade()`
  could not succeed and the documented Bun WebSocket support was inoperative. The
  adapter now provides a full Bun `websocket` handler (`open`/`message`/`close`/
  `drain`) bridged to the app's WS registry, applies the same upgrade gate as core,
  and returns `undefined` after a successful upgrade as Bun requires.

  BREAKING: `BunFetchHandler` may now return `undefined`; `createBunHandler` takes
  an optional options argument.

  **@celsian/adapter-node, removed the unimplemented build adapter.**
  The default export (`buildEnd()`, `entryTemplate`) targeted a `@celsian/build`
  pipeline that does not exist; `buildEnd()` could only throw. It has been removed
  along with the dead server-entry template, and the README no longer documents it
  or a `@celsian/build` peer dependency. `writeWebResponse()` now writes multiple
  `Set-Cookie` headers as separate lines instead of one comma-joined value.

  BREAKING: the default export is now `serve`; `ThenAdapter`, `buildEnd()`, and
  `entryTemplate` are gone. Use `serve(app, options)`.

  **@celsian/adapter-deno** throws `CelsianError` instead of a bare `Error` when the
  Deno runtime is absent.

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

- 74898eb: Fail loud instead of silently pretending to work (framework-wide silent-failure sweep):

  - **@celsian/schema**: `fromValibot()` now validates modern Valibot schemas (>=0.31, incl. 1.x) through the Standard Schema `~standard.validate()` contract. Previously it only tried the legacy `_parse`/`safeParse` methods -- which modern Valibot no longer exposes -- so every validation silently failed with a generic "Unknown valibot schema format" issue, rejecting valid input with no field-level detail. Async Valibot schemas now fail with a clear, explicit error instead of leaking a dangling Promise.
  - **@celsian/adapter-node**: the vestigial `nodeAdapter.buildEnd()` build hook now throws a clear not-implemented error directing callers to the runtime `serve()` export, instead of logging "Generated server entry" while writing nothing to disk.
  - @celsian/core@0.5.4

## 0.5.3

### Patch Changes

- Updated dependencies [a60b3e4]
  - @celsian/core@0.5.3

## 0.5.2

### Patch Changes

- 05eb2b4: Serverless adapter fidelity and edge-compatibility fixes:

  - **adapter-lambda**: forward API Gateway v2 `event.cookies` as the `cookie` request header (handlers previously saw no cookies); pass base64-encoded bodies through as raw bytes instead of corrupting binary payloads via utf-8 decoding; support API Gateway v1 (REST API) and ALB events with shape detection, multiValueHeaders/multiValueQueryStringParameters merging, and v1/ALB response formats (including `multiValueHeaders` set-cookie handling).
  - **adapter-vercel**: remove the module-level `node:crypto` import that broke edge bundling (`esbuild --platform=neutral`); the cron handler's timing-safe secret comparison now uses Web Crypto (`crypto.subtle`), keeping `createVercelEdgeHandler` bundleable for edge runtimes.
  - **adapter-cloudflare**: `createCloudflareHandler(app)` now also returns a `scheduled` handler that bridges Cloudflare Cron Triggers to `app.cron()` jobs (matching by cron expression, falling back to all jobs when a single trigger drives them); existing `fetch`-only usage keeps working.
  - **adapter-bun**: document that `server.upgrade()` runs before route hooks (JWT guards/rate limiting do not apply to WS upgrades) and show the `open`-handler auth pattern.
  - **adapter-node**: fix stale `then.config.ts` reference in the README (now `celsian.config.ts`).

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
