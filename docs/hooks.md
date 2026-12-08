# Hooks Lifecycle

CelsianJS provides 8 hooks that run in a defined order for every request. Hooks can short-circuit the request by returning a `Response`, or run side effects without altering the flow.

## Hook Order

```
Incoming Request
      |
      v
  onRequest -------> Auth checks, request logging, header injection
      |
  preParsing ------> Modify request before body is read
      |
  [Body Parsing] --- JSON, form-data, text (automatic)
      |
  preValidation ---> Transform data before schema validation
      |
  [Schema Validation]
      |
  preHandler ------> Checks that need the validated input, data loading
      |
  [Route Handler]
      |
  preSerialization -> Transform response data before serialization
      |
  onSend ----------> Add/modify response headers (CORS, timing, etc.)
      |
  [Response Sent]
      |
  onResponse ------> Fire-and-forget: logging, metrics, cleanup
      |
  onError ---------- Catches any error thrown during the lifecycle
```

## Authentication

Authenticate in `onRequest`, app-wide or per route. It runs before the body is parsed and validated, so an unauthenticated request is refused with 401 before any schema error can describe your API to it, and before its body is read at all.

```typescript
import { createJWTGuard } from '@celsian/jwt';

const requireAuth = createJWTGuard();

// Per route
app.route({ method: 'POST', url: '/orders', onRequest: [requireAuth], schema: { body: orderSchema }, handler });

// Every route in a scope
await app.register(async (api) => {
  api.addHook('onRequest', requireAuth);
  api.post('/orders', handler);
}, { prefix: '/api' });
```

Authorization that depends on the validated body or on loaded data (ownership, quotas) goes in `preHandler`, after `req.user` is set.

## Hook Reference

### onRequest

Runs immediately when a request is received, before body parsing. This is the earliest point to inspect or reject a request.

```typescript
app.addHook('onRequest', async (req, reply) => {
  // Add a request ID header
  reply.header('x-request-id', crypto.randomUUID());

  // Short-circuit: return a Response to stop the lifecycle
  if (req.headers.get('x-blocked') === 'true') {
    return reply.forbidden('Blocked');
  }
});
```

**Scope:** App-level and route-level.

```typescript
// Route-level onRequest
app.route({
  method: 'GET',
  url: '/admin',
  onRequest: [requireAdmin],
  handler(req, reply) {
    return reply.json({ admin: true });
  },
});
```

### preParsing

Runs after onRequest but before the request body is read and parsed. Use this to modify the raw request or skip body parsing for certain requests.

```typescript
app.addHook('preParsing', async (req, reply) => {
  // Log the content type before parsing
  console.log('Content-Type:', req.headers.get('content-type'));
});
```

**Scope:** App-level only.

### preValidation

Runs after body parsing but before schema validation. Use this to transform or augment the parsed body before it is validated.

```typescript
app.addHook('preValidation', async (req, reply) => {
  // Normalize email to lowercase before validation
  if (req.parsedBody && typeof req.parsedBody === 'object') {
    const body = req.parsedBody as Record<string, unknown>;
    if (typeof body.email === 'string') {
      body.email = body.email.toLowerCase();
    }
  }
});
```

**Scope:** App-level only.

### preHandler

Runs after validation, right before the route handler. Use it for data loading and for checks that need the validated input, such as "may this user edit the record named in the body".

Authentication does not belong here. Validation runs before `preHandler`, so a `preHandler` guard lets an anonymous request with a bad body through to validation, and it gets a 400 that lists your schema's fields instead of a 401. Put the guard in `onRequest`, which runs before the body is read. See [Authentication](#authentication).

```typescript
app.addHook('preHandler', async (req, reply) => {
  // Load user from database after JWT has been verified
  const userId = (req as any).user?.sub;
  if (userId) {
    const user = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
    (req as any).userData = user;
  }
});
```

**Scope:** App-level and route-level.

```typescript
app.route({
  method: 'DELETE',
  url: '/users/:id',
  onRequest: [requireAdmin],   // authentication first, before the body is read
  preHandler: [loadUser],
  handler(req, reply) {
    return reply.status(204).send(null);
  },
});
```

### preSerialization

Runs after the handler returns, before `onSend`. It cannot change the body, which is already built, but headers and cookies it sets on `reply` are applied to the response.

```typescript
app.addHook('preSerialization', async (req, reply) => {
  reply.header('x-served-by', 'api-1');
});
```

**Scope:** App-level and route-level.

### onSend

Runs just before the response is sent to the client. This is the right place to modify response headers. Unlike other hooks, `onSend` does not short-circuit when `reply.sent` is true, and it also runs when an earlier hook (`onRequest`, `preParsing`, `preValidation`, `preHandler`, or a route-miss 404/405 path) short-circuits the request by returning a `Response`. All registered `onSend` hooks always run.

```typescript
app.addHook('onSend', async (req, reply) => {
  // Add Server-Timing header
  reply.header('server-timing', `total;dur=${performance.now()}`);
});
```

This is how `cors()` and `security()` work: because `onSend` runs on early hook returns as well as normal replies, CORS and security headers are guaranteed on 401, 403, 404, 405, and 429 responses too.

`reply.statusCode` holds the status that will be sent, however the response was built: a reply helper, a `Response` the handler returned, an error, or a 404/405.

