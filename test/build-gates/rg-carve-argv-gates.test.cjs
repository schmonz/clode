'use strict';
// rg-carve-argv-answered: every rg argv the PINNED carve builds is ANSWERED by quaude's rg, never refused.
//
// WHY (grep-native Task 10 fix round, review I-1). Task 10 refused `--max-depth` by name, believing no upstream
// tool passed it; 2.1.283 passes it in production (the orphaned-plugin-version listing whose answer becomes the
// Glob tool's `--glob !...` exclusions, rt's skill listing, the sandbox scan), and `--follow` (the FileIndex
// fallback outside a repo) had been refused all along. A refusal there is silent: upstream catches it and caches
// an empty list. rg-differential judges only the Grep and Glob tools' argv; this judges EVERY argv shape the
// carve builds, read BY STRUCTURE (scripts/lib/rg-probe.cjs carveRgArgvShapes): the RUNNERS (a function that
// destructures the bundle's `{rgPath,rgArgs,argv0}`, or takes the sandbox's `{command:"rg"}`, and any function
// handing its first parameter on to one: bD, NQ, dTo, jv, oX in 2.1.283) and every call of one with an array
// literal or an array variable (what `NAME.push(...)` adds before the call included); each `["--files"` array as
// a net; the Grep builder through grepArgv; the first-use probe; each again with the EAGAIN retry's `-j 1`. Each
// runs through runRg in a scratch tree. A finding: a shape quaude's rg refuses (parseRgRefusal), or one that
// exits other than 0 or 1. (Fix round 2, review N2: reading only `["--files"` arrays missed the environment
// scan eo(), `dTo(["-o","-H",...,"--no-messages",...,"--max-filesize",...,"-e",...])`, which quaude's rg refused.)
//
// FLOOR: the shapes the 2.1.283 carve gives (46 since Task 10b's fix round: the 44 below plus betaAgentToolset's grep,
// whose rg is found by a PATH scan of its own, `-n --no-heading -e PAT -- DIR`, and its -j 1 copy; 44, measured 2026-10-04: 9 runner calls (7 listings, eo()'s scan,
// the Grep tool's own builder), the Glob builder's array before its pushes, 11 Grep shapes from grepArgv, the
// version probe, and each again under -j 1). CONTROL: the 2.1.283 snippets verbatim plus one planted `["--files",
// "--frobnicate"]` array, through the same extraction and the same runRg: it must be named.
// The literal relative requires below are load-bearing for the production-gate population sweep
// (test/lib/guards-population.cjs).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const P = require('../../scripts/lib/rg-probe.cjs');
const rgn = require('../../libexec/rg-native.cjs');
const { providerBin } = require('../lib/provider-resolve.cjs');
const { decodeGraphRunner } = require('../../libexec/inspect-claude-bundle.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const EXTRACT = path.join(REPO, 'libexec', 'extract-claude-js.cjs');
// The chunk header as the extractor writes it, a FIXTURE: loaded through EXTRACT, not a require() literal, which
// guards-population would read as this guard controlling extract-claude-js (bun-ant-surface-gate.test.cjs, same).
const { moduleWithMeta } = require(EXTRACT);
const FLOOR = 46;

// VERBATIM from the 2.1.283 darwin-arm64 carve (decoded graph.json, 2026-10-04): each `["--files"` array with
// what follows it (the sandbox scan, the file count, the markdown loader, the orphaned versions, the Glob tool,
// the FileIndex fallback, rt), the first-use probe, and the runner's EAGAIN retry prefix.
const SNIPPETS_2_1_283 = [
  "{D=await jv([\"--files\",\"--hidden\",\"--max-depth\",String(r),...I,\"-g\",\"!**/node_modules/**\"],h,y,e)}catch(L){vt(`[Sandbox] ripgrep scan failed: ${L}`)}for(let L of D){let O=Fr.resolve(h,L),z=!1;for(let Y of[...b,\".git\"]){let X=Gm(Y),ee=O.split(Fr.sep),ie=ee.findIndex((Ee)=>Gm(Ee)===X);if(ie!==-1){if(Y===\".git\"){let Ee=ee.slice(0,ie+1).join(Fr",
  "null;{let b=[\"--files\",\"--hidden\"];n.forEach((S)=>{b.push(\"--glob\",`!${S}`)}),s=await NQ(b,e,r)}if(s===0)return 0;let g=Math.floor(Math.log10(s)),y=Math.pow(10,g);return Math.round(s/y)*y}catch(s){if(s?.name!==\"AbortError\")t(`countFilesRoundedRg failed: ${s}`,{level:\"error\"})}}function uTo(){let e=am();return{mode:e.mode,path:e.command,work",
  "s):await oX([\"--files\",\"--hidden\",\"--follow\",\"--no-ignore\",\"--glob\",\"*.md\"],e,s,{cwd:mjn(n)})}catch(w){if(Ct(w))return[];if(w instanceof cjn)return t(`loadMarkdownFilesFromDir: ripgrep timed out scanning ${e}`),[];throw w}return(await Promise.all(h.map(async(w)=>{try{let D=await LI({stat:y3,readFile:mmn},w,hW);if(D===null)return t(`loadMark",
  " g=await oX([\"--files\",\"--hidden\",\"--no-ignore\",\"--max-depth\",\"4\",\"--glob\",cL],s,new AbortController().signal,{cwd:mjn(n)});return r.orphanedVersionGlobExclusions=g.map((h)=>{let b=qPn(h);return`!**/${(Cbe(b)?Rbe(s,b):b).replaceAll(\"\\\\\",\"/\")}/**`}),r.orphanedVersionGlobExclusions}catch{return r.orphanedVersionGlobExclusions=[],r.orphanedVer",
  "||\"true\"),q=[\"--files\",\"--null\",\"--glob\",n,\"--sort=modified\",...F?[\"--no-ignore\"]:[],...W?[\"--hidden\"]:[]];for(let We of D)q.push(\"--iglob\",We);for(let We of await XX(b)){let He=QX(We,pjn(e));if(He===null)continue;q.push(\"--glob\",He)}let ge=null,ye,ve=!1;ye=await oX(q,e.target,g,{rawLines:!0,rejectOnInputError:!0,cwd:e.spawnCwd,beforeSpawn:",
  "ll,f;{let c=[\"--files\",\"--follow\",\"--hidden\",\"--glob\",\"!.git/\",\"--glob\",\"!.svn/\",\"--glob\",\"!.hg/\",\"--glob\",\"!.bzr/\",\"--glob\",\"!.jj/\",\"--glob\",\"!.sl/\"];if(!o)c.push(\"--no-ignore-vcs\");f=await oX(c,n,r)}let u=f.map((c)=>p.relative(n,c)),m=Date.now()-a;return t(`[FileIndex] ripgrep: ${u.length} files in ${m}ms`),i(\"tengu_file_suggestions_ripgr",
  " l=await oX([\"--files\",\"--hidden\",\"--max-depth\",String(o),\"-g\",\"!.git\",\"-g\",\"!node_modules\",...e.flatMap((i)=>[\"-g\",i])],n,AbortSignal.timeout(Ce));return hn(jr(l,n).filter((i)=>!s||s.test(i)),r)}catch{return[]}}function jr(e,n,r=\"darwin\"){let o=r===\"win32\"?\"\\\\\":\"/\",s=n.endsWith(o)?n:n+o;return e.map((l)=>l.startsWith(s)?l.slice(s.length):l",
  "g}}else n=await Ke(r.command,[...r.args,\"--version\"],{timeout:5000});let s=n.code===0&&!!n.stdout&&n.stdout.startsWith(\"ripgrep \");",
  "w);let I=h?[\"-j\",\"1\"]:[],D=[..",
  // the runners, by structure (fix round 2, review N2), and the environment scan eo()'s call of dTo
  "function bD(e,r,n,s,h=!1,g,y){let{rgPath:b,rgArgs:S,argv0:T}=Q4(),w=g??hc(r,b);om(e,r,w);let I=h?[\"-j\",\"1\"]:[],D=[...S,.", 
  "function NQ(e,r,n){let{rgPath:s,rgArgs:h,argv0:g}=Q4();return new Promise((y,b)=", 
  "function dTo(e,r,n,s){let{rgPath:h,rgArgs:g,argv0:y}=Q4();return new Promise((b,", 
  "async function jv(e,r,n,s={command:\"rg\"}){let{command:h,args:g=[],argv0:y}=s,b=A3(h,[...g,", 
  "async function oX(e,r,n,s){r/* ... */s?.beforeSpawn?.(),bD(e,r,n,(S,T,w)=>{b(S,T,w,!1)},!1,s?.cwd", 
  "let f=await dTo([\"-o\",\"-H\",\"--no-line-number\",\"--no-messages\",\"--no-heading\",\"--color=never\",\"--null\",\"--hidden\",\"-g\",\"!.git\",\"-g\",\"!node_modules\",...[\"*.toml\",\"*.yaml\",\"*.yml\",\"*.json\",\"*.cfg\"].flatMap((c)=>[\"-g\",c]),\"--max-filesize\",Xr,\"-e\",\"[a-z0-9.+-]?(s3|gs|az)://[a-z0-9][a-z0-9._-]*\"],e,i,(c)=>{for(let g of c){let u=g.indexOf(\"\\x00\");if(u<0)continue;let h=g.slice(0,u);for(let w of Te(g.slice(u+1),pn)){if(w.leng", 
];
const CARVE_2_1_283 = SNIPPETS_2_1_283.join(';');

// Each shape run through runRg, the matcher alone deciding (no ugrep needed), in a scratch tree with a file.
function answer(shapes) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rg-carve-argv-')));
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'needle\n');
    return shapes.map((s) => {
      const r = rgn.runRg(s.argv, { cwd: dir, spawnSync: cp.spawnSync, ugrep: () => null, matchFiles: rgn.matchFilesAlone, timeout: 60000 });
      return { where: s.where, argv: s.argv, status: r.status, refusal: rgn.parseRgRefusal(r.stderr), stderr: Buffer.from(r.stderr || '').toString('utf8') };
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function scan({ results, what }) {
  const findings = [];
  for (const r of results) {
    const argv = `rg ${r.argv.join(' ')}`;
    if (r.refusal) findings.push(`${r.where}: quaude's rg REFUSES ${argv} (${r.refusal.flag || 'argv'}: ${r.refusal.reason.slice(0, 160)}), which the bundle builds`);
    else if (r.status !== 0 && r.status !== 1) findings.push(`${r.where}: ${argv} exits ${r.status}: ${r.stderr.split('\n')[0].slice(0, 200)}`);
  }
  return { findings, examined: results.length, note: `${what}: ${results.length} argv shapes` };
}
// The pinned carve's text, read once for both guards below (extract-claude-js and the graph decode take seconds).
let carved = null;
function carveText() {
  if (carved) return carved;
  const bin = providerBin(process.env);
  if (!bin || !fs.existsSync(bin)) return (carved = { skip: 'no native provider (CLODE_PROVIDER_BIN or the pinned version) to read the carve of' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-carve-argv-gate-'));
  try {
    const cli = path.join(dir, 'cli.cjs');
    const ex = cp.spawnSync(process.execPath, [EXTRACT, bin, cli], { encoding: 'utf8' });
    if (ex.status !== 0) throw new Error(`extract-claude-js could not carve ${bin}: ${(ex.stderr || '').slice(0, 400)}`);
    const decoded = decodeGraphRunner(cli);
    return (carved = { text: decoded !== null ? decoded : fs.readFileSync(cli, 'latin1'), bin });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function readCarve() {
  const c = carveText();
  if (c.skip) return { skip: c.skip };
  return { results: answer(P.carveRgArgvShapes(c.text)), what: `the carve of ${c.bin}` };
}
const control = () => ({ results: answer(P.carveRgArgvShapes(`${CARVE_2_1_283};let z=await run(["--files","--frobnicate","--hidden"],e)`)),
  what: 'the 2.1.283 snippets plus a planted --frobnicate listing' });

guardTests(defineGuard({ name: 'rg-carve-argv-answered', floor: FLOOR, read: readCarve, scan, control }));

test('carveRgArgvShapes reads 2.1.283\'s runners and the argv they are called with, by structure', () => {
  assert.deepStrictEqual([...P.carveRunners(CARVE_2_1_283).keys()].sort(), ['NQ', 'bD', 'dTo', 'jv', 'oX']);
  const all = P.carveRgArgvShapes(CARVE_2_1_283);
  const listings = all.filter((s) => s.argv[0] === '--files').map((s) => JSON.stringify(s.argv)).sort();
  assert.deepStrictEqual(listings, [
    ['--files', '--hidden', '--max-depth', '4', '-g', '!**/node_modules/**', '.'],
    ['--files', '--hidden', '--glob', '!x', '.'],
    ['--files', '--hidden', '--follow', '--no-ignore', '--glob', '*.md', '.'],
    ['--files', '--hidden', '--no-ignore', '--max-depth', '4', '--glob', 'x*', '.'],
    ['--files', '--null', '--glob', 'x*', '--sort=modified', '--no-ignore', '--hidden', '--iglob', 'x*', '--glob', 'x*', '.'],
    ['--files', '--null', '--glob', 'x*', '--sort=modified', '--no-ignore', '--hidden', '--iglob', 'x*', '.'],
    ['--files', '--follow', '--hidden', '--glob', '!.git/', '--glob', '!.svn/', '--glob', '!.hg/', '--glob', '!.bzr/', '--glob', '!.jj/',
      '--glob', '!.sl/', '--no-ignore-vcs', '.'],
    ['--files', '--hidden', '--max-depth', '4', '-g', '!.git', '-g', '!node_modules', '-g', 'x*', '.'],
  ].map((a) => JSON.stringify(a)).sort());
  // the environment scan eo(), through dTo: the shape the first reading missed
  assert.ok(all.some((s) => JSON.stringify(s.argv) === JSON.stringify(['-o', '-H', '--no-line-number', '--no-messages', '--no-heading', '--color=never',
    '--null', '--hidden', '-g', '!.git', '-g', '!node_modules', '-g', 'x*', '--max-filesize', '4M', '-e', '[a-z0-9.+-]?(s3|gs|az)://[a-z0-9][a-z0-9._-]*', '.'])));
  assert.ok(all.some((s) => s.argv.length === 1 && s.argv[0] === '--version'), 'the first-use probe');
  assert.strictEqual(all.length, 42, 'the snippets\' shapes, each again under the EAGAIN retry\'s -j 1 (the carve adds the Grep tool\'s own call: 44)');
  assert.ok(all.some((s) => s.argv[0] === '-j' && s.argv[2] === '--files'));
});
test('the 2.1.283 shapes are all answered here (no provider needed)', () => {
  const r = scan({ results: answer(P.carveRgArgvShapes(CARVE_2_1_283)), what: 'snippets' });
  assert.deepStrictEqual(r.findings, []);
  assert.strictEqual(r.examined, 42);
});
test('the control names the planted refused listing, by its argv', () => {
  const r = scan(control());
  assert.strictEqual(r.findings.length, 2, r.findings.join('\n'));   // it, and it again under -j 1
  for (const f of r.findings) assert.match(f, /REFUSES rg (?:-j 1 )?--files --frobnicate --hidden \. \(--frobnicate: /);
});

// ---- rg-resolution-accounted (grep-native Task 10b Step 0, ruling G29 (3)) -------------------------------------------
// The net above finds a runner by its SHAPE, and its floor counts shapes: a NEW runner of another shape would be
// missed silently. This one accounts for every reference to the resolution (each `rgPath`, and each call of the
// accessor Q4 reads) and every call of a runner it found (scripts/lib/rg-probe.cjs rgResolutionReferences,
// rgRunnerCalls): a reference must sit in a runner's destructure or match a NAMED non-runner (RG_RESOLUTION_NON_RUNNERS,
// each with why it runs nothing); a call must be read as an argv shape, or forward the enclosing runner's own argv.
// A finding is anything else: classify it by hand (a runner the extraction must read, or a named non-runner).
// FLOOR: 2.1.283's 29 (measured 2026-10-04: 14 `rgPath` (3 runners' destructures, Q4, 2 target-form tests, 4 spawn-cwd
// calls, the sandbox's command, its 2 dependency checks, the snapshot's alias) + 4 accessor calls (Q4, the ENOENT
// advice, the status, the first-use probe) + 11 runner calls (9 shapes, oX's 2 forwards to bD)).
// CONTROL: the 2.1.283 snippets verbatim plus a planted reader of `Q4().rgPath` that spawns it, and a planted call of
// oX whose argv is computed: both must be named.
const RESOLUTION_FLOOR = 30;   // + betaAgentToolset's PATH scan for rg (Task 10b fix round, review M3b)
// VERBATIM from the 2.1.283 darwin-arm64 carve (decoded graph.json, 2026-10-04): every non-runner reference (the status,
// uTo, rides in the file-count snippet above).
const RESOLUTION_SNIPPETS_2_1_283 = [
  "function YE(e){if(e.code===\"ENOENT\"&&am().mode===\"system\"){let r=Error(SQ,{cause:e});return r.code=\"ENOENT\",r}return e}function Q4(){let e=am();return{rgPath:e.command,rgArgs:e.args,argv0:e.argv0}}var mf=20000000",
  "dPath},b=!jr.isAbsolute(Q4().rgPath),S=()=>{throw new s_e(`Refusing to search ${e}`)},T=async(I=e)=>{let D=hc(e,Q4().rgPath);if(b&&!Tp(e,D))S();let L;try{",
  "=D)throw h()},O=hc(D,Q4().rgPath),z;try{z=(await HE(D)).isDi",
  "ectory()&&jr.isAbsolute(Q4().rgPath))return{lexical:e,canonical:O,spawnCwd:L}",
  "y()){let ee=hc(O,Q4().rgPath);if(!Tp(O,ee))S();return{lexica",
  "ical:O,spawnCwd:hc(O,Q4().rgPath),target:L",
  "nu!==void 0&&{sigv4:nu}}:void 0,{rgPath:Bm,rgArgs:Lm,argv0:Pm}=Q4(),Um=hf().map((Q)=>Q?.sandbox?.ripgrep).find((Q)=>Q!==void 0)??{command:Bm,args:Lm,argv0:Pm},L",
  " r;let n=e.dependencyProbeGeneration,{rgPath:s,rgArgs:h}=Q4(),g=await Qt.checkDependenciesAsync({command:s,args:h}),y=mO(g);if(n===e.depende",
  "let e=gO();if(e)return e;let{rgPath:r,rgArgs:n}=Q4(),s=Qt.checkDependencies({command:r,args:n});return mO(s)}f",
  "function aAn(){let e=Q4();if(e.argv0)return{type:\"function\",snippet:dbe(\"rg\",e.argv0)};let n=qr([e.rgPath]),r=e.rgArgs.map((g)=>qr([g]));return{type:\"alias\",snippet:n}}",
  // hc itself (review M3a: the spawn-cwd class is pinned to it, found by its body)
  "function hc(e,r){let n=fg();if(n===null){if(!jr.isAbsolute(e)||!jr.isAbsolute(r))throw new Ok;return jr.parse(jr.resolve(e)).root}",
  "async function DQ(){let e=ko();if(e.status!==null)return;let r=am();try{let n;if(r.argv0){let h=Bun.spawn([r.command,\"--version\"],{argv0:r.argv0}),[g,y]=await Promise.all([h.stdout.text(),h.exited]);n={code:y,stdout:g}}else n=await Ke(r.command,[...r.args,\"--version\"],{timeout:5000});",
];
// VERBATIM (chunk-s6nd8vdm, betaAgentToolset20260401): rg found WITHOUT the resolution, by a PATH scan of its own (It), and
// the runner its answer is handed to (Et) (review M3b).
const PATH_SCAN_2_1_283 = [
  "run:async({pattern:t,path:e},i)=>{if(!t)throw new Rf(\"grep: pattern is required\");let n=u.resolve(r.workdir);if(e)n=await x(r,e);let a=await It();return a?Et(a,t,n,i?.signal):Ot(t,n,i?.signal)}})}function Et(r,t,e,i){return new Promise((n,a)=>{let s=W.spawn(r,[\"-n\",\"--no-heading\",\"-e\",t,\"--\",e],{...i?{signal:i}:{}}),o=\"\",c=\"\",l=!1;",
  "async function It(){let r=(process.env.PATH??\"\").split(u.delimiter);for(let t of r){let e=u.join(t,\"rg\");try{return await d.access(e,R.constants.X_OK),e}catch{}}return null}",
].join('');
const RESOLUTION_2_1_283 = [CARVE_2_1_283, ...RESOLUTION_SNIPPETS_2_1_283, PATH_SCAN_2_1_283].join(';');
function scanResolution({ refs, calls, what }) {
  const findings = [];
  for (const r of refs) if (!r.cls) findings.push(`@${r.at}: ${r.what} is read where no runner destructures it and no named non-runner matches: ${r.context}`);
  for (const c of calls) if (!c.kind) findings.push(`@${c.at}: ${c.local}(...) calls the runner ${c.runner} with an argv the extraction cannot read, and forwards no runner's own: ${c.context}`);
  return { findings, examined: refs.length + calls.length, note: `${what}: ${refs.length} references to the resolution, ${calls.length} runner calls` };
}
const resolutionOf = (text, what) => ({ refs: P.rgResolutionReferences(text), calls: P.rgRunnerCalls(text), what });
function readResolution() {
  const c = carveText();
  if (c.skip) return { skip: c.skip };
  return resolutionOf(c.text, `the carve of ${c.bin}`);
}
const PLANTS = 'function zQ(e,r){let c=Q4();return qE(c.rgPath,[...c.rgArgs,...e],{cwd:r})};async function pZ(e,r,n){return oX(Zq(e),r,n)}'
  // review M3a: a spawn handed Q4().rgPath in the spawn-cwd's own shape; M3b: a PATH scan whose answer reaches no readable spawn
  + ';function yQ(e){return qE(e,Q4().rgPath)};async function sZ(){for(let t of p){let e=u.join(t,"rg");if(await ok(e))return e}return null}';
const resolutionControl = () => resolutionOf(`${RESOLUTION_2_1_283};${PLANTS}`, 'the 2.1.283 snippets plus a planted rgPath reader and a planted computed-argv call');

guardTests(defineGuard({ name: 'rg-resolution-accounted', floor: RESOLUTION_FLOOR, read: readResolution, scan: scanResolution, control: resolutionControl }));

test('every reference to the resolution in 2.1.283\'s snippets is a runner\'s or named, and every runner call is a shape or a forward', () => {
  const refs = P.rgResolutionReferences(RESOLUTION_2_1_283), calls = P.rgRunnerCalls(RESOLUTION_2_1_283);
  const count = (xs, k) => xs.reduce((m, x) => { m[x[k]] = (m[x[k]] || 0) + 1; return m; }, {});
  assert.deepStrictEqual(count(refs, 'cls'), {
    'the ENOENT advice (YE)': 1, 'the resolution (Q4)': 2, 'the Grep target form (djn)': 2, 'the spawn cwd (hc)': 4,
    'the runner bD': 1, 'the runner NQ': 1, 'the runner dTo': 1, 'the sandbox\'s ripgrep command': 1, 'the sandbox\'s dependency check': 2,
    'the shell snapshot\'s rg (aAn)': 1, 'the status (uTo)': 1, 'the first-use probe (DQ)': 1,
    'the PATH scan in It, read through its runner Et': 1,
  });
  assert.deepStrictEqual(count(refs, 'what'), { rgPath: 14, 'am()': 4, 'a PATH scan for rg': 1 });
  assert.deepStrictEqual(calls.map((c) => `${c.runner}:${c.kind}`).sort(), [
    'NQ:shape', 'bD:forward (oX hands its argv on)', 'dTo:shape', 'jv:shape', 'oX:shape', 'oX:shape', 'oX:shape', 'oX:shape', 'oX:shape']);
  assert.deepStrictEqual(scanResolution(resolutionOf(RESOLUTION_2_1_283, 'snippets')).findings, []);
});
test('the resolution control names each plant: an rgPath reader, a computed-argv call, a spawn in hc\'s shape, a PATH scan', () => {
  const r = scanResolution(resolutionControl());
  assert.strictEqual(r.findings.length, 4, r.findings.join('\n'));
  assert.ok(r.findings.some((f) => /rgPath is read where no runner destructures it .*qE\(c\.rgPath/.test(f)), r.findings.join('\n'));
  assert.ok(r.findings.some((f) => /oX\(\.\.\.\) calls the runner oX with an argv the extraction cannot read.*oX\(Zq\(e\)/.test(f)), r.findings.join('\n'));
  assert.ok(r.findings.some((f) => /rgPath is read where no runner destructures it .*qE\(e,Q4\(\)\.rgPath\)/.test(f)), r.findings.join('\n'));
  assert.ok(r.findings.some((f) => /a PATH scan for rg is read where .*u\.join\(t,\\"rg\\"\)/.test(f)), r.findings.join('\n'));
});
test('betaAgentToolset\'s grep: rg found by its own PATH scan, its runner\'s argv read and answered', () => {
  const shapes = P.carveRgArgvShapes(PATH_SCAN_2_1_283).filter((x) => /PATH scan/.test(x.where));
  assert.deepStrictEqual(shapes.map((x) => x.argv), [['-n', '--no-heading', '-e', 'x', '--', '.']]);
  assert.deepStrictEqual(scan({ results: answer(shapes), what: 'betaAgentToolset' }).findings, []);
});
// THE CLASS, ON THE REAL CARVE, ON EVERY HOST (fix round 1 of CI 44443821699): only windows-latest reads a win32
// carve, so the pinned carve in hand, spelled the way a win32 carve spells its chunks (measured on the real 2.1.283
// win32-x64 decode: urls file:///B:/~BUN/root/x.js, imports from"B:/~BUN/root/x.js"), must account for the same
// references and runner calls as it does, each classified the same.
// WHAT IT DOES NOT PROVE. The rewrite is textual and blunt: it rewrites EVERY "/$bunfs/root" literal in the carve,
// not only the chunk headers and import specifiers, so a string that names that path for another reason is rewritten
// too and no longer reads as a real win32 carve would. It does not model Bun's build-time platform folding either: a
// win32 carve was built with process.platform/arch constant-folded to win32, so its code differs from this POSIX one
// in places no spelling change reaches. It checks the chunk-NAME class only; the windows-latest gates, reading a real
// win32 carve, remain the check for everything else.
test('the pinned carve spelled the win32 way (B:/~BUN/root/...) accounts for the same resolution', (t) => {
  const c = carveText();
  if (c.skip) { t.skip(c.skip); return; }
  if (!c.text.includes('file:///$bunfs/root/')) { t.skip('the carve is already a win32 one: rg-resolution-accounted itself reads it'); return; }
  const w = c.text.replaceAll('file:///$bunfs/root/', 'file:///B:/~BUN/root/').replaceAll('/$bunfs/root', 'B:/~BUN/root');
  assert.ok(w.includes('import.meta.url = "file:///B:/~BUN/root/') && w.includes('from"B:/~BUN/root/'), 'the win32 spelling took');
  const shape = (text) => {
    const r = resolutionOf(text, 'x');
    return { refs: r.refs.map((x) => [x.what, x.cls]), calls: r.calls.map((x) => [x.local, x.runner, x.kind]) };
  };
  const a = shape(c.text), b = shape(w);
  assert.ok(a.refs.length + a.calls.length >= RESOLUTION_FLOOR, `the POSIX carve examined ${a.refs.length + a.calls.length}`);
  assert.deepStrictEqual(b, a);
});
test('runner calls are scoped to the runner\'s chunk and the chunks importing it, by their local name', () => {
  const mark = (n) => `\nimport.meta.require = globalThis.__quaudeRequire; import.meta.url = "file:///$bunfs/root/chunk-${n}.js";\n`;
  const t = `${mark('a')}function bD(e,r,n){let{rgPath:b,rgArgs:S,argv0:T}=Q4();return 0}async function oX(e,r,n){return bD(e,r,n)}export{oX};`
    + `${mark('b')}import{oX as Lq}from"/$bunfs/root/chunk-a.js";let s=await Lq(["--files","--hidden"],e,r);let u=await Lq(mk(e),e,r)`
    + `${mark('c')}function oX(h){return yRt(h.path)}let w=oX(v)`;
  const calls = P.rgRunnerCalls(t);
  assert.deepStrictEqual(calls.map((c) => [c.local, c.kind]), [['bD', 'forward (oX hands its argv on)'], ['Lq', 'shape'], ['Lq', null]]);
  // A win32 carve names its chunks B:/~BUN/root/x.js, and its url is file:///B:/~BUN/root/x.js (the extractor's
  // own header): the chunk's name is read back from that url, or no import matches it and the importing chunk's
  // calls are never seen (CI 44443821699: windows-latest examined 23 of the pinned carve's 30).
  const w = [`\n${moduleWithMeta('B:/~BUN/root/chunk-a.js', '')}`, `\n${moduleWithMeta('B:/~BUN/root/chunk-b.js', '')}`, `\n${moduleWithMeta('B:/~BUN/root/chunk-c.js', '')}`];
  const tw = t.replace(mark('a'), w[0]).replace(mark('b'), w[1]).replace(mark('c'), w[2]).replace('from"/$bunfs/root/chunk-a.js"', 'from"B:/~BUN/root/chunk-a.js"');
  assert.ok(tw.includes('import.meta.url = "file:///B:/~BUN/root/chunk-b.js"') && tw.includes('from"B:/~BUN/root/chunk-a.js"'));
  assert.deepStrictEqual(P.rgRunnerCalls(tw).map((c) => [c.local, c.kind]), calls.map((c) => [c.local, c.kind]));
  // The SHAPES are scoped the same way (2.1.337: `ft` was the rg runner in one module and a git helper in another,
  // and its git call `ft(["--ignore-skip-worktree-entries"])` was read as an rg argv the shapes gate then refused).
  const git = `${t}${mark('d')}let bD=(e)=>Ge(["update-index",...e]),q=await bD(["--ignore-skip-worktree-entries"])`;
  const shapes = P.carveRgArgvShapes(git).map((x) => x.argv.join(' '));
  assert.ok(shapes.includes('--files --hidden .'), shapes.join('\n'));
  assert.ok(!shapes.some((a) => a.includes('skip-worktree')), shapes.join('\n'));
});

// 2.1.330's spellings, from its darwin-arm64 binary (heads verbatim; bodies cut to what the scan reads): each runner
// opens with an argument-less call (`iC();`) before it destructures the resolution; Windows-only branches ask
// whether the resolution is the embedded rg; the usage-error retry hands the runner its own argv with
// `--no-messages` (bound to `De`) first.
const SNIPPETS_2_1_330 = 'function nre(){let e=gsn();return{rgPath:e.command,rgArgs:e.args,argv0:e.argv0}}'
  + ';var De="--no-messages";function Be(e,n,r,o,c=!1,d,u,R,E=!1,l){iC();let{rgPath:h,rgArgs:v,argv0:p}=nre(),f=d}'
  + ';async function rre(e,n,r,o){let c=x()==="windows"&&gsn().mode==="embedded"&&b("tengu_toasty_robin",!0)!==!1;'
  + 'Be(e,n,r,o);return new Promise((d,u)=>{if(e[0]!==De){d(rre([De,...e],n,r,o));return}})}'
  + ';async function Ve(){if(x()==="windows"&&b("tengu_kind_barto",!0)!==!1&&gsn().mode==="embedded")return;'
  + 'let f=await rre(["--files","--hidden"],".",s)}';
test('2.1.330: a runner that opens with a call, the Windows embedded-mode tests and the --no-messages retry are all accounted', () => {
  assert.deepStrictEqual([...P.carveRunners(SNIPPETS_2_1_330).keys()].sort(), ['Be', 'rre']);
  const refs = P.rgResolutionReferences(SNIPPETS_2_1_330);
  assert.deepStrictEqual(refs.filter((r) => r.cls === null).map((r) => r.context), [], 'every reference classified');
  assert.deepStrictEqual(refs.map((r) => r.cls).sort(), ['the Windows embedded-mode tests (2.1.330)', 'the Windows embedded-mode tests (2.1.330)',
    'the resolution (Q4)', 'the resolution (Q4)', 'the runner Be']);
  const kinds = P.rgRunnerCalls(SNIPPETS_2_1_330).map((c) => `${c.local}:${c.kind}`).sort();
  assert.deepStrictEqual(kinds, ['Be:forward (rre hands its argv on)', 'rre:forward with --no-messages first (rre retries its argv)', 'rre:shape']);
  // a retry whose prepended name is not bound to a flag literal is NOT read as one
  const unbound = SNIPPETS_2_1_330.replace('var De="--no-messages";', '');
  assert.ok(P.rgRunnerCalls(unbound).some((c) => c.local === 'rre' && c.kind === null));
});

// 2.1.332's Glob tool (darwin-arm64, chunk __clode-scc-1, the call verbatim and its context cut to what the scan
// reads): a local arrow hands its parameter to the runner, and is called with the builder's array or that array with
// `--sort=modified` appended (unsorted first on Windows). rg-resolution-accounted named it a finding until the call
// was read as a forward through the wrapper, which requires every call of the wrapper to hand it a read argv.
const SNIPPET_2_1_332_GLOB = SNIPPETS_2_1_330
  + ';async function Gl(e,n,h,L,Y,Q,_e){let ie=["--files","--null","--glob",n,...Q?["--no-ignore"]:[],..._e?["--hidden"]:[]];'
  + 'for(let Et of Y)ie.push("--iglob",Et);let Se=(Et)=>rre(Et,e.target,h,{rawLines:!0}),Ce=[...ie,"--sort=modified"],Le=NNn(e);'
  + 'let Ze=await Se(Le?ie:Ce).then((Et)=>{if(!Le)return Et;return Le=!1,Se(Ce)})}';
test('2.1.332: a local wrapper of the runner is a forward only when every call of it hands it a read argv', () => {
  const kinds = P.rgRunnerCalls(SNIPPET_2_1_332_GLOB).filter((c) => c.context.includes('Se=')).map((c) => c.kind);
  assert.deepStrictEqual(kinds, ['forward through the local wrapper Se, every call of which hands it a read argv (2 call(s))']);
  // one call computed (not a bound array, a literal, or a conditional of two): the runner call is not accounted
  const computed = SNIPPET_2_1_332_GLOB.replace('Se(Ce)})', 'Se(mk(ie))})');
  assert.deepStrictEqual(P.rgRunnerCalls(computed).filter((c) => c.context.includes('Se=')).map((c) => c.kind), [null]);
  // a conditional with one side unbound: likewise
  const half = SNIPPET_2_1_332_GLOB.replace('Se(Le?ie:Ce)', 'Se(Le?ie:Zq)');
  assert.deepStrictEqual(P.rgRunnerCalls(half).filter((c) => c.context.includes('Se=')).map((c) => c.kind), [null]);
});
