// @celsian/core -- helpers the platform adapters share (internal subpath)
//
// Exported as `@celsian/core/internal/platform` for adapter-cloudflare and
// adapter-vercel. Not part of the public API.

import type { CronJob } from "./cron.js";

/** A cron expression with its whitespace collapsed, for comparing schedules. */
export function normalizeCron(expr: string): string {
  return expr.trim().replace(/\s+/g, " ");
}

/**
 * The `app.cron()` jobs one platform cron invocation should run.
 *
 * With a trigger expression, the jobs registered with that schedule (compared
 * whitespace-insensitively), and none when no job has it: running every job
 * on an unrelated trigger would run a daily job every five minutes. Without a
 * trigger, every job: one endpoint drives them all. `runAllOnUnmatched` keeps
 * the old fallback for setups that wire one trigger to jobs with other schedules.
 */
export function selectCronJobs(
  jobs: readonly CronJob[],
  trigger: string | undefined,
  runAllOnUnmatched = false,
): CronJob[] {
  if (!trigger) return [...jobs];
  const wanted = normalizeCron(trigger);
  const matching = jobs.filter((job) => normalizeCron(job.schedule) === wanted);
  if (matching.length === 0 && runAllOnUnmatched) return [...jobs];
  return matching;
}

/** The message an adapter logs when a trigger selects no job. */
export function unmatchedTriggerWarning(trigger: string, jobs: readonly CronJob[]): string {
  const schedules = [...new Set(jobs.map((job) => normalizeCron(job.schedule)))].join(", ");
  return (
    `[celsian] Cron trigger "${normalizeCron(trigger)}" matches no app.cron() job (registered: ${schedules}); ` +
    "nothing ran. Give the job the trigger's schedule, or add a trigger for the job's."
  );
}

/** Run `jobs` concurrently. A rejected or throwing handler is logged and reported, never rethrown. */
export async function runCronJobs(jobs: readonly CronJob[]): Promise<{ ran: string[]; failed: string[] }> {
  // The async wrapper captures handlers that throw synchronously too.
  const results = await Promise.allSettled(jobs.map(async (job) => job.handler()));
  const ran: string[] = [];
  const failed: string[] = [];
  results.forEach((result, i) => {
    const name = jobs[i]?.name ?? "unknown";
    if (result.status === "rejected") {
      failed.push(name);
      console.error(`[celsian] Cron job "${name}" failed:`, result.reason);
    } else {
      ran.push(name);
    }
  });
  return { ran, failed };
}

/** Constant-time comparison of two byte arrays. Unequal lengths return false at once. */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

const encoder = new TextEncoder();

/** Constant-time comparison of two strings by their UTF-8 bytes. Unequal lengths return false at once. */
export function timingSafeEqualString(a: string, b: string): boolean {
  return timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));
}

/**
 * Constant-time comparison that leaks neither content nor length: both strings
 * are hashed with SHA-256 (Web Crypto, so it runs on Node, edge runtimes and
 * Workers) and the digests compared. For a secret whose length is itself secret.
 */
export async function timingSafeEqualDigest(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(a)),
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(digestA), new Uint8Array(digestB));
}
