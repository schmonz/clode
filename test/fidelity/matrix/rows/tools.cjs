'use strict';
// rows/tools.cjs — the matrix's tool rows: one per tool x mode the carve's own tool registry and
// mode axis spell, read by the SAME extraction the tool-coverage gate counts cells with.
//
// WHY THIS FILE HOLDS THE EXTRACTION. The registry/mode reader (extractRegistry, extractModes,
// modeAxis, modesOf and every helper under them) MOVED here verbatim from
// test/build-gates/tool-coverage-gates.test.cjs, which requires it back: one reader, so the matrix's
// rows and the gate's cells can never disagree about what the carve registers. The WHY of every
// shape it reads, and what it does NOT prove, is in that gate's header comment.
//
// toolRows(carveText) -> { rows, broken }: row id `tool:<Name>:<mode>`, the mode spelled as the gate
// spells it (`print`, `permission:plan`, `sandbox:on`, `shell:zsh`, ...); a tool with no mode at all
// would be `tool:<Name>:plain`. Any finding of either reader is BROKEN and claims NO rows: a reader
// that cannot see the whole registry must never shrink the denominator by quietly listing part of it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { lexicalCodeMask } = require('../../../../libexec/scc-merge.cjs');
const { decodeGraphRunner } = require('../../../../libexec/inspect-claude-bundle.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const EXTRACT = path.join(REPO, 'libexec', 'extract-claude-js.cjs');
// The extractor's own helper (a chunk's name from its url), borrowed, not controlled: loaded through
// EXTRACT, not a require() literal (the gate's convention; see its note on guards-population).
const { moduleNameOfMetaUrl } = require(EXTRACT);

// ==========================================================================
// MASKED TEXT. Which bytes are code is the merger's own lexer's call (lexicalCodeMask,
// libexec/scc-merge.cjs: 1 = code; strings, template text, regex bodies and comments are 0), so a
// bracket or a comma inside a string never moves a boundary this scan draws.
// ==========================================================================
const masked = (src) => ({ src, mask: lexicalCodeMask(src) });
const esc = (id) => id.replace(/\$/g, '\\$');

// The end of the expression that starts at `i`: the first CODE byte at bracket depth 0 that is one
// of `stops`, or an unmatched closer, or the end of the text. -1 when the brackets do not balance.
function endOf(m, i, stops) {
  const { src, mask } = m;
  let d = 0;
  for (let j = i; j < src.length; j++) {
    if (!mask[j]) continue;
    const c = src[j];
    if (d === 0 && stops.includes(c)) return j;
    if (c === '(' || c === '[' || c === '{') d++;
    else if (c === ')' || c === ']' || c === '}') { if (d === 0) return j; d--; }
  }
  return d === 0 ? src.length : -1;
}
// Just past the bracket that closes the one at `open`, or -1.
function closeOf(m, open) {
  const e = endOf(m, open + 1, '');
  return e >= 0 && e < m.src.length ? e + 1 : -1;
}
// A list split at its top-level `sep`s (the inside of a bracket, or a block's statements); null
// when it does not lex.
function splitTop(text, sep = ',') {
  const m = masked(text);
  const parts = [];
  for (let i = 0; ;) {
    const e = endOf(m, i, sep);
    if (e < 0 || (e < text.length && text[e] !== sep)) return null;
    parts.push(text.slice(i, e).trim());
    if (e >= text.length) break;
    i = e + 1;
  }
  return parts.filter((p) => p !== '');
}
// `COND?YES:NO` at the top level of `text` (not `?.` or `??`), or null.
function splitTernary(text) {
  const m = masked(text);
  const isQ = (j) => text[j] === '?' && text[j + 1] !== '.' && text[j + 1] !== '?' && text[j - 1] !== '?';
  let d = 0, q = -1, nest = 0;
  for (let j = 0; j < text.length; j++) {
    if (!m.mask[j]) continue;
    const c = text[j];
    if (c === '(' || c === '[' || c === '{') d++;
    else if (c === ')' || c === ']' || c === '}') d--;
    else if (d === 0 && isQ(j)) { if (q < 0) q = j; else nest++; }
    else if (d === 0 && c === ':' && q >= 0) {
      if (nest > 0) { nest--; continue; }
      return { cond: text.slice(0, q).trim(), yes: text.slice(q + 1, j).trim(), no: text.slice(j + 1).trim() };
    }
  }
  return null;
}
// The parts of an object literal `{...}` (null when it does not lex), and one top-level key's
// value, a method or getter counting as present.
const objectParts = (obj) => splitTop(obj.slice(1, -1));
const KEY_RE = (key) => new RegExp(`^(?:async\\s+)?(?:get\\s+)?${esc(key)}\\s*([:(])`);

// ==========================================================================
// THE CARVE: modules, and what one binding means
// ==========================================================================
// extract-claude-js prefixes every /$bunfs chunk with this line, so the decoded carve splits back
// into its modules there. Each chunk has its own minified namespace (`bwe` is the MCP template in
// one chunk and an error predicate in another), so a name is only ever resolved inside its module
// or through that module's own import/export clauses.
// The module's NAME (the spelling its importers' `from"..."` use) is read back from the url by the
// extractor's own inverse: a win32 carve's url is file:///B:/~BUN/..., its name B:/~BUN/....
const MODULE_HEADER = /import\.meta\.require = globalThis\.__quaudeRequire; import\.meta\.url = ("file:\/\/[^"]+");/g;
function splitModules(text) {
  const hits = [...text.matchAll(MODULE_HEADER)];
  const out = new Map();
  hits.forEach((h, k) => out.set(moduleNameOfMetaUrl(JSON.parse(h[1])), text.slice(h.index, k + 1 < hits.length ? hits[k + 1].index : text.length)));
  return out;
}
function parseModule(src) {
  const m = masked(src);
  const code = (i) => m.mask[i] === 1;
  const spec = (s) => /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(s);
  const imports = new Map(), stars = new Map(), exports = new Map();
  for (const x of src.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    if (!code(x.index)) continue;
    for (const s of x[1].split(',')) { const a = spec(s); if (a) imports.set(a[2] || a[1], { from: x[2], name: a[1] }); }
  }
  for (const x of src.matchAll(/\bimport\s*\*\s*as\s+([\w$]+)\s+from\s*"([^"]+)"/g)) if (code(x.index)) stars.set(x[1], x[2]);
  for (const x of src.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    if (!code(x.index)) continue;
    for (const s of x[1].split(',')) { const a = spec(s); if (a) exports.set(a[2] || a[1], a[1]); }
  }
  return { src, m, imports, stars, exports, depth: null };
}
function depthOf(mod) {
  if (!mod.depth) {
    const { src, m } = mod;
    const d = new Int32Array(src.length);
    for (let i = 0, k = 0; i < src.length; i++) {
      d[i] = k;
      if (!m.mask[i]) continue;
      const c = src.charCodeAt(i);
      if (c === 40 || c === 91 || c === 123) k++;
      else if (c === 41 || c === 93 || c === 125) k--;
    }
    mod.depth = d;
  }
  return mod.depth;
}
// Every definition of `id` in a module: `function id(`, or `id=` after var/let/const or a comma.
// A comma also precedes a default parameter (`(e,r=[])`), so module-level definitions (bracket
// depth 0) win whenever there are any; when there are none the list is marked `nested`, and an
// import of the same name wins over it.
function definitionsOf(mod, id) {
  const { src, m } = mod;
  const out = [];
  for (const x of src.matchAll(new RegExp(`(?<![\\w$.])function\\s*\\*?\\s*${esc(id)}\\s*\\(`, 'g'))) {
    if (!m.mask[x.index]) continue;
    const open = x.index + x[0].length - 1;
    const pe = closeOf(m, open);
    if (pe < 0 || src[pe] !== '{') continue;
    const be = closeOf(m, pe);
    if (be < 0) continue;
    out.push({ kind: 'function', at: x.index, params: src.slice(open + 1, pe - 1), body: src.slice(pe + 1, be - 1) });
  }
  for (const x of src.matchAll(new RegExp(`(?:\\b(?:var|let|const)\\s+|,)${esc(id)}=(?![=>])`, 'g'))) {
    const at = x.index + x[0].length - id.length - 1;
    if (!m.mask[at]) continue;
    const start = x.index + x[0].length;
    const end = endOf(m, start, ',;');
    if (end < 0) continue;
    out.push({ kind: 'value', at, text: src.slice(start, end).trim() });
  }
  const d = depthOf(mod);
  const top = out.filter((o) => d[o.at] === 0);
  return top.length ? top : Object.assign(out, { nested: true });
}

// VALUES the resolver hands back: a tool { name, aliases, gates }, a list of tools, null (a
// binding the build compiled out), a string, a function (not yet called), or unknown (with why).
const UNKNOWN = (why) => ({ kind: 'unknown', why });
const toolsOf = (v) => (v.kind === 'tool' ? [v] : v.kind === 'list' ? v.items : []);
const gated = (v, gate) => toolsOf(v).map((t) => ({ ...t, gates: [...t.gates, gate] }));
function namesOf(v) {
  if (v.kind === 'tool' || v.kind === 'list') return toolsOf(v).map((t) => t.name);
  return v.kind === 'null' ? [] : null;
}

class Resolver {
  constructor(text) { this.modules = splitModules(text); this.parsed = new Map(); }
  mod(name) {
    if (!this.parsed.has(name)) {
      const src = this.modules.get(name);
      this.parsed.set(name, src === undefined ? null : parseModule(src));
    }
    return this.parsed.get(name);
  }
  ident(modName, id, seen, locals) {
    if (locals && locals.has(id)) return this.expr(modName, locals.get(id), seen);
    if (id === 'null' || id === 'undefined') return { kind: 'null' };
    const key = `${modName}#${id}`;
    if (seen.has(key)) return UNKNOWN(`${id} refers to itself`);
    seen = new Set(seen).add(key);
    const mod = this.mod(modName);
    if (!mod) return UNKNOWN(`no module ${modName}`);
    const defs = definitionsOf(mod, id);
    const imp = mod.imports.get(id);
    if (!defs.length || (defs.nested && imp)) {
      return imp ? this.exported(imp.from, imp.name, seen) : UNKNOWN(`${id} is neither defined nor imported in ${modName}`);
    }
    const vals = defs.map((d) => (d.kind === 'function'
      ? { kind: 'fn', mod: modName, params: d.params, body: d.body }
      : this.expr(modName, d.text, seen)));
    const known = vals.filter((v) => v.kind !== 'unknown');
    if (!known.length) return vals[0];
    const sig = JSON.stringify(known[0]);
    return known.every((v) => JSON.stringify(v) === sig) ? known[0]
      : UNKNOWN(`${id} has ${known.length} different definitions in ${modName}`);
  }
  exported(modName, name, seen) {
    const mod = this.mod(modName);
    if (!mod) return UNKNOWN(`no module ${modName}`);
    const local = mod.exports.get(name);
    return local === undefined ? UNKNOWN(`${modName} does not export ${name}`) : this.ident(modName, local, seen);
  }
  // Where an identifier's value is spelled (following imports), without evaluating it.
  locate(modName, id, hops = 0) {
    const mod = this.mod(modName);
    if (!mod || hops > 8) return null;
    const all = definitionsOf(mod, id);
    const imp = mod.imports.get(id);
    const defs = all.nested && imp ? [] : all.filter((d) => d.kind === 'value');
    if (defs.length) return defs.length === 1 ? { mod: modName, text: defs[0].text } : null;
    const from = imp && this.mod(imp.from);
    const local = from && from.exports.get(imp.name);
    return local === undefined || !from ? null : this.locate(imp.from, local, hops + 1);
  }
  // One top-level key of an object literal, looking through `...X` spreads of object literals
  // (the Monitor tool is `Ft({...De, ...})`, its name in De). -> { mod, text } or null.
  objectKey(modName, obj, key, depth = 0) {
    const parts = objectParts(obj);
    if (!parts) return null;
    for (const p of parts) {
      const k = KEY_RE(key).exec(p);
      if (k && k[1] === ':') return { mod: modName, text: p.slice(k[0].length).trim() };
    }
    if (depth > 4) return null;
    for (const p of parts) {
      const sp = /^\.\.\.([\w$]+)$/.exec(p);
      const loc = sp && this.locate(modName, sp[1]);
      if (!loc || loc.text[0] !== '{') continue;
      const r = this.objectKey(loc.mod, loc.text, key, depth + 1);
      if (r) return r;
    }
    return null;
  }
  // A builder call's (or a plain object's) tool, or null when the object names none.
  toolFromObject(modName, obj, seen, gate) {
    const nm = this.objectKey(modName, obj, 'name');
    if (!nm) return null;
    const nv = this.expr(nm.mod, nm.text, seen);
    if (nv.kind !== 'string') return UNKNOWN(`its name \`${nm.text}\` resolves to ${nv.kind}${nv.why ? ` (${nv.why})` : ''}`);
    const al = this.objectKey(modName, obj, 'aliases');
    let aliases = [];
    if (al && this.expr(al.mod, al.text, seen).kind !== 'null') {        // the Artifact head: aliases:void 0
      const els = al.text[0] === '[' ? splitTop(al.text.slice(1, -1)) : null;
      // an element spread from a named list (2.1.330's TaskStop: `aliases:[...Uin]`, `Uin=["KillShell","KillBash"]`)
      aliases = els ? els.flatMap((el) => {
        if (el.startsWith('...')) { const r = stringsOf(this, al.mod, el.slice(3)); return r.list ? r.list : [null]; }
        const v = this.expr(al.mod, el, seen); return [v.kind === 'string' ? v.value : null];
      }) : [null];
    }
    return { kind: 'tool', name: nv.value, aliases, gates: gate ? [gate] : [] };
  }
  // A function value, called with no arguments. Its body must be `if(C)return X` and `return X`
  // statements only: anything else is a function this scan does not read.
  call(v, seen) {
    if (v.kind === 'null') return { kind: 'null' };
    if (v.kind !== 'fn') return UNKNOWN(`a call of a ${v.kind}`);
    if (v.expr !== undefined) return this.expr(v.mod, v.expr, seen);
    const stmts = splitTop(v.body, ';');
    if (!stmts || !stmts.length) return UNKNOWN('a function body that does not lex');
    const items = [];
    // `if(C){...}return X` lexes as ONE statement (no `;` after a block): the block ends the if, the rest is the next
    for (let k = 0; k < stmts.length; k++) {
      const st = stmts[k];
      if (!/^if\s*\(/.test(st)) continue;
      const m = masked(st), close = closeOf(m, st.indexOf('('));
      if (close < 0 || st[close] !== '{') continue;
      const end = closeOf(masked(st), close);
      if (end > 0 && end < st.length) stmts.splice(k, 1, st.slice(0, end), st.slice(end).trim());
    }
    for (const s of stmts) {
      let cond = null, ret = s;
      if (/^if\s*\(/.test(s)) {
        const m = masked(s);
        const open = s.indexOf('(');
        const close = closeOf(m, open);
        if (close < 0) return UNKNOWN(`a statement this scan does not read: ${s.slice(0, 80)}`);
        cond = s.slice(open + 1, close - 1);
        ret = s.slice(close).trim();
      }
      // 2.1.330's EvalTool getter: `if(ue()){let e=__clodeReq36;return e.registerEvalToolSeams(),e.EvalTool}return n`. A
      // block of declarations ending in one return is read with those declarations as locals; anything else in it is not.
      let blockLocals;
      if (cond !== null && ret[0] === '{' && closeOf(masked(ret), 0) === ret.length) {
        const inner = splitTop(ret.slice(1, -1), ';');
        if (!inner || !inner.length) return UNKNOWN(`a block this scan does not read: ${ret.slice(0, 80)}`);
        blockLocals = new Map();
        for (const st of inner.slice(0, -1)) {
          const dm = /^(?:let|const|var)\s+/.exec(st);
          const decls = dm && splitTop(st.slice(dm[0].length));
          const pairs = decls && decls.map((dcl) => /^([\w$]+)=([\s\S]+)$/.exec(dcl));
          if (!pairs || pairs.some((x) => !x)) return UNKNOWN(`a block statement this scan does not read: ${st.slice(0, 80)}`);
          for (const x of pairs) blockLocals.set(x[1], x[2]);
        }
        ret = inner[inner.length - 1];
      }
      const r = /^return\b\s*/.exec(ret);
      if (!r) return UNKNOWN(`a function whose body is more than returns: ${s.slice(0, 80)}`);
      let rest = ret.slice(r[0].length);
      // `return a(),b` is b
      const seq = rest && splitTop(rest);
      if (seq && seq.length > 1) rest = seq[seq.length - 1];
      // a block local's member (`e.EvalTool`, e=__clodeReq36) is that value's member
      const lm = blockLocals && /^([\w$]+)((?:\.[\w$]+)+)$/.exec(rest);
      if (lm && blockLocals.has(lm[1]) && /^[\w$]+(?:\.[\w$]+)*$/.test(blockLocals.get(lm[1]))) rest = blockLocals.get(lm[1]) + lm[2];
      const val = rest === '' ? { kind: 'null' } : this.expr(v.mod, rest, seen, blockLocals);
      if (val.kind === 'unknown') return val;
      items.push(...(cond ? gated(val, `returned when ${cond}`) : toolsOf(val)));
    }
    return { kind: 'list', items };
  }
  expr(modName, text, seen, locals) {
    const t = text.trim();
    let m;
    if (t === 'null' || t === 'void 0' || t === 'undefined') return { kind: 'null' };
    if (/^"(?:[^"\\]|\\.)*"$/.test(t)) return { kind: 'string', value: JSON.parse(t) };
    if (/^'(?:[^'\\]|\\.)*'$/.test(t)) return { kind: 'string', value: JSON.parse(`"${t.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`) };
    if (/^`[^`$\\]*`$/.test(t)) return { kind: 'string', value: t.slice(1, -1) };
    if (/^[\w$]+$/.test(t)) return this.ident(modName, t, seen, locals);
    if ((m = /^([\w$]+)\.([\w$]+)$/.exec(t))) {
      const mod = this.mod(modName);
      if (mod && mod.stars.has(m[1])) return this.exported(mod.stars.get(m[1]), m[2], seen);
      if (m[2] === 'name') {
        const base = this.ident(modName, m[1], seen, locals);
        return base.kind === 'tool' ? { kind: 'string', value: base.name } : UNKNOWN(`${t}: ${m[1]} is ${base.kind}`);
      }
      return UNKNOWN(`the member ${t}`);
    }
    const tm = masked(t);
    if (t[0] === '[' && closeOf(tm, 0) === t.length) {
      const els = splitTop(t.slice(1, -1));
      if (!els) return UNKNOWN('an array that does not lex');
      const items = [];
      for (const el of els) {
        const v = this.element(modName, el, seen, locals);
        if (v.kind === 'unknown') return v;
        items.push(...toolsOf(v));
      }
      return { kind: 'list', items };
    }
    if ((m = /^(?:async\s*)?(?:\(([^()]*)\)|([\w$]+))\s*=>\s*/.exec(t))) {
      const rest = t.slice(m[0].length);
      const params = (m[1] || m[2] || '').trim();
      if (rest[0] === '{' && closeOf(masked(rest), 0) === rest.length) return { kind: 'fn', mod: modName, params, body: rest.slice(1, -1) };
      return { kind: 'fn', mod: modName, params, expr: rest };
    }
    if (t[0] === '(') {
      const c = closeOf(tm, 0);
      if (c === t.length - 2 && t.endsWith('()')) return this.call(this.expr(modName, t.slice(1, c - 1), seen, locals), seen);
      if (c === t.length) {
        const parts = splitTop(t.slice(1, -1));
        return parts && parts.length ? this.expr(modName, parts[parts.length - 1], seen, locals) : UNKNOWN(`the sequence ${t.slice(0, 80)}`);
      }
    }
    if ((m = /^([\w$]+(?:\.[\w$]+)*)\(/.exec(t)) && closeOf(tm, m[0].length - 1) === t.length) {
      const callee = m[1];
      const argText = t.slice(m[0].length, -1);
      const args = splitTop(argText);
      if (!args) return UNKNOWN(`the call ${callee}(...) does not lex`);
      if (args.length && args[0][0] === '{') {
        const tool = this.toolFromObject(modName, args[0], seen);
        if (tool) return tool;
      }
      if (!args.length) return this.call(this.expr(modName, callee, seen, locals), seen);
      // A wrapper (the Artifact tool is `lr(HEAD, () => ArtifactTool)`): the one tool its
      // arguments resolve to, when they agree on one name.
      const found = [];
      for (const a of args) {
        let v = this.expr(modName, a, seen, locals);
        if (v.kind === 'fn' && v.params === '') v = this.call(v, seen);
        found.push(...toolsOf(v));
      }
      const names = [...new Set(found.map((x) => x.name))];
      return names.length === 1 ? { ...found[0], gates: [...found[0].gates, `through ${callee}(...)`] }
        : UNKNOWN(`the call ${callee}(...), whose arguments name ${names.length} tool(s)`);
    }
    if (t[0] === '{' && closeOf(tm, 0) === t.length) {
      const tool = this.toolFromObject(modName, t, seen);
      if (tool) return tool;
    }
    return UNKNOWN(`an expression this scan does not read: ${t.slice(0, 80)}`);
  }
  // One element of an array literal, possibly a spread.
  element(modName, el, seen, locals) {
    if (!el.startsWith('...')) return this.expr(modName, el, seen, locals);
    const body = el.slice(3).trim();
    const tern = splitTernary(body);
    if (tern) {
      if (/^[\w$]+$/.test(tern.cond) && this.ident(modName, tern.cond, seen, locals).kind === 'null') {
        return { kind: 'list', items: [] };      // `...X?[X]:[]` with X compiled out to null
      }
      const yes = this.expr(modName, tern.yes, seen, locals);
      if (yes.kind === 'unknown') return yes;
      const no = this.expr(modName, tern.no, seen, locals);
      if (no.kind === 'unknown') return no;
      return { kind: 'list', items: [...gated(yes, `when ${tern.cond}`), ...gated(no, `unless ${tern.cond}`)] };
    }
    const fm = /^([\s\S]*)\.filter\(/.exec(body);
    if (fm && closeOf(masked(body), fm[0].length - 1) === body.length) {
      const base = fm[1].trim();
      const opt = /^\(([\w$]+)\?\.\(\)\?\?\[\]\)$/.exec(base);         // (X?.()??[])
      const v = opt ? this.call(this.ident(modName, opt[1], seen, locals), seen) : this.expr(modName, base, seen, locals);
      if (v.kind === 'unknown') return v;
      return { kind: 'list', items: gated(v, `kept by .filter(${body.slice(fm[0].length, -1)})`) };
    }
    return this.expr(modName, body, seen, locals);
  }
}

// ==========================================================================
// THE REGISTRY
// ==========================================================================
const ANCHOR = /\{getAllBaseTools:([\w$]+),getTools:([\w$]+),assembleToolPool:([\w$]+)\}/g;
const MAP_RESULT = 'mapToolResultToToolResultBlockParam';
const JS_WORDS = new Set(['return', 'if', 'else', 'let', 'const', 'var', 'new', 'typeof', 'void', 'null', 'undefined',
  'true', 'false', 'function', 'async', 'await', 'this', 'in', 'of', 'for', 'while', 'do', 'switch', 'case', 'break',
  'continue', 'throw', 'try', 'catch', 'finally', 'instanceof', 'delete', 'yield', 'class', 'extends', 'super']);

// The names a function declares for itself: its parameters, and inside its body every
// let/const/var name (destructured ones included), arrow, function and catch parameter.
function localNames(params, body) {
  const own = new Set();
  const addPattern = (p) => { for (const n of p.replace(/=[\s\S]*$/, '').matchAll(/[A-Za-z_$][\w$]*/g)) own.add(n[0]); };
  const addList = (s) => { for (const p of (splitTop(s) || [])) addPattern(p.replace(/^\.\.\./, '')); };
  addList(params);
  const m = masked(body);
  for (const x of body.matchAll(/\b(?:let|const|var)\s+/g)) {
    if (!m.mask[x.index]) continue;
    const start = x.index + x[0].length;
    const end = endOf(m, start, ';');
    for (const p of (splitTop(body.slice(start, end < 0 ? body.length : end)) || [])) addPattern(p.replace(/\s+(?:of|in)\s[\s\S]*$/, ''));
  }
  for (const x of body.matchAll(/\(([^()]*)\)\s*=>|([\w$]+)\s*=>|\bfunction\s*[\w$]*\s*\(([^)]*)\)|\bcatch\s*\(([\w$]+)\)/g)) {
    if (!m.mask[x.index]) continue;
    if (x[2]) own.add(x[2]); else addList(x[1] ?? x[3] ?? x[4] ?? '');
  }
  return own;
}

// A function's body, whether a declaration or an arrow value.
function functionBody(R, modName, id) {
  const mod = R.mod(modName);
  const defs = definitionsOf(mod, id);
  if (defs.length !== 1) return null;
  const d = defs[0];
  if (d.kind === 'function') return { params: d.params, body: d.body };
  const v = R.expr(modName, d.text, new Set());
  return v.kind === 'fn' && v.body !== undefined ? { params: v.params, body: v.body } : null;
}

// `a.b=c,d.e=f`: a statement of member assignments, each value an identifier.
const MEMBER_ASSIGNMENTS = /^[\w$]+(?:\.[\w$]+)+=[\w$]+(?:,[\w$]+(?:\.[\w$]+)+=[\w$]+)*$/;
function extractRegistry(text) {
  const R = new Resolver(text);
  const findings = [];
  const tools = new Map();
  const counts = { 'getAllBaseTools': 0, 'getTools': 0, 'outside getAllBaseTools': 0 };
  const add = (t, source) => {
    const had = tools.get(t.name);
    if (had) { had.gates.push(...t.gates.filter((g) => !had.gates.includes(g))); return; }
    tools.set(t.name, { name: t.name, aliases: t.aliases, gates: [...t.gates], source });
    counts[source]++;
  };
  const note = (extra) => `${tools.size} tool(s): ${counts.getAllBaseTools} in getAllBaseTools, ${counts.getTools} added `
    + `by getTools, ${counts['outside getAllBaseTools']} registered outside getAllBaseTools${extra || ''}`;

  // 1. The anchor: the registry object's three property names, which a minifier keeps.
  const anchors = [];
  for (const [name, src] of R.modules) {
    if (!src.includes('getAllBaseTools:')) continue;
    const mod = R.mod(name);
    for (const x of src.matchAll(ANCHOR)) if (mod.m.mask[x.index]) anchors.push({ name, x });
  }
  if (anchors.length !== 1) {
    findings.push(`the tool registry's anchor ({getAllBaseTools:F,getTools:G,assembleToolPool:H}) was found `
      + `${anchors.length} time(s), not exactly once`);
    return { tools, findings, note: note() };
  }
  const { name: home, x: anchor } = anchors[0];

  // 2. getAllBaseTools: `let a=...,b=...;return[...]`, every element resolved.
  const base = functionBody(R, home, anchor[1]);
  const stmts = base && splitTop(base.body, ';');
  const ret = stmts && stmts.length && /^return\s*\[/.test(stmts[stmts.length - 1]) ? stmts[stmts.length - 1] : null;
  const locals = new Map();
  let shapeOk = !!ret;
  for (const s of (stmts || []).slice(0, -1)) {
    // 2.1.330 opens getAllBaseTools with `jbe.loadWriters=nu,r1i.load=iu;`: assignments to MEMBERS only, which declare
    // no name an element could read, so they are passed over (anything else still fails the shape)
    if (MEMBER_ASSIGNMENTS.test(s)) continue;
    const dm = /^(?:let|const|var)\s+/.exec(s);
    const decls = dm && splitTop(s.slice(dm[0].length));
    if (!decls) { shapeOk = false; break; }
    for (const dcl of decls) { const a = /^([\w$]+)=([\s\S]+)$/.exec(dcl); if (a) locals.set(a[1], a[2]); else shapeOk = false; }
  }
  const arr = ret && ret.slice(ret.indexOf('['));
  const elements = shapeOk && arr && splitTop(arr.slice(1, -1));
  if (!elements) {
    findings.push(`getAllBaseTools (${anchor[1]}) is no longer \`[a.b=c;] let ...; return [...]\` in ${home}: re-derive this scan`);
    return { tools, findings, note: note() };
  }
  for (const el of elements) {
    const v = R.element(home, el, new Set(), locals);
    if (v.kind === 'unknown') {
      findings.push(`the carve's getAllBaseTools element \`${el}\` does not resolve to tools (${v.why}); `
        + 're-derive the resolver rather than leave a registered tool uncounted');
      continue;
    }
    for (const t of toolsOf(v)) add(t, 'getAllBaseTools');
  }

  // 3. getTools: a tool object it names that getAllBaseTools does not list joins the registry.
  const gt = functionBody(R, home, anchor[2]);
  if (!gt) findings.push(`getTools (${anchor[2]}) is not one function in ${home}: re-derive this scan`);
  else {
    const own = localNames(gt.params, gt.body);
    const gm = masked(gt.body);
    const seenIds = new Set();
    for (const x of gt.body.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?![\w$])/g)) {
      const id = x[0];
      if (!gm.mask[x.index] || own.has(id) || JS_WORDS.has(id) || seenIds.has(id)) continue;
      seenIds.add(id);
      const v = R.ident(home, id, new Set());
      for (const t of toolsOf(v)) if (!tools.has(t.name)) add({ ...t, gates: [...t.gates, 'added by getTools'] }, 'getTools');
    }
  }

  // 4. Outside getAllBaseTools: a builder call on an object with a top-level
  //    mapToolResultToToolResultBlockParam (the Tool interface's own method name), whose name
  //    resolves and whose binding something references (SubagentHandback, ObserverReport).
  const dead = [], computed = [];
  for (const [name, src] of R.modules) {
    if (!src.includes(MAP_RESULT)) continue;
    const mod = R.mod(name);
    for (const x of src.matchAll(/(?<![\w$.])([\w$]+)=([\w$]+)\(\{/g)) {
      if (!mod.m.mask[x.index]) continue;
      const open = x.index + x[0].length - 1;
      const close = closeOf(mod.m, open);
      if (close < 0) continue;
      const obj = src.slice(open, close);
      if (!obj.includes(MAP_RESULT)) continue;
      const parts = objectParts(obj);
      if (!parts || !parts.some((p) => KEY_RE(MAP_RESULT).test(p))) continue;
      const v = R.expr(name, `${x[2]}(${obj})`, new Set());
      if (v.kind !== 'tool') {
        // A factory's object (`l=Ft({name:e.name,...})`, e its parameter) has no name of its own: its
        // instances are registered, and counted, where they are made. Any other name that does not
        // resolve is a resolver gap, and a tool this scan would otherwise never count.
        const nm = R.objectKey(name, obj, 'name');
        const baseId = nm && /^([\w$]+)(?:\.[\w$]+)*$/.exec(nm.text);
        const local = baseId && /neither defined nor imported/.test(R.ident(nm.mod, baseId[1], new Set()).why || '');
        if (local) computed.push(`${x[1]}@${name}`);
        else {
          findings.push(`a tool object (${x[1]} in ${name}) outside getAllBaseTools has a name this scan cannot read `
            + `(${v.why || v.kind}); re-derive the resolver rather than leave a registered tool uncounted`);
        }
        continue;
      }
      if (tools.has(v.name)) continue;
      const uses = [...src.matchAll(new RegExp(`(?<![\\w$.])${esc(x[1])}(?![\\w$])`, 'g'))].filter((u) => mod.m.mask[u.index]);
      const exported = [...mod.exports.values()].includes(x[1]);
      if (uses.length > 1 || exported) add(v, 'outside getAllBaseTools');
      else dead.push(v.name);
    }
  }
  for (const [name, t] of tools) {
    if (t.aliases.includes(null)) findings.push(`${name}: an alias of this tool does not resolve to a string; re-derive the resolver`);
  }
  return { tools, findings, note: note(`; ${dead.length} dead tool object(s) (${dead.sort().join(', ') || 'none'}); `
    + `${computed.length} builder object(s) whose name is computed (a factory's)`) };
}

// ==========================================================================
// THE MODES, read from the carve
// ==========================================================================
const PERMISSION_ANCHOR = /Cannot set permission mode: must be one of \$\{([\w$]+)\.join\(/g;
const SANDBOX_ANCHOR = /\{enabled:[^{},]*,failIfUnavailable:[^{}]*?\.describe\("Exit with an error at startup if sandbox\.enabled is true/g;
// `(C?[A]:[B]).flatMap(` (2.1.283), or `X=C?[A]:[B],...X.flatMap(` within the next 300 bytes (2.1.330).
const SHELLS_ANCHOR = /\?\[("\w+"(?:,"\w+")+)\]:\[("\w+"(?:,"\w+")+)\]\)\.flatMap\(|(?<![\w$.])([\w$]+)=[\w$]+\?\[("\w+"(?:,"\w+")+)\]:\[("\w+"(?:,"\w+")+)\][,;][\s\S]{0,300}?(?:\.\.\.|(?<![\w$.]))\3\.flatMap\(|\[([\w$]+),([\w$]+)\]=[^;]{0,80}?\?\[("\w+"(?:,"\w+")+)\]:\[("\w+"(?:,"\w+")+)\][,;][\s\S]{0,300}?\[\6,\7\]\.flatMap\(/g;
const OPT_IN_SETTER = (method) => new RegExp(`function ([\\w$]+)\\(([\\w$]+)\\)\\{[\\w$.()]*\\.launchOptions\\.${method}\\(\\2\\)\\}`, 'g');
const OPT_INS = [['search', 'replaceSearchToolsOptIn'], ['todo', 'replaceTodoToolsOptIn']];

// Every match of `re` across the carve's modules, in code unless `code` is false: [{ name, x }].
function codeMatches(R, re, needle, code = true) {
  const out = [];
  for (const [name, src] of R.modules) {
    if (needle && !src.includes(needle)) continue;
    const mod = code ? R.mod(name) : null;
    for (const x of src.matchAll(re)) if (!code || mod.m.mask[x.index]) out.push({ name, x });
  }
  return out;
}
// The strings (or tool names) an array expression lists, following identifiers and spreads to
// their definitions; null, with why, when an element is not one.
function stringsOf(R, modName, text, depth = 0) {
  const t = text.trim();
  if (depth > 6) return { why: `${t.slice(0, 60)} nests too deep` };
  if (/^[\w$]+$/.test(t)) {
    const loc = R.locate(modName, t);
    return loc ? stringsOf(R, loc.mod, loc.text, depth + 1) : { why: `${t} has no one definition` };
  }
  if (t[0] !== '[' || closeOf(masked(t), 0) !== t.length) return { why: `${t.slice(0, 60)} is not an array` };
  const els = splitTop(t.slice(1, -1));
  if (!els) return { why: 'an array that does not lex' };
  const out = [];
  for (const el of els) {
    if (el.startsWith('...')) {
      const r = stringsOf(R, modName, el.slice(3), depth + 1);
      if (!r.list) return r;
      out.push(...r.list);
      continue;
    }
    const v = R.expr(modName, el, new Set());
    if (v.kind === 'string') out.push(v.value);
    else if (v.kind === 'tool') out.push(v.name);
    else return { why: `the element ${el} is ${v.kind}${v.why ? ` (${v.why})` : ''}` };
  }
  return { list: out };
}

function extractModes(text) {
  const R = new Resolver(text);
  const findings = [];
  const once = (hits, what) => {
    if (hits.length === 1) return hits[0];
    findings.push(`${what} was found ${hits.length} time(s) in the carve, not exactly once; re-derive the mode axis`);
    return null;
  };
  // Permission modes: the carve's own list of the modes --permission-mode takes.
  let permission = [];
  // (The anchor is template text, not code: read raw.)
  const p = once(codeMatches(R, PERMISSION_ANCHOR, 'Cannot set permission mode', false),
    'the permission-mode list (`Cannot set permission mode: must be one of ${X.join(...)}`)');
  if (p) {
    const r = stringsOf(R, p.name, p.x[1]);
    if (!r.list) findings.push(`the permission-mode list ${p.x[1]} does not resolve to strings (${r.why})`);
    else if (!r.list.includes('default')) findings.push(`the permission-mode list has no "default" (${r.list.join(', ')}): the baseline is gone`);
    else permission = r.list.filter((m) => m !== 'default').sort();
  }
  // The sandbox: enabled, and enabled with failIfUnavailable.
  const sandbox = once(codeMatches(R, SANDBOX_ANCHOR, 'failIfUnavailable'), 'the settings schema\'s sandbox object '
    + '({enabled, failIfUnavailable: "Exit with an error at startup if sandbox.enabled is true ..."})') ? ['on', 'required'] : [];
  // The Bash tool's shells, by name.
  let shells = [];
  const sh = once(codeMatches(R, SHELLS_ANCHOR, '.flatMap('), 'the Bash tool\'s shell discovery (`C?["bash","zsh"]:["zsh","bash"]).flatMap(`)');
  if (sh) {
    const a = JSON.parse(`[${sh.x[1] ?? sh.x[4] ?? sh.x[8]}]`).sort(), b = JSON.parse(`[${sh.x[2] ?? sh.x[5] ?? sh.x[9]}]`).sort();
    if (JSON.stringify(a) !== JSON.stringify(b)) findings.push(`the shell discovery's two orders name different shells (${a} / ${b})`);
    else shells = a;
  }
  // The opt-in tools: what each launch-option setter is handed `LIST.some(...)` of.
  const optIn = {};
  for (const [key, method] of OPT_INS) {
    optIn[key] = [];
    const setter = once(codeMatches(R, OPT_IN_SETTER(method), method), `the setter of launchOptions.${method}`);
    if (!setter) continue;
    const F = setter.x[1];
    const calls = codeMatches(R, new RegExp(`(?<![\\w$.])${esc(F)}\\(`, 'g'), `${F}(`)
      .filter(({ name, x }) => name !== setter.name || x.index !== setter.x.index + 'function '.length);
    const lists = [];
    for (const { name, x } of calls) {
      const mod = R.mod(name);
      const open = x.index + x[0].length - 1;
      const close = closeOf(mod.m, open);
      const arg = close < 0 ? '' : mod.src.slice(open + 1, close - 1);
      const sm = /^([\s\S]+)\.some\(/.exec(arg);
      if (!sm) continue;
      const r = stringsOf(R, name, sm[1]);
      if (!r.list) { findings.push(`the ${key} opt-in list ${sm[1]} does not resolve to tool names (${r.why})`); continue; }
      lists.push(r.list);
    }
    if (lists.length !== 1) findings.push(`the ${key} opt-in (${F}(LIST.some(...))) was called ${lists.length} time(s), not once`);
    else optIn[key] = [...new Set(lists[0])].sort();
  }
  const note = `modes from the carve: permission ${permission.join('/') || 'none'}; sandbox ${sandbox.join('/') || 'none'}; `
    + `shells ${shells.join('/') || 'none'}; opt-in ${Object.entries(optIn).map(([k, v]) => `${k} ${v.join('/') || 'none'}`).join(', ')}`;
  return { permission, sandbox, shells, optIn, findings, note };
}

// The cells' mode axis, from what the carve says. A mode `only` a tool has, or that a search
// opt-in tool lacks (`unlisted`).
const BASH = 'Bash';
function modeAxis(md) {
  return [
    { mode: 'print' },
    { mode: 'interactive' },
    { mode: 'unlisted', notOptIn: true },
    ...md.permission.map((m) => ({ mode: `permission:${m}` })),
    ...md.sandbox.map((s) => ({ mode: `sandbox:${s}`, only: BASH })),
    ...md.shells.map((s) => ({ mode: `shell:${s}`, only: BASH })),
  ];
}
function modesOf(tool, axis, optIn) {
  return axis.filter((a) => (!a.only || a.only === tool) && !(a.notOptIn && optIn.has(tool))).map((a) => a.mode);
}

// ==========================================================================
// THE CARVE TEXT, and the rows
// ==========================================================================
// The carve of a provider binary, decoded the way inspect-claude-bundle reads it (moved from the
// gate's readCarve, which keeps the CLODE_PROVIDER_BIN / skip half). Throws when the extractor fails.
function carveTextFor(bin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-coverage-gate-'));
  try {
    const cli = path.join(dir, 'cli.cjs');
    const ex = spawnSync(process.execPath, [EXTRACT, bin, cli], { encoding: 'utf8' });
    if (ex.status !== 0) throw new Error(`extract-claude-js could not carve ${bin}: ${(ex.stderr || '').slice(0, 400)}`);
    const decoded = decodeGraphRunner(cli);
    return decoded !== null ? decoded : fs.readFileSync(cli, 'latin1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function toolRows(carveText) {
  const reg = extractRegistry(carveText);
  const md = extractModes(carveText);
  const broken = [...reg.findings, ...md.findings];
  if (broken.length) return { rows: [], broken };
  const axis = modeAxis(md);
  const optIn = new Set(md.optIn.search);
  const rows = [];
  for (const name of reg.tools.keys()) {
    const modes = modesOf(name, axis, optIn);
    for (const mode of modes.length ? modes : ['plain']) rows.push(`tool:${name}:${mode}`);
  }
  return { rows: rows.sort(), broken };
}

module.exports = {
  toolRows, carveTextFor,
  // for test/build-gates/tool-coverage-gates.test.cjs, which reads its cells (and its drivers) with these
  masked, esc, endOf, closeOf, splitTop, objectParts, extractRegistry, extractModes, modeAxis, modesOf,
  // for the other row families (rows/env.cjs, flags.cjs, slash.cjs, node-api.cjs): one module splitter and one
  // resolver, so every family reads the carve's modules and bindings the way the tool rows do
  splitModules, splitTernary, stringsOf, functionBody, localNames, Resolver,
};
