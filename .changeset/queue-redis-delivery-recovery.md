---
"@celsian/queue-redis": patch
---

Keep jobs recoverable when Redis rejects the destination write during lease acquisition, retry, delayed promotion, lease reclamation, dead-lettering, or redrive. The queue writes the destination before removing the source and keeps the ownership check and move in the same Redis script.
