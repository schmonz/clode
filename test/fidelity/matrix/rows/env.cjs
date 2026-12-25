'use strict';
// rows/env.cjs — the matrix's env rows: `env:<NAME>` for every environment variable upstream's bundle
// spells BY NAME (a read, or the rare write `process.env.X=...`: either way the variable is part of
// upstream's environment surface), from the carve's code bytes (lexicalCodeMask: a name inside a string, a comment or a
// regex body is never a read). Upstream's own names only: clode's CLODE_* inventory is
// test/env-inventory.cjs, and the carve holds none of them.
//
// TWO SOURCES, because upstream reads its environment two ways, and either alone is far too few rows.
//
//  1. PLAIN READS, in any module: `process.env.X`, `globalThis.process.env.X`, `process.env["X"]`, a
//     destructuring `{X,Y:y,Z=d}=process.env`, and a member read through a local bound to the
//     environment (`let e=process.env; e.X`, or a default parameter `function f(n=process.env){n.X}`),
//     the local read only inside the function or block that binds it (not shadow-checked: a nested
//     rebinding of that one- or two-letter local would over-claim, never under-claim).
//
//  2. THE TYPED ENV REGISTRY. Most of upstream's variables are never spelled `process.env.X` at all.
//     2.1.337 declares them as schemas, `Ps(ns,{CLAUDE_CODE_X:()=>t})` with `t=U.bool()`, spreads those
//     namespaces into one object, and hands it to a factory that answers `r.CLAUDE_CODE_X` from a Proxy
//     whose getter reads `process.env[key]` and runs the key's schema `.parse` over it. MEASURED on the
//     2.1.337 carve: 400 distinct names follow a literal `process.env.` anywhere in the text (strings
//     included); the registry holds 1464, 1178 of them never spelled any other way. A generator that
//     read only shape 1 would drop three quarters of the family without a word.
//
//     Read by STRUCTURE, never by minified name:
//       anchor   the one reader function `function G(k,s,v){...=process.env[k]...s.parse(...)...}`
//                (exactly one in 2.1.337; none or several is BROKEN)
//       helper   the schema helper the anchor's module builds its own namespaces with: the one imported
//                binding `X` such that the module's `Ps`-shaped export calls name getters defined as
//                `id=X.<kind>(...)` (exactly one (module, export) pair, else BROKEN)
//       names    EVERY code call `L.<kind>(` of that helper, in every module that imports it (as any
//                local L), must be one of: a definition `id=L.kind(...)` whose id is a getter in a
//                `Ps(ns,{NAME:()=>id})` export of the same module (-> NAME); an ad hoc
//                `L.kind(...).parse(v)` (a schema used on a value, not a declaration: no name); or the
//                element of `Object.fromEntries([...A,"NAME",...].map((e)=>[e,L.kind()]))`, the array
//                resolved to string literals (-> every NAME). A call that is none of these is BROKEN:
//                it is a variable the registry answers that this scan could not name.
//     2.1.337: 9 modules use the helper, 1467 calls: 1464 named getters, 2 fromEntries lists, 1 ad hoc parse.
//
// 2.1.337 TOTAL: 1591 rows = 1464 from the registry + 127 only ever read plainly. Of the 400 names a plain
// `process.env.X` regex finds over the whole text, all but 3 are rows: BUN_ENV, NODE_ENV and USER_TYPE
// appear only inside strings (a bundler `define` table and a plugin's define check), never as code.
//
// envRows(carveText) -> { rows, broken }. Any finding -> rows: [] (a reader that cannot see the whole
// family must never shrink the denominator by quietly listing part of it).
//
// NOT ROWS, stated so the count is not over-read: a read whose name is computed (`process.env[e]` over a
// list, `process.env[`GIT_CONFIG_KEY_${n}`]`), and a whole-environment use (spreading it into a child's
// env). Those are reads of no one name.
const { lexicalCodeMask } = require('../../../../libexec/scc-merge.cjs');
const { Resolver, closeOf, endOf, objectParts, stringsOf, esc } = require('./tools.cjs');

