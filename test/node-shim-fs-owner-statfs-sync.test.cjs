'use strict';
// fs.chownSync, lchownSync, fchownSync, linkSync and statfsSync (and the callback/promise chown and lchown) answer as
// host node's, on the engine's sync libuv calls (spike/quickjs/patches/txiki-sync-owner-statfs.patch). The shim had
// none of the sync forms, and 2.1.337 calls statfsSync at three Linux sites, one outside any try: a call answered
// "not a function". Each row runs the same fixture under node and under tjs, in a fresh directory of its own with
// relative names, so the error texts (which carry the paths) compare as they stand.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { skipUnlessTjs, engineSpawn, LOADER } = require('./node-shim-helper.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-owner-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const fs = require('node:fs');
const out = {};
const err = (e) => ({ code: e.code, errno: e.errno, syscall: e.syscall, message: e.message, path: e.path, dest: e.dest });
const tryIt = (k, f) => { try { out[k] = f(); if (out[k] === undefined) out[k] = 'ok'; } catch (e) { out[k] = err(e); } };
fs.writeFileSync('a.txt', 'x');
fs.symlinkSync('a.txt', 'l');
const st = fs.statSync('a.txt');
const pick = (s) => ({ ctor: s.constructor.name, keys: Object.keys(s).sort(), type: s.type, bsize: s.bsize, frsize: s.frsize, blocks: s.blocks });
tryIt('statfs', () => pick(fs.statfsSync('.')));
tryIt('statfsBig', () => { const s = fs.statfsSync('.', { bigint: true }); return { types: [typeof s.bsize, typeof s.bavail], blocks: String(s.blocks) }; });
tryIt('statfsMissing', () => fs.statfsSync('nope'));
tryIt('chown', () => fs.chownSync('a.txt', st.uid, st.gid));
tryIt('chownForeign', () => fs.chownSync('a.txt', st.uid, 0xfffe));
tryIt('chownMissing', () => fs.chownSync('nope', st.uid, st.gid));
tryIt('lchown', () => fs.lchownSync('l', st.uid, st.gid));
tryIt('lchownMissing', () => fs.lchownSync('nope', st.uid, st.gid));
tryIt('fchown', () => { const fd = fs.openSync('a.txt', 'r'); try { fs.fchownSync(fd, st.uid, st.gid); } finally { fs.closeSync(fd); } });
tryIt('link', () => { fs.linkSync('a.txt', 'b.txt'); return fs.statSync('a.txt').nlink; });
tryIt('linkExists', () => fs.linkSync('a.txt', 'b.txt'));
tryIt('linkMissing', () => fs.linkSync('nope', 'c.txt'));
(async () => {
  try { await fs.promises.lchown('l', st.uid, st.gid); out.promisesLchown = 'ok'; } catch (e) { out.promisesLchown = err(e); }
  await new Promise((r) => fs.chown('nope', st.uid, st.gid, (e) => { out.cbChownMissing = e ? err(e) : 'ok'; r(); }));
  await new Promise((r) => fs.lchown('l', st.uid, st.gid, (e) => { out.cbLchown = e ? err(e) : 'ok'; r(); }));
  console.log('@@OWN@@' + JSON.stringify(out));
})();
`);

function run(cmd, argv) {
  const cwd = fs.mkdtempSync(path.join(root, 'run-'));
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('@@OWN@@'));
  assert.ok(line, `no answer (status ${r.status}): ${r.stdout}${r.stderr}`);
  return JSON.parse(line.slice(7));
}

test('chownSync, lchownSync, fchownSync, linkSync, statfsSync and the chown/lchown callback and promise forms answer as host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = run(process.execPath, [FX]);
  const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
  const got = run(cmd, argv);
  if (process.platform !== 'win32' && process.getuid && process.getuid() !== 0) {
    assert.strictEqual(want.chownForeign.code, 'EPERM', 'the foreign-gid row measures a refusal only off root');
  }
  assert.strictEqual(want.link, 2);
  assert.deepStrictEqual(got, want);
});
