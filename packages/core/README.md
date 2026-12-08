# @celsian/core

The CelsianJS server runtime: radix-tree router, Fastify-style hook lifecycle, plugin encapsulation, schema validation, background tasks, cron, SSE, and WebSocket.

Built on Web Standard `Request`/`Response`, so the same app runs on Node.js, Bun, Deno, Cloudflare Workers, AWS Lambda, and Vercel. The only runtime dependency is `@celsian/schema`.

## Install

```bash
npm install @celsian/core
```

Requires Node.js 20+. ESM only.

## Quick start

```ts
import { createApp, serve } from '@celsian/core';

const app = createApp({ logger: true });

app.get('/hello/:name', (req, reply) => {
  return reply.json({ message: `Hello, ${req.params.name}!` });
});

serve(app, { port: 3000 });
```

## Routing

Shorthands: `app.get`, `app.post`, `app.put`, `app.patch`, `app.delete`. Any other method (or several at once) goes through `app.route({ method, url, handler })`. Params are `:name`, wildcards are `*name`.

```ts
app.get('/users/:id', (req, reply) => reply.json({ id: req.params.id }));
app.route({ method: ['GET', 'POST'], url: '/_rpc/*path', handler: (req) => rpc.handle(req) });
```

`app.getRoutes()` returns the registered route table (this is what `celsian routes` prints).

## Testing with `inject()`

`app.inject()` runs a request through the full hook lifecycle in-process, with no server and no open port. It returns a standard `Response`.

```ts
import { createApp } from '@celsian/core';

const app = createApp();
app.get('/ping', (_req, reply) => reply.json({ pong: true }));

const res = await app.inject({ url: '/ping' });
console.log(res.status, await res.json());  // 200 { pong: true }
```

`inject()` accepts `{ method, url, payload, headers, cookies, remoteAddress }`. `remoteAddress` is what the handler sees as `req.ip`; without it `req.ip` is `undefined`, since no socket exists. `payload` is sent the way `fetch()` would send it: a string as `text/plain`, `FormData` as `multipart/form-data` (so `upload()` sees the files), `URLSearchParams` as a urlencoded form, a `Blob` with its own type, bytes (`ArrayBuffer`, typed arrays) as `application/octet-stream`, and any other value as JSON. A `content-type` in `headers` wins.

Because it returns a standard `Response`, the status property is **`res.status`**, not Fastify's `res.statusCode`. `res.statusCode` is `undefined`, so `expect(res.statusCode).toBe(200)` fails rather than silently passing. Body access is async: `await res.json()` / `await res.text()`.

## Reply helpers

`reply.json()`, `.send()`, `.html()`, `.stream()`, `.redirect()`, `.sendFile()`, `.download()`, `.cookie()`, `.clearCookie()`, `.status()`, `.header()`, plus status shortcuts: `.notFound()`, `.badRequest()`, `.unauthorized()`, `.forbidden()`, `.conflict()`, `.gone()`, `.tooManyRequests()`, `.internalServerError()`, `.serviceUnavailable()`.

## Schema validation

Attach `schema.body`, `schema.querystring`, `schema.params` or `schema.response` to a route. Zod, TypeBox, and Valibot are auto-detected. Validated data lands on `req.parsedBody`, `req.parsedQuery` and `req.params`. A validation failure returns 400 before your handler runs. The handler's params type comes from the params schema when supplied, and from the URL pattern otherwise. If you supply route generics explicitly, pass the params schema type as the last argument to opt into its output type. With TypeBox, query and path params declared as numbers, integers or booleans are converted from their strings first, so `?page=3` passes `Type.Number()`; with Zod use `z.coerce.number()` (see the [@celsian/schema README](../schema/README.md#query-string-coercion)).

```ts
import { Type } from '@sinclair/typebox';

const CreateUser = Type.Object({ name: Type.String(), age: Type.Number() });

app.post('/users', { schema: { body: CreateUser } }, (req, reply) => {
  // req.parsedBody is typed { name: string; age: number }
  return reply.status(201).json(req.parsedBody);
});
```

### Reading the raw body

