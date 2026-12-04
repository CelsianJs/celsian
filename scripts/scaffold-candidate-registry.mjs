import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

function isFrameworkName(name) {
  return name === 'celsian' || name === 'create-celsian' || name.startsWith('@celsian/');
}

export function packCandidates(root, directory) {
  const candidates = new Map();
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const cwd = join(root, 'packages', entry.name);
    const { name, version, private: isPrivate } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
    if (isPrivate) continue;
    execFileSync('pnpm', ['pack', '--pack-destination', directory], { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
    const filename = name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz';
    const path = join(directory, filename);
    // pnpm resolves workspace ranges in the packed manifest.
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json'], { encoding: 'utf8' }));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version);
    const bytes = readFileSync(path);
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
    candidates.set(name, { manifest, bytes, integrity });
  }
  return candidates;
}

function tarballPath(name) {
  return '/tarballs/' + encodeURIComponent(name) + '.tgz';
}

export async function startRegistry(candidates) {
  const tarballs = new Map(Array.from(candidates, ([name, { bytes }]) => [tarballPath(name), bytes]));
  const server = createServer((req, res) => {
    if (req.method !== 'GET') return res.writeHead(405).end();
    const path = req.url.split('?')[0];
    if (path.startsWith('/tarballs/')) {
      const bytes = tarballs.get(path);
      return bytes ? res.writeHead(200).end(bytes) : res.writeHead(404).end();
    }

    let name;
    try {
      name = decodeURIComponent(path.slice(1));
    } catch {
      return res.writeHead(400).end();
    }
    const candidate = candidates.get(name);
    if (candidate) {
      const { manifest, integrity } = candidate;
      const dist = { integrity, tarball: origin + tarballPath(name) };
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        name,
        'dist-tags': { latest: manifest.version },
        versions: { [manifest.version]: { ...manifest, dist } },
      }));
    }
    // An absent framework package (or its canonical tarball URL) must fail locally.
    if (isFrameworkName(name) || isFrameworkName(name.split('/')[0])) return res.writeHead(404).end();
    res.writeHead(302, { location: 'https://registry.npmjs.org' + req.url }).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, close: () => new Promise(resolve => server.close(resolve)) };
}

export function verifyCandidateLock(candidates, origin, manifest, lock) {
  const direct = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter(isFrameworkName);
  assert.ok(direct.length, 'scaffold declares no Celsian dependency');
  for (const name of direct) {
    assert.ok(lock.packages['node_modules/' + name], 'missing installed candidate ' + name);
  }
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (!location) continue;
    const installedAs = location.split('node_modules/').at(-1);
    const name = entry.name ?? installedAs;
    if (isFrameworkName(installedAs)) assert.equal(name, installedAs, 'wrong package at ' + location);
    if (!isFrameworkName(name)) continue;
    const candidate = candidates.get(name);
    assert.ok(candidate, 'missing packed candidate ' + name);
    assert.equal(entry.version, candidate.manifest.version, 'wrong version for ' + name);
    assert.equal(entry.resolved, origin + tarballPath(name), 'wrong tarball for ' + name);
    assert.equal(entry.integrity, candidate.integrity, 'wrong integrity for ' + name);
  }
}
