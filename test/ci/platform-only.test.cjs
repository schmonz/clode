'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// A DARWIN-ONLY ROW IS WRITTEN `onlyOn('darwin', why)` (test/lib/platform-only.cjs), and only so: that call is what puts its
// file in node-shim-oracle-darwin, the one CI job that is darwin. A row gated on `process.platform !== 'darwin'` by
// hand skips in every suite row and runs nowhere (2026-12-07: eleven rows in five files, found by skipped-everywhere
// and placed by hand). This guard refuses the hand-written gate, so the next darwin-only row cannot miss the job.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
const { onlyOn, filesOnlyOn } = require('../lib/platform-only.cjs');

const REPO = path.join(__dirname, '../..');
// Gates on "darwin and nothing else": `platform !== 'darwin'` not joined to another platform, or `!(platform === 'darwin'`.
const DARWIN_ONLY_GATE = /platform\s*!==?\s*'darwin'(?!\s*&&\s*(?:process\.)?platform)|!\(\s*(?:process\.)?platform\s*===?\s*'darwin'/g;
// Not rows: helpers that branch on the platform, and an opt-in proof with its own reason.
const EXEMPT = {
  'test/lib/platform-only.cjs': 'the helper itself',
  'test/ci/platform-only.test.cjs': 'this guard, which quotes the gates it refuses',
  'test/lib/live-render-helper.cjs': 'a Keychain branch of the live-render gate, not a row\'s gate',
  'test/lib/tool-driver.cjs': 'the harness\'s Keychain-shadow check, which returns null off darwin by design',
  'test/lib/run-crashes.cjs': 'reads darwin\'s crash reports; elsewhere there are none to read',
  'test/runtimes/node/naude-cross-build.test.cjs': 'opt-in (CLODE_CROSS_BUILD=1): the Rosetta proof needs a darwin/arm64 host, run by hand',
};

function testSources() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(c|m)?js$/.test(e.name)) out.push({ file: path.relative(REPO, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(path.join(REPO, 'test'));
  return out;
}

function scan({ sources, exempt }) {
  const findings = [];
  for (const { file, text } of sources) {
    if (exempt[file]) continue;
    for (const m of text.matchAll(DARWIN_ONLY_GATE)) {
      const line = text.slice(0, m.index).split('\n').length;
      findings.push(`${file}:${line}: gates on darwin by hand (${m[0]}): write the row's skip as onlyOn('darwin', why) `
        + '(test/lib/platform-only.cjs), which is what runs its file in node-shim-oracle-darwin');
    }
  }
  return { findings, examined: sources.length };
}

guardTests(defineGuard({
  name: 'darwin-only-rows-via-onlyOn',
  floor: 100,
  read: () => ({ sources: testSources(), exempt: EXEMPT }),
  scan,
  control: () => ({ exempt: {}, sources: [
    { file: 'test/a.test.cjs', text: "test('x', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {});" },
    { file: 'test/b.test.cjs', text: "if (!(process.platform === 'darwin')) t.skip('mac');" },
  ] }),
}));

test('onlyOn: false on its platform, the reason elsewhere, and a reason is required', () => {
  assert.strictEqual(onlyOn(process.platform, 'here'), false);
  assert.strictEqual(onlyOn('plan9', 'elsewhere'), 'ONLY plan9: elsewhere');
  assert.throws(() => onlyOn('darwin'), /say why/);
});

test('a multi-platform gate is not a darwin-only one (provider-store-key: darwin OR linux)', () => {
  const r = scan({ exempt: {}, sources: [{ file: 'test/c.test.cjs', text: "if (process.platform !== 'darwin' && process.platform !== 'linux') {" }] });
  assert.deepStrictEqual(r.findings, []);
});

test('the files node-shim-oracle-darwin derives are the ones calling onlyOn(\'darwin\'), and there are some', () => {
  const files = filesOnlyOn('darwin');
  assert.ok(files.length >= 5, files.join(' '));
  for (const f of files) assert.match(fs.readFileSync(path.join(REPO, f), 'utf8'), /onlyOn\(\s*'darwin'/, f);
});
