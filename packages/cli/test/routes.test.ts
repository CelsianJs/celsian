// @celsian/cli -- `celsian routes` integration tests
// Runs the real TypeScript loader against fixture apps.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routesCommand } from "../src/commands/routes.js";
import { probeApp } from "../src/utils/app-entry.js";

const FIXTURES = join(import.meta.dirname, "fixtures");

// Allow for the loader process to boot on a busy runner.
const SPAWN_TIMEOUT = 120_000;

describe("routes command (integration)", () => {
  let originalCwd: string;
  let logLines: string[];
  let errorLines: string[];

  beforeEach(() => {
    originalCwd = process.cwd();
    logLines = [];
    errorLines = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logLines.push(String(msg));
    });
    vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
      errorLines.push(String(msg));
    });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it(
    "lists routes for an app exported as `export const app` (even when serve() is called)",
    async () => {
      process.chdir(join(FIXTURES, "named-export"));
      await routesCommand();
      const output = logLines.join("\n");
      expect(output).toContain("GET");
      expect(output).toContain("/health");
      expect(output).toContain("/hello/:name");
      expect(output).toContain("POST");
      expect(output).toContain("/items");
      expect(errorLines.join("\n")).toBe("");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "lists routes for an app exported as default",
    async () => {
      process.chdir(join(FIXTURES, "default-export"));
      await routesCommand();
      const output = logLines.join("\n");
      expect(output).toContain("/ping");
      expect(output).toContain("DELETE");
      expect(output).toContain("/items/:id");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "fails with NO_APP_EXPORT when the entry has no app export",
    async () => {
      process.chdir(join(FIXTURES, "no-app"));
      // The project loader should work without npm or a package bin on PATH.
      vi.stubEnv("PATH", "");
      await expect(routesCommand()).rejects.toMatchObject({
        code: "NO_APP_EXPORT",
        message: expect.stringContaining("does not export a CelsianApp"),
      });
    },
    SPAWN_TIMEOUT,
  );

  it("reads a route table larger than the child stdout pipe", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "celsian-cli-routes-"));
    try {
      const entry = join(scratch, "routes.mts");
      const count = 1200;
      writeFileSync(
        entry,
        `
        export const app = {
          getRoutes: () => Array.from({ length: ${count} }, (_, index) => ({
            method: "GET",
            url: "/reports/" + index + "/" + "summary".repeat(32),
            kind: "serverless",
          })),
        };
      `,
      );
      const { routes } = await probeApp(entry, FIXTURES);
      expect(routes).toHaveLength(count);
      expect(routes.at(-1)?.url).toBe(`/reports/${count - 1}/${"summary".repeat(32)}`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("fails with ENTRY_NOT_FOUND when the entry file does not exist", async () => {
    process.chdir(FIXTURES);
    await expect(routesCommand("src/does-not-exist.ts")).rejects.toMatchObject({
      code: "ENTRY_NOT_FOUND",
      message: "Entry file not found: src/does-not-exist.ts",
    });
  });
});
