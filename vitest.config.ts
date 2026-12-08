import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

const repoRoot = dirname(fileURLToPath(import.meta.url));

// Resolve workspace `@celsian/*` packages and subpaths directly to source
// so `pnpm test` always tests live source and never fails on missing or stale dist.
// `published-surface.test.ts` is excluded because it explicitly verifies the built
// `package.json#exports` surface in `dist/`.
function workspaceSourcePlugin(): Plugin {
  const staticAliases = new Map<string, string>([
    ["celsian", resolve(repoRoot, "packages/celsian/src/index.ts")],
    ["create-celsian", resolve(repoRoot, "packages/create-celsian/src/scaffold.ts")],
    ["@celsian/core/fetch-representation", resolve(repoRoot, "packages/core/src/fetch-representation.ts")],
    ["@celsian/rpc/client", resolve(repoRoot, "packages/rpc/src/client.ts")],
    ["@celsian/edge-router", resolve(repoRoot, "packages/edge-router/src/router.ts")],
  ]);

  return {
    name: "celsian-workspace-source",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer?.endsWith("published-surface.test.ts")) return null;
      const direct = staticAliases.get(source);
      if (direct) return direct;

      if (source.startsWith("@celsian/core/internal/")) {
        const sub = source.slice("@celsian/core/internal/".length);
        const candidate = resolve(repoRoot, `packages/core/src/${sub}.ts`);
        if (existsSync(candidate)) return candidate;
      }

      if (source.startsWith("@celsian/core/plugins/")) {
        const sub = source.slice("@celsian/core/plugins/".length);
        const candidate = resolve(repoRoot, `packages/core/src/plugins/${sub}.ts`);
        if (existsSync(candidate)) return candidate;
      }

      if (source.startsWith("@celsian/")) {
        const rest = source.slice("@celsian/".length);
        if (!rest.includes("/")) {
          const candidate = resolve(repoRoot, `packages/${rest}/src/index.ts`);
          if (existsSync(candidate)) return candidate;
        }
      }

      return null;
    },
  };
}

export default defineConfig({
  plugins: [workspaceSourcePlugin()],
  test: {
    include: [
      "packages/*/test/**/*.test.ts",
      "examples/*/test/**/*.test.ts",
      // Moved out of docs/ on 2026-07-26: these are internal harnesses, and
      // docs/ is a published path (the site's Docs link points at it).
      "internal/test-real-world/**/*.test.ts",
      "internal/realism-audit/**/*.test.ts",
      "scripts/**/*.test.mjs",
      // Harness self-tests: response contract, false-pass cases and the real
      // fixture servers under a short fixed-count load. No timed numbers.
      "benchmarks/test/**/*.test.ts",
    ],
    globals: true,
    env: {
      NODE_ENV: "development",
    },
    // `expectTypeOf` is a COMPILE-time assertion. Without this block it erases
    // to a no-op at runtime, so a wrong assertion still reports as a passing
    // test. Turning it on makes vitest run tsc over the type-test files and
    // report compiler errors as test failures. `pnpm typecheck` covers the
    // same ground repo-wide; this makes the failures show up in the suite too,
    // attributed to the test that made the bad claim.
    typecheck: {
      enabled: true,
      tsconfig: "./tsconfig.typecheck.vitest.json",
      include: [
        "packages/core/test/type-inference.test.ts",
        "packages/core/test/response-schema.test.ts",
        "packages/rpc/test/procedure.test.ts",
        "packages/rpc/test/type-inference.test.ts",
      ],
    },
    coverage: {
      provider: "v8",
      // Scope the denominator to shipped source. Previously unset, so the
      // default include swept in `examples/` and `benchmarks/`, which diluted
      // the percentage and made the 55% gate meaningless.
      include: ["packages/*/src/**/*.ts"],
      exclude: [
        "packages/*/src/**/*.d.ts",
        "packages/create-celsian/src/templates/**",
        // Vitest 4 counts unexecuted files in coverage totals. These four files
        // are CLI/process entrypoints that tests exercise only by spawning a
        // child Node process, which in-process v8 coverage cannot observe.
        "packages/cli/src/index.ts",
        "packages/create-celsian/src/index.ts",
        "packages/mcp/src/index.ts",
        "packages/cli/src/probe/loader.ts",
      ],
      reporter: ["text", "json-summary"],
    },
  },
});
