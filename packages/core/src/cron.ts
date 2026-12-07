// @celsian/core, Cron scheduling (5-field unix cron, no deps)

import { CelsianError } from "./errors.js";

/** Definition for a cron job: name, schedule expression, and handler function. */
export interface CronJob {
  name: string;
  schedule: string;
  handler: () => Promise<void> | void;
  /** Not read by the scheduler: every schedule runs in the server's local time. */
  timezone?: string;
}

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  /** Whether the source day-of-month field narrowed the schedule. See {@link isRestrictedDayField}. */
  daysOfMonthRestricted: boolean;
  /** Whether the source day-of-week field narrowed the schedule. See {@link isRestrictedDayField}. */
  daysOfWeekRestricted: boolean;
}

/**
 * Whether a day field restricts the schedule, in the sense unix cron means it.
 *
 * Vixie cron flags a day field as unrestricted when its first character is `*`,
 * so a stepped field still counts as unrestricted even though it narrows the
 * days it matches. That looks arbitrary read cold, but it is the rule every
 * crontab on every unix box is written against, and {@link shouldRun} switches
 * between AND and OR on it.
 */
function isRestrictedDayField(field: string): boolean {
  return !field.startsWith("*");
}

/** Parse a 5-field unix cron expression into sets of matching values per field. */
export function parseCronExpression(expr: string): ParsedCron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new CelsianError(`Invalid cron expression: "${expr}" (expected 5 fields)`);
  }

  // The two day fields are read twice: once for their values, once for whether
  // they restrict the schedule at all.
  const daysOfMonthField = parts[2]!;
  const daysOfWeekField = parts[4]!;

  return {
    minutes: parseField(parts[0]!, MINUTE),
    hours: parseField(parts[1]!, HOUR),
    daysOfMonth: parseField(daysOfMonthField, DAY_OF_MONTH),
    months: parseField(parts[3]!, MONTH),
    daysOfWeek: parseField(daysOfWeekField, DAY_OF_WEEK),
    daysOfMonthRestricted: isRestrictedDayField(daysOfMonthField),
    daysOfWeekRestricted: isRestrictedDayField(daysOfWeekField),
  };
}

/** The values one cron field accepts. */
interface FieldSpec {
  min: number;
  max: number;
  /** Three-letter names, case-insensitive; `names[0]` stands for `min`. */
  names?: readonly string[];
}

const MINUTE: FieldSpec = { min: 0, max: 59 };
const HOUR: FieldSpec = { min: 0, max: 23 };
const DAY_OF_MONTH: FieldSpec = { min: 1, max: 31 };
const MONTH: FieldSpec = {
  min: 1,
  max: 12,
  names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
};
/** 0 and 7 are both Sunday, as in every unix cron. */
const DAY_OF_WEEK: FieldSpec = { min: 0, max: 7, names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] };

/** One value of a field: a decimal integer or, where the field has them, a name. */
function parseValue(raw: string, field: string, spec: FieldSpec): number {
  let n: number | undefined;
  if (/^\d+$/.test(raw)) {
    n = Number(raw);
  } else if (spec.names) {
    const index = spec.names.indexOf(raw.toLowerCase());
    if (index !== -1) n = spec.min + index;
  }
  if (n === undefined) {
    const expected = spec.names ? `an integer or a name such as "${spec.names[1]}"` : "an integer";
    throw new CelsianError(`Invalid cron field: "${field}" (expected ${expected}, got "${raw}")`);
  }
  if (n < spec.min || n > spec.max) {
    throw new CelsianError(`Invalid cron field: "${field}" (value ${n} out of range [${spec.min}, ${spec.max}])`);
  }
  return n;
}

