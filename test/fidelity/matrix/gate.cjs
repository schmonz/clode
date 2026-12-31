'use strict';
// gate.cjs — the fidelity matrix's ONE ratchet and the report it prints, as data in and data out.
//
// WHY ONE MODULE FOR BOTH. The gate (gate.test.cjs, guard `fidelity-matrix`) and the report
// (scripts/ci/fidelity-matrix.mjs) must read the same rows, the same named divergences, the same baseline and the
// same results the same way, or the report could say green where the gate says red. So everything they share
// lives here: where the committed files are, how the live rows are generated (ONCE per process: the union over
// five provider carves costs about two minutes), the pure ratchet check, and the report's arithmetic.
//
// THE ROWS ARE THE UNION OVER EVERY FIRST-RING CARVE (controller ruling). Upstream compiles behaviours out per
// platform, so one carve is not the row set; the union is rows/index.cjs unionRows over the carve that stands for
// each first-ring platform (applicability.cjs upstreamCarveOf), plus RECIPE.md's hand rows. With any of those
// carves absent the gate SKIPS, naming what is missing: rows computed from fewer carves are not the union, and a
// gate that called them that would report first-ring rows as retired.
//
// THE COMMITTED FILES, beside this one:
//   rows-golden.json  { rows, retired }: every row the generators produced when it was last updated. A row that
//                     stops being generated must move to `retired` WITH A REASON (a renamed row is a removal plus an
//                     addition, and the removal needs a reason); a new row must be added (it arrives unmeasured).
//   baseline.json     { green }: cell keys that were fresh green when someone ran `--bless`. Only ever grows; a cell
//                     leaves only by a reason in named.json or by its row being retired. A baseline cell that is
//                     fresh red is the ratchet slipping: the gate's VIOLATION.
//   carve-absences.json  { <carve>: [rows] }: the rows of the union each first-ring carve lacks. Such a row's cells are
//                     not-a-target there, which takes them out of the 100%, so what a carve lacks is held to this: a row
//                     that goes missing from one (a generator that stopped reading its shape there, upstream compiling it
//                     out) is a finding until someone records it (`--record-absences`), and so is one that came back.
//   named.json        { <cellKey|rowId>: { because, matches } | { because, pending: true } }: known divergences.
//                     `because` is the written reason and where it is recorded; `matches` is a regexp the diverging
//                     result's `detail` must match for the cell to be `named` (model.cjs): a named divergence never
//                     hides an unrelated red, because a divergence it does not describe stays red with the reason
//                     shown beside it. An entry with no `matches` is refused (BROKEN). `pending: true` marks a known
//                     divergence no provider yet reports a detail for: it counts for nothing and is listed in the report.
const fs = require('node:fs');
const path = require('node:path');
const { FIRST_RING, SUBJECTS, STATES, secondRing, cellKey, isStale, standing, percentText, aggregate } = require('./model.cjs');
const { readResults, readRigResults, readMarks } = require('./report-cell.cjs');
const { GOLDEN, BASELINE, NAMED, ABSENCES, RECIPE, pinnedNode } = require('./ledger-files.cjs');
const { unionRows } = require('./rows/index.cjs');
const { recipeRows } = require('./rows/recipe.cjs');
const { buildNotTarget, upstreamCarveOf } = require('./applicability.cjs');
const { providerKeyFor } = require('../../../libexec/provider-policy.cjs');
const cpaths = require('../../../libexec/clode-paths.cjs');
const { evidenceInputs, treeHash, requireClosure } = require('../../../scripts/lib/evidence-inputs.cjs');
const { execFileSync } = require('node:child_process');
const { upstreamPin } = require('../../../libexec/upstream-pin.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');

// KNOWN GAPS: behaviours the generators do not make rows of YET. Their cells are absent from the denominator, so the
// report names each one on every run; never invisible, never prose scattered in code. A gap closes when its
// generator lands: delete its line here in the same commit.
const KNOWN_GAPS = [
  'flag family covers the root program only (subcommand options not yet rows)',
  'env-policy (names upstream recognizes but does not read: settings-env allowlists, child-env scrub lists, sandbox policy tables) not yet rows',
  'env reads whose name is computed (189 on the macOS carve, 188 on the others) are counted, not rows: the scan cannot name them '
    + '(rows.test.cjs ENV_EXCLUDED_AT_PIN holds the counts)',
  'slash rows are built-ins only (skills, plugins, MCP, user commands are runtime-registered: hand RECIPE rows)',
];

const familyOf = (row) => row.split(':')[0];
const reasoned = (r) => typeof r === 'string' && r.trim().length > 0;
const platforms = () => [...FIRST_RING, ...secondRing()];
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const splitKey = (k) => { const [row, subject, platform] = k.split('|'); return { row, subject, platform }; };

// The upstream carves the union needs: one per first-ring platform's own carve (deduplicated).
function firstRingCarves() {
  return [...new Set(FIRST_RING.map(upstreamCarveOf))].sort();
}

// Where each first-ring carve's provider is, under the scratch HOMEs `clode fetch claude` filled (CLODE_FETCH_PLATFORM
// chose each). The store keys linux-x64 and linux-x64-musl alike (`linux-amd64`), so the musl provider lives under a
// second HOME. -> { bins: { <upstream platform>: path }, missing: [what and where], pin }.
function providerBins(env = process.env) {
  const pin = upstreamPin(REPO);
  if (!pin) throw new Error('UPSTREAM_PIN has no `claude-code <version>` line: the matrix has no carve to read');
  const bins = {};
  const missing = [];
  for (const p of firstRingCarves()) {
    const homeVar = p.endsWith('-musl') ? 'CLODE_MATRIX_PROVIDER_HOME_MUSL' : 'CLODE_MATRIX_PROVIDER_HOME';
    const home = env[homeVar];
    if (!home) { missing.push(`${p} (${homeVar} unset)`); continue; }
    const bin = path.join(cpaths.providerVersionDir({ HOME: home }, pin), providerKeyFor(p), 'claude');
    if (!fs.existsSync(bin)) { missing.push(`${p} (no ${bin})`); continue; }
    bins[p] = bin;
  }
  return { bins, missing, pin };
}

