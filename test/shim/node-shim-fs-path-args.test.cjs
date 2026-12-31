'use strict';
// Every path-taking fs function checks its path arguments as host node does, in its sync, promises and callback
// forms (libexec/node-shim/modules/fs.cjs's PATH_ARGS, one table). Found 2026-12-06 from one cell of CI's linux
// node-shim-oracle (fs/promises.readdir() answered ENOENT scandir where node throws ERR_INVALID_ARG_TYPE); the
// probe below then found 41 entries answering otherwise, and five sync forms acting on a file named "undefined".
// test/fixtures/fs-path-args-probe.cjs runs under both runtimes; every entry the shim has must answer as node does.
require('../lib/suite-home.cjs').applySuiteHome();
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const helper = require('../lib/node-shim-helper.cjs');

const PROBE = path.join(__dirname, '..', 'fixtures', 'fs-path-args-probe.cjs');
// Functions node has and the shim does not, each a gap of its own (the carve-driven surface gate decides whether
// one matters): listed so that one gained, or one lost, is seen here.
// Empty since 2026-12-07 (txiki-sync-owner-statfs.patch: chownSync, lchownSync, linkSync, statfsSync; chown and
// lchown's callback and promise forms over the engine's async calls).
const SHIM_LACKS = new Set([]);

function run(argvFor) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-path-args-'));
  try {
    const [cmd, argv] = argvFor(dir);
    const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 120000 });
    const line = (r.stdout || '').trim().split('\n').pop();
    assert.ok(line && line.startsWith('{'), `the probe printed nothing: ${r.stdout}${r.stderr}`);
    return JSON.parse(line);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('every path-taking fs function answers an undefined path as node does, and touches nothing', (t) => {
  if (helper.skipUnlessTjs(t)) return;
  const node = run((dir) => [process.execPath, [PROBE, dir]]);
  const shim = run((dir) => helper.engineSpawn(['run', helper.LOADER, PROBE, dir]));
  const diffs = [];
  const lacks = new Set();
  for (const k of Object.keys(node)) {
    if (shim[k] === 'absent' && node[k] !== 'absent') { lacks.add(k.replace(/#\d+$/, '')); continue; }
    if (shim[k] !== node[k]) diffs.push(`${k}: node ${node[k]} | quaude ${shim[k]}`);
  }
  assert.deepStrictEqual(diffs, []);
  assert.deepStrictEqual([...lacks].sort(), [...SHIM_LACKS].sort(),
    'the functions the shim lacks changed: update SHIM_LACKS (and drive the new one)');
  assert.strictEqual(shim.leftBehind, '');
});
