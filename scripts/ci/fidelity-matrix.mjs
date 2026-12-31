#!/usr/bin/env node
// fidelity-matrix.mjs — print the fidelity matrix: counts per state and family, the first-ring percent (overall,
// per subject, per platform), the red cells with their sources and what differed, the named and held-back cells, the
// stale cells, the undecided cells with why, and the known gaps (behaviours not yet rows).
//
//   node scripts/ci/fidelity-matrix.mjs [--results <dir>] [--json] [--verbose] [--summary <file>] [--bless] [--add-new-rows]
//                                    [--record-absences]
//
//   --results <dir>  reportCell records to judge (default: $CLODE_MATRIX_RESULTS), beside the rigs' committed ones
//                    (test/fidelity/matrix/results/)
//   --json           the report as JSON
//   --verbose        list every stale cell (by default they are counted by family, subject and platform)
//   --summary <file> also APPEND the report as markdown to <file> (CI's $GITHUB_STEP_SUMMARY), with how many records
//                    each directory directly under --results holds (CI downloads one per reporting job)
//   --bless          add every fresh green cell to test/fidelity/matrix/baseline.json (it only grows); when and from
//                    what: test/fidelity/PLATFORMS.md, "Blessing"
//   --add-new-rows   add newly generated rows to test/fidelity/matrix/rows-golden.json (a removal is never written
//                    for you: it needs a reason in `retired`, by hand)
//   --record-absences  write which rows of the union each first-ring carve lacks to carve-absences.json: read the diff,
//                    since every one leaves the 100%
//   A flag that writes needs every first-ring carve: without them it exits 2, having written nothing.
//
// WHY A REPORT THAT ALWAYS EXITS 0. The verdict is the gate's (test/fidelity/matrix/gate.test.cjs, guard
// `fidelity-matrix`); this prints what the gate judged from, and more. Both read through test/fidelity/matrix/gate.cjs,
// so they cannot disagree. Its rows are the union over every first-ring provider carve at the pin, found under the
// scratch HOMEs CLODE_MATRIX_PROVIDER_HOME (+ _MUSL) name; with any missing it says which, and prints no matrix
// rather than one computed from fewer carves.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const G = require('../../test/fidelity/matrix/gate.cjs');

function parseArgs(argv) {
  const a = { results: process.env.CLODE_MATRIX_RESULTS || null, json: false, bless: false, addNewRows: false, recordAbsences: false, verbose: false, summary: null };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--results' || x === '--summary') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) { process.stderr.write(`fidelity-matrix: ${x} needs a ${x === '--results' ? 'directory' : 'file'}\n`); process.exit(2); }
      a[x.slice(2)] = v;
    }
    else if (x === '--verbose') a.verbose = true;
    else if (x === '--json') a.json = true;
    else if (x === '--bless') a.bless = true;
    else if (x === '--add-new-rows') a.addNewRows = true;
    else if (x === '--record-absences') a.recordAbsences = true;
    else { process.stderr.write(`fidelity-matrix: unknown argument ${x}\n`); process.exit(2); }
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));
const inputs = G.loadInputs({ resultsDir: args.results });
if (inputs.skip) {
  process.stdout.write(`fidelity-matrix: no report: ${inputs.skip}\n`);
  if (args.bless || args.addNewRows || args.recordAbsences) { process.stderr.write('fidelity-matrix: nothing was written: that needs the matrix\n'); process.exit(2); }
  if (args.summary) fs.appendFileSync(args.summary, `## Fidelity matrix: no report\n\n${inputs.skip}\n`);
  process.exit(0);
}
if (args.addNewRows) {
  const added = G.addNewRows(inputs.generated);
  process.stdout.write(`fidelity-matrix: ${added.length} new row(s) added to rows-golden.json\n`);
  inputs.golden = JSON.parse(require('node:fs').readFileSync(G.GOLDEN, 'utf8'));
}
if (args.recordAbsences) {
  process.stdout.write(`fidelity-matrix: ${G.recordAbsences(inputs)} change(s) recorded in carve-absences.json\n`);
  inputs.absences.committed = inputs.absences.live;
}
const report = G.buildReport(inputs);
if (args.json) process.stdout.write(`${JSON.stringify({ ...report, greens: undefined }, null, 2)}\n`);
else process.stdout.write(G.formatReport(report, { verbose: args.verbose }));
if (args.summary) {
  const { formatSummary } = require('../../test/fidelity/matrix/summary.cjs');
  const { readResults } = require('../../test/fidelity/matrix/report-cell.cjs');
  const jobs = args.results && fs.existsSync(args.results)
    ? fs.readdirSync(args.results, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  const sources = [...jobs.map((name) => ({ name, records: readResults(path.join(args.results, name)).length })),
    ...inputs.rigs.map((r) => ({ name: `${r.platform} (committed by its rig)`, records: r.records.length }))];
  // What fidelity-matrix-only-grows compared with: its note on a pass is otherwise in the gate step's log alone.
  let onlyGrows;
  try {
    const i = G.readOnlyGrowsInputs();
    const r = i.skip ? null : G.checkOnlyGrows(i);
    onlyGrows = r ? `${r.findings.length} finding(s) against ${r.note}` : `not judged: ${i.skip}`;
  } catch (e) { onlyGrows = `FAILED: ${e.message}`; }
  fs.appendFileSync(args.summary, formatSummary(report, { sources, missing: inputs.missingArtifacts, onlyGrows,
    annotations: G.checkRatchet(inputs).annotations || [] }));
}
if (args.bless && report.greens === null) {
  process.stdout.write('fidelity-matrix: not blessing: the generation is BROKEN, so no cell can be judged green\n');
  process.exitCode = 2;
} else if (args.bless) {
  const n = G.bless(report.greens);
  process.stdout.write(`fidelity-matrix: blessed ${n} fresh green cell(s) into baseline.json\n`);
}
