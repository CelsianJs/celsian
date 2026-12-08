# CelsianJS

[![npm version](https://img.shields.io/npm/v/celsian)](https://www.npmjs.com/package/celsian)
[![license](https://img.shields.io/npm/l/celsian)](https://github.com/CelsianJs/celsian/blob/main/LICENSE)
[![CI](https://img.shields.io/github/check-runs/CelsianJs/celsian/main?label=CI)](https://github.com/CelsianJs/celsian/commits/main)

The batteries-included TypeScript backend that goes serverless without leaving its batteries behind. Built on Web Standard APIs -- one app deploys to Node.js, Bun, Deno, Cloudflare Workers, AWS Lambda, Vercel.

- **Durable jobs that cross the serverless boundary** -- Background tasks with retries and cron, built in. Run them in-process on a long-lived server, or back them with `@celsian/queue-redis` so a serverless producer and a hot-server worker share one queue. No separate BullMQ worker process to stand up.
- **Built-in everything** -- Background tasks, cron, WebSocket, CORS, CSRF protection, security headers, DB analytics, rate limiting, JWT, caching, compression, OpenAPI docs. No plugin scavenger hunt.
- **Multi-runtime** -- Write once, deploy to any JavaScript runtime. Built on `Request`/`Response`, not `req`/`res`.
- **Fastify-style plugin encapsulation** -- A plugin registered with a `prefix` is encapsulated: its scoped decorations and lifecycle hooks stay inside that prefix. A plugin registered without a prefix is app-wide, which is what makes `app.register(cors())` work as middleware. See [Plugin Encapsulation](#plugin-encapsulation).
- **Schema-agnostic validation** -- Auto-detects Zod, TypeBox, or Valibot. No config, no adapters.

> **On performance:** Re-measured on 2026-12-08 with the contract-audited, process-isolated harness (`NODE_ENV=production`, Node v22.23.5, n=5), CelsianJS won **25 of 25** paired comparisons against Express 5.3.0 (~2.8x-3.3x Express across all five scenarios, 129.9 MB isolated RSS vs Express 195.8 MB), while Fastify 5.12.8 still leads raw Node-only throughput. See [Honest Benchmarks](#honest-benchmarks) and [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md) for full tables, SD/CI disclosure, and the July 2026 retraction history.

## Quick Start

```bash
npx create-celsian my-api
cd my-api
npm install
npm run dev
```

To start from an empty directory with Node.js 20 or newer, install the core package.

```bash
npm init -y
npm install @celsian/core
```

Save this as `server.mjs`.

```javascript
import { createApp, serve } from '@celsian/core';

const app = createApp();
app.get('/users/:id', (req, reply) => reply.json({ id: req.params.id }));

await serve(app, { host: '127.0.0.1', port: 3000 });
```

Run `node server.mjs`. In a second terminal, `curl http://127.0.0.1:3000/users/42`
returns `{"id":"42"}`. The `.mjs` extension selects ES modules. For a project
using `.js` files, set `"type": "module"` in `package.json`.

## Why CelsianJS

### Multi-Runtime

Built on Web Standard `Request`/`Response` -- not Node.js `IncomingMessage`/`ServerResponse`. One adapter line deploys anywhere:

```typescript
export default createCloudflareHandler(app);          // Cloudflare Workers
export const handler = createLambdaHandler(app);      // AWS Lambda
export default createVercelEdgeHandler(app);           // Vercel Edge
```

### Honest Benchmarks

Measured on **2026-12-08** (`30b7e05`, Node.js `v22.23.5`, Linux x64, 32-core AMD Ryzen AI Max+ 395, `NODE_ENV=production`) with our rewritten, process-isolated harness: separate child process per framework, readiness polling, 2s contract-audited warmup, 5s measured pass, `n=5` randomized repetitions, and hard failure on any socket error, body/header mismatch, dropped request, or fixture log output (`100/100` clean passes).

| Scenario             | Fastify 5.12 | Hono 4.13 | CelsianJS | Express 5.3 | Celsian / Express (paired wins) |
| -------------------- | -----------: | --------: | --------: | ----------: | ------------------------------: |
| JSON response        | 87,700 req/s | 84,200    | 67,100    | 23,400      | 2.87x (5/5)                     |
| Route params         | 84,000 req/s | 80,600    | 71,300    | 22,800      | 3.13x (5/5)                     |
| Middleware chain (5) | 77,900 req/s | 63,100    | 63,400    | 22,300      | 2.84x (5/5)                     |
| JSON body parsing    | 79,000 req/s | 68,900    | 64,300    | 19,800      | 3.26x (5/5)                     |
| Error handling       | 65,400 req/s | 75,000    | 57,000    | 19,300      | 2.95x (5/5)                     |
| Isolated RSS (n=1)   | 123.2 MB     | 118.6 MB  | 129.9 MB  | 195.8 MB    | 19.0 MB heap used               |

**Variance and history note:** Host load during the 2026-12-08 run was `15.3-16.6` across 32 CPUs (worst relative SD `19.4%` on Hono JSON response; CelsianJS SD `4.0%-14.9%`), so the harness flags exact narrow margins between Fastify, Hono, and CelsianJS as above its `<5%` idle-box threshold. Across Express 5.3.0, CelsianJS won **25 of 25** paired comparisons with non-overlapping ranges and `0.0 ms` p99 latency (vs `1.0-2.0 ms`), closing the July 2026 retraction's `0.58x` error-handling deficit and `328.1 MB` RSS gap.

Full per-repetition data, 95% confidence intervals, methodology, and the July 2026 retraction history live in [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md). Reproduce locally with `NODE_ENV=production pnpm bench`.

If raw single-runtime Node throughput is your only concern, Fastify remains faster. CelsianJS pairs Fastify-class middleware and JSON throughput with Web Standard multi-runtime portability and built-in background task queues, cron scheduling, WebSockets, and RPC.

### Built-In Everything

No hunting for middleware packages:

```typescript
// A plugin registered WITHOUT a prefix applies to every route in the app, so
// these work as middleware. `{ encapsulate: false }` says the same thing
// explicitly and is still supported; it is no longer required.
// To scope a plugin instead, give it a prefix: `{ prefix: '/admin' }`.
await app.register(security());                          // Helmet-style headers
await app.register(cors({ origin: 'https://myapp.com' }));
await app.register(csrf({ secret: process.env.CSRF_SECRET }), { encapsulate: false }); // CSRF tokens; secret required in production
// The limiter needs a trustworthy way to identify a client, so it throws at
// registration rather than run without one. In order of preference:
//   1. keyGenerator on an authenticated user id (immune to header spoofing)
//   2. trustedProxies: the CIDRs of proxies you actually run
//   3. trustProxy: true, which trusts X-Forwarded-For unconditionally. Only use
//      this when a proxy you control REWRITES that header; if anything can reach
//      the app directly, a client can rotate the header and bypass the limit.
await app.register(rateLimit({ max: 100, window: 60_000, trustedProxies: ['10.0.0.0/8'] }));
await app.register(compress());
await app.register(jwt({ secret: process.env.JWT_SECRET! }), { encapsulate: false });
await app.register(openapi({ title: 'My API' }));

app.health();                                             // /health + /ready
app.task({ name: 'email', handler, retries: 3 });        // Background tasks
app.cron('cleanup', '0 3 * * *', cleanupHandler);        // Cron jobs
app.ws('/chat', { open, message, close });                // WebSocket
```

> **WebSocket note.** WebSocket is supported on Node (via `serve()`) and Bun (via `@celsian/adapter-bun`) today, not yet on Deno, Cloudflare Workers, or other adapters. On **Node**, WebSocket needs the `ws` package, which is not bundled: `npm i ws`. Bun serves WebSockets natively, with no extra install.

### Plugin Encapsulation

Plugins get isolated scopes by default. Decorations, and `onRequest` / `preHandler` hooks, registered inside a plugin do not leak to sibling plugins or the parent scope.

> **Fixed in 0.6.0.** All four hook types (`onRequest`, `preHandler`, `onSend`,
> `onResponse`) are scoped to the plugin's prefix. Re-verified against a plugin
> registering all four under `/p`: routes inside it saw all four, while a sibling
> plugin and a bare `GET /outside` saw none. Earlier releases discarded
> `onRequest`/`preHandler` and leaked `onSend`/`onResponse` to every ancestor.

```typescript
// Auth plugin -- hooks only apply to routes registered inside
async function authPlugin(app) {
  app.addHook('onRequest', async (req, reply) => {
    const token = req.headers.get('authorization');
    if (!token) return reply.unauthorized();
  });

  app.get('/me', (req, reply) => {
    return reply.json({ user: req.user });
  });
}

// Public routes -- no auth required
app.get('/health', (req, reply) => reply.json({ status: 'ok' }));

// Register auth plugin under /api prefix
await app.register(authPlugin, { prefix: '/api' });
```

A plugin registered without a prefix already affects all routes (e.g., CORS, database). Only a prefix scopes a plugin. `{ encapsulate: false }` says the same thing explicitly, and cannot be combined with `prefix`:

```typescript
await app.register(cors(), { encapsulate: false });
```

### Type-Safe Schema Validation

Pass any Zod, TypeBox, or Valibot schema. CelsianJS auto-detects the library.

```typescript
app.route({
  method: 'POST',
  url: '/users',
  schema: {
    body: z.object({ name: z.string().min(1), email: z.string().email() }),
  },
  handler(req, reply) {
    // req.parsedBody is typed from the schema: { name: string; email: string }
    const { name, email } = req.parsedBody;
    return reply.status(201).json({ id: '1', name, email });
  },
});
// Invalid input returns 400 with structured issues automatically
```

## Features at a Glance

| Category | Features |
| -------- | -------- |
| **Routing** | Radix-tree router, params, wildcards, HEAD fallback, 405, route tagging |
| **Hooks** | 8-hook lifecycle (onRequest through onResponse), route-level hooks |
| **Plugins** | Scoped encapsulation, app/request/reply decorators |
| **Validation** | Zod, TypeBox, Valibot auto-detect; body, querystring, params schemas |
| **Reply** | json, html, stream, redirect, sendFile, download, cookies, 9 error helpers |
| **Security** | Helmet-style headers, CORS, CSRF protection, JWT, fixed-window rate limiting |
| **Background** | Task queue with retries, cron scheduling, Redis queue backend |
| **Real-time** | WebSocket with broadcast and connection management; [Server-Sent Events](docs/sse.md) (single stream or broadcast hub, works on every runtime) |
| **Database** | Connection pool plugin, transactions, query analytics, Server-Timing |
| **Caching** | Response cache, session management (KV store) |
| **Infra** | Compression, OpenAPI 3.1 + Swagger UI, structured logging, inject() testing |
| **Deploy** | Node, Bun, Deno, Workers, Lambda, Vercel, Fly.io, Railway, graceful shutdown |

## Core Concepts

### Routes and Handlers

```typescript
app.get('/users/:id', (req, reply) => {
  return reply.json({ id: req.params.id, include: req.query.include });
});

// Full route options with schema, hooks, and deployment tagging
app.route({
  method: 'POST',
  url: '/items',
  kind: 'serverless',
  schema: { body: mySchema },
  onRequest: [authHook],   // auth runs before the body is parsed and validated
  handler(req, reply) { return reply.status(201).json(req.parsedBody); },
});
```

### Hooks Lifecycle

8 hooks run in order: `onRequest` > `preParsing` > `preValidation` > `preHandler` > `handler` > `preSerialization` > `onSend` > `onResponse`. Plus `onError` for error handling. Any hook can short-circuit by returning a `Response`, and `onSend` still runs on early hook returns so `cors()` and `security()` headers apply consistently to 401, 403, and 429 responses.

```typescript
// Global hook
app.addHook('onRequest', async (req, reply) => {
  reply.header('x-request-id', crypto.randomUUID());
});

// Route-level hook
app.route({
  method: 'POST',
  url: '/admin/users',
  onRequest: [requireAdmin],
  handler(req, reply) { return reply.json({ created: true }); },
});
```

See [Hooks Lifecycle](docs/hooks.md) for the complete guide.

### Reply Helpers

```typescript
reply.json({ data: [] });                            // JSON response
reply.html('<h1>Hello</h1>');                         // HTML response
reply.stream(readableStream);                         // Streaming
reply.redirect('/new-path', 301);                     // Redirect
// File serving is confined: `root` defaults to process.cwd(), and any resolved
// path outside it is a 403, symlinks included. Pass `root` to serve elsewhere.
await reply.sendFile('reports/q3.pdf');                          // relative to cwd
await reply.sendFile('q3.pdf', { root: '/srv/reports' });        // explicit root
await reply.download('data.csv', { root: '/srv/exports', filename: 'export.csv' });

// Structured error responses
reply.notFound('User not found');     // 404
reply.badRequest('Missing email');    // 400
reply.unauthorized('Token expired');  // 401
reply.forbidden();                    // 403
reply.conflict();                     // 409
reply.tooManyRequests();              // 429

// Cookies + chaining
reply.cookie('session', token, { httpOnly: true, secure: true });
return reply.status(201).header('x-custom', 'value').json({ id: '1' });
```

### Error Handling

Thrown errors are caught and returned as structured JSON. Error details and stack traces fail closed: they are omitted whenever `NODE_ENV`/`CELSIAN_ENV` is unset, `"production"`, or `process` is absent on edge runtimes, and exposed only when `NODE_ENV` or `CELSIAN_ENV` is explicitly `"development"` or `"test"` (and neither is `"production"`).

```typescript
import { HttpError, ValidationError } from '@celsian/core';

// Throw HTTP errors anywhere
throw new HttpError(403, 'Forbidden');
// { "error": "Forbidden", "statusCode": 403, "code": "FORBIDDEN" }

// Custom error handler. It receives every error, so pass Celsian's own
// through first: a validation failure stays a 400 and a 404 stays a 404.
app.setErrorHandler((error, req, reply) => {
  if (error instanceof ValidationError || error instanceof HttpError) {
    return reply.status(error.statusCode).json(error.toJSON());
  }
  if (error.message.includes('UNIQUE constraint')) return reply.conflict();
  return reply.internalServerError();
});
```

See the [Error Reference](docs/errors.md) for every error `code`, its cause, and how to fix it.

### Type-Safe RPC

`@celsian/rpc` provides tRPC-style procedures with type inference, middleware, and OpenAPI generation.

```typescript
// server.ts
import { procedure, router, RPCHandler } from '@celsian/rpc';
import { z } from 'zod';

const appRouter = router({
  users: {
    list: procedure
      .input(z.object({ limit: z.number().optional() }))
      .query(async ({ input }) => [{ id: '1', name: 'Alice' }]),
    create: procedure
      .input(z.object({ name: z.string(), email: z.string().email() }))
      .mutation(async ({ input }) => ({ id: '2', ...input })),
  },
});

const rpc = new RPCHandler(appRouter);
rpc.mount(app); // mounts GET + POST at /_rpc/*
export type AppRouter = typeof appRouter;
```

RPC introspection endpoints (`/_rpc/openapi.json` and `/_rpc/manifest.json`) fail closed by default: they are served only when `NODE_ENV`/`CELSIAN_ENV` is `"development"` or `"test"` (never when unset, in production, or on edge runtimes without `process`). To expose them intentionally, pass `introspection: true` with `introspectionMiddlewares`.

```typescript
// client.ts
import { createRPCClient } from '@celsian/rpc/client';
import type { AppRouter } from './server.js';

const client = createRPCClient<AppRouter>({ baseUrl: 'http://localhost:3000/_rpc' });
// Both calls are fully typed: the input is checked against the procedure's
// schema, and the result is the procedure's return type.
const users = await client.users.list.query({ limit: 10 });
const newUser = await client.users.create.mutate({ name: 'Bob', email: 'bob@example.com' });
```

## Try the Demo

The [SaaS Demo](examples/saas-demo/) builds a complete backend in one file (~250 lines): JWT auth, users CRUD, background tasks, cron, SSE, and OpenAPI docs.

The example depends on workspace packages (`@celsian/*` via the `workspace:` protocol), so install and build from the repo root with pnpm, `npm install` inside the example folder fails because npm can't resolve `workspace:`.

```bash
# From the repo root
pnpm install
pnpm build
pnpm --filter @celsian/example-saas-demo start
```

Then hit `http://localhost:3000/docs` for the Swagger UI, or:

```bash
# Register
curl -X POST http://localhost:3000/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.com","password":"secret123","name":"Alice"}'

# Login and grab the token
curl -X POST http://localhost:3000/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.com","password":"secret123"}'
```

## Ecosystem

### Core Packages

| Package | Description |
| ------- | ----------- |
| `@celsian/core` | Server runtime, routing, hooks, plugins, task queue, cron, WebSocket, CORS, security, database, OpenAPI |
| `@celsian/schema` | Standard Schema adapters -- auto-detects Zod, TypeBox, Valibot |
| `@celsian/rpc` | Type-safe RPC procedures, middleware, OpenAPI generation, typed client |
| `@celsian/jwt` | JWT sign/verify plugin with route guard helper |
| `@celsian/cache` | KV store, response caching, session management |
| `@celsian/rate-limit` | Fixed-window rate limiter with pluggable store |
| `@celsian/compress` | Response compression (gzip/deflate via CompressionStream) |
| `@celsian/queue-redis` | Redis-backed task queue for production |
| `@celsian/ws-redis` | Redis Pub/Sub WebSocket broadcast adapter for multi-instance deployments |

### Deployment Adapters

| Package | Target |
| ------- | ------ |
| `@celsian/adapter-node` | Standalone Node.js server |
| `@celsian/adapter-bun` | Bun (`Bun.serve`, native WebSocket) |
| `@celsian/adapter-deno` | Deno (`Deno.serve`) |
| `@celsian/adapter-cloudflare` | Cloudflare Workers (env bindings, execution context) |
| `@celsian/adapter-lambda` | AWS Lambda + API Gateway v2 |
| `@celsian/adapter-vercel` | Vercel Serverless + Edge Functions |
| `@celsian/adapter-fly` | Fly.io (generates fly.toml, Dockerfile, multi-region) |
| `@celsian/adapter-railway` | Railway (generates railway.json, Procfile) |

### Tooling

| Package | Description |
| ------- | ----------- |
| `create-celsian` | Project scaffolder (`npx create-celsian my-api`) |
| `@celsian/cli` | Dev server, routes, OpenAPI, request validation, build, code generation (`--json` output) |
| `@celsian/mcp` | MCP server that gives coding agents a project's routes, OpenAPI document, request validation and docs |
| `celsian` | Meta-package for single-import convenience |

## Production Features

### Graceful Shutdown

On SIGTERM/SIGINT: stops accepting connections, drains in-flight requests, stops workers and cron, runs cleanup.

```typescript
serve(app, {
  shutdownTimeout: 15_000,
  onShutdown: () => db.close(),
});
```

### Health Checks and Route Manifest

```typescript
app.health({ check: () => pool.isHealthy() });  // /health + /ready

// Tag routes for deployment tooling
app.route({ method: 'GET', url: '/api/users', kind: 'serverless', handler });
app.route({ method: 'GET', url: '/ws', kind: 'hot', handler });
const manifest = app.getRouteManifest(); // { serverless: [...], hot: [...], task: [...] }
```

### Database Analytics and Transactions

Wrap your pool with `trackedPool()` for per-request query metrics, `Server-Timing` headers, and slow query logging -- zero handler changes. Pair `withTransaction()` with `transactionLifecycle()` for automatic commit on 1xx-3xx replies and guaranteed rollback on 4xx/5xx replies, thrown errors, failed commits, or aborted requests. See [Database Plugin](docs/database.md).

```typescript
const pool = trackedPool(pgPool);
await app.register(database({ createPool: () => pool }), { encapsulate: false });
await app.register(dbAnalytics({ slowThreshold: 100 }), { encapsulate: false });
// Response: Server-Timing: db;dur=12.5;desc="3 queries"
```

### Testing Without a Server

```typescript
const response = await app.inject({ method: 'GET', url: '/hello' });
const body = await response.json();  // { hello: 'world' }
```

## Deployment

Swap the entry point to deploy anywhere. See [Deployment Guide](docs/deployment.md) for full instructions.

```typescript
serve(app, { port: 3000 });                              // Node / Bun / Deno

export default createCloudflareHandler(app);              // Cloudflare Workers
export const handler = createLambdaHandler(app);          // AWS Lambda
export default createVercelHandler(app);                  // Vercel Serverless (trustProxy: false by default)
export default createVercelEdgeHandler(app);              // Vercel Edge
```

Fly.io and Railway adapters honor `serverEntry` in `buildEnd()` and generate non-root production Dockerfiles and deployment configs (`fly.toml`, `railway.json`, `Procfile`). `@celsian/queue-redis` executes `nack()` and `redriveDeadLetters()` via atomic Lua scripts.

## Benchmark Results

Measured **2026-12-08** (`30b7e05`, Node.js `v22.23.5`, `NODE_ENV=production`, 10 connections, 2s contract-audited warmup, 5s measured, n=5 shuffled repetitions, separate child process per framework, 100/100 clean passes):

- CelsianJS won **25 of 25** paired within-repetition comparisons against Express 5.3.0 (**2.84x to 3.26x** Express across all five scenarios, `0.0 ms` p99 vs Express `1.0-2.0 ms`).
- Error handling moved from `0.58x` Express (July 2026 retraction) to **2.95x Express** (`57,000` vs `19,300` req/s).
- Isolated post-GC RSS dropped from `328.1 MB` to **129.9 MB** (`19.0 MB` heap used), below Express (`195.8 MB`) and alongside Fastify (`123.2 MB`) and Hono (`118.6 MB`).
- Fastify 5.12.8 still leads raw single-runtime Node throughput; host load averaged `15.3-16.6` on 32 CPUs (worst SD `19.4%`), so treat narrow gaps among Fastify, Hono, and CelsianJS as indicative.

See [Honest Benchmarks](#honest-benchmarks) above and [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md) for the full tables, per-repetition logs, 95% CIs, and the July 2026 retraction history. Reproduce with `NODE_ENV=production pnpm bench`.

## Configuration

CelsianJS loads `celsian.config.ts` (or `.js`/`.mjs`) automatically:

```typescript
import { defineConfig } from '@celsian/core';

export default defineConfig({
  server: { port: 3000, host: 'localhost', trustProxy: true },
  schema: { provider: 'auto' },  // or 'zod' | 'typebox' | 'valibot'
});
```

## Documentation

Browse versioned documentation at [celsianjs.com/docs](https://celsianjs.com/docs/), or read the guides directly in this repository:

- [Quick Start Guide](docs/quickstart.md)
- [Hooks Lifecycle](docs/hooks.md)
- [Plugins and Encapsulation](docs/plugins.md)
- [Server-Sent Events](docs/sse.md)
- [Deployment Guide](docs/deployment.md)
- [Deploy to Vura](docs/deploy-to-vura.md)
- [Database Plugin](docs/database.md)
- [Error Reference](docs/errors.md)
- **[Migrating from Fastify](docs/migration-from-fastify.md)** -- side-by-side conversion
  of routes, hooks, plugins, decorators, validation and error handling

## WhatStack

CelsianJS is the backend half of [WhatStack](https://whatfw.com), the agent-first full-stack framework:

| Layer | Framework | What It Does |
|-------|-----------|-------------|
| Frontend | [WhatFW](https://whatfw.com) | Signals, fine-grained rendering, MCP DevTools |
| Backend | **CelsianJS** | Hooks, plugins, tasks, cron, RPC, multi-runtime |
| Deploy | [Vura](https://vura.io) | Full-stack framework and zero-config deployment platform |

## Contributing

```bash
git clone https://github.com/CelsianJs/celsian.git
cd celsian
pnpm install
pnpm test    # resolves workspace packages directly from source
pnpm build   # compile all packages for dist/ and published-surface verification
```

The project uses pnpm workspaces. All packages are in `packages/`. Tests use Vitest and resolve workspace `@celsian/*` packages directly from source (`packages/*/src`), while `published-surface.test.ts` verifies built `dist/` exports after `pnpm build`.

## License

MIT
