// create-celsian: AGENTS.md for generated projects
//
// Written for coding agents (and the humans who read the same file). Every
// code block tagged `ts` is compiled against the real packages by
// test/agents-md.test.ts, so an API rename breaks the build here instead of
// silently teaching agents the old spelling.

export type AgentsTemplate = "full" | "basic" | "rest-api" | "rpc-api" | "bun";

const FENCE = "```";

const LAYOUT: Record<AgentsTemplate, string> = {
  basic: `- \`src/index.ts\`: creates and exports \`app\`, registers CORS and security headers, defines the routes.
- \`test/app.test.ts\`: Vitest tests that drive \`app\` with \`app.inject()\`.`,
  "rest-api": `- \`src/index.ts\`: creates and exports \`app\`, defines the \`/users\` routes and their TypeBox schemas.
- \`test/users.test.ts\`: Vitest tests that drive \`app\` with \`app.inject()\`.`,
  "rpc-api": `- \`src/index.ts\`: creates and exports \`app\`, defines \`appRouter\` (the RPC procedures) and mounts it at \`/_rpc/*\`. Exports \`type AppRouter\` for typed clients.
- \`test/rpc.test.ts\`: Vitest tests that call procedures through \`app.inject()\`.`,
  full: `- \`src/index.ts\`: creates and exports \`app\`, registers plugins, routes, tasks and cron jobs.
- \`src/plugins/security.ts\`: CORS, CSRF (double-submit cookie), security headers, rate limiting.
- \`src/plugins/auth.ts\`: JWT plugin and the \`requireAuth\` guard for protected routes.
- \`src/plugins/database.ts\`: in-memory store standing in for a database.
- \`src/routes/*.ts\`: one plugin per route group (health, users, rpc, auth).
- \`src/tasks/*.ts\`: background task and cron job handlers.
- \`test/api.test.ts\`: Vitest tests that drive the app with \`app.inject()\`.`,
  bun: `- \`src/index.js\`: creates and exports \`app\`, and calls \`Bun.serve\` when run directly.
- \`test/app.test.js\`: \`bun:test\` tests that drive \`app\` with \`app.inject()\`.`,
};

const CREATE_USER_CHECK = `POST /users --body '{"name":"Ada","email":"ada@example.com"}'`;
const VALIDATE_EXAMPLE: Record<Exclude<AgentsTemplate, "bun">, string> = {
  basic: "GET /hello/Ada",
  full: CREATE_USER_CHECK,
  "rest-api": CREATE_USER_CHECK,
  "rpc-api": "GET /_rpc/math.add --query 'input=%7B%22a%22%3A2%2C%22b%22%3A3%7D'",
};

function nodeCommands(template: Exclude<AgentsTemplate, "bun">): string {
  return `| Command | What it does |
|---------|--------------|
| \`npm run dev\` | Start with reload, loading \`.env\` |
| \`npm test\` | Run the Vitest suite once |
| \`npm run lint\` | Type-check with \`tsc --noEmit\` |
| \`npm run build\` | Compile to \`dist/\` |
| \`npm start\` | Run the compiled server with settings from the host environment (does not load \`.env\`) |
| \`npx celsian routes --json\` | The route table: method, URL, and which parts each route validates |
| \`npx celsian openapi\` | The OpenAPI 3.1 document, as JSON on stdout |
| \`npx celsian validate ${VALIDATE_EXAMPLE[template]} --json\` | Check a request against its route's schemas without running any handler |
| \`npx celsian generate route <name>\` | Write a starter route plugin to \`src/routes/<name>.ts\` |

Every \`celsian\` command takes \`--help\`. Commands that accept \`--json\` write exactly one JSON document to stdout.

- A passing \`validate\` check exits 0 with \`ok: true\`, \`matched: true\` and \`valid: true\`. A route without request schemas has \`checked: {}\`.
- A matched request that fails a schema check exits 1 with \`ok: false\`, \`matched: true\` and \`valid: false\`. Read \`checked.<part>.issues\` for the list of \`{ path, message }\` objects. The part is \`body\`, \`params\` or \`querystring\`.
- A command failure exits 1 with \`{ "ok": false, "error": { "code": "...", "message": "..." } }\`. For example, \`validate\` uses \`NO_ROUTE\` when it cannot match the request to a route.

Run inspection commands only on trusted projects. They execute the entry and plugin registration with your local permissions and environment. OpenAPI inspection can also run the document handler and request hooks.`;
}

