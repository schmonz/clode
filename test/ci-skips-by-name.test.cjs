'use strict';
require('./suite-home.cjs').applySuiteHome();
// A CI STEP NEVER COUNTS SKIPS OR MATCHES A SKIP'S REASON TEXT. Skips are judged by test name, in one place:
// test/ci-gates.cjs FILES, read by gates-ran-in-ci. A count goes green when one skip is traded for another, and goes
// red when a legitimate one is added (ci 44629240081). A reason match goes red when the reason is reworded:
// linux-x64-pty grepped `# macOS only$` and failed when the row's skip became onlyOn('darwin', ...) (ci 47978115857).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('./guard.cjs');

const REPO = path.join(__dirname, '..');
const WF = path.join(REPO, '.github', 'workflows');
const COUNTED = [
  [/skipped[^\n]*\(\[0-9\]\+?\)/g, 'parses the reporter\'s skip count'],
  [/grep\s+-c\w*\s+(?:-\w+\s+)*['"]#\s/g, 'counts skip lines by their reason text'],
];

function scan({ files }) {
  const findings = [];
  for (const { file, text } of files) {
    for (const [re, why] of COUNTED) {
      for (const m of text.matchAll(re)) {
        findings.push(`${file}:${text.slice(0, m.index).split('\n').length}: ${why} (${m[0].trim()}): judge skips by test name in test/ci-gates.cjs FILES instead`);
      }
    }
  }
  return { findings, examined: files.length };
}

guardTests(defineGuard({
  name: 'ci-skips-by-name',
  // the workflows under .github/workflows
  floor: 8,
  read: () => ({ files: fs.readdirSync(WF).filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ file: `.github/workflows/${f}`, text: fs.readFileSync(path.join(WF, f), 'utf8') })) }),
  scan,
  control: () => ({ files: [{ file: 'ci.yml', text: [
    "SKIPPED=$(sed -nE 's/^(ℹ|#) skipped ([0-9]+)$/\\2/p' rg-gates.out | tail -1)",
    "NAMED=$(grep -cE '# macOS only$' rg-gates.out || true)",
  ].join('\n') }] }),
}));

test('ci-skips-by-name: both shapes are findings, and a comment that says "skipped" is not', () => {
  const { findings } = scan({ files: [{ file: 'x.yml', text: [
    "SKIPPED=$(sed -nE 's/^(ℹ|#) skipped ([0-9]+)$/\\2/p' out)",
    "N=$(grep -c '# needs bfs' out)",
    '# a SKIPPED run must be distinguishable from a clean one',
  ].join('\n') }] });
  assert.deepStrictEqual(findings.map((f) => f.split(':').slice(0, 2).join(':')), ['x.yml:1', 'x.yml:2']);
});
