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
// Task 7b/7c extend this file with the fidelity differentials and the Node API rows.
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
