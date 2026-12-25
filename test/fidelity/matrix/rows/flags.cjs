'use strict';
// rows/flags.cjs — the matrix's flag rows: `flag:--<long>` for every option the root `claude` program
// declares, read from the carve's commander calls (code bytes only, lexicalCodeMask).
//
// THE ANCHOR, as measured on 2.1.337: the one code occurrence of `<P>.name("claude")` (exactly 1 in the
// carve; none or several is BROKEN). It sits in the function that builds the program: there `P` is
// bound (`o=new hkt().configureHelp(...)`), 97 options hang off the `.name("claude")` chain and 43 more
// are added by later statements on the same binding (`o.option(...)`, `o.addOption(new bi(...))`,
// `{let w=new bi(...);...;o.addOption(w)}`), and the function returns `{program:o,rootCommand:...}`.
// So the rows are every option call on that binding inside the block that binds it: each call chained
// off `P.<anything>(` there, `.option` / `.requiredOption` / `.addOption` / `.helpOption` / `.version`.
//
// HIDDEN OPTIONS ARE ROWS. `.hideHelp()` keeps a flag out of `--help`, not out of the CLI: upstream
// still parses it (most are SDK/host-internal: --session-mirror, --await-claim, --sdk-url). That is
// why the live count is well above what `claude --help` prints.
//
// A flags argument this scan cannot spell as a string (a string literal, a binding the resolver reads
// to one, `new C("...")`, or a block local `w=new C("...")`, also through `c?w:w.hideHelp()`) is BROKEN.
//
// NOT ROWS: subcommands' own options (`claude mcp add --transport`, ...). They hang off
// `.command("...")` programs built elsewhere; the root program's flags are this family.
const { lexicalCodeMask } = require('../../../../libexec/scc-merge.cjs');
const { Resolver, closeOf, splitTop, splitTernary, esc } = require('./tools.cjs');

const ANCHOR = /(?<![\w$.])([\w$]+)\.name\("claude"\)/g;
const OPTION_METHODS = new Set(['option', 'requiredOption', 'addOption', 'helpOption', 'version']);
// commander's `.version(text, flags?, description?)` declares the version option through its SECOND argument,
// "-V, --version" when it is absent (2.1.337 passes "-v, --version")
const VERSION_DEFAULT = '-V, --version';

