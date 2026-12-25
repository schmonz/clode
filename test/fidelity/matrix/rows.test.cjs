'use strict';
// rows.test.cjs — the matrix's rows are GENERATED, never hand-listed. WHY these tests: a row
// generator that silently returns fewer rows shrinks the denominator of the 100% claim, so a
// generator that cannot read its source must say BROKEN (and claim no rows), and the live
// carve must yield exactly the tools the tool-coverage gate counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { toolRows, carveTextFor, extractRegistry } = require('./rows/tools.cjs');
const { recipeRows } = require('./rows/recipe.cjs');
const { allRows } = require('./rows/index.cjs');

const RECIPE = path.join(__dirname, '..', 'RECIPE.md');
const recipeText = () => fs.readFileSync(RECIPE, 'utf8');

let CARVE = null;
function liveCarve() {
  const bin = process.env.CLODE_PROVIDER_BIN;
  if (!bin || !fs.existsSync(bin)) return null;
  if (CARVE === null) CARVE = carveTextFor(bin);
  return CARVE;
}

// 105 at the pin (2.1.337): the count the tool-coverage gate prints for this carve ("105 tool(s): 102 in
// getAllBaseTools, 0 added by getTools, 3 registered outside"). The plan said 90, an older pin's count.
test('toolRows on the live carve has 105 tools, the gate\'s count', (t) => {
  const carve = liveCarve();
  if (carve === null) { t.skip('no CLODE_PROVIDER_BIN (point it at a real claude binary to run this)'); return; }
  const r = toolRows(carve);
  assert.deepEqual(r.broken, []);
  const tools = new Set(r.rows.map((id) => id.split(':')[1]));
  assert.equal(tools.size, 105);
  assert.equal(tools.size, extractRegistry(carve).tools.size, 'the same registry the gate reads');
  assert.ok(r.rows.includes('tool:Bash:sandbox:on'), 'Bash has the sandbox:on mode, spelled as the gate spells it');
  assert.ok(r.rows.includes('tool:Read:print'));
  assert.ok(!r.rows.includes('tool:Grep:unlisted'), 'a search opt-in tool has no unlisted mode');
  for (const id of r.rows) assert.match(id, /^tool:[^:]+:.+$/);
});

test('generator reports BROKEN on a missing anchor', () => {
  const r = toolRows('var x={baseTools:a,getTools:b,assembleToolPool:c};');
  assert.deepEqual(r.rows, []);
  assert.ok(r.broken.some((b) => b.includes('getAllBaseTools')), r.broken.join('\n'));
});

test('recipeRows reads every RECIPE.md row id', () => {
  const text = recipeText();
  const expected = text.split('\n').filter((l) => /^\|\s*[A-Z]\d+\s*\|/.test(l)).length;
  const r = recipeRows(text);
  assert.deepEqual(r.broken, []);
  assert.equal(r.rows.length, expected);
  assert.ok(expected > 0);
});

test('recipe ids are stable', () => {
  const r = recipeRows(recipeText());
  assert.ok(r.rows.includes('recipe:A1'));
  assert.ok(r.rows.includes('recipe:C5'));
});

test('recipeRows reports BROKEN on text with no rows, or a doubled id', () => {
  assert.deepEqual(recipeRows('# nothing here\n').rows, []);
  assert.ok(recipeRows('# nothing here\n').broken.length > 0);
  const dup = recipeRows('| A1 | x |\n| A1 | y |\n');
  assert.deepEqual(dup.rows, []);
  assert.ok(dup.broken.some((b) => b.includes('A1')));
});

test('allRows is the sorted union, by family, and carries every family\'s BROKEN', () => {
  const recipe = '| B2 | x |\n| A1 | y |\n';
  const a = allRows('no registry here', recipe);
  assert.deepEqual(a.byFamily.recipe, ['recipe:A1', 'recipe:B2']);
  assert.deepEqual(a.byFamily.tool, []);
  assert.deepEqual(a.rows, ['recipe:A1', 'recipe:B2']);
  assert.ok(a.broken.some((b) => b.startsWith('tool: ')), a.broken.join('\n'));
  const carve = liveCarve();
  if (carve === null) return;
  const live = allRows(carve, recipeText());
  assert.deepEqual(live.rows, [...live.byFamily.tool, ...live.byFamily.recipe].sort());
  assert.deepEqual(live.broken, []);
});
