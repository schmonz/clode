'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const TS = require('../lib/temp-scope.cjs');

const PARENT = { CLODE_TEST_RUN_TMP: '/r', TMPDIR: '/r', TMP: '/r', TEMP: '/r', CLAUDE_CODE_TMPDIR: '/r' };

test('the run-root variable is run-tmp\'s', () => {
  assert.strictEqual(TS.ROOT_ENV, require('../lib/run-tmp.cjs').ROOT_ENV);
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

// A pty child is not a child_process one (ci 48194213645: the theme-picker rows spawned native Claude Code through
// node-pty over the e2e sandbox's constructed env and made /tmp/claude-1001).
test('a node-pty spawn passes the scoped env; the CONTROL without the wrapper does not', () => {
  const seen = [];
  const fake = () => ({ spawn: (file, args, o) => { seen.push(o.env); return {}; } });
  fake().spawn('/bin/sh', [], { env: { PATH: '/p', HOME: '/h' } });
  TS.wrapPty(fake(), PARENT).spawn('/bin/sh', [], { env: { PATH: '/p', HOME: '/h' } });
  assert.strictEqual(seen[0].TMPDIR, undefined, 'CONTROL: unwrapped, the constructed env stays as it is');
  assert.strictEqual(seen[1].CLAUDE_CODE_TMPDIR, '/r');
  const twice = TS.wrapPty(TS.wrapPty(fake(), PARENT), PARENT);
  twice.spawn('/bin/sh', [], { env: { PATH: '/p', HOME: '/h' } });
  assert.strictEqual(seen[2].TMPDIR, '/r');
});

test('installPtyScope wraps a load that resolves to node-pty\'s lib/index.js, and nothing else', () => {
  const mods = { 'node-pty': { spawn() {} }, 'not-pty': { spawn() {} } };
  const files = { 'node-pty': '/h/node_modules/node-pty/lib/index.js', 'not-pty': '/h/node_modules/not-pty/index.js' };
  const M = { _load: (r) => mods[r], _resolveFilename: (r) => files[r] };
  TS.installPtyScope(M, PARENT);
  assert.ok(M._load('node-pty')[Symbol.for('clode.tempScope')]);
  assert.strictEqual(M._load('not-pty')[Symbol.for('clode.tempScope')], undefined);
  assert.ok(TS.isNodePty('C:\\h\\node_modules\\node-pty\\lib\\index.js'));
});

test('installed in this process by the preload: the harness node-pty, however a test loads it, comes back wrapped', { skip: !process.env.CLODE_TEST_RUN_TMP && 'not under test/run.mjs' }, (t) => {
  let pty;
  try { pty = require('../lib/node-shim-tty-helper.cjs').loadPty(); } catch { t.skip('no node-pty in this harness'); return; }
  assert.ok(pty[Symbol.for('clode.tempScope')], 'node-pty\'s spawn is the temp-scoped one');
});