// Each `.method(args)` of the call chain that starts at `i` (a `.`), until the chain ends.
function chainCalls(m, i) {
  const out = [];
  let j = i;
  while (m.src[j] === '.') {
    const mm = /^\.([\w$]+)\(/.exec(m.src.slice(j, j + 80));
    if (!mm) break;
    const open = j + mm[0].length - 1;
    const close = closeOf(m, open);
    if (close < 0) return null;
    out.push({ method: mm[1], args: m.src.slice(open + 1, close - 1), at: j });
    j = close;
  }
  return out;
}
// The opening `{` of the innermost block around `i` that binds `id` (`id=` at that block's own top level), or -1.
function bindingBlock(m, i, id) {
  const re = new RegExp(`(?:\\b(?:let|var|const)\\s+|,)${esc(id)}=(?!=)`, 'g');
  for (let j = i - 1, d = 0; j >= 0; j--) {
    if (!m.mask[j]) continue;
    const c = m.src[j];
    if (c === ')' || c === ']' || c === '}') { d++; continue; }
    if (c !== '(' && c !== '[' && c !== '{') continue;
    if (d > 0) { d--; continue; }
    if (c === '{') {
      const end = closeOf(m, j);
      const body = m.src.slice(j, end);
      re.lastIndex = 0;
      for (const x of body.matchAll(re)) {
        const at = j + x.index;
        if (!m.mask[at + x[0].length - 1]) continue;
        if (blockDepth(m, j, at) === 1) return j;
      }
    }
  }
  return -1;
}
function blockDepth(m, from, to) {
  let d = 0;
  for (let k = from; k < to; k++) {
    if (!m.mask[k]) continue;
    const c = m.src[k];
    if (c === '(' || c === '[' || c === '{') d++;
    else if (c === ')' || c === ']' || c === '}') d--;
  }
  return d;
}

function flagRows(carveText) {
  const R = new Resolver(carveText);
  const anchors = [];
  for (const [mod, src] of R.modules) {
    if (!src.includes('.name("claude")')) continue;
    const m = { src, mask: lexicalCodeMask(src) };
    for (const x of src.matchAll(ANCHOR)) if (m.mask[x.index]) anchors.push({ mod, m, at: x.index, prog: x[1] });
  }
  if (anchors.length !== 1) return { rows: [], broken: [`the root program's \`<P>.name("claude")\` matched ${anchors.length} time(s) in code, expected 1`] };
  const { mod, m, at, prog } = anchors[0];
  const open = bindingBlock(m, at, prog);
  if (open < 0) return { rows: [], broken: [`${mod}: no block binds the program \`${prog}\` that \`.name("claude")\` is called on`] };
  const close = closeOf(m, open);
  const findings = [];
  const flags = new Set();
  // A string the resolver can spell: a literal, or a binding that holds one.
  const spell = (text) => {
    const v = R.expr(mod, text, new Set());
    return v.kind === 'string' ? v.value : null;
  };
  // The flags string of an Option value: `new C("flags",...)`, or a block local holding one (through `c?w:w.x()`).
  const optionFlags = (text, callAt) => {
    const t = text.trim();
    const nm = /^new\s+[\w$]+\(/.exec(t);
    if (nm) {                                              // `new C("flags",...)`, then any chained calls
      const pe = closeOf({ src: t, mask: lexicalCodeMask(t) }, nm[0].length - 1);
      const args = pe > 0 ? splitTop(t.slice(nm[0].length, pe - 1)) : null;
      return args && args.length ? spell(args[0]) : null;
    }
    const tern = splitTernary(t);
    if (tern) {
      const a = optionFlags(tern.yes, callAt), b = optionFlags(tern.no, callAt);
      return a !== null && a === b ? a : null;
    }
    const id = /^([\w$]+)(?:\.[\w$]+\(\))*$/.exec(t);
    if (!id) return null;
    // the nearest earlier `id=new C(...)` in the same block as the call
    const blk = bindingBlock(m, callAt, id[1]);
    if (blk < 0) return null;
    const body = m.src.slice(blk, callAt);
    const defs = [...body.matchAll(new RegExp(`(?:\\b(?:let|var|const)\\s+|,)${esc(id[1])}=(new\\s+[\\w$]+\\()`, 'g'))];
    if (!defs.length) return null;
    const d = defs[defs.length - 1];
    const start = blk + d.index + d[0].length - d[1].length;
    const pe = closeOf(m, start + d[1].length - 1);
    return pe < 0 ? null : optionFlags(m.src.slice(start, pe), callAt);
  };
  // the option's long flag; with two (`--bg, --background`) commander names the option from the last, and the
  // row folds the other in, as the slash rows fold aliases
  const longOf = (spec) => {
    const longs = spec.split(/[\s,|]+/).filter((w) => /^--[\w-]/.test(w));
    return longs.length ? longs[longs.length - 1] : null;
  };
  let calls = 0;
  // the program's names in its block: its binding, and a binding the anchor chain initializes (commander
  // methods return the program, so 2.1.337's `let P=o.name("claude")...` is the same program, and its
  // `P.action(...).version(...)` declares --version)
  const names = [prog];
  const alias = /(?:\b(?:let|var|const)\s+|,)([\w$]+)=$/.exec(m.src.slice(Math.max(0, at - 40), at));
  if (alias && alias[1] !== prog) names.push(alias[1]);
  const starts = new Set([at + prog.length]);
  for (const name of names) {
    for (const x of m.src.slice(open, close).matchAll(new RegExp(`(?<![\\w$.])${esc(name)}\\.`, 'g'))) {
      const p = open + x.index;
      if (m.mask[p]) starts.add(p + name.length);
    }
  }
  for (const s of [...starts].sort((a, b) => a - b)) {
    const chain = chainCalls(m, s);
    if (!chain) { findings.push(`${mod}: a call chain on \`${prog}\` that does not lex at ${s}`); continue; }
    for (const c of chain) {
      if (c.method === 'command') break;                   // what follows `.command("x")` is the subcommand's
      if (!OPTION_METHODS.has(c.method)) continue;
      calls++;
      const args = splitTop(c.args);
      const first = args && args[0];
      const spec = c.method === 'version' ? (args && args[1] ? spell(args[1]) : VERSION_DEFAULT)
        : !first ? null : c.method === 'addOption' ? optionFlags(first, c.at) : spell(first);
      const long = spec === null ? null : longOf(spec);
      if (long === null) findings.push(`${mod}: \`.${c.method}(${(first || '').slice(0, 60)}...)\` declares no one long flag this scan can spell${spec !== null ? ` ("${spec}")` : ''}`);
      else flags.add(long);
    }
  }
  if (!calls) findings.push(`${mod}: the root program \`${prog}\` has no option calls`);
  if (findings.length) return { rows: [], broken: findings };
  return { rows: [...flags].map((f) => `flag:${f}`).sort(), broken: [] };
}

module.exports = { flagRows };
