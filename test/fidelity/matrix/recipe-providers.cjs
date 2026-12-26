'use strict';
// recipe-providers.cjs — which test file reports which hand-named row of the fidelity matrix (`recipe:<ID>`, `slash:/x`,
// `env:X`), read from the tests themselves, and the recipe audit computed from it (fidelity-matrix Task 10).
//
// WHY. test/fidelity/audit.mjs called a RECIPE.md row guarded when the file its prose cites exists. A citation outlives
// what it cites: 29 of the 34 `→` rows cite a real file that puts nothing on the matrix. A row is measured only where a
// test REPORTS it, so this reads the reports.
//
// THE MAP IS READ, NEVER KEPT. matrix/differential.cjs takes a cell's rows as `rows: [...]` in the spec given to
// judgeCells(...) or guardCells(...). This finds those calls (outside comments and strings) and takes the string literals:
// the spec is an object literal in the call, or what a function of the same file called there returns. Anything else (a
// variable, a template, a spread) is REFUSED, naming the line: rows this cannot read would be rows nobody can see are
// reported, or have stopped being. The tool rows are read the same way by the tool gate's findDrivers; the node:* rows
// are built from what a run judged, so their files are declared (rows/node-api.cjs NODE_API_PROVIDERS) and checked.
const fs = require('node:fs');
const path = require('node:path');
const { discoverFilesByExt } = require('../../source-scan.cjs');
const { ROW_RE } = require('../audit.mjs');
const { masked, esc, endOf, closeOf, splitTop } = require('./rows/tools.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');
const CALL = /(?<![\w$.])(?:judgeCells|guardCells)\s*\(/g;
const LITERAL = /^(['"])([^'"\\]+)\1$/;

// Every test file but the matrix's own (they report invented cells into directories of their own).
function providerSources() {
  return discoverFilesByExt(path.join(REPO, 'test'), ['.test.cjs']).map((f) => ({ file: path.relative(REPO, f).split(path.sep).join('/'), f }))
    .filter(({ file }) => !file.startsWith('test/fidelity/matrix/'))
    .map(({ file, f }) => ({ file, text: fs.readFileSync(f, 'utf8') })).sort((a, b) => (a.file < b.file ? -1 : 1));
}

// The rows of every `rows: [...]` in text[start, end), or null when one is not a non-empty list of string literals, or
// there is none.
function rowsIn(m, start, end) {
  const out = [];
  let found = 0;
  for (const x of m.src.slice(start, end).matchAll(/(?<![\w$.])rows\b/g)) {
    const at = start + x.index;
    if (!m.mask[at]) continue;
    found++;
    const list = /^rows\s*:\s*\[/.exec(m.src.slice(at, end));
    const close = list ? closeOf(m, at + list[0].length - 1) : -1;
    const parts = close < 0 ? null : splitTop(m.src.slice(at + list[0].length, close - 1));
    const names = (parts || []).map((p) => LITERAL.exec(p));
    if (!names.length || names.some((n) => !n)) return null;
    out.push(...names.map((n) => n[2]));
  }
  return found ? out : null;
}

// sources: [{ file, text }]. -> { rows: { [row]: [file] }, refused: ['file:line: why'] }
function reportedRows(sources) {
  const rows = {}, refused = [];
  for (const { file, text } of sources) {
    if (!/judgeCells|guardCells/.test(text)) continue;
    const m = { src: text, ...masked(text) };
    for (const c of text.matchAll(CALL)) {
      if (!m.mask[c.index]) continue;
      const open = c.index + c[0].length;
      let span = [open, closeOf(m, open - 1)];
      const made = /^\s*([\w$]+)\s*\(/.exec(text.slice(open, span[1]));
      if (made) {
        const decl = [...text.matchAll(new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${esc(made[1])}\\s*=(?!=)`, 'g'))].filter((d) => m.mask[d.index]);
        span = decl.length === 1 ? [decl[0].index + decl[0][0].length, endOf(m, decl[0].index + decl[0][0].length, ',;')] : [0, -1];
      }
      const got = span[1] < 0 ? null : rowsIn(m, ...span);
      if (!got) {
        refused.push(`${file}:${text.slice(0, c.index).split('\n').length}: the rows of this report are not spelled as string literals (rows: ['recipe:X1']) in its spec, so nobody can read which rows it reports`);
        continue;
      }
      for (const r of got) if (!(rows[r] = rows[r] || []).includes(file)) rows[r].push(file);
    }
  }
  return { rows, refused };
}

// The recipe's `→` rows, by whether a provider reports them. unknown: a reported recipe row RECIPE.md has no row for.
function auditView(recipeText, { rows, refused }) {
  const reported = {}, unreported = [], ids = new Set();
  for (const m of recipeText.split('\n').map((l) => ROW_RE.exec(l)).filter(Boolean)) {
    ids.add(m[1]);
    if (!/^→/.test(m[2].split('|')[0].trim())) continue;
    const files = rows[`recipe:${m[1]}`];
    if (files) reported[m[1]] = files; else unreported.push(m[1]);
  }
  const unknown = Object.keys(rows).filter((r) => r.startsWith('recipe:') && !ids.has(r.slice('recipe:'.length))).map((r) => `${r} (${rows[r].join(', ')})`);
  return { reported, unreported, unknown, refused };
}

module.exports = { providerSources, reportedRows, auditView };

// node test/fidelity/matrix/recipe-providers.cjs: the audit, printed. (audit.mjs prints the citations; it cannot load this,
// which reads the row regex from it.)
if (require.main === module) {
  const v = auditView(fs.readFileSync(path.join(REPO, 'test/fidelity/RECIPE.md'), 'utf8'), reportedRows(providerSources()));
  for (const [id, files] of Object.entries(v.reported)) console.log(`${id}: reported by ${files.join(', ')}`);
  console.log(`reported by no test, so unmeasured (${v.unreported.length}): ${v.unreported.join(', ') || 'none'}`);
  for (const r of [...v.refused, ...v.unknown]) console.log(`UNREADABLE: ${r}`);
}
