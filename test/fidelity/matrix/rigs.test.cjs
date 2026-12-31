'use strict';
require('../../lib/suite-home.cjs').applySuiteHome();
// rigs.test.cjs — the cells a box CI cannot drive records, and the upstream recording they are judged against
// (fidelity-matrix Task 9). WHY: these are the only results in the matrix nobody re-runs on a push, so every way one
// could go on counting after it stopped being true is held here: the tree moved, the driver moved, the pin moved, a CI
// download that fetched nothing hid behind them, or a match was claimed with no observation of upstream.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const G = require('./gate.cjs');
const R = require('./recorded-reference.cjs');
const { evidenceInputs } = require('../../../scripts/lib/evidence-inputs.cjs');
const { readJsonl, readRigResults } = require('./report-cell.cjs');
const { NODE_API_PROVIDERS } = require('./rows/node-api.cjs');
const { defineGuard, guardTests } = require('../../guard.cjs');
const { makeToolCellLedger } = require('../../lib/tool-driver.cjs');
const { answeredLog } = require('../../../scripts/lib/tool-result.cjs');

const REC = require('../../../scripts/ci/fidelity-matrix-record.mjs');
const REPO = path.resolve(__dirname, '..', '..', '..');
const DRIVER = 'test/fidelity/webfetch.test.cjs';
const ROW = 'tool:WebFetch:print';
const CELL = `${ROW}|quaude|netbsd-arm64`;
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-rigs-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
// a call upstream's recording holds, so a record can stand on its answer
const RECORDED = R.recordingOf(R.readObservations().find((x) => x.file === DRIVER && x.mode === 'print'));
const ID = { ...evidenceInputs(REPO, [DRIVER]), reference: RECORDED.answer };
const record = (o = {}) => ({ row: ROW, subject: 'quaude', platform: 'netbsd-arm64', verdict: 'match', reference: 'recorded:darwin-arm64',
  recording: RECORDED, identity: ID, driverFiles: [DRIVER],
  date: '2026-12-26T00:00:00.000Z', source: 'rig:netbsd-arm64:abc', ...o });
