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

test('a call that was never judged holds back its row\'s match, on that subject and platform alone; never a diverge', () => {
  const O = { platform: 'darwin-arm64', file: 'test/d.test.cjs' };
  const kept = (records, owed) => m.standing(records, owed).kept.length;
  const [green, red] = [rec({ driverFiles: ['test/other.test.cjs'] }), rec({ verdict: 'diverge' })];
  assert.equal(kept([green, red], []), 2);
  assert.deepEqual(m.standing([green, red], [{ ...O, subject: 'quaude', row: 'r1', call: 'c2', mode: 'print' }]),
    { kept: [red], held: [{ record: green, because: 'c2 (print) of test/d.test.cjs was never judged' }] });
  for (const other of [{ subject: 'naude' }, { row: 'r2' }, { platform: 'netbsd-arm64' }]) {
    assert.equal(kept([green], [{ ...O, subject: 'quaude', row: 'r1', call: 'c2', mode: 'print', ...other }]), 1, JSON.stringify(other));
  }
  const node = rec({ row: 'node:fs.stat', subject: 'quaude' });
  assert.equal(kept([node, green], [{ ...O, family: 'node:' }]), 1, 'a node:* provider that never finished holds that family');
  assert.equal(kept([node, rec({ driverFiles: [O.file] })], [{ ...O, whole: true }]), 1, 'a process that was killed holds what its file matched');
});

const agg = (o) => m.aggregate({
  rows: ['r1'], platforms: ['darwin-arm64'], subjects: ['quaude'], results: [], identityNow: NOW,
  named: new Map(), notTarget: () => null, ...o,
});

const entry = (because, matches = /.*/) => ({ because, matches });
test('named divergence -> named when the diverge\'s detail matches the entry (cellKey or bare row)', () => {
  const results = [rec({ verdict: 'diverge', detail: 'ELOOP: Symbolic link loop' })];
  const k = m.cellKey({ row: 'r1', subject: 'quaude', platform: 'darwin-arm64' });
  assert.equal(k, 'r1|quaude|darwin-arm64');
  const a = agg({ results, named: new Map([[k, entry('why', /Symbolic link loop/)]]) });
  assert.equal(a.cells.get(k).state, 'named');
  assert.equal(a.cells.get(k).reason, 'why');
  assert.equal(agg({ results, named: new Map([['r1', entry('row-wide')]]) }).cells.get(k).state, 'named');
  const both = agg({ results, named: new Map([['r1', entry('row')], [k, entry('cell')]]) });
  assert.equal(both.cells.get(k).reason, 'cell');
});

test('a diverge the named entry does not describe stays red, carrying the entry\'s reason', () => {
  const k = 'r1|quaude|darwin-arm64';
  const named = new Map([[k, entry('musl wording', /Symbolic link loop/)]]);
  const other = agg({ results: [rec({ verdict: 'diverge', detail: 'printed 3 matches, native 4' })], named });
  assert.deepEqual(other.cells.get(k), { state: 'red', sources: ['s1'], detail: 'printed 3 matches, native 4', named: 'musl wording' });
  const mixed = agg({ named, results: [rec({ verdict: 'diverge', detail: 'Symbolic link loop', source: 'a' }),
    rec({ verdict: 'diverge', source: 'b' })] });
  assert.deepEqual(mixed.cells.get(k), { state: 'red', sources: ['a', 'b'], named: 'musl wording' }, 'one undescribed divergence (no detail) is enough, and the described one is not given as its detail');
});

test('a named entry counts nothing unmeasured, and a fresh match is plain green', () => {
  const named = new Map([['r1', entry('why')]]);
  assert.equal(agg({ named }).cells.get('r1|quaude|darwin-arm64').state, 'unmeasured');
  assert.equal(agg({ named, results: [rec()] }).cells.get('r1|quaude|darwin-arm64').state, 'green');
});

test('a failure is never named, and a cell keeps its named entry\'s reason beside the red', () => {
  const k = 'r1|quaude|darwin-arm64';
  const named = new Map([[k, entry('why', /host rg/)]]);
  const said = { verdict: 'diverge', detail: 'ran the host rg' };
  assert.equal(agg({ named, results: [rec(said)] }).cells.get(k).state, 'named');
  assert.deepEqual(agg({ named, results: [rec({ ...said, failed: true })] }).cells.get(k), { state: 'red', sources: ['s1'], detail: 'ran the host rg', named: 'why' });
  assert.equal(agg({ named, results: [rec(said), rec({ ...said, failed: true })] }).cells.get(k).state, 'red', 'one failure among named ones');
});

test('not-a-target comes before named: a cell that is no target is never counted, whatever is named on it', () => {
  const k = 'r1|quaude|darwin-arm64';
  const a = agg({ results: [rec({ verdict: 'diverge', detail: 'x' })], named: new Map([[k, entry('why', /x/)]]), notTarget: () => 'cannot run' });
  assert.deepEqual([a.cells.get(k).state, a.counts.named, a.percent], ['not-a-target', 0, 0]);
});

test('a record with no identity is stale, and an identity that could stale nothing is refused', () => {
  assert.equal(m.judge([rec({ identity: undefined })], NOW).state, 'unmeasured');
  for (const now of [{}, null, () => ({})]) assert.throws(() => m.judge([rec()], now), /no identity to hold the record of r1 to/);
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
