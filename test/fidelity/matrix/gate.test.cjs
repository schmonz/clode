'use strict';
// gate.test.cjs — the fidelity matrix's one ratchet (guard `fidelity-matrix`) and its report, proven on synthetic
// inputs first, then run on the real rows.
//
// WHY SYNTHETIC FIRST. The ratchet decides what may leave the matrix silently, so each way it could let something go
// is proven with a fixture before the real rows ever reach it: a row that stops being generated (renamed: a removal
// plus an addition, and the removal needs a reason), a row nobody added to the golden, a blessed cell gone red, a
// stale blessed cell (reported, not failed: staleness is "re-run me", not "broken"), and a BROKEN generator (BROKEN,
// never a smaller row set). The live gate (guardTests below) needs every first-ring provider carve at the pin, named
// by CLODE_MATRIX_PROVIDER_HOME (+ _MUSL); without them it skips saying which are missing, and never judges rows
// from fewer carves than the first ring stands on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defineGuard, guardTests, checkGate, BROKEN } = require('../../guard.cjs');
const G = require('./gate.cjs');
const { FIRST_RING } = require('./model.cjs');

const NOW = { engine: 'e1', quaude: 'q1', drivers: 'd1' };
const rec = (o = {}) => ({ row: 'tool:A:print', subject: 'quaude', platform: 'darwin-arm64', verdict: 'match',
  reference: 'upstream', identity: { ...NOW }, date: '2026-12-24T00:00:00Z', source: 'ci:1:suite', ...o });
const notTarget = (map = {}, undecided = {}) => Object.assign(
  (row, subject, platform) => map[`${row}|${subject}|${platform}`] || null,
  { undecided: (subject, platform) => undecided[`${subject}|${platform}`] || null },
);
const inputs = (o = {}) => ({
  golden: { rows: ['env:X', 'tool:A:print'], retired: {} },
  generated: { rows: ['env:X', 'tool:A:print'], broken: [] },
  baseline: { green: [] },
  named: {},
  results: null,
  resultsDir: null,
  identityNow: NOW,
  notTarget: notTarget(),
  platforms: ['darwin-arm64', 'linux-x64-musl'],
  subjects: ['quaude', 'naude'],
  pinnedNode: '26.15.0',
  runningNode: '26.15.0',
  ...o,
});
const KEY = 'tool:A:print|quaude|darwin-arm64';

test('the committed golden, generated rows, and an empty baseline: no findings', () => {
  const r = G.checkRatchet(inputs());
  assert.deepEqual(r.findings, []);
  assert.equal(r.examined, 2);
});

test('a renamed row is a removal plus an addition, and the removal needs a reason', () => {
  const renamed = { rows: ['env:X', 'tool:B:print'], broken: [] };
  const r = G.checkRatchet(inputs({ generated: renamed }));
  assert.equal(r.findings.length, 2, r.findings.join('\n'));
  assert.match(r.findings.join('\n'), /row tool:A:print is no longer generated: .*needs a reason/);
  assert.match(r.findings.join('\n'), /new row tool:B:print is not in rows-golden\.json/);
  const golden = { rows: ['env:X', 'tool:A:print', 'tool:B:print'], retired: { 'tool:A:print': 'renamed tool:B upstream (2.1.338)' } };
  assert.deepEqual(G.checkRatchet(inputs({ generated: renamed, golden })).findings, []);
  const noReason = { ...golden, retired: { 'tool:A:print': ' ' } };
  assert.match(G.checkRatchet(inputs({ generated: renamed, golden: noReason })).findings.join('\n'), /no longer generated|has no reason/);
});

test('every generated row is in rows-golden.json (a new row arrives unmeasured)', () => {
  const r = G.checkRatchet(inputs({ generated: { rows: ['env:X', 'env:Y', 'tool:A:print'], broken: [] } }));
  assert.deepEqual(r.findings.length, 1);
  assert.match(r.findings[0], /new row env:Y .*--add-new-rows/);
});

test('a node:* row coming or going names the pinned node, so a node bump reads as the explanation', () => {
  const r = G.checkRatchet(inputs({ generated: { rows: ['env:X', 'node:fs.glob', 'tool:A:print'], broken: [] }, runningNode: '26.16.0' }));
  assert.match(r.findings[0], /node:fs\.glob.*running node 26\.16\.0.*pinned node is 26\.15\.0 \(\.tool-versions\)/);
  assert.match(r.note, /pinned node is 26\.15\.0/);
  const plain = G.checkRatchet(inputs({ generated: { rows: ['env:X', 'env:Y', 'tool:A:print'], broken: [] } }));
  assert.doesNotMatch(plain.findings[0], /tool-versions/, 'only node:* rows carry the node note');
});

test('a retired row generated again, or a retired row with no reason, is a finding', () => {
  const golden = { rows: ['env:X', 'tool:A:print'], retired: { 'tool:A:print': 'gone in 2.1.338', 'env:Z': '' } };
  const f = G.checkRatchet(inputs({ golden })).findings.join('\n');
  assert.match(f, /row tool:A:print is retired but generated again/);
  assert.match(f, /retired row env:Z has no reason/);
});

