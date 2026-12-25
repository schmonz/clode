'use strict';
// rows.test.cjs — the matrix's rows are GENERATED, never hand-listed. WHY these tests: a row
// generator that silently returns fewer rows shrinks the denominator of the 100% claim, so a
// generator that cannot read its source must say BROKEN (and claim no rows), and the live
// carve must yield exactly the tools the tool-coverage gate counts. Each carve family has a fixture
// (a tiny synthetic carve, in the extractor's module-header shape, -> exact ids) and, against the live
// carve (CLODE_PROVIDER_BIN), a non-empty count holding the one row every box must have.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { toolRows, carveTextFor, extractRegistry } = require('./rows/tools.cjs');
const { recipeRows } = require('./rows/recipe.cjs');
const { providerPlatformOf } = require('../../../libexec/extract-claude-js.cjs');
const { allRows } = require('./rows/index.cjs');
const { envRows } = require('./rows/env.cjs');
const { flagRows } = require('./rows/flags.cjs');
const { slashRows } = require('./rows/slash.cjs');
const { nodeApiRows } = require('./rows/node-api.cjs');

const RECIPE = path.join(__dirname, '..', 'RECIPE.md');
const recipeText = () => fs.readFileSync(RECIPE, 'utf8');

// A synthetic carve: modules in the shape extract-claude-js writes them, each after its header line.
const carveOf = (mods) => Object.entries(mods).map(([name, src]) =>
  `import.meta.require = globalThis.__quaudeRequire; import.meta.url = "file:///$bunfs/root/${name}"; import.meta.dirname = import.meta.dir = "/$bunfs/root";\n${src}\n`).join('\n');

let CARVE = null;
function liveCarve() {
  const bin = process.env.CLODE_PROVIDER_BIN;
  if (!bin || !fs.existsSync(bin)) return null;
  if (CARVE === null) CARVE = carveTextFor(bin);
  return CARVE;
}

// 105 at the pin (2.1.337): the count the tool-coverage gate prints for this carve ("105 tool(s): 102 in
// getAllBaseTools, 0 added by getTools, 3 registered outside"). The plan said 90, an older pin's count.
test('toolRows on the live carve has 105 tools, the gate\'s count', (t) => {
  const carve = liveCarve();
  if (carve === null) { t.skip('no CLODE_PROVIDER_BIN (point it at a real claude binary to run this)'); return; }
  const r = toolRows(carve);
  assert.deepEqual(r.broken, []);
  const tools = new Set(r.rows.map((id) => id.split(':')[1]));
  assert.equal(tools.size, 105);
  assert.equal(tools.size, extractRegistry(carve).tools.size, 'the same registry the gate reads');
  assert.ok(r.rows.includes('tool:Bash:sandbox:on'), 'Bash has the sandbox:on mode, spelled as the gate spells it');
  assert.ok(r.rows.includes('tool:Read:print'));
  assert.ok(!r.rows.includes('tool:Grep:unlisted'), 'a search opt-in tool has no unlisted mode');
  for (const id of r.rows) assert.match(id, /^tool:[^:]+:.+$/);
});

test('generator reports BROKEN on a missing anchor', () => {
  const r = toolRows('var x={baseTools:a,getTools:b,assembleToolPool:c};');
  assert.deepEqual(r.rows, []);
  assert.ok(r.broken.some((b) => b.includes('getAllBaseTools')), r.broken.join('\n'));
});

test('recipeRows reads every RECIPE.md row id', () => {
  const text = recipeText();
  const expected = text.split('\n').filter((l) => /^\|\s*[A-Z]\d+\s*\|/.test(l)).length;
  const r = recipeRows(text);
  assert.deepEqual(r.broken, []);
  assert.equal(r.rows.length, expected);
  assert.ok(expected > 0);
});

test('recipe ids are stable', () => {
  const r = recipeRows(recipeText());
  assert.ok(r.rows.includes('recipe:A1'));
  assert.ok(r.rows.includes('recipe:C5'));
});

test('recipeRows reports BROKEN on text with no rows, or a doubled id', () => {
  assert.deepEqual(recipeRows('# nothing here\n').rows, []);
  assert.ok(recipeRows('# nothing here\n').broken.length > 0);
  const dup = recipeRows('| A1 | x |\n| A1 | y |\n');
  assert.deepEqual(dup.rows, []);
  assert.ok(dup.broken.some((b) => b.includes('A1')));
});