const write = (dir, platform, records) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${platform}.jsonl`), records.map((r) => `${JSON.stringify(r)}\n`).join('')); };
const inputs = (o) => ({ golden: { rows: [ROW] }, named: {}, baseline: { green: [CELL] }, generated: { rows: [ROW], broken: [] },
  identityNow: G.identityOfRecord(), notTarget: () => null, platforms: ['netbsd-arm64'], subjects: ['quaude'], pinnedNode: 'x', runningNode: 'x', ...o });

test('recorded results from the committed directory are judged stale when libexec changes', (t) => {
  const dir = tmp(t);
  write(dir, 'netbsd-arm64', [record()]);
  const fresh = inputs(G.resultInputs(null, readRigResults(dir)));
  assert.deepEqual(G.buildReport(fresh).greens, [CELL], 'the tree it ran on: green');
  assert.deepEqual(G.checkRatchet(fresh).annotations, []);

  write(dir, 'netbsd-arm64', [record({ identity: { ...ID, quaude: '0'.repeat(64) } })]);
  const stale = inputs(G.resultInputs(null, readRigResults(dir)));
  const r = G.buildReport(stale);
  assert.deepEqual([r.greens, r.stale], [[], [CELL]], 'another libexec: stale, so unmeasured');
  const g = G.checkRatchet(stale);
  assert.deepEqual(g.findings, [], 'a stale rig never turns the gate red');
  assert.ok(g.annotations.some((a) => /rig netbsd-arm64: 1 of 1 recorded cell\(s\) stale.*fidelity-matrix-record\.mjs --platform netbsd-arm64/.test(a)), g.annotations.join('\n'));
});

test('a fresh red a rig committed on a blessed cell is the gate\'s finding', () => {
  const g = G.checkRatchet(inputs(G.resultInputs(null, [{ platform: 'netbsd-arm64', records: [record({ verdict: 'diverge', detail: 'x' })] }])));
  assert.match(g.findings.join('\n'), /baseline cell tool:WebFetch:print\|quaude\|netbsd-arm64 is fresh red/);
});

test('the committed rig results never hide a CI download that fetched nothing', (t) => {
  const empty = tmp(t);
  const g = G.checkRatchet(inputs(G.resultInputs(empty, [{ platform: 'netbsd-arm64', records: [record()] }])));
  assert.equal(g.examined, 0);
  assert.match(g.findings[0], /holds no reportCell records/);
});

// THE PAIRING WITH A RECORDED HALF, on synthetic sides (test/fidelity/matrix/providers.test.cjs has the live one).
const READ = { name: 'Read', input: { file_path: '/w/a.txt' }, id: 'toolu_rig_read' };
const TURN = { args: [], allowedTools: 'Read', scripted: 'Read', interactive: false, after: [], switches: {}, env: [], settings: [], shell: null };
const side = (bin, text, turn = {}) => ({ turn: { ...TURN, bin, ...turn }, raw: answeredLog(READ, text), results: { [READ.id]: null } });
const HERE = 'test/fidelity/matrix/rigs.test.cjs';
const observation = (o = {}) => ({ row: 'tool:Read:print', call: READ.id, mode: 'print', file: HERE, same: true, timedOut: false, turnFindings: [],
  scenario: R.scenarioOf({ file: HERE, calls: [READ.id], turn: TURN }), answer: { text: 'one', isError: false }, upstream: 'p', platform: 'darwin-arm64',
  drivers: 'd', date: 'then', ...o });
function rig(observations, o = {}) {
  const records = [], silent = [];
  const l = makeToolCellLedger({ report: (r) => records.push(r), enabled: () => true, declaredOf: () => new Set(['print']),
    catalogOf: () => { throw new Error('a rig has no upstream carve to ask'); }, versionOf: () => 'p', pin: () => 'p',
    recorded: { ...R, observing: () => false, usingRecorded: () => true, unjudged: (w) => silent.push(w),
      lookup: (k) => R.lookup(k, { observations, pin: () => 'p', drivers: () => 'd' }) }, ...o });
  return { ...l, records, silent };
}

test('a rig\'s half is judged against upstream\'s recorded half, and says which recording', () => {
  const l = rig([observation()]);
  l.note('quaude', side('/q', 'one'), [[READ, true]]);
  l.note('quaude', side('/q', 'two'), [[READ, false]]);
  assert.deepEqual(l.records.map((r) => [r.row, r.verdict, r.reference, r.recording]),
    [['tool:Read:print', 'match', R.REFERENCE, R.recordingOf(observation())], ['tool:Read:print', 'diverge', R.REFERENCE, R.recordingOf(observation())]]);
  assert.match(l.records[1].detail, /quaude answered \{"text":"two".*native \{"text":"one"/);
});

test('a rig\'s turn that hung diverges; the subject\'s own finding never reads as a match', () => {
  const l = rig([observation()]);
  l.note('quaude', { ...side('/q', 'one'), timedOut: true }, [[READ, true]]);
  l.note('quaude', side('/q', 'one'), [[READ, true]], ['quaude: the turn exited 1']);
  assert.deepEqual(l.records.map((r) => r.verdict), ['diverge', 'diverge']);
  assert.match(l.records[0].detail, /quaude hung/);
});

test('no observation, a stale one, another scenario, or an upstream that failed its own check: no cell, and why', () => {
  const cases = [[[], /no recorded darwin-arm64 observation of toolu_rig_read/],
    [[observation({ upstream: 'older' })], /stale: it is of upstream older, and the pin is p/],
    [[observation({ drivers: 'moved' })], /stale: test\/fidelity\/matrix\/rigs\.test\.cjs or something it uses changed/],
    [[observation({ scenario: 'other' })], /another scenario/],
    [[observation({ same: false })], /did not pass its check/],
    [[observation({ timedOut: true })], /did not pass its check/]];
  for (const [obs, why] of cases) {
    const l = rig(obs);
    l.note('quaude', side('/q', 'one'), [[READ, true]]);
    assert.deepEqual(l.records, [], String(why));
    assert.equal(l.silent.length, 1);
    assert.match(l.silent[0], why);
  }
});

// Review I1 (2026-12-26): the VM's combined print turn judged one of its 44 calls and said nothing of the rest, since its
// process had run only one call's controls.
test('a rig judges every call the recording holds, whichever controls its process ran; one it does not hold needs them', () => {
  const undeclared = { declaredOf: () => new Set() };
  const l = rig([observation()], undeclared);
  l.note('quaude', side('/q', 'two'), [[READ, false]]);
  assert.deepEqual([l.records.map((r) => r.verdict), l.silent], [['diverge'], []]);
  const none = rig([], undeclared);
  none.note('quaude', side('/q', 'one'), [[READ, true]]);
  assert.deepEqual([none.records, none.silent], [[], []], 'a mode no control claimed and upstream was never asked: no cell to miss');
});

test('a call the run never judged leaves its row no match, and is named; a diverge stands', () => {
  const second = observation({ call: 'toolu_rig_other' });
  const judged = (verdict, o = observation()) => record({ row: 'tool:Read:print', verdict, driverFiles: [HERE], recording: R.recordingOf(o) });
  const both = { observations: [observation(), second] };
  const run = (records, files = [HERE], o = both) => { const gaps = REC.coverage(records, files, o); return { missing: gaps.missing.map((x) => x.call), rows: REC.withoutUnproven(records, gaps).map((r) => `${r.row} ${r.verdict}`) }; };
  assert.deepEqual(run([judged('match'), judged('match', second)]), { missing: [], rows: ['tool:Read:print match', 'tool:Read:print match'] });
  assert.deepEqual(run([judged('match'), record()]), { missing: ['toolu_rig_other'], rows: [`${ROW} match`] }, 'the row whose other call was lost reads nothing; another row is untouched');
  assert.deepEqual(run([judged('diverge')]).rows, ['tool:Read:print diverge']);
  assert.deepEqual(run([], [DRIVER]).missing, [], 'only the files that ran owe calls');
});

// Review N3: shim-surface reports only what is missing, so when it was killed nothing contradicted the other test's match.
test('a node:* test that never finished leaves no node:* row a match, from this run or an earlier one', () => {
  const differential = 'test/shim/node-shim-differential.test.cjs';
  const surface = 'test/shim/shim-surface.test.cjs';
  const node = (o) => record({ row: 'node:fs.stat', reference: 'node', recording: undefined, driverFiles: [differential], ...o });
  const gaps = (files, finished) => REC.coverage([], files, { observations: [], finished });
  const records = [node(), node({ row: 'node:fs.glob', verdict: 'diverge' }), record()];
  const kept = (g) => REC.withoutUnproven(records, g).map((r) => `${r.row} ${r.verdict}`);
  assert.deepEqual(gaps([differential, surface], [differential]).unfinished, [surface]);
  assert.deepEqual(kept(gaps([differential, surface], [differential])), ['node:fs.glob diverge', `${ROW} match`]);
  assert.deepEqual(kept(gaps([surface], [])), ['node:fs.glob diverge', `${ROW} match`], 'the match is of an earlier run');
  assert.equal(kept(gaps([differential, surface], [differential, surface])).length, 3);
  assert.equal(kept(gaps([DRIVER], [])).length, 3, 'a run of no node:* test owes that family nothing');
});

test('a node:* provider says it finished once it has judged, with cells or none, and not when it judged nothing', () => {
  const { reportNodeApiCells } = require('./node-api-cells.cjs');
  const said = [];
  const report = (carveVersion) => reportNodeApiCells({}, { driver: path.join(REPO, 'test', 'shim', 'shim-surface.test.cjs'), carveVersion, pin: () => '1.0.0', rows: [], report() {}, finished: (f) => said.push(f) });
  report('2.0.0');
  assert.deepEqual(said, [], 'a carve of another version: nothing was judged');
  report('1.0.0');
  assert.deepEqual(said, ['test/shim/shim-surface.test.cjs']);
});

test('a moved shim driver replaces only its own historical records, even when it judged nothing', () => {
  const names = ['node-shim-differential.test.cjs', 'node-shim-member-behavior.test.cjs', 'shim-surface.test.cjs'];
  const prior = (file) => Object.freeze(record({ driverFiles: Object.freeze([file]) }));
  const old = names.map(name => prior(`test/${name}`));
  const other = prior('test/unmoved.test.cjs');
  for (const [i, name] of names.entries()) {
    const driver = `test/shim/${name}`;
    assert.ok(NODE_API_PROVIDERS.includes(driver));
    const sameName = prior(`test/other/${name}`);
    const before = Object.freeze([...old, sameName, other]);
    const kept = [...old.filter(r => r !== old[i]), sameName, other];
    const fresh = record({ driverFiles: [driver], verdict: 'diverge' });
    const files = [driver, 'test/shim/unmoved.test.cjs'];
    assert.deepEqual(new Set(REC.mergeRecords(before, [fresh], files)), new Set([...kept, fresh]));
    assert.deepEqual(new Set(REC.mergeRecords(before, [], files)), new Set(kept));
    assert.match(REC.leftStanding(before, files, records => {
      assert.deepEqual(records, [old[i]], 'judge the original historical identity without rewriting its driver');
      return new Map([[ROW, 'green']]);
    }), /still holds 1 green/);
  }
});

// Review N4: the recorder stopped before writing when it had no record, and the file went on saying green.
test('a run that judged nothing takes the earlier greens of its tests with it, and says so; one that never got to judge says what it left', () => {
  const old = [record(), record({ row: 'tool:Read:print', driverFiles: [HERE] })];
  const after = REC.withoutUnproven(REC.mergeRecords(old, [], [DRIVER]), { missing: [], unfinished: [] });
  assert.deepEqual(after.map((r) => r.row), ['tool:Read:print']);
  const st = (rs) => new Map(rs.map((r) => [r.row, 'green']));
  assert.ok(REC.deltaLines(st(old), st(after)).includes(`  ${ROW}: green -> unmeasured`));
  assert.match(REC.leftStanding(old, [DRIVER], st), /still holds 1 green cell\(s\) from an earlier run.*NOT check/);
  assert.equal(REC.leftStanding(old, ['test/other.test.cjs'], st), null);
  assert.equal(REC.leftStanding(old, [DRIVER], () => new Map([[ROW, 'stale']])), null, 'a stale one claims nothing');
});

const LIVE_DRIVER = 'test/fidelity/interactive-live-turn.test.cjs';
const LIVE_PLATFORM = 'darwin-arm64';
const ACCOUNT_SENTINEL = 'synthetic-account@example.invalid';
const liveRecord = (o) => record({ row: 'recipe:G2', platform: LIVE_PLATFORM, reference: 'upstream',
  recording: undefined, identity: evidenceInputs(REPO, [LIVE_DRIVER]), driverFiles: [LIVE_DRIVER],
  source: `rig:${LIVE_PLATFORM}:abc`, ...o });
const fileBytes = (file) => fs.existsSync(file) ? fs.readFileSync(file) : null;
const recordResult = (file, a, records, extra) => {
  const lines = [];
  const status = REC.recordResult({ runs: [], unjudged: [], records, os: 'synthetic', node: 'synthetic', seconds: 0, ...extra }, a, {
    file, rel: path.basename(file), commit: 'a'.repeat(40),
    before: fs.existsSync(file) ? readJsonl(file) : [], print: (line) => lines.push(line),
  });
  return { status, output: lines.join('\n') };
};
const liveArgs = { platform: LIVE_PLATFORM, realToken: true, files: [LIVE_DRIVER] };

for (const [prior, old] of [['absent', null], ['stale', liveRecord({ identity: {} })], ['green', liveRecord()]]) {
  test(`a live attempt that judged nothing preserves the result file (prior state: ${prior})`, (t) => {
    const dir = tmp(t);
    const file = path.join(dir, `${LIVE_PLATFORM}.jsonl`);
    if (old) fs.writeFileSync(file, ` ${JSON.stringify(old)}\n\n`);
    const readBefore = fileBytes(file);

    const { status, output } = recordResult(file, liveArgs, []);
    const readAfter = fileBytes(file);
    assert.deepEqual(readAfter, readBefore);
    assert.notEqual(status, 0);
    assert.match(output, /no new live measurement.*historical/i);
    assert.equal(/still holds 1 green cell.*NOT check/.test(output), prior === 'green');
  });
}

test('a measured live red replaces the earlier green and withholds the screen detail', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, `${LIVE_PLATFORM}.jsonl`);
  write(dir, LIVE_PLATFORM, [liveRecord()]);
  const fresh = liveRecord({ verdict: 'diverge', date: '2026-12-27T00:00:00.000Z', detail: ACCOUNT_SENTINEL });
  const { status, output } = recordResult(file, liveArgs, [fresh], { runs: [{ id: 'live', status: 1, seconds: 0 }] });
  const saved = fs.readFileSync(file, 'utf8');
  const measured = JSON.parse(saved);
  assert.notEqual(status, 0);
  assert.match(output, /green -> red/);
  assert.equal(measured.verdict, 'diverge');
  assert.equal(measured.date, fresh.date);
  assert.deepEqual(measured.identity, fresh.identity);
  assert.match(measured.detail, /withheld/);
  assert.ok(!saved.includes(ACCOUNT_SENTINEL));
  assert.ok(!output.includes(ACCOUNT_SENTINEL));
});

test('an ordinary rig still removes a match it did not prove', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'netbsd-arm64.jsonl');
  write(dir, 'netbsd-arm64', [record()]);
  const { status, output } = recordResult(file, { platform: 'netbsd-arm64', files: [DRIVER] }, []);
  assert.notEqual(status, 0);
  assert.equal(fileBytes(file), null);
  assert.match(output, /NEVER JUDGED/);
  assert.match(output, /green -> unmeasured/);
});

test('a rejected live preflight identifies earlier greens without changing or exposing them', async (t) => {
  const resultsDir = tmp(t);
  const file = path.join(resultsDir, `${LIVE_PLATFORM}.jsonl`);
  const attempt = () => REC.main(['--platform', LIVE_PLATFORM, '--real-token'], {
    resultsDir, here: () => LIVE_PLATFORM, login: () => 'synthetic preflight rejection',
    record: () => assert.fail('must stop before launching the rig'),
  });
  const historical = /synthetic preflight rejection.*no new live measurement.*historical/i;
  await assert.rejects(attempt(), historical);
  assert.equal(fileBytes(file), null);
  write(resultsDir, LIVE_PLATFORM, [liveRecord({ detail: ACCOUNT_SENTINEL })]);
  const before = fileBytes(file);
  await assert.rejects(attempt(), err => {
    assert.match(err.message, historical);
    assert.match(err.message, /darwin-arm64\.jsonl.*still holds 1 green cell.*NOT check/);
    assert.ok(!err.message.includes(ACCOUNT_SENTINEL));
    return true;
  });
  assert.deepEqual(fileBytes(file), before);
  fs.writeFileSync(file, ACCOUNT_SENTINEL);
  await assert.rejects(attempt(), err => {
    assert.match(err.message, historical);
    assert.ok(!err.message.includes(ACCOUNT_SENTINEL));
    return true;
  });
});

// Review N5: a run may replace cells with nothing, and git can bring back only what was committed.
test('a run does not start on results that are not committed, changed or new', async (t) => {
  const dir = tmp(t);
  const { gitIn } = require('../../../scripts/lib/rig-run.mjs');
  const git = gitIn(dir), rel = 'results/netbsd-arm64.jsonl', file = path.join(dir, rel);
  git(['init', '-q']);
  assert.equal(REC.resultsProblem(git, rel), null, 'none yet');
  write(path.join(dir, 'results'), 'netbsd-arm64', [record()]);
  write(path.join(dir, 'results'), 'other', [record()]);
  assert.match(REC.resultsProblem(git, rel), /results\/netbsd-arm64\.jsonl holds cells that are not committed/, 'a first recording is untracked');
  git(['add', rel]);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']);
  assert.equal(REC.resultsProblem(git, rel), null, 'another platform\'s file is not its concern');
  fs.appendFileSync(file, '\n');
  assert.match(REC.resultsProblem(git, rel), /not committed/);
});

// Review N1.
test('a live turn\'s record says the login was lent, whether or not it had a detail, and never what the screen said', () => {
  const live = (o) => REC.normalizeRecords([record(o)], { platform: 'netbsd-arm64', commit: 'a'.repeat(40), withhold: true })[0].detail;
  for (const d of [live({}), live({ detail: 'someone@example.com' })]) {
    assert.match(d, /lent through a stand-in `security`.*Keychain read, refresh and write-back were not tested/);
    assert.doesNotMatch(d, /example/);
  }
});

test('a run that failed, or a lane that was killed, is not green', () => {
  assert.deepEqual(REC.notGreen([{ id: 'a', status: 0, signal: null }, { id: 'b', status: 1, signal: null }, { id: 'c', status: null, signal: 'SIGKILL' }]).map((r) => r.id), ['b', 'c']);
});

// Review M6: a record stands on what upstream answered.
test('a rig record goes stale when the reference is re-recorded with another answer, and only then', () => {
  const o = R.readObservations().find((x) => x.file === DRIVER && x.mode === 'print');
  const rec = record({ recording: R.recordingOf(o) });
  rec.identity = { ...rec.identity, reference: rec.recording.answer };
  const { isStale } = require('./model.cjs');
  assert.equal(isStale(rec, G.identityOfRecord()), false);
  assert.equal(isStale({ ...rec, identity: { ...rec.identity, reference: 'other' } }, G.identityOfRecord()), true, 'judged against an answer the recording no longer gives');
  const same = { ...o, date: 'later', answer: { ...o.answer, text: o.answer.text.replace(/WF-PAGE-[0-9a-f]{12}/, 'WF-PAGE-0123456789ab') } };
  assert.equal(R.answerNow(rec.recording, [same]), rec.recording.answer, 'the same answer around another random word');
  assert.notEqual(R.answerNow(rec.recording, [{ ...o, answer: { ...o.answer, text: 'the page says nothing' } }]), rec.recording.answer);
  assert.notEqual(R.answerNow(rec.recording, [{ ...o, answer: { ...o.answer, isError: true } }]), rec.recording.answer);
  assert.equal(R.answerNow(rec.recording, []), null, 'a call no longer recorded');
});

test('an engine handed over must be of this tree\'s engine sources', () => {
  assert.equal(REC.engineProblem('c', { at: () => 'x', now: () => 'x' }), null);
  assert.match(REC.engineProblem('c', { at: () => 'x', now: () => 'y' }), /not this tree's/);
  assert.match(REC.engineProblem('no-such-commit'), /cannot be read here/);
  const p = (args) => REC.parseArgs(args.split(' '), at('darwin-arm64'));
  assert.throws(() => p('--platform netbsd-arm64 --engine /e'), /go together/);
  assert.equal(p('--platform netbsd-arm64 --engine /e --engine-commit abc').engineCommit, 'abc');
  assert.equal(REC.normalizeRecords([record()], { platform: 'netbsd-arm64', commit: 'a'.repeat(40), engineCommit: 'e' })[0].engineFrom, 'e', 'and the record says so');
});

test('an esbuild handed over reaches the engine build, and a wrong one is refused before it', { skip: process.platform === 'win32' ? 'the stand-ins are shell scripts, and no box is Windows' : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-rigs-'));
  try {
    const L = require('../../../scripts/lib/rig-run.mjs');
    const pin = L.esbuildPin(REPO);
    const es = path.join(dir, 'es');
    fs.writeFileSync(es, `#!/bin/sh\necho ${pin}\n`, { mode: 0o755 });
    const steps = [];
    const box = { dir, repo: REPO, node: 'node', base: { PATH: '/usr/bin:/bin' }, step: (name, cmd, args, o) => { steps.push([name, o.env]); throw new Error('stop'); } };
    assert.throws(() => L.buildEngineAndFetch(box, { esbuild: es, env: { CC: 'cc22' } }), /stop/);
    assert.deepEqual([steps[0][0], steps[0][1].CLODE_ESBUILD, steps[0][1].CC], ['engine', es, 'cc22']);
    fs.writeFileSync(es, '#!/bin/sh\necho 0.0.1\n');
    assert.throws(() => L.buildEngineAndFetch(box, { esbuild: es }), /is "0\.0\.1", not/);
    fs.writeFileSync(es, '#!/bin/sh\necho v1\n');
    assert.throws(() => L.buildEngineAndFetch(box, { engine: es }), /stop/);
    assert.equal(steps[1][0], 'provider', 'an engine handed over: nothing is compiled');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a native that runs on a box said to have none is refused, not ignored', () => {
  assert.throws(() => rig([observation()]).note('native', side('/n', 'one'), [[READ, true]]), /a native ran here/);
});