Celsian parses JSON, form, multipart and `text/*` bodies before the handler runs and keeps the bytes it read. `req.text()`, `req.json()`, `req.formData()`, `req.arrayBuffer()`, `req.blob()`, `req.bytes()`, `req.body` and `req.clone()` replay them, as often as you call them, so a webhook handler can verify a signature over the exact bytes. `req.bodyUsed` stays `false` for a body that can be replayed. A body Celsian does not parse (no or another content type) is read straight from the connection and works like a Web `Request`: one read. A custom parser registered with `addContentTypeParser()` receives a Request over the kept bytes; with `bodyLimit: 0` it receives the request itself and nothing is kept.

## Hooks

Lifecycle order: `onRequest` -> `preHandler` -> handler -> `onSend` -> `onResponse`. Thrown errors go to `onError`.

```ts
app.addHook('onRequest', (req, reply) => {
  if (!req.headers.get('authorization')) return reply.unauthorized();
});
```

Hooks can also be attached per route via `{ onRequest, preHandler, ... }` in the route options.

## Plugins and encapsulation

A plugin is a function receiving a scoped app. A plugin registered with a `prefix` is encapsulated: its hooks and decorations apply only to routes inside that prefix. A plugin registered without a prefix is app-wide: its hooks apply to every route in the scope it was registered into, including routes added later. Only a prefix scopes a plugin; `{ encapsulate: true }` does not. `{ encapsulate: false }` runs the plugin directly in the parent scope and cannot be combined with `prefix`.

```ts
import type { PluginFunction } from '@celsian/core';

function productRoutes(): PluginFunction {
  return function products(app) {
    app.get('/products', (_req, reply) => reply.json([]));
  };
}

await app.register(productRoutes());
```

## Built-in plugins

| Plugin | Purpose |
|--------|---------|
| `cors(options)` | CORS headers and preflight |
| `security(options)` | Helmet-style headers (HSTS, referrer policy, ...) |
| `csrf(options)` | Double-submit-cookie CSRF protection |
| `openapi(options)` | OpenAPI 3.1 spec + Swagger UI at `/docs` |
| `upload(options)` | Multipart file uploads |
| `withETag(options)` | ETag generation and 304 handling |
| `database(options)` | Pool decoration, `withTransaction`, `transactionLifecycle` |
| `dbAnalytics` / `slowQueryLogger` / `dbTimingHeader` / `trackedPool` | Query instrumentation |

`upload()`'s `maxFileSize` (10 MB by default) applies inside the app's `bodyLimit` (1 MB by default), which caps the whole request first. To accept files over 1 MB, raise both: `createApp({ bodyLimit: 20 * 1024 * 1024 })` and `upload({ maxFileSize: 10 * 1024 * 1024 })`.

`excludePaths` on `csrf()` matches exactly **or** as a path-segment prefix: `'/_rpc'` covers `/_rpc/anything` but not `/_rpcx`.

`trustedOrigins` on `csrf()` admits a separate front-end origin, such as a dashboard at `https://app.example.com` calling `https://api.example.com`. Browsers label those requests `Sec-Fetch-Site: same-site` or `cross-site`, and they are accepted only when their `Origin` is listed. They still need a valid token.

```ts
import { cors, csrf, security, openapi } from '@celsian/core';

await app.register(cors({ origin: 'https://example.com', credentials: true }), { encapsulate: false });
await app.register(security({ hsts: { maxAge: 31536000 } }), { encapsulate: false });
await app.register(csrf({ secret: process.env.CSRF_SECRET, excludePaths: ['/health', '/_rpc'] }), { encapsulate: false });
await app.register(openapi({ title: 'My API', version: '1.0.0' }));
```

Rate limiting, JWT auth, compression and caching live in separate packages (`@celsian/rate-limit`, `@celsian/jwt`, `@celsian/compress`, `@celsian/cache`).

### Documenting authentication and CSRF

Declare available HTTP or API-key schemes in `openapi({ securitySchemes })`, then
add requirements only to the routes that enforce them. Swagger UI displays an
**Authorize** control for these schemes. Route `openapi` metadata is documentation
only: it never installs authentication hooks, disables CSRF, or changes validation.

```ts
await app.register(openapi({
  securitySchemes: {
    bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
  },
}));

app.put('/users/:id', {
  onRequest: requireAuth, // Your JWT guard; keep runtime enforcement explicit.
  openapi: {
    security: [{ bearerAuth: [] }],
    parameters: [{
      name: 'x-csrf-token', in: 'header', required: true,
      description: 'Must match the _csrf cookie issued by a previous GET.',
      schema: { type: 'string' },
    }],
  },
}, updateUser);
```

