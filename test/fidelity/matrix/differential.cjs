'use strict';
// differential.cjs — how a fidelity DIFFERENTIAL reports its matrix cells (fidelity-matrix Task 7b).
//
// A differential runs a REFERENCE (upstream's native, or naude) and the SUBJECT (quaude, or naude where spec.subject says
// so) on one scenario, and judges the subject against what the reference did. Each subject is judged by its own test and
// its own call, against the one run of the reference, so neither's failure reaches the other's cell. Its cell is that
// judgment, so it is reported where the test already decides it, from the same checks the test asserts, never from a second reading of the outputs: a cell must
// never read match while its test fails (controller ruling, Task 7a review). Two shapes, one rule set:
//
//   judgeCells(spec, { reference, subject })  for a test that asserts inline. The two arguments are the test's own
//       assertions, split: `reference` the ones about the reference (it ran, it answered), `subject` the rest (quaude's
//       own, and quaude against the reference). Both run, in that order; the first that throws is rethrown, so the
//       test fails exactly as it did, and the cell is reported first:
//         - the reference's checks failed, or its run was cut by the harness's timeout: NOTHING (the reference never
//           gave an answer to judge against; the test is red on its own);
//         - the subject's run was cut by the timeout while the reference's finished: diverge, "<subject> hung" (a hang
//           the reference did not have; controller ruling 2026-12-25);
//         - the subject's checks failed: diverge, the detail the failed assertion's message;
//         - the subject's checks passed and RETURNED { diverges: detail }: diverge, that detail, and the test passes. Only
//           for a divergence the test exists to observe (a named one, test/fidelity/matrix/named.json, whose detail is
//           what the entry's `matches` reads); the gate, not the test, decides it is named;
//         - else match.
//   guardCells(spec) -> onGate(result)  for a guard (test/guard.cjs): handed to guardTests, it sees the live gate's
//       verdict. SKIP never reaches it; BROKEN (the guard was blind) and any finding `referenceFinding` matches report
//       NOTHING; otherwise VIOLATION is diverge (the findings) and OK is match.
//   spec.conditions  what both sides were run under, when it is part of what the cell says (test/stated-renderer.cjs):
//       it opens the detail of every record, match included. A function is asked when the record is made.
//   What a passing guard saw differ and did not count (test/guard.cjs `letThrough`) closes a match's detail.
//   reportVerdict(spec, { verdict, detail, failed })  for a test that has already judged many rows at once
//       (node-api-cells.cjs, the node:* family).
//
// ROWS are string literals at the call site (controller ruling: a static scan maps tests to rows; the node:* family's
// are data, and rows/node-api.cjs's NODE_API_PROVIDERS maps them instead), and each must be a
// row of rows-golden.json, or this throws: a typo would otherwise report a cell no row reads. REFERENCE 'upstream' must
// be the pinned version (UPSTREAM_PIN) when a version is given, as test/tool-driver.cjs's noteToolCells requires,
// checked only when CLODE_MATRIX_OUT is set (a plain run records nothing and is not refused for an instrument it does
// not use). Every record goes through report-cell.cjs's reportCell; driverFiles is the calling test file.
//
// A FAILURE IS NEVER NAMED. The gate reads a fresh diverge whose detail a named.json entry's `matches` reads as that
// named divergence, which counts toward 100%. Only a { diverges } return (the divergence the test exists to observe)
// may be read that way. A failed subject check, a hang (HUNG) and a guard VIOLATION are failures: should their detail
// happen to use the named entry's words (a quaude regression described in the divergence's own vocabulary, e.g.
// "quaude ran the host rg"), the cell would read named while its test is red. So such a detail is withheld from the
// record: the cell keeps diverge with UNNAMEABLE's words instead, and the test's own failure carries the message.
const fs = require('node:fs');
const path = require('node:path');

const GOLDEN = path.join(__dirname, 'rows-golden.json');
let goldenMemo;
function goldenRows() {
  if (!goldenMemo) goldenMemo = new Set(JSON.parse(fs.readFileSync(GOLDEN, 'utf8')).rows);
  return goldenMemo;
}

const NAMED = path.join(__dirname, 'named.json');
let namedMemo;
function namedEntries() {
  if (!namedMemo) namedMemo = require('./gate.cjs').compileNamed(JSON.parse(fs.readFileSync(NAMED, 'utf8'))).named;
  return namedMemo;
}

const clip = (x) => (x.length > 600 ? `${x.slice(0, 600)}...` : x);
const hung = (subject) => `${subject} hung: its run did not finish within the harness's budget, which the reference's finished within`;
const unnameable = (subject) => `${subject} FAILED this differential's check; the failure's own words read like a named divergence of `
  + 'this row, so they are withheld from the record (a failure is never named): see the test\'s failure for them';
const HUNG = hung('quaude'), UNNAMEABLE = unnameable('quaude');

// The named.json entries that would read a record of `row` (the row's own, and any per-cell key under it).
function namedFor(named, row) {
  return [...named()].filter(([k]) => k === row || k.startsWith(`${row}|`)).map(([, e]) => e.matches);
}
// A failure's detail for `row`, made unreadable as named: unnameable's words when any of the row's entries would read it.
function failureDetail(s, row, detail) {
  return namedFor(s.named, row).some((re) => re.test(detail)) ? unnameable(s.subject) : detail;
}

