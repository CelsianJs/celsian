# @celsian/edge-router

Internal Cloudflare Workers edge routing layer for CelsianJS deployments (`private: true`, not published to npm).

## Features

- Compiled static, parameterized, and wildcard route matching with FIFO match cache (`MAX_CACHE_SIZE = 100`)
- Backend proxying with path rewrites, custom headers, and SSRF protection (`isInternalUrl`) blocking loopback, RFC 1918 private, link-local / cloud IMDS (`169.254.0.0/16`), CGNAT (`100.64.0.0/10`), multicast, IPv6 private/link-local/unspecified/IPv4-mapped/NAT64 ranges, and `.localhost`/`.local`/`.internal` hostnames
- Fail-closed runtime route management (`GET /__routes`, `POST /__routes`) requiring `env.ROUTER_API_KEY` via constant-time SHA-256 Bearer verification (returns `503` when unconfigured, `401` when unauthorized)
- Configurable CORS handling with `Vary: Origin`, rejected-preflight header suppression, and multi-`Set-Cookie` preservation

## Usage

```ts
import { createEdgeRouter } from "@celsian/edge-router";

export default createEdgeRouter({
  routes: [
    { pattern: "/api/*", methods: ["GET", "POST"], origin: "https://api.example.com" },
  ],
  cors: {
    origin: ["https://app.example.com"],
    credentials: true,
  },
});
```

Set `ROUTER_API_KEY` as a Worker secret to enable authenticated `GET /__routes` and `POST /__routes` administration:

```bash
curl -H "Authorization: Bearer $ROUTER_API_KEY" https://edge.example.com/__routes
```

## Development

```bash
pnpm --filter @celsian/edge-router build
pnpm --filter @celsian/edge-router test
```
