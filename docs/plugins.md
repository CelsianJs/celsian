# Plugins and Encapsulation

CelsianJS uses a Fastify-inspired plugin system where each plugin runs in its own context.

**The rule: a prefix decides the scope.**

| Registration | Decorations and hooks apply to |
|---|---|
| `app.register(p, { prefix: '/x' })` | only routes under `/x` |
| `app.register(p)` (no prefix) | every route in the app |
| `app.register(p, { encapsulate: false })` | every route in the app, explicitly |

All four hook types (`onRequest`, `preHandler`, `onSend`, `onResponse`) follow the same
rule, so a prefixed plugin cannot leak a hook onto a sibling route.

An un-prefixed plugin being app-wide is deliberate: it is what makes
`await app.register(cors())` behave as middleware rather than silently doing nothing.
If you want a plugin scoped, give it a prefix.

Hooks are resolved when the app is ready, not when a route is registered, so
`app.addHook(...)` applies to routes declared before it as well as after. Registration
order does not change behavior.

> **Changed in 0.6.0.** Previously `onRequest` and `preHandler` registered inside a
> plugin were silently DISCARDED, which made security plugins no-ops, while `onSend`
> and `onResponse` leaked to every ancestor. Both are fixed. If you worked around the
> old behavior with `{ encapsulate: false }` on a security plugin, you can now drop it,
> though leaving it in place is still correct and explicit.

## Writing a Plugin

A plugin is a function that receives a `PluginContext` and an options object:

```typescript
import type { PluginFunction } from '@celsian/core';

const myPlugin: PluginFunction = async (app, options) => {
  // Register routes
  app.get('/status', (req, reply) => {
    return reply.json({ status: 'ok' });
  });

  // Add hooks (scoped to this plugin's routes)
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-plugin', 'active');
  });

  // Decorate the app instance
  app.decorate('myService', { doWork: () => 'done' });
};
```

Register it with the app:

```typescript
await app.register(myPlugin, { prefix: '/api' });
```

## Encapsulation

A plugin registered **with a prefix** is encapsulated. This means:

- Hooks registered inside it only run for routes defined in that plugin.
- Decorations are visible to the plugin and its children, but not to the parent or siblings.
- Route prefixes are scoped.

A plugin registered **without a prefix** is app-wide, which is what lets
`await app.register(cors())` behave as middleware. Give a plugin a prefix when you
want it scoped.

### Example: Scoped Auth

```typescript
async function publicRoutes(app) {
  app.get('/health', (req, reply) => reply.json({ status: 'ok' }));
  app.get('/docs', (req, reply) => reply.json({ version: '1.0' }));
}

async function protectedRoutes(app) {
  // This hook only applies to routes inside this plugin
  app.addHook('onRequest', async (req, reply) => {
    const token = req.headers.get('authorization');
    if (!token) return reply.unauthorized();
  });

  app.get('/me', (req, reply) => reply.json({ user: 'Alice' }));
  app.get('/settings', (req, reply) => reply.json({ theme: 'dark' }));
}

const app = createApp();

await app.register(publicRoutes);
// GET /health -- no auth required
// GET /docs -- no auth required

await app.register(protectedRoutes, { prefix: '/api' });
// GET /api/me -- auth required
// GET /api/settings -- auth required
```

The `onRequest` hook in `protectedRoutes` does not affect `publicRoutes`.

### Breaking Out of Encapsulation

A plugin registered without a prefix is already app-wide, so `{ encapsulate: false }` is
not required for the calls below. It states the intent explicitly. Only a prefix scopes a
plugin; `{ encapsulate: true }` without a prefix is still app-wide.

`{ encapsulate: false }` runs the plugin directly in the scope it is registered from.
Inside a prefixed parent that is the parent's scope, so the plugin's hooks reach the
parent's routes and nothing outside its prefix. It cannot be combined with `prefix`:
`register(plugin, { prefix: '/api', encapsulate: false })` throws, because the prefix
would otherwise be ignored.

```typescript
// CORS headers should apply to every route
await app.register(cors(), { encapsulate: false });

// Database should be accessible from all handlers
await app.register(database({ createPool: () => pool }), { encapsulate: false });

// Security headers everywhere
await app.register(security(), { encapsulate: false });
```

When `encapsulate: false` is set, hooks and decorations go to the scope the plugin was registered from and affect every route in it.