// THE LIVE ROWS, once per process per set of carves. -> { rows, broken, union|null, carveMs }. A carve the extractor cannot
// read is BROKEN, never a smaller union.
const liveMemo = new Map();
function liveRows(bins, recipeText = fs.readFileSync(RECIPE, 'utf8')) {
  const key = JSON.stringify(bins);
  if (liveMemo.has(key)) return liveMemo.get(key);
  const { carveTextFor } = require('./rows/tools.cjs');
  const carves = {};
  const broken = [];
  const t0 = Date.now();
  for (const [p, bin] of Object.entries(bins)) {
    try { carves[p] = carveTextFor(bin); } catch (e) { broken.push(`${p}: cannot carve: ${e.message}`); }
  }
  const union = broken.length ? null : unionRows(carves);
  const recipe = recipeRows(recipeText);
  const r = {
    rows: [...new Set([...(union ? union.rows : []), ...recipe.rows])].sort(),
    broken: [...broken, ...(union ? union.broken : []), ...recipe.broken.map((b) => `recipe: ${b}`)],
    union,
    carveMs: Date.now() - t0,
  };
  liveMemo.set(key, r);
  return r;
}

// Each record judged against ITS identity on this tree: the drivers hash is of the files the record names
// (report-cell's driverFiles). A record naming none, or a driver file that is gone, cannot be fresh.
// The tree's engine and product hashes are the same for every record of a subject: computed once per subject
// (evidenceInputs with no drivers), and only the drivers hash per set of files, exactly as evidenceInputs composes it.
function identityOfRecord(repo = REPO, { node = pinnedNode } = {}) {
  const drivers = new Map(), trees = new Map();
  const treeOf = (subject) => {
    if (!trees.has(subject)) {
      let id;
      try { id = evidenceInputs(repo, [], subject); } catch (e) { id = { [subject]: e.message }; }
      trees.set(subject, id);
    }
    return trees.get(subject);
  };
  return (rec) => {
    const files = Array.isArray(rec.driverFiles) ? rec.driverFiles : [];
    const k = files.join('\0');
    if (!drivers.has(k)) {
      let hash = 'the record names no driver files';
      if (files.length) try { hash = treeHash(repo, requireClosure(repo, files)); } catch (e) { hash = `its driver files are unreadable: ${e.message}`; }
      drivers.set(k, hash);
    }
    return { ...treeOf(rec.subject || 'quaude'), drivers: drivers.get(k),
      ...(rec.reference === 'node' ? { node: node() } : {}),
      // judged against upstream's recorded answer: what the recording says of that call now is part of what it stands on
      ...(rec.recording ? { reference: require('./recorded-reference.cjs').answerNow(rec.recording) } : {}) };
  };
}

// With CLODE_MATRIX_COLLECTED (ci.yml's fidelity-matrix job) the results directory holds one directory per artifact CI
// collected, so what each reporting job sent can be asked: a job that died, or recorded nothing (an empty upload makes no
// artifact), leaves no directory at all. `needs`: that job's own `toJSON(needs)`, each reporting job's result. One that
// failed or sent nothing is named, and no finding: its cells are unmeasured, and it is red itself. But where every job that
// reports a platform succeeded and sent its cells, a blessed cell of that platform with no record is a finding (checkRatchet).
// -> [{ artifact, job, platform, arrived, result }]
function collectedReports(resultsDir, { expected = require('../../lib/ci-matrix-reports.cjs').expectedReports(), needs = null } = {}) {
  return expected.map((r) => ({ ...r, arrived: fs.existsSync(path.join(resultsDir, r.artifact)), result: (needs && needs[r.job] && needs[r.job].result) || null }));
}
const missingArtifacts = (reports) => reports.filter((r) => !r.arrived).map((r) => r.artifact);
const reportFault = (r) => (r.result && r.result !== 'success' ? `${r.job} concluded ${r.result}` : r.arrived ? null : `${r.job} sent no ${r.artifact}`);
const missingLine = (names) => `MISSING: ${names.length} reporting job(s) uploaded no cells, so theirs are unmeasured: ${names.join(', ')}`;

// The results to judge: what CI collected in `resultsDir`, and what the rigs committed (results/<platform>.jsonl), less
// the matches held back by a call that was never judged (model.cjs standing), named in `held`. -> {
// results, held, collected, resultsDir, rigs }. `collected` is resultsDir's own count: rig records must not make a download that
// fetched nothing look like one that did. With no resultsDir the rigs' records are judged alone (none: null, rows only).
function resultInputs(resultsDir, rigs = readRigResults()) {
  const fromRigs = rigs.flatMap((r) => r.records);
  const collected = resultsDir ? readResults(resultsDir) : null;
  const { kept, held } = standing([...(collected || []), ...fromRigs], resultsDir ? readMarks(resultsDir).owed : []);
  return { results: collected || fromRigs.length ? kept : null, held,
    collected: collected ? collected.length : null, collectedKeys: collected ? [...new Set(collected.map(cellKey))] : [], resultsDir, rigs };
}

