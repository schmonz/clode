'use strict';
// summary.test.cjs — the CI job summary (summary.cjs) says what the report says, on synthetic reports built by
// gate.cjs's buildReport itself: percents per subject and platform, the reds, the jobs judged from; BROKEN with no
// percent anywhere; and never past GitHub's 1 MiB, where it would be dropped whole.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('./gate.cjs');
const { FIRST_RING } = require('./model.cjs');
const { formatSummary, BUDGET } = require('./summary.cjs');

const NOW = { engine: 'e', quaude: 'q', drivers: 'd' };
const rec = (o = {}) => ({ row: 'tool:A:print', subject: 'quaude', platform: 'darwin-arm64', verdict: 'match', reference: 'upstream',
  identity: { ...NOW }, driverFiles: [], date: 'x', source: 'ci:1:suite', ...o });
const report = (o = {}) => G.buildReport({ golden: { rows: ['env:X', 'tool:A:print'], retired: {} }, generated: { rows: ['env:X', 'tool:A:print'], broken: [] },
  baseline: { green: [] }, named: {}, results: [rec(), rec({ row: 'env:X', verdict: 'diverge', source: 'ci:1:linux-x64-pty' })], resultsDir: '/r', identityNow: NOW,
  notTarget: Object.assign((row, s, p) => (s === 'naude' && p === 'netbsd-arm64' ? 'naude does not run there' : null), { undecided: () => null }),
  platforms: FIRST_RING, subjects: ['quaude', 'naude'], pinnedNode: 'n', runningNode: 'n', pin: '9.9.9', carves: ['c'], ...o });

test('the percent per subject and platform, counts, reds with their sources, and the jobs it was judged from', () => {
  const s = formatSummary(report(), { sources: [{ name: 'matrix-results-a', records: 2 }],
    missing: ['matrix-results-dead'], onlyGrows: '0 cells of abc (the merge base with main)', annotations: ['baseline cell k is unmeasured (no result)'] });
  assert.match(s, /^## Fidelity matrix at upstream 9\.9\.9\n/);
  assert.match(s, /\*\*First ring: 4\.5%\*\*/);   // 1 green of 24 cells - 2 not a target
  assert.match(s, /\| quaude \| 8\.3% \(1\/12\) \| 50\.0% \(1\/2\) \| 0\.0% \(0\/2\) \|/);
  assert.match(s, /\| naude \| .*not a target.*\|/);
  assert.match(s, /\| env \| 0 \| 1 \| /);
  assert.match(s, /### Red: 1\n\n- `env:X\|quaude\|darwin-arm64` ci:1:linux-x64-pty\n/);
  assert.match(s, /\| matrix-results-a \| 2 \|\n\| matrix-results-dead \| \*\*MISSING\*\*/, 'a job that reported nothing is named');
  assert.match(s, /only grow\n\n0 cells of abc \(the merge base with main\)\n/);
  assert.match(s, /not judged green or red: 1\n\n- baseline cell k is unmeasured/);
  assert.match(formatSummary(report({ results: null }), { sources: [], missing: ['matrix-results-dead'] }), /No job uploaded results[\s\S]*matrix-results-dead \| \*\*MISSING/);
});

test('what the percent does not say: an empty baseline, named, pending and held cells, what a red differed in, the known gaps; and it rounds down', () => {
  const K = 'tool:A:print|quaude|darwin-arm64';
  const s = formatSummary(report({ results: [rec({ verdict: 'diverge', detail: 'a loop' }), rec({ row: 'env:X', verdict: 'diverge', detail: 'one | two' })],
    named: { [K]: { because: 'musl wording', matches: 'loop' }, 'env:X|naude|darwin-arm64': { because: 'soon', pending: true } },
    held: [{ record: rec({ subject: 'naude' }), because: 'half was never judged' }] }));
  assert.match(s, /\*\*the baseline is EMPTY, so NO GREEN IS PROTECTED/);
  assert.match(s, /### Named divergences .*: 1\n\n- `tool:A:print\|quaude\|darwin-arm64`: musl wording/);
  assert.match(s, /### Named, pending .*: 1\n\n- `env:X\|naude\|darwin-arm64`: soon/);
  assert.match(s, /### Matches held back .*: 1\n\n- `tool:A:print\|naude\|darwin-arm64`: half was never judged/);
  assert.match(s, /- `env:X\|quaude\|darwin-arm64` ci:1:suite: one \\\| two/);
  for (const g of G.KNOWN_GAPS) assert.ok(s.includes(g), g);
  assert.doesNotMatch(formatSummary(report({ baseline: { green: [K] } })), /EMPTY/);
  const rows = Array.from({ length: 1000 }, (_, i) => `env:X${i}`);
  const all = rows.flatMap((row) => FIRST_RING.flatMap((platform) => ['quaude', 'naude'].map((subject) => rec({ row, platform, subject }))));
  const pct = (results) => /First ring: ([\d.]+)%/.exec(formatSummary(report({ golden: { rows, retired: {} }, generated: { rows, broken: [] }, results, notTarget: Object.assign(() => null, { undecided: () => null }) })))[1];
  assert.deepEqual([pct(all), pct(all.slice(1))], ['100.0', '99.9']);
});

test('BROKEN is shown as BROKEN, with no percent anywhere', () => {
  const generation = formatSummary(report({ generated: { rows: ['tool:A:print'], broken: ['win32-x64: cannot carve'] } }));
  const named = formatSummary(report({ named: { 'env:X': { because: 'why' } } }));
  for (const s of [generation, named]) {
    assert.match(s, /\*\*BROKEN\*\*/);
    assert.doesNotMatch(s, /\d%/);
  }
  assert.match(generation, /- win32-x64: cannot carve/);
});

test('the summary stays under its budget however many cells are red, saying how many it left out', () => {
  const rows = Array.from({ length: 4000 }, (_, i) => `env:${'X'.repeat(60)}${i}`);
  const results = rows.flatMap((row) => FIRST_RING.map((platform) => rec({ row, platform, verdict: 'diverge' })));
  const s = formatSummary(report({ golden: { rows, retired: {} }, generated: { rows, broken: [] }, results }));
  assert.ok(BUDGET < 1024 * 1024);
  assert.ok(Buffer.byteLength(s) < BUDGET, `${Buffer.byteLength(s)} bytes`);
  assert.match(s, /### Red: 24000/);
  const left = /and (\d+) more cells: the whole list is in this step's log/.exec(s);
  assert.equal(Number(left[1]) + (s.match(/^- `/gm) || []).length, 24000);
});