// Found on the VM (2026-12-26): tools-local and agentic-grep-glob unit-test the pairing on ledgers of their own, and the
// rig's environment made those refuse their made-up native.
test('only the process\'s own ledger follows the rig\'s mode: a test\'s ledger pairs what it is given', (t) => {
  const had = process.env.CLODE_MATRIX_REFERENCE;
  t.after(() => { if (had === undefined) delete process.env.CLODE_MATRIX_REFERENCE; else process.env.CLODE_MATRIX_REFERENCE = had; });
  process.env.CLODE_MATRIX_REFERENCE = R.REFERENCE;
  const records = [];
  const l = makeToolCellLedger({ report: (r) => records.push(r), enabled: () => true, declaredOf: () => new Set(['print']),
    catalogOf: () => ({ canon: new Map([['Read', 'Read']]), rows: new Set(['tool:Read:print']) }), versionOf: () => 'p', pin: () => 'p' });
  l.note('native', side('/n', 'one'), [[READ, true]]);
  l.note('quaude', side('/q', 'one'), [[READ, true]]);
  assert.deepEqual(records.map((r) => [r.verdict, r.reference]), [['match', 'upstream']]);
});

test('a scenario is the same wherever its shell lives, and another shell or mode is another scenario', () => {
  const s = (turn) => R.scenarioOf({ file: HERE, calls: ['a'], turn: { ...TURN, ...turn } });
  assert.equal(s({ shell: '/bin/zsh' }), s({ shell: '/opt/pkg/bin/zsh' }));
  assert.notEqual(s({ shell: '/bin/zsh' }), s({ shell: '/bin/bash' }));
  assert.notEqual(s({}), s({ args: ['--permission-mode', 'plan'] }));
});

