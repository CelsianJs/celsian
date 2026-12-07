// @celsian/cli -- CLI command tests

import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { devCommand } from "../src/commands/dev.js";
import { generateRoute, generateRpc } from "../src/commands/generate.js";
import { getVersion } from "../src/utils/banner.js";
import { logger } from "../src/utils/logger.js";

const TMP_DIR = join(import.meta.dirname, ".tmp-cli-test");

function linkRpc(): void {
  const scope = join(TMP_DIR, "node_modules/@celsian");
  mkdirSync(scope, { recursive: true });
  symlinkSync(join(import.meta.dirname, "../../rpc"), join(scope, "rpc"), "junction");
}

describe("generateRoute", () => {
  beforeEach(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
  });

  afterEach(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("creates a route file in src/routes/<name>.ts", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("users");
      const filePath = join(TMP_DIR, "src", "routes", "users.ts");
      expect(existsSync(filePath)).toBe(true);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("says how to register the generated route, in the file and on stdout", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      generateRoute("user-profile");
      const content = readFileSync(join(TMP_DIR, "src", "routes", "user-profile.ts"), "utf8");
      const hint = "import userProfileRoutes from './routes/user-profile.js'";
      expect(content).toContain(hint);
      expect(content).toContain("await app.register(userProfileRoutes);");
      expect(log.mock.calls.map((call) => String(call[0])).join("\n")).toContain(hint);
    } finally {
      log.mockRestore();
      process.chdir(originalCwd);
    }
  });

  it("generated route file contains the route name in the handler", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("products");
      const filePath = join(TMP_DIR, "src", "routes", "products.ts");
      const content = readFileSync(filePath, "utf8");
      expect(content).toContain("'/products'");
      expect(content).toContain("productsRoutes");
      expect(content).toContain("PluginFunction");
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("does not overwrite an existing route file", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("items");
      const filePath = join(TMP_DIR, "src", "routes", "items.ts");
      const originalContent = readFileSync(filePath, "utf8");

      // Call again -- refuses (non-zero exit via CliError) and does not overwrite
      expect(() => generateRoute("items")).toThrow(/already exists/);
      const contentAfter = readFileSync(filePath, "utf8");
      expect(contentAfter).toBe(originalContent);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("creates nested directories for the route file", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("admin");
      const routeDir = join(TMP_DIR, "src", "routes");
      expect(existsSync(routeDir)).toBe(true);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("generated route file imports from @celsian/core", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("widgets");
      const filePath = join(TMP_DIR, "src", "routes", "widgets.ts");
      const content = readFileSync(filePath, "utf8");
      expect(content).toContain("@celsian/core");
    } finally {
      process.chdir(originalCwd);
    }
  });

  it.each([
    ["celsian", { celsian: "^0.7.0" }, "celsian"],
    ["@celsian/core", { "@celsian/core": "^0.7.0" }, "@celsian/core"],
    ["both", { celsian: "^0.7.0", "@celsian/core": "^0.7.0" }, "@celsian/core"],
  ])("imports from the Celsian package the project depends on (%s)", (_label, dependencies, expected) => {
    writeFileSync(join(TMP_DIR, "package.json"), JSON.stringify({ dependencies }));
    linkRpc();
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("gadgets");
      generateRpc("ledger");
      for (const name of ["gadgets", "ledger"]) {
        const content = readFileSync(join(TMP_DIR, "src", "routes", `${name}.ts`), "utf8");
        expect(content, name).toContain(`import type { PluginFunction } from '${expected}';`);
      }
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("generated route file includes GET /:name and GET /:name/:id endpoints", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRoute("orders");
      const filePath = join(TMP_DIR, "src", "routes", "orders.ts");
      const content = readFileSync(filePath, "utf8");
      expect(content).toContain("'/orders'");
      expect(content).toContain("'/orders/:id'");
      expect(content).toContain("req.params.id");
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe("generateRpc", () => {
  beforeEach(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
    mkdirSync(TMP_DIR, { recursive: true });
    linkRpc();
  });

  afterEach(() => {
    rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("creates an RPC file in src/routes/<name>.ts (matches scaffold convention)", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRpc("tasks");
      const filePath = join(TMP_DIR, "src", "routes", "tasks.ts");
      expect(existsSync(filePath)).toBe(true);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("generated RPC file contains query and mutation procedures", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRpc("orders");
      const filePath = join(TMP_DIR, "src", "routes", "orders.ts");
      const content = readFileSync(filePath, "utf8");
      expect(content).toContain("procedure");
      expect(content).toContain("query");
      expect(content).toContain("mutation");
      expect(content).toContain("orders");
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("does not overwrite an existing RPC file", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRpc("payments");
      const filePath = join(TMP_DIR, "src", "routes", "payments.ts");
      const originalContent = readFileSync(filePath, "utf8");

      // Call again -- refuses (non-zero exit via CliError) and does not overwrite
      expect(() => generateRpc("payments")).toThrow(/already exists/);
      const contentAfter = readFileSync(filePath, "utf8");
      expect(contentAfter).toBe(originalContent);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("generated RPC file imports from @celsian/rpc", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRpc("analytics");
      const filePath = join(TMP_DIR, "src", "routes", "analytics.ts");
      const content = readFileSync(filePath, "utf8");
      expect(content).toContain("@celsian/rpc");
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("generated RPC file includes list, getById, and create procedures", () => {
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRpc("inventory");
      const filePath = join(TMP_DIR, "src", "routes", "inventory.ts");
      const content = readFileSync(filePath, "utf8");
      expect(content).toContain("list:");
      expect(content).toContain("getById:");
      expect(content).toContain("create:");
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("generated RPC file is a mountable, working starting point (router + RPCHandler + mount)", () => {
    // Regression: the old template exported a bare object with no router()/
    // RPCHandler wiring and no way to reach an endpoint, and destructured `input`
    // without an .input() schema (so input was always undefined).
    const originalCwd = process.cwd();
    process.chdir(TMP_DIR);
    try {
      generateRpc("billing");
      const content = readFileSync(join(TMP_DIR, "src", "routes", "billing.ts"), "utf8");
      // Wired end-to-end, not a dead-end object.
      expect(content).toContain("router({");
      expect(content).toContain("new RPCHandler(billingRouter)");
      expect(content).toContain(".mount(app)");
      // Registerable as a plugin, matching the generateRoute convention.
      expect(content).toContain("PluginFunction");
      expect(content).toContain("export default billingRpc");
      // Points users at .input() instead of silently reading an undefined input.
      expect(content).toContain(".input(");
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe("dev command entry-file guard", () => {
  const DEV_TMP = join(import.meta.dirname, ".tmp-dev-test");

  beforeEach(() => {
    rmSync(DEV_TMP, { recursive: true, force: true });
    mkdirSync(DEV_TMP, { recursive: true });
  });

  afterEach(() => {
    rmSync(DEV_TMP, { recursive: true, force: true });
  });

  it("errors clearly and does not spawn when the entry file is missing", async () => {
    // Regression: dev previously spawned `npx tsx <missing>` and surfaced a raw
    // "Cannot find module" stack trace instead of an actionable message.
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
    const originalCwd = process.cwd();
    process.chdir(DEV_TMP);
    try {
      await expect(devCommand({ entry: "src/index.ts" })).rejects.toMatchObject({
        code: "ENTRY_NOT_FOUND",
        message: expect.stringContaining("Entry file not found"),
      });
      // Must bail BEFORE the "Starting dev server" spawn path.
      expect(infoSpy).not.toHaveBeenCalledWith(expect.stringContaining("Starting dev server"));
    } finally {
      process.chdir(originalCwd);
      infoSpy.mockRestore();
    }
  });

  it("honors a custom --entry path in the guard", async () => {
    const originalCwd = process.cwd();
    process.chdir(DEV_TMP);
    try {
      await expect(devCommand({ entry: "server.ts" })).rejects.toThrow("server.ts");
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe("--version flag", () => {
  it("version matches the published CLI package manifest", () => {
    const packageJson = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
      version: string;
    };

    expect(getVersion()).toBe(packageJson.version);
  });
});
