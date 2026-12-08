// @celsian/cli -- Exercise dev's child and watcher through the command entry point

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const posix = process.platform !== "win32";

function devFixture(files: Record<string, string>, args: string[] = []) {
  const cwd = mkdtempSync(join(import.meta.dirname, ".dev-fixture-"));
  function write(path: string, source: string) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
  }
  for (const [path, source] of Object.entries(files)) write(path, source);
  const child = spawn(process.execPath, ["--import", tsx, entry, "dev", ...args], {
    cwd,
    // Isolate this fixture so a failing implementation cannot leave children
    // behind in the test runner's process group.
    detached: posix,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, npm_config_offline: "true", CELSIAN_TEST_OVERRIDE: "parent" },
  });
  let output = "";
  let closed = false;
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      closed = true;
      resolve({ code, signal });
    });
  });
  return {
    child,
    write,
    output: () => output,
    async waitForOutput(pattern: RegExp) {
      await vi.waitFor(() => expect(output).toMatch(pattern), { timeout: 4000 });
    },
    async exit() {
      await vi.waitFor(() => expect(closed, output).toBe(true), { timeout: 4000 });
      return exit;
    },
    async dispose() {
      try {
        if (!closed && child.pid !== undefined) {
          if (posix) {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
            }
          } else {
            child.kill("SIGKILL");
          }
        }
        await exit;
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  };
}

it.each([0, 23])("returns the child's exit code %i when no src watcher is active", async (code) => {
  const dev = devFixture({ "server.ts": `console.log("fixture finished"); process.exit(${code});` }, [
    "--entry",
    "server.ts",
  ]);
  try {
    expect(await dev.exit()).toEqual({ code, signal: null });
    expect(dev.output()).toContain("fixture finished");
  } finally {
    await dev.dispose();
  }
});

it.skipIf(!posix)(
  "keeps watching after a non-signal child exit, restarts on edit, and exits on SIGTERM while waiting",
  async () => {
    const dev = devFixture({ "src/index.ts": `console.log("CRASHED_ONCE"); process.exit(1);` });
    try {
      await dev.waitForOutput(/CRASHED_ONCE/);
      await dev.waitForOutput(/Waiting for changes/);

      // Editing src/index.ts restarts cleanly even though no child is currently running
      dev.write("src/index.ts", `console.log("RECOVERED_EXIT"); process.exit(0);`);
      await dev.waitForOutput(/RECOVERED_EXIT/);
      await dev.waitForOutput(/Dev server exited\./);

      // Shutting down while waiting (no child running) exits cleanly with signal code
      dev.child.kill("SIGTERM");
      expect(await dev.exit()).toEqual({ code: 143, signal: null });
    } finally {
      await dev.dispose();
    }
  },
);

const longRunningEntry = `
  process.once("SIGTERM", () => {
    console.log("STOP", process.pid);
    setTimeout(() => process.exit(0), 50);
  });
  console.log("READY", process.pid, process.env.PORT, process.env.CELSIAN_TEST_OVERRIDE, process.env.CELSIAN_TEST_FROM_FILE);
  setInterval(() => {}, 1000);
`;

it.skipIf(!posix).each([
  ["SIGINT", 0],
  ["SIGTERM", 143],
] as const)("handles %s without a src watcher and waits for the app to stop", async (signal, code) => {
  const dev = devFixture(
    {
      "server.ts": longRunningEntry,
      ".env.local": "CELSIAN_TEST_OVERRIDE=file\nCELSIAN_TEST_FROM_FILE=loaded\nPORT=9876\n",
    },
    ["--entry", "server.ts", "--env-file", ".env.local", "--port", "0"],
  );
  try {
    await dev.waitForOutput(/READY \d+ 0 parent loaded/);
    dev.child.kill(signal);
    expect(await dev.exit()).toEqual({ code, signal: null });
    expect(dev.output()).toMatch(/STOP \d+/);
  } finally {
    await dev.dispose();
  }
});

it.skipIf(!posix)("waits for the previous app to exit before reloading, then shuts down the replacement", async () => {
  const dev = devFixture({ "src/index.ts": longRunningEntry });
  try {
    await dev.waitForOutput(/READY \d+/);
    const first = dev.output().match(/READY (\d+)/)?.[1];
    dev.write("src/index.ts", `${longRunningEntry}\nconsole.log("RELOADED");\n`);
    await dev.waitForOutput(/RELOADED/);
    const events = Array.from(dev.output().matchAll(/(READY|STOP) (\d+)/g), ([, event, pid]) => [event, pid]);
    expect(events).toEqual([
      ["READY", first],
      ["STOP", first],
      ["READY", expect.not.stringMatching(`^${first}$`)],
    ]);
    dev.child.kill("SIGTERM");
    expect(await dev.exit()).toEqual({ code: 143, signal: null });
    expect(dev.output()).toContain(`STOP ${events[2][1]}`);
  } finally {
    await dev.dispose();
  }
});
