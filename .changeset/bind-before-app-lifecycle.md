---
"@celsian/core": patch
---

Start the task worker, cron scheduler and shutdown listeners after the HTTP server binds. A failed bind leaves queued work available for retry. Closing the server also removes its abort and process listeners when a shutdown hook fails.
