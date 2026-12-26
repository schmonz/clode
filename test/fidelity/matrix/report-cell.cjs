'use strict';
// report-cell.cjs — the ONE way any test records a fidelity-matrix cell.
//
// WHY ONE FUNCTION. The matrix is only as trustworthy as its records. Funnelling every
// provider through reportCell guarantees each record has the same shape (model.cjs's
// Result), is bound to the tree that produced it (identity = evidenceInputs, so a changed
// engine, quaude input or driver makes it stale), says where it ran (source), and was
// compared against a reference that actually ran. A record with no reference is a claim
// with no evidence, so it is refused (referenceOutput === undefined; null or '' are real
// outputs: a reference that printed nothing is still a reference result).
//
// COLLECTION. Records go to $CLODE_MATRIX_OUT/results-<pid>.jsonl, one JSON line per call
// (a per-pid file means parallel test processes never interleave). Unset = a plain suite
// run records nothing. readResults(dir) is what the gate and the rigs read back: every .jsonl
// at any depth (CI's fidelity-matrix job downloads one directory per reporting job, whose
// per-pid names can repeat), tolerating CRLF line endings so records written on Windows read
// identically elsewhere.
//
// COMMITTED RESULTS. A box CI cannot drive (the NetBSD VM, the Mavericks machine, the user's own Mac) records its cells
// with scripts/fidelity-matrix-record.mjs into results/<platform>.jsonl, committed. readRigResults() reads them, and the
// gate judges them beside whatever CI collected, by the same rule: a record whose identity is not this tree's is stale.
// They are kept apart from readResults(dir) so that a CI download that fetched nothing still reads as nothing.
//
// A FAILURE SAYS SO. `failed`: the test that judged the cell failed for it, so this is no divergence the test exists to
// observe, whatever its words. model.cjs never reads such a record as a named one.
//
// A RECORDED REFERENCE NAMES ITS RECORDING. `recorded:darwin-arm64` is for a box no reference runs on, and only with the
// observation it was judged against (recorded-reference.cjs): `recording`, its upstream version and date, or it is refused.
const fs = require('node:fs');
const path = require('node:path');
const nodeOs = require('node:os');
const { execFileSync } = require('node:child_process');
const { evidenceInputs } = require('../../../scripts/lib/evidence-inputs.cjs');
const { pinnedNode } = require('./ledger-files.cjs');

const VERDICTS = ['match', 'diverge'];
const REFERENCES = ['upstream', 'naude', 'node', 'engine-report', 'recorded:darwin-arm64'];
const REPO = path.resolve(__dirname, '..', '..', '..');
const RIG_RESULTS = path.join(__dirname, 'results');

function hostPlatform({ os = nodeOs, process: proc = process, fs: fsx = fs } = {}) {
  const platform = os.platform();
  const arch = os.arch();
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return parseInt(os.release(), 10) === 13 ? 'darwin-x64-10.9' : 'darwin-x64';
  if (platform === 'linux' && arch === 'x64') {
    // Two signals, never a guess: glibc reports its runtime version; musl ships /lib/ld-musl-*.so.1.
    // If the report is missing or throws AND no musl loader exists, nothing answers: say so.
    let glibc;
    try { glibc = proc.report?.getReport?.().header?.glibcVersionRuntime; } catch { glibc = undefined; }
    if (glibc) return 'linux-x64-glibc';
    let musl = false;
    try { musl = fsx.readdirSync('/lib').some((n) => /^ld-musl-.*\.so\.1$/.test(n)); } catch { musl = false; }
    if (musl) return 'linux-x64-musl';
    throw new Error('hostPlatform: cannot tell glibc from musl on linux-x64 (no glibcVersionRuntime in process.report, no /lib/ld-musl-*.so.1); pass platform explicitly');
  }
  if (platform === 'win32' && arch === 'x64') return 'windows-amd64';
  if (platform === 'netbsd' && arch === 'arm64') return 'netbsd-arm64';
  return `${platform}-${arch}`;
}

// The first stack frame outside this file (and outside `skip`, absolute paths of other helpers a test reports through,
// test/tool-driver.cjs's tool cells), as a repo-relative POSIX path.
function callerFile(skip = []) {
  const frames = new Error().stack.split('\n').slice(1);
  for (const f of frames) {
    const m = /(?:\(|\s)((?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^()]*?\.[cm]?js):\d+:\d+\)?$/.exec(f);
    if (!m) continue;
    let p = m[1];
    if (p.startsWith('file://')) p = require('node:url').fileURLToPath(p);
    if (path.resolve(p) === __filename || skip.includes(path.resolve(p))) continue;
    return path.relative(REPO, path.resolve(p)).split(path.sep).join('/');
  }
  throw new Error('reportCell: cannot find the calling file; pass driverFiles');
}

