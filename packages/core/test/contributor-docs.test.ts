// Contributor docs list the packages that exist, and nothing else

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const packages = readdirSync(new URL("packages/", root), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

/** Directory names in the first fenced `packages/` tree of a markdown file. */
function listedPackages(markdown: string): string[] {
  const tree = /```\npackages\/\n([\s\S]*?)```/.exec(markdown)?.[1] ?? "";
  return Array.from(tree.matchAll(/^\s+([\w*-]+)\//gm), (m) => m[1] ?? "");
}

describe("contributor docs", () => {
  it.each(["CONTRIBUTING.md", "CLAUDE.md"])("%s lists exactly the directories under packages/", (file) => {
    const listed = listedPackages(read(file));
    const covered = (name: string) =>
      listed.includes(name) || (name.startsWith("adapter-") && listed.includes("adapter-*"));
    expect(packages.filter((name) => !covered(name))).toEqual([]);
    expect(listed.filter((name) => name !== "adapter-*" && !packages.includes(name))).toEqual([]);
  });

  it("CLAUDE.md describes pnpm typecheck as the script it is", () => {
    const script = JSON.parse(read("package.json")).scripts.typecheck as string;
    expect(script).toContain("tsconfig.typecheck.json");
    expect(read("CLAUDE.md")).not.toMatch(/pnpm typecheck\s+#.*tsc --noEmit/);
  });
});
