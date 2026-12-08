// @celsian/adapter-vercel -- Vercel deployment adapter

import type { IncomingMessage, ServerResponse } from "node:http";
import type { CelsianApp } from "@celsian/core";
import { nodeToWebRequest, writeWebResponse } from "@celsian/core";
import {
  runCronJobs,
  selectCronJobs,
  timingSafeEqualDigest,
  unmatchedTriggerWarning,
} from "@celsian/core/internal/platform";

/** Options for {@link createVercelHandler}. */
export interface VercelHandlerOptions {
  /**
   * Trust `x-forwarded-proto` and (when allowlisted via `trustedHosts`)
   * `x-forwarded-host` when constructing the request URL. Default `false` so
   * spoofed forwarding headers cannot poison the request origin unless
   * explicitly opted in.
   */
  trustProxy?: boolean;
  /**
   * Allowlist of hostnames accepted from `x-forwarded-host` when `trustProxy` is `true`.
   * Required to accept `x-forwarded-host`: matching `@celsian/core`, forwarded hosts
   * are ignored unless `trustProxy` is `true` and the host appears in this list.
   */
  trustedHosts?: string[];
}

/** Extract the first comma-separated token from a Node HTTP header value. */
function firstHeaderToken(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  const first = raw.split(",")[0]?.trim();
  return first || undefined;
}

