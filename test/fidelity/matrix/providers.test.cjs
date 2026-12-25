'use strict';
// providers.test.cjs — the tests that already judge quaude against a reference REPORT the cells they judge
// (fidelity-matrix Task 7), and report nothing when they did not judge.
//
// WHY BOTH HALVES. A provider is only as honest as its pairing: a record is a claim that the subject did what the
// reference did, so it must exist exactly when that comparison ran. The tool drivers (Task 7a) judge quaude against
// native's RECORDED answers and hold native to the same recording in a twin test, so their cell is reported only when
// both halves ran in one process (test/tool-driver.cjs noteToolCells). Proven here two ways:
//   - the pairing, on synthetic sides with its collaborators injected (no binary, no carve): which row, which verdict,
//     and every case that must report NOTHING (no native half, a native that moved, a mode the controls never
//     declared, the matrix off) or must THROW (a native that is not the pin, a row the carve does not have);
//   - a real tool driver (test/fidelity/webfetch.test.cjs), run as the suite runs it with CLODE_MATRIX_OUT set: its
//     cell appears with the row the gate names; with quaude skipped, the same file writes nothing although native ran.
// Task 7b adds the fidelity differentials (test/fidelity/matrix/differential.cjs) below; Task 7c the Node API rows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeToolCellLedger, turnModes, canonNames } = require('../../tool-driver.cjs');
const { answeredLog } = require('../../../scripts/lib/tool-result.cjs');
const { readResults, hostPlatform } = require('./report-cell.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-providers-'));

// ==========================================================================
// THE PAIRING, on synthetic sides
// ==========================================================================
const READ = { name: 'Read', input: { file_path: '/w/a.txt' }, id: 'toolu_prov_read' };
const KILL = { name: 'KillShell', input: { shell_id: 'x' }, id: 'toolu_prov_kill' };
const TURN = { args: [], allowedTools: 'Read', scripted: 'Read', interactive: false, after: [], switches: {}, env: [], settings: [], shell: null };
const side = (bin, use, text, turn = {}) => ({ turn: { ...TURN, bin, ...turn }, raw: answeredLog(use, text), results: { [use.id]: null } });
const PIN = '2.1.337';
// A carve that registers Read and TaskStop (alias KillShell), with their print and permission:plan rows.
const CATALOG = { canon: new Map([['Read', 'Read'], ['TaskStop', 'TaskStop'], ['KillShell', 'TaskStop']]),
  rows: new Set(['tool:Read:print', 'tool:Read:permission:plan', 'tool:TaskStop:print']) };
function ledger(o = {}) {
  const records = [];
  const l = makeToolCellLedger({ report: (r) => records.push(r), catalogOf: () => CATALOG, versionOf: () => PIN, pin: () => PIN,
    declaredOf: () => new Set(['print', 'permission:plan']), enabled: () => true, ...o });
  return { ...l, records };
}

test('turnModes reads the mode a turn ran: print, --permission-mode, interactive, unlisted, and SHELL beside them', () => {
  assert.deepEqual(turnModes({ ...TURN }), ['print']);
  assert.deepEqual(turnModes({ ...TURN, args: ['--permission-mode', 'plan'] }), ['permission:plan']);
  assert.deepEqual(turnModes({ ...TURN, args: ['--permission-mode=auto'] }), ['permission:auto']);
  assert.deepEqual(turnModes({ ...TURN, args: ['--dangerously-skip-permissions'] }), ['permission:bypassPermissions']);
  assert.deepEqual(turnModes({ ...TURN, interactive: true }), ['interactive']);
  assert.deepEqual(turnModes({ ...TURN, allowedTools: null }), ['unlisted']);
  assert.deepEqual(turnModes({ ...TURN, shell: '/bin/zsh' }), ['print', 'shell:zsh']);
  assert.deepEqual(turnModes({ ...TURN, shell: 'C:\\Program Files\\Git\\bin\\bash.exe' }), ['print', 'shell:bash']);
  assert.deepEqual(turnModes({ ...TURN, interactive: true, args: ['--permission-mode', 'plan'] }), [], 'two modes at once is neither');
  // shell:<x> is fed by ANY turn that ran that shell (ruling 2026-12-25): a permission turn, or one that is no one mode's
  assert.deepEqual(turnModes({ ...TURN, args: ['--permission-mode', 'plan'], shell: '/bin/bash' }), ['permission:plan', 'shell:bash']);
  assert.deepEqual(turnModes({ ...TURN, interactive: true, allowedTools: null, shell: '/bin/zsh' }), ['shell:zsh']);
});