// A rig whose committed cells the tree has moved past: unmeasured, and said on every run, with the command that records
// them again. Never a finding: CI cannot drive the rig, so a red here is one nobody pushing could clear.
function staleRigs(i) {
  return (i.rigs || []).map(({ platform, records }) => {
    const cells = new Set(records.map(cellKey));
    const fresh = new Set(records.filter((r) => !isStale(r, i.identityNow)).map(cellKey));
    const stale = cells.size - fresh.size;
    return stale ? `rig ${platform}: ${stale} of ${cells.size} recorded cell(s) stale, so unmeasured: node scripts/ci/fidelity-matrix-record.mjs --platform ${platform}` : null;
  }).filter(Boolean);
}

// Everything the gate and the report judge, from the tree and the environment. -> { skip } | inputs.
//   resultsDir  where reportCell records were collected (CLODE_MATRIX_RESULTS); null = judge rows, and the rigs' cells.
function loadInputs({ env = process.env, resultsDir = env.CLODE_MATRIX_RESULTS || null } = {}) {
  const { bins, missing, pin } = providerBins(env);
  if (missing.length) {
    return { skip: `the matrix's rows are the union over every first-ring carve (${firstRingCarves().join(', ')}) at ${pin}, `
      + `and ${missing.length} ${missing.length === 1 ? 'is' : 'are'} not on hand: ${missing.join('; ')}. Set CLODE_MATRIX_PROVIDER_HOME (and _MUSL) to the `
      + 'scratch HOMEs `clode fetch claude` filled under CLODE_FETCH_PLATFORM' };
  }
  const live = liveRows(bins);
  const reports = resultsDir && env.CLODE_MATRIX_COLLECTED
    ? collectedReports(resultsDir, { needs: env.CLODE_MATRIX_NEEDS ? JSON.parse(env.CLODE_MATRIX_NEEDS) : null }) : [];
  const providerLog = [];
  // naude's engines are where `clode fetch node --target` put them: the same scratch HOME as the providers.
  const notTarget = live.union
    ? buildNotTarget({ union: live.union, env: { HOME: env.CLODE_MATRIX_PROVIDER_HOME }, log: (m) => providerLog.push(m) })
    : Object.assign(() => null, { undecided: () => 'the union is BROKEN' });
  return {
    pin,
    carves: Object.keys(bins).sort(),
    carveMs: live.carveMs,
    golden: readJson(GOLDEN),
    named: readJson(NAMED),
    baseline: readJson(BASELINE),
    absences: { committed: readJson(ABSENCES), live: live.union ? absencesOf(live.union) : null },
    generated: { rows: live.rows, broken: live.broken },
    ...resultInputs(resultsDir),
    reports,
    missingArtifacts: missingArtifacts(reports),
    identityNow: identityOfRecord(),
    notTarget,
    providerLog,
    platforms: platforms(),
    subjects: SUBJECTS,
    pinnedNode: pinnedNode(),
    runningNode: process.versions.node,
  };
}

// rows-golden vs what was generated. -> { added, removed (not retired with a reason), unreasoned, revived }.
function goldenDiff(golden, generatedRows) {
  const gen = new Set(generatedRows);
  const have = new Set(golden.rows);
  const retired = golden.retired || {};
  return {
    added: generatedRows.filter((r) => !have.has(r)),
    removed: golden.rows.filter((r) => !gen.has(r) && !reasoned(retired[r])),
    unreasoned: Object.keys(retired).filter((r) => !reasoned(retired[r])),
    revived: Object.keys(retired).filter((r) => gen.has(r)),
  };
}

// What each carve lacks of the union, a family whose generator was BROKEN there claiming nothing.
function absencesOf({ rows, byPlatform, brokenByPlatform }) {
  return Object.fromEntries(Object.keys(byPlatform).sort().map((p) => [p, rows.filter((r) => !byPlatform[p].has(r) && !brokenByPlatform[p].has(familyOf(r)))]));
}
function absenceFindings({ committed, live }) {
  const how = 'if that is true of the carve, record it: node scripts/ci/fidelity-matrix.mjs --record-absences';
  return [...new Set([...Object.keys(committed), ...Object.keys(live)])].sort().flatMap((carve) => {
    const [was, is] = [new Set(committed[carve] || []), new Set(live[carve] || [])];
    return [...[...is].filter((r) => !was.has(r)).map((r) => `row ${r} is absent from the ${carve} carve, and carve-absences.json does not say so, so its cells there left the count unseen: ${how}`),
      ...[...was].filter((r) => !is.has(r)).map((r) => `carve-absences.json says ${r} is absent from the ${carve} carve, and it is not: ${how}`)];
  });
}

// The node family moves with the node it is enumerated under; when it moves, say which node that is.
const nodeNote = (i) => `node:* rows are enumerated under the running node ${i.runningNode}; the suite's pinned node is `
  + `${i.pinnedNode} (.tool-versions), so a node bump explains node:* rows coming and going`;

// named.json -> { named: Map<key, { because, matches: RegExp }>, pending: [{ key, because }], broken: [why] }.
function compileNamed(raw) {
  const named = new Map();
  const pending = [];
  const broken = [];
  for (const [key, e] of Object.entries(raw || {})) {
    if (!e || typeof e !== 'object' || !reasoned(e.because)) { broken.push(`named.json entry ${key} has no \`because\``); continue; }
    if (e.pending === true) { pending.push({ key, because: e.because }); continue; }
    if (!reasoned(e.matches)) { broken.push(`named.json entry ${key} has no \`matches\` (a regexp over the diverging result's detail) and is not \`pending\``); continue; }
    let re;
    try { re = new RegExp(e.matches); } catch (err) { broken.push(`named.json entry ${key}'s \`matches\` is not a regexp: ${err.message}`); continue; }
    // A regexp that matches an empty detail names a divergence that says nothing: any divergence at all.
    if (re.test('')) { broken.push(`named.json entry ${key}'s \`matches\` ${JSON.stringify(e.matches)} matches an empty detail, so it would name any divergence`); continue; }
    named.set(key, { because: e.because, matches: re });
  }
  return { named, pending, broken };
}