const BUN_COMMANDS = `| Command | What it does |
|---------|--------------|
| \`bun run dev\` | Start with reload |
| \`bun test\` | Run the tests |
| \`bun start\` | Serve without reload |`;

const SPECIFIC: Record<AgentsTemplate, string> = {
  basic: "",
  "rest-api": `
## This template

- Request bodies are validated with TypeBox schemas (\`@sinclair/typebox\`). Add \`schema: { body }\` to a route and the handler only runs for valid input.
- Try \`npx celsian validate POST /users --body '{"name":"Ada"}' --json\` to see a schema rejection for the required \`email\` field. Try \`npx celsian validate GET /missing-route --json\` to see a \`NO_ROUTE\` command failure.
- The \`users\` array in \`src/index.ts\` is an in-memory store. It resets on every restart and is shared by every test in a run.
`,
  "rpc-api": `
## This template

- Procedures live in \`appRouter\`. Add one with \`procedure.input(Type.Object({...})).query(...)\` for reads or \`.mutation(...)\` for writes. \`input\` is typed from the schema.
- Queries are \`GET /_rpc/<namespace>.<procedure>?input=<url-encoded JSON>\`. Mutations are \`POST /_rpc/<namespace>.<procedure>\` with a JSON body. The reply is \`{ "result": ... }\`.
- \`celsian routes\` lists the two \`/_rpc/*path\` routes. The \`validate\` example matches the outer GET route and returns \`checked: {}\`. To exercise a procedure and its input schema, use the \`app.inject()\` calls in \`test/rpc.test.ts\`. Read \`appRouter\` for the procedure list.
`,
  full: `
## This template

- **Auth:** protected routes attach \`onRequest: requireAuth\` from \`src/plugins/auth.ts\`. In development, \`GET /auth/token\` returns a token to send as \`Authorization: Bearer <token>\`. The app refuses to start in production with the placeholder \`JWT_SECRET\`.
- **CSRF:** every POST, PUT, PATCH and DELETE outside \`/_rpc\` needs an \`x-csrf-token\` header equal to the \`_csrf\` cookie that a previous GET set. A 403 on your first POST means the header is missing. Tests show the full flow in \`test/api.test.ts\`.
- **Rate limiting** is on for every route, keyed on \`request.ip\`. Behind a proxy, set \`CLIENT_IP_HEADER\` to the header the proxy overwrites with the client address (\`fly-client-ip\` on Fly.io).
- **OpenAPI:** the served document is at \`/docs/openapi.json\` and Swagger UI at \`/docs\`. Route \`openapi\` metadata documents auth; it never enforces it.
- **Tasks and cron:** \`app.task()\` and \`app.cron()\` are registered in \`src/index.ts\`. \`serve()\` starts the worker and scheduler. Code that runs without \`serve()\` (tests, serverless) must call \`app.startWorker()\` itself, or enqueued tasks never run.
`,
  bun: "",
};

const ROUTE_EXAMPLE = `${FENCE}ts
import { Type } from '@sinclair/typebox';
import { createApp, HttpError } from 'celsian';

export const app = createApp();

const CreateItem = Type.Object({ name: Type.String({ minLength: 1 }) });
const items = new Map<string, { id: string; name: string }>();

// Validated before the handler runs: an invalid body is a 400 with \`issues\`.
app.post('/items', { schema: { body: CreateItem } }, (req, reply) => {
  const item = { id: String(items.size + 1), name: req.parsedBody.name };
  items.set(item.id, item);
  return reply.status(201).json(item);
});

app.get('/items/:id', (req) => {
  const item = items.get(req.params.id);
  if (!item) throw new HttpError(404, 'Item not found');
  return item; // a plain object is sent as JSON with status 200
});
${FENCE}`;

const BUN_ROUTE_EXAMPLE = `${FENCE}js
import { createApp, HttpError } from '@celsian/core';

export const app = createApp();

const items = new Map();

app.post('/items', (req, reply) => {
  const item = { id: String(items.size + 1), name: req.parsedBody.name };
  items.set(item.id, item);
  return reply.status(201).json(item);
});

app.get('/items/:id', (req) => {
  const item = items.get(req.params.id);
  if (!item) throw new HttpError(404, 'Item not found');
  return item; // a plain object is sent as JSON with status 200
});
${FENCE}`;

