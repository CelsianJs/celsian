# Deployment Guide

CelsianJS runs on any JavaScript runtime. This guide covers deploying to each supported target.

## Node.js

The simplest deployment. Use `serve()` from `@celsian/core`, which creates an `http.createServer` under the hood.

```typescript
// server.ts
import { createApp, serve } from '@celsian/core';

const app = createApp({ logger: true });
app.get('/hello', (req, reply) => reply.json({ hello: 'world' }));

serve(app, {
  port: parseInt(process.env.PORT ?? '3000'),
  host: '0.0.0.0',
  shutdownTimeout: 15_000,
  async onShutdown() {
    // Close database connections, flush logs, etc.
  },
});
```

Build and run:

```bash
npx tsc
node dist/server.js
```

For production, use a process manager:

```bash
# PM2
pm2 start dist/server.js --name my-api

# Or Docker
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --production
COPY dist/ ./dist/
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

### Limits and timeouts

| Setting | Set in | Default | What it limits |
| ------- | ------ | ------- | -------------- |
| `bodyLimit` | `createApp()` | 1 MB | Bytes of a body Celsian parses (JSON, form, multipart, text, custom parsers). Over it is a 413. `0` disables it. |
| `requestTimeout` | `createApp()` | 30 s | Time for the route's hooks, body parsing and handler to produce a response. Past it is a 504, and `req.signal` aborts. `0` or `Infinity` disables it. A stream the handler returned in time (SSE, `reply.stream()`) is not cut. |
| `requestTimeout` | `serve()` | 60 s | Node only: time for the client to send the whole request (`http.Server.requestTimeout`, slowloris protection). `0` disables it. |
| `headersTimeout` | `serve()` | 30 s | Node only: time for the client to send the request headers (`http.Server.headersTimeout`). `0` disables it. |

`req.signal` also aborts when the client disconnects before the response is written.

### `@celsian/adapter-node`

`serve()` from `@celsian/adapter-node` runs the same app on `node:http`, with the same lazy request object, response writing, and `staticDir` handling as `serve()` from `@celsian/core` (including `cache-control: no-cache` for `.html`/`.htm` files and 1-year immutable caching for non-HTML assets, plus `PORT` validation against `NaN` or out-of-range values).

It is the minimal Node runner: it has no built-in signal handlers, task worker, cron scheduler, WebSocket upgrades, or socket timeouts beyond Node's defaults. Instead, it returns the listening `http.Server` so you can wire graceful shutdown directly when you own the process lifecycle:

```typescript
import { serve } from '@celsian/adapter-node';

const server = serve(app, { port: 3000, staticDir: './public' });

process.on('SIGTERM', () => {
  server.close(() => process.exit(0)); // stop accepting and drain in-flight requests
  server.closeIdleConnections();       // close idle keep-alive sockets immediately
});
```

For a turnkey production process with built-in signal handling, draining, task workers, cron, and WebSockets, use `serve()` from `@celsian/core`.

## Bun

`serve()` auto-detects Bun and uses `Bun.serve()` internally. No code changes needed.

```bash
bun run server.ts
```

For production:

```dockerfile
FROM oven/bun:1
WORKDIR /app
COPY package.json bun.lockb ./
RUN bun install --production
COPY src/ ./src/
EXPOSE 3000
CMD ["bun", "run", "src/server.ts"]
```

## Deno

`serve()` auto-detects Deno and uses `Deno.serve()` internally.

```bash
deno run --allow-net --allow-read server.ts
```

Or use `app.fetch` directly with Deno's native serve:

```typescript
Deno.serve({ port: 3000 }, app.fetch);
```

## Cloudflare Workers

Install the adapter:

```bash
npm install @celsian/adapter-cloudflare
```

Create the worker entry:

```typescript
// worker.ts
import { createApp } from '@celsian/core';
import { createCloudflareHandler } from '@celsian/adapter-cloudflare';

const app = createApp();

app.get('/hello', (req, reply) => {
  return reply.json({ hello: 'world' });
});

// Access Cloudflare bindings via req.env
app.get('/kv/:key', async (req, reply) => {
  const env = (req as any).env;
  const value = await env.MY_KV.get(req.params.key);
  return reply.json({ key: req.params.key, value });
});

export default createCloudflareHandler(app);
```

Configure `wrangler.toml`:

```toml
name = "my-api"
main = "worker.ts"
compatibility_date = "2024-01-01"

[vars]
ENVIRONMENT = "production"

