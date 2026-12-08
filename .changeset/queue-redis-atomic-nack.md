---
"@celsian/queue-redis": patch
---

`nack()` releases the delivery and re-queues it in one Lua script. Before, a Redis failure between the release and the re-queue lost the job: it was neither in flight, pending, delayed nor dead-lettered. Now a failed `nack()` leaves the delivery in flight and the reaper redelivers it when its lease expires. `redriveDeadLetter()` and `redriveDeadLetters()` move each entry in one script too, so a failed write leaves the entry dead-lettered instead of dropping it (and `redriveDeadLetters()` no longer reports a Redis failure as an "unparseable" entry).
