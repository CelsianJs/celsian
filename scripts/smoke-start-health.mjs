#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// The standalone registry verifier also checks earlier releases using explicit production settings.
const [template = 'full', mode = 'production'] = process.argv.slice(2);
const env = {
  ...process.env, PORT: '0', JWT_SECRET: randomBytes(32).toString('hex'),
  CSRF_SECRET: randomBytes(32).toString('hex'),
  TRUST_PROXY: 'true', TRUSTED_PROXY_HOPS: '1', CORS_ORIGIN: 'https://starter.example',
};
if (mode === 'unset') delete env.NODE_ENV;
else env.NODE_ENV = mode;
if (mode === 'production') env.HOST = '127.0.0.1';
else delete env.HOST;

const grouped = process.platform !== 'win32';
const child = spawn('npm', ['start'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: grouped });
let output = '';
child.stdout.on('data', chunk => { output += chunk; });
child.stderr.on('data', chunk => { output += chunk; });
const exited = new Promise(resolve => child.once('exit', resolve));
try {
  const deadline = Date.now() + 15000;
  let address;
  while (!(address = /Server running at http:\/\/(\d+\.\d+\.\d+\.\d+):([1-9]\d*)/.exec(output))) {
    if (child.exitCode !== null || child.signalCode || Date.now() >= deadline) {
      throw new Error(`No bound address from ${template} (${mode}): ${output}`);
    }
    await sleep(50);
  }
  assert.equal(address[1], mode === 'unset' ? '0.0.0.0' : '127.0.0.1');
  let path = '/health';
  if (template === 'rest-api') path = '/users';
  if (template === 'rpc-api') path = '/_rpc/math.add?input=' + encodeURIComponent(JSON.stringify({ a: 2, b: 3 }));
  // Linux routes 127/8 locally. A second loopback address distinguishes a wildcard
  // listener from one bound only to 127.0.0.1, without contacting a remote host.
  const probeHost = mode === 'unset' && process.platform === 'linux' ? '127.0.0.2' : '127.0.0.1';
  const res = await fetch('http://' + probeHost + ':' + address[2] + path, {
    headers: { origin: env.CORS_ORIGIN }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), env.CORS_ORIGIN);
  const body = await res.json();
  if (template === 'rest-api') assert.deepEqual(body, []);
  else if (template === 'rpc-api') assert.equal(body.result.result, 5);
  else assert.equal(body.status, 'ok');
} finally {
  function signal(sig) {
    try {
      if (grouped && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  signal('SIGTERM');
  await Promise.race([exited, sleep(2000, undefined, { ref: false })]);
  if (child.exitCode === null && !child.signalCode) signal('SIGKILL');
  await exited;
}
