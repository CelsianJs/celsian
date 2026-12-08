# Quick Start Guide

Get a CelsianJS API running from zero to deployed in under 10 minutes.

## Prerequisites

- Node.js 20+ (every package declares `engines.node: ">=20"`, and CI tests Node 20, 22, 24 and 26), or Bun, or Deno
- npm, pnpm, or yarn

## Scaffold a Project

```bash
npx create-celsian my-api
cd my-api
npm install
npm run dev
```

The scaffolder creates a project with routing, a health check, and a dev server with hot reload. Visit `http://localhost:3000/health` to verify it started.

To start with a minimal API in an empty directory you already opened, pass `.` and select the `basic` template:

```bash
npm create celsian@latest . -- --template basic
npm install
npm run dev
```

Use a directory name that is a valid npm package name. The scaffolder uses it for `package.json`.

## Manual Setup

If you prefer to start from scratch:

```bash
mkdir my-api && cd my-api
npm init -y
npm pkg set type=module   # CelsianJS is ESM-only
npm install @celsian/core
```

> **CelsianJS is ESM-only.** The `npm pkg set type=module` step sets `"type": "module"` in `package.json`. Without it, Node treats your files as CommonJS and `@celsian/schema` fails to load with `Top-level await is currently not supported with the "cjs" output format`.

Create `server.ts`:

```typescript
import { createApp, serve } from '@celsian/core';

const app = createApp({ logger: true });

// Health check
app.health();

// Routes
app.get('/hello', (req, reply) => {
  return reply.json({ message: 'Hello, World!' });
});

app.get('/users/:id', (req, reply) => {
  const { id } = req.params;
  return reply.json({ id, name: 'Alice' });
});

app.post('/users', async (req, reply) => {
  const body = req.parsedBody as { name: string; email: string };
  return reply.status(201).json({ id: '1', name: body.name, email: body.email });
});

serve(app, { port: 3000 });
```

Run it:

```bash
npx tsx server.ts
# Or with Bun:
bun run server.ts
```

Visit `http://localhost:3000/hello` to see the response.

## Add Schema Validation

Install a schema library (Zod, TypeBox, or Valibot -- any works):

```bash
npm install zod
```

```typescript
import { z } from 'zod';

app.route({
  method: 'POST',
  url: '/users',
  schema: {
    body: z.object({
      name: z.string().min(1),
      email: z.string().email(),
    }),
  },
  handler(req, reply) {
    // req.parsedBody is typed from the schema: { name: string; email: string }
    const { name, email } = req.parsedBody;
    return reply.status(201).json({ id: '1', name, email });
  },
});
```

POST invalid JSON and you get a 400 with structured validation errors automatically.

## Add CORS and Security Headers

```typescript
import { createApp, serve, cors, security } from '@celsian/core';

const app = createApp({ logger: true });

await app.register(security(), { encapsulate: false });
await app.register(cors({
  origin: 'http://localhost:5173',
  credentials: true,
}), { encapsulate: false });
```

## Add JWT Authentication

```bash
npm install @celsian/jwt
```

```typescript
import { jwt, createJWTGuard } from '@celsian/jwt';

// Register the JWT plugin -- decorates app.jwt with sign() and verify()
await app.register(jwt({ secret: process.env.JWT_SECRET! }));

// Public route -- sign tokens
app.post('/login', async (req, reply) => {
  const body = req.parsedBody as { email: string; password: string };
  // ... validate credentials ...
  const token = await app.jwt.sign(
    { sub: 'user-1', email: body.email },
    { expiresIn: '7d' }
  );
  return reply.json({ token });
});

// Protected routes -- createJWTGuard() reads the secret from the registered plugin
const requireAuth = createJWTGuard();

app.route({
  method: 'GET',
  url: '/me',
  onRequest: [requireAuth],
  handler(req, reply) {
    return reply.json({ user: req.user });
  },
});
```

## Add a Background Task

