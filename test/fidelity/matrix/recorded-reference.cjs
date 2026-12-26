'use strict';
// recorded-reference.cjs — upstream's own answers, recorded once on macOS arm64, for the boxes no reference runs on
// (fidelity-matrix Task 9).
//
// WHY. Every tool cell is a pairing (test/tool-driver.cjs noteToolCells): the subject's half and upstream's half of one
// call of one scenario. On NetBSD and on Mac OS X 10.9 neither upstream nor naude runs, so there is no upstream half. The design's
// reference there is the macOS arm64 reference's recorded result, and that has to be an OBSERVATION: what upstream
// answered, on which version, when, and what its driver's own check said of it. "The rig's test passed" is not one.
//
//   observe(o)    on the Mac, when CLODE_MATRIX_REFERENCE_OUT names a directory (scripts/fidelity-matrix-record.mjs
//                 --reference sets it): append upstream's half as an observation. Refused anywhere but darwin-arm64.
//   lookup(k)     on a rig, when CLODE_MATRIX_REFERENCE says `recorded:darwin-arm64` (the same script, for a rig that has no
//                 reference): the observation for that call, or why there is none that can be used.
//
// THE COMPARISON IS THE LIVE ONE. An observation keeps what the driver's check said of upstream's answer, made by the same
// code that judges the subject's on the rig, so nothing here normalizes anything to compare. The answer's text rides
// along for the reader and for a diverge's detail, with this Mac's temp and home directories taken out of it.
//
// STALE, NOT WRONG. An observation is stamped with the upstream version it is of and the hash of the driver file's whole
// local closure (scripts/lib/evidence-inputs.cjs: the scripted calls, the check, the mock, the harness). A changed
// pin or driver makes it unusable: that call then judges nothing on a rig, and says so (unjudged).
//
// The recording's path is built with a non-literal part on purpose: the closure follows literal paths, and a recording
// inside the closure it is stamped with could never be fresh.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const reportCellModule = require('./report-cell.cjs');

const PLATFORM = 'darwin-arm64';
const REFERENCE = `recorded:${PLATFORM}`;
const REFERENCE_DIR = path.join(__dirname, 'reference');
const recordingFile = (dir = REFERENCE_DIR) => path.join(dir, `${PLATFORM}.jsonl`);

const driversOf = (file) => reportCellModule.identityFor([file]).drivers;
const pinned = () => require('../../provider-resolve.cjs').pinnedVersion();

// The scenario of a turn, the same on every host: the shell is a path (/bin/zsh here, /opt/pkg/bin/zsh there), and which
// shell it is, is its name.
function scenarioOf({ file, calls, turn: t }) {
  const shell = t.shell ? path.basename(String(t.shell)) : null;
  return crypto.createHash('sha256').update(JSON.stringify([file, calls, t.args, t.allowedTools, t.interactive, t.after || [],
    t.switches, t.env, t.settings, shell, t.scenario || null])).digest('hex').slice(0, 16);
}

// This host's own directories out of a text that is about to be committed: as paths, and as the project directory names
// Claude Code makes of them (every character but a letter or a digit a hyphen).
function withoutHostPaths(text, dirs = [os.tmpdir(), os.homedir()]) {
  const real = dirs.flatMap((d) => { try { return [fs.realpathSync(d), d]; } catch { return [d]; } }).filter((d) => d && d.length > 1);
  return [...new Set([...real, ...real.map((d) => d.replace(/[^A-Za-z0-9]/g, '-'))])].sort((a, b) => b.length - a.length)
    .reduce((s, d) => s.split(d).join('<HOST>'), String(text));
}

const observing = () => !!process.env.CLODE_MATRIX_REFERENCE_OUT;
function observe({ row, call, mode, file, scenario, same, finding, turnFindings = [], timedOut = false, answer, upstream },
  { platform = reportCellModule.hostPlatform(), dir = process.env.CLODE_MATRIX_REFERENCE_OUT } = {}) {
  if (platform !== PLATFORM) throw new Error(`recorded-reference: the reference is recorded on ${PLATFORM}, and this is ${platform}`);
  if (upstream !== pinned()) throw new Error(`recorded-reference: the native that ran is ${upstream}, not the pinned ${pinned()}`);
  const clean = (x) => withoutHostPaths(x);
  const o = { row, call, mode, file, scenario, same, timedOut, ...(finding === undefined ? {} : { finding: clean(finding) }),
    turnFindings: turnFindings.map(clean), answer: answer ? { text: clean(answer.text), isError: answer.isError } : null,
    platform, upstream, drivers: driversOf(file), date: new Date().toISOString() };
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `reference-${process.pid}.jsonl`), `${JSON.stringify(o)}\n`);
}

const readObservations = (dir = REFERENCE_DIR) => (fs.existsSync(recordingFile(dir)) ? reportCellModule.readJsonl(recordingFile(dir)) : []);

// Why an observation cannot be used on this tree, or null.
function staleness(o, { pin = pinned, drivers = driversOf } = {}) {
  if (o.upstream !== pin()) return `it is of upstream ${o.upstream}, and the pin is ${pin()}`;
  if (o.drivers !== drivers(o.file)) return `${o.file} or something it uses changed since it was recorded`;
  return null;
}

const usingRecorded = () => {
  const v = process.env.CLODE_MATRIX_REFERENCE;
  if (!v) return false;
  if (v !== REFERENCE) throw new Error(`CLODE_MATRIX_REFERENCE is ${JSON.stringify(v)}; the only recorded reference is ${REFERENCE}`);
  return true;
};

let memo;
// -> { observation } | { why }
function lookup({ file, call, mode, scenario }, { observations, pin, drivers } = {}) {
  const all = observations || (memo = memo || readObservations());
  const named = all.filter((o) => o.file === file && o.call === call && o.mode === mode);
  if (!named.length) return { why: `no recorded ${PLATFORM} observation of ${call} (${mode})` };
  const o = named.find((x) => x.scenario === scenario);
  if (!o) return { why: `${call} (${mode}) was recorded on ${PLATFORM} in another scenario than this turn's` };
  const stale = staleness(o, { ...(pin ? { pin } : {}), ...(drivers ? { drivers } : {}) });
  if (stale) return { why: `the recorded ${PLATFORM} observation of ${call} (${mode}) is stale: ${stale}` };
  if (o.timedOut || !o.same || o.turnFindings.length) return { why: `upstream's own recorded turn did not pass its check for ${call} (${mode}), so it is no reference` };
  return { observation: o };
}

// A call judged against nothing, and why, beside the records (never a .jsonl: readResults reads those as records).
function unjudged(why, dir = process.env.CLODE_MATRIX_OUT) {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `unjudged-${process.pid}.log`), `${why}\n`);
}

module.exports = { PLATFORM, REFERENCE, REFERENCE_DIR, recordingFile, scenarioOf, withoutHostPaths, observing, observe,
  readObservations, staleness, usingRecorded, lookup, unjudged };
