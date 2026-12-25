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
// run records nothing. readResults(dir) is what the gate and the rigs read back; it
// tolerates CRLF line endings so records written on Windows read identically elsewhere.
const fs = require('node:fs');
const path = require('node:path');
const nodeOs = require('node:os');
const { execFileSync } = require('node:child_process');
const { evidenceInputs } = require('../../../scripts/lib/evidence-inputs.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');

function hostPlatform({ os = nodeOs, process: proc = process } = {}) {
  const platform = os.platform();
  const arch = os.arch();
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return parseInt(os.release(), 10) === 13 ? 'darwin-x64-10.9' : 'darwin-x64';
  if (platform === 'linux' && arch === 'x64') {
    // glibc reports its runtime version; musl does not.
    const glibc = proc.report?.getReport?.().header?.glibcVersionRuntime;
    return glibc ? 'linux-x64-glibc' : 'linux-x64-musl';
  }
  if (platform === 'win32' && arch === 'x64') return 'windows-amd64';
  if (platform === 'netbsd' && arch === 'arm64') return 'netbsd-arm64';
  return `${platform}-${arch}`;
}

// The first stack frame outside this file, as a repo-relative POSIX path.
function callerFile() {
  const frames = new Error().stack.split('\n').slice(1);
  for (const f of frames) {
    const m = /(?:\(|\s)((?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^()]*?\.[cm]?js):\d+:\d+\)?$/.exec(f);
    if (!m) continue;
    let p = m[1];
    if (p.startsWith('file://')) p = require('node:url').fileURLToPath(p);
    if (path.resolve(p) === __filename) continue;
    return path.relative(REPO, path.resolve(p)).split(path.sep).join('/');
  }
  throw new Error('reportCell: cannot find the calling file; pass driverFiles');
}

const identityMemo = new Map();
function identityFor(driverFiles) {
  const key = driverFiles.join('\0');
  if (!identityMemo.has(key)) identityMemo.set(key, evidenceInputs(REPO, driverFiles));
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

function reportCell({ row, subject, platform, verdict, reference, referenceOutput, detail, driverFiles }) {
  if (referenceOutput === undefined) {
    throw new Error(`reportCell: row ${row} (${subject}) has no reference output; the reference never ran, so there is nothing to compare`);
  }
  const out = process.env.CLODE_MATRIX_OUT;
  if (!out) return;
  const rec = { row, subject, platform: platform || hostPlatform(), verdict, reference,
    identity: identityFor(driverFiles || [callerFile()]), date: new Date().toISOString(), source: source() };
  if (detail !== undefined) rec.detail = detail;
  fs.mkdirSync(out, { recursive: true });
  fs.appendFileSync(path.join(out, `results-${process.pid}.jsonl`), `${JSON.stringify(rec)}\n`);
}

function readResults(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort()) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/)) {
      if (line.trim()) out.push(JSON.parse(line));
    }
  }
  return out;
}

module.exports = { reportCell, hostPlatform, readResults };
