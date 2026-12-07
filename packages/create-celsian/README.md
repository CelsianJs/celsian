# create-celsian

Scaffold a new [CelsianJS](https://github.com/CelsianJs/celsian) project. No install needed, no external dependencies.

```bash
npm create celsian@latest my-api
cd my-api
npm install
npm run dev
```

Equivalent forms:

```bash
npx create-celsian my-api
npx create-celsian my-api --template rest-api
npx @celsian/cli create my-api --template rest-api
```

## Usage

```
npx create-celsian <name> [--template <id>] [--force]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--template`, `-t <id>` | `full` | Which template to scaffold |
| `--force` | off | Scaffold into an existing non-empty directory |

### Passing flags through `npm create`

`npm create` claims every flag that follows the package name for itself, so a
`--` separator is required. Without it npm eats the flag and passes only its
value through, which the scaffolder refuses rather than guessing at:

```bash
npm create celsian@latest my-api -- --template basic   # correct
npx create-celsian@latest my-api --template basic      # also correct

npm create celsian@latest my-api --template basic      # error: npm ate --template
```

Pass a directory name or a nested path such as `apps/my-api`. To initialize an empty current directory, pass `.`:

```bash
npm create celsian@latest . -- --template basic
npm install
npm run dev
```

The target directory's basename becomes the package name in `package.json` and the README. Use a lowercase basename with no spaces or leading `.` or `_`. A non-empty target requires `--force`, which can overwrite files supplied by the template.

## Templates

| Template | What you get |
|----------|--------------|
| `full` | Auth (JWT), user CRUD, RPC, background tasks, cron, OpenAPI/Swagger, CSRF + CORS + rate limiting, Docker, tests |
| `bun` | Bun-native server with a health route and Bun tests |
| `basic` | One app file with a health route and a params route |
| `rest-api` | REST CRUD with TypeBox request validation |
| `rpc-api` | `@celsian/rpc` procedures under `/_rpc/*` with an exported `AppRouter` type |

The four Node templates include the following files and scripts.

- TypeScript, ESM, strict mode
- `.env` plus a dev script that loads it
- `npm test` (Vitest, driving the app through `app.inject()` with no open port)
- `npm run lint` (`tsc --noEmit`)
- `npm run build` / `npm start`
- `@celsian/cli` as a dev dependency, so `npx celsian routes --json`, `npx celsian openapi` and `npx celsian validate` work offline

Every template, `bun` included, ships an `AGENTS.md` for coding agents: the commands, the project layout, and the framework rules that are easy to get wrong (`inject()` takes `payload`, responses have `status`, how hooks and plugins scope). Its examples are compiled and run against the real packages in this repo's test suite. A one-line `CLAUDE.md` imports it for Claude Code.

The `full` template additionally ships `.env.example`, a multi-stage `Dockerfile`, and a much longer README.

## Scripts in a scaffolded Node project

```bash
npm run dev     # tsx watch mode, loads .env
npm test        # Vitest
npm run lint    # tsc --noEmit
npm run build   # tsc -> dist/
npm start       # run the compiled server with host-provided settings
```

The generated `npm start` command runs `node --require ./start-mode.cjs dist/index.js`. It defaults to production error handling and listens on `0.0.0.0`. Set `HOST` and `PORT` to select the listening address. Only an explicit `NODE_ENV=development` selects development behavior. For local development, `npm run dev` loads the generated `.env` file.

## What the entry file looks like

Every template exports the app and only starts a server when the file is the process entry point, so tests, `celsian routes`, and serverless handlers can import it without binding a port:

```ts
import { pathToFileURL } from 'node:url';
import { createApp, serve } from 'celsian';

export const app = createApp();

app.get('/health', (_req, reply) => reply.json({ status: 'ok' }));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serve(app);
}
```

## Production notes for the `full` template

Unless `NODE_ENV=development` is set explicitly, the full starter checks these settings before serving requests. Startup fails under any condition below.

- `JWT_SECRET` contains a scaffold placeholder or fewer than 32 bytes after trimming whitespace. Generate a random value for each deployment.
- `CSRF_SECRET` is unset or empty. Generate one random value and set it on every instance, so a CSRF token issued by one instance verifies on the others.
- The default proxy-based rate limiter is used without `TRUST_PROXY=true`, which would put every client in a single shared rate-limit bucket. Set `TRUST_PROXY=true` (and `TRUSTED_PROXY_HOPS` if more than one proxy sits in front of the app) so the limiter keys on the real client IP, or replace the `keyGenerator` in `src/plugins/security.ts`.

The starter registers `GET /auth/token` only when `NODE_ENV=development` is set explicitly.

## Requirements

Node.js 20 or newer.

## License

MIT
