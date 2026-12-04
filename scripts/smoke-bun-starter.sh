#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
node "$root/packages/create-celsian/dist/index.js" starter --template bun
for pkg in schema core adapter-bun; do
  (cd "$root/packages/$pkg" && pnpm pack --pack-destination "$work" >/dev/null)
done
cd starter
# Resolve all framework dependencies from this checkout, including transitive schema.
node --input-type=module <<'JS'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('package.json'));
manifest.overrides = {};
for (const file of readdirSync('..').filter(name => name.endsWith('.tgz'))) {
  const name = '@celsian/' + file.slice('celsian-'.length).replace(/-\d.*$/, '');
  const path = 'file:../' + file;
  if (name in manifest.dependencies) manifest.dependencies[name] = path;
  manifest.overrides[name] = path;
}
writeFileSync('package.json', JSON.stringify(manifest));
JS
bun install
bun test
node "$root/scripts/smoke-start-health.mjs"
