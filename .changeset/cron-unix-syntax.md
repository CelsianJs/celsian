---
"@celsian/core": minor
---

Cron schedules now accept the syntax every unix crontab uses: `7` for Sunday, three-letter day and month names in any case (`MON-FRI`, `jan,jul`), and a stepped range that stops at its end (`1-10/2` is 1, 3, 5, 7, 9, where it used to run to 59). Every value must be a plain integer, so `5abc` is rejected instead of read as 5.

Behaviour change: a range written backwards, such as `5-1`, now throws when the job is registered. It used to match nothing, so the job silently never ran. Write it low to high, or as two ranges (`5-6,0-1`).
