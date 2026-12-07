# CLAUDE.md -- AI-Assisted Development Guide for CelsianJS

## What is CelsianJS?

CelsianJS is a TypeScript-first web framework with no external runtime dependencies. It uses a hook-based lifecycle (inspired by Fastify), plugin encapsulation, and runs on Node.js, Cloudflare Workers, AWS Lambda, Vercel, Fly.io, and Railway.

## Repository Layout

```
packages/
  core/        -- Router, hooks, context, errors, logger, plugins (zero runtime deps)
  schema/      -- Schema validation adapters (Zod, TypeBox, Valibot) via StandardSchema
  rpc/         -- Type-safe RPC with client generation and OpenAPI output
  cli/         -- `celsian` CLI: dev, build, create, generate, routes, openapi, validate, deploy
  mcp/         -- MCP server (stdio, `celsian-mcp`): routes, OpenAPI, request validation, docs search
  celsian/     -- Umbrella package re-exporting core and the common plugins
  jwt/         -- JWT auth plugin (jose)
  cache/       -- Response cache, session store
  compress/    -- Gzip/Deflate compression middleware
  rate-limit/  -- Fixed-window rate limiter
  queue-redis/ -- Redis-backed task queue
  ws-redis/    -- Redis fan-out for WebSocket broadcasts across nodes
  adapter-*/   -- Runtime and platform adapters: node, bun, deno, cloudflare, lambda, vercel, fly, railway
  edge-router/ -- CF Workers edge routing (private, not published)
  create-celsian/ -- Project scaffolding templates
```

## Key Architecture Decisions

- **No external runtime deps**: `@celsian/core` depends only on `@celsian/schema` (internal workspace package). No npm third-party runtime dependencies. Keep it that way.
- **ESM only**: All packages use `"type": "module"`. Use `.js` extensions in imports.
- **Plugin encapsulation**: Plugins register in an `EncapsulationContext`. Decorations and hooks are scoped.
- **Hook lifecycle**: `onRequest` -> body parsing -> schema validation -> `preHandler` -> handler -> `onSend` -> `onResponse`. Errors go to `onError`. Authentication guards go in `onRequest`, so an anonymous request gets 401 before validation can answer 400.
- **StandardSchema**: Schema validation uses a unified interface. Zod, TypeBox, and Valibot are adapted via `@celsian/schema`.
- **Structured errors**: Use `CelsianError`, `HttpError`, `ValidationError` -- never bare `throw new Error()` in library code.
- **Structured logging**: JSON logger (pino-style) with child loggers and request IDs.

## Commands

```bash
pnpm install          # Install all dependencies
pnpm build            # TypeScript build (tsc -b --force)
pnpm test             # Run all tests (vitest)
pnpm test:watch       # Watch mode
pnpm lint             # Biome linter
pnpm lint:fix         # Biome auto-fix
pnpm typecheck        # tsc over src AND tests (tsconfig.typecheck.json), plus edge-router and benchmarks
pnpm bench            # Run benchmarks
```

The CLI's inspection commands execute the entry and plugin registration of a trusted app. OpenAPI inspection can also run the document handler and request hooks. Every command takes `--help`, and
`routes`, `openapi`, `validate`, `generate`, `create`, `build` and `deploy` take `--json` (one JSON
document on stdout, exit 1 on failure). Command failures have `error.code` and `error.message`.
A matched request that fails schema validation has `valid: false` and issues in `checked.<part>.issues`.

```bash
npx celsian routes --json              # route table of src/index.ts (or --entry <file>)
npx celsian openapi                    # the app's OpenAPI document
npx celsian validate POST /users --body '{"name":"Ada","email":"ada@example.com"}' --json  # check the REST starter's user schema
npx celsian-mcp --cwd .                # the same, plus docs search, over MCP (stdio)
```

## Testing

- **Framework**: Vitest with globals enabled
- **Test location**: `packages/*/test/*.test.ts`
- **HTTP testing**: Use `app.inject()` -- no real server needed
- **Pattern**: Create app, register routes/plugins, call `inject()`, assert on response

Example:
```ts
const app = createApp();
app.get('/hello', () => ({ message: 'world' }));
const res = await app.inject({ method: 'GET', url: '/hello' });
expect(res.status).toBe(200);              // NOT res.statusCode
expect(await res.json()).toEqual({ message: 'world' });
```