test('allRows is the sorted union, by family, and carries every family\'s BROKEN', () => {
  const recipe = '| B2 | x |\n| A1 | y |\n';
  const a = allRows('no registry here', recipe);
  assert.deepEqual(a.byFamily.recipe, ['recipe:A1', 'recipe:B2']);
  for (const family of ['tool', 'env', 'flag', 'slash', 'node']) {
    assert.deepEqual(a.byFamily[family], [], family);
    assert.ok(a.broken.some((b) => b.startsWith(`${family}: `)), `${family}:\n${a.broken.join('\n')}`);
  }
  assert.deepEqual(a.rows, ['recipe:A1', 'recipe:B2']);
  const carve = liveCarve();
  if (carve === null) return;
  const live = allRows(carve, recipeText());
  assert.deepEqual(live.broken, []);
  assert.deepEqual(live.rows, Object.values(live.byFamily).flat().sort());
  for (const [family, ids] of Object.entries(live.byFamily)) {
    assert.ok(ids.length > 0, family);
    for (const id of ids) assert.ok(id.startsWith(`${family}:`), `${id} is not a ${family} row`);
  }
});

// ==========================================================================
// env, flag, slash and node rows: a fixture each, BROKEN on a missing anchor, and the live carve
// ==========================================================================
const ENV_HELPER = 'var U={str:()=>s,bool:()=>b,int:(e)=>i};export{U};';
const ENV_REGISTRY = [
  'import{U}from"/$bunfs/root/helper.js";import{Ps}from"/$bunfs/root/export.js";',
  'var P={};Ps(P,{ANTHROPIC_API_KEY:()=>a,CLAUDE_CODE_FLAG:()=>b});var a=U.str(),b=U.bool();',
  'var K=["LISTED"],L=Object.fromEntries([...K,"LISTED_TOO"].map((e)=>[e,U.str()]));',
  'function gB(o,_,e){let s=e,n;return()=>{let D=process.env[o];if(D!==s)n=_.parse(D),s=D;return n}}',
  'function adHoc(q){return U.int({min:1}).parse(q)}',
].join('');
const ENV_PLAIN = [
  'function f(){return process.env.DIRECT+process.env["BRACKETED"]+globalThis.process.env.GLOBAL}',
  'let{DESTRUCTURED:d1,DEFAULTED=1}=process.env;',
  'function g(n=process.env){return n.ALIASED}',
  'function h(){let e=process.env;return e.LET_ALIASED}',
  'function k(x){return process.env[x]+"process.env.IN_A_STRING"}',
].join('');

test('envRows reads plain reads and the typed registry, code bytes only', () => {
  const r = envRows(carveOf({ 'helper.js': ENV_HELPER, 'env.js': ENV_REGISTRY, 'plain.js': ENV_PLAIN }));
  assert.deepEqual(r.broken, []);
  assert.deepEqual(r.rows, ['ALIASED', 'ANTHROPIC_API_KEY', 'BRACKETED', 'CLAUDE_CODE_FLAG', 'DEFAULTED', 'DESTRUCTURED',
    'DIRECT', 'GLOBAL', 'LET_ALIASED', 'LISTED', 'LISTED_TOO'].map((n) => `env:${n}`));
});

test('envRows reports BROKEN on a missing registry reader, or a schema it cannot name', () => {
  const noReader = envRows(carveOf({ 'helper.js': ENV_HELPER, 'plain.js': ENV_PLAIN }));
  assert.deepEqual(noReader.rows, []);
  assert.ok(noReader.broken.some((b) => b.includes('reader')), noReader.broken.join('\n'));
  const unnamed = envRows(carveOf({ 'helper.js': ENV_HELPER, 'env.js': `${ENV_REGISTRY}var lost=wrap(U.str());` }));
  assert.deepEqual(unnamed.rows, []);
  assert.ok(unnamed.broken.some((b) => b.includes('cannot name')), unnamed.broken.join('\n'));
});

