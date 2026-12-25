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

// The families read from a carve (recipe rows come from RECIPE.md, the same on every platform).
const CARVE_FAMILIES = { tool: toolRows, env: envRows, flag: flagRows, slash: slashRows, node: nodeApiRows };

function collect(families) {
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

const runFamilies = (carveText, generators) =>
  Object.fromEntries(Object.entries(generators).map(([family, gen]) => [family, gen(carveText)]));

// The carve families alone, for one platform's carve.
function carveRows(carveText, generators = CARVE_FAMILIES) {
  return collect(runFamilies(carveText, generators));
}

function allRows(carveText, recipeText) {
  return collect({ ...runFamilies(carveText, CARVE_FAMILIES), recipe: recipeRows(recipeText) });
}

// THE UNION ACROSS PLATFORMS. Upstream compiles behaviors out per platform (Bun folds
// process.platform and dead-code-eliminates the other platforms' branches: a null-gated slash
// command, a per-platform tool, a platform's own env vars), so the macOS carve alone is not the
// row set. The matrix's carve rows are the UNION of every carve family over each platform's own
// provider carve. carvesByPlatform is keyed by upstream provider platform (`darwin-arm64`,
// `linux-x64`, `linux-x64-musl`, `win32-x64`): the strings providerFor answers in.
//   byPlatform[p]       — the rows p's carve produces (what applicability.cjs asks "absent?" of);
//   brokenByPlatform[p] — the families whose generator was BROKEN on p's carve: those rows are
//                         UNKNOWN there, never absent (an unreadable carve must not shrink the
//                         denominator);
//   broken              — every BROKEN, prefixed `<platform>: <family>: `;
//   families            — the carve families run (a row of any other family is not a carve's to lack).
function unionRows(carvesByPlatform, generators = CARVE_FAMILIES) {
  const all = new Set();
  const broken = [];
  const byPlatform = {};
  const brokenByPlatform = {};
  for (const [platform, carveText] of Object.entries(carvesByPlatform)) {
    const r = carveRows(carveText, generators);
    byPlatform[platform] = new Set(r.rows);
    brokenByPlatform[platform] = new Set(Object.keys(generators).filter((f) => r.broken.some((b) => b.startsWith(`${f}: `))));
    for (const id of r.rows) all.add(id);
    broken.push(...r.broken.map((b) => `${platform}: ${b}`));
  }
  return { rows: [...all].sort(), broken, byPlatform, brokenByPlatform, families: Object.keys(generators) };
}

module.exports = { allRows, carveRows, unionRows, CARVE_FAMILIES };
