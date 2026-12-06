// @celsian/mcp -- docs collection and search, without a server

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectDocs, type Doc, findDoc, searchDocs } from "../src/project.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

describe("searchDocs", () => {
  const docs: Doc[] = [
    {
      name: "@celsian/core",
      text: "# @celsian/core\n\nIntro.\n\n## Testing with inject()\n\nUse `payload`, not body.\n\n```ts\n# not a heading inside a fence\n```\n\n## Hooks\n\nonRequest runs first.",
    },
    { name: "AGENTS.md", text: "# Working on app\n\n## Testing\n\ninject payload status" },
  ];

  it("ranks sections that cover more of the query first, and keeps fenced code inside its section", () => {
    const [first, second] = searchDocs(docs, "inject payload");
    expect(first).toMatchObject({ doc: "@celsian/core", heading: "Testing with inject()" });
    expect(first?.text).toContain("# not a heading inside a fence");
    expect(second).toMatchObject({ doc: "AGENTS.md", heading: "Testing" });
  });

  it("prefers a section matching every query word over one repeating a single word", () => {
    const corpus: Doc[] = [
      { name: "a", text: "# A\n\n## Repeats\n\ncookie cookie cookie" },
      { name: "b", text: "# B\n\n## Both\n\ncookie secure" },
    ];
    expect(searchDocs(corpus, "cookie secure")[0]?.heading).toBe("Both");
  });

  it("returns nothing for a query with no usable words, and respects the limit", () => {
    expect(searchDocs(docs, "?")).toEqual([]);
    expect(searchDocs(docs, "inject payload hooks", 1)).toHaveLength(1);
  });

  it("finds a doc by full name, short package name, or AGENTS", () => {
    expect(findDoc(docs, "@celsian/core")?.name).toBe("@celsian/core");
    expect(findDoc(docs, "core")?.name).toBe("@celsian/core");
    expect(findDoc(docs, "agents")?.name).toBe("AGENTS.md");
    expect(findDoc(docs, "rpc")).toBeUndefined();
  });
});

describe("collectDocs", () => {
  let work: string;
  // Created in beforeAll, not at collection time: a filtered run collects this
  // suite without running its hooks, which left empty temp dirs behind.
  beforeAll(() => {
    work = mkdtempSync(join(REPO_ROOT, ".tmp-mcp-docs-"));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it("reads AGENTS.md and the READMEs of installed Celsian packages and their Celsian dependencies", () => {
    writeFileSync(join(work, "AGENTS.md"), "# Working on demo\n");
    writeFileSync(join(work, "package.json"), JSON.stringify({ dependencies: { celsian: "*" } }));
    mkdirSync(join(work, "node_modules"), { recursive: true });
    // The umbrella package, whose own dependencies bring in core and schema.
    symlinkSync(join(REPO_ROOT, "packages/celsian"), join(work, "node_modules/celsian"));

    const names = collectDocs(work).map((d) => d.name);
    expect(names[0]).toBe("AGENTS.md");
    expect(names).toEqual(expect.arrayContaining(["celsian", "@celsian/core", "@celsian/schema", "@celsian/cli"]));
    expect(new Set(names).size).toBe(names.length);
  });
});
