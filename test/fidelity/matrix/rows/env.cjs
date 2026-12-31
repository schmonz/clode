'use strict';
// rows/env.cjs — the matrix's env rows: `env:<NAME>` for every environment variable upstream's bundle
// spells BY NAME (a read, or the rare write `process.env.X=...`: either way the variable is part of
// upstream's environment surface), from the carve's code bytes (lexicalCodeMask: a name inside a string, a comment or a
// regex body is never a read). Upstream's own names only: clode's CLODE_* inventory is
// test/lib/env-inventory.cjs, and the carve holds none of them.
//
// TWO SOURCES, because upstream reads its environment two ways, and either alone is far too few rows.
//
//  1. NAMED READS, in any module, of an ENVIRONMENT EXPRESSION E: `process.env`, `globalThis.process.env`,
//     either one optional-chained (`process?.env`, `globalThis.process?.env`), the `.env` of `process` bound
//     as a module (`import Ks from"process"`, `import*as Wl from"node:process"`, `hr=Vt("process")`,
//     `wt=Tn(Vt("process"))`), `import{env as L}from"process"`, and `{env:L}=process`. A NAMED read of E:
//       E.X  E?.X  E["X"]  E?.["X"]   "X" in E   {X,Y:y,Z=d}=E
//     E gets a second name, read in the scope that binds it: `L=E`, `L=A??E`, `L=A||E` (a local or a default
//     parameter), a group `(A??E).X`, and the parameter of a NAMED function E is handed to (`c(process.env)`
//     -> `function c(e){...e.X...}`, the nearest definition of that name in the module whose scope holds the
//     call). The AWS SDK's `environmentVariableSelector:(e)=>e[K]` is read the same way (its loader calls it
//     with process.env). A host accessor `o.env.get("X")` names X. (Not shadow-checked: a nested rebinding of
//     a one- or two-letter alias over-claims, never under-claims.)
//
//  1b. COMPUTED READS, E[p], name a variable only through where p comes from:
//       a constant  `process.env[OJr]` with OJr="X" (module-level through the resolver, function-local through
//                   its one literal assignment), `k.X`/`A.b.c` of a literal object or a CommonJS export
//                   object (`ta.X=void 0;...ta.X="X"`)
//       a list      the callback parameter of `LIST.filter/map/some/.../flatMap(` (element k of each tuple
//                   for `([,e])=>`), or `for(const k of LIST)`; LIST a literal, a binding to one, a
//                   per-platform `c?[..]:[..]` (both), with `...A.b` / `...A[x]` spreads of a literal object
//       a reader    p a parameter of a NAMED function: its callers name the variables (string literals in
//                   that place, in its module and in every module importing it by name or namespace; a
//                   caller passing its own parameter on is a reader too; `LIST.flatMap(F)` calls it with
//                   each of LIST). Readers also include, by structure, the case-insensitive lookups
//                   F(P,Q) reading `P[Q]` with `.toUpperCase()===Q`, and F(Q) walking
//                   `Object.entries(process.env)` for `.toUpperCase()===Q`.
//     Everything else is an EXCLUSION, returned in `excluded` (module + site) and COUNTED: rows.test.cjs pins
//     the live count, so a new wrapper or list shape surfaces as a count diff, never as silence. Those are:
//     a key that is no function's parameter and resolves to no constant or list, a reader parameter of an
//     anonymous function, a reader called without its name argument or with a computed one, passed as a
//     value, or never called. The registry's own reader (below) is exempt: its names come from the schemas.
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
// 2.1.337 TOTAL, the darwin-arm64 carve: 1834 rows = 1464 from the registry + 370 only ever read another way; 189
// computed reads excluded (counted). The union over the first-ring carves, which is what the golden holds, is 1837. Of the
// 400 names a plain `process.env.X` regex finds over that carve's text, all but BUN_ENV are rows: it appears only inside a
// string (a bundler `define` table), never as code.
//
// envRows(carveText) -> { rows, broken, excluded }. Any finding -> rows: [] (a reader that cannot see the
// whole family must never shrink the denominator by quietly listing part of it).
//
// NOT ROWS, stated so the count is not over-read: a name only ever COMPOSED (`process.env[`GIT_CONFIG_KEY_${n}`]`,
// `t.replace("OTLP_",`OTLP_${e}_`)`), a whole-environment use (spreading it into a child's env), and a name
// only ever tested for MEMBERSHIP in a set (allowlists, child-env scrub lists, sandbox policy tables: a
// classification of a name someone else supplies, not a read of that variable).
const { lexicalCodeMask } = require('../../../../libexec/scc-merge.cjs');
const { Resolver, closeOf, endOf, objectParts, splitTop, splitTernary, stringsOf, localNames, esc } = require('./tools.cjs');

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
// An expression that IS the environment: `process.env`, optional-chained or not, through globalThis or not.
const ENV = /(?<![\w$.])(?:globalThis(?:\?\.|\.))?process(?:\?\.|\.)env(?![\w$])/g;
// `process` itself, for `{env:L}=process`.
const PROCESS = /(?<![\w$.])(?:globalThis(?:\?\.|\.))?process(?![\w$]|\??\.)/g;
const IDENT = /^[A-Za-z_$][\w$]*$/;
// a host's environment accessor (upstream's applets: `await o.env.get("CLAUDE_CODE_ENTRYPOINT")`)
const ENV_GET = /(?<![\w$])[A-Za-z_$][\w$]*\.env\.get\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)/g;
const KEYWORDS = new Set(['return', 'typeof', 'void', 'await', 'yield', 'delete', 'throw', 'in', 'of', 'case', 'else', 'do']);
const prevCode = (m, i) => { let p = i - 1; while (p >= 0 && /\s/.test(m.src[p])) p--; return p; };