function judgeCells(i) {
  return aggregate({ rows: i.generated.rows, platforms: i.platforms, subjects: i.subjects, results: i.results || [],
    identityNow: i.identityNow, named: compileNamed(i.named).named, notTarget: i.notTarget });
}

// The matches held back by a call that was never judged (model.cjs standing): cell -> why.
const heldCells = (i) => new Map((i.held || []).map(({ record, because }) => [cellKey(record), because]));

// Cells with at least one record, all stale: unmeasured because the tree moved, not because nothing ever ran.
function staleKeys(i, cells) {
  const recorded = new Set((i.results || []).map((r) => cellKey(r)));
  return [...recorded].filter((k) => cells.has(k) && cells.get(k).state === 'unmeasured').sort();
}

// Where the results judged came from, in words.
const sourceOf = (i) => [i.resultsDir, (i.rigs || []).length ? `the committed rig results (${i.rigs.map((r) => `${r.platform} ${r.records.length}`).join(', ')})` : null]
  .filter(Boolean).join(' and ');

// THE RATCHET (the guard's scan): PURE over loadInputs' shape. -> { findings, examined, note, annotations }.
//   1. every golden row is still generated, or retired with a reason;
//   2. every generated row is in the golden;
//   3. with results: no baseline cell is fresh red, or not a target any more, or, on a platform CI drives, without a
//      record although every job reporting that platform succeeded and sent its cells. A stale one, a rig's, and one whose
//      reporting job failed or sent nothing are annotations, each saying which;
//      and no fresh result is for a cell that is not a target, nor any CI collected for no cell at all: a provider that
//      reports such a cell judges what the matrix does not count, or names its platform or row wrongly;
//      what each carve lacks is what carve-absences.json says;
//   4. any generator BROKEN: examined 0, so the guard says BROKEN, listing them (as is a results directory with
//      no records: the baseline judged against nothing is blind, not clean; and a named.json entry the model cannot
//      use: no `because`, or neither `matches` nor `pending`).
// Plus the committed files' own integrity: a named entry or baseline cell must name a row that exists.
function checkRatchet(i) {
  if (i.generated.broken.length) {
    return { findings: i.generated.broken.map((b) => `generator BROKEN: ${b}`), examined: 0 };
  }
  const nb = compileNamed(i.named).broken;
  if (nb.length) return { findings: nb, examined: 0 };
  // Results asked for and none there (a download that fetched nothing) judged nothing: blind, not clean.
  if (i.results && (i.resultsDir && typeof i.collected === 'number' ? i.collected : i.results.length) === 0) {
    return { findings: [`CLODE_MATRIX_RESULTS names ${i.resultsDir}, which holds no reportCell records`,
      ...((i.missingArtifacts || []).length ? [missingLine(i.missingArtifacts)] : [])], examined: 0 };
  }
  const findings = [];
  const annotations = [];
  const gen = new Set(i.generated.rows);
  const retired = i.golden.retired || {};
  const d = goldenDiff(i.golden, i.generated.rows);
  const nodeMoved = [...d.added, ...d.removed].some((r) => familyOf(r) === 'node');
  const withNode = (r, text) => (familyOf(r) === 'node' ? `${text} (${nodeNote(i)})` : text);
  for (const r of d.removed) {
    findings.push(withNode(r, `row ${r} is no longer generated: a renamed row is a removal plus an addition, and the `
      + 'removal needs a reason (add it to rows-golden.json\'s `retired` with one)'));
  }
  for (const r of d.added) {
    findings.push(withNode(r, `new row ${r} is not in rows-golden.json: add it (it arrives unmeasured): `
      + 'node scripts/ci/fidelity-matrix.mjs --add-new-rows'));
  }
  for (const r of d.unreasoned) findings.push(`retired row ${r} has no reason`);
  for (const r of d.revived) findings.push(`row ${r} is retired but generated again: take it out of \`retired\``);
  const known = (row) => gen.has(row) || reasoned(retired[row]);
  const isCell = (k) => { const c = splitKey(k); return i.subjects.includes(c.subject) && i.platforms.includes(c.platform); };
  for (const k of Object.keys(i.named)) {
    if (!known(k.split('|')[0])) findings.push(`named.json entry ${k} names no generated or retired row`);
    if (k.includes('|') && !isCell(k)) findings.push(`named.json entry ${k} names no matrix subject and platform`);
  }
  const live = i.baseline.green.filter((k) => !reasoned(retired[splitKey(k).row]));
  for (const k of live) {
    if (!gen.has(splitKey(k).row)) findings.push(`baseline cell ${k} names no generated row`);
    else if (!isCell(k)) findings.push(`baseline cell ${k} names no matrix subject and platform`);
  }
  if (i.absences && i.absences.live) findings.push(...absenceFindings(i.absences));
  let note = `${gen.size} rows (${i.carves ? `${i.carves.length} carves + RECIPE.md` : 'synthetic'}); `
    + `${i.baseline.green.length} baseline cell(s)`;
  if (!i.baseline.green.length) note += `; ${NOTHING_BLESSED}`;
  if (i.carveMs !== undefined) note += `; ${carveTime(i.carveMs)}`;
  if (i.results) {
    const { cells } = judgeCells(i);
    const stale = new Set(staleKeys(i, cells));
    const held = heldCells(i);
    // why a cell with nothing to stand on is excused, or null: CI drives its platform, and nothing went wrong there
    const excuse = (k) => {
      const { platform } = splitKey(k);
      const from = (i.reports || []).filter((r) => r.platform === platform);
      if (!from.length) return i.resultsDir && (i.reports || []).length ? `no CI job reports ${platform}` : '';
      const faults = from.map(reportFault).filter(Boolean);
      return faults.length ? faults.join(', ') : null;
    };
    const quiet = (k) => (i.reports || []).filter((r) => r.platform === splitKey(k).platform).map((r) => r.job).join(', ');
    for (const k of live) {
      const c = cells.get(k);
      if (!c) continue;
      if (c.state === 'red') findings.push(`baseline cell ${k} is fresh red (it was green when blessed); sources: ${c.sources.join(', ')}`);
      else if (i.rigs && !i.resultsDir && !c.sources.length && !stale.has(k)) continue;   // nothing CI collected is here, and no rig recorded it
      else if (c.state === 'not-a-target') findings.push(`baseline cell ${k} is not a target any more, which takes it out of the count: ${c.reason}`);
      else if (c.state === 'unmeasured') {
        if (stale.has(k)) { annotations.push(`baseline cell ${k} is stale (its results ran on another tree): re-run its provider`); continue; }
        const what = held.has(k) ? `held back (${held.get(k)})` : 'unmeasured (no result)';
        const why = excuse(k);
        if (why === null) findings.push(`baseline cell ${k} is ${what}, though every CI job that reports ${splitKey(k).platform} succeeded and sent its cells (${quiet(k)}): what used to judge it no longer does`);
        else annotations.push(`baseline cell ${k} is ${what}${why ? `: ${why}` : ''}`);
      }
    }
    for (const [k, c] of cells) if (c.state === 'not-a-target' && c.sources.length) findings.push(`a fresh result is reported for ${k}, which is not a target (${c.reason}): its provider must not report it; sources: ${c.sources.join(', ')}`);
    for (const k of i.collectedKeys || []) if (!cells.has(k)) findings.push(`CI collected a result for ${k}, which is no cell of the matrix: its provider names a row, subject or platform the matrix does not have`);
    if (held.size) note += `; ${held.size} cell(s) had a match held back, a call of theirs never judged`;
    annotations.push(...staleRigs(i));
    note += `, judged against ${i.results.length} result(s) from ${sourceOf(i)}`;
  } else {
    note += '; no CLODE_MATRIX_RESULTS, so baseline cells were not judged (rows only)';
  }
  if ((i.missingArtifacts || []).length) note += `; ${missingLine(i.missingArtifacts)}`;
  if (nodeMoved) note += `; ${nodeNote(i)}`;
  if (annotations.length) note += `; ${annotations.length} annotation(s):\n      ${annotations.join('\n      ')}`;
  return { findings, examined: gen.size, note, annotations };
}