// Each shape the first cut missed (review, fix round 1), one module each, so a regression names its shape:
// [source, the names it reads]. Every one of these failed on the first cut.
const ENV_SHAPES = {
  'opt.js': ['function a(){return process.env?.OPT_CHAIN+process?.env?.OPT_BOTH+globalThis.process?.env?.OPT_GLOBAL+process.env?.["OPT_BRACKET"]}',
    ['OPT_BOTH', 'OPT_BRACKET', 'OPT_CHAIN', 'OPT_GLOBAL']],
  'in.js': ['function b(){return"IN_DIRECT"in process.env}function c(){let e=process.env;return"IN_ALIAS"in e}', ['IN_ALIAS', 'IN_DIRECT']],
  'procdestr.js': ['var x=1,{env:l}=process;function d(){return"PROC_IN"in l||l.PROC_MEMBER}', ['PROC_IN', 'PROC_MEMBER']],
  'nullish.js': ['function f(e){let o=e?.env??process.env;return o.NULLISH_ALIAS}function g(e){return(e?.env||process.env).PAREN_OR}',
    ['NULLISH_ALIAS', 'PAREN_OR']],
  'wrap.js': ['function W(e){let n=process.env[e];return n}W("WRAPPED_A");W("WRAPPED_B");function RX(e){return W(e)}RX("CHAINED");'
    + 'var cO=(e)=>globalThis.process.env?.[e]?.trim();cO("ARROW_WRAPPED");export{cO as readEnv};'
    + 'function outer(){let rd=(k)=>process.env[k];return rd("SCOPED")}function other(rd){return rd("NOT_AN_ENV_READ")}',
  ['ARROW_WRAPPED', 'CHAINED', 'IMPORTED_WRAPPED', 'SCOPED', 'WRAPPED_A', 'WRAPPED_B'],
  { 'importer.js': 'import{readEnv as q}from"/$bunfs/root/wrap.js";var cO=1;q("IMPORTED_WRAPPED");' }],
  'const.js': ['var OJR="CONST_TOP";function i(){return process.env[OJR]}function j(){let n="CONST_LOCAL";return process.env[n]}'
    + 'var kk={A:"CONST_OBJ"};function z(){return process.env[kk.A]}'
    + 'var w=G((ta)=>{ta.Q=void 0;ta.Q="CONST_CJS";function y(){return process.env[ta.Q]}});',
  ['CONST_CJS', 'CONST_LOCAL', 'CONST_OBJ', 'CONST_TOP']],
  'nested.js': ['var B=G((B)=>{B.env=B.other=void 0;B.env={nodeEnables:"NESTED_CONST"};function r(){return process.env[B.env.nodeEnables]}});',
    ['NESTED_CONST']],
  'procmod.js': ['import Ks from"process";import*as Wl from"node:process";import{env as pe}from"process";'
    + 'var hr=Vt("process"),wt=Tn(Vt("process"));'
    + 'function a(){return Ks.env.MOD_DEFAULT+Wl.env?.MOD_STAR+hr.env["MOD_REQUIRE"]+wt.env.MOD_WRAPPED+pe.MOD_NAMED}',
  ['MOD_DEFAULT', 'MOD_NAMED', 'MOD_REQUIRE', 'MOD_STAR', 'MOD_WRAPPED']],
  'passed.js': ['function c(e){return Ie(e.PASSED_MEMBER)||"PASSED_IN"in e}function je(){return c(process.env)}'
    + 'function Zs(x,e){let{PASSED_DESTR:d}=e;return d}Zs(1,process.env);',
  ['PASSED_DESTR', 'PASSED_IN', 'PASSED_MEMBER']],
  'aws.js': ['var Kn="AWS_SELECTED",K={environmentVariableSelector:(e)=>e[Kn],configFileSelector:(e)=>e.not_env},'
    + 'L={environmentVariableSelector:(n)=>n.AWS_SELECTED_TOO};',
  ['AWS_SELECTED', 'AWS_SELECTED_TOO']],
  'lists.js': ['function a(){return["LIST_FILTER_A","LIST_FILTER_B"].filter((yn)=>process.env[yn]!==void 0)}'
    + 'var bm=Ks.platform==="win32"?["LIST_WIN"]:["LIST_POSIX"];function b(){for(let o of bm){let s=process.env[o]}}'
    + 'var dt={any:["LIST_SPREAD_ANY"],logs:["LIST_SPREAD_LOGS"]};function c(e){return[...dt.any,...dt[e]].some((o)=>process.env[o])}'
    + 'var ckt=[["claude-x","LIST_PAIR_X"],["claude-y","LIST_PAIR_Y"]];function d(){return ckt.flatMap(([,e])=>process.env[e]||[])}',
  ['LIST_FILTER_A', 'LIST_FILTER_B', 'LIST_PAIR_X', 'LIST_PAIR_Y', 'LIST_POSIX', 'LIST_SPREAD_ANY', 'LIST_SPREAD_LOGS', 'LIST_WIN']],
  'lookup.js': ['function ik(e,t){if(e[t])return e[t];let k=Object.keys(e).find((o)=>o.toUpperCase()===t);return k&&e[k]}ik(o,"LOOKUP_CASE");'
    + 'var kl=["LOOKUP_ENTRY_A","LOOKUP_ENTRY_B"],Me=(U)=>[...Object.entries(process.env)].filter(([n])=>n.toUpperCase()===U),St=kl.flatMap(Me);'
    + 'async function g(o){return await o.env.get("LOOKUP_HOST_GET")}',
  ['LOOKUP_CASE', 'LOOKUP_ENTRY_A', 'LOOKUP_ENTRY_B', 'LOOKUP_HOST_GET']],
};
const withRegistry = (mods) => carveOf({ 'helper.js': ENV_HELPER, 'env.js': ENV_REGISTRY, ...mods });
const REGISTRY_NAMES = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_FLAG', 'LISTED', 'LISTED_TOO'];

