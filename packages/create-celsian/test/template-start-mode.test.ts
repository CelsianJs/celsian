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

function inspect(mode?: string, secret?: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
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
  const result = inspect("development", undefined);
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

it("SECURITY: rate limiting keys on the connection, not on a forged X-Forwarded-For", () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    JWT_SECRET: randomBytes(32).toString("hex"),
    CSRF_SECRET: "cd".repeat(32),
  };
  delete env.CLIENT_IP_HEADER;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { app } from "./src/index.ts";
     const statuses = [];
     for (let i = 0; i < 101; i++) {
       const res = await app.inject({ url: "/health", remoteAddress: "198.51.100.7", headers: { "x-forwarded-for": "203.0.113." + i } });
       statuses.push(res.status);
     }
     console.log(JSON.stringify([statuses.slice(0, 100).every((s) => s === 200), statuses[100]]));`,
    ],
    { cwd: project, env, encoding: "utf8", timeout: 10000 },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toContain("[true,429]");
});