// Why each (subject, platform) could not be judged: unmeasured, with the reason shown.
function undecidedReasons(i) {
  const out = [];
  for (const subject of i.subjects) {
    for (const platform of i.platforms) {
      const why = i.notTarget.undecided ? i.notTarget.undecided(subject, platform) : null;
      if (why) out.push({ subject, platform, reason: why });
    }
  }
  return out;
}

// What carving and reading the rows cost, for the note and the report (absent on synthetic inputs).
const carveTime = (ms) => `${(ms / 1000).toFixed(0)}s to carve the providers and generate the rows`;

// Said on every run until someone blesses: with an empty baseline the ratchet above holds nothing.
const NOTHING_BLESSED = 'the baseline is EMPTY, so NO GREEN IS PROTECTED: a cell that was green and is not any more is no '
  + 'finding until it is blessed (test/fidelity/PLATFORMS.md, "Blessing")';
// A diverge's words, short enough for a list; the whole of them is in the record.
const clip = (s) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 240 ? `${t.slice(0, 240)}...` : t; };

const pct = (num, den) => (den === 0 ? 0 : (num / den) * 100);

// THE REPORT: counts per state (all cells) and per family (first ring), the first-ring percent overall and per
// subject and platform, the red cells with their sources, the stale cells, the undecided (subject, platform)s with
// why, the known gaps, and the golden diff. Data; formatReport prints it.
function buildReport(i) {
  const { cells, counts, percent, num, den } = judgeCells(i);
  // A BROKEN generation's rows are partial (a failed carve leaves RECIPE's alone): any percent over them is a lie.
  const partial = i.generated.broken.length > 0;
  const first = new Set(FIRST_RING);
  const zero = () => Object.fromEntries(STATES.map((s) => [s, 0]));
  const byFamily = {};
  const ring = {};
  const red = [];
  const known = [];
  for (const [k, c] of cells) {
    const { row, subject, platform } = splitKey(k);
    if (c.state === 'red') red.push({ cell: k, sources: c.sources, ...(c.detail === undefined ? {} : { detail: clip(c.detail) }), ...(c.named ? { named: c.named } : {}) });
    if (c.state === 'named') known.push({ cell: k, because: c.reason });
    if (!first.has(platform)) continue;
    const f = familyOf(row);
    byFamily[f] = byFamily[f] || zero();
    byFamily[f][c.state]++;
    const key = `${subject}|${platform}`;
    ring[key] = ring[key] || { num: 0, den: 0 };
    if (c.state !== 'not-a-target') {
      ring[key].den++;
      if (c.state === 'green' || c.state === 'named') ring[key].num++;
    }
  }
  const bySubject = {};
  const bySubjectPlatform = {};
  for (const s of i.subjects) {
    let num = 0;
    let den = 0;
    bySubjectPlatform[s] = {};
    for (const p of FIRST_RING) {
      const r = ring[`${s}|${p}`] || { num: 0, den: 0 };
      num += r.num; den += r.den;
      bySubjectPlatform[s][p] = { percent: pct(r.num, r.den), green: r.num, of: r.den };
    }
    bySubject[s] = { percent: pct(num, den), green: num, of: den };
  }
  const d = goldenDiff(i.golden, i.generated.rows);
  // Records no matrix cell has (a rig that labelled Mavericks `darwin-x64`, a row since renamed): counted, never dropped.
  const orphanCount = new Map();
  for (const rec of i.results || []) {
    const k = cellKey(rec);
    if (!cells.has(k)) orphanCount.set(k, (orphanCount.get(k) || 0) + 1);
  }
  const stale = staleKeys(i, cells);
  const groups = new Map();
  for (const k of stale) {
    const { row, subject, platform } = splitKey(k);
    const g = `${familyOf(row)}|${subject}|${platform}`;
    groups.set(g, (groups.get(g) || 0) + 1);
  }
  const named = compileNamed(i.named);
  return {
    pin: i.pin, carves: i.carves, carveMs: i.carveMs, rows: i.generated.rows.length, broken: i.generated.broken,
    results: i.results ? i.results.length : null, resultsDir: sourceOf(i),
    counts: partial ? null : counts,
    byFamily: partial ? null : byFamily,
    percent: partial ? null : percent,
    first: partial ? null : { green: num, of: den },
    unprotected: i.baseline.green.length ? null : NOTHING_BLESSED,
    bySubject: partial ? null : bySubject,
    bySubjectPlatform: partial ? null : bySubjectPlatform,
    red: red.sort((a, b) => (a.cell < b.cell ? -1 : 1)),
    named: known.sort((a, b) => (a.cell < b.cell ? -1 : 1)),
    held: [...heldCells(i)].sort().map(([cell, because]) => ({ cell, because })),
    stale,
    staleGroups: [...groups].sort().map(([group, n]) => ({ group, cells: n })),
    orphans: [...orphanCount].sort().map(([cell, records]) => ({ cell, records })),
    undecided: undecidedReasons(i),
    pending: named.pending,
    namedBroken: named.broken,
    knownGaps: KNOWN_GAPS,
    golden: { added: d.added, removed: d.removed, nodeNote: [...d.added, ...d.removed].some((r) => familyOf(r) === 'node') ? nodeNote(i) : null },
    providerLog: i.providerLog || [],
    greens: partial ? null : [...cells].filter(([, c]) => c.state === 'green').map(([k]) => k).sort(),
  };
}

