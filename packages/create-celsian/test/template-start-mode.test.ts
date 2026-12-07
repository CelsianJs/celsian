import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { scaffold } from "../src/scaffold.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
let scratch: string;
let project: string;
beforeAll(() => {
  scratch = mkdtempSync(join(root, ".tmp-starter-mode-"));
  project = scaffold(join(scratch, "app"), "full", { log: () => {} }).dir;
  mkdirSync(join(project, "node_modules/@celsian"), { recursive: true });
  symlinkSync(join(root, "packages/celsian"), join(project, "node_modules/celsian"));
  for (const pkg of ["core", "jwt", "rpc", "rate-limit"]) {
    symlinkSync(join(root, "packages", pkg), join(project, "node_modules/@celsian", pkg));
  }
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function inspect(mode?: string, secret?: string, proxy = "true") {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TRUST_PROXY: proxy,
    TRUSTED_PROXY_HOPS: "1",
    CSRF_SECRET: "cd".repeat(32),
  };
  if (mode === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = mode;
  if (secret === undefined) delete env.JWT_SECRET;
  else env.JWT_SECRET = secret;
  // Importing the app registers routes without binding a port or invoking handlers.
  return spawnSync(
    process.execPath,
    [
      "--require",
      "./start-mode.cjs",
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { app } from "./src/index.ts";
     console.log(JSON.stringify([process.env.NODE_ENV, app.getRoutes().some(route => route.url === "/auth/token")]));`,
    ],
    { cwd: project, env, encoding: "utf8", timeout: 10000 },
  );
}

it.each([undefined, "production", "staging", "", "test"])("uses deployment settings for mode %s", (mode) => {
  const result = inspect(mode, randomBytes(32).toString("hex"));
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toContain('["production",false]');
});

it("requires explicit development mode for the demo route", () => {
  const result = inspect("development", undefined, "false");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toContain('["development",true]');
});

it.each([undefined, "", "short", " ".repeat(40), "change-me-to-a-real-secret-at-least-32-chars"])(
  "rejects a missing, weak or example secret on ordinary startup",
  (secret) => {
    const result = inspect(undefined, secret);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("JWT_SECRET must contain at least 32 bytes");
  },
);

it("refuses to start in production without CSRF_SECRET", () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    JWT_SECRET: randomBytes(32).toString("hex"),
    TRUST_PROXY: "true",
    TRUSTED_PROXY_HOPS: "1",
  };
  delete env.CSRF_SECRET;
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", 'import { app } from "./src/index.ts"; await app.ready();'],
    { cwd: project, env, encoding: "utf8", timeout: 10000 },
  );
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("csrf() needs a `secret` in production");
});

it("checks proxy configuration even if the host omits NODE_ENV", () => {
  const result = inspect(undefined, randomBytes(32).toString("hex"), "");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Set TRUST_PROXY=true");
});
