---
"@celsian/queue-redis": patch
---

Keep jobs recoverable when Redis rejects a destination write or source cleanup during lease acquisition, retry, delayed promotion, lease reclamation, dead-lettering, or redrive. Trim reclaimed dead letters in the same move. Tokened nacks verify the exact lease without copying the whole processing list into Lua.
