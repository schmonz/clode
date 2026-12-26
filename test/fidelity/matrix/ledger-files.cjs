'use strict';
// ledger-files.cjs — where the matrix's own ledger lives, and what the tree's pinned node is.
//
// WHY A MODULE OF ITS OWN. A recorded cell is stamped with the hash of its driver's whole local closure
// (scripts/lib/evidence-inputs.cjs requireClosure), and that closure follows every path a file spells out in literals. A
// provider that reads the golden rows through such a path would carry the ledger in its own stamp: blessing a green,
// naming a divergence, adding a row or bumping node would then stale the cells it is about. So the paths are built here,
// from a non-literal part, and the closure cannot follow them (as recorded-reference.cjs does for its recording).
// identity.test.cjs holds every provider to it.
const fs = require('node:fs');
const path = require('node:path');

const under = (...parts) => path.join(__dirname, ...parts);
const GOLDEN = under('rows-golden.json');
const BASELINE = under('baseline.json');
const NAMED = under('named.json');
const ABSENCES = under('carve-absences.json');
const RECIPE = under('..', 'RECIPE.md');
const TOOL_VERSIONS = under('..', '..', '..', '.tool-versions');
const LEDGER_FILES = [GOLDEN, BASELINE, NAMED, ABSENCES, RECIPE, TOOL_VERSIONS];

// The suite's pinned node: the node:* family is enumerated under it, and judged against it.
function pinnedNode(file = TOOL_VERSIONS) {
  const m = /^nodejs\s+(\S+)/m.exec(fs.readFileSync(file, 'utf8'));
  return m ? m[1] : null;
}

const goldenRows = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8')).rows;

module.exports = { GOLDEN, BASELINE, NAMED, ABSENCES, RECIPE, TOOL_VERSIONS, LEDGER_FILES, pinnedNode, goldenRows };