/** True when `host` is a bare authority (`host` or `host:port`) with no path, userinfo, or control chars. */
function isValidAuthority(host: string): boolean {
  if (!host || host.length > 255) return false;
  if (/[\s/\\@?#]/.test(host)) return false;
  for (let i = 0; i < host.length; i++) {
    const code = host.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

/**
 * Create a Vercel Serverless Function handler (Node.js runtime).
 * Converts Node.js IncomingMessage to Web Request, processes via app.handle(),
 * and writes the Web Response back to ServerResponse.
 */
export function createVercelHandler(app: CelsianApp, options: VercelHandlerOptions = {}) {
  const trustProxy = options.trustProxy === true;
  const trustedHosts = options.trustedHosts ? new Set(options.trustedHosts.map((h) => h.toLowerCase())) : null;

  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const forwardedProto = trustProxy ? firstHeaderToken(req.headers["x-forwarded-proto"])?.toLowerCase() : undefined;
      const proto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : "https";

      const rawForwardedHost = trustProxy ? firstHeaderToken(req.headers["x-forwarded-host"]) : undefined;
      const forwardedHost =
        rawForwardedHost !== undefined && trustedHosts?.has(rawForwardedHost.toLowerCase()) === true
          ? rawForwardedHost
          : undefined;
      const host = forwardedHost ?? firstHeaderToken(req.headers.host) ?? "localhost";

      const target = req.url ?? "/";
      if (!isValidAuthority(host) || target.includes("#") || target.includes("\\")) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Bad Request", statusCode: 400, code: "BAD_REQUEST" }));
        return;
      }

      let url: URL;
      try {
        url = new URL(target, `${proto}://${host}`);
      } catch {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Bad Request", statusCode: 400, code: "BAD_REQUEST" }));
        return;
      }

      const webRequest = nodeToWebRequest(req, url);
      if (forwardedHost !== undefined) {
        webRequest.headers.set("host", forwardedHost);
      }
      const response = await app.handle(webRequest);
      await writeWebResponse(res, response);
    } catch (error) {
      console.error("[celsian] Unhandled error in Vercel handler:", error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Internal Server Error", statusCode: 500, code: "INTERNAL_SERVER_ERROR" }));
      }
    }
  };
}

/**
 * Create a Vercel Edge Function handler.
 * Vercel Edge uses Web Standard Request/Response, so this is a direct passthrough.
 */
export function createVercelEdgeHandler(app: CelsianApp) {
  return async (request: Request): Promise<Response> => {
    try {
      return await app.handle(request);
    } catch (error) {
      console.error("[celsian] Unhandled error in Vercel Edge handler:", error);
      return new Response(
        JSON.stringify({ error: "Internal Server Error", statusCode: 500, code: "INTERNAL_SERVER_ERROR" }),
        {
          status: 500,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    }
  };
}

/** Options for {@link createVercelCronHandler}. */
export interface VercelCronOptions {
  /**
   * The cron expression this endpoint is wired to in `vercel.json`. When set,
   * only `app.cron()` jobs registered with the same expression run. Leave it
   * unset to have one endpoint drive every registered job.
   *
   * A `?schedule=` query parameter on the request takes precedence, which is
   * how one deployed handler can serve several `vercel.json` entries.
   *
   * When a schedule is known and no job has it, nothing runs and the response
   * says so (`ran: []`), unless `runAllOnUnmatched` is set.
   */
  schedule?: string;
  /** Run every job when the schedule matches none. Off by default. */
  runAllOnUnmatched?: boolean;
}

/**
 * Create a Vercel Cron Job handler with CRON_SECRET validation.
 *
 * Vercel Cron Jobs call an HTTP endpoint on a schedule, they do not invoke a
 * platform-level scheduled hook the way Cloudflare Cron Triggers do. This
 * handler authenticates the caller and then runs the matching `app.cron()`
 * jobs itself; the router never sees the request unless no job is registered.
 *
 * Job selection mirrors the Cloudflare `scheduled` handler: run the jobs whose
 * schedule matches this invocation. With no schedule known, run every job, since
 * a single endpoint commonly drives all of them. With a schedule no job has, run
 * nothing and warn.
 *
 * Failures return 500 with the failing job names so Vercel marks the invocation
 * as failed and retries per project settings. A silent 200 on a failed job is
 * the same class of bug as the original defect.
 *
 * @example
 * ```ts
 * // api/cron.ts
 * app.cron('cleanup', '0 3 * * *', async () => { await db.deleteExpired(); });
 * export default createVercelCronHandler(app, undefined, { schedule: '0 3 * * *' });
 * // vercel.json: { "crons": [{ "path": "/api/cron", "schedule": "0 3 * * *" }] }
 * ```
 *
 * @param app - CelsianApp instance
 * @param cronSecret - Optional secret override (defaults to process.env.CRON_SECRET)
 * @param options - Optional schedule binding, see {@link VercelCronOptions}
 */
export function createVercelCronHandler(app: CelsianApp, cronSecret?: string, options: VercelCronOptions = {}) {
  return async (request: Request): Promise<Response> => {
    const envSecret = typeof process !== "undefined" ? process.env?.CRON_SECRET : undefined;
    const secret = (cronSecret ?? envSecret ?? "").trim();
    if (!secret) {
      console.error("[celsian] CRON_SECRET not set -- rejecting all cron requests");
      return new Response(
        JSON.stringify({ error: "Service Unavailable", statusCode: 503, code: "SERVICE_UNAVAILABLE" }),
        {
          status: 503,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    }

    const authHeader = request.headers.get("authorization") ?? "";
    const expected = `Bearer ${secret}`;
    // Timing-safe comparison: hash both to normalize length, then compare digests
    if (!(await timingSafeEqualDigest(authHeader, expected))) {
      return new Response(JSON.stringify({ error: "Unauthorized", statusCode: 401, code: "UNAUTHORIZED" }), {
        status: 401,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    const jobs = app.getCronJobs();
    if (jobs.length === 0) {
      // No `app.cron()` jobs to run, so fall through to the router. That is
      // the pre-existing behavior and it is a legitimate setup: plenty of
      // Vercel cron endpoints are plain routes that happen to need the
      // CRON_SECRET check. It is only the DEFAULT that was wrong, and the
      // warning says so rather than leaving the miss silent.
      console.warn(
        "[celsian] Vercel cron endpoint hit but no cron jobs are registered via app.cron(); " +
          "falling through to the router. Register jobs with app.cron(name, schedule, handler) " +
          "for this handler to run them.",
      );
      try {
        return await app.handle(request);
      } catch (error) {
        console.error("[celsian] Unhandled error in Vercel Cron handler:", error);
        return jsonResponse({ error: "Internal Server Error", statusCode: 500, code: "INTERNAL_SERVER_ERROR" }, 500);
      }
    }

    let schedule = options.schedule;
    try {
      const requested = new URL(request.url).searchParams.get("schedule");
      if (requested) schedule = requested;
    } catch {
      // Unparseable URL, fall back to the configured schedule (or all jobs).
    }

    const toRun = selectCronJobs(jobs, schedule, options.runAllOnUnmatched);
    if (toRun.length === 0) {
      console.warn(unmatchedTriggerWarning(schedule ?? "", jobs));
      return jsonResponse({ ran: [], failed: [] }, 200);
    }

    const { ran, failed } = await runCronJobs(toRun);

    if (failed.length > 0) {
      return jsonResponse(
        { error: "Internal Server Error", statusCode: 500, code: "INTERNAL_SERVER_ERROR", ran, failed },
        500,
      );
    }
    return jsonResponse({ ran, failed }, 200);
  };
}

/** Build a JSON response with the adapter's standard content type. */
function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default createVercelHandler;
