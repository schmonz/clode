'use strict';
// A file URL's pathname is not a filesystem path on Windows: new URL('.', import.meta.url).pathname is '/D:/a/...',
// and reading through it is ENOENT (Windows CI 48241385343: the url-characterization runner could not read its
// corpus). Scripts take fileURLToPath(import.meta.url), and a file run by the engine takes import.meta.dirname. This
// refuses `.pathname` read off import.meta.url anywhere in the tracked sources.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const URL_PATHNAME = /import\.meta\.url\s*\)\s*\.pathname/;

test('no tracked source takes a filesystem path from import.meta.url\'s pathname', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.mjs', '*.cjs', '*.js'], { cwd: REPO, encoding: 'utf8' })
    .split('\0').filter((f) => f && f !== path.relative(REPO, __filename) && !f.includes('/vendor/'));
  assert.ok(files.length > 100, `git ls-files listed ${files.length} sources`);
  const offenders = [];
  for (const f of files) {
    let src;
    try { src = fs.readFileSync(path.join(REPO, f), 'utf8'); } catch { continue; }
    src.split('\n').forEach((l, i) => { if (URL_PATHNAME.test(l)) offenders.push(`${f}:${i + 1}`); });
  }
  assert.deepStrictEqual(offenders, []);
});

test('control: the scan finds the spellings it forbids, and not fileURLToPath', () => {
  assert.ok(URL_PATHNAME.test("const here = new URL('.', import.meta.url).pathname;"));
  assert.ok(URL_PATHNAME.test('path.dirname(new URL(import.meta.url).pathname)'));
  assert.ok(!URL_PATHNAME.test('path.dirname(fileURLToPath(import.meta.url))'));
});
