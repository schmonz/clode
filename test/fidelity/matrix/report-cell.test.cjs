'use strict';
// report-cell.test.cjs — reportCell is the ONE way a test records a matrix cell, so its
// contract (no-op when not collecting, refuses a cell with no reference, host-independent
// reading) is proven here once, with an injected host for hostPlatform.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { reportCell, owe, settled, startedJudging, finishedJudging, readMarks, hostPlatform, readResults } = require('./report-cell.cjs');
const { cellKey } = require('./model.cjs');
const { evidenceInputs } = require('../../../scripts/lib/evidence-inputs.cjs');
const REPO = path.resolve(__dirname, '..', '..', '..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-'));
const cell = (o = {}) => ({ row: 'r1', subject: 'quaude', platform: 'darwin-arm64', verdict: 'match',
  reference: 'upstream', referenceOutput: 'out', driverFiles: ['test/fidelity/matrix/report-cell.test.cjs'], ...o });
function withOut(dir, fn) {
  const prev = process.env.CLODE_MATRIX_OUT;
  if (dir === undefined) delete process.env.CLODE_MATRIX_OUT; else process.env.CLODE_MATRIX_OUT = dir;
  try { return fn(); } finally { if (prev === undefined) delete process.env.CLODE_MATRIX_OUT; else process.env.CLODE_MATRIX_OUT = prev; }
}

test('no-op without CLODE_MATRIX_OUT', () => {
  const d = tmp();
  withOut(undefined, () => reportCell(cell()));
  assert.deepEqual(fs.readdirSync(d), []);
  assert.deepEqual(readResults(d), []);
});

