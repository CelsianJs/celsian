# Deploy to Vura

Vura runs a CelsianJS app as one scale-to-zero Function, a Cloudflare Worker, with no configuration. Connect the repo, or run `vura-platform deploy`, and every route goes to that one Function.

An always-on web service is the exception. Vura uses one only when the app needs a server that stays up (WebSockets or Server-Sent Events) or when you ask for one. An always-on service is hot compute and needs approval.

## 1. Export the app

Vura bundles the file that exports your app. Export it as `app`, or as the default export:

```typescript
// src/app.ts
import { createApp } from '@celsian/core';

export const app = createApp({ clientIp: { header: 'x-vura-client-ip' } });

app.get('/', (req, reply) => reply.json({ ip: req.ip }));
```

Vura uses the first of these files that exports the app: `src/index`, `src/app`, `src/server`, then `index`, each as `.ts`, `.js` or `.mjs`.

Never call `serve()` in the file Vura imports. A Function answers requests through the exported app, and a server started on import has nothing to listen on. Keep `serve()` in its own file for local runs:

```typescript
// src/server.ts
import { serve } from '@celsian/core';
import { app } from './app.js';

serve(app);
```

If no file exports the app, the build stops and names the files it looked at.

## 2. Client IP

`clientIp: { header: 'x-vura-client-ip' }` makes `request.ip` the caller's real address. The Vura edge sets that header from Cloudflare's verified connecting IP, and deletes any copy the client sent, before the request reaches your app. It also sets `x-forwarded-for` to the same address. `x-vura-client-ip` is the header to configure.

## 3. Cron jobs and tasks

A Function runs only while it answers a request, so Celsian's own cron scheduler and task worker never start there. Vura runs them on its own scheduler instead:

```typescript
app.cron('daily-cleanup', '0 3 * * *', async () => {
  await deleteExpiredSessions();
});

app.task({
  name: 'send-welcome-email',
  handler: async (input: { email: string }) => {
    await sendEmail(input.email);
  },
});

app.post('/signup', async (req, reply) => {
  const body = req.parsedBody as { email: string };
  await app.enqueue('send-welcome-email', { email: body.email });
  return reply.status(202).json({ ok: true });
});
```

- `app.cron()` runs on its schedule, for production deployments.
- `app.task()` runs when the app calls `app.enqueue()`. Vura queues the call and runs the task in the same Function.
- You can also run a job by hand from the dashboard. Runs and their errors show in the task history.

Vura finds jobs when it builds, by reading your source. So the job's name, and a cron job's schedule, must be string literals in the call, as above. A name may use letters, digits, `_`, `-` and `.`. A call it cannot read, such as `app.cron(name, schedule, handler)`, gets a build warning and does not run.

Each run calls the handler once, within the Function's time limits. Celsian's `retries` and `timeout` task options apply only where Celsian's own task worker runs. For long jobs, use an always-on service.

## 4. WebSockets, SSE and always-on services

A Function cannot keep a connection open. If your app uses `app.ws()`, `createSSEStream()`, `createSSEHub()` or a `text/event-stream` response, Vura runs it as an always-on web service instead, started with your `start` script. The build log says why.

You can also ask for an always-on service yourself by declaring services in `vura.json`. See the [Vura services guide](https://vura.io/platform/services/).

An always-on service is hot compute:

- It needs approval. Until the project is approved, the deploy stops with "Hot compute needs approval. Request it here."
- It needs an active paid plan on your Vura team.
- It needs a `start` script. Without one, the build stops and says so.

In the service, `serve()` reads `PORT` and `HOST` from the environment. Do not hard-code a port. Celsian's own cron scheduler and task worker run inside it, as they do anywhere `serve()` runs.

```json
{
  "type": "module",
  "scripts": {
    "build": "tsc",
    "start": "node dist/server.js"
  },
  "dependencies": { "@celsian/core": "^0.8.0" }
}
```

To keep a Function for an app that uses WebSockets or SSE, add `"services": {}` to `vura.json`. Those connections will not work there, and the build says so.

## More than one process

For an API plus a queue worker, declare services in `vura.json`. See the [Vura services guide](https://vura.io/platform/services/).