Headers set on the reply reach the client with any response, including a `Response` the handler built itself. When the reply and that `Response` both set the same header, the `Response` keeps its value: an onSend hook reads `reply.headers` and cannot see the `Response`, so it cannot overwrite a value it never saw. A hook can still replace a value it was shown in `reply.headers`. `Vary` values from both sides are combined, and `Set-Cookie` values are appended.

```typescript
app.addHook('onSend', (req, reply) => {
  // Fills in a default. A route that returns its own Response with a
  // cache-control header keeps that header.
  if (reply.headers['cache-control'] === undefined) reply.header('cache-control', 'no-store');
});
```

An onSend hook that throws fails the request: the handler's response is not sent, because it would go out without the headers the chain was adding (a security or `cache-control` header, for example). The error goes to `setErrorHandler` and `onError` like any other, and the onSend chain runs once more on the error response. If a hook throws again there, that second error is logged (through the app's logger with the request id, or on stderr) and the error response is sent as it is.

**Scope:** App-level and route-level.

### onResponse

Runs once for every request, after the final response is known: a normal response, a thrown error, a 404/405, a timeout, or a hook that returned a response early. `reply.statusCode` is the status that was sent. This is fire-and-forget -- the hook does not block the response, and an exception it throws is logged rather than sent to the client: through the app's logger with the request id, or on stderr when the app has no logger.

```typescript
app.addHook('onResponse', (req, reply) => {
  // Log response metrics (fire-and-forget)
  metrics.recordRequest(req.method, req.url, reply.statusCode);
});
```

**Scope:** App-level only.

### onError

Runs when any error is thrown during the request lifecycle. Multiple onError hooks can be registered; they run in order. Return a `Response` to handle the error, or return nothing to pass it to the next handler.

```typescript
app.addHook('onError', async (error, req, reply) => {
  // Log all errors
  console.error('Request error:', error.message);

  // Handle specific error types
  if (error.message.includes('UNIQUE constraint')) {
    return reply.conflict('Resource already exists');
  }

  // Return nothing to let the default error handler respond
});
```

**Scope:** App-level only.

## Short-Circuiting

Any hook (except onResponse and onError) can stop the request lifecycle by returning a `Response`:

```typescript
app.addHook('onRequest', async (req, reply) => {
  if (!req.headers.get('authorization')) {
    return reply.unauthorized('Missing token');
    // Lifecycle stops here. No parsing, validation, or handler runs.
  }
});
```

A short-circuited response from `onRequest`, `preParsing`, `preValidation`, `preHandler`, or a route-miss hook still runs `onSend` (guaranteeing response-level plugins like `cors()` and `security()` attach their headers to 401, 403, 404, 405, and 429 responses) and `onResponse` (with `reply.statusCode` set to its status).

## Execution Order with Plugins

Hooks from a plugin registered with a `prefix` only apply to routes registered within that plugin. Only a prefix scopes a plugin; `{ encapsulate: true }` does not:

```typescript
async function adminPlugin(app) {
  // This hook only runs for routes inside this plugin
  app.addHook('onRequest', requireAdmin);

  app.get('/admin/dashboard', dashboardHandler);
  app.get('/admin/users', usersHandler);
}

// Public routes -- adminPlugin's onRequest does NOT run here
app.get('/health', healthHandler);

await app.register(adminPlugin, { prefix: '/api' });
```

Hooks from a plugin registered without a prefix apply to every route in the scope it was registered into. `{ encapsulate: false }` says so explicitly:

```typescript
await app.register(cors(), { encapsulate: false });
// CORS onSend hook now runs for ALL routes
```

## Common Patterns

### Request Timing

```typescript
app.addHook('onRequest', async (req, reply) => {
  (req as any).startTime = performance.now();
});

app.addHook('onSend', async (req, reply) => {
  const duration = performance.now() - (req as any).startTime;
  reply.header('x-response-time', `${Math.round(duration)}ms`);
});
```

### Authentication Guard

```typescript
function createAuthGuard(secret: string): HookHandler {
  return async (req, reply) => {
    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    if (!token) return reply.unauthorized();

    try {
      const payload = await verifyToken(token, secret);
      (req as any).user = payload;
    } catch {
      return reply.unauthorized('Invalid token');
    }
  };
}

app.route({
  method: 'GET',
  url: '/me',
  onRequest: [createAuthGuard(process.env.JWT_SECRET!)],
  handler(req, reply) {
    return reply.json({ user: (req as any).user });
  },
});
```

### Rate Limiting Per Route

```typescript
import { rateLimit } from '@celsian/rate-limit';

// Apply rate limiting only to auth routes
async function authRoutes(app) {
  // trustedProxies lists the CIDRs of the proxies you run, so X-Forwarded-For is
  // read only when one of them sent the request. rateLimit() needs it, a
  // keyGenerator or trustProxy, and throws without one. trustProxy: true trusts
  // the header from anyone, so a client that reaches the app directly can
  // rotate it and get a fresh bucket each time.
  // encapsulate: false states app-wide intent explicitly. It is NOT required for
  // the limiter to run: an un-prefixed plugin is app-wide either way.
  await app.register(rateLimit({ max: 5, window: 60_000, trustedProxies: ['10.0.0.0/8'] }), { encapsulate: false });

  app.post('/login', loginHandler);
  app.post('/register', registerHandler);
}

await app.register(authRoutes, { prefix: '/auth' });
```