[[kv_namespaces]]
binding = "MY_KV"
id = "abc123"
```

Deploy:

```bash
npx wrangler deploy
```

### Cloudflare Execution Context

The `ExecutionContext` is attached to the request, giving you access to `waitUntil()` for background work:

```typescript
app.post('/webhook', async (req, reply) => {
  const ctx = (req as any).ctx;
  const body = req.parsedBody;

  // Process webhook in background (after response is sent)
  ctx.waitUntil(processWebhook(body));

  return reply.json({ received: true });
});
```

## AWS Lambda

Install the adapter:

```bash
npm install @celsian/adapter-lambda
```

Create the Lambda handler:

```typescript
// handler.ts
import { createApp } from '@celsian/core';
import { createLambdaHandler } from '@celsian/adapter-lambda';

const app = createApp();

app.get('/hello', (req, reply) => {
  return reply.json({ hello: 'world' });
});

export const handler = createLambdaHandler(app);
```

The adapter converts API Gateway v2 events to Web Standard `Request` objects, calls `app.handle()`, and converts the `Response` back to Lambda's expected format. Binary responses are automatically base64-encoded.

### SAM Template

```yaml
# template.yaml
AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31

Resources:
  ApiFunction:
    Type: AWS::Serverless::Function
    Properties:
      Handler: dist/handler.handler
      Runtime: nodejs24.x
      MemorySize: 256
      Timeout: 30
      Events:
        ApiGateway:
          Type: HttpApi
          Properties:
            Path: /{proxy+}
            Method: ANY
```

Deploy:

```bash
sam build && sam deploy --guided
```

## Vercel

Install the adapter:

```bash
npm install @celsian/adapter-vercel
```

### Serverless Function (Node.js Runtime)

```typescript
// api/index.ts
import { createApp } from '@celsian/core';
import { createVercelHandler } from '@celsian/adapter-vercel';

const app = createApp();
app.get('/api/hello', (req, reply) => reply.json({ hello: 'world' }));

export default createVercelHandler(app);
```

By default, `createVercelHandler` sets `trustProxy: false` so spoofed `x-forwarded-proto` and `x-forwarded-host` headers cannot poison the request origin. To opt in behind a trusted proxy, pass `trustProxy: true` (optionally paired with a `trustedHosts` allowlist):

```typescript
export default createVercelHandler(app, {
  trustProxy: true,
  trustedHosts: ['api.example.com'],
});
```

Malformed `Host` values or request targets containing `#` or `\` are rejected with `400 BAD_REQUEST`. For scheduled jobs, `createVercelCronHandler(app, cronSecret?, options?)` guards `process.env.CRON_SECRET` safely when `process` is absent (returning `503` if unset) and uses timing-safe bearer validation before running matching `app.cron()` jobs.

### Edge Function

> **Note:** Serverless Functions with Fluid Compute are the preferred deployment model for most use cases. Use Edge Functions only when you need edge-location execution (e.g., geo-routing, low-latency personalization).

```typescript
// api/index.ts
import { createApp } from '@celsian/core';
import { createVercelEdgeHandler } from '@celsian/adapter-vercel';

const app = createApp();
app.get('/api/hello', (req, reply) => reply.json({ hello: 'world' }));

export default createVercelEdgeHandler(app);
export const config = { runtime: 'edge' };
```

Configure `vercel.json` to route all API requests to your handler:

```json
{
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api" }
  ]
}
```

Deploy:

```bash
vercel deploy
```

## Fly.io

Install the adapter:

```bash
npm install @celsian/adapter-fly
```

The Fly adapter generates `fly.toml`, `Dockerfile`, and `.dockerignore` for you.

> **Not yet built: config-driven adapters.** This section previously documented wiring the
> adapter through `defineConfig({ build: { adapter } })`. That does not work.
> `CelsianConfig` (`packages/core/src/config.ts`) has no `build` key, and nothing in the
> framework reads one, so the adapter's `buildEnd()` would never be called. Corrected
> 2026-07-26. Call the adapter directly from a build script instead, as below. That path
> is real and verified.

```typescript
// scripts/generate-deploy-files.ts
// Run after your build: `tsx scripts/generate-deploy-files.ts`
import { flyAdapter } from '@celsian/adapter-fly';

const adapter = flyAdapter({
  appName: 'my-api',
  primaryRegion: 'iad',
  regions: ['lhr', 'nrt'],  // Multi-region
  memoryMb: 256,
  autoStop: true,
  autoStart: true,
});

await adapter.buildEnd({
  serverEntry: 'dist/index.js',
  clientDir: '',
  staticDir: '',
  outDir: '.',
});
// → fly.toml
// → Dockerfile
// → .dockerignore
```