for (const [file, [src, own, more]] of Object.entries(ENV_SHAPES)) {
  test(`envRows reads the named reads of ${file.replace('.js', '')}`, () => {
    const r = envRows(withRegistry({ [file]: src, ...(more || {}) }));
    assert.deepEqual(r.broken, []);
    assert.deepEqual(r.rows, [...REGISTRY_NAMES, ...own].sort().map((n) => `env:${n}`));
  });
}

test('envRows counts every computed read it cannot name, and names none of them', () => {
  const r = envRows(withRegistry({
    'left.js': 'function k(list){return list.map((x)=>process.env[x])}function W2(e){return process.env[e]}W2(v);W2("NAMED_TOO");function W3(e){return process.env[e]}',
  }));
  assert.deepEqual(r.broken, []);
  assert.deepEqual(r.rows, [...REGISTRY_NAMES, 'NAMED_TOO'].sort().map((n) => `env:${n}`));
  assert.equal(r.excluded.length, 3, r.excluded.join('\n'));
  assert.ok(r.excluded.some((e) => e.includes('W2') && e.includes('v')), r.excluded.join('\n'));
  assert.ok(r.excluded.some((e) => e.includes('W3')), r.excluded.join('\n'));
});

test('envRows reports BROKEN when the schema helper is reached by a path it does not follow', () => {
  for (const [what, mod] of [
    ['a namespace import', 'import*as H from"/$bunfs/root/helper.js";var z=H.U.str();'],
    ['a re-export', 'export{U as V}from"/$bunfs/root/helper.js";'],
    ['a local re-export', 'import{U}from"/$bunfs/root/helper.js";export{U};'],
  ]) {
    const r = envRows(withRegistry({ 'other.js': mod }));
    assert.deepEqual(r.rows, [], what);
    assert.ok(r.broken.some((b) => b.includes('helper') && b.includes('other.js')), `${what}:\n${r.broken.join('\n')}`);
  }
});

const FLAGS = [
  'var F="--from-binding";',
  'function build(e){let s=e.x,o=new C().configureHelp(h());',
  'let P=o.name("claude").description("d").helpOption("-h, --help","Help").option("-p, --print","Print",()=>!0)',
  '.addOption(new O("--hidden <x>","h").hideHelp()).option("--bg, --background","Background");',
  '{let w=new O("--local <x>",void 0).choices(c);o.addOption(t()?w:w.hideHelp())}',
  'o.option(F,"from a binding"),P.action(async()=>{}).version("1.0","-v, --version","Version");',
  'let sub=o.command("mcp");sub.option("--not-root","a subcommand\'s");o.command("doctor").option("--chained-sub","too");',
  'return{program:o,rootCommand:P}}',
].join('');