function formatReport(r, { verbose = false } = {}) {
  const L = [];
  const f1 = (x) => percentText(x.green, x.of);
  L.push(`fidelity matrix at upstream ${r.pin}: ${r.rows} rows from the ${r.carves.join(', ')} carves + RECIPE.md`);
  if (r.carveMs !== undefined) L.push(carveTime(r.carveMs));
  L.push(r.results === null ? 'results: none (set --results or CLODE_MATRIX_RESULTS): every cell is unmeasured'
    : `results: ${r.results} record(s) from ${r.resultsDir}`);
  if (r.broken.length) L.push(`BROKEN generators (their rows are unknown, not absent):\n${r.broken.map((b) => `  ${b}`).join('\n')}`);
  L.push('');
  if (r.percent === null) {
    L.push('first ring: not computed: the generation is BROKEN, so its rows are partial and no percent or count over them is true');
  } else {
    L.push(`first ring: ${f1(r.first)} (green + named over every first-ring cell but not-a-target)`);
    for (const [s, v] of Object.entries(r.bySubject)) {
      L.push(`  ${s}: ${f1(v)} (${v.green}/${v.of})  `
        + Object.entries(r.bySubjectPlatform[s]).map(([p, x]) => `${p} ${f1(x)}`).join(', '));
    }
    L.push('');
    L.push(`cells by state (both rings): ${STATES.map((s) => `${s} ${r.counts[s]}`).join(', ')}`);
    L.push('first-ring cells by family:');
    for (const [f, c] of Object.entries(r.byFamily).sort()) L.push(`  ${f.padEnd(7)} ${STATES.map((s) => `${s} ${c[s]}`).join(', ')}`);
  }
  L.push('');
  if (r.unprotected) L.push(r.unprotected);
  L.push(`red cells: ${r.red.length}`);
  for (const x of r.red) {
    L.push(`  ${x.cell}  [${x.sources.join(', ')}]`);
    if (x.detail !== undefined) L.push(`    ${x.detail}`);
    if (x.named) L.push(`    a named divergence is on this cell, but this result is not it: ${x.named}`);
  }
  L.push(`named cells (a known divergence, counted as measured): ${r.named.length}`);
  for (const x of r.named) L.push(`  ${x.cell}: ${x.because}`);
  if (r.held.length) L.push(`matches held back (a call of theirs was never judged): ${r.held.length}`);
  for (const x of r.held) L.push(`  ${x.cell}: ${x.because}`);
  L.push(`stale cells (recorded on another tree, now unmeasured): ${r.stale.length}${r.stale.length ? ' (family | subject | platform; --verbose lists each)' : ''}`);
  for (const g of r.staleGroups) L.push(`  ${g.group.split('|').join(' | ')}: ${g.cells}`);
  if (verbose) for (const k of r.stale) L.push(`    ${k}`);
  if (r.orphans.length) {
    L.push(`records matching no matrix cell: ${r.orphans.reduce((n, o) => n + o.records, 0)} in ${r.orphans.length} cell(s)`);
    for (const o of r.orphans) L.push(`  ${o.cell} (${o.records} record${o.records === 1 ? '' : 's'})`);
  }
  if (r.namedBroken.length) {
    L.push(`named.json entries that failed to compile (the gate is BROKEN on them): ${r.namedBroken.length}`);
    for (const b of r.namedBroken) L.push(`  ${b}`);
  }
  L.push(`undecided (cells stay targets, unmeasured): ${r.undecided.length}`);
  for (const u of r.undecided) L.push(`  ${u.subject} on ${u.platform}: ${u.reason}`);
  L.push(`pending named divergences (known, no provider reports them yet; they count for nothing): ${r.pending.length}`);
  for (const p of r.pending) L.push(`  ${p.key}: ${p.because}`);
  L.push(`known gaps (not yet rows, so not in the denominator): ${r.knownGaps.length}`);
  for (const g of r.knownGaps) L.push(`  ${g}`);
  if (r.golden.added.length || r.golden.removed.length) {
    L.push(`rows-golden.json is behind: ${r.golden.added.length} new, ${r.golden.removed.length} gone without a reason`);
    for (const x of r.golden.added) L.push(`  + ${x}`);
    for (const x of r.golden.removed) L.push(`  - ${x}`);
    if (r.golden.nodeNote) L.push(`  ${r.golden.nodeNote}`);
  }
  // providerFor's fallbacks, logged (never silent), grouped by what was carved instead.
  const fallbacks = new Map();
  for (const m of new Set(r.providerLog)) {
    const f = /^clode: no upstream provider for (\S+); (.*)$/.exec(m);
    const k = f ? `no upstream provider, ${f[2]}, for` : m;
    if (!fallbacks.has(k)) fallbacks.set(k, []);
    if (f) fallbacks.get(k).push(f[1]);
  }
  for (const [k, ps] of fallbacks) L.push(`provider policy: ${k}${ps.length ? ` ${ps.join(', ')}` : ''}`);
  return `${L.join('\n')}\n`;
}