test('a quaude half and a native half of one scenario report one cell, against upstream, in either order', () => {
  for (const order of [['quaude', 'native'], ['native', 'quaude']]) {
    const l = ledger();
    for (const label of order) l.note(label, side(`/bin/${label}`, READ, 'one'), [[READ, true]]);
    assert.equal(l.records.length, 1, order.join(' then '));
    assert.deepEqual(l.records[0], { row: 'tool:Read:print', subject: 'quaude', verdict: 'match', reference: 'upstream',
      referenceOutput: { text: 'one', isError: false }, driverFiles: ['test/fidelity/matrix/providers.test.cjs'] });
    assert.equal(l.pending.size, 0);
  }
});

test('an alias reports as the tool the carve registers it under (KillShell is TaskStop)', () => {
  const l = ledger();
  l.note('quaude', side('/bin/q', KILL, 'gone'), [[KILL, true]]);
  l.note('native', side('/bin/n', KILL, 'gone'), [[KILL, true]]);
  assert.deepEqual(l.records.map((r) => r.row), ['tool:TaskStop:print']);
});

test('canonNames folds aliases, and THROWS on a key that names two different tools', () => {
  const tools = (o) => new Map(Object.entries(o).map(([name, aliases]) => [name, { name, aliases }]));
  const c = canonNames(tools({ Agent: ['Task'], TaskStop: ['KillShell', 'KillBash', null], Read: [] }));
  assert.deepEqual([...c].sort(), [['Agent', 'Agent'], ['KillBash', 'TaskStop'], ['KillShell', 'TaskStop'], ['Read', 'Read'],
    ['Task', 'Agent'], ['TaskStop', 'TaskStop']]);
  assert.throws(() => canonNames(tools({ A: ['X'], B: ['X'] })), /X names both A and B/);
  assert.throws(() => canonNames(tools({ A: ['B'], B: [] })), /B names both B and A/);
  assert.deepEqual([...canonNames(tools({ A: ['A'] }))], [['A', 'A']], 'an alias that is its own name names one tool');
});