test('upstream is recorded on darwin-arm64 at the pin, stamped, with this host\'s directories taken out', (t) => {
  const dir = tmp(t);
  const pin = require('../../lib/provider-resolve.cjs').pinnedVersion();
  const slug = path.join(os.tmpdir(), 'x').replace(/[^A-Za-z0-9]/g, '-');
  const o = { ...observation({ upstream: pin, file: DRIVER }), answer: { text: `at ${path.join(os.tmpdir(), 'x')} and projects/${slug}`, isError: false } };
  R.observe(o, { platform: 'darwin-arm64', dir });
  const [got] = require('./report-cell.cjs').readResults(dir);
  assert.equal(got.answer.text, `at ${path.join('<HOST>', 'x')} and projects/<HOST>-x`);
  assert.equal(got.drivers, evidenceInputs(REPO, [DRIVER]).drivers);
  assert.throws(() => R.observe(o, { platform: 'netbsd-arm64', dir }), /recorded on darwin-arm64, and this is netbsd-arm64/);
  assert.throws(() => R.observe({ ...o, upstream: '9.9.9' }, { platform: 'darwin-arm64', dir }), /not the pinned/);
});

// THE COMMITTED FILES THEMSELVES: ill formed is red; stale is said, never red.
guardTests(defineGuard({
  name: 'fidelity-matrix-rig-records: every committed observation and rig record is stamped, of its platform, and clean of its host',
  read: () => ({ rows: Object.values(((g) => [...g.rows, ...Object.keys(g.retired || {})])(JSON.parse(fs.readFileSync(G.GOLDEN, 'utf8')))),
    observations: R.readObservations(), rigs: readRigResults() }),
  scan({ rows, observations, rigs }) {
    const known = new Set(rows), findings = [];
    const host = (x) => /\/Users\/|[\s\"'(]\/home\/|var.folders/.test(JSON.stringify(x));
    for (const o of observations) {
      const at = `recording: ${o.call} (${o.mode})`;
      if (o.platform !== R.PLATFORM || !o.same || o.timedOut || o.turnFindings.length || !o.upstream || !o.drivers || !o.date) findings.push(`${at} is not a clean, stamped observation`);
      if (!known.has(o.row)) findings.push(`${at}: ${o.row} is no row`);
      if (host(o)) findings.push(`${at} carries a path of the machine it ran on`);
    }
    for (const { platform, records } of rigs) {
      for (const r of records) {
        const at = `${platform}.jsonl: ${r.row}`;
        if (r.platform !== platform) findings.push(`${at} is a record of ${r.platform}`);
        if (!known.has(r.row)) findings.push(`${at} is no row`);
        if (!new RegExp(`^rig:${platform}:[0-9a-f]+$`).test(r.source || '')) findings.push(`${at}: source ${r.source} is not this rig at a commit`);
        if (!Array.isArray(r.driverFiles) || !r.driverFiles.length) findings.push(`${at} names no driver`);
        if (/^recorded:/.test(r.reference) && !(r.recording && r.recording.upstream && r.recording.date)) findings.push(`${at} names no recording`);
        if (host(r)) findings.push(`${at} carries a path of the machine it ran on`);
      }
    }
    return { findings, examined: observations.length + rigs.reduce((n, r) => n + r.records.length, 0) };
  },
  floor: 100,
  // The failure this exists for: a rig's match with no recording behind it, beside an observation upstream itself failed.
  control: () => ({ rows: [ROW], observations: Array.from({ length: 100 }, () => observation({ row: ROW, same: false })),
    rigs: [{ platform: 'netbsd-arm64', records: [record({ recording: undefined })] }] }),
}));
test('which upstream observations are stale is said', (t) => {
  const all = R.readObservations();
  const stale = all.filter((o) => R.staleness(o)).length;
  t.diagnostic(stale ? `WARNING: ${stale} of ${all.length} recorded upstream observations are stale: node scripts/ci/fidelity-matrix-record.mjs --reference` : `${all.length} recorded upstream observations, none stale`);
});

// THE RECORDER (scripts/ci/fidelity-matrix-record.mjs), without a box.
const { FILES } = require('../../../scripts/lib/rig-run.mjs');
const at = (platform) => ({ here: () => platform });

test('the recorder takes a box that CI cannot drive, and says why not otherwise', () => {
  const p = (args, platform = 'darwin-arm64') => REC.parseArgs(args.split(' '), at(platform));
  const vm = p('--platform netbsd-arm64');
  assert.deepEqual([vm.host, vm.port, vm.files], ['localhost', '2230', [...FILES, ...NODE_API_PROVIDERS]]);
  const mav = p(`--platform darwin-x64-10.9 --host box ${DRIVER}`);
  assert.deepEqual([mav.host, mav.port, mav.files], ['box', null, [DRIVER]], 'the reader\'s ssh config has the port');
  assert.equal(p('--platform darwin-x64-10.9', 'darwin-x64-10.9').host, null, 'on the box itself: no ssh');
  assert.throws(() => p('--platform darwin-x64-10.9'), /this machine is darwin-arm64, not darwin-x64-10\.9: name the box with --host/);
  assert.throws(() => p('--platform linux-x64-glibc'), /not a box this records/);
  assert.throws(() => p('--platform netbsd-arm64 test/e2e/built-binary.test.cjs'), /has no reference on netbsd-arm64/);
  assert.throws(() => p('--platform netbsd-arm64 --real-token'), /reader's own Mac/);
  assert.throws(() => p('--platform darwin-arm64'), /CI records darwin-arm64; only its live turn/);
  assert.throws(() => p('--platform darwin-arm64 --real-token --host elsewhere'), /never over ssh/);
  assert.deepEqual(p('--platform darwin-arm64 --real-token').files, ['test/fidelity/interactive-live-turn.test.cjs']);
  assert.throws(() => p('--reference', 'netbsd-arm64'), /--reference runs on darwin-arm64/);
  assert.throws(() => p('--platform netbsd-arm64 --prot 1'), /unknown argument --prot/);
});

test('a run against a recording this tree has moved past is refused before a box is touched', () => {
  const observations = FILES.map((file) => observation({ file }));
  assert.deepEqual(REC.recordingProblems(FILES, { observations, staleness: () => null }), []);
  assert.match(REC.recordingProblems([DRIVER], { observations, staleness: () => 'the pin moved' })[0], /webfetch.*the pin moved/);
  assert.match(REC.recordingProblems([DRIVER], { observations: [], staleness: () => null })[0], /never recorded/);
  assert.deepEqual(REC.recordingProblems(['test/shim/shim-surface.test.cjs'], { observations: [] }), [], 'node:* is judged against the box\'s node');
});

test('records are committed once each, of the box they ran on, with no host name; a live turn\'s details are withheld', () => {
  const o = { platform: 'netbsd-arm64', commit: 'a'.repeat(40) };
  const rs = REC.normalizeRecords([record({ source: 'rig:my-host:unknown', date: '1' }), record({ source: 'rig:my-host:unknown', date: '2' }), record({ verdict: 'diverge', detail: 'who@where' })], o);
  assert.deepEqual(rs.map((r) => [r.verdict, r.source, r.detail]), [['match', `rig:netbsd-arm64:${'a'.repeat(12)}`, undefined], ['diverge', `rig:netbsd-arm64:${'a'.repeat(12)}`, 'who@where']]);
  assert.ok(!JSON.stringify(REC.normalizeRecords([record({ detail: 'who@where' })], { ...o, withhold: true })).includes('who@where'));
  assert.throws(() => REC.normalizeRecords([record({ platform: 'linux-x64-glibc' })], o), /says it is of linux-x64-glibc/);
});

test('a run replaces the cells of the files it ran, even with nothing, and keeps the others', () => {
  const other = record({ row: 'tool:Read:print', driverFiles: ['test/fidelity/tools-local.test.cjs'] });
  assert.deepEqual(REC.mergeRecords([record(), other], [record({ verdict: 'diverge' })], [DRIVER]).map((r) => [r.row, r.verdict]), [['tool:Read:print', 'match'], [ROW, 'diverge']]);
  assert.deepEqual(REC.mergeRecords([record(), other], [], [DRIVER]), [other]);
});

test('a box that built another tree is refused, and the delta says what moved', () => {
  assert.deepEqual(REC.identityProblems([record()]), []);
  assert.match(REC.identityProblems([record({ identity: { ...evidenceInputs(REPO, [DRIVER]), engine: 'x' } })])[0], /its engine is not this tree's/);
  const now = { identityNow: G.identityOfRecord(), named: new Map([[ROW, { because: 'b', matches: /known/ }]]) };
  const st = (r) => REC.cellStates([r], now);
  assert.equal(st(record({ verdict: 'diverge', detail: 'known' })).get(CELL), 'named');
  assert.equal(st(record({ identity: {} })).get(CELL), 'stale');
  const lines = REC.deltaLines(st(record()), st(record({ verdict: 'diverge', detail: 'other' })));
  assert.deepEqual(lines, ['before: 1 green, 0 red, 0 named, 0 stale', 'after:  0 green, 1 red, 0 named, 0 stale', `  ${CELL}: green -> red`]);
});

test('an upstream turn that failed its own check is not recorded as a reference', () => {
  assert.equal(REC.recordingOf([observation(), observation()]).length, 1);
  assert.throws(() => REC.recordingOf([observation(), observation({ same: false, finding: 'moved' })]), /did not pass its check.*moved/);
  assert.throws(() => REC.recordingOf([observation({ timedOut: true })]), /did not pass its check/);
});