`@celsian/adapter-railway` exposes the same `buildEnd()` shape. `@celsian/adapter-node`
has no `buildEnd()` at all: the stub was removed rather than left to throw, and the
package's default export is `serve`.

Deploy:

```bash
flyctl launch    # First time
flyctl deploy    # Subsequent deploys
```

The generated `fly.toml` includes health checks, concurrency limits, and machine sizing. `buildEnd()` honors the `serverEntry` path you pass (defaulting to `dist/index.js`), validates all interpolated config and Dockerfile values, copies that entry directory into a multi-stage Dockerfile with production-only dependencies, and runs as a non-root `celsian` user with `--chown=celsian:celsian` and `CMD ["node", "<serverEntry>"]`.

## Railway

Install the adapter:

```bash
npm install @celsian/adapter-railway
```

The Railway adapter generates `railway.json`, `Procfile`, `.env.example`, and optionally a non-root multi-stage `Dockerfile` (`dockerfile: true`):

```typescript
import { railwayAdapter } from '@celsian/adapter-railway';

const adapter = railwayAdapter({
  healthCheckPath: '/health',
  dockerfile: false, // set true to emit a non-root Dockerfile instead of Nixpacks
});

await adapter.buildEnd({
  serverEntry: 'dist/index.js',
  clientDir: '',
  staticDir: '',
  outDir: '.',
});
```

`buildEnd()` honors `serverEntry` across `Procfile` (`web: node <serverEntry>`), `railway.json` (`deploy.startCommand`), and the optional `Dockerfile` (which installs production-only dependencies and runs as the non-root `celsian` user with `--chown=celsian:celsian`), validating all interpolated values.

Deploy:

```bash
# Railway auto-deploys on git push
git push origin main
```

Railway auto-detects Node.js via Nixpacks unless `dockerfile: true` is set. The generated `railway.json` configures the start command, health check, and restart policy.

## Client IP (`request.ip`)

`request.ip` is the address of whatever opened the connection, as the runtime reports it. Request headers such as `X-Forwarded-For` are not read unless you name one, because a client can send any value in them.

| Runtime | `request.ip` comes from |
| ------- | ----------------------- |
| Node.js (`serve()`, `@celsian/adapter-node`) | The socket's `remoteAddress` |
| Bun (`serve()`, `@celsian/adapter-bun`, `app.fetch`) | `server.requestIP(request)` |
| Deno (`serve()`, `@celsian/adapter-deno`, `app.fetch`) | The handler info's `remoteAddr.hostname` |
| Cloudflare Workers (`@celsian/adapter-cloudflare`) | `CF-Connecting-IP`, which Cloudflare's edge sets and overwrites |
| AWS Lambda, API Gateway v1/v2 | The event's `requestContext` source IP |
| AWS Lambda behind an ALB | Not available: set `clientIp: { header: 'x-forwarded-for' }` |
| Vercel Edge, `app.inject()` without `remoteAddress` | Not available (`undefined`) |
| Vura | Always set: `clientIp: { header: 'x-vura-client-ip' }` |

Behind a proxy, the connection comes from the proxy, so name the header that proxy writes:

```typescript
createApp({ clientIp: { header: 'fly-client-ip' } });            // Fly.io
createApp({ clientIp: { header: 'x-real-ip' } });                // Vercel (Node.js runtime)
createApp({ clientIp: { header: 'x-forwarded-for', hops: 2 } }); // two proxies you run
createApp({ clientIp: { header: 'x-vura-client-ip' } });         // Vura
```

For a list header, `hops` counts entries from the right, the end each proxy appends to. When the header is missing, the chain is shorter than `hops`, or the entry is not an IP address, `request.ip` falls back to the connection's address. Only set `clientIp` when every request reaches the app through that proxy: a client that can connect directly can put anything in the header. `trustProxy` does not affect `request.ip`.

## Environment Variables

CelsianJS reads these environment variables automatically (guarding `process.env`, `process.cwd()`, and `process.on` whenever `process` is absent on edge runtimes):

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `PORT` | `3000` | Server port (invalid or out-of-range values fall back to `3000`) |
| `HOST` | `0.0.0.0` in production, `127.0.0.1` otherwise | Bind address. The dev default is the IPv4 loopback address rather than the name `localhost`, so both `http://127.0.0.1:3000` and `http://localhost:3000` reach the server. |
| `NODE_ENV` | unset (fail-closed) | Error details and RPC introspection are hidden unless `NODE_ENV` or `CELSIAN_ENV` is `"development"` or `"test"` (and neither is `"production"`). |
| `CELSIAN_ENV` | unset (fail-closed) | Alternative to `NODE_ENV` for CelsianJS-specific behavior. |

