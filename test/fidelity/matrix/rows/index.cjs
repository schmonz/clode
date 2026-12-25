'use strict';
// rows/index.cjs — every row of the fidelity matrix, by family, each GENERATED from what it
// describes (the carve, RECIPE.md), never hand-listed. The family key is the row id's prefix
// (`tool:`, `env:`, `flag:`, `slash:`, `node:`, `recipe:`). A family's BROKEN is carried up prefixed
// with the family, so the gate can say which generator could not read its source.
const { toolRows } = require('./tools.cjs');
const { recipeRows } = require('./recipe.cjs');
const { envRows } = require('./env.cjs');
const { flagRows } = require('./flags.cjs');
const { slashRows } = require('./slash.cjs');
const { nodeApiRows } = require('./node-api.cjs');

function allRows(carveText, recipeText) {
  const families = {
    tool: toolRows(carveText),
    env: envRows(carveText),
    flag: flagRows(carveText),
    slash: slashRows(carveText),
    node: nodeApiRows(carveText),
    recipe: recipeRows(recipeText),
  };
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
