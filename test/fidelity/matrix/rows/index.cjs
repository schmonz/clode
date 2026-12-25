'use strict';
// rows/index.cjs — every row of the fidelity matrix, by family, each GENERATED from what it
// describes (the carve, RECIPE.md), never hand-listed. A family's BROKEN is carried up prefixed
// with the family, so the gate can say which generator could not read its source.
const { toolRows } = require('./tools.cjs');
const { recipeRows } = require('./recipe.cjs');

function allRows(carveText, recipeText) {
  const families = { tool: toolRows(carveText), recipe: recipeRows(recipeText) };
  const byFamily = {};
  const rows = [];
  const broken = [];
  for (const [family, r] of Object.entries(families)) {
    byFamily[family] = r.rows;
    rows.push(...r.rows);
    broken.push(...r.broken.map((b) => `${family}: ${b}`));
  }
  return { rows: rows.sort(), broken, byFamily };
}

module.exports = { allRows };
