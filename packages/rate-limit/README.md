# @celsian/rate-limit

**Fixed-window** rate limiter plugin for CelsianJS with a pluggable store.

## Install

```bash
npm install @celsian/rate-limit
```

## Usage

Key on something the client cannot forge. An authenticated user id or API-key id
is the only identifier that is genuinely under your control:

```typescript
import { rateLimit } from '@celsian/rate-limit';

await app.register(rateLimit({
  max: 100,
  window: 60_000,
  keyGenerator: (req) => req.user?.sub ?? 'anonymous',
}));
```

Registration **throws** if you provide neither a `keyGenerator` nor a declared
proxy trust boundary, a limiter that cannot identify clients is a limiter that
does nothing, and it fails closed at startup rather than in production.

## Keying on the client IP

An IP is only trustworthy if you can say which part of `X-Forwarded-For` your
own infrastructure appended. Declare it:

```typescript
await app.register(rateLimit({
  max: 100,
  window: 60_000,
  trustedProxies: ['10.0.0.0/8', '172.16.0.0/12'],
}));
```

The walk starts at the address that opened the connection, `request.ip`:

1. If that peer is **not** one of your proxies, it is the client. Its
   `X-Forwarded-For` is ignored, so a client that reaches the app directly cannot
   name another address, mint a fresh bucket, or burn someone else's.
2. If the peer is one of your proxies, the client IP is the **rightmost
   `X-Forwarded-For` entry that is not one of your proxies**. Everything to the
   left of that is client-supplied and ignored, so rotating a forged prefix
   cannot mint a fresh bucket.

IPv4 and IPv6 CIDR blocks are both supported, as are bare addresses.

If the peer is a proxy and no untrusted entry exists (or the header is absent),
the key is the peer address. When the runtime reports no peer at all, as with
`app.handle()` called directly or an AWS ALB event, the walk starts at the header;
with no header either, such requests share one bucket. An entry that is not an
address at all is client-chosen text, so it is never used as a key.

If the app sets `clientIp`, `request.ip` is already the address that header
names, and the walk starts there.

To key on `request.ip` directly, without declaring proxies to the limiter, pass
it as the key. Behind a proxy, set `clientIp` on the app so it is the client's
address and not the proxy's:

```typescript
const app = createApp({ clientIp: { header: 'fly-client-ip' } });
await app.register(rateLimit({
  max: 100,
  window: 60_000,
  keyGenerator: (req) => req.ip ?? 'anonymous',
}));
```

### One host is one bucket

The key is the **canonical parsed address**, never the raw header text. All of
these are the same host and share a single bucket:

```
1.2.3.4    01.02.03.04    ::ffff:1.2.3.4    [1.2.3.4]    1.2.3.4:1    1.2.3.4:65535
```

Keying on the raw text gave each spelling its own bucket, and because the
`:<port>` suffix is unbounded that was an unlimited quota behind a
one-character mutation. IPv6 is compared fully expanded and lowercased, so
`2001:DB8::1` and `2001:0db8:0000:0000:0000:0000:0000:0001` are one bucket too.

### `trustProxy` (advanced)

`trustProxy: true` with `trustedProxyHops: N` takes the IP N entries from the
right **without verifying that a proxy appended it**.

If a request arrives with **fewer than N entries** it cannot have traversed your
N proxies, so the limiter fails closed and keys it on `request.ip` (the shared
unidentified bucket when that is unknown). It does not fall back to the leftmost
entry: that entry is exactly what
the client supplies, so falling back to it handed the caller its own bucket key
(rotate it for unlimited quota, or set it to a victim's address to burn the
victim's bucket before they ever send a request).

> **Deployment warning.** Failing closed on a short chain does not make this mode
> safe. It is correct only when the hop count is fixed and every request
> genuinely traverses your proxies. A request that reaches the app directly, a
> misrouted health check, a leaked origin address, an internal caller, still
> arrives with the attacker in control of the entry at position N, and rate
> limiting is bypassed. Prefer `trustedProxies` or a `keyGenerator`.

### `X-Real-IP`

Not consulted unless you set `trustXRealIp: true`. It is a single unhopped value
that the client fully controls unless a proxy overwrites it, so as a silent
fallback it let an attacker both bypass their own limit and burn a victim's
bucket by claiming the victim's IP (a targeted lockout, e.g. on `/login`).

## Fixed window, not sliding

A fixed window resets all at once. A client can therefore send `max` requests at
the end of one window and `max` more immediately at the start of the next, 
**up to 2x `max` across a boundary**. Size the window with that in mind.

## Multi-instance deployments

The default in-memory store is per-process, so N instances multiply the
effective limit by N. Use the Redis store, which increments a shared counter
inside a single Lua script (atomic across instances):

```typescript
import Redis from 'ioredis';
import { rateLimit, createRedisRateLimitStore } from '@celsian/rate-limit';

await app.register(rateLimit({
  max: 100,
  window: 60_000,
  store: createRedisRateLimitStore({ client: new Redis(process.env.REDIS_URL!) }),
  keyGenerator: (req) => req.user?.sub ?? 'anonymous',
}));
```

The client is injected rather than imported so this package keeps zero
third-party runtime dependencies. Any client exposing
`eval(script, numKeys, ...args)` works; an `ioredis` instance satisfies it as-is.

## Memory bounds

| Option | Default | Description |
| --- | --- | --- |
| `maxKeys` | `100_000` | Distinct keys the in-memory store holds before evicting. |
| `maxKeyLength` | `256` | Longer keys are stored as a SHA-256 digest of themselves. |

Hashing (rather than collapsing every long key into one shared bucket) keeps
memory bounded **without** merging unrelated clients: a `keyGenerator` that
legitimately returns long keys, a composite tenant+user key or a long token
subject, used to make one user inherit another's count and get a 429 on their
very first request. The digest is cryptographic, so an attacker cannot search
for a value that lands in a chosen victim's bucket.

Eviction prefers expired entries, then the **least-established** live entry
(lowest count, tie-broken by soonest reset). Insertion-order eviction was the
bug: a flood is always the newest traffic, so it evicted the very clients being
throttled and reset their counters. The store warns once when the cap is first
hit, that almost always means the limiter is keyed on an attacker-controlled
value.

## Documentation

See the [main repository](https://github.com/CelsianJs/celsian) for full docs, examples, and API reference.

## License

MIT
