// @celsian/core -- docs/errors.md lists every error code the packages emit
//
// The page promises a reference for every `code` a client can receive. This
// collects each code from the source (an explicit `code: "X"`, a class's
// fixed `code = "X"`, the status-to-code map and its fallback, and the reply
// error helpers) and fails if the page does not name it.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** Codes that never reach a client, with the reason. */
const NOT_SENT: Record<string, string> = {
  WIRE_DECODE_ERROR: "@celsian/rpc turns it into a 400 PARSE_ERROR at both call sites",
};

const CODE = "[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*";
const PATTERNS = [
  new RegExp(`\\bcode:\\s*"(${CODE})"`, "g"),
  new RegExp(`\\bcode\\s*=\\s*"(${CODE})"`, "g"),
  new RegExp(`\\b[1-5]\\d\\d:\\s*"(${CODE})"`, "g"),
  new RegExp(`errorResponse\\([^,]+,\\s*\\d{3},\\s*"(${CODE})"`, "g"),
  new RegExp(`codes\\[statusCode\\]\\s*\\?\\?\\s*"(${CODE})"`, "g"),
];

function emittedCodes(): Map<string, string> {
  const found = new Map<string, string>();
  const packages = join(repoRoot, "packages");
  for (const pkg of readdirSync(packages)) {
    const src = join(packages, pkg, "src");
    try {
      statSync(src);
    } catch {
      continue;
    }
    for (const file of sourceFiles(src)) {
      const text = readFileSync(file, "utf8");
      for (const pattern of PATTERNS) {
        for (const match of text.matchAll(pattern)) {
          if (!found.has(match[1])) found.set(match[1], file.slice(repoRoot.length + 1));
        }
      }
    }
  }
  return found;
}

describe("docs/errors.md", () => {
  it("names every error code the source emits", () => {
    const doc = readFileSync(join(repoRoot, "docs/errors.md"), "utf8");
    const codes = emittedCodes();
    // The collector itself must keep working: these come from four different shapes.
    for (const known of ["NOT_FOUND", "VALIDATION_FAILED", "UNKNOWN_ERROR", "GONE", "INVALID_REDIRECT"]) {
      expect(codes.has(known), `collector lost ${known}`).toBe(true);
    }
    const missing = [...codes]
      .filter(([code]) => !(code in NOT_SENT) && !doc.includes(`\`${code}\``))
      .map(([code, file]) => `${code} (${file})`);
    expect(missing).toEqual([]);
  });
});