`openapi.description` adds operation documentation; `openapi.parameters` merges
with schema-derived query/path parameters by `(in, name)`. Later explicit entries
override earlier/inferred fields while preserving unspecified fields. An explicit
`schema` replaces the entire earlier schema; path parameters always remain
`required: true`. Duplicate explicit entries follow the same last-entry-wins rule
and appear only once in the document. Omit `openapi.security` for public
operations, or use `[]` to explicitly document no authentication. Auth requirements
are never inferred from hooks. A CSRF cookie is sent automatically by same-origin
browsers, but callers must still supply the matching header.

## Background tasks and cron

```ts
app.task({
  name: 'send-email',
  retries: 3,
  timeout: 10_000,
  async handler(input, ctx) {
    ctx.log.info('sending');
  },
});

await app.enqueue('send-email', { to: 'user@example.com' });

app.cron('nightly-cleanup', '0 3 * * *', async () => {
  await app.enqueue('send-email', { to: 'admin@example.com' });
});
```

Schedules are 5-field unix cron (minute, hour, day of month, month, day of week) in the server's local time. Each field takes `*`, a value, a range `a-b`, a list `a,b`, and a step `*/n`, `a-b/n` or `a/n`. Day of week runs 0 to 7, where both 0 and 7 are Sunday. Months and days also take three-letter names in any case, such as `MON-FRI` or `jan,jul`. A range written backwards, such as `5-1`, is an error rather than a job that never runs.

`serve()` starts the task worker and cron scheduler for you. **If you are not using `serve()`** (tests, serverless), call `app.startWorker()` and `app.startCron()` yourself or tasks silently never run. The worker polls every second by default, so an enqueued task is not processed synchronously. Cron needs a long-running process, so on serverless use the platform's own scheduler.

## Server-sent events

```ts
import { createSSEHub } from '@celsian/core';

const hub = createSSEHub();

app.get('/events', (req) => {
  const channel = hub.subscribe(req);
  return channel.response;
});

hub.broadcast({ event: 'tick', data: { at: Date.now() } });
```

`onClose` runs once whenever a channel closes: `channel.close()`, the client leaving, the hub's idle sweep or `hub.closeAll()`. Frames a slow client has not read yet wait in memory, in order. A `HEAD` request gets the headers and no body, and its channel is closed once the response is built. See [docs/sse.md](https://github.com/CelsianJs/celsian/blob/main/docs/sse.md).

## WebSocket

```ts
app.ws('/socket', {
  open(conn) { conn.send('welcome'); },
  message(conn, data) { conn.send(`echo: ${data}`); },
});
```

WebSocket upgrades are served by `serve()` on Node. Other runtimes need their platform adapter.

## Errors

Use the structured error classes rather than bare `Error`, so the error handler can produce a correct status and body.

```ts
import { HttpError, ValidationError, CelsianError } from '@celsian/core';

throw new HttpError(404, 'User not found');
```

## Limits

```ts
const app = createApp({
  bodyLimit: 1_048_576,   // bytes of a body Celsian parses; over it is a 413, 0 disables
  requestTimeout: 30_000, // ms for hooks, body parsing and handler; past it is a 504, 0 or Infinity disables
});
```

`req.signal` aborts when `requestTimeout` passes or the client disconnects, so pass it to `fetch()` and database calls. A stream the handler returned in time, such as SSE, is not cut by the timeout. `bodyLimit` does not cap a body your handler reads itself for a content type Celsian does not parse.

## Config

```ts
import { defineConfig, loadConfig } from '@celsian/core';

export default defineConfig({ server: { port: 3000 } });
```

## Internal subpaths

`@celsian/core/internal/node-request`, `@celsian/core/internal/node-http` and `@celsian/core/internal/fetch-representation` exist so `@celsian/adapter-node`, `@celsian/cache` and `@celsian/edge-router` can share code with core. They are not public API and can change in any release; do not import them from an app. `@celsian/core/fetch-representation` is a deprecated alias of the second, kept for packages built against 0.7.0, and will be removed.

## Documentation

Full docs, guides, and examples: [github.com/CelsianJs/celsian](https://github.com/CelsianJs/celsian)

## License

MIT
