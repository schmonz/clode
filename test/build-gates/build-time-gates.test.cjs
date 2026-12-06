'use strict';
// libexec/build-time.cjs is the one clock a build reads. These pin its contract, and the guard
// below keeps it the ONLY one: a manifest writer that calls the wall clock directly is the bug
// docs/superpowers/findings/2026-11-27-build-process-review.md §3 found (every rebuild differed
// from the last by exactly the bytes of `builtAt`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { buildTimestamp } = require('../../libexec/build-time.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const NOW = () => new Date('2030-01-02T03:04:05.678Z');

test('no SOURCE_DATE_EPOCH: the build time is now', () => {
  assert.strictEqual(buildTimestamp({}, NOW), '2030-01-02T03:04:05.678Z');
  assert.strictEqual(buildTimestamp({ SOURCE_DATE_EPOCH: '' }, NOW), '2030-01-02T03:04:05.678Z');
});

test('SOURCE_DATE_EPOCH set: the build time is that moment, whatever now is', () => {
  assert.strictEqual(buildTimestamp({ SOURCE_DATE_EPOCH: '0' }, NOW), '1970-01-01T00:00:00.000Z');
  assert.strictEqual(buildTimestamp({ SOURCE_DATE_EPOCH: '1795824000' }, NOW), '2026-11-28T00:00:00.000Z');
});

test('a SOURCE_DATE_EPOCH that is not whole seconds is refused, never replaced by now', () => {
  for (const bad of ['-1', '1.5', ' 1', '1e9', 'yesterday', '0x10']) {
    assert.throws(() => buildTimestamp({ SOURCE_DATE_EPOCH: bad }, NOW), /SOURCE_DATE_EPOCH/, bad);
  }
  assert.throws(() => buildTimestamp({ SOURCE_DATE_EPOCH: '99999999999999999' }, NOW), /range/);
});

// The writers of a shipped manifest. A new one goes here; the guard then holds it to the rule.
const MANIFEST_WRITERS = ['libexec/quaude-blobulate.js', 'scripts/build-naude.mjs', 'libexec/clode-build.cjs'];

// A builtAt line that reads the clock itself, rather than taking build-time.cjs's answer.
function builtAtViolations(files) {
  const out = [];
  for (const [file, src] of files) {
    src.split('\n').forEach((line, i) => {
      if (/^\s*\/\//.test(line) || !/\bbuiltAt\b/.test(line)) return;
      if (/\bnew Date\b|\bDate\.now\b|\bperformance\.now\b/.test(line) && !/buildTimestamp\(/.test(line)) {
        out.push(`${file}:${i + 1}: ${line.trim()} (take builtAt from build-time.cjs)`);
      }
    });
  }
  return out;
}

const { defineGuard, guardTests } = require('../guard.cjs');

guardTests(defineGuard({
  name: 'builtat-from-build-time',
  read: () => MANIFEST_WRITERS.map((f) => [f, fs.readFileSync(path.join(REPO, f), 'utf8')]),
  scan: (files) => {
    const findings = builtAtViolations(files);
    // A writer that no longer mentions builtAt was examined for nothing: say so rather than pass it.
    for (const [f, src] of files) if (!/\bbuiltAt\b/.test(src)) findings.push(`${f} no longer writes builtAt: drop it from MANIFEST_WRITERS`);
    return { findings, examined: files.length };
  },
  control: () => [['x.js', '  builtAt: new Date().toISOString(),\n  builtAt: Date.now(),']],
}));
