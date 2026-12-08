'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const TS = require('./temp-scope.cjs');

const PARENT = { CLODE_TEST_RUN_TMP: '/r', TMPDIR: '/r', TMP: '/r', TEMP: '/r', CLAUDE_CODE_TMPDIR: '/r' };

test('the run-root variable is run-tmp\'s', () => {
  assert.strictEqual(TS.ROOT_ENV, require('./run-tmp.cjs').ROOT_ENV);
});

test('a constructed env naming no temp dir gets the run\'s (clode-native\'s builder env, ci 48081381926)', () => {
  const env = { PATH: '/usr/bin:/bin', HOME: '/h' };
  assert.deepStrictEqual(TS.scopeEnv(env, PARENT), { ...env, TMPDIR: '/r', TMP: '/r', TEMP: '/r', CLAUDE_CODE_TMPDIR: '/r' });
  assert.deepStrictEqual(env, { PATH: '/usr/bin:/bin', HOME: '/h' }, 'the caller\'s object is not mutated');
});

test('an env that names a temp dir is its own decision: the throwaway-home control keeps CLAUDE_CODE_TMPDIR unset', () => {
  const control = { PATH: '/p', TMPDIR: '/r' };
  assert.strictEqual(TS.scopeEnv(control, PARENT), control);
  const own = { PATH: '/p', TEMP: 'C:\\t' };
  assert.strictEqual(TS.scopeEnv(own, PARENT), own);
  const explicit = { PATH: '/p', CLAUDE_CODE_TMPDIR: '/mine' };
  assert.strictEqual(TS.scopeEnv(explicit, PARENT).CLAUDE_CODE_TMPDIR, '/mine');
});

test('outside a run (no run root) nothing is added', () => {
  const env = { PATH: '/p' };
  assert.strictEqual(TS.scopeEnv(env, { TMPDIR: '/tmp' }), env);
});

test('every spawn form passes the scoped env; the CONTROL without the wrapper does not', () => {
  const seen = [];
  const rec = (name) => function rec(...a) { seen.push([name, a]); };
  const fake = () => Object.fromEntries(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync'].map((n) => [n, rec(n)]));
  const wrapped = TS.installTempScope(fake(), PARENT);
  const env = { PATH: '/p' };
  wrapped.spawn('x', ['a'], { env });
  wrapped.spawnSync('x', { env });
  wrapped.execFile('x', [], { env }, () => {});
  wrapped.execFileSync('x', ['a'], { env });
  wrapped.fork('m.js', [], { env });
  wrapped.exec('x', { env }, () => {});
  wrapped.execSync('x', { env });
  const envOf = ([name, a]) => (name === 'exec' || name === 'execSync' ? a[1] : Array.isArray(a[1]) ? a[2] : a[1]).env;
  assert.strictEqual(seen.length, 7);
  for (const s of seen) assert.strictEqual(envOf(s).TMPDIR, '/r', `${s[0]} got the run's TMPDIR`);
  const plain = fake(); seen.length = 0;
  plain.spawn('x', [], { env });
  assert.strictEqual(envOf(seen[0]).TMPDIR, undefined, 'control: unwrapped, the constructed env reaches the child bare');
});

test('installed in this process by the preload: a real child handed { PATH } sees the run\'s TMPDIR', { skip: !process.env.CLODE_TEST_RUN_TMP && 'not under test/run.mjs' }, () => {
  const r = cp.spawnSync(process.execPath, ['-p', 'process.env.TMPDIR + "|" + process.env.CLAUDE_CODE_TMPDIR'], { env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8' });
  assert.strictEqual(r.stdout.trim(), `${process.env.TMPDIR}|${process.env.CLAUDE_CODE_TMPDIR}`);
});
