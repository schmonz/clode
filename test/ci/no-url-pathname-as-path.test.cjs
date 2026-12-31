'use strict';
// A file URL's pathname is not a filesystem path on Windows: new URL('.', import.meta.url).pathname is '/D:/a/...',
// and reading through it is ENOENT (Windows CI 48241385343: the url-characterization runner could not read its
// corpus). Scripts take fileURLToPath(import.meta.url), and a file run by the engine takes import.meta.dirname. This
// refuses `.pathname` read off import.meta.url anywhere in the tracked sources.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.resolve(__dirname, '../..');
const URL_PATHNAME = /import\.meta\.url\s*\)\s*\.pathname/;

// I/O: every tracked source but this file and the vendored trees, as { file, text }.
function read() {
  // git names files with '/', path.relative with a backslash on Windows: compare in git's spelling (ci 49043372161 found
  // this file scanning itself there)
  const self = path.relative(REPO, __filename).split(path.sep).join('/');
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.mjs', '*.cjs', '*.js'], { cwd: REPO, encoding: 'utf8' })
    .split('\0').filter((f) => f && f !== self && !f.includes('/vendor/'));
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
    text.split('\n').forEach((l, i) => { if (URL_PATHNAME.test(l)) findings.push(`${file}:${i + 1}: ${l.trim()}`); });
  }
  return { findings, examined: sources.length, note: `${sources.length} tracked .mjs/.cjs/.js sources` };
}

guardTests(defineGuard({
  name: 'no-url-pathname-as-path',
  floor: 100,
  read,
  scan,
  control() {
    // test/fixtures/url/urlchar-tjs-main.mjs before this guard, verbatim
    return [{ file: 'urlchar-tjs-main.mjs', text: "const here = new URL('.', import.meta.url).pathname;\n" },
      { file: 'every-carve.mjs', text: "const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');\n" }];
  },
}));

test('the pattern takes fileURLToPath and import.meta.dirname as they are', () => {
  assert.ok(!URL_PATHNAME.test('path.dirname(fileURLToPath(import.meta.url))'));
  assert.ok(!URL_PATHNAME.test("const here = import.meta.dirname + '/';"));
});
