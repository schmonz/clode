'use strict';
// floor.cjs — the fidelity ledger: which published run-targets clear the floor, computed from the matrix's cells
// (fidelity-matrix Task 10). scripts/ci/fidelity-ledger.mjs prints it.
//
// THE FLOOR is six RECIPE.md rows, all green for quaude on the run-target's own platform. MAINTAINER RULING 2026-08-04:
// tier 1 is strict, no partial credit. A named divergence is a known difference, so it is not green here.
//
// WHY COMPUTED. The tier, its date and its note used to be typed beside each leg in scripts/tjs-legs.mjs, from rows typed
// into test/fidelity/RESULTS.md, and two checks existed to catch the typing drifting. A row stayed green there until
// someone wrote that it was not: haiku-x64 kept one through 14 red builds. A matrix cell is green only while a record
// made on this tree's engine, quaude and driver says so, so there is nothing to type and nothing to drift.
//
// The floor's rows come from RECIPE.md, so unlike the whole matrix (gate.cjs loadInputs) no provider carve is needed.
const { aggregate, cellKey } = require('./model.cjs');
const G = require('./gate.cjs');

const FLOOR_ROWS = ['A1', 'B1', 'B4', 'C1', 'D1', 'G7'].map((id) => `recipe:${id}`);
// darwin-x64 is measured on the oldest macOS it runs on, and that is the platform its cells are recorded under.
const platformOf = (runTarget) => (runTarget === 'darwin-x64' ? 'darwin-x64-10.9' : runTarget);

// resultsDir: the records CI's jobs collected (CLODE_MATRIX_RESULTS); null = the rigs' committed records alone.
function ledgerInputs({ resultsDir = process.env.CLODE_MATRIX_RESULTS || null } = {}) {
  const named = JSON.parse(require('node:fs').readFileSync(G.NAMED, 'utf8'));
  return { results: G.resultInputs(resultsDir).results || [], identityNow: G.identityOfRecord(), named, resultsDir };
}

// -> [{ runTarget, tier, green, red, missing }], one per published run-target; missing is every floor row not green, red
// ones included.
function ledger({ results, identityNow, named }) {
  const compiled = G.compileNamed(named);
  if (compiled.broken.length) throw new Error(`fidelity ledger: ${compiled.broken.join('; ')}`);
  const runTargets = require('../../../scripts/tjs-legs.mjs').publishedRunTargets();
  const { cells } = aggregate({ rows: FLOOR_ROWS, platforms: runTargets.map(platformOf), subjects: ['quaude'], results, identityNow,
    named: compiled.named, notTarget: () => null });
  return runTargets.map((runTarget) => {
    const state = (row) => cells.get(cellKey({ row, subject: 'quaude', platform: platformOf(runTarget) })).state;
    const green = FLOOR_ROWS.filter((row) => state(row) === 'green');
    return { runTarget, tier: green.length === FLOOR_ROWS.length ? 1 : 0, green, red: FLOOR_ROWS.filter((row) => state(row) === 'red'),
      missing: FLOOR_ROWS.filter((row) => !green.includes(row)) };
  });
}

module.exports = { FLOOR_ROWS, platformOf, ledgerInputs, ledger };
