'use strict';
// tty.isatty(fd) and process.stdin/stdout/stderr's isTTY are node's uv_guess_handle(fd) == UV_TTY (tty_wrap.cc IsTTY),
// through the engine's __tjs_guess_handle (txiki-guess-handle-global.patch). node-shim judged a terminal by fstat's
// S_ISCHR, which /dev/null answers too, so tty.isatty(0) was true with stdin from /dev/null and process.stdin became a
// terminal stream over it (DIFF-ISATTY-DEVNULL; Windows CI 48241385343 judged it where no Windows pair tolerated it).
// Every row hands the same fixture the same stdio under host node and under tjs; the PTY rows are
// test/shim/node-shim-tty.test.cjs's.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { skipUnlessTjs, engineSpawn, runLoader, LOADER, REPO } = require('../lib/node-shim-helper.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-isatty-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const tty = require('node:tty');
const fds = [0, 1, 2, 9, -1, 2147483648, 1.5, '0'];
console.log('@@TTY@@' + JSON.stringify({
  isatty: fds.map((fd) => tty.isatty(fd)),
  stdin: process.stdin.isTTY === true,
  ctor: process.stdin.constructor.name,
  fsReadStream: process.stdin instanceof require('node:fs').ReadStream,
  read: require('node:fs').readFileSync(0, 'utf8'),
}));
`);
const FILE = path.join(root, 'in.txt');
fs.writeFileSync(FILE, 'x');

function answer(cmd, argv, stdin) {
  const fd = stdin === 'pipe' ? 'pipe' : fs.openSync(stdin, 'r');
  try {
    const r = spawnSync(cmd, argv, { stdio: [fd, 'pipe', 'pipe'], input: stdin === 'pipe' ? '' : undefined, encoding: 'utf8', timeout: 60000 });
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('@@TTY@@'));
    if (!line) throw new Error(`no answer (status ${r.status}): ${r.stdout}${r.stderr}`);
    return JSON.parse(line.slice('@@TTY@@'.length));
  } finally { if (fd !== 'pipe') fs.closeSync(fd); }
}

for (const [label, stdin] of [['the null device', os.devNull], ['a pipe', 'pipe'], ['a file', FILE]]) {
  test(`with stdin from ${label}, tty.isatty, process.stdin.isTTY and process.stdin's class answer as host node does`, (t) => {
    if (skipUnlessTjs(t)) return;
    const want = answer(process.execPath, [FX], stdin);
    // the row measures what it says: nothing here is a terminal, so node answers false throughout
    assert.deepStrictEqual(want.isatty, [false, false, false, false, false, false, false, false]);
    assert.strictEqual(want.stdin, false);
    const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
    const got = answer(cmd, argv, stdin);
    // a pipe is node's net.Socket and still the shim's Readable (DIFF-STDIO-CLASS); a file or the null device is
    // node's fs.ReadStream in both (libuv guesses FILE for /dev/null)
    if (stdin === 'pipe') { delete want.ctor; delete want.fsReadStream; delete got.ctor; delete got.fsReadStream; }
    else assert.deepStrictEqual([want.ctor, want.fsReadStream], ['ReadStream', true]);
    assert.deepStrictEqual(got, want);
  });
}

// An engine without __tjs_guess_handle keeps fstat's answer, and logs the one case it cannot tell from a terminal: a
// character device. A pipe, what the build host's stdio is, logs nothing.
test('an engine without __tjs_guess_handle logs a character device it takes for a terminal, and a pipe not at all', (t) => {
  if (skipUnlessTjs(t)) return;
  // A stale engine only ever hosts the build, and no Windows leg builds on a bootstrap engine
  // (scripts/build/engine-api-floor.cjs, __tjs_fs_sync.openFlags), so the fallback is unmeasured there and not judged.
  if (process.platform === 'win32') { t.skip('no Windows leg builds on a stale (bootstrap) engine'); return; }
  const dir = fs.mkdtempSync(path.join(root, 'stale-'));
  const prelude = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'stale-engine-prelude.js'), 'utf8');
  const prog = path.join(dir, 'stale.cjs');
  fs.writeFileSync(prog, `${prelude}
console.log(JSON.stringify([require('tty').isatty(0), require('tty').isatty(1)]));`);
  const log = path.join(dir, 'floor.log');
  const [cmd, argv] = engineSpawn(['run', LOADER, prog]);
  const env = { ...process.env, CLODE_ENGINE_FLOOR_LOG: log };
  const nul = fs.openSync(os.devNull, 'r');
  let r;
  try { r = spawnSync(cmd, argv, { stdio: [nul, 'pipe', 'pipe'], env, encoding: 'utf8', timeout: 60000 }); } finally { fs.closeSync(nul); }
  assert.strictEqual(r.status, 0, String(r.stderr));
  assert.strictEqual(r.stdout.trim().split('\n').pop(), '[true,false]');
  assert.strictEqual(fs.readFileSync(log, 'utf8').split('\n')[0], 'node-shim: this engine has no __tjs_guess_handle '
    + '(it predates txiki-guess-handle-global.patch), so fd 0, a character device, is taken for a terminal without '
    + 'libuv\'s word');
  fs.rmSync(log, { force: true });
  const p = runLoader(prog, [], { env: { CLODE_ENGINE_FLOOR_LOG: log }, input: '' });
  assert.strictEqual(p.status, 0, String(p.stderr));
  assert.strictEqual(p.stdout.trim().split('\n').pop(), '[false,false]');
  assert.ok(!fs.existsSync(log), `a pipe logged: ${fs.existsSync(log) && fs.readFileSync(log, 'utf8')}`);
});