### Edge-Safe Fail-Closed Defaults

All environment-sensitive security checks go through `isProduction()` and `exposesErrorDetails()` in `@celsian/core`, both of which safely handle edge runtimes where `process` does not exist:

- **Error responses fail closed:** 5xx error messages, stack traces, and causes are sanitized whenever `NODE_ENV`/`CELSIAN_ENV` is unset, `"production"`, or when `process` is absent (Cloudflare Workers, Vercel Edge). They are exposed only when `NODE_ENV` or `CELSIAN_ENV` is explicitly `"development"` or `"test"` (and neither is `"production"`).
- **RPC introspection requires explicit opt-in outside dev/test:** `/_rpc/openapi.json` and `/_rpc/manifest.json` default to `introspection: "development"`, which checks `exposesErrorDetails()`. When `NODE_ENV` is unset, in production, or on edge runtimes without `process`, both endpoints return `404`. To expose them intentionally, pass `introspection: true` along with `introspectionMiddlewares` to require authentication:

```typescript
const rpc = new RPCHandler(appRouter, {
  introspection: true,
  introspectionMiddlewares: [requireAdminMiddleware],
});
```

- **Edge-safe config and server helpers:** `loadConfig()`, `defaultHost()`, `serve()`, and `createVercelCronHandler()` guard every `process` access so importing and running them in edge bundles never throws `ReferenceError: process is not defined`.

## Serverless Limitations

When deploying to serverless platforms (Vercel, AWS Lambda, Cloudflare Workers), be aware of these limitations:

### Background Tasks

`app.task()` and `app.enqueue()` define and dispatch background tasks, but they require a running task worker (`app.startWorker()` or `serve()`) to process them. **Serverless functions cannot run task workers** because they're short-lived.

