'use strict';
// rows/slash.cjs — the matrix's slash-command rows: `slash:/<name>` for every command in upstream's
// built-in command table, its aliases folded into it (`/tasks` is the row, `/bashes` is not), read
// through the same resolver the tool rows use (rows/tools.cjs), by structure, never by minified name.
//
// THE ANCHOR, as measured on 2.1.337: `e.builtinCommandTable??=F()` (exactly 1 code occurrence in the
// carve; the property name is upstream's own and survives minification; none or several is BROKEN).
// F's body must be one `return[...]`, the table. Its 159 elements, as 2.1.337 spells them:
//   - a command binding (`Xje`, `Xje=hms`, `hms={type:"local-jsx",name:"status",...}`), or one built by
//     a factory with its name in an argument (`JVn("vim","Editor mode")`, `dAt({name:"stickers",...})`)
//   - a gated spread `...X?[X]:[]`, `...X&&C?[X.a,X.b]:[]` (a gate that the build compiled to null is
//     NO row: the command is not in this build), both branches otherwise
//   - a keyed group `...kee("fleetFork")`: `kee(e){let o=f8n()[e];return IAt(o.open()?o.whenOpen:o.whenClosed)}`,
//     read as BOTH lists (which one a box gets is a cell's question, not the row's)
//   - a member of another module's namespace (`OAt.default`, `OAt=__clodeReq0`)
// Any element the resolver cannot name is BROKEN, and the family claims no rows.
// 2.1.337: 159 elements -> 113 command names (the `isHidden` ones included: hidden from the menu, not
// from dispatch; a gate compiled to null drops its command, as `...EAt&&...?[EAt.promoteMemory,...]:[]`).
//
// AN INDEPENDENT COUNT, for the report, not the generator: scanning the carve for every object literal
// with `type:"local"|"local-jsx"|"prompt"` and a literal `name:` finds 106 names. It misses 9 table
// commands whose names live in a constant or a factory argument (/vim, /stickers, /radio, ...) and holds
// 2 that are not in the table (`install`, the `claude install` screen; a disabled `version`).
//
// NOT ROWS: bundled skills (`/simplify`, ... registered at run time into `bundledSkills`), plugin, MCP
// and user commands. They are not in the built-in table, and their names are not the carve's to list.
const { lexicalCodeMask } = require('../../../../libexec/scc-merge.cjs');
const { Resolver, closeOf, splitTop, splitTernary, functionBody, objectParts } = require('./tools.cjs');

const ANCHOR = /\.builtinCommandTable\?\?=([\w$]+)\(\)/g;
const UNKNOWN = (why) => ({ kind: 'unknown', why });
const lexed = (t) => ({ src: t, mask: lexicalCodeMask(t) });
const isObjectLiteral = (t) => t[0] === '{' && closeOf(lexed(t), 0) === t.length;
// `head(...)` spanning all of `t`
const wholeCall = (t, head) => t.endsWith(')') && closeOf(lexed(t), head.length - 1) === t.length;
const BOUND = Symbol('bound value');
const bound = (value) => ({ [BOUND]: value });
const listOf = (v) => (v.kind === 'tool' ? [v] : v.kind === 'list' ? v.items : []);
// A value that is commands (one, a list, or none). Anything else in a list position is not silently
// dropped (the tool resolver's arrays keep only tools): it is a value this scan could not read as commands.
const COMMANDS = new Set(['tool', 'list', 'null']);
const asCommands = (v, what) => (COMMANDS.has(v.kind) || v.kind === 'unknown' ? v
  : UNKNOWN(`${what} is a ${v.kind}, not a command`));

