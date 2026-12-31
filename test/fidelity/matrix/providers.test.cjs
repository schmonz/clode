'use strict';
// providers.test.cjs — the tests that already judge quaude against a reference REPORT the cells they judge
// (fidelity-matrix Task 7), and report nothing when they did not judge.
//
// WHY BOTH HALVES. A provider is only as honest as its pairing: a record is a claim that the subject did what the
// reference did, so it must exist exactly when that comparison ran. The tool drivers (Task 7a) judge quaude against
// native's RECORDED answers and hold native to the same recording in a twin test, so their cell is reported only when
// both halves ran in one process (test/lib/tool-driver.cjs noteToolCells). Proven here two ways:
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
const { makeToolCellLedger, PINNED, turnModes, canonNames } = require('../../lib/tool-driver.cjs');
const { answeredLog } = require('../../../scripts/lib/tool-result.cjs');
const { readMarks, readResults, hostPlatform } = require('./report-cell.cjs');

const { judgeCells, guardCells, reportVerdict, hung, HUNG } = require('./differential.cjs');
const { judge, standing } = require('./model.cjs');
const { builtNaude, naudeNotHere } = require('../../lib/built-binary.cjs');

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

// Final review I7: call A matched; native timed out on call B, which quaude got wrong; the cell was green.
test('a declared call that was never judged holds back its row, whatever the row\'s other calls said', () => {
  const B = { name: 'Read', input: { file_path: '/w/b.txt' }, id: 'toolu_prov_read_b' };
  const owes = [];
  const key = (m) => JSON.stringify([m.file, m.subject, m.row, m.call, m.mode]);
  const marks = { owe: (m) => owes.push(m), settled: (m) => { const at = owes.findIndex((o) => key(o) === key(m)); assert.notEqual(at, -1, 'judged what was never owed'); owes.splice(at, 1); } };
  const run = (nativeOfB) => {
    owes.length = 0;
    const l = ledger({ marks, referenceBin: () => '/bin/n' });
    const FILE = 'test/fidelity/matrix/providers.test.cjs';
    l.owe('native', [READ], TURN, FILE);
    assert.deepEqual(owes, [], 'native is the reference, no subject');
    l.owe('quaude', [READ], TURN, FILE);
    l.owe('quaude', [B], { ...TURN, env: ['X'] }, FILE);
    assert.deepEqual(owes.map((o) => [o.row, o.call, o.mode]), [['tool:Read:print', READ.id, 'print'], ['tool:Read:print', B.id, 'print']]);
    l.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
    l.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
    l.note('quaude', side('/bin/q', B, 'wrong', { env: ['X'] }), [[B, false]]);
    if (nativeOfB) l.note('native', { ...side('/bin/n', B, 'two', { env: ['X'] }), ...nativeOfB.side }, [[B, nativeOfB.same]]);
    const records = l.records.map((r) => ({ ...r, platform: 'p' }));
    return standing(records, owes.map((o) => ({ ...o, platform: 'p' })));
  };
  for (const cut of [{ side: { timedOut: true }, same: true }, { side: {}, same: false }, null]) {
    const s = run(cut);
    assert.deepEqual([s.kept, s.held.map((h) => h.because)], [[], ['toolu_prov_read_b (print) of test/fidelity/matrix/providers.test.cjs was never judged']], JSON.stringify(cut));
  }
  const judged = run({ side: {}, same: true });
  assert.deepEqual([judged.kept.map((r) => r.verdict), owes], [['match', 'diverge'], []]);
  // nothing is owed where no reference is meant to run, nor by a call whose controls claimed no mode of the turn
  const none = ledger({ marks, referenceBin: () => null });
  none.owe('quaude', [READ], TURN, 'f');
  ledger({ marks, referenceBin: () => '/bin/n', declaredOf: () => new Set(['interactive']) }).owe('quaude', [READ], TURN, 'f');
  assert.deepEqual(owes, []);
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

// M8: a tool cell's diverge is the failure of the driver's own test, unless the driver pins that answer.
test('a tool diverge is never named, whatever its words, except an answer the driver pins', () => {
  const half = (l, ...v) => { l.note('quaude', side('/bin/q', READ, 'two'), [[READ, false, ...v]]); l.note('native', side('/bin/n', READ, 'one'), [[READ, true]]); return l.records[0]; };
  const entry = { because: 'known', matches: /answered/ };
  const [plain, pinned] = [half(ledger()), half(ledger(), PINNED)];
  assert.deepEqual([plain, pinned].map((r) => [r.verdict, r.failed, stateOf(r, entry)]), [['diverge', true, 'red'], ['diverge', undefined, 'named']]);
  const cut = ledger();
  cut.note('quaude', { ...side('/bin/q', READ, 'two'), timedOut: true }, [[READ, false, PINNED]]);
  cut.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  assert.equal(cut.records[0].failed, true, 'a hang is a failure even where the answer is pinned');
  assert.throws(() => ledger().note('quaude', side('/bin/q', READ, 'one'), [[READ, true, PINNED]]), /only where same is false/);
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

// NAUDE BESIDE QUAUDE (Task 8d): two subjects, one native turn, two cells, and neither's fate in the other's.
const halves = (l) => l.records.map((r) => [r.row, r.subject, r.verdict]).sort();
test('naude and quaude are each judged against the ONE native half, whatever order the three were noted in', () => {
  for (const order of [['quaude', 'native', 'naude'], ['naude', 'quaude', 'native'], ['native', 'naude', 'quaude']]) {
    const l = ledger();
    for (const label of order) l.note(label, side(`/bin/${label}`, READ, 'one'), [[READ, true]]);
    assert.deepEqual(halves(l), [['tool:Read:print', 'naude', 'match'], ['tool:Read:print', 'quaude', 'match']], order.join(', '));
    for (const r of l.records) assert.deepEqual([r.reference, r.referenceOutput], ['upstream', { text: 'one', isError: false }]);
  }
});

test('one subject that diverges, hangs or never ran leaves the other\'s cell as it was', () => {
  for (const [bad, good] of [['naude', 'quaude'], ['quaude', 'naude']]) {
    const diverges = ledger();
    diverges.note(good, side('/bin/g', READ, 'one'), [[READ, true]]);
    diverges.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
    diverges.note(bad, side('/bin/b', READ, 'two'), [[READ, false]]);
    assert.deepEqual(halves(diverges), [['tool:Read:print', 'naude', bad === 'naude' ? 'diverge' : 'match'],
      ['tool:Read:print', 'quaude', bad === 'quaude' ? 'diverge' : 'match']]);
    assert.match(diverges.records.find((r) => r.subject === bad).detail, new RegExp(`^.*${bad} answered \\{"text":"two".*native \\{"text":"one"`));
    const hangs = ledger();
    hangs.note(bad, { ...side('/bin/b', READ, ''), timedOut: true }, [[READ, false]], [`${bad}: the turn exited 1`]);
    hangs.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
    hangs.note(good, side('/bin/g', READ, 'one'), [[READ, true]]);
    assert.equal(hangs.records.find((r) => r.subject === good).verdict, 'match');
    assert.match(hangs.records.find((r) => r.subject === bad).detail, new RegExp(`${bad} hung: its turn did not finish within the harness's budget`));
    const alone = ledger();   // the other was skipped, its build failed, or it is no target here
    alone.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
    alone.note(good, side('/bin/g', READ, 'one'), [[READ, true]]);
    assert.deepEqual(halves(alone), [['tool:Read:print', good, 'match']]);
  }
  const none = ledger();
  for (const label of ['quaude', 'naude']) none.note(label, side(`/bin/${label}`, READ, 'one'), [[READ, true]]);
  assert.deepEqual(none.records, [], 'no native half: neither has a reference');
});

test('judgeCells and guardCells name naude as the subject, in its hang too', () => {
  const m = diff({ subject: 'naude', rows: ['env:USE_BUILTIN_RIPGREP'], reference: 'upstream', referenceVersion: PIN });
  judgeCells(m.spec, {});
  assert.deepEqual(m.records.map((r) => [r.subject, r.verdict]), [['naude', 'match']]);
  const h = diff({ subject: 'naude', rows: ['recipe:D6'], reference: 'upstream', referenceVersion: PIN, subjectTimedOut: true });
  assert.throws(() => judgeCells(h.spec, { subject: failWith('late') }), /late/);
  assert.deepEqual(h.records.map((r) => [r.subject, r.verdict, r.detail]), [['naude', 'diverge', hung('naude')]]);
  const g = [];
  guardCells({ subject: 'naude', rows: ['recipe:D6'], reference: 'upstream', referenceVersion: () => PIN, report: (x) => g.push(x),
    enabled: () => true, pin: () => PIN, callerFile: () => 'test/fidelity/y.test.cjs' })({ verdict: 'VIOLATION', examined: 9, findings: ['naude\'s frame never settled (x)'] });
  assert.deepEqual(g.map((r) => [r.subject, r.verdict]), [['naude', 'diverge']]);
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
  assert.equal(late.pending.size, 0, 'no quaude half waits');
  assert.equal(late.natives.size, 1, 'native\'s half is kept, for a subject that is noted later');
  const off = ledger({ enabled: () => false });
  off.note('quaude', side('/bin/q', READ, 'one'), [[READ, true]]);
  off.note('native', side('/bin/n', READ, 'one'), [[READ, true]]);
  assert.equal(off.records.length + off.pending.size + off.natives.size, 0, 'CLODE_MATRIX_OUT unset: nothing kept, nothing reported');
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
  assert.throws(() => ledger().note('claude', side('/bin/q', READ, 'one'), [[READ, true]]), /quaude's, naude's or native's/);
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
  const { rgOracle, rgOracleSkip } = require('../../lib/provider-resolve.cjs');
  if (!rgOracle(process.env)) return rgOracleSkip(process.env);
  return require('../../lib/node-shim-helper.cjs').tjsPath() ? null : 'no tjs engine (CLODE_TJS) to build a quaude with';
}
function runDriver(file, env) {
  // NODE_TEST_CONTEXT dropped: under it a nested `node --test` reports to this runner, not as TAP
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd: REPO, encoding: 'utf8',
    env: { ...base, ...env }, timeout: 900000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const QUAUDE_TEST = /^ok \d+ - WebFetch in a built quaude[^\n]*/m;

test('a tool driver run with CLODE_MATRIX_OUT reports a cell per subject; with quaude skipped it writes none of quaude\'s, though native and naude ran', async (t) => {
  const why = liveSkip();
  if (why) { t.skip(why); return; }
  const file = path.join('test', 'fidelity', 'webfetch.test.cjs');
  // the children judge the naude built here; where naude is no target, or none can be built, they report nothing of it
  const n = naudeNotHere() ? {} : builtNaude();
  // Under test/run.mjs a child finds the run's shared naude itself, WITH the version it gave once. Handed only the path, each child
  // started one more cold naude to ask again: gigabytes, and over 60 s on a 7 GB runner (CI 52048460188).
  const naudeEnv = n.path && !process.env.CLODE_TEST_RUN_TMP ? { CLODE_NAUDE: n.path } : {};
  const naudeCells = n.path ? [['tool:WebFetch:print', 'naude', hostPlatform(), 'match', 'upstream']] : [];
  const ran = tmp();
  const r = runDriver(file, { CLODE_MATRIX_OUT: ran, ...naudeEnv });
  assert.equal(r.status, 0, r.out.slice(-3000));
  const q = QUAUDE_TEST.exec(r.out);
  assert.ok(q, `the child ran no quaude test:\n${r.out.slice(-3000)}`);
  if (/# SKIP/.test(q[0])) { t.skip(`the child's quaude test skipped: ${q[0]}`); return; }
  const recs = readResults(ran);
  assert.deepEqual(recs.map((x) => [x.row, x.subject, x.platform, x.verdict, x.reference]),
    [['tool:WebFetch:print', 'quaude', hostPlatform(), 'match', 'upstream'], ...naudeCells], JSON.stringify(recs, null, 1));
  assert.deepEqual(recs[0].driverFiles, ['test/fidelity/webfetch.test.cjs']);

  const skipped = tmp();
  const s = runDriver(file, { CLODE_MATRIX_OUT: skipped, ...naudeEnv, CLODE_QUAUDE: path.join(skipped, 'no-such-quaude') });
  assert.equal(s.status, 0, s.out.slice(-3000));
  assert.match(s.out, /# SKIP .*no-such-quaude/, 'the quaude test skipped');
  assert.match(s.out, /^ok \d+ - native fetches the same page/m, 'the native twin ran');
  assert.deepEqual(readResults(skipped).map((x) => [x.row, x.subject, x.platform, x.verdict, x.reference]), naudeCells,
    'a skipped quaude half reports nothing, and takes nothing from naude\'s');
  for (const d of [ran, skipped]) fs.rmSync(d, { recursive: true, force: true });
});

// ==========================================================================
// THE FIDELITY DIFFERENTIALS (Task 7b): one test runs the reference and quaude, and reports through
// test/fidelity/matrix/differential.cjs, from the test's own assertions. Two shapes: judgeCells (inline assertions)
// and guardCells (a guard's gate). Proven on synthetic inputs with the reporter injected, then live on
// slash-command-diff (naude the reference).
// ==========================================================================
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

test('judgeCells: a command the reference refused is no reference for its slash: row, only for the row about dispatch', () => {
  const REFUSAL = "/status isn't available in this environment.";
  const a = diff({ referenceOutput: REFUSAL });
  assert.throws(() => judgeCells(a.spec, {}), /the reference refused the command .*nothing here judges slash:\/status/);
  assert.deepEqual(a.records, []);
  const b = diff({ rows: ['recipe:H2'], referenceOutput: REFUSAL });
  judgeCells(b.spec, {});
  assert.deepEqual(cells(b.records).map((c) => c.slice(0, 2)), [['recipe:H2', 'match']]);
  assert.throws(() => reportVerdict({ ...a.spec, rows: ['slash:/status'], referenceOutput: { text: REFUSAL } }, { verdict: 'match' }), /refused the command/);
});

test('judgeCells: quaude cut by the timeout where the reference finished is a hang: diverge (red)', () => {
  const { records, spec } = diff({ subjectTimedOut: true });
  assert.throws(() => judgeCells(spec, { subject: failWith('quaude -p /status did not finish') }));
  assert.deepEqual(records.map((r) => [r.verdict, r.detail]), [['diverge', HUNG], ['diverge', HUNG]]);
});

// A FAILURE IS NEVER NAMED (Task 7b review): the gate reads a diverge whose detail a named.json `matches` reads as
// that named divergence. A failed subject check, a hang, or a guard VIOLATION worded in the divergence's own words
// ("quaude ran the host rg": the very regression rg-differential guards) would read named while its test is red.
// Its record says `failed`, and the model names no such record: the provider never asks named.json, so an entry written
// after the cell was recorded names the divergence it describes and still no failure.
const RG_ENTRY = () => require('./gate.cjs').compileNamed(JSON.parse(fs.readFileSync(path.join(__dirname, 'named.json'), 'utf8'))).named.get('env:USE_BUILTIN_RIPGREP');
const stateOf = (r, entry = RG_ENTRY()) => judge([{ ...r, identity: { drivers: 'd' }, source: 's' }], { drivers: 'd' }, entry).state;
test('a failure is never named: a subject failure, a hang and a VIOLATION in the entry\'s own words stay red', () => {
  const row = 'env:USE_BUILTIN_RIPGREP';
  const a = diff({ rows: [row], reference: 'upstream', referenceVersion: PIN });
  assert.throws(() => judgeCells(a.spec, { subject: failWith('quaude ran the host rg: it must answer every rg itself') }), /ran the host rg/,
    'the test still fails with its own words');
  assert.deepEqual(a.records.map((r) => [r.verdict, r.failed, r.detail]), [['diverge', true, 'quaude ran the host rg: it must answer every rg itself']], 'the record keeps the failure\'s words');
  const b = diff({ rows: [row], reference: 'upstream', referenceVersion: PIN, subjectTimedOut: true });
  assert.throws(() => judgeCells(b.spec, { subject: failWith('quaude ran the host rg') }));
  const g = [];
  guardCells({ rows: [row], reference: 'upstream', referenceVersion: () => PIN, report: (x) => g.push(x), enabled: () => true,
    pin: () => PIN, callerFile: () => 'test/fidelity/y.test.cjs' })({ verdict: 'VIOLATION', examined: 9, findings: ['quaude ran the host rg'] });
  for (const r of [...a.records, ...b.records, ...g]) assert.deepEqual([r.verdict, stateOf(r), stateOf(r, { because: 'a later entry', matches: /./ })], ['diverge', 'red', 'red'], r.detail);
  // the { diverges } a test exists to observe is named, by an entry written before it or after
  const c = diff({ rows: [row], reference: 'upstream', referenceVersion: PIN });
  judgeCells(c.spec, { subject: () => ({ diverges: 'native ran the host rg; quaude ran its own' }) });
  assert.deepEqual([stateOf(c.records[0]), stateOf(c.records[0], undefined), stateOf(c.records[0], { because: 'x', matches: /quaude ran its own/ })], ['named', 'named', 'named']);
});

test('judgeCells: a divergence the test exists to observe is reported with its detail, and the test passes', () => {
  const { records, spec } = diff({ rows: ['env:USE_BUILTIN_RIPGREP'], reference: 'upstream', referenceVersion: PIN });
  judgeCells(spec, { subject: () => ({ diverges: 'native ran the host rg; quaude ran its own' }) });
  assert.deepEqual(cells(records), [['env:USE_BUILTIN_RIPGREP', 'diverge', 'upstream', 'native ran the host rg; quaude ran its own']]);
  assert.equal(stateOf(records[0]), 'named', 'the wording named.json\'s entry reads');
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

test('conditions open the detail of every record, a match\'s included, and a failure\'s', () => {
  const conditions = 'renderer: fullscreen on both sides';
  const a = diff({ conditions });
  judgeCells(a.spec, {});
  assert.deepEqual(a.records.map((r) => [r.verdict, r.detail]), [['match', conditions], ['match', conditions]]);
  const b = diff({ conditions, rows: ['env:USE_BUILTIN_RIPGREP'], reference: 'upstream', referenceVersion: PIN });
  assert.throws(() => judgeCells(b.spec, { subject: failWith('quaude ran the host rg') }));
  assert.deepEqual(b.records.map((r) => [r.verdict, r.detail, stateOf(r)]), [['diverge', `${conditions}; quaude ran the host rg`, 'red']]);
  const c = diff({ conditions: () => conditions });
  judgeCells(c.spec, {});
  assert.equal(c.records[0].detail, conditions, 'a function is asked when the record is made');
});

// interactive-frame-diff (Task 7b review): a quaude frame that never settled, or never came, where the reference's
// did, is quaude's finding, so recipe:F6 reads red; a reference capture failure throws (nothing judged, no cell).
test('a frame scene where quaude never settled reports F6 diverge; the reference never settling throws', () => {
  const FD = require('../../lib/frame-diff.cjs');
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

// Final review C-I2: a refused debug log was thrown from the guard's read(), so the gate failed, its hook was never called, and
// the row's other provider kept it green.
test('a scene whose quaude had its debug log refused reports F6 diverge, so the row is red although another provider matched', () => {
  const FD = require('../../lib/frame-diff.cjs');
  const G = require('../../guard.cjs');
  const frame = () => ({ format: 1, cols: 80, rows: 4, links: true, cells: Array.from({ length: 4 }, () => Array.from({ length: 80 },
    (_, x) => ({ c: String.fromCharCode(0x41 + (x % 26)), w: 1, f: '0:-1', b: '0:-1', a: 0, l: null }))) });
  const records = [];
  const cellsOf = (file) => guardCells({ rows: ['recipe:F6'], reference: 'upstream', referenceVersion: () => PIN, referenceFinding: FD.SCENE_REFERENCE_FINDING,
    report: (x) => records.push(x), enabled: () => true, pin: () => PIN, callerFile: () => file });
  const gate = (o) => G.checkGate({ name: 'prov-frame-refused', floor: 200, read: () => ({ ref: frame(), sub: frame(), what: 'scene', ...o }), scan: FD.scanScene });
  cellsOf('test/fidelity/interactive-render-diff.test.cjs')(gate({}));
  const refused = gate({ refused: new Error('says what it must not: shim fault: zlib.gzipSync not implemented') });
  cellsOf('test/fidelity/interactive-frame-diff.test.cjs')(refused);
  assert.equal(refused.verdict, 'VIOLATION');
  assert.deepEqual(records.map((r) => r.verdict), ['match', 'diverge']);
  assert.match(records[1].detail, /^quaude's debug log was refused: .*zlib\.gzipSync/);
  assert.equal(judge(records.map((r) => ({ ...r, identity: { e: 1 } })), { e: 1 }).state, 'red');
});
// the two gates read their captures that way: neither throws the refusal out of its read()
test('the frame and session gates hand a refused debug log to their scan', () => {
  for (const f of ['interactive-frame-diff', 'interactive-session-diff']) {
    const src = fs.readFileSync(path.join(__dirname, '..', `${f}.test.cjs`), 'utf8');
    assert.doesNotMatch(src, /throw \S*\.refused/, f);
    assert.match(src, /refused: (?:s|CAPS\[name\])\.refused/, f);
  }
});

// driveTool rejects on quaude's debug log before its caller can note the turn's cells.
test('a quaude whose debug log driveTool refuses has its half noted as failed first: its row diverges once native\'s is in', async (t) => {
  const { rgOracle, rgOracleSkip } = require('../../lib/provider-resolve.cjs');
  const native = rgOracle(process.env);
  if (process.platform === 'win32' || !native) { t.skip(native ? 'the fake quaude is a shell script' : rgOracleSkip(process.env)); return; }
  const { driveTool, noteToolCells } = require('../../lib/tool-driver.cjs');
  const { assertFailsOnMissingOutput, toolResultText } = require('../../../scripts/lib/tool-result.cjs');
  const { readMarks } = require('./report-cell.cjs');
  const USE = { name: 'Read', input: { file_path: '/w/refused.txt' }, id: 'toolu_prov_refused' };
  const readOne = (m) => toolResultText(m, USE.id).includes('one');
  assertFailsOnMissingOutput(readOne, USE);
  const [dir, out] = [tmp(), tmp()];
  const quaude = path.join(dir, 'quaude');
  fs.writeFileSync(quaude, '#!/bin/sh\nwhile [ "$1" != --debug-file ]; do shift; done\n'
    + 'printf "%s\\n" "2026-11-23T13:25:21.281Z [DEBUG] started" "2026-11-23T13:25:21.281Z [ERROR] Error: node-shim: zlib.gzipSync not implemented" > "$2"\n', { mode: 0o755 });
  const prev = process.env.CLODE_MATRIX_OUT;
  process.env.CLODE_MATRIX_OUT = out;
  try {
    await assert.rejects(driveTool({ tool: USE, quaude, nativeSkip: 'its half is noted below' }), /shim fault/);
    assert.deepEqual(readMarks(out).owed.filter((o) => !o.whole).map((o) => [o.subject, o.row, o.call]), [['quaude', 'tool:Read:print', USE.id]], 'owed until native is in');
    const its = side(native, USE, 'one');
    noteToolCells('native', its, [[USE, readOne(its.raw)]]);
    assert.deepEqual(readMarks(out).owed.filter((o) => !o.whole), []);
  } finally { if (prev === undefined) delete process.env.CLODE_MATRIX_OUT; else process.env.CLODE_MATRIX_OUT = prev; }
  const [rec, ...more] = readResults(out);
  assert.deepEqual([rec.row, rec.subject, rec.verdict, rec.failed, more], ['tool:Read:print', 'quaude', 'diverge', true, []]);
  assert.match(rec.detail, /shim fault: .*zlib\.gzipSync/);
  for (const d of [dir, out]) fs.rmSync(d, { recursive: true, force: true });
});

// THE CONPTY RULE IS NEVER SILENT (Task 8c review): a match that rests on it says so in the cell, where and on how many.
test('a scene that matched only because a merged blank was let through says so in the F6 match, which names what was observed', () => {
  const FD = require('../../lib/frame-diff.cjs');
  const G = require('../../guard.cjs');
  const { rendererConditions } = require('../../lib/stated-renderer.cjs');
  const frame = (blank, screen) => ({ format: 'clode-frame-v1', cols: 40, rows: 6, links: true, conpty: true, screen,
    cells: Array.from({ length: 6 }, () => Array.from({ length: 40 }, (_, x) => ({ c: x === 9 ? ' ' : 'a', w: 1,
      f: x < 9 ? 'yellow' : x === 9 ? blank : 'grey', b: '0:-1', a: 0, l: null }))) });
  const detailOf = (ref, sub) => {
    const records = [];
    const r = G.checkGate({ name: 'the-scene', floor: 200, read: () => ({ ref, sub, what: 'x' }), scan: FD.scanScene });
    guardCells({ rows: ['recipe:F6'], reference: 'upstream', referenceVersion: () => PIN, referenceFinding: FD.SCENE_REFERENCE_FINDING,
      conditions: () => rendererConditions(ref, sub), report: (x) => records.push(x), enabled: () => true, pin: () => PIN,
      callerFile: () => 'test/fidelity/interactive-frame-diff.test.cjs' })(r);
    assert.deepEqual(records.map((x) => x.verdict), ['match']);
    return records[0].detail;
  };
  const merged = frame('yellow', null);
  for (let y = 1; y < 6; y++) merged.cells[y][9].f = 'grey';
  assert.equal(detailOf(frame('grey', null), merged),
    'renderer: fullscreen asked of both sides (CLAUDE_CODE_NO_FLICKER=1), not observed on the reference or quaude; the-scene: '
    + '1 blank(s) differ only in foreground, not counted: consistent with ConPTY merging a colour run over them (row 0 col 9)');
  assert.equal(detailOf(frame('grey', 'alternate'), frame('grey', 'alternate')), 'renderer: fullscreen on both sides (CLAUDE_CODE_NO_FLICKER=1)');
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

// A FAULT IN NAUDE'S CAPTURE IS NAUDE'S (Task 8d fix round 1): the two files that capture both subjects in one before(),
// run whole over stand-in captures (stand-in-captures.cjs: no pty, no binary).
function standIn(file, naude) {
  const out = tmp();
  const r = runDriver(path.join('test', 'fidelity', file), { CLODE_MATRIX_OUT: out, STAND_IN_NAUDE: naude,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(path.join(__dirname, 'stand-in-captures.cjs').replace(/\\/g, '/'))}` });
  const line = (re) => (r.out.split('\n').find((l) => /^(not )?ok /.test(l) && re.test(l)) || 'no such test');
  const recs = readResults(out).map((x) => [x.row, x.subject, x.verdict, x.detail]);
  fs.rmSync(out, { recursive: true, force: true });
  return { ...r, line, recs };
}
const FRAMES_FILE = 'interactive-frame-diff.test.cjs', SESSIONS_FILE = 'interactive-session-diff.test.cjs';
const GATES = { [FRAMES_FILE]: ['tui-initial-frame-cells', 'tui-prompt-wide-glyphs', 'tui-reply-hyperlinks', 'tui-reply-wraps'],
  [SESSIONS_FILE]: ['session-type-edit', 'session-resize', 'session-scroll', 'session-slash-menu'] };

test('a harness fault in naude\'s capture fails naude\'s own tests, by its own words, and no gate of quaude\'s', () => {
  for (const [file, gates] of Object.entries(GATES)) {
    const well = standIn(file, 'paints');
    assert.equal(well.status, 0, `the stand-ins pass:\n${well.out.slice(-3000)}`);
    assert.deepEqual(new Set(well.recs.map((x) => `${x[1]} ${x[2]}`)), new Set(['quaude match', 'naude match']), file);
    const r = standIn(file, 'fault');
    for (const g of gates) assert.match(r.line(new RegExp(`guard gate: ${g}$`)), /^ok /, `${file}: ${g}\n${r.out.slice(-3000)}`);
    for (const l of r.out.split('\n').filter((x) => /^(not )?ok .* - naude /.test(x))) assert.match(l, /^not ok /, 'failed, never skipped');
    assert.match(r.out, /^not ok .* - naude /m);
    assert.match(r.out, /the stand-in mock failed to start/);
    assert.deepEqual(new Set(r.recs.map((x) => `${x[1]} ${x[2]}`)), new Set(['quaude match']), 'naude was not judged: no cell');
  }
});

test('a naude that produced no session where native did is a D6 diverge, not a missing reference', () => {
  const r = standIn(SESSIONS_FILE, 'none');
  assert.match(r.line(/guard gate: session-resize$/), /^ok /);
  assert.match(r.line(/ - naude repaints/), /^not ok /);
  const mine = r.recs.filter((x) => x[1] === 'naude');
  assert.deepEqual(mine.map((x) => x.slice(0, 3)), [['recipe:D6', 'naude', 'diverge']], r.out.slice(-3000));
  assert.match(mine[0][3], /a capture produced no session \(native: true, naude: false\)/);
});

// slash-command-diff, live: naude and quaude each run `-p /status` from the staged pinned provider (~1 min). Needs tjs
// and CLODE_PROVIDER_BIN; a child whose test skipped skips this, naming why.
test('slash-command-diff run with CLODE_MATRIX_OUT reports recipe:H2 alone, against naude: a refusal says nothing of what /status does', async (t) => {
  if (!require('../../lib/node-shim-helper.cjs').tjsPath()) { t.skip('no tjs engine (CLODE_TJS)'); return; }
  if (!process.env.CLODE_PROVIDER_BIN) { t.skip('no CLODE_PROVIDER_BIN'); return; }
  const ran = tmp();
  const r = runDriver(path.join('test', 'fidelity', 'slash-command-diff.test.cjs'), { CLODE_MATRIX_OUT: ran });
  assert.equal(r.status, 0, r.out.slice(-3000));
  const line = /^ok \d+ - slash-command dispatch[^\n]*/m.exec(r.out);
  assert.ok(line, `the child ran no slash-command test:\n${r.out.slice(-3000)}`);
  if (/# SKIP/.test(line[0])) { t.skip(`the child's test skipped: ${line[0]}`); return; }
  const recs = readResults(ran);
  assert.deepEqual(recs.map((x) => [x.row, x.subject, x.platform, x.verdict, x.reference]),
    [['recipe:H2', 'quaude', hostPlatform(), 'match', 'naude']],
    JSON.stringify(recs, null, 1));
  assert.deepEqual(recs[0].driverFiles, ['test/fidelity/slash-command-diff.test.cjs']);
  fs.rmSync(ran, { recursive: true, force: true });
});

// ==========================================================================
// THE NODE API ROWS (Task 7c): node-shim-differential's judgment (test/shim-differential/judge.cjs) filed per API, and
// shim-surface's missing members, reported through node-api-cells.cjs. Synthetic runs, the real judge.
// ==========================================================================
const { judge: judgeShim, apiCells } = require('../../shim-differential/judge.cjs');
const { reportNodeApiCells, missingMemberCells, goldenNodeRows } = require('./node-api-cells.cjs');
const { rowOfApi, nodeApiRowId, NODE_API_PROVIDERS } = require('./rows/node-api.cjs');
const NODE_VERSION = 'v26.15.0';

// known-divergences for these cases: one listed field, of fs.rmSync's second case
const KNOWN_RM = { 'fs.rmSync(b)': { 'r.x': { cause: 'DIFF-RM' } } };
const knownOf = (K) => ({ leafOf: require('../../shim-differential/known.cjs').leafOf, knownPair: (id, leaf) => (K[id] && K[id][leaf]) || null,
  pairsOn: () => Object.entries(K).flatMap(([id, ls]) => Object.entries(ls).map(([leaf, k]) => ({ id, leaf, cause: k.cause }))) });
// answers: { '<case id>': [node's r, quaude's r (undefined: it wrote none), node's second r (default: the first)] }
function shimRun(answers, { K = {}, plan = {}, ours = {}, node1 = {}, node2 = {}, fifo = true } = {}) {
  const cases = Object.keys(answers).map((id) => ({ id, api: id.replace(/[( ].*/, ''), args: [], ...(plan.of || {})[id] }));
  const side = (pick, o) => ({ done: true, timedOut: false, code: 0, stderr: '', ...o,
    results: Object.fromEntries(Object.entries(answers).map(([id, a]) => [id, pick(a)]).filter(([, r]) => r !== undefined).map(([id, r]) => [id, { id, r }])) });
  const judged = judgeShim({ platform: 'darwin', known: knownOf(K),
    plan: { cases, findings: plan.findings || [], uncovered: plan.uncovered || [], capped: plan.capped || [], truncated: plan.truncated || [] },
    runs: { node1: side((a) => a[0], node1), ours: side((a) => a[1], ours), node2: side((a) => (a.length > 2 ? a[2] : a[0]), node2), fifo } });
  return { ...apiCells(judged), findings: judged.findings };
}
const verdicts = (r) => Object.fromEntries(Object.entries(r.cells).map(([api, c]) => [api, c.verdict]));
function nodeCells(cells, o = {}) {
  const records = [];
  const r = reportNodeApiCells(cells, { driver: path.join(REPO, NODE_API_PROVIDERS[0]), version: NODE_VERSION,
    report: (spec, v) => records.push({ ...spec, ...v }), ...o });
  return { ...r, records };
}

test('node rows: an API whose every case equals node\'s matches, saying how many ran and what the plan left out', () => {
  const r = shimRun({ 'fs.statSync(a)': [{ x: 1 }, { x: 1 }], 'fs.statSync(b)': [{ x: 2 }, { x: 2 }], 'process.pid (value)': [{ sign: '>0' }, { sign: '>0' }],
    'fs.statSync(c)': [{ typeof: 'object' }, { typeof: 'object' }] },
    { plan: { capped: [{ api: 'fs.statSync', planned: 2, left: 7 }], truncated: [{ api: 'fs.statSync', shapes: 3, from: 4, to: 2 }],
      of: { 'process.pid (value)': { post: 'show' }, 'fs.statSync(c)': { post: 'typeof' } } } });
  assert.deepEqual([r.findings, verdicts(r)], [[], { 'fs.statSync': 'match', 'process.pid': 'match' }]);
  assert.equal(r.cells['fs.statSync'].detail, "3 case(s) equal (1 by type, sign or member names only; the plan's cap left out 7 more; 3 call shape(s) cut to the driver's argument count)");
  assert.equal(r.cells['process.pid'].detail, '1 case(s) equal');
  const { records } = nodeCells(r.cells);
  assert.deepEqual(records.map((x) => [x.rows, x.reference, x.verdict, x.driverFiles]),
    [[['node:fs.statSync'], 'node', 'match', [NODE_API_PROVIDERS[0]]], [['node:process.pid'], 'node', 'match', [NODE_API_PROVIDERS[0]]]]);
  assert.match(records[0].detail, /^node v26\.15\.0: 3 case\(s\) equal/);
});

test('node rows: a KNOWN divergence is a diverge naming its case and cause, though the differential passes', () => {
  const r = shimRun({ 'fs.rmSync(a)': [{ x: 1 }, { x: 1 }], 'fs.rmSync(b)': [{ x: 1 }, { x: 2 }] }, { K: KNOWN_RM });
  assert.deepEqual([r.findings, verdicts(r)], [[], { 'fs.rmSync': 'diverge' }]);
  assert.equal(r.cells['fs.rmSync'].failed, false);
  assert.match(r.cells['fs.rmSync'].detail, /^1 of 2 judged case\(s\) differ from node \(known: DIFF-RM\): fs\.rmSync\(b\) r\.x: node 1, quaude 2/);
});

test('node rows: an unexpected finding never leaves a match: a new divergence, a stale known one, a hole in the plan', () => {
  const fresh = shimRun({ 'fs.statSync(a)': [{ x: 1 }, { x: 2 }], 'os.type()': ['D', 'D'] });
  assert.equal(fresh.findings.length, 1);
  assert.deepEqual(verdicts(fresh), { 'fs.statSync': 'diverge', 'os.type': 'match' });
  assert.equal(fresh.cells['fs.statSync'].failed, true, 'the test fails for it, so it can never read as a named divergence');
  const stale = shimRun({ 'fs.rmSync(b)': [{ x: 1 }, { x: 1 }], 'os.type()': ['D', 'D'] }, { K: KNOWN_RM });
  assert.match(stale.findings.join(), /DIFF-RM no longer diverge/);
  assert.deepEqual(verdicts(stale), { 'fs.rmSync': 'diverge', 'os.type': 'match' });
  assert.match(stale.cells['fs.rmSync'].detail, /no longer diverge.*fs\.rmSync\(b\) r\.x \(DIFF-RM\)/);
  const hole = shimRun({ 'fs.statSync(a)': [{ x: 1 }, { x: 1 }], 'os.type()': ['D', 'D'] },
    { plan: { findings: ['fs.statSync: option "x" is passed as an expression in the carve and has no sample'] } });
  assert.deepEqual(verdicts(hole), { 'os.type': 'match' }, 'the instrument\'s fault is no verdict on quaude');
  const nobodys = shimRun({ 'os.type()': ['D', 'D'] }, { plan: { findings: ['something new went wrong'] } });
  assert.deepEqual(verdicts(nobodys), {}, 'a finding that names no API withholds every match');
  const noFifo = shimRun({ 'fs.statSync(<fifo>)': [1, 1], 'os.type()': ['D', 'D'] }, { fifo: process.platform === 'win32',
    plan: { of: { 'fs.statSync(<fifo>)': { args: [{ path: 'fifo' }] } } } });
  if (process.platform !== 'win32') assert.deepEqual(verdicts(noFifo), { 'os.type': 'match' });
});

// PRESENCE IS NOT BEHAVIOR (controller ruling 2026-12-25), for the differential too: an equal type is not an equal answer.
test('node rows: an API whose equal cases compare only its shape reports nothing; one real answer makes it a match', () => {
  const same = (r) => [r, r];
  const of = { 'os.freemem()': { post: 'sign' }, 'process.argv (value)': { post: 'typeof' }, 'path.win32 (value)': { post: 'keys' } };
  const shape = shimRun({ 'os.freemem()': same({ typeof: 'number', sign: '>0' }), 'process.argv (value)': same({ typeof: 'object', ctor: 'Array' }),
    'path.win32 (value)': same({ keys: { join: 'function' } }), 'util.x()': same({ function: true }), 'stream.y()': same({ ctor: 'Y', own: {} }) }, { plan: { of } });
  assert.deepEqual([shape.findings, verdicts(shape)], [[], {}]);
  assert.deepEqual(shape.shapeOnly, ['os.freemem', 'process.argv', 'path.win32', 'util.x', 'stream.y']);
  assert.match(shape.silent['os.freemem'], /^shape only: its 1 equal case/);
  const other = shimRun({ 'process.argv (value)': [{ typeof: 'object' }, { typeof: 'string' }] }, { plan: { of } });
  assert.deepEqual([verdicts(other), other.shapeOnly], [{ 'process.argv': 'diverge' }, []], 'a shape that differs is a divergence');
  // one equal case that reads an answer, an error or an effect is enough
  const typed = { 'os.a(1)': same({ typeof: 'object' }), 'os.b(1)': same({ typeof: 'object' }) };
  const mixed = shimRun({ ...typed, 'os.a(2)': same('D'), 'os.b(2)': same({ error: { code: 'ENOENT' } }) },
    { plan: { of: Object.fromEntries(['os.a(1)', 'os.b(1)', 'os.b(2)'].map((id) => [id, { post: 'typeof' }])) } });
  assert.deepEqual([verdicts(mixed), mixed.shapeOnly], [{ 'os.a': 'match', 'os.b': 'match' }, []]);
});

test('node rows: every post kind says whether it compares the answer or its shape; an unclassified one is a finding', () => {
  const T = require('../../shim-differential/table.cjs');
  const { makePlan } = require('../../shim-differential/plan.cjs');
  const exec = fs.readFileSync(path.join(REPO, 'test', 'shim-differential', 'exec.cjs'), 'utf8');
  const kinds = [...exec.matchAll(/kind === '(\w+)'/g)].map((m) => m[1]);
  assert.ok(kinds.length > 10, 'exec.cjs post() is still read');
  assert.deepEqual([...new Set(kinds)].filter((k) => !T.POST_KINDS[k]), []);
  const table = { ...T, DRIVERS: { 'os.type': { args: [], post: 'novel' } }, UNCOVERED: {} };
  const plan = makePlan({ inventory: { 'os.type': { sites: 1, shapes: [{ args: [], count: 1 }] } }, values: {}, table });
  assert.deepEqual(plan.findings.length, 1);
  assert.match(plan.findings[0], /^os\.type: described by post 'novel', which table\.cjs POST_KINDS does not classify/);
  const own = makePlan({ inventory: { 'os.type': { sites: 1, shapes: [{ args: [], count: 1 }] } }, values: {},
    table: { ...table, POST_KINDS: { ...T.POST_KINDS, novel: 'value' } } });
  assert.deepEqual(own.findings, [], 'the table it was given is the one that classifies');
});

test('node rows: uncovered, cut, or never judged reports nothing, with why', () => {
  const uncovered = shimRun({ 'os.type()': ['D', 'D'] }, { plan: { uncovered: ['child_process.spawn'] } });
  assert.deepEqual(verdicts(uncovered), { 'os.type': 'match' });
  assert.match(uncovered.silent['child_process.spawn'], /^UNCOVERED/);
  // the harness's timeout cut quaude's run: what finished before it is judged, what it cut is not, not even as a diverge
  const answers = { 'os.type()': ['D', 'D'], 'fs.statSync(a)': [1, 2], 'fs.statSync(b)': [1, undefined], 'fs.rmSync(a)': [1, undefined] };
  const cut = shimRun(answers, { ours: { done: false, timedOut: true } });
  assert.deepEqual(verdicts(cut), { 'os.type': 'match', 'fs.statSync': 'diverge' }, 'a difference seen before the cut is still one');
  assert.match(cut.silent['fs.rmSync'], /^cut: /);
  const equalThenCut = shimRun({ 'os.type()': ['D', 'D'], 'fs.statSync(a)': [1, 1], 'fs.statSync(b)': [1, undefined] }, { ours: { done: false, timedOut: true } });
  assert.match(equalThenCut.silent['fs.statSync'], /^cut: /, 'and a cut case withholds the match');
  assert.match(cut.findings.join('\n'), /^quaude's executor did not finish/m, 'and the differential fails');
  const allCut = shimRun({ 'os.type()': ['D', undefined] }, { ours: { done: false, timedOut: true } });
  assert.deepEqual(verdicts(allCut), {});
  assert.match(allCut.findings.join('\n'), /^quaude's executor did not finish/m, 'a run cut whole reports nothing and fails');
  // node's run cut the same way
  const nodeCut = shimRun({ 'os.type()': ['D', 'D'], 'fs.statSync(a)': [undefined, 1, 1] }, { node1: { done: false, timedOut: true } });
  assert.deepEqual(verdicts(nodeCut), { 'os.type': 'match' });
  // quaude DIED (no timeout): the case it died at is its answer; what came after never ran
  const died = shimRun({ 'os.type()': ['D', 'D'], 'fs.statSync(a)': [1, undefined], 'fs.rmSync(a)': [1, undefined] }, { ours: { done: false, code: 139 } });
  assert.deepEqual(verdicts(died), { 'os.type': 'match', 'fs.statSync': 'diverge' });
  assert.match(died.cells['fs.statSync'].detail, /died at this case/);
  const never = shimRun({ 'os.type()': ['D', undefined], 'fs.rmSync(a)': [1, undefined] }, { ours: { done: false, code: 1 } });
  assert.deepEqual(verdicts(never), {}, 'an executor that never ran a case judged nothing');
  // equal only because nothing was compared: node moved on the only field, or gave the harness no answer
  const moved = shimRun({ 'os.type()': ['D', 'D', 'E'], 'fs.chmodSync(a)': [{ harness: 'EACCES' }, { harness: 'EACCES' }],
    'fs.stat(a)': [{ error: { code: 'DIFF_TIMEOUT' } }, { error: { code: 'DIFF_TIMEOUT' } }] });
  assert.deepEqual([moved.findings, verdicts(moved), moved.shapeOnly], [[], {}, []]);
  assert.match(moved.silent['fs.stat'], /none of its 1 case\(s\) could be judged/);
});

test('node rows: a member node-shim lacks is a diverge, and presence is never a match', () => {
  const cells = missingMemberCells([{ api: 'fs/promises.glob', calls: 0, reads: 2 }, { api: 'fs.promises.glob', calls: 1, reads: 0 }]);
  assert.deepEqual(Object.keys(cells), ['fs/promises.glob'], 'a member of a member is its own module\'s row');
  const { records } = nodeCells(cells, { driver: path.join(REPO, 'test', 'shim', 'shim-surface.test.cjs') });
  assert.deepEqual(records.map((r) => [r.rows, r.verdict, r.driverFiles]), [[['node:fs/promises.glob'], 'diverge', ['test/shim/shim-surface.test.cjs']]]);
  assert.match(records[0].detail, /^node v26\.15\.0: missing from node-shim/);
  assert.deepEqual(missingMemberCells([]), {}, 'no gap says nothing');
});

// shim-surface is red for a gap its golden does not list, so that cell is a FAILURE's: never to be read as named.
test('node rows: a missing member the golden does not list is a failure, and never reads as named', () => {
  const gap = (api) => ({ api, calls: 1, reads: 0 });
  const cells = missingMemberCells([gap('fs.exists'), gap('fs.fchown')], { golden: ['fs.exists'], walled: [gap('http2.connect')] });
  assert.deepEqual(Object.entries(cells).map(([api, c]) => [api, c.verdict, c.failed]),
    [['fs.exists', 'diverge', false], ['fs.fchown', 'diverge', true], ['http2.connect', 'diverge', false]],
    'listed: known, the gate is green for it; not listed: the gate is red; walled: no golden judges it');
  assert.equal(missingMemberCells([gap('fs.exists')])['fs.exists'].failed, true, 'no golden given: nothing is known');
  const entry = { because: 'x', matches: /missing from node-shim/ };
  const written = {};
  reportNodeApiCells(cells, { driver: path.join(REPO, 'test', 'shim', 'shim-surface.test.cjs'), version: NODE_VERSION,
    report: (spec, v) => reportVerdict({ ...spec, enabled: () => true, report: (rec) => { written[rec.row] = rec; } }, v) });
  assert.deepEqual(['node:fs.exists', 'node:fs.fchown'].map((r) => [written[r].detail.includes('missing from node-shim'), stateOf(written[r], entry)]), [[true, 'named'], [true, 'red']]);
});

test('node rows: an API with no row reports nothing and is named; judged + not judged is the whole family', () => {
  const cells = { 'fs.statSync': { verdict: 'match', detail: 'd' }, 'fs.notARow': { verdict: 'match', detail: 'd' } };
  const { records, reported, noRow, note } = nodeCells(cells, { shapeOnly: ['process.pid', 'fs.notARow'] });
  assert.deepEqual([records.length, reported, noRow], [1, ['node:fs.statSync'], ['fs.notARow']]);
  const n = goldenNodeRows().length;
  assert.ok(note.includes(`1 judged here (0 diverge) + 1 shape only + ${n - 2} not = ${n}. Shape only (equal, but no case compares the answer; no cell): process {pid}. Judged with no matrix row: fs.notARow.`), note);
  assert.throws(() => nodeCells(cells, { driver: path.join(REPO, 'test', 'shim', 'node-shim-roundtrip-oracle.test.cjs') }), /not in NODE_API_PROVIDERS/);
  const other = nodeCells(cells, { carveVersion: '2.1.358', pin: () => PIN });
  assert.deepEqual([other.records, other.reported], [[], []], 'another version\'s carve judged other calls');
  assert.match(other.note, /2\.1\.358, not the pinned 2\.1\.337/);
});

test('node rows: formerly missing members each receive one behavioral verdict only when the loader runs', t => {
  const file = 'test/shim/node-shim-member-behavior.test.cjs';
  const out = tmp();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const skipped = runDriver(file, { CLODE_MATRIX_OUT: out, CLODE_TJS: path.join(out, 'absent') });
  assert.equal(skipped.status, 0, skipped.out);
  assert.deepEqual(readResults(out), []);
  assert.deepEqual(readMarks(out), { owed: [], finished: [] });
  if (require('../../lib/node-shim-helper.cjs').skipUnlessTjs(t)) return;

  const ran = runDriver(file, { CLODE_MATRIX_OUT: out });
  assert.equal(ran.status, 0, ran.out);
  const records = readResults(out);
  assert.deepEqual(records.map(r => r.row).sort(), [
    'node:dns.ADDRCONFIG', 'node:dns/promises.Resolver', 'node:fs.exists', 'node:fs.fchown',
    'node:fs/promises.glob', 'node:http.maxHeaderSize',
  ]);
  for (const r of records) {
    assert.deepEqual([r.driverFiles, r.reference, r.node, r.verdict, !!r.failed], [[file], 'node', process.version, 'match', false]);
  }
  assert.deepEqual(readMarks(out), { owed: [], finished: [file] });
});

test('node rows: every spelling reads into the one id, and NODE_API_PROVIDERS is who really reports', () => {
  assert.equal(nodeApiRowId('node:fs', 'stat'), 'node:fs.stat');
  assert.deepEqual(['fs/promises.stat', 'process.env', 'node:sqlite.DatabaseSync', 'fs.promises.glob', 'nodots'].map(rowOfApi),
    ['node:fs/promises.stat', 'node:process.env', 'node:sqlite.DatabaseSync', null, null]);
  assert.deepEqual(goldenNodeRows().filter((r) => rowOfApi(r.slice('node:'.length)) !== r), []);
  const dir = path.join(REPO, 'test');
  // The matrix tests themselves exercise the reporter with synthetic cells.
  const reporters = require('../../lib/discover-tests.cjs')(dir)
    .filter((f) => f !== __filename && f !== path.join(__dirname, 'rigs.test.cjs'))
    .filter((f) => fs.readFileSync(f, 'utf8').includes('reportNodeApiCells('))
    .map((f) => path.relative(REPO, f).split(path.sep).join('/')).sort();
  assert.deepEqual(reporters, NODE_API_PROVIDERS);
});

test('node rows: the default reporter writes the record; a failure cannot be a match', () => {
  const dir = tmp();
  const prev = process.env.CLODE_MATRIX_OUT;
  process.env.CLODE_MATRIX_OUT = dir;
  try {
    reportNodeApiCells({ 'os.type': { verdict: 'match', detail: '1 case(s) equal' } }, { driver: path.join(REPO, NODE_API_PROVIDERS[0]) });
    assert.throws(() => reportVerdict({ rows: ['node:os.type'], reference: 'node' }, { verdict: 'match', failed: true }), /cannot match while its test fails/);
  } finally { if (prev === undefined) delete process.env.CLODE_MATRIX_OUT; else process.env.CLODE_MATRIX_OUT = prev; }
  assert.deepEqual(readResults(dir).map((r) => [r.row, r.subject, r.platform, r.verdict, r.reference, r.detail, r.driverFiles]),
    [['node:os.type', 'quaude', hostPlatform(), 'match', 'node', `node ${process.version}: 1 case(s) equal`, [NODE_API_PROVIDERS[0]]]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a native that did not answer --version throws, and the failure is not kept (task 8g)', { skip: process.platform === 'win32' ? 'a shell-script stand-in' : false }, (t) => {
  const { nativeVersion } = require('../../lib/tool-driver.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-driver-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'native');
  fs.writeFileSync(bin, `#!/bin/sh\n[ -e ${dir}/ok ] || exec sleep 30\necho "2.1.337 (Claude Code)"\n`, { mode: 0o755 });
  assert.throws(() => nativeVersion(bin, { timeoutMs: 300 }), /did not answer --version within 300 ms/);
  fs.writeFileSync(path.join(dir, 'ok'), '');
  assert.equal(nativeVersion(bin), '2.1.337');
});
