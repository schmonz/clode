'use strict';
// fs.ftruncateSync, fchmodSync, fsyncSync and fdatasyncSync, their callback forms, truncateSync, and a FileHandle's
// truncate, chmod, sync and datasync answer as host node's, on the engine's sync libuv descriptor calls
// (engine/patches/txiki-sync-fd-ops.patch: uv_fs_ftruncate, uv_fs_fchmod, uv_fs_fsync, uv_fs_fdatasync,
// node's own). The shim had no ftruncateSync, chmodded a path it had recorded for an fs.openSync fd (its own message
// for any other fd, where node says EBADF fchmod), had no callback fchmod, and made fsync a no-op (DIFF-FD-PRIMITIVES;
// Windows ci 48153459462). Each row runs the same fixture under node and under tjs, in a fresh directory of its own.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { skipUnlessTjs, engineSpawn, LOADER, runFixture } = require('../lib/node-shim-helper.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-fd-ops-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const fs = require('node:fs');
const out = {};
const err = (e) => ({ name: e.name, code: e.code, errno: e.errno, syscall: e.syscall, message: e.message, path: e.path });
const tryIt = (k, f) => { try { out[k] = f(); if (out[k] === undefined) out[k] = 'ok'; } catch (e) { out[k] = err(e); } };
const win = process.platform === 'win32';
const file = (p) => ({ data: fs.readFileSync(p, 'utf8'), mode: win ? (fs.statSync(p).mode & 0o200) : fs.statSync(p).mode & 0o777 });
fs.writeFileSync('a.txt', 'hello world');
const r = fs.openSync('a.txt', 'r');
const w = fs.openSync('a.txt', 'r+');
const BAD = 987;
tryIt('ftruncateR', () => fs.ftruncateSync(r, 0));
tryIt('ftruncateW5', () => { fs.ftruncateSync(w, 5); return file('a.txt'); });
tryIt('ftruncateWGrow', () => { fs.ftruncateSync(w, 8); return file('a.txt').data.length; });
tryIt('ftruncateWNeg', () => { fs.ftruncateSync(w, -1); return file('a.txt'); });
tryIt('ftruncateWDefault', () => { fs.writeSync(w, 'xyz', 0); fs.ftruncateSync(w); return file('a.txt'); });
tryIt('ftruncateBad', () => fs.ftruncateSync(BAD, 0));
for (const v of [1.5, '2', null, 2 ** 53]) tryIt('len ' + String(v), () => fs.ftruncateSync(w, v));
tryIt('fchmodW', () => { fs.fchmodSync(w, 0o600); return file('a.txt'); });
tryIt('fchmodR', () => { fs.fchmodSync(r, 0o644); return file('a.txt'); });
tryIt('fchmodString', () => { fs.fchmodSync(w, '640'); return file('a.txt'); });
tryIt('fchmodBad', () => fs.fchmodSync(BAD, 0o600));
for (const v of [undefined, null, 'abc', -1, 1.5]) tryIt('mode ' + String(v), () => fs.fchmodSync(w, v));
tryIt('fsyncR', () => fs.fsyncSync(r));
tryIt('fsyncW', () => fs.fsyncSync(w));
tryIt('fsyncBad', () => fs.fsyncSync(BAD));
tryIt('fdatasyncW', () => fs.fdatasyncSync(w));
tryIt('fdatasyncBad', () => fs.fdatasyncSync(BAD));
for (const fd of ['x', -1, 1.5, undefined, 2 ** 31]) {
  tryIt('fd ftruncate ' + String(fd), () => fs.ftruncateSync(fd, 0));
  tryIt('fd fchmod ' + String(fd), () => fs.fchmodSync(fd, 0o600));
  tryIt('fd fsync ' + String(fd), () => fs.fsyncSync(fd));
}
tryIt('cbFchmodNoCb', () => fs.fchmod(w, 0o600));
tryIt('cbFsyncBadFd', () => fs.fsync('x', () => {}));
tryIt('cbFtruncateBadLen', () => fs.ftruncate(w, 1.5, () => {}));
fs.writeFileSync('t.txt', 'truncate me');
tryIt('truncateSync', () => { fs.truncateSync('t.txt', 4); return file('t.txt'); });
tryIt('truncateSyncMissing', () => fs.truncateSync('missing.txt', 1));
(async () => {
  const cb = (k, f) => new Promise((res) => f((e) => { out[k] = e ? err(e) : 'ok'; res(); }));
  await cb('cbFchmodBad', (d) => fs.fchmod(BAD, 0o600, d));
  await cb('cbFchmodW', (d) => fs.fchmod(w, 0o644, d));
  await cb('cbFtruncateBad', (d) => fs.ftruncate(BAD, d));
  await cb('cbFtruncateR', (d) => fs.ftruncate(r, 0, d));
  await cb('cbFtruncateW', (d) => fs.ftruncate(w, 2, d));
  out.cbFtruncateWAfter = file('a.txt');
  await cb('cbFsyncBad', (d) => fs.fsync(BAD, d));
  await cb('cbFsyncR', (d) => fs.fsync(r, d));
  await cb('cbFdatasyncW', (d) => fs.fdatasync(w, d));
  fs.writeFileSync('h.txt', 'handle text');
  const hr = await fs.promises.open('h.txt', 'r');
  const hw = await fs.promises.open('h.txt', 'r+');
  const fh = async (k, f) => { try { const v = await f(); out[k] = v === undefined ? 'ok' : v; } catch (e) { out[k] = err(e); } };
  await fh('fhTruncateR', () => hr.truncate(1));
  await fh('fhTruncateW', async () => { await hw.truncate(6); return file('h.txt'); });
  await fh('fhChmod', async () => { await hw.chmod(0o600); return file('h.txt'); });
  await fh('fhChmodBadMode', () => hw.chmod('abc'));
  await fh('fhSyncR', () => hr.sync());
  await fh('fhSyncW', () => hw.sync());
  await fh('fhDatasyncW', () => hw.datasync());
  await fh('fchmodSyncOfHandleFd', () => { fs.fchmodSync(hw.fd, 0o640); return file('h.txt'); });
  await hr.close(); await hw.close();
  fs.closeSync(r); fs.closeSync(w);
  tryIt('fsyncClosed', () => fs.fsyncSync(w));
  console.log('@@FDO@@' + JSON.stringify(out));
})();
`);

const run = (cmd, argv) => runFixture(root, '@@FDO@@', cmd, argv);

test('ftruncateSync, fchmodSync, fsyncSync, fdatasyncSync, their callbacks, truncateSync and a FileHandle\'s truncate/chmod/sync answer as host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = run(process.execPath, [FX]);
  const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
  const got = run(cmd, argv);
  // the fixture measures what it says it does, on node
  assert.strictEqual(want.fchmodBad.code, 'EBADF');
  assert.strictEqual(want.fchmodBad.syscall, 'fchmod');
  assert.strictEqual(want.ftruncateW5.data, 'hello');
  assert.deepStrictEqual(got, want);
});

test('fs.fchown completes through one asynchronous callback and throws validation errors synchronously', (t) => {
  if (skipUnlessTjs(t)) return;
  const entry = path.join(root, 'fchown.cjs');
  fs.writeFileSync(entry, `
    const fs = require('node:fs');
    const file = 'owned.txt';
    const error = (e) => ({ code: e.code, errno: e.errno, syscall: e.syscall, message: e.message, path: e.path });
    const owner = () => {
      const { uid, gid } = fs.statSync(file);
      return [uid, gid];
    };
    fs.writeFileSync(file, 'contents');
    const before = owner();
    const [uid, gid] = before;
    const fd = fs.openSync(file, 'r');
    function fchown() {
      return new Promise((resolve) => {
        const events = [];
        fs.fchown(fd, uid, gid, function (err) {
          events.push([arguments.length, err ? error(err) : err]);
          setImmediate(() => resolve(events));
        });
        events.push('returned');
      });
    }
    (async () => {
      const cb = () => { throw new Error('invalid arguments reached the callback'); };
      const invalid = [
        [fd, uid, gid, null],
        [fd, '0', gid, cb],
        [fd, uid, -2, cb],
        [-1, uid, gid, cb],
        ['bad', uid, gid, cb],
        ['bad', uid, gid, null],
        [fd, 1.5, gid, null],
      ].map((args) => {
        try { fs.fchown(...args); return null; }
        catch (e) { return error(e); }
      });
      let success;
      try { success = await fchown(); }
      finally { fs.closeSync(fd); }
      const closed = await fchown();
      console.log('@@FDO@@' + JSON.stringify({ success, closed, invalid, retained: JSON.stringify(owner()) === JSON.stringify(before) }));
    })().catch((e) => { console.error(e); process.exitCode = 1; });
  `);
  const want = run(process.execPath, [entry]);
  assert.deepStrictEqual(want.success, ['returned', [1, null]]);
  assert.strictEqual(want.retained, true);
  assert.deepStrictEqual(want.invalid.map(({ code }) => code),
    ['ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_TYPE', 'ERR_OUT_OF_RANGE', 'ERR_OUT_OF_RANGE',
      'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_TYPE', 'ERR_OUT_OF_RANGE']);
  assert.strictEqual(want.closed[0], 'returned');
  assert.strictEqual(want.closed[1][0], 1);
  if (process.platform !== 'win32') {
    assert.strictEqual(want.closed[1][1].code, 'EBADF');
    assert.strictEqual(want.closed[1][1].syscall, 'fchown');
  }
  const [cmd, argv] = engineSpawn(['run', LOADER, entry]);
  assert.deepStrictEqual(run(cmd, argv), want);
});
