'use strict';
// rows/recipe.cjs — the matrix's hand rows: one per RECIPE.md row (`recipe:<ID>`, e.g. recipe:C5),
// read with the SAME row regex test/fidelity/audit.mjs audits the recipe with, so the matrix and the
// audit can never disagree about which rows exist. A recipe with no row, or with an id spelled twice,
// is BROKEN and claims no rows (a doubled id would credit one row's evidence to another).
// require(esm) on purpose: keeps the generator synchronous (controller ruling, as model.cjs).
const { ROW_RE } = require('../../audit.mjs');

function recipeRows(recipeText) {
  const ids = [];
  for (const line of recipeText.split('\n')) {
    const m = line.match(ROW_RE);
    if (m) ids.push(m[1]);
  }
  const broken = [];
  if (!ids.length) broken.push('RECIPE.md has no `| <ID> |` row (the row regex of test/fidelity/audit.mjs matched nothing)');
  const doubled = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  for (const id of doubled) broken.push(`RECIPE.md spells the row id ${id} more than once`);
  return { rows: broken.length ? [] : ids.map((id) => `recipe:${id}`).sort(), broken };
}

module.exports = { recipeRows };