```typescript
app.task({
  name: 'send-welcome-email',
  handler: async (input: { email: string; name: string }, ctx) => {
    ctx.log.info('Sending welcome email', { email: input.email });
    // ... send the email
  },
  retries: 3,
  // Keep this below the queue's visibility timeout (30s by default).
  timeout: 15_000,
});

// Enqueue from a handler
app.post('/users', async (req, reply) => {
  const body = req.parsedBody as { name: string; email: string };
  const user = { id: '1', ...body };

  await app.enqueue('send-welcome-email', { email: body.email, name: body.name });

  return reply.status(201).json(user);
});
```

The task worker starts automatically when you call `serve()`. If you are NOT using `serve()` (e.g. in tests or serverless), call `app.startWorker()` manually to begin processing enqueued tasks.

For production, swap the in-memory queue for Redis:

```bash
npm install @celsian/queue-redis
```

```typescript
import { RedisQueue } from '@celsian/queue-redis';
app.queue = new RedisQueue({ url: process.env.REDIS_URL! });
```

`@celsian/queue-redis` executes `nack()` and `redriveDeadLetters()` through atomic Redis Lua scripts, preserving lease tokens and preventing partial moves or duplicate deliveries when Redis rejects a write or cleanup.

## CLI Workflow

Install `@celsian/cli` (included in scaffolded projects) for local development, code generation, route inspection, and deployment scaffolding:

```bash
npx celsian dev                      # tsx runner, .env auto-load, debounced src/ reload, -H for host
npx celsian generate route orders    # writes src/routes/orders.ts (never overwrites)
npx celsian generate rpc billing     # checks @celsian/rpc is resolvable before writing src/routes/billing.ts
npx celsian routes --json            # inspect registered routes
npx celsian deploy --platform fly    # generate platform config and non-root production Dockerfile
```

## Add a Cron Job

```typescript
app.cron('daily-cleanup', '0 3 * * *', async () => {
  // Runs every day at 3:00 AM
  console.log('Running daily cleanup...');
});
```

## Write Tests

CelsianJS has built-in test injection -- no real HTTP server needed:

```typescript
import { describe, it, expect } from 'vitest';
import { createApp } from '@celsian/core';

describe('API', () => {
  it('returns hello', async () => {
    const app = createApp();
    app.get('/hello', (req, reply) => reply.json({ message: 'Hello' }));

    const response = await app.inject({ method: 'GET', url: '/hello' });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.message).toBe('Hello');
  });

  it('validates input', async () => {
    const app = createApp();
    app.route({
      method: 'POST',
      url: '/users',
      schema: { body: z.object({ name: z.string() }) },
      handler(req, reply) {
        return reply.status(201).json(req.parsedBody);
      },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/users',
      payload: { name: 123 },  // Wrong type
    });

    expect(response.status).toBe(400);
  });
});
```

## Deploy

See the [Deployment Guide](deployment.md) for detailed instructions on deploying to Node.js, Bun, Deno, Cloudflare Workers, AWS Lambda, Vercel, Fly.io, and Railway.

The shortest path to production:

```bash
# Fly.io
npm install @celsian/adapter-fly
flyctl launch
flyctl deploy

# Railway
git push  # Railway auto-detects Node.js
```

## Full Stack with WhatFW

Use CelsianJS as the API backend for a [WhatFW](https://whatfw.com) frontend:

```bash
# Backend
npx create-celsian my-api
cd my-api && npm install && npm run dev  # localhost:3000

# Frontend (in another terminal)
npm create what@latest my-app
cd my-app && npm run dev  # localhost:5173
```

Configure CORS in your CelsianJS app to accept requests from the frontend dev server:

```typescript
await app.register(cors({
  origin: 'http://localhost:5173',
  credentials: true,
}), { encapsulate: false });
```

CelsianJS and WhatFW are both part of the [WhatStack](https://whatfw.com) ecosystem -- the agent-first full stack.

## Next Steps

- [Hooks Lifecycle](hooks.md) -- Understanding the 8-hook request lifecycle
- [Plugins and Encapsulation](plugins.md) -- Writing reusable, scoped plugins
- [Database Plugin](database.md) -- Connection pools, transactions, analytics
