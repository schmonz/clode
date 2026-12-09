'use strict';
// fs.copyFileSync, fs.promises.copyFile and fs.copyFile, and fs.mkdtempSync and fs.promises.mkdtemp, answer as host
// node's, on the engine's sync libuv calls (spike/quickjs/patches/txiki-sync-copyfile-mkdtemp.patch: uv_fs_copyfile
// and uv_fs_mkdtemp, node's own). The shim's copy was a read and a write, so its errors were the read's (EISDIR read)
// where node says `copyfile 'a' -> 'b'`, a directory link source said EISDIR where darwin's node says ENOTSUP, and the
// COPYFILE_* flags were ignored (DIFF-COPYFILE); its mkdtemp looped mkdir, so an error said mkdir and the random name
// where node says mkdtemp and `<prefix>XXXXXX` (DIFF-MKDTEMP-ERROR). Each row runs the same fixture under node and
// under tjs, in a fresh directory of its own with relative names, so the error texts (which carry the paths) compare
// as they stand.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { skipUnlessTjs, engineSpawn, LOADER } = require('./node-shim-helper.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-copyfile-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const fs = require('node:fs');
const { COPYFILE_EXCL, COPYFILE_FICLONE, COPYFILE_FICLONE_FORCE } = fs.constants;
const out = {};
const err = (e) => ({ name: e.name, code: e.code, errno: e.errno, syscall: e.syscall, message: e.message, path: e.path, dest: e.dest });
// node's async mkdtemp names the six characters the C library tried (random), or the template where libuv leaves it
// (Windows): the random ones compare as <random>, the template as itself
const tried = (e) => { const o = err(e); const r = (v) => v.replace(/-(?!XXXXXX)[A-Za-z0-9]{6}$/, '-<random>').replace(/-(?!XXXXXX')[A-Za-z0-9]{6}'$/, "-<random>'"); o.path = r(o.path); o.message = r(o.message); return o; };
const tryIt = (k, f) => { try { out[k] = f(); if (out[k] === undefined) out[k] = 'ok'; } catch (e) { out[k] = err(e); } };
const win = process.platform === 'win32';
const after = (p) => { try { const s = fs.lstatSync(p); return { data: s.isFile() ? fs.readFileSync(p, 'utf8') : null, mode: win ? null : s.mode & 0o777, dir: s.isDirectory() }; } catch (e) { return e.code; } };
fs.writeFileSync('a.txt', 'alpha');
if (!win) fs.chmodSync('a.txt', 0o640);
fs.writeFileSync('b.txt', 'beta');
fs.mkdirSync('d');
fs.symlinkSync('d', 'dl', 'dir');
fs.symlinkSync('nope', 'dangling');
out.constants = [COPYFILE_EXCL, COPYFILE_FICLONE, COPYFILE_FICLONE_FORCE];
tryIt('copy', () => { fs.copyFileSync('a.txt', 'c.txt'); return after('c.txt'); });
tryIt('copyOver', () => { fs.copyFileSync('a.txt', 'b.txt'); return after('b.txt'); });
tryIt('excl', () => fs.copyFileSync('a.txt', 'c.txt', COPYFILE_EXCL));
tryIt('exclFresh', () => { fs.copyFileSync('a.txt', 'e.txt', COPYFILE_EXCL); return after('e.txt'); });
tryIt('ficlone', () => { fs.copyFileSync('a.txt', 'f.txt', COPYFILE_FICLONE); return after('f.txt'); });
tryIt('ficloneForce', () => { fs.copyFileSync('a.txt', 'ff.txt', COPYFILE_FICLONE_FORCE); return after('ff.txt'); });
out.ficloneForceAfter = after('ff.txt');
tryIt('self', () => { fs.copyFileSync('a.txt', 'a.txt'); return after('a.txt'); });
tryIt('srcDir', () => fs.copyFileSync('d', 'g.txt'));
out.srcDirAfter = after('g.txt');
tryIt('srcDirLink', () => fs.copyFileSync('dl', 'h.txt'));
out.srcDirLinkAfter = after('h.txt');
tryIt('srcMissing', () => fs.copyFileSync('missing', 'i.txt'));
tryIt('srcDangling', () => fs.copyFileSync('dangling', 'j.txt'));
tryIt('destMissingDir', () => fs.copyFileSync('a.txt', 'no/k.txt'));
tryIt('destIsDir', () => fs.copyFileSync('a.txt', 'd'));
for (const m of [8, -1, '1', NaN, Infinity, true, null, 1.5, -0.5, 2 ** 31]) tryIt('mode ' + String(m), () => { try { fs.rmSync('m.txt', { force: true }); } catch {} return fs.copyFileSync('a.txt', 'm.txt', m); });
tryIt('srcNotPath', () => fs.copyFileSync(1, 'n.txt'));
tryIt('destUndefined', () => fs.copyFileSync('a.txt', undefined));
tryIt('cbBadMode', () => fs.copyFile('a.txt', 'o.txt', 8, () => {}));
tryIt('mkdtempMissing', () => fs.mkdtempSync('no/x-'));
tryIt('mkdtempNotPath', () => fs.mkdtempSync(1));
tryIt('mkdtemp', () => { const p = fs.mkdtempSync('t-'); return { prefix: p.slice(0, -6), len: p.length, after: after(p) }; });
(async () => {
  const P = fs.promises;
  try { await P.copyFile('a.txt', 'c.txt', COPYFILE_EXCL); out.pExcl = 'ok'; } catch (e) { out.pExcl = err(e); }
  try { await P.copyFile('d', 'p.txt'); out.pSrcDir = 'ok'; } catch (e) { out.pSrcDir = err(e); }
  try { await P.copyFile('a.txt', 'q.txt', 8); out.pBadMode = 'ok'; } catch (e) { out.pBadMode = err(e); }
  try { await P.copyFile('a.txt', 'r.txt'); out.pCopy = after('r.txt'); } catch (e) { out.pCopy = err(e); }
  try { await P.mkdtemp('no/y-'); out.pMkdtempMissing = 'ok'; } catch (e) { out.pMkdtempMissing = tried(e); }
  await new Promise((r) => fs.copyFile('missing', 's.txt', (e) => { out.cbMissing = e ? err(e) : 'ok'; r(); }));
  await new Promise((r) => fs.copyFile('a.txt', 'c.txt', COPYFILE_EXCL, (e) => { out.cbExcl = e ? err(e) : 'ok'; r(); }));
  await new Promise((r) => fs.mkdtemp('no/z-', (e) => { out.cbMkdtempMissing = e ? tried(e) : 'ok'; r(); }));
  console.log('@@CPY@@' + JSON.stringify(out));
})();
`);

function run(cmd, argv) {
  const cwd = fs.mkdtempSync(path.join(root, 'run-'));
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('@@CPY@@'));
  assert.ok(line, `no answer (status ${r.status}): ${r.stdout}${r.stderr}`);
  return JSON.parse(line.slice(7));
}

test('copyFileSync, fs.promises.copyFile, fs.copyFile, mkdtempSync and fs.promises.mkdtemp answer as host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = run(process.execPath, [FX]);
  const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
  const got = run(cmd, argv);
  // the fixture measures what it says it does, on node
  assert.strictEqual(want.excl.code, 'EEXIST');
  assert.strictEqual(want.excl.syscall, 'copyfile');
  assert.strictEqual(want.mkdtempMissing.syscall, 'mkdtemp');
  assert.deepStrictEqual(got, want);
});