// The tool resolver, taught the four shapes a command table adds: a function applied to its arguments
// (parameters bound to the arguments' VALUES, so a local never leaks across a call), a member of a
// configuration object, a ternary in expression position (both branches), and a namespace alias.
class CommandResolver extends Resolver {
  ident(modName, id, seen, locals) {
    const b = locals && locals.get(id);
    if (b && typeof b === 'object' && BOUND in b) return b[BOUND];
    return super.ident(modName, id, seen, locals);
  }
  // A function value applied to argument values: `let`/`const`/`var` declarations, then one `return`.
  apply(fn, args, seen) {
    if (fn.kind !== 'fn') return UNKNOWN(`a call of a ${fn.kind}`);
    const params = fn.params === '' ? [] : splitTop(fn.params);
    if (!params || params.some((p) => !/^[\w$]+$/.test(p))) return UNKNOWN(`a function with parameters (${fn.params}) this scan does not bind`);
    const locals = new Map(params.map((p, i) => [p, bound(i < args.length ? args[i] : { kind: 'null' })]));
    if (fn.expr !== undefined) return this.expr(fn.mod, fn.expr, seen, locals);
    const stmts = splitTop(fn.body, ';');
    if (!stmts || !stmts.length) return UNKNOWN('a function body that does not lex');
    for (const st of stmts.slice(0, -1)) {
      const dm = /^(?:let|const|var)\s+/.exec(st);
      const decls = dm && splitTop(st.slice(dm[0].length));
      if (!decls) return UNKNOWN(`a statement this scan does not read: ${st.slice(0, 80)}`);
      for (const d of decls) {
        const x = /^([\w$]+)=([\s\S]+)$/.exec(d);
        if (!x) return UNKNOWN(`a declaration this scan does not read: ${d.slice(0, 80)}`);
        locals.set(x[1], bound(this.expr(fn.mod, x[2], seen, locals)));
      }
    }
    const r = /^return\b\s*([\s\S]*)$/.exec(stmts[stmts.length - 1]);
    if (!r) return UNKNOWN(`a function that does not end in a return: ${stmts[stmts.length - 1].slice(0, 80)}`);
    return r[1] === '' ? { kind: 'null' } : this.expr(fn.mod, r[1], seen, locals);
  }
  call(v, seen) {
    const r = this.apply(v, [], seen);
    return r.kind === 'unknown' ? super.call(v, seen) : r;
  }
  // `{...}` with a name is a command; without one, a configuration object whose members are read on demand.
  command(modName, obj, seen, locals) {
    // a spread of a bound parameter carries its name in (2.1.337's moved-command factory: `{...e,type:"local",...}`)
    const parts = objectParts(obj);
    if (parts && locals && !parts.some((p) => /^name\s*:/.test(p))) {
      for (const p of parts) {
        const sp = /^\.\.\.([\w$]+)$/.exec(p);
        if (!sp || !locals.has(sp[1])) continue;
        const v = this.ident(modName, sp[1], seen, locals);
        if (v.kind === 'tool') return { kind: 'tool', name: v.name, aliases: [], gates: [] };
        if (v.kind === 'obj') { const c = this.command(v.mod, v.text, seen); if (c.kind !== 'obj') return c; }
      }
    }
    const nm = this.objectKey(modName, obj, 'name');
    if (!nm) return { kind: 'obj', mod: modName, text: obj };
    const nv = this.expr(nm.mod, nm.text, seen, nm.mod === modName ? locals : undefined);
    if (nv.kind !== 'string') return UNKNOWN(`a command whose name \`${nm.text}\` resolves to ${nv.kind}${nv.why ? ` (${nv.why})` : ''}`);
    return { kind: 'tool', name: nv.value, aliases: [], gates: [] };
  }
  member(modName, base, key, seen, locals) {
    const mod = this.mod(modName);
    if (/^[\w$]+$/.test(base) && !(locals && locals.has(base))) {
      if (mod && mod.stars.has(base)) return this.exported(mod.stars.get(base), key, seen);
      const loc = this.locate(modName, base);                // `OAt=__clodeReq0`: an alias of a namespace
      const lm = loc && this.mod(loc.mod);
      if (lm && /^[\w$]+$/.test(loc.text) && lm.stars.has(loc.text)) return this.exported(lm.stars.get(loc.text), key, seen);
    }
    const v = this.expr(modName, base, seen, locals);
    if (v.kind === 'null') return v;
    if (v.kind === 'obj') {
      const k = this.objectKey(v.mod, v.text, key);
      return k ? this.expr(k.mod, k.text, seen) : UNKNOWN(`the object ${base} has no key ${key}`);
    }
    if (v.kind === 'tool' && key === 'name') return { kind: 'string', value: v.name };
    return v.kind === 'unknown' ? v : UNKNOWN(`the member ${key} of a ${v.kind}`);
  }
  expr(modName, text, seen, locals) {
    const t = text.trim();
    let m;
    if (/^(?:async\s*)?(?:\([^()]*\)|[\w$]+)\s*=>/.test(t)) return super.expr(modName, t, seen, locals);
    const tern = splitTernary(t);
    if (tern) {
      const yes = asCommands(this.expr(modName, tern.yes, seen, locals), tern.yes.slice(0, 60));
      if (yes.kind === 'unknown') return yes;
      const no = asCommands(this.expr(modName, tern.no, seen, locals), tern.no.slice(0, 60));
      if (no.kind === 'unknown') return no;
      return { kind: 'list', items: [...listOf(yes), ...listOf(no)] };
    }
    if (isObjectLiteral(t)) return this.command(modName, t, seen, locals);
    if (t[0] === '[' && closeOf(lexed(t), 0) === t.length) {
      const els = splitTop(t.slice(1, -1));
      if (!els) return UNKNOWN('an array that does not lex');
      const items = [];
      for (const el of els) {
        const v = asCommands(this.element(modName, el, seen, locals), el.slice(0, 60));
        if (v.kind === 'unknown') return v;
        items.push(...listOf(v));
      }
      return { kind: 'list', items };
    }
    const nullish = splitTop(t.replace(/\?\?/g, '\u0000'), '\u0000');       // `X??Y`: X, or Y where X is null
    if (nullish && nullish.length > 1) {
      for (const part of nullish) {
        const v = this.expr(modName, part.replace(/\u0000/g, '??'), seen, locals);
        if (v.kind !== 'null') return v;
      }
      return { kind: 'null' };
    }
    if ((m = /^([\w$]+)\?\.([\w$]+)$/.exec(t))) return this.member(modName, m[1], m[2], seen, locals);   // `X?.k`
    if ((m = /^([\w$]+)\.filter\(/.exec(t)) && wholeCall(t, m[0])) return this.expr(modName, m[1], seen, locals);
    if ((m = /^([\w$]+)\(\)\[([\w$]+|"[^"]*")\]$/.exec(t))) {         // `G()[k]`: a key of the object G returns
      const k = this.expr(modName, m[2], seen, locals);
      if (k.kind !== 'string') return UNKNOWN(`the key ${m[2]} is ${k.kind}`);
      return this.member(modName, `${m[1]}()`, k.value, seen, locals);
    }
    if ((m = /^([\w$]+(?:\(\))?)\.([\w$]+)$/.exec(t))) return this.member(modName, m[1], m[2], seen, locals);
    if ((m = /^([\w$]+)\(/.exec(t)) && wholeCall(t, m[0])) {
      const args = splitTop(t.slice(m[0].length, -1));
      if (!args) return UNKNOWN(`the call ${m[1]}(...) does not lex`);
      const fn = this.ident(modName, m[1], seen, locals);
      if (fn.kind === 'fn') {
        const r = this.apply(fn, args.map((a) => this.expr(modName, a, seen, locals)), seen);
        if (r.kind !== 'unknown' || !args.length) return r;
      }
    }
    return super.expr(modName, t, seen, locals);
  }
  // One element of a list: a command, or a spread of commands. A gate `...X?[...]:[]` or `...X&&C?[...]:[]`
  // whose X the build compiled to null keeps only its else branch; any other gate keeps both.
  element(modName, el, seen, locals) {
    const body = el.startsWith('...') ? el.slice(3).trim() : el;
    const tern = body !== el && splitTernary(body);
    const gate = tern && /^([\w$]+)(?:&&|$)/.exec(tern.cond);
    const v = gate && this.ident(modName, gate[1], seen, locals).kind === 'null'
      ? this.expr(modName, tern.no, seen, locals)
      : this.expr(modName, body, seen, locals);
    return asCommands(v, el.slice(0, 60));
  }
}

function slashRows(carveText) {
  const R = new CommandResolver(carveText);
  const anchors = [];
  for (const [mod, src] of R.modules) {
    if (!src.includes('builtinCommandTable')) continue;
    const mask = lexicalCodeMask(src);
    for (const x of src.matchAll(ANCHOR)) if (mask[x.index]) anchors.push({ mod, fn: x[1] });
  }
  if (anchors.length !== 1) return { rows: [], broken: [`the built-in command table (\`.builtinCommandTable??=F()\`) matched ${anchors.length} time(s) in code, expected 1`] };
  const { mod, fn } = anchors[0];
  const f = functionBody(R, mod, fn);
  const ret = f && /^return\s*(\[[\s\S]*\])$/.exec(f.body.trim().replace(/;$/, ''));
  if (!ret || closeOf(lexed(ret[1]), 0) !== ret[1].length) {
    return { rows: [], broken: [`${mod}: the command table ${fn} is not one \`return[...]\``] };
  }
  const els = splitTop(ret[1].slice(1, -1));
  if (!els) return { rows: [], broken: [`${mod}: the command table ${fn}'s array does not lex`] };
  const broken = [];
  const names = new Set();
  for (const el of els) {
    const v = R.element(mod, el, new Set());
    if (v.kind === 'unknown') { broken.push(`${mod}: the command table element \`${el.slice(0, 80)}\`: ${v.why}`); continue; }
    if (!COMMANDS.has(v.kind)) { broken.push(`${mod}: the command table element \`${el.slice(0, 80)}\` is a ${v.kind}, not a command`); continue; }
    for (const c of listOf(v)) names.add(c.name);
  }
  if (!names.size) broken.push(`${mod}: the command table ${fn} names no command`);
  if (broken.length) return { rows: [], broken };
  return { rows: [...names].map((n) => `slash:/${n}`).sort(), broken: [] };
}

module.exports = { slashRows };
