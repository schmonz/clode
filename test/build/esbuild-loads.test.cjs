'use strict';
// scripts/lib/esbuild-loads.cjs: a toolchain cache that was emptied and then repaired must read as
// repaired in the SAME build process. The in-process probe it replaced could not see the repair, so a
// reaped cache was unrecoverable (full suite p35, 2026-12-06). Offline: a fake esbuild package stands
// in for the real one, since the property under test is node's resolution, not esbuild.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { esbuildLoads } = require('../../scripts/lib/esbuild-loads.cjs');

function fakeToolchain() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esbuild-loads-'));
  const pkg = path.join(dir, 'node_modules', 'esbuild');
  fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"toolchain","private":true}');
  const files = {
    [path.join(pkg, 'package.json')]: '{"name":"esbuild","main":"lib/main.js"}',
    [path.join(pkg, 'lib', 'main.js')]: "exports.transformSync = () => ({ code: '' });",
  };
  const repair = () => { for (const [f, s] of Object.entries(files)) fs.writeFileSync(f, s); };
  const reap = () => { for (const f of Object.keys(files)) fs.rmSync(f, { force: true }); }; // what the $TMPDIR reaper took
  return { dir, repair, reap };
}

test('esbuildLoads: a whole toolchain loads; a reaped one does not, and says why', (t) => {
  const tc = fakeToolchain();
  t.after(() => fs.rmSync(tc.dir, { recursive: true, force: true }));
  tc.repair();
  assert.deepStrictEqual(esbuildLoads(tc.dir), { ok: true });
  tc.reap();
  const r = esbuildLoads(tc.dir);
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /Cannot find module 'esbuild'/);
});

test('esbuildLoads sees a repair the probing process itself cannot (the reason it asks a child)', (t) => {
  const tc = fakeToolchain();
  t.after(() => fs.rmSync(tc.dir, { recursive: true, force: true }));
  const inProcess = () => { try { createRequire(path.join(tc.dir, 'package.json'))('esbuild').transformSync(''); return true; } catch { return false; } };
  tc.reap();
  assert.strictEqual(inProcess(), false);
  assert.strictEqual(esbuildLoads(tc.dir).ok, false);
  tc.repair();
  // The hazard, reported rather than asserted: a node that stops caching the failed resolution
  // makes the child belt and braces, not wrong.
  t.diagnostic(`in-process resolution after the repair: ${inProcess() ? 'sees it (hazard absent on this node)' : 'still fails (the hazard this helper exists for)'}`);
  assert.deepStrictEqual(esbuildLoads(tc.dir), { ok: true });
});