## Nested Plugins

Plugins can register sub-plugins. Each level gets its own encapsulation scope:

```typescript
async function apiV1(app) {
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-api-version', '1');
  });

  await app.register(usersPlugin);
  await app.register(ordersPlugin);
}

async function apiV2(app) {
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-api-version', '2');
  });

  await app.register(usersPluginV2);
  await app.register(ordersPluginV2);
}

await app.register(apiV1, { prefix: '/api/v1' });
await app.register(apiV2, { prefix: '/api/v2' });
```

Routes under `/api/v1` get the `x-api-version: 1` header. Routes under `/api/v2` get `x-api-version: 2`. Neither leaks to the other.

## Decorators

Plugins can attach custom properties to the app, request, or reply objects.

### App Decorators

```typescript
async function dbPlugin(app) {
  const pool = await createPool();
  app.decorate('db', pool);
}

await app.register(dbPlugin, { encapsulate: false });

// Access later
const pool = app.getDecoration('db');
```

### Request Decorators

```typescript
async function userPlugin(app) {
  // Default value -- will be on every request
  app.decorateRequest('user', null);

  // onRequest: identify the caller before the body is parsed and validated.
  app.addHook('onRequest', async (req) => {
    const token = req.headers.get('authorization');
    if (token) {
      (req as any).user = await verifyToken(token);
    }
  });
}
```

### Reply Decorators

`decorateReply` treats a **function value as a per-request factory**: on every request the
framework calls it with no arguments and assigns the *return value* to the reply
(`packages/core/src/app.ts:700`). So to add a reply *method*, pass a factory that returns
the method:

```typescript
// Correct: a factory that RETURNS the method.
app.decorateReply('sendCSV', () => (rows: string[][]) =>
  rows.map((r) => r.join(',')).join('\n')
);
```

```typescript
// WRONG: passing the method itself.
// The framework invokes this once per request with no arguments, so `rows` is
// undefined and every request to every route throws before reaching a handler.
app.decorateReply('sendCSV', function (rows: string[][]) {
  return rows.map((r) => r.join(',')).join('\n');
});
```

Non-function values are assigned as-is, and no decoration overwrites a property the reply
already has.

## Plugin Options

Plugins receive options as their second argument:

```typescript
interface MyPluginOptions {
  prefix?: string;
  apiKey: string;
  timeout?: number;
}

const myPlugin: PluginFunction = async (app, options: MyPluginOptions) => {
  const timeout = options.timeout ?? 5000;

  app.get('/external', async (req, reply) => {
    const data = await fetchExternalAPI(options.apiKey, timeout);
    return reply.json(data);
  });
};

await app.register(myPlugin, {
  prefix: '/external',
  apiKey: process.env.API_KEY!,
  timeout: 10_000,
} as any);
```

## Built-In Plugins

CelsianJS ships with several plugins in `@celsian/core`:

### CORS

```typescript
import { cors } from '@celsian/core';

await app.register(cors({
  origin: ['https://myapp.com', 'https://staging.myapp.com'],
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  credentials: true,
  maxAge: 86400,
}), { encapsulate: false });
```

The CORS plugin registers a catch-all `OPTIONS` route for preflight requests and adds CORS headers via an `onSend` hook. Because `onSend` also runs when an earlier hook short-circuits, CORS headers are preserved on 401, 403, 404, 405, and 429 responses.

### Security Headers

```typescript
import { security } from '@celsian/core';

await app.register(security({
  contentSecurityPolicy: "default-src 'self'",
  frameOptions: 'SAMEORIGIN',
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
}), { encapsulate: false });
```

Sets `X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Strict-Transport-Security`, `Referrer-Policy`, and more via `onSend`, so security headers are consistently present even on early rejections from auth guards or rate limiters.

### CSRF, Cookies, and ETags

- **`csrf()`** uses double-submit cookies signed with HMAC-SHA256 (`secret` is required when `NODE_ENV` or `CELSIAN_ENV` is `"production"` unless `allowEphemeralSecret: true`). It rejects `Origin: null` (such as sandboxed iframes) and cross-origin mutating requests not listed in `trustedOrigins`.
- **`parseCookies()`** enforces RFC 6265 first-wins semantics when duplicate cookie names appear in a `Cookie` header.
- **`withETag()`** hashes responses with SHA-256 and evaluates `If-None-Match` per RFC 9110 (comma-separated entity-tag lists, `*` wildcards, and weak ETag comparison).
- **`@celsian/jwt`** rejects empty HMAC secrets up front instead of signing with an empty key.