// Where the expression segment holding `i` begins: just past the nearest `,` or `;` at its own bracket
// depth, or its unmatched opener. -> the index of that `,`/`;`/opener (or -1).
function segmentStart(m, i) {
  let d = 0;
  for (let j = i - 1; j >= 0; j--) {
    if (!m.mask[j]) continue;
    const c = m.src[j];
    if (c === ')' || c === ']' || c === '}') d++;
    else if (c === '(' || c === '[' || c === '{') { if (d === 0) return j; d--; } else if (d === 0 && (c === ',' || c === ';')) return j;
  }
  return -1;
}

// One use of an environment expression spanning [start, end): every NAME it reads.
//   E.X  E?.X  E["X"]  E?.["X"]   a member
//   "X" in E                       a presence check
//   {X,Y:y,Z=d}=E                  a destructuring
//   E[p]                           computed: queued for the wrapper pass (resolveComputed)
// and, when `binds`, the two ways the environment gets a second name:
//   L=E  L=A??E  L=A||E           a local (also a default parameter), read in the scope that binds it
//   (A??E).X  (A||E).X             a group, read as E
function useOf(cx, start, end, binds) {
  const { src, mask } = cx.m;
  const p = prevCode(cx.m, start);
  if (p > 0 && mask[p] && src.slice(p - 1, p + 1) === 'in' && !/[\w$]/.test(src[p - 2] || '')) {
    const inm = /(["'])((?:(?!\1)[^\\])*)\1\s*$/.exec(src.slice(Math.max(0, p - 201), p - 1));
    if (inm) cx.names.add(inm[2]);
    return;
  }
  const tail = src.slice(end, end + 300);
  let x;
  if ((x = /^\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/.exec(tail))) { cx.names.add(x[1]); return; }
  if ((x = /^\s*(?:\?\.)?\s*\[/.exec(tail))) {
    const open = end + x[0].length - 1;
    const close = closeOf(cx.m, open);
    const key = close > 0 ? src.slice(open + 1, close - 1).trim() : '';
    if (STRING_LIT.test(key)) cx.names.add(unquote(key));
    else cx.computed.push({ key, at: open });
    return;
  }
  if (src[p] === '=' && mask[p] && !/[=!<>]/.test(src[p - 1])) {
    const q = prevCode(cx.m, p);
    if (src[q] === '}' && mask[q]) { destructured(cx, q); return; }
  }
  if (!binds) return;
  const s0 = segmentStart(cx.m, start);
  const seg = src.slice(s0 + 1, start);
  const ends = /^\s*(?:[,;)\]}]|$)/.test(tail);
  const am = /^\s*(?:(?:let|var|const)\s+)?([A-Za-z_$][\w$]*)\s*=\s*([\s\S]*)$/.exec(seg);
  if (am && ends && !/^[=>]/.test(am[2]) && (am[2] === '' || /(?:\?\?|\|\|)\s*$/.test(am[2]))) {
    aliasReads(cx, am[1], s0 + 1, end);
    return;
  }
  if (s0 >= 0 && src[s0] === '(' && (seg.trim() === '' || /(?:\?\?|\|\|)\s*$/.test(seg)) && /^\s*\)/.test(tail)) {
    const before = prevCode(cx.m, s0);
    const word = /([\w$]+)$/.exec(src.slice(Math.max(0, before - 20), before + 1));
    if (before >= 0 && /[\w$)\]]/.test(src[before]) && !(word && KEYWORDS.has(word[1]))) { passed(cx, start, end); return; }
    useOf(cx, s0, closeOf(cx.m, s0), false);
    return;
  }
  passed(cx, start, end);
}
// The environment handed to a NAMED function: `c(process.env)`, `Zs(process.env,o)`; that function's parameter
// in the same place is the environment, read in its body (`function c(e){return Ie(e[zze])}`). The callee is
// the nearest definition of that name whose scope holds the call, in this module; one that is not here
// (imported, a member call like `Object.keys(E)`, a spread `{...E}`) reads names it was given elsewhere, or
// none: no rows from it.
function passed(cx, start, end) {
  const { src, mask } = cx.m;
  if (!/^\s*[,)]/.test(src.slice(end, end + 8))) return;
  const s0 = segmentStart(cx.m, start);
  if (src.slice(s0 + 1, start).trim() !== '') return;                      // the whole argument, nothing else
  const open = src[s0] === '(' ? s0 : openerOf(cx.m, start);
  if (open < 0 || src[open] !== '(') return;
  const callee = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*$/.exec(src.slice(Math.max(0, open - 60), open));
  if (!callee || KEYWORDS.has(callee[1]) || /^(?:function|if|for|while|switch|catch|with)$/.test(callee[1])) return;
  let index = 0;
  for (let j = open + 1, d = 0; j < start; j++) {
    if (!mask[j]) continue;
    const c = src[j];
    if ('([{'.includes(c)) d++; else if (')]}'.includes(c)) d--; else if (c === ',' && d === 0) index++;
  }
  let f = null;
  for (const g of functionsOf(cx.m)) {
    if (g.name !== callee[1]) continue;
    const o = openerOf(cx.m, g.at);
    const [a, b] = o < 0 ? [0, src.length] : [o, closeOf(cx.m, o)];
    if (a <= open && open < b && (!f || a > f.scope)) f = { ...g, scope: a };
  }
  if (!f) return;
  const param = paramNames(f.params)[index];
  if (!param || !IDENT.test(param)) return;
  envParam(cx, f, param);
}
// Every use of the environment parameter `param` of function f, read as the environment (once per function).
function envParam(cx, f, param) {
  cx.params = cx.params || new Set();
  const key = `${f.head}#${param}`;
  if (cx.params.has(key)) return;
  cx.params.add(key);
  const { src, mask } = cx.m;
  const re = new RegExp(`(?<![\\w$.])${esc(param)}(?![\\w$])`, 'g');
  re.lastIndex = f.from;
  for (let x; (x = re.exec(src)) && x.index < f.to;) if (mask[x.index]) useOf(cx, x.index, x.index + param.length, true);
}
// The AWS SDK's config loader calls each `environmentVariableSelector` with the environment (its
// `e(process.env,o)`): `{environmentVariableSelector:(e)=>e[Kn],...}` reads Kn="AWS_SDK_UA_APP_ID".
const AWS_SELECTOR = /(?<![\w$])environmentVariableSelector\s*:\s*(?:async\s*)?(?:\(\s*([A-Za-z_$][\w$]*)\s*(?:,[^()]*)?\)|([A-Za-z_$][\w$]*))\s*=>/g;
function awsSelectors(cx) {
  const { src, mask } = cx.m;
  if (!src.includes('environmentVariableSelector')) return;
  for (const x of src.matchAll(AWS_SELECTOR)) {
    if (!mask[x.index]) continue;
    const f = functionsOf(cx.m).find((g) => g.head > x.index && g.head < x.index + x[0].length);
    if (f) envParam(cx, f, x[1] || x[2]);
    else cx.findings.push(`${cx.mod}: an environmentVariableSelector this scan does not read: ${src.slice(x.index, x.index + 80)}`);
  }
}
// `{...}=E` whose `}` is at `q`: its keys (a `...rest` names nothing).
function destructured(cx, q) {
  const open = openerOf(cx.m, q);
  const parts = open >= 0 && cx.m.src[open] === '{' ? objectParts(cx.m.src.slice(open, q + 1)) : null;
  if (!parts) { cx.findings.push(`${cx.mod}: a destructuring of the environment that does not lex`); return; }
  for (const part of parts) {
    if (part.startsWith('...')) continue;
    const km = /^([A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*(?:[:=]|$)/.exec(part);
    if (!km) { cx.findings.push(`${cx.mod}: a destructured key of the environment this scan does not read: ${part.slice(0, 60)}`); continue; }
    cx.names.add(km[1][0] === '"' || km[1][0] === "'" ? unquote(km[1]) : km[1]);
  }
}
// `{env:L}=process` (vendored supports-color: `let{env:l}=process`, then `"CI"in l`, `l.CI_NAME`).
function processDestructurings(cx) {
  const { src, mask } = cx.m;
  for (const x of src.matchAll(PROCESS)) {
    if (!mask[x.index]) continue;
    const p = prevCode(cx.m, x.index);
    if (src[p] !== '=' || /[=!<>]/.test(src[p - 1])) continue;
    const q = prevCode(cx.m, p);
    if (src[q] !== '}' || !mask[q]) continue;
    const open = openerOf(cx.m, q);
    const parts = open >= 0 ? objectParts(src.slice(open, q + 1)) : null;
    const env = parts && parts.map((s) => /^env\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?:=|$)/.exec(s)).find(Boolean);
    if (env) aliasReads(cx, env[1] || 'env', open, x.index + x[0].length);
  }
}
// `process` as a MODULE: `import Ks from"process"`, `import*as Wl from"process"`, `hr=Vt("process")`,
// `wt=Tn(Vt("process"))` (the bundler's require helper, through an interop wrapper): its `.env` is the
// environment, read in the scope that binds it. `import{env as X}from"process"`: X is the environment.
const PROCESS_SPEC = '"(?:node:)?process"';
const PROCESS_BINDINGS = new RegExp([
  `\\bimport\\s*\\*\\s*as\\s+([\\w$]+)\\s+from\\s*${PROCESS_SPEC}`,
  `\\bimport\\s+([\\w$]+)\\s*(?:,\\s*\\{[^}]*\\})?\\s*from\\s*${PROCESS_SPEC}`,
  `(?<![\\w$.])([\\w$]+)\\s*=\\s*(?:[\\w$]+\\(\\s*)?[\\w$]+\\(\\s*${PROCESS_SPEC}\\s*\\)`,
].join('|'), 'g');
function processModules(cx) {
  const { src, mask } = cx.m;
  if (!/"(?:node:)?process"/.test(src)) return;
  for (const x of src.matchAll(PROCESS_BINDINGS)) {
    if (!mask[x.index]) continue;
    const name = x[1] || x[2] || x[3];
    const open = openerOf(cx.m, x.index);
    const to = open < 0 ? src.length : closeOf(cx.m, open);
    const re = new RegExp(`(?<![\\w$.])${esc(name)}(?:\\?\\.|\\.)env(?![\\w$])`, 'g');
    re.lastIndex = x.index + x[0].length;
    for (let y; (y = re.exec(src)) && y.index < to;) if (mask[y.index]) useOf(cx, y.index, y.index + y[0].length, true);
  }
  for (const x of src.matchAll(new RegExp(`\\bimport\\s*\\{([^}]*)\\}\\s*from\\s*${PROCESS_SPEC}`, 'g'))) {
    if (!mask[x.index]) continue;
    for (const sp of x[1].split(',')) {
      const a = /^\s*env(?:\s+as\s+([\w$]+))?\s*$/.exec(sp);
      if (a) aliasReads(cx, a[1] || 'env', x.index, x.index + x[0].length);
    }
  }
}
// A local bound to the environment, at `at`: every use of it after `after`, in the scope that binds it
// (the rest of the enclosing block; for a default parameter, the function body). Not shadow-checked: a
// nested rebinding of the same one- or two-letter local over-claims, never under-claims.
function aliasReads(cx, alias, at, after) {
  const m = cx.m, src = m.src;
  const open = openerOf(m, at);
  let to;
  if (open >= 0 && src[open] === '(') {
    const pe = closeOf(m, open);
    if (pe < 0) return;
    let b = pe;
    const arrow = /^\s*=>\s*/.exec(src.slice(b, b + 8));
    if (arrow) b += arrow[0].length;
    if (src[b] === '{') to = closeOf(m, b); else if (arrow) to = endOf(m, b, ',;'); else return;
  } else {
    to = open >= 0 ? closeOf(m, open) : src.length;
  }
  if (to < 0) return;
  const re = new RegExp(`(?<![\\w$.])${esc(alias)}(?![\\w$])`, 'g');
  re.lastIndex = after;
  for (let x; (x = re.exec(src)) && x.index < to;) if (m.mask[x.index]) useOf(cx, x.index, x.index + alias.length, false);
}

// ==========================================================================
// 1b. COMPUTED READS: `E[p]` names a variable only through its callers
// ==========================================================================
// When p is a parameter of a NAMED function (`function ZAe(e){let n=process.env[e];...}`, or
// `var cO=(e)=>globalThis.process.env?.[e]...`), the function is a reader, and its callers name the
// variables: every call with a string literal in that place is a row (in its module, and in every
// module that imports it by name or namespace). A caller passing its OWN parameter on makes that caller a
// reader too (followed). Everything else is an EXCLUSION, returned and counted (rows.test.cjs pins the
// live count), never dropped: a computed read in an anonymous function, a computed key that is not a
// parameter, a reader called with a computed name, passed as a value, or never called.
function functionsOf(m) {
  if (m.fns) return m.fns;
  const { src, mask } = m;
  const fns = [];
  // `NAME=` just before i -> { name, at } (at: where NAME is spelled), or no name
  const nameBefore = (i) => {
    const w = src.slice(Math.max(0, i - 80), i);
    const x = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?$/.exec(w);
    return x ? { name: x[1], at: i - w.length + x.index + x[0].indexOf(x[1]) } : { name: '', at: i };
  };
  for (const x of src.matchAll(/(?<![\w$.])function\s*\*?\s*([\w$]*)\s*\(/g)) {
    if (!mask[x.index]) continue;
    const po = x.index + x[0].length - 1;
    const pe = closeOf(m, po);
    if (pe < 0 || src[pe] !== '{') continue;
    const be = closeOf(m, pe);
    const nm = x[1] ? { name: x[1], at: x.index } : nameBefore(x.index);
    if (be > 0) fns.push({ ...nm, head: x.index, params: src.slice(po + 1, pe - 1), from: pe, to: be });
  }
  for (const x of src.matchAll(/(?<![\w$.])(?:async\s*)?(\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) {
    if (!mask[x.index]) continue;
    let b = x.index + x[0].length;
    while (/\s/.test(src[b])) b++;
    const to = src[b] === '{' ? closeOf(m, b) : endOf(m, b, ',;');
    if (to > 0) fns.push({ ...nameBefore(x.index), head: x.index, params: x[1][0] === '(' ? x[1].slice(1, -1) : x[1], from: b, to });
  }
  m.fns = fns;
  return fns;
}
const paramNames = (params) => (splitTop(params) || []).map((p) => p.replace(/^\.\.\./, '').replace(/=[\s\S]*$/, '').trim());
// The innermost function around `at` that declares `key` as a parameter -> { name, index } (name '' when anonymous).
function readerOf(m, at, key) {
  let best = null;
  for (const f of functionsOf(m)) {
    if (f.from > at || f.to <= at || (best && f.from < best.from)) continue;
    const i = paramNames(f.params).indexOf(key);
    if (i >= 0) best = { ...f, index: i };
  }
  return best;
}
// Every place `local` is used in module m: calls (with their argument list) and other uses.
function usesOf(m, local, from = 0, to = m.src.length) {
  const { src, mask } = m;
  const out = [];
  const re = new RegExp(`(?<![\\w$.])${esc(local)}(?![\\w$])`, 'g');
  re.lastIndex = from;
  for (let x; (x = re.exec(src)) && x.index < to;) {
    if (!mask[x.index]) continue;
    const before = src.slice(Math.max(0, x.index - 300), x.index);
    if (/function\s*\*?\s*$/.test(before) || /(?:import|export)\s*\{[^{}]*$/.test(before)) continue;   // its definition, an import/export clause
    const after = src.slice(x.index + local.length, x.index + local.length + 4);
    if (/^\s*=(?![=>])/.test(after)) continue;                                              // `cO=(e)=>...`, its definition
    const call = /^\s*(?:\?\.)?\s*\(/.exec(after);
    if (call) {
      const open = x.index + local.length + call[0].length - 1;
      const close = closeOf(m, open);
      out.push({ at: x.index, args: close > 0 ? splitTop(src.slice(open + 1, close - 1)) : null });
    } else out.push({ at: x.index, args: undefined });
  }
  return out;
}
// A computed key that is a CONSTANT names its variable (`process.env[OJr]`, `OJr="CLAUDE_CODE_AGENT_VIEW_RELAUNCH"`;
// `process.env[k.IDENTITY_ENDPOINT]` of a literal object): a binding declared in an enclosing function counts
// only through its one literal assignment there; one declared at the top, through the resolver (which follows
// imports). A parameter, or anything else, is not a constant -> null.
function constName(R, mod, m, at, key) {
  // `A`, `A.b`, or `A.b.c` (`B.env={nodeEnables:"GOOGLE_SDK_NODE_LOGGING"}` ... `process.env[B.env.nodeEnables]`)
  const id3 = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?(?:\.([A-Za-z_$][\w$]*))?$/.exec(key);
  if (!id3) return null;
  const id = id3;
  const base = id[1];
  const around = functionsOf(m).filter((f) => f.from <= at && at < f.to).sort((a, b) => b.from - a.from);
  // `A.NAME` filled by assignment in [from, to): exactly one assignment other than `void 0`, a literal or a
  // binding spelled as one (a CommonJS export object: `ta.X=void 0` ... `ta.X="GOOGLE_API_CERTIFICATE_CONFIG"`)
  const assigned = (from, to) => {
    const sets = [...m.src.slice(from, to).matchAll(new RegExp(`(?<![\\w$.])${esc(base)}\\.${esc(id[2])}\\s*=(?![=>])\\s*`, 'g'))]
      .filter((x) => m.mask[from + x.index])
      .map((x) => { const st = from + x.index + x[0].length; const e = endOf(m, st, ',;'); return e > 0 ? m.src.slice(st, e).trim() : ''; })
      .filter((t) => !/^(?:[\w$.]+\s*=\s*)*void 0$/.test(t));                  // `A.x=A.y=...=void 0`: the CJS preamble
    if (sets.length !== 1) return null;
    let v = sets[0];
    if (id[3]) {                                                              // `A.b={c:"..."}`: its key c
      const k = v[0] === '{' ? R.objectKey(mod, v, id[3]) : null;
      if (!k) return null;
      v = k.text;
    }
    return STRING_LIT.test(v) ? unquote(v) : IDENT.test(v) ? lit(spelled(mod, v)) : null;
  };
  const spelled = (from, name) => {
    let loc = R.locate(from, name);
    for (let hop = 0; loc && IDENT.test(loc.text) && hop < 6; hop++) loc = R.locate(loc.mod, loc.text);
    return loc;
  };
  const lit = (loc) => (loc && STRING_LIT.test(loc.text) ? unquote(loc.text) : null);
  for (const f of around) {
    if (paramNames(f.params).includes(base)) return id[2] ? assigned(f.from, f.to) : null;
    if (!f.locals) f.locals = localNames(f.params, m.src.slice(f.from + 1, f.to - 1));   // over-broad: nested functions' too
    if (!f.locals.has(base)) continue;
    const body = m.src.slice(f.from, f.to);
    if (id[2]) return null;
    const assigns = [...body.matchAll(new RegExp(`(?<![\\w$.])${esc(base)}\\s*=(?![=>])\\s*`, 'g'))].filter((x) => m.mask[f.from + x.index]);
    if (assigns.length !== 1) return null;
    const start = f.from + assigns[0].index + assigns[0][0].length;
    const end = endOf(m, start, ',;');
    const text = end > 0 ? m.src.slice(start, end).trim() : '';
    return STRING_LIT.test(text) ? unquote(text) : null;
  }
  // a module binding: where it is spelled (following imports and `a=b` hops), never evaluated
  const mod0 = R.mod(mod);
  if (id[3]) return assigned(0, m.src.length);
  if (!id[2]) return lit(spelled(mod, base));
  const star = mod0 && mod0.stars.get(base);                                  // `ns.NAME` of a namespace import
  if (star) { const t = R.mod(star); const local = t && t.exports.get(id[2]); return local ? lit(spelled(star, local)) : null; }
  const obj = spelled(mod, base);                                             // `k.NAME` of a literal object
  const k = obj && obj.text[0] === '{' ? R.objectKey(obj.mod, obj.text, id[2]) : null;
  if (k) return STRING_LIT.test(k.text) ? unquote(k.text) : IDENT.test(k.text) ? lit(spelled(k.mod, k.text)) : null;
  return assigned(0, m.src.length);
}
function resolveComputed(R, cxs, modules, masks, exempt, names, excluded) {
  const snippet = (m, at) => m.src.slice(Math.max(0, at - 40), at + 40).replace(/\s+/g, ' ');
  const work = [];
  const seen = new Set();
  const reader = (mod, m, at, key, what) => {
    const f = IDENT.test(key) ? readerOf(m, at, key) : null;
    const constant = f ? null : constName(R, mod, m, at, key);
    if (constant !== null) { names.add(constant); return; }
    const listed = IDENT.test(key) ? iterated(R, mod, m, at, key, f) : null;
    if (listed) { for (const n of listed) names.add(n); return; }
    if (!f) { excluded.push(`${mod}: ${what} with a computed name \`${key.slice(0, 40)}\` that is no function's parameter: ${snippet(m, at)}`); return; }
    if (!f.name) { excluded.push(`${mod}: ${what} by parameter ${key} of an anonymous function: ${snippet(m, at)}`); return; }
    if (exempt && exempt.mod === mod && exempt.fn === f.name) return;                       // the registry's own reader
    const id = `${mod}#${f.name}#${f.at}#${f.index}`;
    if (!seen.has(id)) { seen.add(id); work.push({ mod, name: f.name, index: f.index, at: f.at }); }
  };
  for (const cx of cxs) for (const c of cx.computed) reader(cx.mod, cx.m, c.at, c.key, 'a read of the environment');
  for (const [mod, src] of modules) {
    if (!src.includes('.toUpperCase()')) continue;
    for (const h of envLookups(masks(mod))) {
      const id = `${mod}#${h.name}#${h.at}#${h.index}`;
      if (!seen.has(id)) { seen.add(id); work.push({ mod, ...h }); }
    }
  }
  while (work.length) {
    const w = work.pop();
    const m = masks(w.mod);
    // a reader is called where its name is in scope: the block that defines it (a nested `let ue=(Q)=>...`
    // must not collect the module's other `ue`s), or, defined at the top, the module and its importers
    const open = openerOf(m, w.at);
    const scope = open < 0 ? [0, m.src.length] : [open, closeOf(m, open)];
    const sites = [{ mod: w.mod, m, local: w.name, scope }];
    // importers: the export names the reader leaves its module under, then every module importing one
    const exported = [];
    for (const x of open < 0 ? m.src.matchAll(/\bexport\s*\{([^}]*)\}/g) : []) {
      if (!m.mask[x.index]) continue;
      for (const s of x[1].split(',')) { const a = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(s); if (a && a[1] === w.name) exported.push(a[2] || a[1]); }
    }
    if (exported.length) {
      for (const [mod, src] of modules) {
        if (mod === w.mod || !src.includes(w.mod)) continue;
        const om = masks(mod);
        for (const imp of importsOf(src, om)) if (imp.from === w.mod && exported.includes(imp.name)) sites.push({ mod, m: om, local: imp.local });
        for (const x of src.matchAll(/\bimport\s*\*\s*as\s+([\w$]+)\s+from\s*"([^"]+)"/g)) {
          if (!om.mask[x.index] || x[2] !== w.mod) continue;
          for (const e of exported) sites.push({ mod, m: om, local: `${x[1]}.${e}` });
        }
      }
    }
    let uses = 0;
    for (const s of sites) {
      const local = s.local.includes('.') ? s.local.split('.') : null;
      const found = local ? usesOf(s.m, local[0]).filter((u) => s.m.src.startsWith(`.${local[1]}`, u.at + local[0].length))
        .map((u) => ({ ...u, ...callAt(s.m, u.at + s.local.length) })) : usesOf(s.m, s.local, ...(s.scope || []));
      for (const u of found) {
        uses++;
        if (u.args === undefined && w.index === 0) {                    // `kl.flatMap(Me)`: called with each of a list
          const lm = LIST_METHOD.exec(s.m.src.slice(Math.max(0, u.at - 200), u.at));
          const after = /^\s*\)/.test(s.m.src.slice(u.at + s.local.length, u.at + s.local.length + 4));
          const listed = lm && after && lm[1] !== ']' ? envList(R, s.mod, lm[1], null) : null;
          if (listed) { for (const n of listed) names.add(n); continue; }
        }
        if (u.args === undefined) { excluded.push(`${s.mod}: the environment reader ${w.name} (${w.mod}) passed as a value: ${snippet(s.m, u.at)}`); continue; }
        const arg = u.args && u.args[w.index];
        if (arg === undefined) { excluded.push(`${s.mod}: the environment reader ${w.name} (${w.mod}) called without its name argument: ${snippet(s.m, u.at)}`); continue; }
        if (STRING_LIT.test(arg)) { names.add(unquote(arg)); continue; }
        reader(s.mod, s.m, u.at, arg, `a call of the environment reader ${w.name}`);
      }
    }
    if (!uses) excluded.push(`${w.mod}: the environment reader ${w.name} is never called by name`);
  }
}
// A key that walks a LIST of names: the parameter of an anonymous callback of `[...].filter/map/some/...`
// (`["GIT_SSL_CERT","GIT_SSL_KEY"].filter((yn)=>process.env[yn]!==void 0)`), or the variable of a
// `for(const k of LIST)` around the read. -> the names, when the list resolves to string literals (envList).
const LIST_METHOD = /(\]|[A-Za-z_$][\w$]*)\s*\.\s*(?:filter|map|some|every|forEach|flatMap|find|findLast|findIndex)\(\s*$/;
function iterated(R, mod, m, at, key, f) {
  const listOf = (text, k) => envList(R, mod, text, k);
  // `.some((o)=>process.env[o])` -> o is each element; `.flatMap(([,e])=>process.env[e])` -> e is element 1 of
  // each (a table of pairs: `ckt=[["claude-opus-5","VERTEX_REGION_CLAUDE_5_OPUS"],...]`)
  let k = -1;
  if (f && !f.name && f.index === 0) k = null;
  else if (!f) {
    const g = functionsOf(m).filter((h) => !h.name && h.from <= at && at < h.to && /^\s*\[/.test(h.params)).sort((a, b) => b.from - a.from)[0];
    const pat = g && (splitTop(g.params) || [])[0];
    const els = pat && pat.trim()[0] === '[' ? pat.trim().slice(1, -1).split(',').map((x) => x.trim()) : null;
    if (els && els.indexOf(key) >= 0 && (splitTop(g.params) || []).length === 1) { k = els.indexOf(key); f = g; }
  }
  if (k !== -1) {
    const from = Math.max(0, f.head - 200);
    const lm = LIST_METHOD.exec(m.src.slice(from, f.head));
    if (!lm) return null;
    if (lm[1] !== ']') return listOf(lm[1], k);
    const end = from + lm.index;                                              // the list's `]`
    const open = openerOf(m, end);
    return open >= 0 && m.src[open] === '[' ? listOf(m.src.slice(open, end + 1), k) : null;
  }
  if (f) return null;
  const re = new RegExp(`\\bfor\\s*\\(\\s*(?:let|const|var)\\s+${esc(key)}\\s+of\\s*`, 'g');
  let last = null;
  for (const x of m.src.slice(Math.max(0, at - 2000), at).matchAll(re)) last = x;
  if (!last) return null;
  const start = Math.max(0, at - 2000) + last.index + last[0].length;
  const paren = openerOf(m, start);
  const close = paren >= 0 ? closeOf(m, paren) : -1;
  if (close < 0 || close > at) return null;                               // the read is in the loop's body
  return listOf(m.src.slice(start, close - 1), null);
}
// The names in a list of environment names (k null), or element k of each entry of a list of tuples. The
// list is a literal or a binding to one; a binding to `c?[..]:[..]` (a per-platform list: `bm=Ks.platform===
// "win32"?["APPDATA",...]:["HOME",...]`) is either, so both; a spread `...A.b` is the list at key b of a
// literal object A, and `...A[x]` every list in it (`[...dt.any,...dt[e]]`, dt={any:[..],traces:[..],logs:[..]}).
// -> [names] or null (any element it cannot read).
function envList(R, mod, text, k, depth = 0) {
  let t = text.trim();
  if (depth > 6) return null;
  if (IDENT.test(t)) {
    const loc = R.locate(mod, t);
    return loc ? envList(R, loc.mod, loc.text, k, depth + 1) : null;
  }
  const tern = t[0] !== '[' && splitTernary(t);
  if (tern) {
    const a = envList(R, mod, tern.yes, k, depth + 1), b = envList(R, mod, tern.no, k, depth + 1);
    return a && b ? [...a, ...b] : null;
  }
  if (t[0] !== '[' || t[t.length - 1] !== ']') return null;
  const els = splitTop(t.slice(1, -1));
  if (!els) return null;
  const out = [];
  for (const el of els) {
    let sp;
    if ((sp = /^\.\.\.([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*)|\[[^\]]*\])?$/.exec(el))) {
      if (!el.includes('.', 3) && !el.includes('[')) { const r = envList(R, mod, sp[1], k, depth + 1); if (!r) return null; out.push(...r); continue; }
      const obj = R.locate(mod, sp[1]);
      if (!obj || obj.text[0] !== '{') return null;
      const vals = sp[2] ? [R.objectKey(obj.mod, obj.text, sp[2])] : (objectParts(obj.text) || [null]).map((p) => {
        const x = p && /^(?:[A-Za-z_$][\w$]*|"[^"]*")\s*:\s*([\s\S]*)$/.exec(p);
        return x ? { mod: obj.mod, text: x[1] } : null;
      });
      for (const v of vals) { const r = v && envList(R, v.mod, v.text, k, depth + 1); if (!r) return null; out.push(...r); }
      continue;
    }
    let v = el;
    if (k !== null) {
      const tup = el[0] === '[' && el[el.length - 1] === ']' ? splitTop(el.slice(1, -1)) : null;
      if (!tup || tup.length <= k) return null;
      v = tup[k];
    }
    if (STRING_LIT.test(v)) out.push(unquote(v));
    else if (IDENT.test(v)) { const loc = R.locate(mod, v); if (loc && STRING_LIT.test(loc.text)) out.push(unquote(loc.text)); else return null; }
    else return null;
  }
  return out.length ? out : null;
}
// The environment's own lookup: a named function F(P,Q,...) that reads `P[Q]` and, for Windows, walks P's keys
// matching `.toUpperCase()===Q` (environment names are case-insensitive there; nothing else is). Its callers
// name the variables: `ik(e,"GIT_SSH")`.
function envLookups(m) {
  const out = [];
  for (const f of functionsOf(m)) {
    if (!f.name) continue;
    const ps = paramNames(f.params);
    if (ps.length < 2) continue;
    const body = m.src.slice(f.from, f.to);
    for (let q = 1; q < ps.length; q++) {
      const P = ps[0], Q = ps[q];
      if (!IDENT.test(P) || !IDENT.test(Q)) continue;
      if (body.includes(`${P}[${Q}]`) && new RegExp(`\\.toUpperCase\\(\\)===${esc(Q)}(?![\\w$])`).test(body)) out.push({ name: f.name, index: q, at: f.at });
    }
  }
  // F(Q) that walks the environment's own entries for the one named Q (`Me=(U)=>v([...Object.entries(l),
  // ...Object.entries(process.env)].filter(([ne])=>ne.toUpperCase()===U)...)`, called as `kl.flatMap(Me)`)
  for (const f of functionsOf(m)) {
    if (!f.name) continue;
    const body = m.src.slice(f.from, f.to);
    if (!/\bObject\.(?:entries|keys)\(\s*(?:globalThis\.)?process\.env\s*\)/.test(body)) continue;
    paramNames(f.params).forEach((Q, index) => {
      if (IDENT.test(Q) && new RegExp(`\\.toUpperCase\\(\\)\\s*===\\s*${esc(Q)}(?![\\w$])`).test(body)) out.push({ name: f.name, index, at: f.at });
    });
  }
  return out;
}
// `ns.x(...)` past `at`: its argument list, or undefined when it is not a call.
function callAt(m, at) {
  const call = /^\s*(?:\?\.)?\s*\(/.exec(m.src.slice(at, at + 4));
  if (!call) return { args: undefined };
  const open = at + call[0].length - 1;
  const close = closeOf(m, open);
  return { args: close > 0 ? splitTop(m.src.slice(open + 1, close - 1)) : null };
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
    findings.push(...helperPaths(name, src, m, helperMod, helperName, locals));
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
  return { names, anchor: anchors[0] };
}
// The helper is read only through a NAMED import of its own module. Any other way a module could reach it
// (a namespace or default import, a require, a re-export, a local re-export of the imported binding) is
// a path whose schema calls this scan would not see: BROKEN, not silence. None in 2.1.337.
function helperPaths(name, src, m, helperMod, helperName, locals) {
  const out = [];
  const h = helperMod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = (re) => [...src.matchAll(re)].filter((x) => m.mask[x.index]);
  const why = (what) => out.push(`${name}: reaches the env registry's schema helper (${helperName} of ${helperMod}) through ${what}, a path this scan does not follow`);
  for (const x of at(new RegExp(`\\bimport\\s*\\*\\s*as\\s+([\\w$]+)\\s+from\\s*"${h}"`, 'g'))) {
    if (at(new RegExp(`(?<![\\w$.])${esc(x[1])}\\.${esc(helperName)}(?![\\w$])`, 'g')).length) why(`a namespace import (${x[1]}.${helperName})`);
  }
  if (at(new RegExp(`\\bimport\\s+[\\w$]+\\s*(?:,\\s*\\{[^}]*\\})?\\s*from\\s*"${h}"`, 'g')).length) why('a default import');
  if (at(new RegExp(`\\bexport\\s*(?:\\*(?:\\s*as\\s+[\\w$]+)?|\\{[^}]*\\})\\s*from\\s*"${h}"`, 'g')).length) why('a re-export');
  if (at(new RegExp(`\\brequire\\(\\s*"${h}"\\s*\\)`, 'g')).length) why('a require');
  for (const x of at(/\bexport\s*\{([^}]*)\}(?!\s*from)/g)) {
    if (x[1].split(',').some((sp) => locals.includes(sp.trim().split(/\s+as\s+/)[0]))) why('a local re-export');
  }
  return out;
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
  const excluded = [];
  const registry = registryNames(R, masks, findings);
  const cxs = [];
  for (const [mod, src] of modules) {
    if (!src.includes('env')) continue;
    const cx = { mod, m: masks(mod), names, computed: [], findings };
    for (const x of src.matchAll(ENV)) if (cx.m.mask[x.index]) useOf(cx, x.index, x.index + x[0].length, true);
    processDestructurings(cx);
    processModules(cx);
    awsSelectors(cx);
    for (const x of src.matchAll(ENV_GET)) if (cx.m.mask[x.index]) names.add(unquote(x[1]));
    cxs.push(cx);
  }
  resolveComputed(R, cxs, modules, masks, registry && registry.anchor, names, excluded);
  if (findings.length || !registry) return { rows: [], broken: findings, excluded };
  for (const n of registry.names) names.add(n);
  return { rows: [...names].map((n) => `env:${n}`).sort(), broken: [], excluded };
}

module.exports = { envRows };
