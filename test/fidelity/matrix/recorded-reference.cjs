'use strict';
// recorded-reference.cjs — upstream's own answers, recorded once on macOS arm64, for the boxes no reference runs on
// (fidelity-matrix Task 9).
//
// WHY. Every tool cell is a pairing (test/lib/tool-driver.cjs noteToolCells): the subject's half and upstream's half of one
// call of one scenario. On NetBSD and on Mac OS X 10.9 neither upstream nor naude runs, so there is no upstream half. The design's
// reference there is the macOS arm64 reference's recorded result, and that has to be an OBSERVATION: what upstream
// answered, on which version, when, and what its driver's own check said of it. "The rig's test passed" is not one.
//
//   observe(o)    on the Mac, when CLODE_MATRIX_REFERENCE_OUT names a directory (scripts/ci/fidelity-matrix-record.mjs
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
const pinned = () => require('../../lib/provider-resolve.cjs').pinnedVersion();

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

// What an answer says, without what every run draws anew: temp-directory suffixes, session, task, agent and cron ids, a
// duration, the driver's own random words, and the scheduler's jitter. ONLY for asking whether a re-recording answered
// something else (answerKey): no verdict is made through it. A pattern missing here costs a re-run, never a wrong cell.
function stable(text) {
  let t = String(text);
  const drawn = [/<HOST>\/[^/\s"\\]*-([A-Za-z0-9]{6})(?=[/\\"'\s,]|$)/g, /(?:\bID: |\btask: |task_id\\?":\s?\\?")([a-z0-9]{9})\b/g];
  for (const re of drawn) for (const [, id] of [...t.matchAll(re)]) t = t.split(id).join('<ID>');
  return t.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<ID>')
    .replace(/\bwf_[0-9a-f]{8}-[0-9a-f]{3}\b/g, 'wf_<ID>').replace(/\ba[0-9a-f]{16}\b/g, '<ID>').replace(/\b[0-9a-f]{8}\b/g, '<ID>')
    .replace(/\bwork-[0-9a-f]{2} \[[0-9a-f]{6}\]/g, 'work-<ID>').replace(/\bWF-PAGE-[0-9a-f]{12}\b/g, 'WF-PAGE-<ID>')
    .replace(/\bsleep 37\.\d+/g, 'sleep 37.<N>').replace(/\bduration_ms: \d+/g, 'duration_ms: <N>')
    .replace(/\bfor \d\d:\d\d:\d\d \(in \d+s\)/g, 'for <TIME>').replace(/\bJan 1 \d+:\d\d[ap]m/g, 'Jan 1 <TIME>');
}
const answerKey = (o) => crypto.createHash('sha256').update(JSON.stringify(o.answer && [stable(o.answer.text), o.answer.isError])).digest('hex').slice(0, 16);

// One call of one turn of one driver, in one mode.
const callKey = (o) => [o.file, o.call, o.mode, o.scenario].join('\0');
// Which observation a record was judged against, and what it said: carried on the record (reportCell's `recording`).
const recordingOf = (o) => ({ upstream: o.upstream, date: o.date, file: o.file, call: o.call, mode: o.mode, scenario: o.scenario, answer: answerKey(o) });
// The answer the committed recording gives now for the call a record was judged on, or null when it holds none: part of
// the record's identity (gate.cjs identityOfRecord), so a reference re-recorded with another answer makes it stale.
let answersMemo;
function answerNow(recording, observations) {
  const all = observations ? new Map(observations.map((o) => [callKey(o), answerKey(o)]))
    : (answersMemo = answersMemo || new Map(readObservations().map((o) => [callKey(o), answerKey(o)])));
  return all.get(callKey(recording)) || null;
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
// -> { observation } | { why, none? }: `none`, there is no observation at all (rather than one that cannot be used)
function lookup({ file, call, mode, scenario }, { observations, pin, drivers } = {}) {
  const all = observations || (memo = memo || readObservations());
  const named = all.filter((o) => o.file === file && o.call === call && o.mode === mode);
  if (!named.length) return { none: true, why: `no recorded ${PLATFORM} observation of ${call} (${mode})` };
  const o = named.find((x) => x.scenario === scenario);
  if (!o) return { none: true, why: `${call} (${mode}) was recorded on ${PLATFORM} in another scenario than this turn's` };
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
  readObservations, answerKey, callKey, recordingOf, answerNow, staleness, usingRecorded, lookup, unjudged };
