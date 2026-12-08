---
"create-celsian": minor
---

The `full` template keys rate limiting on `request.ip`, the address that opened the connection, with `createApp({ clientIp })` read from a new `CLIENT_IP_HEADER` variable (`fly-client-ip` on Fly.io). It used to require `TRUST_PROXY=true` with a hop count, which trusted `X-Forwarded-For` without checking who sent it, and it refused to boot in production without it. `TRUST_PROXY` and `TRUSTED_PROXY_HOPS` are gone from the template.