test('quaude that fails its check, or whose turn has a finding of its own, diverges, naming both answers', () => {
  const l = ledger();
  l.note('quaude', side('/bin/q', READ, 'two'), [[READ, false]]);
  l.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  l.note('quaude', side('/bin/q', READ, 'one', { args: ['--permission-mode', 'plan'] }), [[READ, true]], ['quaude: the turn exited 1']);
  l.note('native', side('/bin/n', READ, 'one', { args: ['--permission-mode', 'plan'] }), [[READ, true]]);
  assert.deepEqual(l.records.map((r) => [r.row, r.verdict]), [['tool:Read:print', 'diverge'], ['tool:Read:permission:plan', 'diverge']]);
  assert.match(l.records[0].detail, /quaude answered \{"text":"two".*native \{"text":"one"/);
  assert.match(l.records[1].detail, /the turn: quaude: the turn exited 1/);
});

test('a turn the harness timeout cut: native\'s reports nothing; quaude\'s, where native finished, is a hang (red)', () => {
  const cut = (x) => ({ ...x, timedOut: true });
  const both = ledger();
  both.note('quaude', cut(side('/bin/q', READ, 'one')), [[READ, true]], ['quaude: the turn exited 1']);
  both.note('native', cut(side('/bin/n', READ, 'one')), [[READ, true]]);
  assert.equal(both.records.length, 0, 'native never finished (its check passing notwithstanding): no reference, no cell');
  const nativeCut = ledger();
  nativeCut.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  nativeCut.note('native', cut(side('/bin/n', READ, 'one')), [[READ, true]]);
  assert.equal(nativeCut.records.length, 0, 'a native turn the harness cut is no reference even for a quaude that finished');
  const hang = ledger();
  hang.note('quaude', cut(side('/bin/q', READ, '')), [[READ, false]], ['quaude: the turn exited 1']);
  hang.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  assert.deepEqual(hang.records.map((r) => [r.row, r.verdict]), [['tool:Read:print', 'diverge']]);
  assert.match(hang.records[0].detail, /quaude hung: its turn did not finish within the harness's budget, which native's finished within/);
  assert.doesNotMatch(hang.records[0].detail, /the turn: /, 'the detail names the hang, not a turn finding');
});

test('NOTHING is reported without a native half, when native moved, or for a mode the controls never declared', () => {
  const l = ledger();
  l.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  assert.equal(l.records.length, 0, 'no native half: the reference never ran');
  l.note('native', side('/bin/n', READ, 'one', { allowedTools: 'Read,Write' }), [[READ, true]]);
  assert.equal(l.records.length, 0, 'native ran ANOTHER scenario (other --allowedTools): no pair');
  const moved = ledger();
  moved.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  moved.note('native', side('/bin/n', READ, 'three'), [[READ, false]]);
  assert.equal(moved.records.length, 0, 'native failed its own check: the recording is not upstream\'s answer here');
  const undeclared = ledger({ declaredOf: () => new Set(['interactive']) });
  undeclared.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  undeclared.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  assert.equal(undeclared.records.length, 0, 'a print turn of a call whose controls declare only interactive');
  const nativeTurn = ledger();
  nativeTurn.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  nativeTurn.note('native', side('/bin/n', READ, 'one'), [[READ, true]], ['native: a Keychain lookup missed the stub']);
  assert.equal(nativeTurn.records.length, 0, 'native\'s check passed but its turn has a finding: no reference');
  // THE DECLARED-MODE ASYMMETRY: a half noted before any control declared the mode is not kept, so the other half, noted
  // once it is declared, waits for a partner that never comes (no report, never a one-sided one)
  const declared = new Set();
  const late = ledger({ declaredOf: () => declared });
  late.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  declared.add('print');
  late.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  assert.equal(late.records.length, 0, 'quaude noted before its control declared print');
  assert.equal(late.pending.size, 1, 'native\'s half stays pending');
  const off = ledger({ enabled: () => false });
  off.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  off.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  assert.equal(off.records.length + off.pending.size, 0, 'CLODE_MATRIX_OUT unset: nothing kept, nothing reported');
});

test('a native that is not the pinned provider, or a row the carve does not have, THROWS', () => {
  const stale = ledger({ versionOf: () => '2.1.353' });
  stale.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  assert.throws(() => stale.note('native', side('/bin/n', READ, 'one'), [[READ, true]]), /is 2\.1\.353, not the pinned 2\.1\.337/);
  const noRow = ledger({ declaredOf: () => new Set(['unlisted']) });
  noRow.note('quaude', side('/bin/q', READ, 'one', { allowedTools: null }), [[READ, true]]);
  assert.throws(() => noRow.note('native', side('/bin/n', READ, 'one', { allowedTools: null }), [[READ, true]]),
    /tool:Read:unlisted .* is not one of the carve's tool rows/);
  assert.throws(() => ledger().note('quaude', { raw: {} }, [[READ, true]]), /give the SIDE driveTool returned/);
  assert.throws(() => ledger().note('naude', side('/bin/q', READ, 'one'), [[READ, true]]), /quaude's or native's/);
});

test('the default reporter writes the record through reportCell, bound to the driver file', () => {
  const dir = tmp();
  const prev = process.env.CLODE_MATRIX_OUT;
  process.env.CLODE_MATRIX_OUT = dir;
  try {
    const l = makeToolCellLedger({ catalogOf: () => CATALOG, versionOf: () => PIN, pin: () => PIN, declaredOf: () => new Set(['print']) });
    l.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
    l.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  } finally { if (prev === undefined) delete process.env.CLODE_MATRIX_OUT; else process.env.CLODE_MATRIX_OUT = prev; }
  const recs = readResults(dir);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].row, 'tool:Read:print');
  assert.equal(recs[0].platform, hostPlatform());
  assert.deepEqual(recs[0].driverFiles, ['test/fidelity/matrix/providers.test.cjs']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ==========================================================================
// A REAL TOOL DRIVER, run as the suite runs it
// ==========================================================================
// WebFetch: one call, one quaude turn and its native twin (~20 s with a warm build). The child builds its own quaude
// (built-binary's stable cache), and reads its --debug logs through driveTool; this file runs no session itself. Needs
// tjs and the pinned native that runs here; a child whose quaude test skipped skips this, naming why.
function liveSkip() {
  if (process.platform === 'win32') return 'webfetch.test.cjs skips on win32 (openssl)';
  const { rgOracle, rgOracleSkip } = require('../../provider-resolve.cjs');
  if (!rgOracle(process.env)) return rgOracleSkip(process.env);
  return require('../../node-shim-helper.cjs').tjsPath() ? null : 'no tjs engine (CLODE_TJS) to build a quaude with';
}
function runDriver(file, env) {
  // NODE_TEST_CONTEXT dropped: under it a nested `node --test` reports to this runner, not as TAP
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd: REPO, encoding: 'utf8',
    env: { ...base, ...env }, timeout: 900000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const QUAUDE_TEST = /^ok \d+ - WebFetch in a built quaude[^\n]*/m;

test('a tool driver run with CLODE_MATRIX_OUT reports its cell; with quaude skipped it writes nothing, though native ran', async (t) => {
  const why = liveSkip();
  if (why) { t.skip(why); return; }
  const file = path.join('test', 'fidelity', 'webfetch.test.cjs');
  const ran = tmp();
  const r = runDriver(file, { CLODE_MATRIX_OUT: ran });
  assert.equal(r.status, 0, r.out.slice(-3000));
  const q = QUAUDE_TEST.exec(r.out);
  assert.ok(q, `the child ran no quaude test:\n${r.out.slice(-3000)}`);
  if (/# SKIP/.test(q[0])) { t.skip(`the child's quaude test skipped: ${q[0]}`); return; }
  const recs = readResults(ran);
  assert.deepEqual(recs.map((x) => [x.row, x.subject, x.platform, x.verdict, x.reference]),
    [['tool:WebFetch:print', 'quaude', hostPlatform(), 'match', 'upstream']], JSON.stringify(recs, null, 1));
  assert.deepEqual(recs[0].driverFiles, ['test/fidelity/webfetch.test.cjs']);

  const skipped = tmp();
  const s = runDriver(file, { CLODE_MATRIX_OUT: skipped, CLODE_QUAUDE: path.join(skipped, 'no-such-quaude') });
  assert.equal(s.status, 0, s.out.slice(-3000));
  assert.match(s.out, /# SKIP .*no-such-quaude/, 'the quaude test skipped');
  assert.match(s.out, /^ok \d+ - native fetches the same page/m, 'the native twin ran');
  assert.deepEqual(readResults(skipped), [], 'a skipped quaude half reports nothing');
  for (const d of [ran, skipped]) fs.rmSync(d, { recursive: true, force: true });
});

// ==========================================================================
// THE FIDELITY DIFFERENTIALS (Task 7b): one test runs the reference and quaude, and reports through
// test/fidelity/matrix/differential.cjs, from the test's own assertions. Two shapes: judgeCells (inline assertions)
// and guardCells (a guard's gate). Proven on synthetic inputs with the reporter injected, then live on
// slash-command-diff (naude the reference).
// ==========================================================================
const { judgeCells, guardCells, HUNG, UNNAMEABLE } = require('./differential.cjs');
function diff(o = {}) {
  const records = [];
  const spec = { rows: ['slash:/status', 'recipe:H2'], reference: 'naude', referenceOutput: 'ref', report: (r) => records.push(r),
    enabled: () => true, pin: () => PIN, callerFile: () => 'test/fidelity/x.test.cjs', ...o };
  return { records, spec };
}
const failWith = (m) => () => assert.fail(m);
const cells = (records) => records.map((r) => [r.row, r.verdict, r.reference, r.detail]);

test('judgeCells: one record per row, match when every check passed, bound to the calling test', () => {
  const { records, spec } = diff();
  judgeCells(spec, { reference: () => {}, subject: () => {} });
  assert.deepEqual(cells(records), [['slash:/status', 'match', 'naude', undefined], ['recipe:H2', 'match', 'naude', undefined]]);
  assert.deepEqual(records[0].driverFiles, ['test/fidelity/x.test.cjs']);
  assert.equal(records[0].subject, 'quaude');
});

test('judgeCells: a failed subject check is diverge with its message, and the test still fails with it', () => {
  const { records, spec } = diff();
  assert.throws(() => judgeCells(spec, { subject: failWith('quaude printed X, naude Y') }), /quaude printed X, naude Y/);
  assert.deepEqual(cells(records).map((c) => c.slice(0, 2)), [['slash:/status', 'diverge'], ['recipe:H2', 'diverge']]);
  assert.match(records[0].detail, /quaude printed X, naude Y/);
});

test('judgeCells: a reference that failed its check, or was cut by the harness timeout, reports NOTHING', () => {
  const a = diff();
  assert.throws(() => judgeCells(a.spec, { reference: failWith('naude produced nothing'), subject: () => {} }), /naude produced nothing/);
  assert.deepEqual(a.records, []);
  const b = diff({ referenceTimedOut: true });
  judgeCells(b.spec, {});
  assert.deepEqual(b.records, [], 'a reference that never finished gave no answer to judge against');
});

test('judgeCells: quaude cut by the timeout where the reference finished is a hang: diverge (red)', () => {
  const { records, spec } = diff({ subjectTimedOut: true });
  assert.throws(() => judgeCells(spec, { subject: failWith('quaude -p /status did not finish') }));
  assert.deepEqual(records.map((r) => [r.verdict, r.detail]), [['diverge', HUNG], ['diverge', HUNG]]);
});

// A FAILURE IS NEVER NAMED (Task 7b review): the gate reads a diverge whose detail a named.json `matches` reads as
// that named divergence. A failed subject check, a hang, or a guard VIOLATION worded in the divergence's own words
// ("quaude ran the host rg": the very regression rg-differential guards) would read named while its test is red.
test('a failure is never named: no subject failure, hang or VIOLATION detail is read by the row\'s named.json entry', () => {
  const { compileNamed } = require('./gate.cjs');
  const named = compileNamed(require('./named.json')).named;
  const readsNamed = (row, detail) => [...named].some(([k, e]) => (k === row || k.startsWith(`${row}|`)) && e.matches.test(detail));
  // the fixed failure words themselves are read by NO entry
  for (const [k, e] of named) for (const d of [HUNG, UNNAMEABLE]) assert.ok(!e.matches.test(d), `${k} reads ${JSON.stringify(d)}`);
  const row = 'env:USE_BUILTIN_RIPGREP';
  const a = diff({ rows: [row], reference: 'upstream', referenceVersion: PIN });
  assert.throws(() => judgeCells(a.spec, { subject: failWith('quaude ran the host rg: it must answer every rg itself') }), /ran the host rg/,
    'the test still fails with its own words');
  assert.deepEqual(a.records.map((r) => [r.verdict, r.detail]), [['diverge', UNNAMEABLE]]);
  const b = diff({ rows: [row], reference: 'upstream', referenceVersion: PIN, subjectTimedOut: true });
  assert.throws(() => judgeCells(b.spec, { subject: failWith('quaude ran the host rg') }));
  const g = [];
  guardCells({ rows: [row], reference: 'upstream', referenceVersion: () => PIN, report: (x) => g.push(x), enabled: () => true,
    pin: () => PIN, callerFile: () => 'test/fidelity/y.test.cjs' })({ verdict: 'VIOLATION', examined: 9, findings: ['quaude ran the host rg'] });
  for (const r of [...a.records, ...b.records, ...g]) {
    assert.equal(r.verdict, 'diverge');
    assert.ok(!readsNamed(r.row, r.detail), `a failure reads named: ${r.detail}`);
  }
  // a failure in words no entry reads keeps them; the { diverges } a test exists to observe stays readable
  const c = diff({ rows: [row], reference: 'upstream', referenceVersion: PIN });
  assert.throws(() => judgeCells(c.spec, { subject: failWith('quaude invoked the PATH rg (the tripwire fired)') }));
  assert.equal(c.records[0].detail, 'quaude invoked the PATH rg (the tripwire fired)');
});

test('judgeCells: a divergence the test exists to observe is reported with its detail, and the test passes', () => {
  const { records, spec } = diff({ rows: ['env:USE_BUILTIN_RIPGREP'], reference: 'upstream', referenceVersion: PIN });
  judgeCells(spec, { subject: () => ({ diverges: 'native ran the host rg; quaude ran its own' }) });
  assert.deepEqual(cells(records), [['env:USE_BUILTIN_RIPGREP', 'diverge', 'upstream', 'native ran the host rg; quaude ran its own']]);
  const named = require('./named.json')['env:USE_BUILTIN_RIPGREP'];
  assert.match(records[0].detail, new RegExp(named.matches), 'the wording named.json\'s entry reads');
  assert.throws(() => judgeCells(diff().spec, { subject: () => 'diverges' }), /returns nothing, or \{ diverges/);
});

test('judgeCells THROWS on a row rows-golden.json does not have, and on an upstream reference that is not the pin', () => {
  assert.throws(() => judgeCells(diff({ rows: ['slash:/no-such-command'] }).spec, {}), /slash:\/no-such-command is not a row/);
  assert.throws(() => judgeCells(diff({ rows: [] }).spec, {}), /non-empty array/);
  assert.throws(() => judgeCells(diff({ reference: 'upstream', referenceVersion: '2.1.358' }).spec, {}), /2\.1\.358, not the pinned 2\.1\.337/);
  const off = diff({ reference: 'upstream', referenceVersion: '2.1.358', enabled: () => false });
  judgeCells(off.spec, {});
  assert.deepEqual(off.records, [], 'matrix off: nothing recorded, and no instrument refused');
});

test('guardCells: OK is match, VIOLATION diverge; BROKEN, SKIP or a finding about the reference report NOTHING', () => {
  const run = (r, o = {}) => {
    const records = [];
    guardCells({ rows: ['recipe:D6'], reference: 'upstream', referenceVersion: () => PIN, referenceFinding: /never settled on native/,
      report: (x) => records.push(x), enabled: () => true, pin: () => PIN, callerFile: () => 'test/fidelity/y.test.cjs', ...o })(r);
    return records;
  };
  assert.deepEqual(cells(run({ verdict: 'OK', examined: 2000, findings: [] })), [['recipe:D6', 'match', 'upstream', undefined]]);
  const v = run({ verdict: 'VIOLATION', examined: 2000, findings: ['resize: step "narrow" never settled on quaude within 30000 ms'] });
  assert.deepEqual(v.map((r) => [r.verdict, r.detail]), [['diverge', 'resize: step "narrow" never settled on quaude within 30000 ms']]);
  assert.deepEqual(v[0].driverFiles, ['test/fidelity/y.test.cjs'], 'the test that made the hook, not test/guard.cjs');
  assert.deepEqual(run({ verdict: 'VIOLATION', examined: 2000, findings: ['resize: step "boot" never settled on native within 9 ms'] }), []);
  assert.deepEqual(run({ verdict: 'BROKEN', examined: 3, findings: [] }), []);
  assert.deepEqual(run({ verdict: 'SKIP', examined: 0, findings: [] }), []);
  assert.throws(() => run({ verdict: 'OK', examined: 2000, findings: [] }, { referenceVersion: () => '2.1.358' }), /not the pinned/);
});

// interactive-frame-diff (Task 7b review): a quaude frame that never settled, or never came, where the reference's
// did, is quaude's finding, so recipe:F6 reads red; a reference capture failure throws (nothing judged, no cell).
test('a frame scene where quaude never settled reports F6 diverge; the reference never settling throws', () => {
  const FD = require('../../frame-diff.cjs');
  const G = require('../../guard.cjs');
  const frame = () => {
    const cells = [];
    for (let y = 0; y < 4; y++) cells.push(Array.from({ length: 80 }, (_, x) => ({ c: String.fromCharCode(0x41 + (x % 26)), w: 1, f: '0:-1', b: '0:-1', a: 0, l: null })));
    return { format: 1, cols: 80, rows: 4, links: true, cells };
  };
  const judge = (f) => {
    const records = [];
    const s = FD.settleScene(f, 'scene');
    const r = G.checkGate({ name: 'prov-frame-scene', floor: 200, read: () => s, scan: FD.scanScene });
    guardCells({ rows: ['recipe:F6'], reference: 'upstream', referenceVersion: () => PIN, referenceFinding: FD.SCENE_REFERENCE_FINDING,
      report: (x) => records.push(x), enabled: () => true, pin: () => PIN, callerFile: () => 'test/fidelity/interactive-frame-diff.test.cjs' })(r);
    return records.map((x) => [x.row, x.verdict, x.detail]);
  };
  assert.deepEqual(judge({ ref: frame(), sub: frame(), settled: { ref: true, sub: true } }), [['recipe:F6', 'match', undefined]]);
  const hung = judge({ ref: frame(), sub: frame(), settled: { ref: true, sub: false } });
  assert.deepEqual(hung.map((c) => c.slice(0, 2)), [['recipe:F6', 'diverge']]);
  assert.match(hung[0][2], /^quaude's frame never settled \(scene\)/);
  assert.match(judge({ ref: frame(), sub: null, settled: { ref: true, sub: false } })[0][2], /^quaude's capture produced no frame/);
  assert.throws(() => judge({ ref: frame(), sub: frame(), settled: { ref: false, sub: true } }), /the reference's was taken at its step's cap/);
  assert.throws(() => judge({ ref: null, sub: frame(), settled: { ref: false, sub: true } }), /the reference produced no frame/);
});

test('guardTests hands the live gate\'s result to onGate, never the control\'s and never a skip\'s', () => {
  const G = require('../../guard.cjs');
  const seen = [], tests = [];
  const h = { test: (name, fn) => tests.push([name, fn]), assert };
  const mk = (name, read) => G.defineGuard({ name, read, scan: ({ n }) => ({ findings: n ? [] : ['x'], examined: 1 }), control: () => ({ n: 0 }) });
  G.guardTests(mk('prov-hook-live', () => ({ n: 1 })), h, { onGate: (r) => seen.push(r.verdict) });
  G.guardTests(mk('prov-hook-skip', () => ({ skip: 'absent here' })), h, { onGate: (r) => seen.push(r.verdict) });
  for (const [, fn] of tests) fn({ skip: () => {} });
  assert.deepEqual(seen, ['OK']);
});

// slash-command-diff, live: naude and quaude each run `-p /status` from the staged pinned provider (~1 min). Needs tjs
// and CLODE_PROVIDER_BIN; a child whose test skipped skips this, naming why.
test('slash-command-diff run with CLODE_MATRIX_OUT reports slash:/status and recipe:H2 against naude', async (t) => {
  if (!require('../../node-shim-helper.cjs').tjsPath()) { t.skip('no tjs engine (CLODE_TJS)'); return; }
  if (!process.env.CLODE_PROVIDER_BIN) { t.skip('no CLODE_PROVIDER_BIN'); return; }
  const ran = tmp();
  const r = runDriver(path.join('test', 'fidelity', 'slash-command-diff.test.cjs'), { CLODE_MATRIX_OUT: ran });
  assert.equal(r.status, 0, r.out.slice(-3000));
  const line = /^ok \d+ - slash-command dispatch[^\n]*/m.exec(r.out);
  assert.ok(line, `the child ran no slash-command test:\n${r.out.slice(-3000)}`);
  if (/# SKIP/.test(line[0])) { t.skip(`the child's test skipped: ${line[0]}`); return; }
  const recs = readResults(ran);
  assert.deepEqual(recs.map((x) => [x.row, x.subject, x.platform, x.verdict, x.reference]),
    [['slash:/status', 'quaude', hostPlatform(), 'match', 'naude'], ['recipe:H2', 'quaude', hostPlatform(), 'match', 'naude']],
    JSON.stringify(recs, null, 1));
  assert.deepEqual(recs[0].driverFiles, ['test/fidelity/slash-command-diff.test.cjs']);
  fs.rmSync(ran, { recursive: true, force: true });
});
