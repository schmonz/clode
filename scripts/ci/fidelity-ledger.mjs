#!/usr/bin/env node
// The fidelity ledger, as a REPORT: which published run-targets clear the floor, computed from the fidelity matrix
// (test/fidelity/matrix/floor.cjs says what the floor is, and why nothing here is typed by hand).
//
//   [CLODE_MATRIX_RESULTS=<dir>] node scripts/ci/fidelity-ledger.mjs
//
// The directory holds the cells CI's jobs recorded (the matrix-results-* artifacts of a run); without it only the rigs'
// committed records are read.
//
// It ALWAYS EXITS 0: the right response to stale or missing evidence is usually to drive it again, and a hard failure
// would punish shipping unrelated changes. The matrix's own gate is what fails.
//
// Tier 1 is strict, so tiers alone would print one long list of tier 0. The gradient is in PARTIAL coverage: run-targets
// with any floor row green are listed, most covered first, and the rest are counted.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { FLOOR_ROWS, ledgerInputs, ledger } = require('../../test/fidelity/matrix/floor.cjs');

const ids = (rows) => rows.map((r) => r.replace(/^recipe:/, '')).join(',');
const inputs = ledgerInputs();
const rows = ledger(inputs);

console.log(`from ${inputs.results.length} record(s): the rigs' committed ones${inputs.resultsDir ? ` and ${inputs.resultsDir}`
  : "; CI's are not here (set CLODE_MATRIX_RESULTS to a run's downloaded matrix-results-*)"}`);
for (const [tier, name] of [[1, 'floor'], [0, 'built']]) {
  const list = rows.filter((r) => r.tier === tier);
  console.log(`\ntier ${tier} (${name}) — ${list.length}`);
  const some = list.filter((r) => r.green.length || r.red.length).sort((a, b) => b.green.length - a.green.length || a.runTarget.localeCompare(b.runTarget));
  for (const r of some) {
    console.log(`  ${r.runTarget.padEnd(22)}floor ${r.green.length}/${FLOOR_ROWS.length} (${ids(r.green) || 'none'})`
      + `${r.missing.length ? `  missing ${ids(r.missing)}` : ''}${r.red.length ? `  red ${ids(r.red)}` : ''}`);
  }
  const none = list.filter((r) => !some.includes(r));
  if (none.length) console.log(`  ${none.length} with no floor row measured: ${none.map((r) => r.runTarget).join(', ')}`);
}

const covered = rows.filter((r) => r.green.length);
console.log(`\n${rows.filter((r) => r.tier >= 1).length} of ${rows.length} run-targets are tier 1 or better.`);
console.log(`${covered.length} of ${rows.length} run-targets have any floor row green (${ids(FLOOR_ROWS)}).`);
const nowhere = FLOOR_ROWS.filter((row) => rows.every((r) => r.missing.includes(row)));
if (nowhere.length) console.log(`Green on no run-target: ${ids(nowhere)}.`);
