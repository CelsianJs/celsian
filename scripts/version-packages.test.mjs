// scripts/version-packages.test.mjs -- Verify Changesets 0.x peer-range rewrite and release-plan guard.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkReleasePlan, restoreCorePeerRanges, rewriteCorePeerRanges } from "./version-packages.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

function makeTempWorkspace({ coreVersion = "0.7.0", changesetType = "minor" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "celsian-vp-test-"));
  tempDirs.push(dir);

  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "test-monorepo", private: true }, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n", "utf8");

  mkdirSync(join(dir, ".changeset"), { recursive: true });
  writeFileSync(
    join(dir, ".changeset/config.json"),
    `${JSON.stringify(
      {
        changelog: false,
        commit: false,
        fixed: [["@celsian/core", "@celsian/plugin-a"]],
        linked: [],
        access: "public",
        baseBranch: "main",
        updateInternalDependencies: "patch",
        ignore: [],
        ___experimentalUnsafeOptions_WILL_CHANGE_IN_PATCH: {
          onlyUpdatePeerDependentsWhenOutOfRange: true,
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, ".changeset/test-change.md"),
    `---\n"@celsian/core": ${changesetType}\n---\n\nTest ${changesetType} change.\n`,
    "utf8",
  );

  mkdirSync(join(dir, "packages/core"), { recursive: true });
  writeFileSync(
    join(dir, "packages/core/package.json"),
    `${JSON.stringify({ name: "@celsian/core", version: coreVersion }, null, 2)}\n`,
    "utf8",
  );

  mkdirSync(join(dir, "packages/plugin-a"), { recursive: true });
  writeFileSync(
    join(dir, "packages/plugin-a/package.json"),
    `${JSON.stringify(
      {
        name: "@celsian/plugin-a",
        version: coreVersion,
        peerDependencies: { "@celsian/core": "workspace:^" },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("scripts/version-packages.mjs", () => {
  it("reports zero major bumps on the real repository checkout", () => {
    const plan = checkReleasePlan(root);
    expect(plan.ok).toBe(true);
    expect(plan.majorReleases).toEqual([]);
    for (const rel of plan.releases) {
      expect(rel.type).not.toBe("major");
    }
  });

  it("plans a 0.7.0 -> 0.8.0 minor bump instead of 1.0.0 when peerDependencies use workspace:^", () => {
    const dir = makeTempWorkspace({ coreVersion: "0.7.0", changesetType: "minor" });

    // Point checkReleasePlan at our fixture while using the real repo's changeset CLI binary
    const { coreVersion, tempRange, rewritten } = rewriteCorePeerRanges(dir);
    expect(coreVersion).toBe("0.7.0");
    expect(tempRange).toBe("workspace:>=0.7.0 <1.0.0");
    expect(rewritten).toHaveLength(1);

    execFileSync(join(root, "node_modules/.bin/changeset"), ["version"], { cwd: dir, stdio: "pipe" });
    restoreCorePeerRanges(rewritten);

    const corePkg = JSON.parse(readFileSync(join(dir, "packages/core/package.json"), "utf8"));
    const pluginPkg = JSON.parse(readFileSync(join(dir, "packages/plugin-a/package.json"), "utf8"));
    expect(corePkg.version).toBe("0.8.0");
    expect(pluginPkg.version).toBe("0.8.0");
    expect(pluginPkg.peerDependencies["@celsian/core"]).toBe("workspace:^");
    expect(existsSync(join(dir, ".changeset/test-change.md"))).toBe(false);
  });

  it("fails checkReleasePlan when a changeset requests a major bump", () => {
    const dir = makeTempWorkspace({ coreVersion: "0.7.0", changesetType: "major" });
    // Symlink node_modules so checkReleasePlan finds the changeset binary in dir
    execFileSync("ln", ["-s", join(root, "node_modules"), join(dir, "node_modules")]);

    const plan = checkReleasePlan(dir);
    expect(plan.ok).toBe(false);
    expect(plan.majorReleases.map((r) => `${r.name}:${r.newVersion}`)).toEqual([
      "@celsian/core:1.0.0",
      "@celsian/plugin-a:1.0.0",
    ]);
  });
});