`inject()` returns a standard web `Response`. Its property is `res.status`; there is no
`res.statusCode` (Fastify's name), and reading it yields `undefined`, which makes
`expect(res.statusCode).toBe(200)` fail rather than silently pass. Body access is
`await res.json()` / `await res.text()`, both of which are async.

**The request body option is `payload`.** `InjectOptions` is
`{ method, url, headers, payload, query, cookies, remoteAddress }`. `body:` is accepted as
another name for `payload`, as Fastify's inject accepts it; passing both throws. Older
versions ignored `body:` silently and sent the request empty.

```ts
// Correct: an object is JSON-stringified and content-type is set for you.
// FormData, URLSearchParams, Blob and bytes are sent as they are, as fetch() sends them.
const res = await app.inject({ method: 'POST', url: '/users', payload: { name: 'Ada' } });

// The same request: `body` is another name for `payload`.
const res = await app.inject({ method: 'POST', url: '/users', body: { name: 'Ada' } });
```

`pnpm typecheck` checks `InjectOptions` in `packages/*/test/**` through `tsconfig.typecheck.json`.

## Conventions

- 2-space indent, no tabs
- Biome for linting and formatting (see `biome.json`)
- Conventional commit messages: `feat:`, `fix:`, `chore:`, `docs:`, `test:`
- Every source file starts with a comment: `// @celsian/<package> -- <description>`
- Errors in library code use `CelsianError`/`HttpError`, not bare `Error`
- Schema packages use `SchemaError`, platform packages use `PlatformError`
- `any` is warned by the linter -- prefer explicit types

## Important Files

- `packages/core/src/app.ts` -- Main CelsianApp class
- `packages/core/src/router.ts` -- Radix-tree router
- `packages/core/src/errors.ts` -- Error class hierarchy
- `packages/core/src/hooks.ts` -- Hook system
- `packages/core/src/context.ts` -- Plugin encapsulation context
- `packages/core/src/types.ts` -- Shared type definitions
- `packages/schema/src/detect.ts` -- Auto-detect schema library
- `packages/rpc/src/router.ts` -- RPC router

## Common API Notes

### Task Worker Lifecycle
`serve()` automatically calls `app.startWorker()` and `app.startCron()`. If NOT using `serve()` (tests, serverless), call `app.startWorker()` manually or tasks will silently never run.

### SSE API
The SSE hub uses `hub.subscribe(request)` which returns an `SSEChannel` with a `.response` property:
```ts
const channel = hub.subscribe(req);
return channel.response;
```
There is NO `hub.connect()` method. `channel.send()` returns `false` when the client is
not keeping up; `await channel.drain()` before sending more. A client more than
`maxBufferedBytes` (8 MiB) behind is disconnected.

### Request body
`req.parsedBody` holds the parsed JSON, form, multipart or text body. The raw readers
(`req.text()`, `req.json()`, `req.formData()`, `req.arrayBuffer()`, `req.bytes()`, ...)
still work after parsing: they replay the bytes the parser kept.

### Hook errors
A throwing `onSend` hook fails the request (the error handler answers). Throws in
`onResponse`, `onError` and the error handler are logged with the request id.

### JWT Plugin Types
`@celsian/jwt` uses declaration merging to type `app.jwt` and `request.user`. After `import { jwt } from '@celsian/jwt'`, TypeScript knows `app.jwt.sign()` and `app.jwt.verify()` exist. `createJWTGuard()` can be called with no arguments if the JWT plugin is registered.

### Reply Helpers
`CelsianReply` has: `json()`, `html()`, `stream()`, `redirect()`, `sendFile()`, `download()`, `cookie()`, `clearCookie()`, and error helpers: `notFound()`, `badRequest()`, `unauthorized()`, `forbidden()`, `conflict()`, `gone()`, `tooManyRequests()`, `internalServerError()`, `serviceUnavailable()`.

### OpenAPI + Schemas
The OpenAPI plugin auto-detects Zod, TypeBox, and Valibot schemas on routes and includes them in the spec. Define `schema.body`, `schema.querystring`, or `schema.response` on routes and they flow into Swagger UI.

## Adding a New Package

1. Create `packages/<name>/` with `package.json`, `tsconfig.json`, `src/index.ts`
2. Add to `pnpm-workspace.yaml` (already uses `packages/*` glob)
3. Add to `tsconfig.json` references array
4. If it depends on core, use `@celsian/core` as a peer dependency
5. Add tests in `packages/<name>/test/`
6. Re-export from umbrella `packages/celsian/src/index.ts` if appropriate
