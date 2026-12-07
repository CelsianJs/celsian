---
"@celsian/adapter-cloudflare": minor
"@celsian/adapter-vercel": minor
---

A cron trigger whose schedule no `app.cron()` job has now runs nothing and logs a warning naming the registered schedules. It used to run every job, so a `*/5 * * * *` trigger ran a daily job every five minutes. To keep the old fallback, pass `createCloudflareHandler(app, { runAllCronJobsOnUnmatchedTrigger: true })` or `createVercelCronHandler(app, secret, { runAllOnUnmatched: true })`. A Vercel handler with no `schedule` still runs every job.
