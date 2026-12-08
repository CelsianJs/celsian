// @celsian/core -- the helpers adapter-cloudflare, adapter-vercel and csrf share

import { describe, expect, it } from "vitest";
import type { CronJob } from "../src/cron.js";
import { normalizeCron, selectCronJobs, timingSafeEqualDigest, timingSafeEqualString } from "../src/platform.js";

const job = (name: string, schedule: string) => ({ name, schedule, handler: () => {} }) as unknown as CronJob;
const jobs = [job("nightly", "0 3 * * *"), job("hourly", "0  *  * * *")];

describe("cron selection", () => {
  it("normalizes whitespace", () => {
    expect(normalizeCron("  0   3 * *\t* ")).toBe("0 3 * * *");
  });

  it("selects the jobs with the trigger's schedule", () => {
    expect(selectCronJobs(jobs, "0 * * * *").map((j) => j.name)).toEqual(["hourly"]);
  });

  it("selects nothing for a trigger no job has, or everything when asked", () => {
    expect(selectCronJobs(jobs, "*/5 * * * *")).toEqual([]);
    expect(selectCronJobs(jobs, "*/5 * * * *", true).map((j) => j.name)).toEqual(["nightly", "hourly"]);
  });

  it("selects every job when there is no trigger", () => {
    expect(selectCronJobs(jobs, undefined).map((j) => j.name)).toEqual(["nightly", "hourly"]);
  });
});

describe("constant-time comparison", () => {
  it("compares strings by their bytes", () => {
    expect(timingSafeEqualString("abc", "abc")).toBe(true);
    expect(timingSafeEqualString("abc", "abd")).toBe(false);
    expect(timingSafeEqualString("abc", "abcd")).toBe(false);
    // Same UTF-16 length, different UTF-8 length.
    expect(timingSafeEqualString("é", "e")).toBe(false);
  });

  it("compares digests for secrets of any length", async () => {
    expect(await timingSafeEqualDigest("Bearer s3cret", "Bearer s3cret")).toBe(true);
    expect(await timingSafeEqualDigest("Bearer s3cret", "Bearer s3cre")).toBe(false);
  });
});
