#!/usr/bin/env node
// Exercise the npm bundled with Node, including npm 10's peer resolution.
// CI builds the checkout first. Keep the generated package.json and .npmrc
// intact so npm resolves the scaffold's actual ranges against those builds.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { packCandidates, startRegistry, verifyCandidateLock } from './scaffold-candidate-registry.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const createCelsian = join(root, 'packages/create-celsian/dist/index.js');
const templates = ['full', 'basic', 'rest-api', 'rpc-api'];
const install = promisify(execFile);
const npmVersion = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim();
console.log(`Scaffold install smoke: node ${process.version}, npm ${npmVersion}`);

const work = mkdtempSync(join(tmpdir(), 'celsian-scaffold-npm-'));
let registry;
try {
  const candidates = packCandidates(root, work);
  registry = await startRegistry(candidates);
  const userconfig = join(work, 'npmrc');
  writeFileSync(userconfig, '@celsian:registry=' + registry.origin + '\n');
  const env = {
    ...process.env,
    npm_config_userconfig: userconfig,
    npm_config_registry: registry.origin,
    npm_config_cache: join(work, 'cache'),
    npm_config_update_notifier: 'false',
  };
  const failures = [];
  for (const template of templates) {
    const name = 'smoke-' + template;
    const cwd = join(work, name);
    try {
      execFileSync(process.execPath, [createCelsian, name, '--template', template], { cwd: work });
      const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
      await install('npm', ['install', '--no-audit', '--no-fund'], { cwd, env });
      verifyCandidateLock(candidates, registry.origin, manifest, JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8')));
      console.log(`ok   ${template}: npm install and candidate tarball integrity`);
    } catch (error) {
      failures.push(template);
      console.error(`FAIL ${template}: ${error.message}`);
    }
  }
  if (failures.length) throw new Error('Scaffold install failed: ' + failures.join(', '));
} finally {
  await registry?.close();
  rmSync(work, { recursive: true, force: true });
}