test('with results: a baseline cell that is fresh red fails, naming its sources', () => {
  const baseline = { green: [KEY] };
  const ok = G.checkRatchet(inputs({ baseline, results: [rec()] }));
  assert.deepEqual(ok.findings, []);
  const red = G.checkRatchet(inputs({ baseline, results: [rec(), rec({ verdict: 'diverge', source: 'rig:mav:abc' })] }));
  assert.equal(red.findings.length, 1);
  assert.match(red.findings[0], /baseline cell tool:A:print\|quaude\|darwin-arm64 is fresh red .*ci:1:suite, rig:mav:abc/);
  const unjudged = G.checkRatchet(inputs({ baseline, results: null }));
  assert.deepEqual(unjudged.findings, [], 'without CLODE_MATRIX_RESULTS the baseline is not judged');
  assert.match(unjudged.note, /no CLODE_MATRIX_RESULTS/);
  const named = G.checkRatchet(inputs({ baseline, results: [rec({ verdict: 'diverge', detail: 'rg: ./self: Symbolic link loop (os error 40)' })], named: { [KEY]: { because: 'musl wording', matches: 'Symbolic link loop' } } }));
  assert.deepEqual(named.findings, [], 'a cell leaves the baseline by a reason in named.json');
  const retiredRow = G.checkRatchet(inputs({ baseline, results: [rec({ verdict: 'diverge' })],
    golden: { rows: ['env:X', 'tool:A:print'], retired: { 'tool:A:print': 'gone' } }, generated: { rows: ['env:X'], broken: [] } }));
  assert.deepEqual(retiredRow.findings, [], '... or by its row being retired');
});

test('stale baseline cell is reported, not failed', () => {
  const baseline = { green: [KEY, 'env:X|naude|darwin-arm64'] };
  const r = G.checkRatchet(inputs({ baseline, results: [rec({ identity: { ...NOW, quaude: 'old' } })] }));
  assert.deepEqual(r.findings, []);
  assert.equal(r.annotations.length, 2);
  assert.match(r.annotations[0], /tool:A:print\|quaude\|darwin-arm64 is stale/);
  assert.match(r.annotations[1], /env:X\|naude\|darwin-arm64 is unmeasured \(no result\)/);
  assert.match(r.note, /2 annotation\(s\)/);
  // A record is judged against ITS identity: a function of the record (its driverFiles) stands in for the tree's.
  const perRecord = (x) => ({ ...NOW, drivers: x.driverFiles ? 'd-mine' : 'none' });
  const fresh = G.checkRatchet(inputs({ baseline: { green: [KEY] }, identityNow: perRecord,
    results: [rec({ identity: { ...NOW, drivers: 'd-mine' }, driverFiles: ['test/x.test.cjs'] })] }));
  assert.deepEqual(fresh.annotations, []);
});

test('a generator BROKEN makes the gate BROKEN (examined 0), naming the generator', () => {
  const broken = inputs({ generated: { rows: ['env:X'], broken: ['win32-x64: tool: no registry anchor'] } });
  const r = G.checkRatchet(broken);
  assert.equal(r.examined, 0);
  assert.deepEqual(r.findings, ['generator BROKEN: win32-x64: tool: no registry anchor']);
  const v = checkGate({ name: 'fidelity-matrix-broken-fixture', read: () => broken, scan: G.checkRatchet, control: () => broken, floor: 1 });
  assert.equal(v.verdict, BROKEN);
  assert.match(v.message, /no registry anchor/);
});

test('a results directory with no records is BROKEN, not a clean baseline', () => {
  const r = G.checkRatchet(inputs({ baseline: { green: [KEY] }, results: [], resultsDir: '/tmp/none' }));
  assert.equal(r.examined, 0);
  assert.match(r.findings[0], /\/tmp\/none, which holds no reportCell records/);
});

test('named.json and baseline.json may name only rows that exist', () => {
  const f = G.checkRatchet(inputs({ named: { 'env:GONE': { because: 'why', matches: 'x' } }, baseline: { green: ['env:NOPE|quaude|darwin-arm64'] } }))
    .findings.join('\n');
  assert.match(f, /named\.json entry env:GONE names no generated or retired row/);
  assert.match(f, /baseline cell env:NOPE\|quaude\|darwin-arm64 names no generated row/);
  const typo = G.checkRatchet(inputs({ named: { 'env:X|quaude|darwin-amd64': { because: 'why', matches: 'x' } }, baseline: { green: ['env:X|qaude|darwin-arm64'] } }))
    .findings.join('\n');
  assert.match(typo, /named\.json entry env:X\|quaude\|darwin-amd64 names no matrix subject and platform/);
  assert.match(typo, /baseline cell env:X\|qaude\|darwin-arm64 names no matrix subject and platform/);
});

