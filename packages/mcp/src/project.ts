// @celsian/mcp -- Talking to a Celsian project: the CLI's JSON commands and its docs

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Outcome of one `celsian <command> --json` run. */
export interface CliResult {
  /** The CLI's exit code: 0 for success, 1 for any failure. */
  exitCode: number;
  /** The single JSON document the CLI printed on stdout. */
  json: Record<string, unknown>;
}

/** Absolute path of the `celsian` bin this package depends on. */
export function cliBinPath(): string {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve("@celsian/cli/package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { bin: Record<string, string> };
  return join(dirname(manifestPath), manifest.bin.celsian as string);
}

/**
 * Run `celsian <args> --json` in `cwd`. The CLI's `--json` contract is the
 * whole interface: one JSON document on stdout, exit code 0 or 1. Anything
 * else (a crash before the CLI could answer) is reported as an Error.
 */
export function runCelsian(args: string[], cwd: string, timeoutMs = 180_000): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cliBinPath(), ...args, "--json"],
      { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } },
      (error, stdout, stderr) => {
        const exitCode = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        try {
          resolve({ exitCode, json: JSON.parse(stdout) as Record<string, unknown> });
        } catch {
          reject(new Error(`celsian ${args[0]} did not print JSON (exit ${exitCode}): ${(stderr || stdout).trim()}`));
        }
      },
    );
  });
}

// ─── Docs ───

/** One document an agent can search or read. */
export interface Doc {
  /** Package name (`@celsian/core`) or project file name (`AGENTS.md`). */
  name: string;
  /** Installed version for a package README. */
  version?: string;
  text: string;
}

const CELSIAN_PACKAGE = /^(celsian|create-celsian|@celsian\/[a-z0-9-]+)$/;

interface Manifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readManifest(path: string): Manifest | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Manifest;
  } catch {
    return null;
  }
}

/**
 * The directory of package `name` as resolved from `fromDir`. Tries
 * `<name>/package.json` first; packages whose exports map hides it are found
 * by resolving the main entry and walking up to their manifest.
 */
function packageDir(name: string, fromDir: string): string | null {
  const require = createRequire(join(fromDir, "noop.js"));
  try {
    return dirname(require.resolve(`${name}/package.json`));
  } catch {
    // fall through
  }
  let entry: string;
  try {
    entry = require.resolve(name);
  } catch {
    return null;
  }
  for (let dir = dirname(entry); dir !== dirname(dir); dir = dirname(dir)) {
    if (readManifest(join(dir, "package.json"))?.name === name) return dir;
  }
  return null;
}

function celsianDeps(manifest: Manifest | null): string[] {
  if (!manifest) return [];
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((n) => CELSIAN_PACKAGE.test(n));
}

/**
 * Every Celsian package README reachable from the project (its own
 * dependencies, then theirs), so the docs match the versions it runs, plus
 * the project's AGENTS.md. Packages this server depends on fill any gap, so
 * there are always core docs to search.
 */
export function collectDocs(cwd: string): Doc[] {
  const docs: Doc[] = [];
  const agents = join(cwd, "AGENTS.md");
  if (existsSync(agents)) docs.push({ name: "AGENTS.md", text: readFileSync(agents, "utf8") });

  const seen = new Set<string>();
  const queue: Array<{ name: string; from: string }> = celsianDeps(readManifest(join(cwd, "package.json"))).map(
    (name) => ({ name, from: cwd }),
  );
  const ownDir = dirname(fileURLToPath(import.meta.url));
  queue.push({ name: "@celsian/cli", from: ownDir });

  while (queue.length > 0) {
    const { name, from } = queue.shift() as { name: string; from: string };
    if (seen.has(name)) continue;
    const dir = packageDir(name, from);
    if (!dir) continue;
    seen.add(name);
    const manifest = readManifest(join(dir, "package.json"));
    const readme = join(dir, "README.md");
    if (existsSync(readme)) docs.push({ name, version: manifest?.version, text: readFileSync(readme, "utf8") });
    for (const dep of celsianDeps(manifest)) queue.push({ name: dep, from: dir });
  }
  return docs;
}

/** A section of a doc that matched a search. */
export interface DocMatch {
  doc: string;
  heading: string;
  score: number;
  text: string;
}

/** Split markdown at headings, keeping fenced code blocks intact. */
function sections(doc: Doc): Array<{ heading: string; text: string }> {
  const out: Array<{ heading: string; text: string }> = [];
  let heading = doc.name;
  let lines: string[] = [];
  let inFence = false;
  for (const line of doc.text.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    if (!inFence && /^#{1,4} /.test(line)) {
      if (lines.join("").trim() !== "") out.push({ heading, text: lines.join("\n").trim() });
      heading = line.replace(/^#+ /, "");
      lines = [line];
    } else {
      lines.push(line);
    }
  }
  if (lines.join("").trim() !== "") out.push({ heading, text: lines.join("\n").trim() });
  return out;
}

function countOf(haystack: string, needle: string): number {
  let count = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) count++;
  return count;
}

/**
 * Rank doc sections by how often the query's words appear, weighting the
 * heading and the doc name. Deterministic and dependency-free: the corpus is a
 * few hundred sections, so there is nothing to index.
 */
export function searchDocs(docs: Doc[], query: string, limit = 5): DocMatch[] {
  const terms = [...new Set(query.toLowerCase().match(/[a-z0-9@./_-]{2,}/g) ?? [])];
  if (terms.length === 0) return [];
  const matches: DocMatch[] = [];
  for (const doc of docs) {
    const name = doc.name.toLowerCase();
    for (const section of sections(doc)) {
      const body = section.text.toLowerCase();
      const heading = section.heading.toLowerCase();
      let score = 0;
      let matchedTerms = 0;
      for (const term of terms) {
        const inBody = countOf(body, term);
        const inHeading = countOf(heading, term);
        if (inBody + inHeading > 0) matchedTerms++;
        score += inBody + 4 * inHeading + (name.includes(term) ? 2 : 0);
      }
      // Sections that cover more of the query beat ones that repeat one word.
      if (score > 0)
        matches.push({ doc: doc.name, heading: section.heading, score: score * matchedTerms, text: section.text });
    }
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Find a doc by exact name, or by package short name (`core` for `@celsian/core`). */
export function findDoc(docs: Doc[], name: string): Doc | undefined {
  const wanted = name.trim().toLowerCase();
  return (
    docs.find((d) => d.name.toLowerCase() === wanted) ??
    docs.find((d) => d.name.toLowerCase() === `@celsian/${wanted}`) ??
    docs.find((d) => d.name.toLowerCase() === `${wanted.replace(/\.md$/, "")}.md`)
  );
}
