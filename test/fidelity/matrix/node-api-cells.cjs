'use strict';
// node-api-cells.cjs — how the tests that judge node-shim against REAL NODE report the matrix's `node:*` cells
// (fidelity-matrix Task 7c). Subject quaude (its Node API is node-shim); reference `node`, the node running the test,
// whose version opens every detail.
//
// ONE PATH FOR THE FAMILY. Its rows are data (hundreds), so its providers cannot name them as string literals the way
// every other provider does. Instead: the id is built by rows/node-api.cjs's nodeApiRowId alone, and a file may report
// them only when that module's NODE_API_PROVIDERS declares it, or this throws. So a static scan maps node:* to those
// files, and the list cannot fall behind who really reports.
//
//   reportNodeApiCells(cells, { silent, shapeOnly, driver, carveVersion, nameUnjudged }) -> { reported, noRow, shape, note }
//       cells: { '<module>.<member>': { verdict, detail, failed } }. An API with no matrix row reports nothing and is
//       named in the note. The note accounts for the WHOLE family: rows judged + rows judged by shape only (no cell: the
//       worklist of drivers that must read the answer) + rows not judged = the family's rows,
//       the unjudged ones named by module, so a row this provider is silent on is never silently so. A provider that
//       can only ever judge a few (shim-surface) names the ones it judged instead: nameUnjudged false.
//       The rows, and the calls the cells were judged on, are the PINNED carve's: a carve of another version (null:
//       unknown, not refused) reports nothing and the note says so.
//   missingMemberCells(gaps, { golden, walled }) -> cells
//       PRESENCE IS NOT BEHAVIOR: from "node has it, upstream references it, node-shim lacks it" (shim-surface's
//       live layer 2) only diverge can follow. A member that IS there says nothing, so nothing here can say match.
//       `golden` is the gaps shim-surface's golden lists: it is red for any other, so that one's cell is a failure's.
//       `walled`: gaps in modules node-shim has no file for, which no golden judges, so the test is not red for them.
const path = require('node:path');
const { reportVerdict } = require('./differential.cjs');
const { pinnedVersion } = require('../../lib/provider-resolve.cjs');
const { rowOfApi, NODE_API_PROVIDERS } = require('./rows/node-api.cjs');
const { goldenRows } = require('./ledger-files.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');
const { finishedJudging } = require('./report-cell.cjs');
const goldenNodeRows = () => goldenRows().filter((r) => r.startsWith('node:'));

function byModule(rows) {
  const m = new Map();
  for (const r of rows) {
    const id = r.slice('node:'.length);
    const mod = id.slice(0, id.indexOf('.'));
    if (!m.has(mod)) m.set(mod, []);
    m.get(mod).push(id.slice(mod.length + 1));
  }
  return [...m].map(([mod, members]) => `${mod} {${members.join(', ')}}`).join(', ');
}

function reportNodeApiCells(cells, { silent = {}, shapeOnly = [], driver, nameUnjudged = true, carveVersion = null, pin = pinnedVersion, rows = goldenNodeRows(), report = reportVerdict,
  finished = report === reportVerdict ? finishedJudging : () => {}, version = process.version }) {
  const driverFile = path.relative(REPO, driver).split(path.sep).join('/');
  if (!NODE_API_PROVIDERS.includes(driverFile)) {
    throw new Error(`node-api-cells: ${driverFile} reports node:* cells but is not in NODE_API_PROVIDERS (test/fidelity/matrix/rows/node-api.cjs)`);
  }
  if (carveVersion !== null && carveVersion !== pin()) {
    return { reported: [], noRow: [], shape: [], note: `fidelity matrix, node:* rows: none reported: the carve read is ${carveVersion}, not the pinned ${pin()}` };
  }
  const family = new Set(rows);
  const reported = [];
  const noRow = [];
  let diverging = 0;
  for (const [api, c] of Object.entries(cells)) {
    const row = rowOfApi(api);
    if (!row || !family.has(row)) { noRow.push(api); continue; }
    report({ rows: [row], reference: 'node', referenceOutput: { node: version }, driverFiles: [driverFile] },
      { verdict: c.verdict, detail: `node ${version}: ${c.detail}`, failed: !!c.failed });
    reported.push(row);
    if (c.verdict === 'diverge') diverging++;
  }
  finished(driverFile);   // even with no cell: that this file found no gap is an answer, and that it never got here is not (startedJudging)
  const done = new Set(reported);
  const shape = shapeOnly.map(rowOfApi).filter((r) => r && family.has(r) && !done.has(r));
  const unjudged = rows.filter((r) => !done.has(r) && !shape.includes(r));
  const whys = Object.entries(silent).filter(([api, why]) => !/^UNCOVERED/.test(why) && !shapeOnly.includes(api)).map(([api, why]) => `${api} (${why})`);
  return { reported, noRow, shape, note: `fidelity matrix, node:* rows: ${done.size} judged here (${diverging} diverge) + ${shape.length} shape only + ${unjudged.length} not = ${rows.length}. `
    + `Shape only (equal, but no case compares the answer; no cell): ${byModule(shape) || 'none'}. `
    + `Judged with no matrix row: ${noRow.join(', ') || 'none'}. `
    + `Driven but no verdict: ${whys.join('; ') || 'none'}. `
    + `${nameUnjudged ? `Not judged here: ${byModule(unjudged) || 'none'}` : `Judged here: ${byModule(reported) || 'none'}`}.` };
}

function missingMemberCells(gaps, { golden = [], walled = [] } = {}) {
  const cells = {};
  const known = new Set([...golden, ...walled.map((g) => g.api)]);
  for (const g of [...gaps, ...walled]) {
    if (!rowOfApi(g.api)) continue;   // a member of a member (fs.promises.glob) is its own module's row (fs/promises.glob)
    cells[g.api] = { verdict: 'diverge', failed: !known.has(g.api),
      detail: `missing from node-shim: node has it, node-shim does not, and upstream references it (${g.calls} call(s), ${g.reads} read(s) or import(s))` };
  }
  return cells;
}

module.exports = { reportNodeApiCells, missingMemberCells, goldenNodeRows };
