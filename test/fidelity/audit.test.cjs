'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { auditRows } = require('../fidelity/audit.mjs');
const { reportedRows, providerSources, auditView } = require('./matrix/recipe-providers.cjs');
const { recipeRows } = require('./matrix/rows/recipe.cjs');
const REPO = path.resolve(__dirname, '..', '..');
const RECIPE = () => fs.readFileSync(path.join(REPO, 'test/fidelity/RECIPE.md'), 'utf8');

const SAMPLE = [
  '| A1 | → theme persists | ok | platform | test/node-shim-fs.test.cjs |',
  '| A2 | ? creds persist  | ok | platform | NEW |',
  '| D1 | → /quit exits    | ok | platform | NEW |',
  '| J1 | → rc connects | ok | - | test/websocket-oracle.test.cjs |',
  '| J9 | → future | ok | - | NEW |',
].join('\n');

test('audit flags regression rows with NEW or missing tests, ignores probes', () => {
  const r = auditRows(SAMPLE, (p) => p === 'test/node-shim-fs.test.cjs' || p === 'test/websocket-oracle.test.cjs');
  assert.deepStrictEqual(r.gaps.map((g) => g.id), ['D1', 'J9']); // A1/J1 guarded, A2 is a probe
  assert.deepStrictEqual(r.guarded, ['A1', 'J1']);
});

test('every → row in the real RECIPE.md cites a live guarding test (gaps: 0)', () => {
  const repo = path.resolve(__dirname, '..', '..');
  const text = fs.readFileSync(path.join(repo, 'test/fidelity/RECIPE.md'), 'utf8');
  const r = auditRows(text, (p) => fs.existsSync(path.join(repo, p)));
  assert.deepStrictEqual(r.gaps, [], `unguarded → rows: ${JSON.stringify(r.gaps)}`);
  assert.ok(r.guarded.length >= 19, `expected ≥19 guarded rows, got ${r.guarded.length}`);
});

// THE AUDIT AS A VIEW OF THE MATRIX (fidelity-matrix Task 10). "Guarded" used to mean that the file the row's prose cites
// exists. What the matrix can show is stronger: some test REPORTS the row's cell (matrix/recipe-providers.cjs reads which,
// from the rows the providers spell). A row no test reports is unmeasured on every platform, and the audit says so.

// The → rows no test reports: their cited test exists (the check above, kept for them because the matrix says nothing
// here), but it compares the subject with no reference in a form the matrix takes. H5 is the exception, and not for want
// of a comparison: its test is skipped because the two DIFFER. With the same config and mock, the bundle under node (naude)
// connects to an MCP server over WebSocket and calls its tool; under quaude's engine it never connects (BACKLOG.md
// "MCP-over-WebSocket"; seen again on darwin-arm64 at 2.1.337, 2026-12-26). Exact: a row that gains a provider
// leaves this list, and a row that loses its last one fails, so the list only shrinks by work and never grows unseen.
const UNREPORTED = ['A1', 'B1', 'B4', 'B5', 'C1', 'C2', 'C5', 'C6', 'D1', 'D2', 'D3', 'D4', 'E1', 'E2', 'F1', 'F2', 'G1',
  'H1', 'H3', 'H4', 'H5', 'H7', 'I1', 'I2', 'J1', 'J2', 'J3', 'J4', 'J5'];

test('every → row is reported by a provider, or is one of the rows known to be unmeasured', () => {
  const v = auditView(RECIPE(), reportedRows(providerSources()));
  assert.deepStrictEqual(v.refused, []);
  assert.deepStrictEqual(v.unreported, UNREPORTED, 'a row left this list: delete it here; a row joined it: its last provider stopped reporting it');
  assert.deepStrictEqual(Object.keys(v.reported), ['D6', 'F6', 'G2', 'H2', 'H6']);
  assert.deepStrictEqual(v.reported.H2, ['test/fidelity/slash-command-diff.test.cjs']);
  assert.deepStrictEqual(v.unknown, [], 'a provider reports a recipe row RECIPE.md does not have');
  // The same rows the matrix has: every audited id is one of its recipe rows.
  const rows = new Set(recipeRows(RECIPE()).rows);
  for (const id of [...v.unreported, ...Object.keys(v.reported)]) assert.ok(rows.has(`recipe:${id}`), id);
});

test('a → row whose provider stops reporting it shows as unreported; a cited file that exists does not hide it', () => {
  const recipe = '| C5 | → x | y | - | test/node-shim-truncate.test.cjs |\n| C7 | ? probe | y | - | NEW |';
  const by = (row) => ({ rows: { [row]: ['test/x.test.cjs'] }, refused: [] });
  const on = auditView(recipe, by('recipe:C5'));
  assert.deepStrictEqual([on.reported, on.unreported], [{ C5: ['test/x.test.cjs'] }, []]);
  const off = auditView(recipe, by('slash:/status'));
  assert.deepStrictEqual([off.reported, off.unreported], [{}, ['C5']]);
  assert.deepStrictEqual(auditView(recipe, by('recipe:Z9')).unknown, ['recipe:Z9 (test/x.test.cjs)']);
});
