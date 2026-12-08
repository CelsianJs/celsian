# CelsianJS Vercel Adapter

Run CelsianJS apps on Vercel -- both the **Node.js** serverless runtime and the **Edge** runtime.

Part of the [CelsianJS](https://github.com/CelsianJs/celsian) monorepo. See the root README for full framework docs.

## Installation

```bash
npm install @celsian/core @celsian/adapter-vercel
```

## Usage

Node serverless runtime:

```ts
// api/index.ts
import { createApp } from '@celsian/core';
import { createVercelHandler } from '@celsian/adapter-vercel';

const app = createApp();
app.get('/api/hello', (req, reply) => reply.json({ ok: true }));

export default createVercelHandler(app);
```

`createVercelHandler` defaults to `trustProxy: false`, ignoring `x-forwarded-proto` and `x-forwarded-host` unless you explicitly opt in (`createVercelHandler(app, { trustProxy: true, trustedHosts: ['api.example.com'] })`). Malformed `Host` values or request targets with `#` or `\` return `400 BAD_REQUEST`.

Edge runtime (no Node built-ins; bundles cleanly for workerd-style edges):

```ts
import { createVercelEdgeHandler } from '@celsian/adapter-vercel';
export const config = { runtime: 'edge' };
export default createVercelEdgeHandler(app);
```

For scheduled work, `createVercelCronHandler(app, process.env.CRON_SECRET)`
validates Vercel Cron requests (timing-safe) and runs the matching `app.cron()`
jobs. With no `schedule` option or `?schedule=` parameter it runs every job. A
schedule that no job has runs nothing and logs a warning, unless you pass
`{ runAllOnUnmatched: true }`. `app.task()` workers need a durable queue (`@celsian/queue-redis`). See the
root deployment docs.

## License

MIT