test('the report: counts, first-ring percent, red cells with sources, stale cells, undecided reasons, known gaps', () => {
  const i = inputs({
    results: [rec(), rec({ row: 'env:X', verdict: 'diverge', source: 'rig:nb:1' }), rec({ subject: 'naude', identity: { ...NOW, engine: 'old' } }),
      rec({ row: 'env:X', subject: 'naude', verdict: 'diverge', detail: 'libuv wording', source: 'rig:nb:1' })],
    named: { 'env:X|naude|darwin-arm64': { because: 'reason', matches: 'libuv' }, 'env:X|quaude|linux-x64-musl': { because: 'soon', pending: true } },
    notTarget: notTarget({ 'tool:A:print|naude|linux-x64-musl': 'naude does not run on linux-x64-musl', 'env:X|naude|linux-x64-musl': 'naude does not run on linux-x64-musl' },
      { 'quaude|linux-x64-musl': 'the linux carve is not on hand' }),
    pin: '2.1.337', carves: ['darwin-arm64'],
  });
  const r = G.buildReport(i);
  // 8 cells: 2 not-a-target; of 6: green 1 (A quaude darwin), named 1, red 1, unmeasured 3 -> 2/6.
  assert.deepEqual(r.counts, { green: 1, red: 1, unmeasured: 3, named: 1, 'not-a-target': 2 });
  assert.ok(Math.abs(r.percent - 100 * 2 / 6) < 1e-9);
  assert.deepEqual(r.bySubject.quaude, { percent: 25, green: 1, of: 4 });
  assert.deepEqual(r.red, [{ cell: 'env:X|quaude|darwin-arm64', sources: ['rig:nb:1'] }]);
  assert.deepEqual(r.stale, ['tool:A:print|naude|darwin-arm64']);
  assert.deepEqual(r.undecided, [{ subject: 'quaude', platform: 'linux-x64-musl', reason: 'the linux carve is not on hand' }]);
  assert.deepEqual(r.byFamily.tool, { green: 1, red: 0, unmeasured: 2, named: 0, 'not-a-target': 1 });
  assert.deepEqual(r.greens, [KEY]);
  const text = G.formatReport(r);
  for (const gap of G.KNOWN_GAPS) assert.ok(text.includes(gap), gap);
  assert.match(text, /env:X\|quaude\|darwin-arm64 {2}\[rig:nb:1\]/);
  assert.match(text, /quaude on linux-x64-musl: the linux carve is not on hand/);
  assert.match(text, /first ring: 33\.3%/);
  assert.deepEqual(r.pending, [{ key: 'env:X|quaude|linux-x64-musl', because: 'soon' }]);
  assert.match(text, /pending named divergences .*: 1\n {2}env:X\|quaude\|linux-x64-musl: soon/);
});

// A named divergence never hides an unrelated red (coordinator ruling on Task 6).
const DIV = (detail, source = 'ci:1:suite') => rec({ verdict: 'diverge', detail, source });
const MUSL = { [KEY]: { because: 'musl wording (BACKLOG.md)', matches: 'Symbolic link loop' } };
test('a diverge whose detail matches the named entry is named', () => {
  const r = G.buildReport(inputs({ named: MUSL, results: [DIV('rg: ./self: Symbolic link loop (os error 40)')], pin: 'p', carves: [] }));
  assert.equal(r.counts.named, 1);
  assert.deepEqual(r.red, []);
});

test('a diverge on the same cell that the entry does not describe stays red, with the entry\'s reason beside it', () => {
  const r = G.buildReport(inputs({ named: MUSL, results: [DIV('printed 3 matches where native printed 4', 'rig:x:1')], pin: 'p', carves: [] }));
  assert.equal(r.counts.named, 0);
  assert.deepEqual(r.red, [{ cell: KEY, sources: ['rig:x:1'], detail: 'printed 3 matches where native printed 4', named: 'musl wording (BACKLOG.md)' }]);
  assert.match(G.formatReport(r), /a named divergence is on this cell, but this result is not it: musl wording/);
  const blessed = G.checkRatchet(inputs({ named: MUSL, baseline: { green: [KEY] }, results: [DIV('printed 3 matches')] }));
  assert.match(blessed.findings.join('\n'), /baseline cell .* is fresh red/, 'and a blessed cell so red fails the gate');
});

test('a named entry with no `matches` (and not pending), no `because`, or a bad regexp is refused: BROKEN', () => {
  for (const [entry, why] of [[{ because: 'why' }, /has no `matches`/], [{ matches: 'x' }, /has no `because`/],
    ['just a string', /has no `because`/], [{ because: 'why', matches: '(' }, /is not a regexp/]]) {
    const r = G.checkRatchet(inputs({ named: { [KEY]: entry } }));
    assert.equal(r.examined, 0, JSON.stringify(entry));
    assert.match(r.findings.join('\n'), why);
    const v = checkGate({ name: 'fidelity-matrix-named-fixture', read: () => inputs({ named: { [KEY]: entry } }), scan: G.checkRatchet, control: () => null, floor: 1 });
    assert.equal(v.verdict, BROKEN);
  }
});

test('a pending named entry is listed, and counts for nothing', () => {
  const pending = { [KEY]: { because: 'musl wording: no provider reports error text yet', pending: true } };
  const r = G.buildReport(inputs({ named: pending, results: [DIV('rg: ./self: Symbolic link loop (os error 40)')], pin: 'p', carves: [] }));
  assert.equal(r.counts.named, 0);
  assert.equal(r.counts.red, 1, 'its divergence is still red');
  assert.deepEqual(r.pending, [{ key: KEY, because: 'musl wording: no provider reports error text yet' }]);
  assert.deepEqual(G.checkRatchet(inputs({ named: pending })).findings, [], 'a pending entry is valid without `matches`');
});