const TEST_EXAMPLE = `${FENCE}ts
import { expect, it } from 'vitest';
import { app } from './items.js';

it('creates an item', async () => {
  // \`payload\`, not \`body\`: an object is JSON-encoded and content-type is set.
  const res = await app.inject({ method: 'POST', url: '/items', payload: { name: 'Ada' } });
  expect(res.status).toBe(201); // \`status\`, not Fastify's \`statusCode\`
  expect(await res.json()).toEqual({ id: '1', name: 'Ada' });
});
${FENCE}`;

const BUN_TEST_EXAMPLE = `${FENCE}js
import { expect, test } from 'bun:test';
import { app } from '../src/index.js';

test('GET /health', async () => {
  const res = await app.inject({ url: '/health' });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: 'ok' });
});
${FENCE}`;

/**
 * CLAUDE.md for generated projects: Claude Code reads CLAUDE.md, and an
 * `@path` line imports another file, so this keeps a single source of truth.
 */
export const CLAUDE_MD = "@AGENTS.md\n";

/** The AGENTS.md written into a project scaffolded from `template`. */
export function agentsMd(template: AgentsTemplate): string {
  const isBun = template === "bun";
  return `# Working on {{name}}

{{name}} is a [CelsianJS](https://github.com/CelsianJs/celsian) 0.7 API: a TypeScript web framework built on the Web \`Request\`/\`Response\` APIs, with a Fastify-style hook lifecycle and plugins. This file is for coding agents and the people working with them.

## Commands

${isBun ? BUN_COMMANDS : nodeCommands(template)}

## Layout

${LAYOUT[template]}

The app is created and exported from \`src/index.${isBun ? "js" : "ts"}\`, and the server starts only when that file is run directly. Keep it that way: tests${isBun ? "" : " and the `celsian` commands"} import \`app\` and must not bind a port.
${SPECIFIC[template]}
## Writing routes

${isBun ? BUN_ROUTE_EXAMPLE : ROUTE_EXAMPLE}

- Handlers receive \`(req, reply)\`. \`req.params\`, \`req.query\` and \`req.headers\` (a \`Headers\` object: \`req.headers.get('x-id')\`) are always there. The parsed body is \`req.parsedBody\`.
- \`createApp({ bodyLimit, requestTimeout })\` sets the limits. A parsed body over \`bodyLimit\` (1 MB by default) is a 413. Hooks and handler running past \`requestTimeout\` (30 s by default) give a 504. \`0\` turns either off. \`req.signal\` aborts at that timeout and when the client disconnects, so pass it to \`fetch()\` and database calls.
- Return a plain object (JSON, 200), a string (\`text/plain\`), a \`Response\`, or nothing (204). Use \`reply.status(201).json(x)\`, \`reply.header(name, value)\`, \`reply.redirect(url)\`, \`reply.cookie(...)\` when you need more.
- Fail with \`throw new HttpError(status, message)\` or a reply shortcut such as \`reply.notFound()\`, \`reply.badRequest()\`, \`reply.unauthorized()\`. Any other thrown error becomes a 500, and its message is hidden unless \`NODE_ENV\` or \`CELSIAN_ENV\` is \`development\` or \`test\`.
- Schemas go in \`schema: { body, querystring, params, response }\`. TypeBox, Zod and Valibot are detected automatically. A bad request gets a 400 before the handler runs. A response that fails \`schema.response\` becomes a 500 \`RESPONSE_VALIDATION_FAILED\`, logged on the server.
- Group routes in a plugin, \`async (app) => { app.get(...) }\`, and \`await app.register(plugin, { prefix: '/api' })\`. A plugin registered with a \`prefix\` is encapsulated: its hooks and decorations apply only to routes inside that prefix. A plugin registered without a prefix is app-wide: its hooks apply to every route in the scope it was registered into, including routes added later. Only a prefix scopes a plugin; \`{ encapsulate: true }\` does not.
- Hooks run in this order: \`onRequest\`, \`preParsing\`, \`preValidation\`, \`preHandler\`, handler, \`preSerialization\`, \`onSend\`, \`onResponse\`. Thrown errors go to \`onError\`. A hook that returns a \`Response\`, such as \`return reply.unauthorized()\`, ends the request there. Register authentication guards in \`onRequest\` so unauthenticated requests receive 401 before body parsing and schema validation.

## Testing

${isBun ? BUN_TEST_EXAMPLE : TEST_EXAMPLE}

- \`app.inject({ method, url, headers, payload, query, cookies })\` runs the whole lifecycle in-process and returns a standard \`Response\`. No server, no port.
- Read the body with \`await res.json()\` or \`await res.text()\`. Both are async.
- The body option is \`payload:\`. \`body:\` is accepted as another name for it; passing both is an error.
`;
}
