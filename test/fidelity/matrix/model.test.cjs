'use strict';
// model.test.cjs — the matrix model, judged on synthetic data only. WHY synthetic: the
// model is the arithmetic of the 100% claim; it must be provable without running a single
// driver, so a wrong count can never hide behind a flaky provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('./model.cjs');

const NOW = { engine: 'e1', quaude: 'q1', drivers: 'd1' };
const rec = (o = {}) => ({
  row: 'r1', subject: 'quaude', platform: 'darwin-arm64', verdict: 'match',
  reference: 'upstream', identity: { ...NOW }, date: '2026-12-24T00:00:00Z', source: 's1', ...o,
});

test('no result -> unmeasured', () => {
  assert.deepEqual(m.judge([], NOW), { state: 'unmeasured', sources: [] });
});
test('fresh match -> green; fresh diverge -> red', () => {
  assert.equal(m.judge([rec()], NOW).state, 'green');
  assert.equal(m.judge([rec({ verdict: 'diverge' })], NOW).state, 'red');
});
test('stale match (identity.quaude differs) -> unmeasured', () => {
  const r = rec({ identity: { ...NOW, quaude: 'old' } });
  assert.equal(m.judge([r], NOW).state, 'unmeasured');
});
test('fresh red beats fresh green, sources has both', () => {
  const j = m.judge([rec({ source: 'a' }), rec({ verdict: 'diverge', source: 'b' })], NOW);
  assert.equal(j.state, 'red');
  assert.deepEqual([...j.sources].sort(), ['a', 'b']);
});

const agg = (o) => m.aggregate({
  rows: ['r1'], platforms: ['darwin-arm64'], subjects: ['quaude'], results: [], identityNow: NOW,
  named: new Map(), notTarget: () => null, ...o,
});

test('named divergence -> named even when the verdict is diverge (cellKey or bare row)', () => {
  const results = [rec({ verdict: 'diverge' })];
  const k = m.cellKey({ row: 'r1', subject: 'quaude', platform: 'darwin-arm64' });
  assert.equal(k, 'r1|quaude|darwin-arm64');
  const a = agg({ results, named: new Map([[k, 'why']]) });
  assert.equal(a.cells.get(k).state, 'named');
  assert.equal(a.cells.get(k).reason, 'why');
  assert.equal(agg({ results, named: new Map([['r1', 'row-wide']]) }).cells.get(k).state, 'named');
  const both = agg({ results, named: new Map([['r1', 'row'], [k, 'cell']]) });
  assert.equal(both.cells.get(k).reason, 'cell');
});

test('notTarget reason -> not-a-target, excluded from percent', () => {
  const a = agg({ results: [rec()], notTarget: () => 'cannot run' });
  const c = a.cells.get('r1|quaude|darwin-arm64');
  assert.equal(c.state, 'not-a-target');
  assert.equal(c.reason, 'cannot run');
  assert.equal(a.percent, 0);
});

test('percent: 4 green, 1 red, 1 not-a-target, 1 second-ring red -> 80', () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f'];
  const results = [];
  for (const r of ['a', 'b', 'c', 'd']) results.push(rec({ row: r }));
  results.push(rec({ row: 'e', verdict: 'diverge' }));
  results.push(rec({ row: 'a', platform: 'freebsd-amd64', verdict: 'diverge' }));
  const a = m.aggregate({
    rows, platforms: ['darwin-arm64', 'freebsd-amd64'], subjects: ['quaude'],
    results, identityNow: NOW, named: new Map(),
    notTarget: (row, s, p) => (row === 'f' && p === 'darwin-arm64' ? 'n/a' : null),
  });
  assert.equal(a.counts.green, 4);
  assert.equal(a.cells.get('a|quaude|freebsd-amd64').state, 'red');
  assert.equal(a.counts['not-a-target'], 1);
  assert.equal(a.percent, 80);
});

test('percent is 0 when the denominator is 0', () => {
  assert.equal(agg({ rows: [] }).percent, 0);
});

test('rings: first ring verbatim; secondRing excludes first-ring ids and darwin-x64', () => {
  assert.deepEqual(m.FIRST_RING, ['darwin-arm64', 'linux-x64-glibc', 'linux-x64-musl',
    'windows-amd64', 'netbsd-arm64', 'darwin-x64-10.9']);
  const s = m.secondRing();
  for (const id of ['darwin-arm64', 'linux-x64-musl', 'windows-amd64', 'netbsd-arm64', 'darwin-x64']) {
    assert.ok(!s.includes(id), id);
  }
  assert.ok(s.includes('freebsd-amd64'));
});

// identityNow per RECORD: the drivers hash is of the test that wrote the record (its driverFiles), so the gate
// asks "what would THIS record's identity be on the tree judged now?" record by record.
test('identityNow may be a function of the record: each record is judged against its own identity', () => {
  const now = (r) => ({ ...NOW, drivers: r.driverFiles && r.driverFiles[0] === 'a.test.cjs' ? 'da' : 'db' });
  assert.equal(m.judge([rec({ identity: { ...NOW, drivers: 'da' }, driverFiles: ['a.test.cjs'] })], now).state, 'green');
  assert.equal(m.judge([rec({ identity: { ...NOW, drivers: 'da' }, driverFiles: ['b.test.cjs'] })], now).state, 'unmeasured');
  assert.equal(agg({ results: [rec({ identity: { ...NOW, drivers: 'db' } })], identityNow: now }).counts.green, 1);
});