**Solutions:**
- Use `@celsian/queue-redis` with a separate long-running worker process so serverless routes enqueue into Redis and the worker processes them. `@celsian/queue-redis` runs `nack()` and `redriveDeadLetters()` via atomic Redis Lua scripts, preserving lease tokens and preventing partial moves or duplicate deliveries when Redis rejects a write or cleanup.
- For multi-instance WebSocket fan-out, `@celsian/ws-redis` records channel subscriptions only after `subscribe()` resolves so transient Redis failures can be retried cleanly.
- Use platform-native queues: AWS SQS + Lambda triggers, Vercel Serverless Functions with queues.
- Keep the task definitions in your app, but run `app.startWorker()` only in your worker deployment.
- On Vura, the platform runs `app.task()` jobs for you when `app.enqueue()` is called. See [Deploy to Vura](deploy-to-vura.md#3-cron-jobs-and-tasks).

### Cron Jobs

`app.cron()` registers jobs with CelsianJS's built-in scheduler, which ticks every second inside `serve()`. **Serverless functions don't run long enough for cron.**

**Solutions:**
- Use platform-native cron: Vercel Cron Jobs, AWS EventBridge, Cloudflare Cron Triggers
- Map your `app.cron()` schedules to platform cron config
- CelsianJS will warn at runtime if cron jobs are registered but the scheduler isn't started
- On Vura, the platform scheduler runs `app.cron()` jobs for you. See [Deploy to Vura](deploy-to-vura.md#3-cron-jobs-and-tasks).

### Route Tagging for Split Deployment

Use route tags to plan which routes go where:

```typescript
// Stateless API routes: deploy as serverless functions
app.route({ method: 'GET', url: '/api/users', kind: 'serverless', handler: listUsers });

// WebSocket or SSE: needs a persistent server
app.route({ method: 'GET', url: '/ws', kind: 'hot', handler: wsHandler });

// Background work: runs on worker processes
app.route({ method: 'POST', url: '/tasks/email', kind: 'task', handler: emailHandler });

const manifest = app.getRouteManifest();
// { serverless: [...], hot: [...], task: [...] }
```

## CLI: `dev`, `generate`, and `deploy`

The `@celsian/cli` package covers local development, scaffolding, and deployment config generation:

- **`celsian dev`**: runs your entry under `tsx`, auto-loads `.env` when present (real env vars win), validates the entry path up front, uses `-H`/`--host` for host (`-h` is help on every command), debounces `src/` `.ts`/`.js` watcher reloads (50 ms) without deadlocking when the child has already exited, and stops the child cleanly on `SIGINT`/`SIGTERM` (with a `SIGKILL` fallback after 25 s).
- **`celsian generate <route|rpc> <name>`** (alias `celsian g`): writes `src/routes/<name>.ts` without overwriting existing files, imports from `celsian` or `@celsian/core` based on `package.json`, and for `rpc` verifies via ESM resolution from the real target directory that `@celsian/rpc` is installed before creating the file (exiting with `RPC_DEPENDENCY_MISSING` if absent).
- **`celsian deploy`**: probes your real app entry to import its default or named `app` export, warns if a serverless target's entry calls `serve()` at module scope, accepts `--json` for machine output, and generates platform configs without overwriting existing files.

```bash
# Generate Vercel deployment files (--target / -t is accepted as an alias for --platform)
celsian deploy --platform vercel

# Generate AWS Lambda (SAM) files
celsian deploy --platform lambda

# Generate Cloudflare Workers files
celsian deploy --platform cloudflare

# Generate Fly.io deployment files
celsian deploy --platform fly

# Generate Railway deployment files
celsian deploy --platform railway

# Generate Docker files only
celsian deploy --platform docker
```

By default `celsian deploy` only writes config and entrypoint files; pass `--deploy` to also invoke the platform's native CLI (`vercel deploy`, `wrangler deploy`, `flyctl deploy`, `sam build && sam deploy`). Generated Dockerfiles for `fly`, `railway`, and `docker` use a multi-stage build that installs production-only dependencies (`--prod` / `--omit=dev`) and runs as a non-root `celsian` user with `--chown=celsian:celsian`.

| Platform | Files Generated | Deploy Command |
|----------|-----------------|----------------|
| vercel | `api/index.ts`, `vercel.json` | `vercel deploy` |
| lambda | `lambda.ts`, `template.yaml` | `sam build && sam deploy` |
| cloudflare | `worker.ts`, `wrangler.toml` | `npx wrangler deploy` |
| fly | `Dockerfile`, `fly.toml`, `.dockerignore` | `flyctl deploy` |
| railway | `Dockerfile`, `railway.json`, `Procfile` | `git push` or `railway up` |
| docker | `Dockerfile`, `.dockerignore` | `docker build && docker run` |

Existing files are never overwritten. Run the command again safely to see what is missing.

## Graceful Shutdown

All long-running deployments (Node.js, Bun, Deno, Fly.io, Railway) should use graceful shutdown:

```typescript
serve(app, {
  shutdownTimeout: 15_000,
  async onShutdown() {
    await db.close();
    await redis.quit();
    await queue.drain();
  },
});
```

On Node.js, SIGTERM, SIGINT and `close()` follow this sequence:

1. Stop accepting new connections
2. Wait for in-flight requests to complete (up to `shutdownTimeout`)
3. Stop the task worker
4. Stop the cron scheduler
5. Run your `onShutdown` hook

On Bun 1.4 and later, the listener stops accepting connections first. While responses drain, `serve()` stops the worker and cron scheduler, then runs `onShutdown`. The server closes lingering connections when the deadline expires. On Node.js and Bun, the connection deadline defaults to 10 seconds. Set `shutdownTimeout: 0` to skip the drain.

On Deno, `serve()` aborts the HTTP listener before stopping the worker and cron scheduler and calling `onShutdown`.

## Health Checks

Every deployment target supports health checks. Register them with `app.health()`:

```typescript
app.health({
  path: '/health',       // Liveness probe
  readyPath: '/ready',   // Readiness probe (checks plugin loading)
  check: async () => {
    return await db.isHealthy();
  },
});
```

- `/health` returns `{ "status": "ok" }` (or `503` if the check fails)
- `/ready` returns `{ "status": "ready" }` (or `503` if plugins are still loading)

## Static Files

For Node.js deployments, both `@celsian/core` `serve()` and `@celsian/adapter-node` `serve()` can serve static files from a confined directory (symlinks pointing outside `staticDir` are ignored and fall through to your routes):

```typescript
serve(app, {
  port: 3000,
  staticDir: './public',
});
```

Cache headers follow deployment-safe defaults:

- `.html` and `.htm` files are served with `cache-control: no-cache` (never immutable) so new deployments take effect immediately without stale HTML entrypoints.
- All other static assets (hashed JS/CSS bundles, images, fonts) are served with `cache-control: public, max-age=31536000, immutable`.

For edge deployments (Workers, Vercel Edge), serve static assets via the platform's built-in mechanisms (Cloudflare Sites, Vercel static).