test('the known gaps, as one data list: what the matrix does not judge, and the env reads it cannot name', () => {
  assert.deepEqual(G.KNOWN_GAPS.map((g) => g.split(' ')[0]), ['flag', 'env-policy', 'env', 'slash']);
  assert.match(G.KNOWN_GAPS.join('\n'), /env reads whose name is computed \(189 /);
});

test('--bless only grows the baseline; --add-new-rows only grows the golden and refuses a BROKEN generation', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-gate-'));
  try {
    const b = path.join(d, 'baseline.json');
    fs.writeFileSync(b, JSON.stringify({ green: ['z|quaude|darwin-arm64'] }));
    assert.equal(G.bless(['a|quaude|darwin-arm64', 'z|quaude|darwin-arm64'], b), 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(b, 'utf8')).green, ['a|quaude|darwin-arm64', 'z|quaude|darwin-arm64']);
    const g = path.join(d, 'golden.json');
    fs.writeFileSync(g, JSON.stringify({ rows: ['env:OLD'], retired: {} }));
    assert.deepEqual(G.addNewRows({ rows: ['env:NEW'], broken: [] }, g), ['env:NEW']);
    assert.deepEqual(JSON.parse(fs.readFileSync(g, 'utf8')).rows, ['env:NEW', 'env:OLD'], 'a removal is never written for you');
    assert.throws(() => G.addNewRows({ rows: ['env:X'], broken: ['tool: x'] }, g), /BROKEN/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('the union needs the carve of every first-ring platform; one missing is a skip naming it, never fewer carves', () => {
  assert.deepEqual(G.firstRingCarves(), ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-x64-musl', 'win32-x64']);
  assert.equal(FIRST_RING.length, 6, 'netbsd-arm64 stands on the linux-x64 carve: five carves for six platforms');
  const none = G.loadInputs({ env: {} });
  assert.match(none.skip, /CLODE_MATRIX_PROVIDER_HOME unset/);
  assert.match(none.skip, /linux-x64-musl \(CLODE_MATRIX_PROVIDER_HOME_MUSL unset\)/);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-gate-home-'));
  try {
    const half = G.providerBins({ CLODE_MATRIX_PROVIDER_HOME: d, CLODE_MATRIX_PROVIDER_HOME_MUSL: d });
    assert.equal(half.missing.length, 5);
    assert.match(half.missing.join('\n'), /win32-x64 \(no .*windows-amd64/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// The committed files, read as committed (beside this test), and the gate reads the same ones.
test('the committed files parse and have the documented shapes', () => {
  const read = (name) => JSON.parse(fs.readFileSync(path.resolve(__dirname, name), 'utf8'));
  assert.deepEqual([G.GOLDEN, G.BASELINE, G.NAMED].map((f) => path.basename(f)), ['rows-golden.json', 'baseline.json', 'named.json']);
  const golden = read('rows-golden.json');
  assert.ok(Array.isArray(golden.rows) && golden.rows.length > 0 && typeof golden.retired === 'object');
  assert.deepEqual(golden.rows, [...golden.rows].sort(), 'sorted, so a diff reads');
  assert.ok(Array.isArray(read('baseline.json').green));
  const named = read('named.json');
  assert.deepEqual(G.compileNamed(named).broken, []);
  for (const [k, e] of Object.entries(named)) {
    assert.ok(new Set(golden.rows).has(k.split('|')[0]), `${k} names a golden row`);
    assert.match(e.because, /(BACKLOG\.md|memory|libexec\/|test\/[\w-]+\.cjs)/, `${k} cites where the divergence is recorded`);
  }
});

// ---- fix round 2 (review I1, I2, M1-M6) ---------------------------------------------------------------------------

test('a BROKEN generation reports no percent, counts or greens (its rows are partial), and --bless refuses it', () => {
  const r = G.buildReport(inputs({ generated: { rows: ['recipe:A1'], broken: ['win32-x64: cannot carve: x'] }, results: [rec()], pin: 'p', carves: [] }));
  for (const k of ['percent', 'counts', 'byFamily', 'bySubject', 'bySubjectPlatform', 'greens']) assert.equal(r[k], null, k);
  const text = G.formatReport(r);
  assert.match(text, /first ring: not computed: the generation is BROKEN/);
  assert.doesNotMatch(text, /first ring: \d/);
  assert.throws(() => G.bless(r.greens), /BROKEN|nothing to bless/);
});

// The committed predecessor: what baseline.json and rows-golden.json were before this change.
const before = (o = {}) => ({ golden: { rows: ['env:X', 'tool:A:print'], retired: {} }, baseline: { green: [KEY] }, ...o });
test('only grows: a golden row or baseline cell present in the predecessor and absent now needs a reason', () => {
  const ok = G.checkOnlyGrows({ before: before(), now: { ...before(), named: {} } });
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.examined, 3);
  const dropped = G.checkOnlyGrows({ before: before(), now: { golden: { rows: ['env:X'], retired: {} }, baseline: { green: [] }, named: {} } });
  assert.match(dropped.findings.join('\n'), /row tool:A:print .*deleted from rows-golden\.json .*retired/);
  assert.match(dropped.findings.join('\n'), /baseline cell tool:A:print\|quaude\|darwin-arm64 .*deleted from baseline\.json/);
  const reasoned = G.checkOnlyGrows({ before: before(), now: { golden: { rows: ['env:X'], retired: { 'tool:A:print': 'gone in 2.1.338' } }, baseline: { green: [] }, named: {} } });
  assert.deepEqual(reasoned.findings, [], 'a retired row takes its cells with it');
  const named = G.checkOnlyGrows({ before: before(), now: { ...before(), baseline: { green: [] }, named: { [KEY]: { because: 'musl wording', matches: 'loop' } } } });
  assert.deepEqual(named.findings, [], 'a cell leaves the baseline with a reason in named.json');
  const pending = G.checkOnlyGrows({ before: before(), now: { ...before(), baseline: { green: [] }, named: { [KEY]: { because: 'musl wording', pending: true } } } });
  assert.match(pending.findings.join('\n'), /deleted from baseline\.json .*not pending/, 'a pending entry names no divergence, so it excuses nothing');
  const gone = (carve) => G.checkOnlyGrows({ before: before(), now: { ...before(), baseline: { green: [] }, named: {}, absences: { [carve]: ['tool:A:print'] } } }).findings.length;
  assert.deepEqual([gone('darwin-arm64'), gone('linux-x64')], [0, 1], "... or by its row being absent from ITS platform's carve");
  const rowNamed = G.checkOnlyGrows({ before: before(), now: { ...before(), baseline: { green: [] }, named: { 'tool:A:print': { because: 'x', matches: 'y' } } } });
  assert.deepEqual(rowNamed.findings, []);
});

test('only grows: the predecessor is the merge base with main, or HEAD~ on main; no history is a skip saying what depth', () => {
  const predecessorRef = (g) => G.predecessorRef(g, { before: '' });
  const git = (answers) => (args) => {
    const a = answers[args.join(' ')];
    if (a === undefined || a instanceof Error) throw a || new Error(`fatal: ${args.join(' ')}`);
    return a;
  };
  assert.deepEqual(predecessorRef(git({ 'rev-parse HEAD': 'h', 'merge-base HEAD main': 'b' })), { ref: 'b', why: 'the merge base with main' });
  assert.deepEqual(predecessorRef(git({ 'rev-parse HEAD': 'h', 'merge-base HEAD origin/main': 'b' })), { ref: 'b', why: 'the merge base with origin/main' });
  assert.deepEqual(predecessorRef(git({ 'rev-parse HEAD': 'h', 'merge-base HEAD main': 'h', 'rev-parse HEAD~': 'p' })), { ref: 'p', why: 'HEAD~ (HEAD is main)' });
  for (const g of [git({ 'rev-parse HEAD': 'h' }), git({ 'rev-parse HEAD': 'h', 'merge-base HEAD main': 'h' }), git({})]) {
    assert.match(predecessorRef(g).skip, /fetch-depth: 0/);
  }
});

// A PUSH OF SEVERAL COMMITS (Task 8): on main, HEAD~ is only the last one, so CI hands the gate what main was before the
// push. One it cannot use is never a quiet pass over less.
test('only grows: on a push the predecessor is CLODE_MATRIX_BEFORE; one it cannot use is a stated fallback, or throws', () => {
  const git = (answers) => (args) => {
    const a = answers[args.join(' ')];
    if (a === undefined) throw new Error(`fatal: ${args.join(' ')}`);
    return a;
  };
  const onMain = { 'rev-parse HEAD': 'h', 'merge-base HEAD main': 'h', 'rev-parse HEAD~': 'p' };
  const B = 'b'.repeat(40);
  const Z = '0'.repeat(40);
  assert.deepEqual(G.predecessorRef(git({ ...onMain, [`rev-parse --verify ${B}^{commit}`]: B }), { before: B }),
    { ref: B, why: 'the ref before this push' }, 'the whole push, not HEAD~');
  assert.deepEqual(G.predecessorRef(git(onMain), { before: '' }), { ref: 'p', why: 'HEAD~ (HEAD is main)' }, 'no push: as before');
  assert.throws(() => G.predecessorRef(git(onMain), { before: Z }), /0{40} \(the push created this ref\), and HEAD has no merge base with main/);
  assert.throws(() => G.predecessorRef(git(onMain), { before: B }), /b{40} is not a commit in this checkout \(a force push\?\), and .*was not judged/);
  const branch = { 'rev-parse HEAD': 'h', 'merge-base HEAD main': 'm' };
  assert.match(G.predecessorRef(git(branch), { before: Z }).why, /^the merge base with main, because CLODE_MATRIX_BEFORE is 0+ \(the push created/);
  assert.equal(G.predecessorRef(git(branch), { before: Z }).ref, 'm');
});

// What the live gate prints (`say`, below) and the summary shows: three pushes, three different and true choices.
test('only grows: the verdict says which commit it compared with, and why, for an ordinary, an all-zero and an unreachable before', () => {
  const O = 'a'.repeat(40);
  const M = 'c'.repeat(40);
  const git = (args) => {
    const a = args.join(' ');
    if (a === 'rev-parse HEAD') return 'h';
    if (a === 'merge-base HEAD main') return M;
    if (a === `rev-parse --verify ${O}^{commit}`) return O;
    if (args[0] === 'ls-tree') return '';
    if (args[0] === 'log') return '';
    throw new Error(`fatal: ${a}`);
  };
  const note = (b) => G.checkOnlyGrows(G.readOnlyGrowsInputs({ git, before: b })).note;
  assert.match(note(O), /^aaaaaaaaaaaa \(the ref before this push\) /);
  assert.match(note('0'.repeat(40)), /^cccccccccccc \(the merge base with main, because CLODE_MATRIX_BEFORE is 0{40} \(the push created this ref\)\) /);
  assert.match(note('d'.repeat(40)), /^cccccccccccc \(the merge base with main, because CLODE_MATRIX_BEFORE d{40} is not a commit in this checkout \(a force push\?\)\) /);
});

// The drop and the next push: comparing with one predecessor alone, the second is held to the already smaller file.
test('only grows: what any version in the predecessor\'s history held is held to, not its last one alone', () => {
  const version = { p: [], q: [KEY] };
  const git = (args) => {
    const [cmd] = args;
    if (cmd === 'rev-parse') return 'h';
    if (cmd === 'merge-base') return 'p';
    if (cmd === 'ls-tree') return 'test/fidelity/matrix/rows-golden.json\ntest/fidelity/matrix/baseline.json';
    if (cmd === 'log') return 'p\nq\n';
    if (cmd === 'show') { const [ref, f] = args[1].split(':'); return f.endsWith('baseline.json') ? JSON.stringify({ green: version[ref] }) : '{"rows":[],"retired":{}}'; }
    throw new Error(`fatal: ${args.join(' ')}`);
  };
  const r = G.checkOnlyGrows({ ...G.readOnlyGrowsInputs({ git, before: '' }), now: { golden: { rows: [], retired: {} }, baseline: { green: [] }, named: {} } });
  assert.match(r.findings.join('\n'), /baseline cell tool:A:print\|quaude\|darwin-arm64 .*deleted/);
  assert.match(r.note, /every version before it/);
});

test('a reporting job whose artifact never arrived is named by the gate, and is no finding', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-missing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'matrix-results-a'));
  const expected = ['a', 'dead'].map((job) => ({ artifact: `matrix-results-${job}`, job, platform: 'darwin-arm64' }));
  const reports = G.collectedReports(dir, { expected, needs: { a: { result: 'success' } } });
  assert.deepEqual(reports.map((r) => [r.job, r.arrived, r.result]), [['a', true, 'success'], ['dead', false, null]]);
  assert.deepEqual(G.missingArtifacts(reports), ['matrix-results-dead']);
  const all = G.checkRatchet(inputs());
  const r = G.checkRatchet(inputs({ missingArtifacts: ['matrix-results-dead'] }));
  assert.deepEqual(r.findings, all.findings);
  assert.match(r.note, /MISSING: 1 reporting job\(s\) uploaded no cells, so theirs are unmeasured: matrix-results-dead/);
  assert.doesNotMatch(all.note, /MISSING/);
});

test('only grows: a predecessor from before the files existed passes, saying so; one with half of them, or unreadable, throws', () => {
  const at = (files, show = {}) => (args) => {
    const [cmd] = args;
    if (cmd === 'rev-parse') return 'h';
    if (cmd === 'merge-base') return 'b'.repeat(40);
    if (cmd === 'ls-tree') return files.join('\n');
    if (cmd === 'log') return '';
    const f = args[1].split(':')[1];
    if (cmd === 'show' && show[f] !== undefined) return show[f];
    throw new Error(`fatal: ${args.join(' ')}`);
  };
  const [golden, baseline] = ['rows-golden.json', 'baseline.json'].map((f) => `test/fidelity/matrix/${f}`);
  const first = G.checkOnlyGrows(G.readOnlyGrowsInputs({ git: at([]), before: '' }));
  assert.deepEqual(first.findings, []);
  assert.ok(first.examined > 0);
  assert.match(first.note, /^bbbbbbbbbbbb \(the merge base with main\) has neither baseline\.json nor rows-golden\.json: they first appear since/);
  const both = { [golden]: '{"rows":["env:GONE"],"retired":{}}', [baseline]: '{"green":[]}' };
  const judged = G.checkOnlyGrows(G.readOnlyGrowsInputs({ git: at([golden, baseline], both), before: '' }));
  assert.match(judged.findings.join('\n'), /row env:GONE was deleted/);
  assert.throws(() => G.readOnlyGrowsInputs({ git: at([golden], { [golden]: both[golden] }), before: '' }), /fatal: show/);
  assert.throws(() => G.readOnlyGrowsInputs({ git: at([golden, baseline], { ...both, [golden]: 'not json' }), before: '' }), /JSON/);
});

test('M1: a `matches` that matches the empty detail (it would name any divergence) is BROKEN', () => {
  for (const m of ['.*', '', 'x?', '^', '|a']) {
    const r = G.checkRatchet(inputs({ named: { [KEY]: { because: 'why', matches: m } } }));
    assert.equal(r.examined, 0, JSON.stringify(m));
  }
  assert.match(G.compileNamed({ [KEY]: { because: 'why', matches: 'x?' } }).broken[0], /matches an empty detail/);
});

test('M2: --results with no directory is a usage error (exit 2), not the default', () => {
  const { spawnSync } = require('node:child_process');
  const script = path.resolve(__dirname, '..', '..', '..', 'scripts', 'ci', 'fidelity-matrix.mjs');
  for (const argv of [['--results'], ['--results', '--json'], ['--summary']]) {
    const r = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', env: { ...process.env, CLODE_MATRIX_PROVIDER_HOME: '' } });
    assert.equal(r.status, 2, argv.join(' '));
    assert.match(r.stderr, argv[0] === '--summary' ? /--summary needs a file/ : /--results needs a directory/);
  }
});

test('M3/M4/M5: orphan records, named entries that failed to compile, and stale cells grouped', () => {
  const i = inputs({
    results: [rec({ platform: 'darwin-x64' }), rec({ platform: 'darwin-x64', source: 'rig:mav:2' }), rec({ row: 'env:GONE' }),
      rec({ identity: { ...NOW, quaude: 'old' } }), rec({ row: 'env:X', identity: { ...NOW, quaude: 'old' } }),
      rec({ row: 'env:X', subject: 'naude', identity: { ...NOW, quaude: 'old' } })],
    named: { 'env:X': { because: 'why' } },
    pin: 'p', carves: [],
  });
  const r = G.buildReport(i);
  assert.deepEqual(r.orphans, [{ cell: 'env:GONE|quaude|darwin-arm64', records: 1 }, { cell: 'tool:A:print|quaude|darwin-x64', records: 2 }]);
  assert.match(r.namedBroken[0], /env:X has no `matches`/);
  assert.deepEqual(r.staleGroups, [{ group: 'env|naude|darwin-arm64', cells: 1 }, { group: 'env|quaude|darwin-arm64', cells: 1 }, { group: 'tool|quaude|darwin-arm64', cells: 1 }]);
  const text = G.formatReport(r);
  assert.match(text, /records matching no matrix cell: 3 in 2 cell\(s\)\n {2}env:GONE\|quaude\|darwin-arm64 \(1 record\)\n {2}tool:A:print\|quaude\|darwin-x64 \(2 records\)/);
  assert.match(text, /named\.json entries that failed to compile \(the gate is BROKEN on them\): 1\n {2}named\.json entry env:X has no `matches`/);
  assert.match(text, /stale cells .*: 3 \(family \| subject \| platform; --verbose lists each\)\n {2}env \| naude \| darwin-arm64: 1/);
  assert.doesNotMatch(text, /^ {2}env:X\|quaude\|darwin-arm64$/m, 'the full list only with --verbose');
  assert.match(G.formatReport(r, { verbose: true }), /^ {4}env:X\|quaude\|darwin-arm64$/m);
});

test('M6: identityOfRecord hashes the tree once, the drivers per set, and agrees with evidenceInputs', () => {
  const { evidenceInputs } = require('../../../scripts/lib/evidence-inputs.cjs');
  const files = ['test/fidelity/matrix/model.test.cjs'];
  const repo = path.resolve(__dirname, '..', '..', '..');
  assert.deepEqual(G.identityOfRecord()({ driverFiles: files }), evidenceInputs(repo, files));
});

// ---- what must not vanish: a blessed cell nobody judged, a result nothing counts, a row a carve stopped having ----

const REPORT = (o = {}) => ({ artifact: 'matrix-results-a', job: 'a', platform: 'darwin-arm64', arrived: true, result: 'success', ...o });
const other = rec({ row: 'env:X' });   // so the results are not empty
test('a blessed cell with no record is a finding where every job that reports its platform succeeded; else it says why not', () => {
  const run = (reports, o = {}) => G.checkRatchet(inputs({ baseline: { green: [KEY] }, results: [other], resultsDir: '/r', reports, ...o }));
  const lost = run([REPORT(), REPORT({ job: 'b' }), REPORT({ platform: 'linux-x64-musl', result: 'failure' })]);
  assert.equal(lost.findings.length, 1, 'another platform\'s dead job excuses nothing here');
  assert.match(lost.findings[0], /baseline cell tool:A:print\|quaude\|darwin-arm64 is unmeasured \(no result\), though every CI job that reports darwin-arm64 succeeded and sent its cells \(a, b\)/);
  for (const [reports, why] of [
    [[REPORT(), REPORT({ job: 'b', result: 'failure' })], /b concluded failure/],
    [[REPORT({ result: 'cancelled', arrived: false })], /a concluded cancelled/],
    [[REPORT({ result: 'skipped', arrived: false })], /a concluded skipped/],
    [[REPORT({ arrived: false })], /a sent no matrix-results-a/],
    [[REPORT({ platform: 'linux-x64-musl' })], /no CI job reports darwin-arm64/],   // a rig's platform
    [[], /unmeasured \(no result\)$/],                                           // a developer's --results
  ]) {
    const r = run(reports);
    assert.deepEqual(r.findings, [], String(why));
    assert.match(r.annotations.join('\n'), why);
  }
  const stale = run([REPORT()], { results: [other, rec({ identity: { ...NOW, quaude: 'old' } })] });
  assert.deepEqual(stale.findings, [], 'stale is re-run me, not lost');
  assert.match(stale.annotations[0], /is stale/);
  const held = run([REPORT()], { held: [{ record: rec(), because: 'a call of Bash was never judged' }] });
  assert.match(held.findings.join('\n'), /is held back \(a call of Bash was never judged\), though every CI job/);
  assert.match(held.note, /1 cell\(s\) had a match held back/);
});

test('a fresh result for a cell that is not a target is a finding, a blessed cell that stopped being one too, and so is a CI result for no cell', () => {
  const nt = notTarget({ [KEY]: 'the native has no such tool there' });
  const r = G.checkRatchet(inputs({ results: [rec()], notTarget: nt }));
  assert.match(r.findings.join('\n'), /a fresh result is reported for tool:A:print\|quaude\|darwin-arm64, which is not a target \(the native has no such tool there\).*ci:1:suite/);
  const old = G.checkRatchet(inputs({ results: [rec({ identity: { ...NOW, quaude: 'old' } })], notTarget: nt }));
  assert.deepEqual(old.findings, [], 'a stale one is no claim about this tree');
  const blessed = G.checkRatchet(inputs({ baseline: { green: [KEY] }, results: [other], notTarget: nt }));
  assert.match(blessed.findings.join('\n'), /baseline cell tool:A:print\|quaude\|darwin-arm64 is not a target any more.*no such tool/);
  const none = G.checkRatchet(inputs({ results: [rec()], collectedKeys: [KEY, 'env:GONE|quaude|darwin-arm64', 'env:X|quaude|darwin-x64'] }));
  assert.equal(none.findings.length, 2);
  assert.match(none.findings.join('\n'), /CI collected a result for env:GONE\|quaude\|darwin-arm64, which is no cell[\s\S]*env:X\|quaude\|darwin-x64, which is no cell/);
});

test('what each carve lacks is held to carve-absences.json, both ways; a broken family claims nothing', () => {
  const union = { rows: ['env:X', 'node:a', 'tool:A:print'], byPlatform: { 'darwin-arm64': new Set(['env:X', 'node:a', 'tool:A:print']), 'win32-x64': new Set(['env:X']) },
    brokenByPlatform: { 'darwin-arm64': new Set(), 'win32-x64': new Set(['tool']) } };
  const live = G.absencesOf(union);
  assert.deepEqual(live, { 'darwin-arm64': [], 'win32-x64': ['node:a'] });
  const run = (committed) => G.checkRatchet(inputs({ absences: { committed, live } })).findings;
  assert.deepEqual(run(live), []);
  assert.match(run({ 'darwin-arm64': [], 'win32-x64': [] }).join('\n'), /row node:a is absent from the win32-x64 carve, and carve-absences\.json does not say so.*--record-absences/);
  assert.match(run({ ...live, 'darwin-arm64': ['env:X'] }).join('\n'), /says env:X is absent from the darwin-arm64 carve, and it is not/);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-absences-'));
  try {
    const f = path.join(d, 'carve-absences.json');
    fs.writeFileSync(f, '{}');
    assert.equal(G.recordAbsences(inputs({ absences: { committed: {}, live } }), f), 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), live);
    assert.throws(() => G.recordAbsences(inputs({ absences: { committed: {}, live }, generated: { rows: [], broken: ['x'] } }), f), /BROKEN/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('an empty baseline says it protects nothing, in the gate and the report; one cell in it and neither does', () => {
  const said = /the baseline is EMPTY, so NO GREEN IS PROTECTED/;
  const text = (o) => G.formatReport(G.buildReport(inputs({ pin: 'p', carves: [], results: [rec()], ...o })));
  assert.match(G.checkRatchet(inputs()).note, said);
  assert.match(text(), said);
  assert.doesNotMatch(G.checkRatchet(inputs({ baseline: { green: [KEY] } })).note, said);
  assert.doesNotMatch(text({ baseline: { green: [KEY] } }), said);
});

test('100.0% only when no cell is missing: the percent rounds down', () => {
  const rows = Array.from({ length: 1000 }, (_, k) => `env:X${k}`);
  const one = (n) => G.formatReport(G.buildReport(inputs({ pin: 'p', carves: [], golden: { rows, retired: {} }, generated: { rows, broken: [] }, subjects: ['quaude'], platforms: ['darwin-arm64'],
    results: rows.slice(0, n).map((row) => rec({ row })) })));
  assert.match(one(1000), /first ring: 100\.0%/);
  assert.match(one(999), /first ring: 99\.9%/);
  const many = G.formatReport(G.buildReport(inputs({ pin: 'p', carves: [], golden: { rows: [...rows, ...rows.map((r) => `${r}b`)], retired: {} }, generated: { rows: [...rows, ...rows.map((r) => `${r}b`)], broken: [] },
    subjects: ['quaude'], platforms: ['darwin-arm64'], results: [...rows, ...rows.map((r) => `${r}b`)].slice(1).map((row) => rec({ row })) })));
  assert.match(many, /first ring: 99\.9% /, '1999 of 2000 is not 100.0%');
});

test('the report lists what the percent counts but does not show: named cells with why, held-back matches, and what a red differed in', () => {
  const r = G.buildReport(inputs({ pin: 'p', carves: [], named: MUSL, held: [{ record: rec({ row: 'env:X' }), because: 'half was never judged' }],
    results: [DIV('rg: Symbolic link loop'), rec({ row: 'env:X', subject: 'naude', verdict: 'diverge', detail: `a  ${'b'.repeat(400)}` })] }));
  assert.deepEqual(r.named, [{ cell: KEY, because: 'musl wording (BACKLOG.md)' }]);
  const text = G.formatReport(r);
  assert.match(text, /named cells .*: 1\n {2}tool:A:print\|quaude\|darwin-arm64: musl wording/);
  assert.match(text, /matches held back .*: 1\n {2}env:X\|quaude\|darwin-arm64: half was never judged/);
  assert.match(text, /env:X\|naude\|darwin-arm64 .*\n {4}a b{238}\.\.\.\n/);
});

test('--bless, --add-new-rows and --record-absences without the carves write nothing and exit 2; a plain report exits 0', () => {
  const { spawnSync } = require('node:child_process');
  const script = path.resolve(__dirname, '..', '..', '..', 'scripts', 'ci', 'fidelity-matrix.mjs');
  const run = (...argv) => spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', env: { ...process.env, CLODE_MATRIX_PROVIDER_HOME: '', CLODE_MATRIX_PROVIDER_HOME_MUSL: '' } });
  assert.equal(run().status, 0);
  for (const flag of ['--bless', '--add-new-rows', '--record-absences']) {
    const r = run(flag);
    assert.equal(r.status, 2, flag);
    assert.match(r.stderr, /nothing was written/);
  }
});

const gate = defineGuard({
  name: 'fidelity-matrix',
  read: () => G.loadInputs(),
  scan: G.checkRatchet,
  // A golden row no longer generated, with no retired reason: the commonest way history would slip away.
  control: () => inputs({ generated: { rows: ['env:X'], broken: [] } }),
});
// The verdict's own message on a pass too: what was carved, which reporting jobs sent nothing, and every baseline cell
// that is stale or unmeasured. An assertion's message is seen only when it fails.
const say = { onGate: (r, t) => { for (const line of r.message.split('\n')) t.diagnostic(line); } };
guardTests(gate, undefined, say);

// ONLY GROWS: baseline.json and rows-golden.json against their committed predecessor. Its own guard because it needs
// git history, not carves: it runs wherever the history is, and skips (saying the fetch depth) where it is not.
const onlyGrows = defineGuard({
  name: 'fidelity-matrix-only-grows',
  read: () => G.readOnlyGrowsInputs(),
  scan: G.checkOnlyGrows,
  // A blessed cell deleted by hand, with no named reason: the green silently gone.
  control: () => ({ before: before(), now: { ...before(), baseline: { green: [] }, named: {} } }),
});
guardTests(onlyGrows, undefined, say);   // which predecessor was chosen, and why

// The report on the real rows, as diagnostics: what the gate's verdict does not print (undecided cells and why, the
// known gaps, the per-family counts) is read here on every live run. Never fails: it is the report.
test('fidelity-matrix report (live)', (t) => {
  const i = G.loadInputs();
  if (i.skip) { t.skip(i.skip); return; }
  for (const line of G.formatReport(G.buildReport(i)).trimEnd().split('\n')) t.diagnostic(line);
});
