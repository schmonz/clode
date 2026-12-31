'use strict';
// A seeded ~/.claude.json trusts a project under the key upstream looks it up by: normalized, and on Windows spelled
// with '/' (2.1.337's aMe). Keyed with the host's path as it is, the trust dialog painted on every Windows
// update-notify capture through CI for 2e1b1e3f, and nothing off Windows could see it. This refuses a `projects` entry
// whose key is not spelled through scripts/release/trust-key.cjs's trustKey.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const { trustKey } = require('../../scripts/release/trust-key.cjs');

const REPO = path.resolve(__dirname, '../..');
// `projects: { [x]: {` (or `.projects = { [x]: {`) where x is anything but a trustKey(...) call
const RAW_KEY = /projects\s*[:=]\s*\{\s*\[(?!\s*(?:require\([^)]*trust-key\.cjs'\)\.)?trustKey\()[^\]]+\]\s*:/;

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
  let seeded = 0;
  for (const { file, text } of sources) {
    text.split('\n').forEach((l, i) => {
      if (/projects\s*[:=]\s*\{\s*\[/.test(l)) seeded++;
      if (RAW_KEY.test(l)) findings.push(`${file}:${i + 1}: ${l.trim()}`);
    });
  }
  return { findings, examined: seeded, note: `${seeded} seeded trusted projects across ${sources.length} sources` };
}

guardTests(defineGuard({
  name: 'trust-key-seeded',
  floor: 5,
  read,
  scan,
  control() {
    // test/lib/e2e-pty.cjs seedClaudeProfile before CI for 2e1b1e3f, verbatim
    return [{ file: 'lib/e2e-pty.cjs', text: '    profile.projects = { [opts.cwd]: {\n' }];
  },
}));

test('trustKey spells a project as upstream looks it up', () => {
  assert.strictEqual(trustKey('D:\\a\\clode\\clode', 'win32'), 'D:/a/clode/clode');
  assert.strictEqual(trustKey('/Users/x/./proj', 'darwin'), '/Users/x/proj');
  assert.ok(!RAW_KEY.test("projects: { [trustKey(cwdKey, platform)]: {"));
  assert.ok(!RAW_KEY.test("projects: { [require('../scripts/release/trust-key.cjs').trustKey(DIR)]: {"));
  assert.ok(RAW_KEY.test('projects: { [work]: { hasTrustDialogAccepted: true } },'));
});