const STRING_LIT = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/;
const unquote = (s) => (s[0] === '"' ? JSON.parse(s) : JSON.parse(`"${s.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));

// The opening bracket of the innermost bracket pair around `i` (code bytes only), or -1.
function openerOf(m, i) {
  let d = 0;
  for (let j = i - 1; j >= 0; j--) {
    if (!m.mask[j]) continue;
    const c = m.src[j];
    if (c === ')' || c === ']' || c === '}') d++;
    else if (c === '(' || c === '[' || c === '{') { if (d === 0) return j; d--; }
  }
  return -1;
}

// ==========================================================================
// 1. PLAIN READS
// ==========================================================================
const DIRECT = /(?<![\w$.])(globalThis\.)?process\.env(?![\w$])/g;
function plainReads(src, m, names, findings, modName) {
  const code = (i) => m.mask[i] === 1;
  for (const x of src.matchAll(DIRECT)) {
    if (!code(x.index)) continue;
    const after = x.index + x[0].length;
    const tail = src.slice(after, after + 300);
    let k;
    if ((k = /^\.([A-Za-z_$][\w$]*)/.exec(tail))) { names.add(k[1]); continue; }
    if (src[after] === '[') {
      const close = closeOf(m, after);
      const key = close > 0 ? src.slice(after + 1, close - 1).trim() : '';
      if (STRING_LIT.test(key)) names.add(unquote(key));
      continue;                                            // a computed key names no one variable
    }
    // what precedes: `{...}=process.env` (a destructuring) or `X=process.env` (a local bound to it)
    let p = x.index - 1;
    while (p >= 0 && /\s/.test(src[p])) p--;
    if (src[p] !== '=' || src[p - 1] === '=' || src[p - 1] === '!') continue;
    let q = p - 1;
    while (q >= 0 && /\s/.test(src[q])) q--;
    if (src[q] === '}' && code(q)) {
      const open = openerOf(m, q);
      const parts = open >= 0 && src[open] === '{' ? objectParts(src.slice(open, q + 1)) : null;
      if (!parts) { findings.push(`${modName}: a destructuring of process.env that does not lex`); continue; }
      for (const part of parts) {
        if (part.startsWith('...')) continue;              // the rest of the environment, no one name
        const km = /^([A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*(?:[:=]|$)/.exec(part);
        if (!km) { findings.push(`${modName}: a destructured key of process.env this scan does not read: ${part.slice(0, 60)}`); continue; }
        names.add(km[1][0] === '"' || km[1][0] === "'" ? unquote(km[1]) : km[1]);
      }
      continue;
    }
    const lm = /([A-Za-z_$][\w$]*)$/.exec(src.slice(Math.max(0, q - 60), q + 1));
    if (!lm) continue;
    aliasReads(src, m, lm[1], q + 1 - lm[1].length, after, names);
  }
}
// `X=process.env` at `at`: X's member reads inside the scope that binds it. A `let`/`var`/`const` or an
// assignment binds it to the end of the enclosing block; a default parameter, to the function body
// after the parameter list.
function aliasReads(src, m, alias, at, after, names) {
  const open = openerOf(m, at);
  let from = after, to;
  if (open >= 0 && src[open] === '(') {
    const pe = closeOf(m, open);
    if (pe < 0) return;
    let b = pe;
    const arrow = /^\s*=>\s*/.exec(src.slice(b, b + 8));
    if (arrow) b += arrow[0].length;
    if (src[b] === '{') { from = b; to = closeOf(m, b); } else if (arrow) { from = b; to = endOf(m, b, ',;'); } else return;
  } else {
    to = open >= 0 ? closeOf(m, open) : src.length;
  }
  if (to < 0) return;
  const body = src.slice(from, to);
  const re = new RegExp(`(?<![\\w$.])${esc(alias)}(?:\\.([A-Za-z_$][\\w$]*)|\\[\\s*("(?:[^"\\\\]|\\\\.)*")\\s*\\])`, 'g');
  for (const r of body.matchAll(re)) {
    if (!m.mask[from + r.index]) continue;
    names.add(r[1] !== undefined ? r[1] : JSON.parse(r[2]));
  }
}

// ==========================================================================
// 2. THE TYPED ENV REGISTRY
// ==========================================================================
const READER = /function ([\w$]+)\(([\w$]+),([\w$]+),[\w$]+\)\{[^{}]{0,80}return\(\)=>\{let ([\w$]+)=process\.env\[\2\];[^{}]{0,120}?\3\.parse\(\4\)/g;
// The bundler's export helper call: `Ps(ns,{NAME:()=>id,...})`, the getter object flat.
const EXPORTS = /(?<![\w$.])[\w$]+\(([\w$]+),\{((?:(?:[\w$]+|"[^"]*"):\(\)=>[\w$]+,?)+)\}\)/g;
function exportGetters(src, m) {
  const out = new Map();                                   // getter target id -> [NAME]
  for (const x of src.matchAll(EXPORTS)) {
    if (!m.mask[x.index]) continue;
    for (const g of x[2].split(',')) {
      const gm = /^([\w$]+|"[^"]*"):\(\)=>([\w$]+)$/.exec(g);
      if (!gm) continue;
      const name = gm[1][0] === '"' ? JSON.parse(gm[1]) : gm[1];
      if (!out.has(gm[2])) out.set(gm[2], []);
      out.get(gm[2]).push(name);
    }
  }
  return out;
}
function importsOf(src, m) {
  const out = [];                                          // { local, from, name }
  for (const x of src.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    if (!m.mask[x.index]) continue;
    for (const s of x[1].split(',')) {
      const a = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(s);
      if (a) out.push({ local: a[2] || a[1], from: x[2], name: a[1] });
    }
  }
  return out;
}
// Each code call `L.<kind>(` in `src`: what it declares.
function helperCalls(src, m, L) {
  const calls = [];
  for (const x of src.matchAll(new RegExp(`(?<![\\w$.])${esc(L)}\\.([\\w$]+)\\(`, 'g'))) {
    if (!m.mask[x.index]) continue;
    const close = closeOf(m, x.index + x[0].length - 1);
    calls.push({ at: x.index, end: close, before: src.slice(Math.max(0, x.index - 80), x.index) });
  }
  return calls;
}

function registryNames(R, masks, findings) {
  const modules = R.modules;
  const anchors = [];
  for (const [name, src] of modules) {
    if (!src.includes('.parse(') || !src.includes('process.env[')) continue;
    for (const x of src.matchAll(READER)) if (masks(name).mask[x.index]) anchors.push({ mod: name, fn: x[1] });
  }
  if (anchors.length !== 1) {
    findings.push(`the env registry's reader (\`function G(k,s,v){...let D=process.env[k];...s.parse(D)...}\`) matched ${anchors.length} time(s), expected 1`);
    return null;
  }
  // the helper: the one imported binding whose `id=X.kind(...)` definitions are the anchor module's getters
  const amod = anchors[0].mod;
  const asrc = modules.get(amod), am = masks(amod);
  const getters = exportGetters(asrc, am);
  const origins = new Set();
  for (const imp of importsOf(asrc, am)) {
    const defined = helperCalls(asrc, am, imp.local).some((c) => {
      const d = /(?<![\w$.])([\w$]+)=$/.exec(c.before);
      return d && getters.has(d[1]);
    });
    if (defined) origins.add(JSON.stringify([imp.from, imp.name]));
  }
  if (origins.size !== 1) {
    findings.push(`the env registry's schema helper: ${amod} defines its getters with ${origins.size} imported binding(s), expected 1`);
    return null;
  }
  const [helperMod, helperName] = JSON.parse([...origins][0]);
  const names = new Set();
  let used = 0;
  for (const [name, src] of modules) {
    if (!src.includes(helperMod)) continue;
    const m = masks(name);
    const locals = importsOf(src, m).filter((i) => i.from === helperMod && i.name === helperName).map((i) => i.local);
    if (!locals.length) continue;
    used++;
    const mg = exportGetters(src, m);
    for (const L of new Set(locals)) {
      for (const c of helperCalls(src, m, L)) {
        const d = /(?<![\w$.])([\w$]+)=$/.exec(c.before);
        if (d && mg.has(d[1])) { for (const n of mg.get(d[1])) names.add(n); continue; }
        if (c.end > 0 && /^\.parse\(/.test(src.slice(c.end, c.end + 7))) continue;     // ad hoc: no name
        const listed = fromEntriesList(R, name, src, m, c);
        if (listed && listed.list) { for (const n of listed.list) names.add(n); continue; }
        findings.push(`${name}: a schema value of the env registry this scan cannot name: ${src.slice(Math.max(0, c.at - 60), c.at + 30)}${listed && listed.why ? ` (${listed.why})` : ''}`);
      }
    }
  }
  if (!used) findings.push(`no module imports the env registry's schema helper ${helperName} from ${helperMod}`);
  return names;
}
// `Object.fromEntries(ARRAY.map((e)=>[e,L.kind(...)]))`: the names ARRAY spells, or null when the call
// is not in that shape.
function fromEntriesList(R, modName, src, m, c) {
  const mapHead = /\.map\(\(?([\w$]+)\)?=>\[\1,$/.exec(c.before);
  if (!mapHead || src.slice(c.end, c.end + 2) !== '])') return null;
  const dot = c.at - mapHead[0].length;                    // the `.` of `.map(`
  if (src[dot - 1] !== ']') return null;
  const open = openerOf(m, dot - 1);
  if (open < 0 || src[open] !== '[') return null;
  if (!/Object\.fromEntries\($/.test(src.slice(Math.max(0, open - 20), open))) return null;
  return stringsOf(R, modName, src.slice(open, dot));
}

function envRows(carveText) {
  const R = new Resolver(carveText);
  const modules = R.modules;
  const findings = [];
  if (!modules.size) return { rows: [], broken: ['the carve has no module headers (extract-claude-js\'s `import.meta.url = ...` line)'] };
  const cache = new Map();
  const masks = (name) => {
    if (!cache.has(name)) { const src = modules.get(name); cache.set(name, { src, mask: lexicalCodeMask(src) }); }
    return cache.get(name);
  };
  const names = new Set();
  for (const [name, src] of modules) if (src.includes('process.env')) plainReads(src, masks(name), names, findings, name);
  const registry = registryNames(R, masks, findings);
  if (findings.length || !registry) return { rows: [], broken: findings };
  for (const n of registry) names.add(n);
  return { rows: [...names].map((n) => `env:${n}`).sort(), broken: [] };
}

module.exports = { envRows };