const identityMemo = new Map();
function identityFor(driverFiles, subject = 'quaude') {
  const key = [subject, ...driverFiles].join('\0');
  if (!identityMemo.has(key)) identityMemo.set(key, evidenceInputs(REPO, driverFiles, subject));
  return identityMemo.get(key);
}

let commitMemo;
function commit() {
  if (commitMemo === undefined) {
    try { commitMemo = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { commitMemo = 'unknown'; }
  }
  return commitMemo;
}

function source() {
  if (process.env.GITHUB_RUN_ID) return `ci:${process.env.GITHUB_RUN_ID}:${process.env.GITHUB_JOB || ''}`;
  return `rig:${nodeOs.hostname()}:${commit()}`;
}

function reportCell({ row, subject, platform, verdict, reference, referenceOutput, detail, driverFiles, recording, failed }) {
  if (referenceOutput === undefined) {
    throw new Error(`reportCell: row ${row} (${subject}) has no reference output; the reference never ran, so there is nothing to compare`);
  }
  if (!VERDICTS.includes(verdict)) throw new Error(`reportCell: row ${row} (${subject}) has verdict ${JSON.stringify(verdict)}; expected one of ${VERDICTS.join(', ')}`);
  if (!REFERENCES.includes(reference)) throw new Error(`reportCell: row ${row} (${subject}) has reference ${JSON.stringify(reference)}; expected one of ${REFERENCES.join(', ')}`);
  if (failed && verdict !== 'diverge') throw new Error(`reportCell: row ${row} (${subject}) cannot match while its test fails`);
  if (reference.startsWith('recorded:')) {
    if (!recording || !recording.upstream || !recording.date) {
      throw new Error(`reportCell: row ${row} (${subject}) names ${reference} without the recorded observation it was judged against (recording: { upstream, date })`);
    }
    if (reference === `recorded:${platform || hostPlatform()}`) throw new Error(`reportCell: row ${row} (${subject}) was judged on the recording's own platform, where the reference itself runs`);
  }
  const out = process.env.CLODE_MATRIX_OUT;
  if (!out) return;
  const drivers = driverFiles || [callerFile()];
  // driverFiles rides along: the drivers hash is per test, so a judge recomputes it from exactly these files.
  const rec = { row, subject, platform: platform || hostPlatform(), verdict, reference,
    identity: identityFor(drivers, subject), driverFiles: drivers, date: new Date().toISOString(), source: source() };
  if (failed) rec.failed = true;
  if (reference === 'node') {   // node itself is the reference: the version this tree asks for, and the one that ran
    rec.identity = { ...rec.identity, node: pinnedNode() };
    rec.node = process.version;
  }
  if (recording) {
    rec.recording = recording;
    if (recording.answer) rec.identity = { ...rec.identity, reference: recording.answer };   // stale once the recording answers otherwise
  }
  if (detail !== undefined) rec.detail = detail;
  fs.mkdirSync(out, { recursive: true });
  fs.appendFileSync(path.join(out, `results-${process.pid}.jsonl`), `${JSON.stringify(rec)}\n`);
}

// A provider whose cells depend on what it found (shim-surface reports only gaps) says that it finished: with no such line, a
// run that was killed reads the same as one that found nothing (scripts/fidelity-matrix-record.mjs). Never a .jsonl.
function finishedJudging(driverFile) {
  const out = process.env.CLODE_MATRIX_OUT;
  if (!out) return;
  fs.mkdirSync(out, { recursive: true });
  fs.appendFileSync(path.join(out, `finished-${process.pid}.log`), `${driverFile}\n`);
}

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function readResults(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { out.push(...readResults(p)); continue; }
    if (!e.name.endsWith('.jsonl')) continue;
    out.push(...readJsonl(p));
  }
  return out;
}

// The committed rig results: [{ platform, records }], one per results/<platform>.jsonl.
function readRigResults(dir = RIG_RESULTS) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl') && !n.startsWith('._')).sort()
    .map((n) => ({ platform: n.slice(0, -'.jsonl'.length), records: readJsonl(path.join(dir, n)) }));
}

module.exports = { reportCell, finishedJudging, hostPlatform, readResults, readRigResults, readJsonl, RIG_RESULTS, identityFor, callerFile };
