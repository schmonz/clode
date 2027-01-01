'use strict';
// forced-win32: spawn-injected: the fake runner handles every invocation, including the failure control.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkLaunch } = require('../../scripts/ci/check-packaged-baude.cjs');

test('packaged BSD smoke isolates the installer, repeats the version and checks logged-out output', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'baude-smoke-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'builder');
  fs.writeFileSync(source, 'test builder');
  const calls = [];
  function run(file, args, options) {
    const { env, cwd } = options;
    assert.deepEqual(Object.keys(env).sort(), ['DISABLE_AUTOUPDATER', 'HOME', 'PATH', 'TMPDIR']);
    assert.equal(env.DISABLE_AUTOUPDATER, '1');
    assert.notEqual(env.HOME, root);
    assert.notEqual(cwd, root);
    if (args[0] === 'install') {
      assert.notEqual(file, source);
      assert.equal(fs.readFileSync(file, 'utf8'), 'test builder');
    } else assert.equal(file, path.join(env.HOME, '.local', 'bin', 'claude'));
    calls.push(args);
    if (args[0] === '-p') return { status: 1, stdout: 'Not logged in · Please run /login\n', stderr: '' };
    return { status: 0, stdout: '2.1.358 (Claude Code)\n', stderr: '' };
  }
  checkLaunch(source, root, run);
  assert.deepEqual(calls, [['install'], ['--version'], ['--version'], ['-p', 'hello']]);
  assert.throws(() => checkLaunch(source, root, (...args) => {
    const result = run(...args);
    if (result.status === 1) result.stderr = 'crashed';
    return result;
  }), /crashed/);
  assert.deepEqual(fs.readdirSync(root), ['builder']);
});