function parseField(field: string, spec: FieldSpec): Set<number> {
  const values = new Set<number>();
  // Day of week 7 is Sunday, stored as 0 so it matches Date#getDay().
  const add = (n: number) => values.add(spec === DAY_OF_WEEK && n === 7 ? 0 : n);

  for (const part of field.split(",")) {
    const pieces = part.split("/");
    if (pieces.length > 2) throw new CelsianError(`Invalid cron field: "${field}" (more than one "/" in "${part}")`);
    const [range = "", stepRaw] = pieces;

    let step = 1;
    if (stepRaw !== undefined) {
      step = /^\d+$/.test(stepRaw) ? Number(stepRaw) : Number.NaN;
      if (!(step > 0)) {
        throw new CelsianError(`Invalid cron field: "${field}" (step must be a positive integer, got "${stepRaw}")`);
      }
    }

    let start: number;
    let end: number;
    if (range === "*") {
      start = spec.min;
      end = spec === DAY_OF_WEEK ? 6 : spec.max;
    } else if (range.includes("-")) {
      const [low = "", high = "", ...extra] = range.split("-");
      if (extra.length > 0) throw new CelsianError(`Invalid cron field: "${field}" (malformed range "${range}")`);
      start = parseValue(low, field, spec);
      end = parseValue(high, field, spec);
      if (start > end) {
        // A reversed range matches nothing, so the job would never run.
        throw new CelsianError(
          `Invalid cron field: "${field}" (range "${range}" runs backwards; write it low-high, or as two ranges)`,
        );
      }
    } else {
      start = parseValue(range, field, spec);
      // `5/15` means from 5 to the end of the field in steps of 15.
      end = stepRaw === undefined ? start : spec.max;
    }

    for (let i = start; i <= end; i += step) add(i);
  }

  return values;
}

/** Check whether a parsed cron expression matches a given date (minute-level). */
export function shouldRun(parsed: ParsedCron, date: Date): boolean {
  const dayOfMonthMatches = parsed.daysOfMonth.has(date.getDate());
  const dayOfWeekMatches = parsed.daysOfWeek.has(date.getDay());

  // The one place unix cron is not a plain conjunction: when BOTH day fields
  // are restricted the job runs on either match, not on both. `0 0 13 * 5` is
  // "the 13th of each month, and every Friday". ANDing the two instead turned
  // a job meant to fire several times a month into one that fires a few times
  // a year, whenever a Friday happened to land on the 13th.
  const dayMatches =
    parsed.daysOfMonthRestricted && parsed.daysOfWeekRestricted
      ? dayOfMonthMatches || dayOfWeekMatches
      : dayOfMonthMatches && dayOfWeekMatches;

  return (
    parsed.minutes.has(date.getMinutes()) &&
    parsed.hours.has(date.getHours()) &&
    parsed.months.has(date.getMonth() + 1) &&
    dayMatches
  );
}

/** A runtime where an in-process interval cannot be relied on to fire cron jobs. */
export interface ServerlessCronRuntime {
  /** Human-readable platform name. */
  platform: string;
  /** The platform-native scheduling mechanism to use instead. */
  alternative: string;
}

/**
 * Detect runtimes where {@link CronScheduler} cannot work.
 *
 * `CronScheduler` is an in-process `setInterval`. That requires a process that
 * stays alive between ticks. On request-scoped serverless runtimes the process
 * is frozen or torn down as soon as a response is returned, so the interval
 * simply never fires again: cron jobs silently do nothing. There is no way to
 * fix that from inside the process, only to schedule externally.
 */
export function detectServerlessCronRuntime(): ServerlessCronRuntime | null {
  const g = globalThis as {
    navigator?: { userAgent?: string };
    Deno?: { env?: { get(key: string): string | undefined } };
    process?: { env?: Record<string, string | undefined> };
  };

  if (g.navigator?.userAgent === "Cloudflare-Workers") {
    return {
      platform: "Cloudflare Workers",
      alternative:
        "a Cron Trigger in wrangler.toml wired to a scheduled() handler (see createScheduledHandler in @celsian/adapter-cloudflare)",
    };
  }

  const denoDeployment = g.Deno?.env?.get?.("DENO_DEPLOYMENT_ID");
  if (denoDeployment) {
    return { platform: "Deno Deploy", alternative: "Deno.cron() or a Deno Deploy scheduled job" };
  }

  const env = g.process?.env;
  if (!env) return null;

  if (env.AWS_LAMBDA_FUNCTION_NAME || env.LAMBDA_TASK_ROOT) {
    return {
      platform: "AWS Lambda",
      alternative: "an EventBridge Scheduler rule invoking the function, routed to your cron handler",
    };
  }
  if (env.VERCEL) {
    return { platform: "Vercel Functions", alternative: "a `crons` entry in vercel.json hitting a cron route" };
  }
  if (env.NETLIFY) {
    return { platform: "Netlify Functions", alternative: "a Netlify scheduled function" };
  }
  if (env.FUNCTION_TARGET || env.K_SERVICE) {
    return { platform: "Google Cloud Functions / Cloud Run", alternative: "a Cloud Scheduler job" };
  }
  return null;
}

