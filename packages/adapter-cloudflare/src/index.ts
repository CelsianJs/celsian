// @celsian/adapter-cloudflare -- Cloudflare Workers adapter

import type { CelsianApp } from "@celsian/core";
import { CelsianError, setRemoteAddress } from "@celsian/core";
import { runCronJobs, selectCronJobs, unmatchedTriggerWarning } from "@celsian/core/internal/platform";

/**
 * Cloudflare Workers environment bindings (KV, D1, R2, etc.)
 * Users extend this interface for their specific bindings.
 */
export interface CloudflareEnv {
  [key: string]: unknown;
}

/**
 * Cloudflare Workers execution context.
 * Provides waitUntil() for background work after response.
 */
export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/**
 * Cloudflare Cron Trigger controller passed to the `scheduled` handler.
 */
export interface ScheduledController {
  /** The cron expression (from wrangler.toml `triggers.crons`) that fired. */
  cron: string;
  /** Scheduled fire time (ms since epoch). */
  scheduledTime: number;
  noRetry(): void;
}

/**
 * Cloudflare Workers module export format.
 */
export interface CloudflareWorkerExport {
  fetch: (request: Request, env: CloudflareEnv, ctx: ExecutionContext) => Promise<Response>;
  scheduled: (controller: ScheduledController, env: CloudflareEnv, ctx: ExecutionContext) => Promise<void>;
}

/** Options for {@link createCloudflareHandler}. */
export interface CloudflareHandlerOptions {
  /**
   * Run every `app.cron()` job when a Cron Trigger fires with a schedule no job
   * has. Off by default: a `*\/5 * * * *` trigger would otherwise run a daily
   * job every five minutes. Turn it on only when one trigger deliberately
   * drives jobs registered with other schedules.
   */
  runAllCronJobsOnUnmatchedTrigger?: boolean;
}

/**
 * Create a Cloudflare Workers handler.
 * Cloudflare Workers already uses Web Standard APIs (Request/Response),
 * so this adapter mainly passes through env bindings and execution context.
 *
 * The returned object includes a `scheduled` handler that bridges
 * Cloudflare Cron Triggers to `app.cron()` jobs: jobs whose schedule matches
 * the firing trigger's cron expression run. When none matches, nothing runs
 * and a warning names the registered schedules (see
 * {@link CloudflareHandlerOptions.runAllCronJobsOnUnmatchedTrigger}).
 *
 * @example
 * ```ts
 * app.cron("cleanup", "0 3 * * *", async () => { ... });
 * export default createCloudflareHandler(app);
 * // wrangler.toml: [triggers] crons = ["0 3 * * *"]
 * ```
 */
export function createCloudflareHandler(
  app: CelsianApp,
  options: CloudflareHandlerOptions = {},
): CloudflareWorkerExport {
  return {
    async fetch(request: Request, env: CloudflareEnv, ctx: ExecutionContext): Promise<Response> {
      try {
        // Attach Cloudflare env and ctx to request for handler access
        const slots = request as Request & { env?: CloudflareEnv; ctx?: ExecutionContext };
        slots.env = env;
        slots.ctx = ctx;
        // A Worker never sees a socket. Cloudflare's edge sets CF-Connecting-IP
        // to the client address and overwrites any value the client sent, so it
        // is the peer address here, and only here.
        setRemoteAddress(request, request.headers.get("cf-connecting-ip"));
        return await app.handle(request);
      } catch (error) {
        console.error("[celsian] Unhandled error in Cloudflare handler:", error);
        return new Response(
          JSON.stringify({ error: "Internal Server Error", statusCode: 500, code: "INTERNAL_SERVER_ERROR" }),
          {
            status: 500,
            headers: { "content-type": "application/json; charset=utf-8" },
          },
        );
      }
    },

    async scheduled(controller: ScheduledController, _env: CloudflareEnv, _ctx: ExecutionContext): Promise<void> {
      const jobs = app.getCronJobs();
      if (jobs.length === 0) {
        console.warn("[celsian] Cron Trigger fired but no cron jobs are registered via app.cron()");
        return;
      }

      const trigger = controller?.cron || undefined;
      const toRun = selectCronJobs(jobs, trigger, options.runAllCronJobsOnUnmatchedTrigger);
      if (toRun.length === 0) {
        console.warn(unmatchedTriggerWarning(trigger ?? "", jobs));
        return;
      }

      const { failed: failures } = await runCronJobs(toRun);

      // Surface failures so Cloudflare marks the invocation as failed
      if (failures.length > 0) {
        throw new CelsianError(`${failures.length} cron job(s) failed: ${failures.join(", ")}`);
      }
    },
  };
}

export default createCloudflareHandler;
