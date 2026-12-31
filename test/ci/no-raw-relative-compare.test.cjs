'use strict';
// path.relative() keeps the host's separator: a backslash on Windows. Compared as it is against a path spelled with
// '/' (git ls-files output, a POSIX literal, a Map key built the other way) it never matches there and always does
// everywhere else, so the mistake is invisible off Windows. test/ci/no-url-pathname-as-path.test.cjs excluded itself by
// `f !== path.relative(REPO, __filename)` and Windows CI 49043372161 found it scanning itself; guards-population's
// toPosixRel records the same incident (ci 34762646884). The forced-win32 pass cannot see it: node binds node:path
// before any preload (test/lib/forced-win32.cjs). This refuses a raw path.relative() result used directly in an equality
// test or a membership lookup; spell it with '/' first (`.split(path.sep).join('/')`, or toPosixRel).
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.resolve(__dirname, '../..');
// `x === path.relative(...)`, `path.relative(...) !== x` (one level of nested call in its arguments), and
// `.includes/.has/.indexOf/.startsWith/.endsWith(path.relative(` unless that same statement makes it POSIX
const RAW_COMPARE = new RegExp([
  String.raw`[!=]==?\s*path\.relative\(`,
  String.raw`path\.relative\([^()]*(?:\([^()]*\))?[^()]*\)\s*[!=]==?`,
  String.raw`(?:includes|has|indexOf|startsWith|endsWith)\(path\.relative\((?![^;\n]*split\(path\.sep\))`,
].join('|'));

// I/O: every tracked source but this file and the vendored trees, as { file, text }.
function read() {
  const self = path.relative(REPO, __filename).split(path.sep).join('/');
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.mjs', '*.cjs', '*.js'], { cwd: REPO, encoding: 'utf8' })
    .split('\0').filter((f) => f && f !== self && !f.includes('/vendor/') && !f.startsWith('spike/'));
  const out = [];
  for (const f of files) {
    try { out.push({ file: f, text: fs.readFileSync(path.join(REPO, f), 'utf8') }); } catch { /* listed, not on disk */ }
  }
  return out;
}

// PURE.
function scan(sources) {
  const findings = [];
  for (const { file, text } of sources) {
    text.split('\n').forEach((l, i) => { if (RAW_COMPARE.test(l)) findings.push(`${file}:${i + 1}: ${l.trim()}`); });
  }
  return { findings, examined: sources.length, note: `${sources.length} tracked .mjs/.cjs/.js sources` };
}

guardTests(defineGuard({
  name: 'no-raw-relative-compare',
  floor: 100,
  read,
  scan,
  control() {
    // test/ci/no-url-pathname-as-path.test.cjs before ci 49043372161, verbatim
    return [{ file: 'no-url-pathname-as-path.test.cjs',
      text: "    .split('\\0').filter((f) => f && f !== path.relative(REPO, __filename) && !f.includes('/vendor/'));\n" }];
  },
}));

test('a relative path made POSIX first is taken as it is', () => {
  assert.ok(!RAW_COMPARE.test("const self = path.relative(REPO, __filename).split(path.sep).join('/');"));
  assert.ok(!RAW_COMPARE.test("MIGRATED.includes(path.relative(TEST_DIR, f).split(path.sep).join('/'))"));
  assert.ok(!RAW_COMPARE.test('.map((f) => toPosixRel(path.relative(REPO, f)))'));
  assert.ok(RAW_COMPARE.test('if (path.relative(a, b) === "x/y") {'));
  assert.ok(RAW_COMPARE.test('seen.has(path.relative(REPO, f))'));
});
