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
# Run the documented command. Give its launcher and server a process group
# so either a failed assertion or a successful probe cleans up the whole app.
set -m
HOST=127.0.0.1 PORT=0 bun start >"$work/server.log" 2>&1 &
server_pid=$!
trap 'kill -- -"$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; rm -rf "$work"' EXIT
node --input-type=module - "$work/server.log" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const log = () => readFileSync(process.argv[2], 'utf8');
const address = /^Listening on (http:\/\/127\.0\.0\.1:[1-9]\d*\/)$/gm;
const deadline = Date.now() + 15000;
let match;
while (!(match = address.exec(log()))) {
  if (Date.now() >= deadline) throw new Error('Missing bound address in startup log: ' + log());
  await sleep(100);
}
const response = await fetch(new URL('health', match[1]), { signal: AbortSignal.timeout(5000) });
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { status: 'ok' });
assert.equal([...log().matchAll(new RegExp(address))].length, 1);
JS