test('writes one parseable line with identity, date, source', () => {
  const d = path.join(tmp(), 'nested');
  withOut(d, () => reportCell(cell({ detail: 'why' })));
  const files = fs.readdirSync(d).filter((n) => n.endsWith('.jsonl'));
  assert.deepEqual(files, [`results-${process.pid}.jsonl`]);
  const lines = fs.readFileSync(path.join(d, files[0]), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  const r = JSON.parse(lines[0]);
  assert.equal(r.row, 'r1');
  assert.equal(r.detail, 'why');
  assert.equal(r.referenceOutput, undefined);
  for (const k of ['engine', 'quaude', 'drivers']) assert.match(r.identity[k], /^[0-9a-f]{64}$/);
  assert.ok(!Number.isNaN(Date.parse(r.date)));
  assert.match(r.source, /^(ci:.+:.*|rig:.+:.+)$/);
});

// What a process was about to judge and never did (model.cjs standing holds back its row's match).
test('a call is owed until it is judged, once per time it was owed; the file until its process ends by itself', () => {
  const d = tmp();
  const FILE = 'test/fidelity/matrix/report-cell.test.cjs';
  const A = { file: FILE, subject: 'quaude', row: 'tool:Read:print', call: 'a', mode: 'print' };
  const P = hostPlatform();
  const calls = () => readMarks(d).owed.filter((o) => !o.whole);
  withOut(d, () => { owe(A); owe(A); owe({ ...A, call: 'b' }); settled(A); });
  assert.deepEqual(calls(), [{ ...A, platform: P }, { ...A, platform: P, call: 'b' }].map((o) => ({ ...o })));
  withOut(d, () => { settled(A); settled(A); settled({ ...A, call: 'b' }); });
  assert.deepEqual(calls(), []);
  assert.deepEqual(readMarks(d).owed, [{ file: FILE, platform: P, whole: true }], 'this process has not ended');
  withOut(d, () => startedJudging(FILE));
  assert.deepEqual([calls(), readMarks(d).finished], [[{ file: FILE, platform: P, family: 'node:' }], []]);
  withOut(d, () => finishedJudging(FILE));
  assert.deepEqual([calls(), readMarks(d).finished], [[], [FILE]]);
  withOut(undefined, () => owe(A));
  assert.deepEqual(readMarks(path.join(d, 'none')), { owed: [], finished: [] });
  // another process's judgement of the same call pays nothing, and a line cut by a kill is no judgement
  fs.mkdirSync(path.join(d, 'job'));
  fs.writeFileSync(path.join(d, 'job', 'judging-1.log'), `${JSON.stringify({ owed: { ...A, platform: P } })}\n{"judged":{"fi`);
  assert.deepEqual(calls(), [{ ...A, platform: P }]);
});

test('a process that ends by itself owes nothing for its file; one killed after its first match does', () => {
  const child = (last) => {
    const d = tmp();
    const r = require('node:child_process').spawnSync(process.execPath, ['-e', `
      const { reportCell } = require(${JSON.stringify(path.join(__dirname, 'report-cell.cjs'))});
      reportCell(${JSON.stringify(cell())}); ${last}`], { env: { ...process.env, CLODE_MATRIX_OUT: d }, encoding: 'utf8' });
    return { r, owed: readMarks(d).owed, records: readResults(d).length };
  };
  const ended = child('');
  assert.deepEqual([ended.r.status, ended.records, ended.owed], [0, 1, []], ended.r.stderr);
  const killed = child("process.kill(process.pid, 'SIGKILL'); setInterval(() => {}, 1000);");
  assert.deepEqual([killed.records, killed.owed], [1, [{ file: 'test/fidelity/matrix/report-cell.test.cjs', platform: 'darwin-arm64', whole: true }]]);
});

test('source is ci:<run>:<job> under GitHub Actions', () => {
  const d = tmp();
  const save = { id: process.env.GITHUB_RUN_ID, job: process.env.GITHUB_JOB };
  process.env.GITHUB_RUN_ID = '42'; process.env.GITHUB_JOB = 'matrix';
  try { withOut(d, () => reportCell(cell())); } finally {
    for (const [k, v] of [['GITHUB_RUN_ID', save.id], ['GITHUB_JOB', save.job]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(readResults(d)[0].source, 'ci:42:matrix');
});

test('default platform is hostPlatform() and default driverFiles is the caller', () => {
  const d = tmp();
  withOut(d, () => reportCell(cell({ platform: undefined, driverFiles: undefined })));
  assert.equal(readResults(d)[0].platform, hostPlatform());
  assert.equal(readResults(d)[0].identity.drivers,
    evidenceInputs(REPO, ['test/fidelity/matrix/report-cell.test.cjs']).drivers);
});

test('reportCell refuses a result with no reference output', () => {
  const d = tmp();
  withOut(d, () => {
    assert.throws(() => reportCell(cell({ row: 'row-x', referenceOutput: undefined })), /row-x/);
    reportCell(cell({ referenceOutput: null }));
    reportCell(cell({ referenceOutput: '' }));
  });
  assert.equal(readResults(d).length, 2);
});

test('refuses a no-reference cell even when not collecting', () => {
  withOut(undefined, () => assert.throws(() => reportCell(cell({ row: 'row-y', referenceOutput: undefined })), /row-y/));
});

test('cellKey is identical for Windows-shaped records', () => {
  const d = tmp();
  const rec = { row: 'r1', subject: 'naude', platform: 'windows-amd64', verdict: 'match', reference: 'upstream',
    identity: { engine: 'e', quaude: 'q', drivers: 'd' }, date: '2026-12-24T00:00:00Z', source: 'rig:C:\\Users\\x:abc' };
  fs.writeFileSync(path.join(d, 'results-1.jsonl'), `${JSON.stringify(rec)}\r\n${JSON.stringify(rec)}\r\n`);
  const got = readResults(d);
  assert.equal(got.length, 2);
  assert.equal(got[0].source, rec.source);
  assert.equal(cellKey(got[0]), cellKey(rec));
});

test('readResults reads every job\'s directory: two jobs\' files share a name, and neither hides the other', () => {
  const d = tmp();
  const rec = { row: 'r1', subject: 'quaude', platform: 'linux-x64-musl', verdict: 'match', reference: 'upstream',
    identity: { engine: 'e', quaude: 'q', drivers: 'd' }, date: '2026-12-25T00:00:00Z', source: 'ci:1:x' };
  for (const job of ['matrix-results-a', 'matrix-results-b']) {
    fs.mkdirSync(path.join(d, job));
    fs.writeFileSync(path.join(d, job, 'results-1.jsonl'), `${JSON.stringify({ ...rec, source: job })}\n`);
  }
  assert.deepEqual(readResults(d).map((r) => r.source).sort(), ['matrix-results-a', 'matrix-results-b']);
});

test('hostPlatform maps darwin/x64/release 13 to darwin-x64-10.9', () => {
  const h = (platform, arch, release, extra = {}) =>
    hostPlatform({ os: { release: () => release, platform: () => platform, arch: () => arch }, process: { report: extra.report } });
  assert.equal(h('darwin', 'x64', '13.7.8'), 'darwin-x64-10.9');
  assert.equal(h('darwin', 'x64', '21.0.0'), 'darwin-x64');
  assert.equal(h('darwin', 'arm64', '25.0.0'), 'darwin-arm64');
  assert.equal(h('linux', 'x64', '6.1.0', { report: { getReport: () => ({ header: { glibcVersionRuntime: '2.39' } }) } }), 'linux-x64-glibc');
  assert.equal(h('win32', 'x64', '10.0'), 'windows-amd64');
  assert.equal(h('netbsd', 'arm64', '10.0'), 'netbsd-arm64');
  // the second ring by its own ids (scripts/canonical-name.cjs), or its records would match no cell
  assert.equal(h('freebsd', 'x64', '14'), 'freebsd-amd64');
  assert.equal(h('win32', 'arm64', '10.0'), 'windows-arm64');
});

test('hostPlatform on linux x64 uses two signals and never guesses musl', () => {
  const rep = (header) => ({ getReport: () => ({ header }) });
  const h = (report, loaders) => hostPlatform({
    os: { release: () => '6.1.0', platform: () => 'linux', arch: () => 'x64' },
    process: { report }, fs: { readdirSync: () => loaders } });
  assert.equal(h(rep({ glibcVersionRuntime: '2.39' }), []), 'linux-x64-glibc');
  assert.equal(h(rep({}), ['ld-musl-x86_64.so.1']), 'linux-x64-musl');
  assert.equal(h(undefined, ['ld-musl-x86_64.so.1']), 'linux-x64-musl');
  assert.throws(() => h(undefined, ['ld-linux-x86-64.so.2']), /glibc from musl/);
  assert.throws(() => h({ getReport: () => { throw new Error('x'); } }, []), /glibc from musl/);
});

test('reportCell validates verdict and reference', () => {
  assert.throws(() => reportCell(cell({ row: 'row-v', verdict: 'green' })), /row-v.*verdict/);
  assert.throws(() => reportCell(cell({ row: 'row-r', reference: 'claude' })), /row-r.*reference/);
  const d = tmp();
  withOut(d, () => { for (const reference of ['upstream', 'naude', 'node', 'engine-report']) reportCell(cell({ reference })); });
  assert.equal(readResults(d).length, 4);
  // a recorded reference is one only with the observation it was, and never on the platform it was recorded on
  const recorded = { reference: 'recorded:darwin-arm64', platform: 'netbsd-arm64' };
  assert.throws(() => reportCell(cell(recorded)), /without the recorded observation/);
  const recording = { upstream: '2.1.337', date: 'then' };
  assert.throws(() => reportCell(cell({ ...recorded, platform: 'darwin-arm64', recording })), /recording's own platform/);
  withOut(d, () => reportCell(cell({ ...recorded, recording })));
  assert.deepEqual(readResults(d).filter((r) => r.recording).map((r) => r.recording), [recording]);
});

// The record carries the driver files its identity hashed, so a later judge can recompute THAT identity on the tree it
// judges (the drivers hash is per test, not per tree): without them no record could ever be judged fresh.
test('the record names its driver files (repo-relative POSIX), defaulting to the caller', () => {
  const d = tmp();
  withOut(d, () => {
    reportCell(cell({ driverFiles: undefined }));
    reportCell(cell({ driverFiles: ['test/lib/tool-driver.cjs', 'test/fidelity/matrix/report-cell.test.cjs'] }));
  });
  const [a, b] = readResults(d);
  assert.deepEqual(a.driverFiles, ['test/fidelity/matrix/report-cell.test.cjs']);
  assert.deepEqual(b.driverFiles, ['test/lib/tool-driver.cjs', 'test/fidelity/matrix/report-cell.test.cjs']);
  assert.equal(b.identity.drivers, evidenceInputs(REPO, b.driverFiles).drivers);
});

// The gate's per-record identity (gate.cjs identityOfRecord): a record is fresh against ITS OWN drivers' hash, and a
// record that names no driver files, or names one that is gone, can never be fresh.
test('a record is judged fresh against its own drivers; no driverFiles, or a vanished one, is stale', () => {
  const { identityOfRecord } = require('./gate.cjs');
  const { judge } = require('./model.cjs');
  const d = tmp();
  withOut(d, () => reportCell(cell()));
  const [r] = readResults(d);
  const now = identityOfRecord();
  assert.equal(judge([r], now).state, 'green');
  const { driverFiles, ...noDrivers } = r;
  assert.deepEqual(driverFiles, ['test/fidelity/matrix/report-cell.test.cjs']);
  assert.equal(judge([noDrivers], now).state, 'unmeasured');
  assert.equal(judge([{ ...r, driverFiles: ['test/fidelity/matrix/no-such-driver.test.cjs'] }], now).state, 'unmeasured');
  assert.equal(judge([{ ...r, driverFiles: ['test/fidelity/matrix/model.test.cjs'] }], now).state, 'unmeasured',
    'another test\'s drivers hash is not this record\'s');
});