### Database

See [Database Plugin](database.md) for full documentation.

### OpenAPI

```typescript
import { openapi } from '@celsian/core';

await app.register(openapi({
  title: 'My API',
  version: '1.0.0',
  description: 'REST API documentation',
  servers: [{ url: 'https://api.myapp.com' }],
}));
```

Serves an OpenAPI 3.1 JSON spec at `/docs/openapi.json` and a Swagger UI at `/docs`. Automatically extracts path parameters, query parameters, and request body schemas from your route definitions.

## Ecosystem Plugins

| Package | Global Registration | Scoped Registration (inside a feature plugin) |
| ------- | ------------------- | ------------------- |
| `@celsian/jwt` | `app.register(jwt({ secret }))` | N/A |
| `@celsian/rate-limit` | `app.register(rateLimit({ max: 100, window: 60_000, trustedProxies: ['10.0.0.0/8'] }), { encapsulate: false })` | `app.register(rateLimit({ max: 50, window: 60_000, trustedProxies: ['10.0.0.0/8'] }), { encapsulate: false })` |
| `@celsian/compress` | `app.register(compress({ threshold: 1024 }), { encapsulate: false })` | `app.register(compress(), { encapsulate: false })` |

**How scope works:** rate-limit and compress install their logic as an `onRequest`
hook, and that hook applies to routes in the same encapsulation scope. Since 0.6.0
an un-prefixed plugin is app-wide and a prefixed one is scoped, so
`app.register(rateLimit(...))` protects your routes on its own. Passing
`{ encapsulate: false }` is still valid and is the explicit way to say "app-wide",
but it is **not** required. For a per-feature limit, register the limiter inside
that feature's plugin (see [Pattern: Feature Plugin](#pattern-feature-plugin)).

> `rateLimit()` needs a trustworthy way to identify a client and throws at registration
> if given none, so it can never silently run without one. Prefer, in order:
>
> 1. `keyGenerator` keyed on an authenticated user id. Immune to header spoofing.
> 2. `trustedProxies: ['10.0.0.0/8']`, the CIDRs of proxies you actually operate.
> 3. `trustProxy: true`, which trusts `X-Forwarded-For` unconditionally.
>
> Option 3 is only safe when a proxy you control **rewrites** `X-Forwarded-For`. If
> anything can reach the app directly, a client rotating that header bypasses the limit
> entirely. `X-Real-IP` is no longer consulted unless you set `trustXRealIp`, because a
> proxy cannot append to it, so it is fully client-controlled.

## Pattern: Feature Plugin

A common pattern is to group routes, hooks, and services into a feature plugin:

```typescript
async function usersFeature(app) {
  // Scoped rate limit: use { encapsulate: false } so the onRequest hook
  // applies to routes registered in this plugin context. trustedProxies (the
  // CIDRs of your own proxies) says whose X-Forwarded-For to believe; a
  // keyGenerator works too, and one of them is required.
  await app.register(rateLimit({ max: 50, window: 60_000, trustedProxies: ['10.0.0.0/8'] }), { encapsulate: false });

  // Routes
  app.get('/users', listUsers);
  app.get('/users/:id', getUser);
  app.post('/users', createUser);
  app.put('/users/:id', updateUser);
  app.delete('/users/:id', deleteUser);
}

async function ordersFeature(app) {
  // Different rate limit for orders
  await app.register(rateLimit({ max: 20, window: 60_000, trustedProxies: ['10.0.0.0/8'] }), { encapsulate: false });

  app.get('/orders', listOrders);
  app.post('/orders', createOrder);
}

// Global plugins
await app.register(cors(), { encapsulate: false });
await app.register(security(), { encapsulate: false });

// Feature plugins: each gets its own encapsulation scope with a prefix
await app.register(usersFeature, { prefix: '/api' });
await app.register(ordersFeature, { prefix: '/api' });
```

Each feature has its own rate limit (applied via `{ encapsulate: false }` within the feature's scope), while CORS and security headers apply everywhere. The `onRequest` hooks from rate-limit stay scoped to each feature because the feature plugins themselves are encapsulated.
