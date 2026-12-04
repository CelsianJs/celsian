import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startRegistry, verifyCandidateLock } from './scaffold-candidate-registry.mjs';

const bytes = Buffer.from('ordinary package fixture');
const version = '1.2.3';
const name = '@celsian/fixture';
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const candidates = new Map([[name, { bytes, integrity, manifest: { name, version } }]]);
let registry;
beforeAll(async () => { registry = await startRegistry(candidates); });
afterAll(async () => { await registry.close(); });

it('advertises only the candidate version and serves the bytes named by its integrity', async () => {
  const metadata = await (await fetch(registry.origin + '/@celsian%2ffixture')).json();
  expect(Object.keys(metadata.versions)).toEqual([version]);
  const { dist } = metadata.versions[version];
  const actual = Buffer.from(await (await fetch(dist.tarball)).arrayBuffer());
  expect(actual).toEqual(bytes);
  expect(dist.integrity).toBe('sha512-' + createHash('sha512').update(actual).digest('base64'));
});

it.each(['/@celsian%2fmissing', '/celsian', '/create-celsian', '/celsian/-/celsian-1.0.0.tgz', '/tarballs/missing.tgz'])(
  'returns a local 404 for missing %s', async path => {
    const res = await fetch(registry.origin + path, { redirect: 'manual' });
    expect(res.status).toBe(404);
    expect(res.headers.has('location')).toBe(false);
  },
);

it('sends third-party package requests to public npm', async () => {
  const res = await fetch(registry.origin + '/@types%2fnode', { redirect: 'manual' });
  expect(res.status).toBe(302);
  expect(res.headers.get('location')).toBe('https://registry.npmjs.org/@types%2fnode');
});

it('requires every declared framework package and checks transitive and direct lock entries', () => {
  const manifest = { dependencies: { [name]: '^1.2.0' } };
  const direct = 'node_modules/' + name;
  const nested = 'node_modules/another/node_modules/' + name;
  const resolved = registry.origin + '/tarballs/' + encodeURIComponent(name) + '.tgz';
  const entry = { resolved, integrity, version };
  const check = packages => verifyCandidateLock(candidates, registry.origin, manifest, { packages });
  expect(() => check({ [direct]: entry })).not.toThrow();
  expect(() => check({})).toThrow(/missing installed candidate/);
  expect(() => check({ [direct]: entry, 'node_modules/@celsian/missing': entry })).toThrow(/missing packed candidate/);
  for (const [key, value] of Object.entries({ version: '1.2.4', integrity: 'different', resolved: 'https://registry.npmjs.org/fixture.tgz' })) {
    expect(() => check({ [direct]: entry, [nested]: { ...entry, [key]: value } })).toThrow();
  }
});
