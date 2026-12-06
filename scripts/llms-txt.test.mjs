// site/llms.txt -- the index LLMs read for celsianjs.com
//
// Links point at raw files on main, so a renamed doc or README would leave a
// dead link nobody notices. Every link must resolve to a file in this
// checkout, every guide and published package must be listed, and every
// `celsian` command it names must exist.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../packages/cli/src/cli.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(join(root, 'site/llms.txt'), 'utf8');
const RAW = 'https://raw.githubusercontent.com/CelsianJs/celsian/main/';
const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);

describe('site/llms.txt', () => {
  it('follows the llms.txt shape: H1, summary blockquote, link sections', () => {
    expect(text.startsWith('# CelsianJS\n\n> ')).toBe(true);
    expect(text).toMatch(/^## Docs$/m);
    expect(text).toMatch(/^## Optional$/m);
  });

  it('links only to files that exist in this checkout', () => {
    expect(links.length).toBeGreaterThan(10);
    for (const link of links) {
      expect(link.startsWith(RAW), link).toBe(true);
      expect(existsSync(join(root, link.slice(RAW.length))), link).toBe(true);
    }
  });

  it('lists every guide in docs/ and every published package', () => {
    const linked = new Set(links.map((l) => l.slice(RAW.length)));
    for (const doc of readdirSync(join(root, 'docs'))) {
      if (!doc.endsWith('.md') || doc === 'README.md' || doc === 'deploy-to-vura.md') continue;
      expect(linked.has(`docs/${doc}`), `docs/${doc}`).toBe(true);
    }
    for (const dir of readdirSync(join(root, 'packages'))) {
      const pkg = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'));
      if (pkg.private || dir === 'platform') continue;
      expect(linked.has(`packages/${dir}/README.md`), pkg.name).toBe(true);
    }
  });

  it('names only celsian commands and flags that exist', () => {
    for (const [, command, rest] of text.matchAll(/npx celsian ([a-z]+)([^`]*)/g)) {
      const spec = COMMANDS.find((c) => c.spec.name === command)?.spec;
      expect(spec, command).toBeDefined();
      for (const [, flag] of rest.matchAll(/--([a-z-]+)/g)) {
        expect(spec.flags.some((f) => f.name === flag), `${command} --${flag}`).toBe(true);
      }
    }
  });
});
