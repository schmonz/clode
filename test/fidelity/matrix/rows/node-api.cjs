'use strict';
// rows/node-api.cjs — the matrix's Node API rows: `node:<module>.<member>` for every top-level member of
// a Node builtin that upstream's bundle references, by the SAME measurement the shim-surface map makes
// (test/shim-surface/collect.cjs's layer2Gaps): a member of Node's own surface for that module
// (enumerated by walk.cjs under the suite's node, the reference Node API rows are judged against), kept
// when test/shim-surface/bundle-refs.cjs resolves a reference to it through one of the five binding
// shapes it reads (import * / default / named import, require, the bundler's require helper, and the
// `process` global). One reader, reused, not re-derived: the golden's layer-2 gaps are exactly these
// rows minus what node-shim provides, so the two can never disagree about what upstream reaches for.
//
// WHY THE NODE SURFACE IS THE FILTER, MEASURED on 2.1.337: bundle-refs resolves a binding per module and
// assumes it unshadowed there (its stated limit), so a vendored module that binds `fs` once and reuses
// the same one-letter name for a TypeScript AST node reads `fs.addBraces`, `fs.argumentExpression`, ...
// Every `<binding>.<prop>` it sees: 2750 names. Those that are members of Node's real module: 327.
//
// THE ADAPTER. bundle-refs reads a staged graph.json; the matrix hands every generator the carve text,
// so the modules are split back out of it with the tool rows' own splitter (rows/tools.cjs).
//
// nodeApiRows(carveText, { surfaceOf }) -> { rows, broken }. `surfaceOf(names)` defaults to
// collect.enumerateUnderNode; a module upstream binds that Node cannot enumerate is BROKEN (its rows are
// unknowable), as is a carve that binds no builtin at all. Members only, one level: `fs.promises` is a
// row, `fs.promises.readFile` is not (bundle-refs resolves `<binding>.<prop>`, and upstream reaching
// `fs/promises` directly is its own module's rows).
const { builtinModules } = require('node:module');
const refs = require('../../../shim-surface/bundle-refs.cjs');
const collect = require('../../../shim-surface/collect.cjs');
const { splitModules } = require('./tools.cjs');

function nodeApiRows(carveText, { surfaceOf = collect.enumerateUnderNode } = {}) {
  const modules = [...splitModules(carveText)].map(([id, src]) => ({ id, src }));
  if (!modules.length) return { rows: [], broken: ['the carve has no module headers (extract-claude-js\'s `import.meta.url = ...` line)'] };
  // `node:`-only builtins (node:sqlite, node:test) keep the prefix: it is the only spelling that loads them
  const names = [...new Set(builtinModules.map((n) => (builtinModules.includes(n.replace(/^node:/, '')) ? n.replace(/^node:/, '') : n)))].sort();
  const scope = refs.buildScope(modules, names);
  const bound = names.filter((n) => refs.scopeBinds(scope, n));
  if (!bound.length) return { rows: [], broken: ['the carve binds no Node builtin (bundle-refs resolved no import or require of one)'] };
  const surface = surfaceOf(bound);
  const rows = [];
  const broken = [];
  for (const name of bound) {
    const s = surface[name];
    if (!s || !s.ok) { broken.push(`Node could not enumerate ${name}, which the carve binds${s && s.error ? `: ${s.error}` : ''}`); continue; }
    for (const prop of Object.keys(s.surface)) {
      if (prop.includes('.')) continue;
      const r = refs.referencesIn(scope, name, prop);
      if (r.calls || r.reads || r.imports) rows.push(`node:${name.replace(/^node:/, '')}.${prop}`);
    }
  }
  if (broken.length) return { rows: [], broken };
  return { rows: [...new Set(rows)].sort(), broken: [] };
}

module.exports = { nodeApiRows };
