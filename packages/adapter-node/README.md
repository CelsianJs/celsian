# @celsian/adapter-node

Node.js deployment adapter for CelsianJS. Provides a `serve()` function for running a `CelsianApp` on `node:http`, plus low-level Node/Web conversion helpers.

## Install

```
npm install @celsian/adapter-node
```

Peer dependency: `@celsian/core`.

## Usage

### Runtime `serve()`

Use `serve()` to start a Node HTTP server from a `CelsianApp` instance directly (useful for custom setups):

```typescript
import { createApp } from '@celsian/core';
import { serve } from '@celsian/adapter-node';

const app = createApp();

app.get('/health', (req, reply) => {
  return reply.json({ status: 'ok' });
});

serve(app, {
  port: 3000,       // default: process.env.PORT || 3000
  host: '0.0.0.0',  // default: '0.0.0.0'
  staticDir: './public',
});
```

Files under `staticDir` are served before the app sees the request. A path that resolves outside `staticDir`, including through a symlink inside it, is not served and falls through to the app's routes. Static `.html` and `.htm` files are served with `cache-control: no-cache` so deployments take effect immediately, while other static assets are served with `cache-control: public, max-age=31536000, immutable`.

The app gets the same request object as with `serve()` from `@celsian/core`: a Web `Request` whose body stream and abort signal are built only if the app uses them. `req.signal` aborts when the client disconnects before the response is written. For an absolute-form target (`GET http://example.com/path`), the target's authority replaces the received `Host`. Responses are written by the same code as core's `serve()`, so fast responses go out in one write and SSE frames go straight to the socket.

This `serve()` is the minimal Node runner. It has no signal handling or graceful drain, no task worker or cron, no WebSocket upgrades, and no socket timeouts of its own (Node's defaults apply). For a production process, use `serve()` from `@celsian/core`, which has all of those.

It returns the listening `http.Server`, so you can shut it down yourself:

```ts
const server = serve(app, { port: 3000 });

process.on('SIGTERM', () => {
  server.close(() => process.exit(0)); // stop accepting, finish in-flight requests
  server.closeIdleConnections();       // drop idle keep-alive sockets now
});
```

### Conversion Helpers

For advanced use, the package also exports low-level helpers:

```typescript
import { nodeToWebRequest, writeWebResponse } from '@celsian/adapter-node';

// Convert a Node IncomingMessage + URL to a Web Standard Request (built eagerly,
// with its body stream and an abort signal; serve() itself builds its request lazily)
const webReq = nodeToWebRequest(req, url);

// Write a Web Standard Response back to a Node ServerResponse
await writeWebResponse(res, webResponse);
```

## API

| Export | Description |
|---|---|
| `default` | Alias of `serve` |
| `serve(app, options?)` | Start a `node:http` server from a `CelsianApp`; returns the `http.Server` |
| `nodeToWebRequest(req, url)` | Convert `IncomingMessage` to Web Standard `Request` |
| `writeWebResponse(res, response)` | Write a Web Standard `Response` to `ServerResponse` |
| `NodeAdapterOptions` | Options for `serve()`: `{ port?, host?, staticDir? }` |

## License

[MIT](../../LICENSE)
