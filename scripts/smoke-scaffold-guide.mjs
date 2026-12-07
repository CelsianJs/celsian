// Verify the runnable validate examples in a trusted, installed Node starter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [template] = process.argv.slice(2);
const routes = {
  basic: '/hello/:name',
  full: '/users',
  'rest-api': '/users',
  'rpc-api': '/_rpc/*path',
};
const expectedRoute = routes[template];
assert.ok(expectedRoute, 'expected a Node starter');
const guide = readFileSync('AGENTS.md', 'utf8');
const commands = [...guide.matchAll(/`(npx celsian validate [^`\n]+)`/g)].map(([, command]) => command);

function validateExample(command, expectedStatus) {
  const { status, stdout, stderr, error } = spawnSync(command, {
    // These are shell commands from the scaffold produced by our own build.
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', npm_config_offline: 'true' },
    timeout: 30_000,
  });
  if (error) throw error;
  assert.equal(status, expectedStatus, `${command}\n${stdout}${stderr}`);
  assert.ok(command.endsWith(' --json'), command);
  return JSON.parse(stdout);
}

assert.equal(commands.length, template === 'rest-api' ? 3 : 1, `${template} guide validate examples`);
const [success, invalidBody, missingRoute] = commands;
const valid = validateExample(success, 0);
assert.equal(valid.route.url, expectedRoute);
assert.equal(valid.ok, true);
assert.equal(valid.matched, true);
assert.equal(valid.valid, true);
if (template === 'full' || template === 'rest-api') {
  assert.deepEqual(valid.checked.body, { valid: true, issues: [] });
} else {
  assert.deepEqual(valid.checked, {});
}
if (template === 'rest-api') {
  const rejected = validateExample(invalidBody, 1);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.matched, true);
  assert.equal(rejected.valid, false);
  assert.equal(rejected.route.url, expectedRoute);
  assert.equal(rejected.checked.body.valid, false);
  assert.ok(rejected.checked.body.issues.some(({ path, message }) => path === 'email' && message));
  assert.equal('error' in rejected, false);

  const missing = validateExample(missingRoute, 1);
  assert.deepEqual(missing, { ok: false, error: { code: 'NO_ROUTE', message: 'No route matches /missing-route' } });
}
console.log(`OK: ${template} guide validate examples`);