// ---- ONLY GROWS --------------------------------------------------------------------------------------------------
// baseline.json and rows-golden.json only grow: a golden row leaves only into `retired` with a reason; a baseline cell
// only with a reason in named.json (its cell or its row) or its row retired. The rows check above cannot see a row
// deleted from the golden in the same change that stops generating it, nor a blessed cell deleted by hand, so both
// files are held to their COMMITTED PREDECESSOR, the first of:
//   1. on a push to main in CI, what main was BEFORE the push (CLODE_MATRIX_BEFORE, github.event.before): one push
//      carries several commits, and HEAD~ would judge only the last. All zeros (the ref was just created) or a commit
//      this checkout does not have (a force push) cannot be judged against: the merge base with main stands in when
//      HEAD is not main, and the note says so; on main itself there is nothing left that spans the push, so it THROWS
//      (the gate fails, naming it), never a pass over the last commit alone.
//   2. the merge base with main (a branch's whole change), or HEAD~ on main.
const HISTORY_SKIP = 'no committed predecessor to hold baseline.json and rows-golden.json to: no merge base with main '
  + 'or origin/main, or no HEAD~ on main (a shallow clone?). The job running this gate needs actions/checkout '
  + '`fetch-depth: 0` (or deep enough to reach the merge base with main, and HEAD~ on main)';

