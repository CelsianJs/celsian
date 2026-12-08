---
"@celsian/core": patch
"@celsian/ws-redis": patch
"@celsian/queue-redis": patch
---

Failures that cannot reach the client are no longer silent. A throwing `onSend` or `onResponse` hook, `onError` hook or custom error handler is logged through the app's logger with the request id, or on stderr with the request line when the app has no logger. With the default `createApp()` an `onResponse` hook error and an `onSend` hook error used to go to the silent no-op logger and vanish. `@celsian/ws-redis` reports a message from Redis it could not parse or deliver and a rejected fan-out subscription to `onError` (they were ignored), and `@celsian/queue-redis` reports an unparseable entry it deletes while re-driving dead letters or reclaiming an expired lease.
