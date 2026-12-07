---
"@celsian/core": patch
"@celsian/queue-redis": patch
---

Return an empty list from `listDeadLetters(0)` on both queue backends. Limit positive results to the newest dead letters first.
