'use strict';
// node's SystemError, as rm and cp throw it, answers as host node's does under tjs: the constructor chain (rm's is one
// class deeper than cp's), toString, the enumerable keys in order, info in its call site's key order, and the message.
// Until 2026-12-08 each site hand-built an Error named 'SystemError' (Windows CI 48153459462 judged fs.rmSync's and
// fs.promises.rm's constructor 14 times; darwin and linux tolerated it as DIFF-RM), and cpSync's directory error
// carried node's async wording where node 24's sync answer is a plain Error naming `src/`
// (libexec/node-shim/internal/node-errors.cjs systemError). Relative names in a fresh directory, so the texts compare
// as they stand.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { skipUnlessTjs, engineSpawn, LOADER } = require('./node-shim-helper.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-syserr-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const fs = require('node:fs');
const out = {};
const chain = (e) => { const c = []; for (let p = Object.getPrototypeOf(e); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) c.push(p.constructor.name); return c; };
const shape = (e) => ({ chain: chain(e), str: String(e), name: e.name, code: e.code, message: e.message, keys: Object.keys(e),
  info: e.info === undefined ? null : JSON.stringify(e.info), errno: e.errno, syscall: e.syscall, path: e.path, isError: e instanceof Error });
const tryIt = (k, f) => { try { f(); out[k] = 'ok'; } catch (e) { out[k] = shape(e); } };
fs.mkdirSync('s'); fs.mkdirSync('t');
fs.writeFileSync('s/f', 'x'); fs.writeFileSync('t/f', 'y');
tryIt('rmSyncDir', () => fs.rmSync('s'));
tryIt('rmSyncDirForce', () => fs.rmSync('s', { force: true }));
tryIt('cpSyncDir', () => fs.cpSync('s', 'u'));
tryIt('cpSyncDirSlash', () => fs.cpSync('s/', 'u'));
tryIt('cpSyncExist', () => fs.cpSync('s', 't', { recursive: true, force: false, errorOnExist: true }));
(async () => {
  try { await fs.promises.rm('s'); out.pRm = 'ok'; } catch (e) { out.pRm = shape(e); }
  try { await fs.promises.cp('s', 'u'); out.pCp = 'ok'; } catch (e) { out.pCp = shape(e); }
  try { await fs.promises.cp('s', 't', { recursive: true, force: false, errorOnExist: true }); out.pCpExist = 'ok'; } catch (e) { out.pCpExist = shape(e); }
  await new Promise((r) => fs.rm('s', (e) => { out.cbRm = e ? shape(e) : 'ok'; r(); }));
  console.log('@@SYSERR@@' + JSON.stringify(out));
})();
`);

function run(cmd, argv) {
  const cwd = fs.mkdtempSync(path.join(root, 'run-'));
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('@@SYSERR@@'));
  assert.ok(line, `no answer (status ${r.status}): ${r.stdout}${r.stderr}`);
  return JSON.parse(line.slice(10));
}

test('rm and cp throw node\'s SystemError, shape for shape, as host node does', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = run(process.execPath, [FX]);
  const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
  const got = run(cmd, argv);
  // the fixture measures what it says it does, on node
  assert.deepStrictEqual(want.rmSyncDir.chain, ['SystemError', 'NodeError', 'SystemError', 'Error']);
  assert.deepStrictEqual(want.cpSyncExist.chain, ['NodeError', 'SystemError', 'Error']);
  assert.strictEqual(want.cpSyncDir.code, 'ERR_FS_EISDIR');
  assert.deepStrictEqual(got, want);
});