const gitIn = (repo) => (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// -> { ref, why } | { skip }. Throws when a push's `before` cannot be judged against and nothing stands in for it.
function predecessorRef(git = gitIn(REPO), { before = process.env.CLODE_MATRIX_BEFORE } = {}) {
  let head;
  try { head = git(['rev-parse', 'HEAD']); } catch { return { skip: HISTORY_SKIP }; }
  let unusable = null;
  if (before) {
    if (/^0+$/.test(before)) unusable = `CLODE_MATRIX_BEFORE is ${before} (the push created this ref)`;
    else {
      try { return { ref: git(['rev-parse', '--verify', `${before}^{commit}`]), why: 'the ref before this push' }; }
      catch { unusable = `CLODE_MATRIX_BEFORE ${before} is not a commit in this checkout (a force push?)`; }
    }
  }
  for (const main of ['main', 'origin/main']) {
    let base;
    try { base = git(['merge-base', 'HEAD', main]); } catch { continue; }
    if (!base) continue;
    if (base !== head) return { ref: base, why: `the merge base with ${main}${unusable ? `, because ${unusable}` : ''}` };
    if (unusable) break;
    try { return { ref: git(['rev-parse', 'HEAD~']), why: 'HEAD~ (HEAD is main)' }; } catch { return { skip: HISTORY_SKIP }; }
  }
  if (unusable) {
    throw new Error(`${unusable}, and HEAD has no merge base with main to stand in for it: what this push did to baseline.json and `
      + 'rows-golden.json was not judged. Compare them by hand with what main was before the push');
  }
  return { skip: HISTORY_SKIP };
}

const rel = (f) => path.relative(REPO, f).split(path.sep).join('/');
// A predecessor with NEITHER file is from before the matrix existed: nothing could be lost since, so `before` is empty
// and the note says so (a pass that states why, once: the next push has both). One of the two missing, or either
// unreadable, throws.
function readOnlyGrowsInputs({ git = gitIn(REPO), before } = {}) {
  const p = predecessorRef(git, before === undefined ? {} : { before });
  if (p.skip) return p;
  const now = { golden: readJson(GOLDEN), baseline: readJson(BASELINE), named: readJson(NAMED), absences: readJson(ABSENCES) };
  const have = git(['ls-tree', '--name-only', p.ref, '--', rel(GOLDEN), rel(BASELINE)]).split('\n').filter(Boolean);
  if (have.length === 0) {
    return { ref: p.ref, why: p.why, firstAppearance: true, before: { golden: { rows: [] }, baseline: { green: [] } }, now };
  }
  // EVERY version the predecessor's first-parent history holds, not its own alone: a push that drops a blessed cell is red
  // once, and the next one would be compared with the already smaller file.
  const at = (ref, f) => JSON.parse(git(['show', `${ref}:${rel(f)}`]));
  const ever = (f, key) => {
    const past = git(['log', '--first-parent', '--diff-filter=d', '--format=%H', p.ref, '--', rel(f)]).split('\n').filter(Boolean);
    return [...new Set([p.ref, ...past].flatMap((ref) => at(ref, f)[key]))].sort();
  };
  return { ref: p.ref, why: `${p.why}, and every version before it`, before: { golden: { rows: ever(GOLDEN, 'rows') }, baseline: { green: ever(BASELINE, 'green') } }, now };
}

// PURE. -> { findings, examined, note }. A blessed cell leaves the baseline by a reason that counts: a compiled entry of
// named.json (a pending one names no divergence, so it excuses nothing), its row retired, or its row recorded as absent
// from the carve that stands for its platform.
function checkOnlyGrows({ before, now, ref, why, firstAppearance }) {
  if (firstAppearance) {
    return { findings: [], examined: now.golden.rows.length + now.baseline.green.length,
      note: `${ref.slice(0, 12)} (${why}) has neither baseline.json nor rows-golden.json: they first appear since, so nothing could have left them` };
  }
  const findings = [];
  const rows = new Set(now.golden.rows);
  const retired = now.golden.retired || {};
  const isRetired = (row) => reasoned(retired[row]);
  for (const r of before.golden.rows) {
    if (!rows.has(r) && !isRetired(r)) findings.push(`row ${r} was deleted from rows-golden.json since ${ref || 'the predecessor'}: move it to \`retired\` with a reason instead`);
  }
  const green = new Set(now.baseline.green);
  const { named } = compileNamed(now.named);
  const absent = ({ row, platform }) => FIRST_RING.includes(platform) && ((now.absences || {})[upstreamCarveOf(platform)] || []).includes(row);
  for (const k of before.baseline.green) {
    const { row } = splitKey(k);
    if (green.has(k) || isRetired(row) || named.has(k) || named.has(row) || absent(splitKey(k))) continue;
    findings.push(`baseline cell ${k} was deleted from baseline.json since ${ref || 'the predecessor'}: a blessed cell leaves only by a named divergence (named.json, not pending), its row retired, or its row absent from that platform's carve (carve-absences.json)`);
  }
  return { findings, examined: before.golden.rows.length + before.baseline.green.length,
    note: `${before.golden.rows.length} golden rows and ${before.baseline.green.length} baseline cells of ${ref ? `${ref.slice(0, 12)} (${why})` : 'the predecessor'}` };
}

// --bless: fresh greens join the baseline (it only grows). -> how many were added.
function bless(greens, file = BASELINE) {
  if (!Array.isArray(greens)) throw new Error('nothing to bless: the generation is BROKEN, so no cell can be judged green');
  const b = readJson(file);
  const have = new Set(b.green);
  const add = greens.filter((k) => !have.has(k));
  b.green = [...have, ...add].sort();
  fs.writeFileSync(file, `${JSON.stringify(b, null, 2)}\n`);
  return add.length;
}

// --record-absences: what each carve lacks now, as the gate compares it. Never from a BROKEN generation.
function recordAbsences(i, file = ABSENCES) {
  if (i.generated.broken.length || !i.absences.live) throw new Error(`refusing to update ${path.basename(file)} from a BROKEN generation: ${i.generated.broken.join('; ')}`);
  const n = absenceFindings({ committed: readJson(file), live: i.absences.live }).length;
  fs.writeFileSync(file, `${JSON.stringify(i.absences.live, null, 2)}\n`);
  return n;
}

// --add-new-rows: generated rows join the golden. Never removes one (a removal needs a written reason in `retired`),
// and never from a BROKEN generation (its rows are unknown).
function addNewRows(generated, file = GOLDEN) {
  if (generated.broken.length) throw new Error(`refusing to update ${path.basename(file)} from a BROKEN generation: ${generated.broken.join('; ')}`);
  const g = readJson(file);
  const have = new Set(g.rows);
  const add = generated.rows.filter((r) => !have.has(r));
  g.rows = [...have, ...add].sort();
  fs.writeFileSync(file, `${JSON.stringify(g, null, 2)}\n`);
  return add;
}

module.exports = {
  KNOWN_GAPS, GOLDEN, BASELINE, NAMED, ABSENCES, NOTHING_BLESSED,
  firstRingCarves, providerBins, liveRows, identityOfRecord, resultInputs, loadInputs, pinnedNode,
  goldenDiff, compileNamed, absencesOf, recordAbsences, checkRatchet, collectedReports, missingArtifacts, predecessorRef, readOnlyGrowsInputs, checkOnlyGrows, buildReport, formatReport, bless, addNewRows,
};