test('flagRows reads the root program\'s option declarations', () => {
  const r = flagRows(carveOf({ 'main.js': FLAGS }));
  assert.deepEqual(r.broken, []);
  assert.deepEqual(r.rows, ['--background', '--from-binding', '--help', '--hidden', '--local', '--print', '--version'].map((f) => `flag:${f}`));
});

test('flagRows reports BROKEN on a missing anchor, or a flag it cannot spell', () => {
  const none = flagRows(carveOf({ 'main.js': FLAGS.replace('.name("claude")', '.name("cloud")') }));
  assert.deepEqual(none.rows, []);
  assert.ok(none.broken.some((b) => b.includes('.name("claude")')), none.broken.join('\n'));
  const dyn = flagRows(carveOf({ 'main.js': FLAGS.replace('o.option(F,', 'o.option(flagFor(),') }));
  assert.deepEqual(dyn.rows, []);
  assert.ok(dyn.broken.some((b) => b.includes('flagFor')), dyn.broken.join('\n'));
});

const SLASH = [
  'var a={type:"local-jsx",name:"status",description:"s"},A=a;',
  'var b={type:"local",name:"tasks",aliases:["bashes"]},B=b;',
  'function mk(e,o){return{type:"local-jsx",name:e,description:o}}var V=mk("vim","Editor");',
  'function moved(e){let o=[e.name].map((s)=>s);return{...e,type:"local"}}',
  'var G=null,H=__clodeReq0;',
  'var W={type:"prompt",name:"grouped"},X={type:"prompt",name:"closed"};',
  'function cfg(){return{grp:{open:()=>!0,whenOpen:[W],whenClosed:[X]}}}',
  'function flt(e){return e.filter((o)=>Boolean(o))}',
  'function sel(e){let o=cfg()[e];return flt(o.open()?o.whenOpen:o.whenClosed)}',
  'function tbl(){return[A,B,V,moved({name:"stickers"}),...G?[G]:[],...sel("grp"),...G&&q()?[G.m]:[],H.default]}',
  'function get(){let e=st();return e.builtinCommandTable??=tbl(),e.builtinCommandTable}',
].join('');
const SLASH_NS = 'var d={type:"local",name:"from-namespace"};export{d as default};';
const slashCarve = (main) => carveOf({ 'cmds.js': `import * as __clodeReq0 from "/$bunfs/root/ns.js";\n${main}`, 'ns.js': SLASH_NS });

test('slashRows reads the built-in command table, aliases folded', () => {
  const r = slashRows(slashCarve(SLASH));
  assert.deepEqual(r.broken, []);
  assert.deepEqual(r.rows, ['closed', 'from-namespace', 'grouped', 'status', 'stickers', 'tasks', 'vim'].map((n) => `slash:/${n}`));
});

test('slashRows reports BROKEN on a missing anchor, or a table element it cannot name', () => {
  const none = slashRows(slashCarve(SLASH.replace('builtinCommandTable??=tbl()', 'table??=tbl()')));
  assert.deepEqual(none.rows, []);
  assert.ok(none.broken.some((b) => b.includes('builtinCommandTable')), none.broken.join('\n'));
  const lost = slashRows(slashCarve(SLASH.replace('H.default]', 'H.default,mystery()]')));
  assert.deepEqual(lost.rows, []);
  assert.ok(lost.broken.some((b) => b.includes('mystery')), lost.broken.join('\n'));
  // a gated element that is not a command is not silently dropped
  const unnamed = slashRows(slashCarve(SLASH.replace('...G?[G]:[]', '...q()?[{type:"local"}]:[]')));
  assert.deepEqual(unnamed.rows, []);
  assert.ok(unnamed.broken.some((b) => b.includes('not a command')), unnamed.broken.join('\n'));
});

const NODE_MOD = 'import{readFileSync as r}from"fs";import*as p from"node:path";r(p.join("a","b"));process.cwd();var s="fs.notAnApi";';

