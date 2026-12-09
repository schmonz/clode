'use strict';
// A fixture run under node and under tjs, each in a fresh directory, answers in terms of that directory wherever an
// error names an absolute path (node on Windows always does: ci 48207851039 failed copyFile, link and cpSync rows on
// nothing but `run-uKZvD0` against `run-hRvumE`). runFixture (test/node-shim-helper.cjs) writes every spelling of the
// run's directory as `<cwd>`; this holds that rewrite to its forms, and holds every test that spawns a fixture in a
// per-run directory to runFixture, so the next such test cannot compare two directories' names.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cwdAsToken } = require('./node-shim-helper.cjs');

test('cwdAsToken: the run directory, as given and real, reads <cwd> in a JSON answer; other paths stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-fixture-'));
  try {
    const real = fs.realpathSync.native(dir);
    const answer = JSON.stringify({ a: path.join(dir, 'a.txt'), b: `copy '${path.join(real, 'b')}'`, c: path.join(os.homedir(), 'x') });
    const got = JSON.parse(cwdAsToken(answer, dir));
    assert.strictEqual(got.a, `<cwd>${path.sep}a.txt`);
    assert.strictEqual(got.b, `copy '<cwd>${path.sep}b'`);
    assert.strictEqual(got.c, path.join(os.homedir(), 'x'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cwdAsToken: a Windows directory is found as JSON escapes it, plain and namespaced', () => {
  const json = JSON.stringify({
    m: "EEXIST: file already exists, copyfile 'D:\\t\\run-1\\a.txt' -> 'D:\\t\\run-1\\c.txt'",
    n: 'Recursive option not enabled, cannot copy a directory: \\\\?\\D:\\t\\run-1\\s\\',
    o: 'D:\\t\\run-10\\x',
  });
  const got = JSON.parse(cwdAsToken(json, 'D:\\t\\run-1', { P: path.win32, real: (d) => d }));
  assert.strictEqual(got.m, "EEXIST: file already exists, copyfile '<cwd>\\a.txt' -> '<cwd>\\c.txt'");
  assert.strictEqual(got.n, 'Recursive option not enabled, cannot copy a directory: <cwd>\\s\\');
  assert.strictEqual(got.o, '<cwd>0\\x', 'a prefix match is rewritten too; run directories are random, so none is another\'s prefix');
});

// A test that makes a fresh directory per run and spawns there writes its own runner, and its answers carry that
// directory; it goes through runFixture instead.
const OWN_RUNNER = /function\s+\w+\s*\([^)]*\)\s*\{\s*const\s+cwd\s*=\s*fs\.mkdtempSync\([^\n]*\n\s*const\s+\w+\s*=\s*spawnSync\(/;
test('ratchet: no test spawns a fixture in a per-run directory of its own making, outside runFixture', () => {
  const offenders = [];
  for (const f of fs.readdirSync(__dirname)) {
    if (!/\.test\.cjs$/.test(f)) continue;
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    if (OWN_RUNNER.test(src)) offenders.push(f);
  }
  assert.deepStrictEqual(offenders, []);
});

test('ratchet control: the scan finds the hand-written runner it forbids', () => {
  const src = "function run(cmd, argv) {\n  const cwd = fs.mkdtempSync(path.join(root, 'run-'));\n  const r = spawnSync(cmd, argv, { cwd });\n}";
  assert.ok(OWN_RUNNER.test(src));
});