/**
 * Scheduler that ticks every second and fires registered jobs on minute boundaries.
 * Zero external dependencies -- uses a simple interval timer.
 *
 * **Node-style long-lived processes only.** See
 * {@link detectServerlessCronRuntime}: on request-scoped serverless runtimes the
 * interval stops firing between invocations, so jobs never run. `start()` warns
 * loudly when it detects such a runtime; compiling cron expressions to
 * platform-native triggers is not something this class does.
 */
export class CronScheduler {
  private jobs: Array<{ job: CronJob; parsed: ParsedCron }> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastMinute = -1;
  // Per-job double-fire guard: absolute epoch minute each job last fired in.
  // Survives scheduler stop/start within the same minute, unlike lastMinute alone.
  private lastFiredEpochMinute = new Map<string, number>();
  private warnedServerless = false;

  add(job: CronJob): void {
    const parsed = parseCronExpression(job.schedule);
    this.jobs.push({ job, parsed });
  }

  start(): void {
    if (this.timer) return;

    this.warnIfServerless();

    // Tick every second, but only fire jobs on minute boundary
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref?.();
  }

  /**
   * Warn once, loudly, when starting on a runtime that cannot keep an interval
   * alive. Uses console.warn deliberately: this must not be swallowed by a noop
   * or JSON-only logger, because the failure mode is completely silent.
   */
  private warnIfServerless(): void {
    if (this.warnedServerless || this.jobs.length === 0) return;
    const runtime = detectServerlessCronRuntime();
    if (!runtime) return;
    this.warnedServerless = true;
    const names = this.jobs.map((j) => j.job.name).join(", ");
    console.warn(
      `[celsian] Cron will NOT run on ${runtime.platform}. app.cron() uses an in-process timer, and this runtime ` +
        `freezes or discards the process between requests, so these jobs will never fire: ${names}. ` +
        `Use ${runtime.alternative} instead, and have it invoke the job handler.`,
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Whether the scheduler timer is currently running. */
  get isRunning(): boolean {
    return this.timer !== null;
  }

  private tick(): void {
    const now = new Date();
    // Absolute epoch minute, unlike hours*60+minutes it never repeats across
    // days, so the guard cannot be fooled at day boundaries.
    const epochMinute = Math.floor(now.getTime() / 60_000);

    // Only fire once per minute
    if (epochMinute === this.lastMinute) return;
    this.lastMinute = epochMinute;

    for (const { job, parsed } of this.jobs) {
      if (shouldRun(parsed, now)) {
        // Per-job dedupe: never fire the same job twice within one minute,
        // even if ticks race or the scheduler restarts mid-minute.
        if (this.lastFiredEpochMinute.get(job.name) === epochMinute) continue;
        this.lastFiredEpochMinute.set(job.name, epochMinute);
        this.fire(job);
      }
    }
  }

  /**
   * Run one job, fire and forget, reporting a failure instead of swallowing it.
   *
   * The handler is called inside a `try`: `Promise.resolve(job.handler())`
   * only catches a REJECTION, because a handler that throws synchronously
   * throws before `Promise.resolve` is ever called. That throw left `tick()`,
   * so the rest of the jobs due in the same minute never ran, and then left
   * the timer callback as an uncaught exception, which under `serve()` shuts
   * the process down with exit code 1.
   */
  private fire(job: CronJob): void {
    const report = (err: unknown) => {
      console.error("[celsian] Cron job error:", err);
    };
    try {
      Promise.resolve(job.handler()).catch(report);
    } catch (err) {
      report(err);
    }
  }

  getJobs(): CronJob[] {
    return this.jobs.map((j) => j.job);
  }
}