test('nodeApiRows keeps the bundle\'s references that are members of Node\'s own surface', () => {
  const r = nodeApiRows(carveOf({ 'm.js': NODE_MOD }));
  assert.deepEqual(r.broken, []);
  assert.deepEqual(r.rows, ['node:fs.readFileSync', 'node:path.join', 'node:process.cwd']);
});

test('nodeApiRows reports BROKEN when Node cannot enumerate a module the carve binds, or none is bound', () => {
  const r = nodeApiRows(carveOf({ 'm.js': NODE_MOD }), { surfaceOf: (names) => Object.fromEntries(names.map((n) => [n, { ok: false, error: 'boom' }])) });
  assert.deepEqual(r.rows, []);
  assert.ok(r.broken.some((b) => b.includes('fs') && b.includes('boom')), r.broken.join('\n'));
  const none = nodeApiRows(carveOf({ 'm.js': 'var x=1;' }));
  assert.deepEqual(none.rows, []);
  assert.ok(none.broken.length > 0);
});

// The env family on the live carve, past non-empty: every named read the first cut missed (review, fix round 1)
// is a row, and the computed reads it cannot name are COUNTED, per carve platform. A new reader upstream adds, or a
// shape this scan stops reading, moves this number; it is never absorbed silently. When it moves, read
// r.excluded (every entry names its module and site), then re-pin.
// Upstream compiles its platform branches away, so each OS's carve has its own count (measured on all five first-ring
// carves: arch and libc change nothing).
const ENV_EXCLUDED_AT_PIN = { darwin: 189, linux: 188, win32: 188 };
test('env rows on the live carve: the named reads of every shape, and the computed reads counted', (t) => {
  const carve = liveCarve();
  if (carve === null) { t.skip('no CLODE_PROVIDER_BIN (point it at a real claude binary to run this)'); return; }
  const r = envRows(carve);
  assert.deepEqual(r.broken, []);
  for (const n of ['AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA', 'AWS_LAMBDA_MAX_CONCURRENCY', 'CI', 'CI_NAME', 'TEAMCITY_VERSION',
    'FORCE_HYPERLINK', 'OTEL_TRACES_SAMPLER', 'OTEL_SERVICE_NAME', 'OTEL_METRICS_INCLUDE_SESSION_ID', 'ANTHROPIC_WORK_ID', 'ANTHROPIC_LOG',
    'ANTHROPIC_WEBHOOK_SIGNING_KEY', 'CLAUDE_CODE_AGENT_VIEW_RELAUNCH', 'GOOGLE_API_CERTIFICATE_CONFIG',
    'LOGNAME', 'GOOGLE_SDK_NODE_LOGGING', 'AWS_SDK_UA_APP_ID', 'CLAUDE_CODE_ALTGR_AS_TEXT', 'VERTEX_REGION_CLAUDE_5_OPUS',
    'OTEL_EXPORTER_OTLP_LOGS_CLIENT_KEY', 'GOENV', 'PGPASSFILE']) {
    assert.ok(r.rows.includes(`env:${n}`), `env:${n} is not a row`);
  }
  assert.equal(r.excluded.length, ENV_EXCLUDED_AT_PIN[providerPlatformOf(process.env.CLODE_PROVIDER_BIN)], `computed env reads this scan cannot name:\n${r.excluded.join('\n')}`);
});

// The live carve: every family non-empty, holding the row every box must have. The counts are the
// golden's business (Task 6); here, only that the generator read the family at all.
for (const [family, gen, must] of [
  ['env', envRows, 'env:ANTHROPIC_API_KEY'],
  ['flag', flagRows, 'flag:--print'],
  ['slash', slashRows, 'slash:/status'],
  ['node', nodeApiRows, 'node:fs.readFileSync'],
]) {
  test(`${family} rows on the live carve hold ${must}`, (t) => {
    const carve = liveCarve();
    if (carve === null) { t.skip('no CLODE_PROVIDER_BIN (point it at a real claude binary to run this)'); return; }
    const r = gen(carve);
    assert.deepEqual(r.broken, []);
    assert.ok(r.rows.length > 0);
    assert.ok(r.rows.includes(must), `${must} is not among ${r.rows.length} ${family} rows`);
    for (const id of r.rows) assert.ok(id.startsWith(`${family}:`), id);
  });
}