function validRows(rows, known) {
  if (!Array.isArray(rows) || !rows.length || !rows.every((r) => typeof r === 'string' && r)) {
    throw new Error(`differential: rows must be a non-empty array of row ids, got ${JSON.stringify(rows)}`);
  }
  const unknown = rows.filter((r) => !known(r));
  if (unknown.length) throw new Error(`differential: ${unknown.join(', ')} is not a row of rows-golden.json`);
}

function checkPin(reference, referenceVersion, pin) {
  if (reference !== 'upstream' || referenceVersion === undefined) return;
  const want = pin();
  if (referenceVersion !== want) {
    throw new Error(`differential: the upstream reference that ran is ${referenceVersion}, not the pinned ${want}: a cell `
      + 'judged against it is not upstream\'s; point CLODE_PROVIDER_BIN at the pinned provider');
  }
}

function defaults(o) {
  const rc = () => require('./report-cell.cjs');
  return {
    subject: 'quaude', platform: undefined, driverFiles: undefined,
    report: (rec) => rc().reportCell(rec),
    known: (r) => goldenRows().has(r),
    named: () => namedEntries(),
    pin: () => require('../../provider-resolve.cjs').pinnedVersion(),
    enabled: () => !!process.env.CLODE_MATRIX_OUT,
    callerFile: () => rc().callerFile([__filename]),
    ...o,
  };
}

// failed: the detail is a FAILURE's (subject check, hang, guard VIOLATION), never to be read as named.
function emit(s, verdict, detail, referenceOutput, failed = false) {
  const driverFiles = s.driverFiles || [s.callerFile()];
  for (const row of s.rows) {
    const said = detail === undefined ? undefined : failed ? failureDetail(s, row, detail) : detail;
    const d = [typeof s.conditions === 'function' ? s.conditions() : s.conditions, said].filter((x) => x !== undefined).map(String).join('; ');
    s.report({ row, subject: s.subject, platform: s.platform, verdict, reference: s.reference,
      referenceOutput: referenceOutput === undefined ? null : referenceOutput, driverFiles,
      ...(d === '' ? {} : { detail: clip(d) }) });
  }
}

function judgeCells(spec, { reference: refCheck = () => {}, subject: subjCheck = () => {} } = {}) {
  const s = defaults(spec);
  validRows(s.rows, s.known);
  let refErr = null, subjErr = null, said;
  try { refCheck(); } catch (e) { refErr = e; }
  if (!refErr) { try { said = subjCheck(); } catch (e) { subjErr = e; } }
  const expected = said && typeof said === 'object' && typeof said.diverges === 'string' && said.diverges ? said.diverges : null;
  if (said !== undefined && !expected) throw new Error('differential: a subject check returns nothing, or { diverges: <detail> } for a divergence its test expects');
  if (s.enabled() && !refErr && !s.referenceTimedOut) {
    checkPin(s.reference, s.referenceVersion, s.pin);
    if (s.subjectTimedOut) emit(s, 'diverge', hung(s.subject), s.referenceOutput, true);
    else if (subjErr) emit(s, 'diverge', String(subjErr && subjErr.message || subjErr), s.referenceOutput, true);
    else if (expected) emit(s, 'diverge', expected, s.referenceOutput);
    else emit(s, 'match', undefined, s.referenceOutput);
  }
  if (refErr) throw refErr;
  if (subjErr) throw subjErr;
}

function guardCells(spec) {
  const s = defaults(spec);
  validRows(s.rows, s.known);
  // the test file that made this hook, now: by the time the gate calls it, the caller is test/guard.cjs
  s.driverFiles = s.driverFiles || [s.callerFile()];
  const isRef = (f) => !!s.referenceFinding && s.referenceFinding.test(f);
  return function onGate(r) {
    if (!s.enabled() || r.verdict === 'SKIP' || r.verdict === 'BROKEN') return;
    if (r.findings.some(isRef)) return;
    checkPin(s.reference, typeof s.referenceVersion === 'function' ? s.referenceVersion() : s.referenceVersion, s.pin);
    const out = { examined: r.examined };
    if (r.verdict === 'OK') emit(s, 'match', (r.letThrough || []).join('; ') || undefined, out);
    else emit(s, 'diverge', s.detail ? s.detail(r) : r.findings.join('; '), out, true);
  };
}

// For a provider whose test has already judged many rows at once (node-api-cells.cjs): the verdict as decided, through
// the same checks and the same rule that a failure is never named. `failed`: the test fails for this row.
function reportVerdict(spec, { verdict, detail, failed = false }) {
  const s = defaults(spec);
  validRows(s.rows, s.known);
  if (!s.enabled()) return;
  if (failed && verdict === 'match') throw new Error(`differential: ${s.rows.join(', ')} cannot match while its test fails`);
  emit(s, verdict, detail, s.referenceOutput, failed);
}

module.exports = { judgeCells, guardCells, reportVerdict, hung, unnameable, HUNG, UNNAMEABLE };
