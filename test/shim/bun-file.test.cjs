'use strict';
// Bun.file, held to native's answers under BOTH quaude's runtime (tjs + node-shim) and naude's (node).
// test/fixtures/bun-file-probe.cjs ran under native 2.1.337 (darwin-arm64) with the preload oracle on 2026-12-06,
//   cd <dir> && HOME=<dir> BFD=<empty dir> BFD_NATIVE=1 BUN_OPTIONS="--preload <probe>" claude --version
// and NATIVE below is its output verbatim. 2.1.337 reads Bun.file at four sites: Linux IDE detection
// (/proc/<pid>/cmdline, .slice(0, n).arrayBuffer()), the Windows sandbox and a frame reader (an fd's .stream()), and
// the bg pty host's stderr (a Bun.spawn stdio target). The shim had it as a throwing stub, accepted by name, until
// CI's linux-x64-pty debug-log gate caught "IDE process detection failed: Bun.file not yet implemented" (run
// 47721051216); libexec/inspect-claude-bundle.cjs's ACCEPTED_STUBBED_BUN now counts every stub's call sites.
require('../lib/suite-home.cjs').applySuiteHome();
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const helper = require('../lib/node-shim-helper.cjs');

const PROBE = path.join(__dirname, '..', 'fixtures', 'bun-file-probe.cjs');
const NATIVE = [['slice', 'hello'], ['sliceOpen', 'world\n'], ['sliceNeg', ''], ['slicePastEnd', 'hello world\n'],
  ['size', [12, 5, 0]], ['exists', [true, false]], ['bytes', 'Uint8Array'], ['name', 'D/a.txt'],
  ['missing', { code: 'ENOENT', errno: -2, syscall: 'open', msg: "ENOENT: no such file or directory, open 'D/nope'", path: 'D/nope' }],
  ['missingStream', 'no throw'],
  ['missingGetReader', { code: 'ENOENT', errno: -2, syscall: 'open', msg: "ENOENT: no such file or directory, open 'D/nope'" }],
  ['fdStream', ['hello world\n', true, null]],
  // POSIX only (the probe skips these on win32): a spawn target opens O_WRONLY|O_CREAT, no O_TRUNC, 0666 & ~umask
  ['spawnTarget', 'E\nEVIOUS CONTENT LONG\n'], ['spawnTargetNew', ['F\n', true]],
  ['spawnTargetNoDir', { code: 'ENOENT', errno: -2, syscall: 'posix_spawn', msg: "ENOENT: no such file or directory, posix_spawn '/bin/sh'" }],
  ['spawnSyncTarget', [0, 'G\n']]];
const POSIX_ONLY = new Set(['spawnTarget', 'spawnTargetNew', 'spawnTargetNoDir', 'spawnSyncTarget']);
const expected = () => NATIVE.filter(([k]) => process.platform !== 'win32' || !POSIX_ONLY.has(k));
// win32 errnos are libuv's there (-4058 for ENOENT), as node's are: the row's code and syscall still hold.
const comparable = (rows) => (process.platform === 'win32'
  ? JSON.parse(JSON.stringify(rows, (k, v) => (k === 'errno' ? undefined : v)).split('\\\\').join('/')) : rows);

function probe(argvFor) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-file-'));
  try {
    const [cmd, argv] = argvFor(dir);
    const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 60000 });
    const line = (r.stdout || '').trim().split('\n').pop();
    assert.ok(line && line.startsWith('['), `the probe printed no rows: ${r.stdout}${r.stderr}`);
    return JSON.parse(line);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('Bun.file under node (naude) answers every row as native does', () => {
  assert.deepStrictEqual(comparable(probe((dir) => [process.execPath, [PROBE, dir]])), comparable(expected()));
});

test('Bun.file under tjs + node-shim (quaude) answers every row as native does', (t) => {
  if (helper.skipUnlessTjs(t)) return;
  assert.deepStrictEqual(comparable(probe((dir) => helper.engineSpawn(['run', helper.LOADER, PROBE, dir]))), comparable(expected()));
});
