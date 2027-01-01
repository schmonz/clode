'use strict';
// A GATE THAT DOES NOT RUN IN CI TURNS CI RED (observability plan Task 5; user doctrine 2026-10-05:
// "Job 0 is always to be able to observe our current state more accurately than yesterday").
//
// test/ci-gates.cjs is the manifest (which job must run which gate) and holds the three checks; this
// file registers them as guards:
//   ci-gate-placement  every suite run: the manifest agrees with the gate registry (loaded, not
//                      parsed: test/ci-gates.cjs's loadRegistry), the tree and the workflows.
//   skipped-everywhere the same job, over the same lists: every test that NO job ran is skipped for a reason
//                      test/skip-classes.cjs registers.
//   gates-ran-in-ci    CI's gates-ran-in-ci job only (CLODE_GATES_RAN=<dir of gates-ran-* artifacts>):
//                      every gate each job must run passed there, by name. A skip, a failure, a gate
//                      that never appeared, or a job that uploaded no gate list, is a finding.
// The last two skip everywhere else (they have nothing to read), and are themselves EXEMPT in the manifest:
// they are the aggregator job's own verdict.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
const G = require('../ci-gates.cjs');

const REPO = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
function trackedFiles() {
  const { execFileSync } = require('node:child_process');
  return new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' }).split('\0').filter(Boolean));
}
function workflowTexts(manifest) {
  const out = {};
  for (const p of new Set([...manifest.jobs.map((j) => j.workflow), manifest.aggregator.workflow, G.CI])) {
    try { out[p] = read(p); } catch { /* absent: checkPlacement names it */ }
  }
  return out;
}

// Every caller of tjs-legs.yml, in every workflow, with the legs it builds: computed by scripts/tjs-legs.mjs itself,
// exactly as tjs-legs.yml's plan step runs it (tier, only), so the overlap check reads the real partition.
function legCallers() {
  const { execFileSync } = require('node:child_process');
  const out = [];
  const dir = path.join(REPO, '.github', 'workflows');
  for (const f of fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)).sort()) {
    for (const c of G.legCallersIn(`.github/workflows/${f}`, fs.readFileSync(path.join(dir, f), 'utf8'))) {
      const legs = JSON.parse(execFileSync(process.execPath, [path.join(REPO, 'scripts', 'tjs-legs.mjs'), c.tier, c.only], { encoding: 'utf8' }));
      out.push({ ...c, legs: legs.map((l) => l.leg) });
    }
  }
  return out;
}

// ---- fixtures: a tiny world the controls and unit tests share ------------------------------------
const FX_CI = [
  'jobs:',
  '  oracle:',
  '    steps:',
  '      - run: node --test --test-reporter=./test/cell-reporter.mjs test/a.test.cjs test/shim/node-shim-*.test.cjs',
  '      - uses: actions/upload-artifact@v7.0.2',
  '        with: { name: gates-ran-oracle, overwrite: true }',
  '  gates-ran-in-ci:',
  '    needs: [test, oracle]',
  '    steps:',
  '      - uses: actions/download-artifact@v8.0.2',
  '        with: { pattern: gates-ran-* }',
  '      - env: { NEEDS: ${{ toJSON(needs) }} }',
  '        run: CLODE_GATES_RAN=x node --test test/ci/gates-ran-in-ci.test.cjs',
  '',
].join('\n');
const FX_SUITE = [
  'jobs:',
  '  suite:',
  '    strategy: { matrix: { include: [ { os: ubuntu-latest } ] } }',
  '    steps:',
  '      - run: npm test',
  '        env: { CLODE_GATES_REPORT: x }',
  '      - uses: actions/upload-artifact@v7.0.2',
  '        with: { name: gates-ran-test-${{ matrix.os }}, overwrite: true }',
  '',
].join('\n');
const fxManifest = (over = {}) => ({
  jobs: [
    { id: 'test-ubuntu-latest', workflow: 'suite.yml', job: 'suite', carries: ['os: ubuntu-latest'], suite: true },
    { id: 'oracle', workflow: G.CI, job: 'oracle' },
  ],
  placed: { b: { jobs: ['oracle'], why: 'needs an engine' } },
  exempt: {},
  files: {},
  // the oracle runs test/a.test.cjs, which its gates are judged by; the file itself is excused here so the unit rows
  // can judge FILES on their own terms
  unjudged: { 'test/a.test.cjs': { oracle: 'fixture: judged by its gates' } },
  aggregator: { workflow: G.CI, job: 'gates-ran-in-ci' },
  ...over,
});
const FX_REGISTRY = [{ name: 'a', file: 'test/a.test.cjs' }, { name: 'b', file: 'test/a.test.cjs' }];
const fxPlacement = (over = {}) => ({
  manifest: fxManifest(over.manifest),
  registry: over.registry || FX_REGISTRY,
  texts: { [G.CI]: FX_CI, 'suite.yml': FX_SUITE, ...(over.texts || {}) },
  files: new Set(['test/a.test.cjs', ...(over.files || [])]),
  legCallers: over.legCallers || [{ workflow: 'w.yml', job: 'fast', only: 'fast', legs: ['a'] }, { workflow: 'w.yml', job: 'slow', only: 'slow', legs: ['b'] },
    { workflow: 'r.yml', job: 'all', only: '', legs: ['a', 'b'] }],
});
const rec = (name, extra = {}) => ({ type: 'test:pass', file: '/home/runner/work/clode/clode/test/a.test.cjs', name, ...extra });
const fxRan = (over = {}) => ({
  manifest: fxManifest(over.manifest),
  registry: FX_REGISTRY,
  records: new Map(Object.entries({
    'test-ubuntu-latest': [rec('guard gate: a'), rec('guard gate: b', { skip: 'no engine' })],
    oracle: [rec('guard gate: b')],
    ...(over.records || {}),
  })),
});

// ---- the static guard ----------------------------------------------------------------------------
// Both manifests, ci.yml's and release.yml's, each against its own workflow; findings carry the manifest's name.
function scanPlacements(input) {
  if (!input.manifests) return G.checkPlacement(input);
  const findings = [];
  let examined = 0;
  const notes = [];
  for (const m of input.manifests) {
    const r = G.checkPlacement({ ...input, manifest: m, texts: workflowTexts(m) });
    findings.push(...r.findings.map((f) => `${m.name}: ${f}`));
    examined += r.examined;
    notes.push(`${m.name}: ${r.note}`);
  }
  return { findings, examined, note: notes.join('\n  ') };
}
guardTests(defineGuard({
  name: 'ci-gate-placement',
  // One per declared job, placement, exemption and gate file, over both manifests: measured 2026-11-19, ci.yml
  // 38 + 47 + 2 + 44 = 131 and release.yml 43 + 4 + 45 + 2 = 94, 225 in all. Fewer means a manifest lost entries
  // without anyone re-measuring what the jobs run.
  floor: 225,
  read: () => {
    const registry = G.loadRegistry();
    return { manifests: [G.MANIFEST, G.RELEASE_MANIFEST], registry, files: trackedFiles(), legCallers: legCallers() };
  },
  scan: scanPlacements,
  // A placement naming a gate nobody registered, and a suite row that uploads under the oracle's artifact name
  // (with overwrite, one list would silently replace the other).
  control: () => fxPlacement({ manifest: { placed: { b: { jobs: ['oracle'], why: 'x' }, gone: { jobs: ['oracle'], why: 'x' } } },
    texts: { 'suite.yml': FX_SUITE.replace('gates-ran-test-${{ matrix.os }}', 'gates-ran-oracle') } }),
}));

// ---- the runtime guard ---------------------------------------------------------------------------
function readRan() {
  const root = process.env.CLODE_GATES_RAN;
  if (!root) {
    return { skip: 'not the gates-ran-in-ci job (CLODE_GATES_RAN unset): that job downloads every CI job\'s gate list and runs this' };
  }
  if (!fs.existsSync(root)) throw new Error(`CLODE_GATES_RAN=${root} does not exist: the download found no gate list at all`);
  // NEEDS is ci.yml's `${{ toJSON(needs) }}`: each judged job's result, so a list missing because infra cancelled
  // the job is named UNOBSERVED rather than DARK. Unset (a local run), every finding is DARK.
  let needs = null;
  if (process.env.NEEDS) {
    try { needs = JSON.parse(process.env.NEEDS); } catch (e) { throw new Error(`NEEDS is not JSON (${e.message}): ${process.env.NEEDS.slice(0, 200)}`); }
  }
  // CLODE_GATES_MANIFEST: which workflow's jobs these lists come from (release.yml's gates-ran-in-release says
  // `release`); unset, ci.yml's.
  const manifest = G.MANIFESTS[process.env.CLODE_GATES_MANIFEST || 'ci'];
  if (!manifest) throw new Error(`CLODE_GATES_MANIFEST=${process.env.CLODE_GATES_MANIFEST} names no manifest (${Object.keys(G.MANIFESTS).join(', ')})`);
  return { manifest, records: G.readRecords(root, manifest.jobs), registry: G.loadRegistry(), needs };
}
guardTests(defineGuard({
  name: 'gates-ran-in-ci',
  floor: 1,
  read: readRan,
  scan: G.checkRan,
  // The failure this exists for: a gate placed in a job skipped there, and another job uploaded nothing.
  control: () => fxRan({ records: { oracle: [rec('guard gate: b', { skip: 'no engine' })] },
    manifest: { jobs: [...fxManifest().jobs, { id: 'silent', workflow: G.CI, job: 'oracle' }] } }),
}));

// Which tests NO job ran (test/skip-classes.cjs): each must be skipped for a registered reason, held to its date. The same
// CI step runs it (ci-gate-placement holds the step's name pattern to that); a job that left no list is UNOBSERVED.
const FX_CLASSES = [
  { name: 'no-engine', kind: 'gap', match: /^no engine$/, why: 'fixture gap', until: '2026-12-31' },
  { name: 'opt-in', kind: 'by-design', match: /^opt-in/, why: 'fixture opt-in', until: '2027-03-31' },
];
const fxSkips = (records) => ({ records: new Map(Object.entries(records)), classes: FX_CLASSES, today: '2026-12-07' });
// ci.yml's jobs only: release.yml's run a handful of files each, so every other test would read as skipped everywhere.
function readSkips() {
  const r = readRan();
  if ('skip' in r) return r;
  if (r.manifest !== G.MANIFEST) return { skip: `the ${r.manifest.name} manifest's jobs run a few files each; which tests no job ran is ci.yml's question` };
  return r;
}
guardTests(defineGuard({
  name: 'skipped-everywhere',
  floor: 1,
  read: readSkips,
  scan: G.checkSkippedEverywhere,
  // The failure this exists for: a test every job skips by a decision nobody re-checks (inspect.test.cjs's strict gate,
  // skipped by a constant from 2026-09-02 to 2026-12-06).
  control: () => fxSkips({ a: [rec('t', { skip: 'DEFERRED: 31 unreviewed Bun APIs' })], b: [rec('t', { skip: 'no engine' })] }),
}));

test('skipped-everywhere: a test one job ran is judged there; one no job ran needs a class for every job\'s reason', () => {
  const ranOnce = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { skip: 'whatever' })], b: [rec('t')] }));
  assert.deepStrictEqual(ranOnce.findings.filter((f) => f.startsWith('DARK')), []);
  const failed = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { skip: 'whatever' })], b: [{ ...rec('t'), type: 'test:fail' }] }));
  assert.deepStrictEqual(failed.findings.filter((f) => f.startsWith('DARK')), []);
  const classed = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { skip: 'no engine' })], b: [rec('t', { skip: 'opt-in: X=1' })] }));
  assert.deepStrictEqual(classed.findings, []);
  const one = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { skip: 'no engine' })], b: [rec('t', { skip: 'DEFERRED: later' }), rec('u', { skip: 'opt-in' })] }));
  assert.deepStrictEqual(one.findings.length, 1);
  assert.match(one.findings[0], /^DARK: test\/a\.test\.cjs: test "t" is skipped in every job that ran it \(a, b\), and b's reason matches no class/);
  // a todo is a skip; an empty reason is a reason like any other (it must be classed too)
  const todo = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { todo: '' })], b: [rec('x', { skip: 'no engine' }), rec('y', { skip: 'opt-in' })] }));
  assert.match(todo.findings.join('\n'), /test "t" .* matches no class in test\/skip-classes\.cjs: ""/);
});

test('skipped-everywhere: a "no runnable native" skip in a job that had one is NATIVE-MISSED; without one it is not', () => {
  const other = [rec('t'), rec('x', { skip: 'no engine' }), rec('y', { skip: 'opt-in' })];
  const missed = G.checkSkippedEverywhere(fxSkips({
    a: [rec('t', { skip: 'the provider /p/min does not run as rg here (a minimised carve)', nativeAt: '/n/claude' })], b: other }));
  assert.deepStrictEqual(missed.findings, ['NATIVE-MISSED: test/a.test.cjs: test "t" skipped in a ("the provider /p/min does not run as '
    + 'rg here (a minimised carve)") though a could run /n/claude: resolve it through test/lib/provider-resolve.cjs runnableNative']);
  // CONTROL: the job had no runnable native (the reporter stamped null), so the skip is true
  const honest = G.checkSkippedEverywhere(fxSkips({
    a: [rec('t', { skip: 'the provider /p/min does not run as rg here (a minimised carve)', nativeAt: null })], b: other }));
  assert.deepStrictEqual(honest.findings, []);
});

test('cell-reporter stamps a "no runnable native" skip with the native the job has, and no other record', async () => {
  const { default: reporter } = await import('../cell-reporter.mjs');
  const pr = require('../lib/provider-resolve.cjs');
  const ev = (skip) => ({ type: 'test:pass', data: { file: '/x/test/a.test.cjs', line: 1, name: skip || 'ran', nesting: 0, skip } });
  async function* src() { yield ev('the provider /p does not run as rg here'); yield ev('no engine'); yield ev(undefined); }
  const out = [];
  for await (const line of reporter(src())) out.push(JSON.parse(line));
  assert.deepStrictEqual(out.map((r) => 'nativeAt' in r), [true, false, false]);
  assert.strictEqual(out[0].nativeAt, pr.runnableNative() || null);
  // the reasons the stamp keys on are the ones the native-running tests give, read from their sources: a reworded
  // reason would slip past the stamp, so it fails here instead
  const fs = require('node:fs');
  const read = (f) => fs.readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  for (const [file, re] of [
    ['lib/provider-resolve.cjs', /`the provider \$\{[^}]+\} does not run as rg here/],
    ['shim/bun-shim-vm-context-global.test.cjs', /`the provider does not run here as native: /],
    ['lib/provider-resolve.cjs', /`the pinned provider \$\{[^}]+\} does not run here as native/],
    ['lib/provider-resolve.cjs', /`no provider binary resolved: /],
    ['ci/native-oracle.test.cjs', /'no native claude: the pinned provider does not run here as native/],
    ['build/provider-platform.test.cjs', /'no provider binary resolved \(set CLODE_CLAUDE_BIN\)'/],
  ]) {
    const m = re.exec(read(file));
    assert.ok(m, `${file} no longer gives its native-absent reason in the shape the stamp keys on`);
    assert.match(m[0].replace(/^[`']/, '').replace(/\$\{[^}]+\}/, '/p'), pr.NATIVE_ABSENT_SKIP, file);
  }
  // the tests that take no native from PATH (test/launcher/native-not-from-path.test.cjs) give runnableNativeSkip's reason
  for (const file of ['launcher/doctor-cli-parity.test.cjs', 'lib/live-frame-gate.cjs', 'fidelity/interactive-render-diff.test.cjs',
    'fidelity/interactive-resize-diff.test.cjs', 'shim/node-shim-buffer-isascii.test.cjs', 'shim/node-shim-tls-secure-context.test.cjs',
    'shim/node-shim-bun-version.test.cjs', 'shim/node-shim-intl.test.cjs']) {
    assert.match(read(file), /runnableNativeSkip\((?:env)?\)/, `${file} no longer gives runnableNativeSkip's native-absent reason`);
  }
});

test('skipped-everywhere: a skip with no reason is a finding in any job, even one another job runs', () => {
  // test/ci/ccache-ci.test.cjs's `skip: !HAVE_CCACHE` (until 2026-12-07): "# SKIP" and nothing else in the log.
  const r = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { skip: '' })], b: [rec('t'), rec('x', { skip: 'no engine' }), rec('y', { skip: 'opt-in' })] }));
  assert.deepStrictEqual(r.findings, ['REASONLESS: test/a.test.cjs: test "t" skipped in a with no reason: pass skip a string']);
  // CONTROL: the same skip with a reason is no finding
  const c = G.checkSkippedEverywhere(fxSkips({ a: [rec('t', { skip: 'no ccache' })], b: [rec('t'), rec('x', { skip: 'no engine' }), rec('y', { skip: 'opt-in' })] }));
  assert.deepStrictEqual(c.findings, []);
});

test('skipped-everywhere: a class past its date is a finding, and so is a class that matches nothing (its gap closed)', () => {
  const recs = { a: [rec('t', { skip: 'no engine' })] };
  const late = G.checkSkippedEverywhere({ ...fxSkips(recs), today: '2027-01-01' });
  assert.ok(late.findings.some((f) => f.startsWith('skip class no-engine (gap, 1 skip(s)) was due for review on 2026-12-31')), late.findings.join('\n'));
  assert.ok(late.findings.some((f) => f === 'skip class opt-in matches no test skipped everywhere: its gap is closed, delete it'), late.findings.join('\n'));
  // the same day is not late
  assert.ok(!G.checkSkippedEverywhere({ ...fxSkips(recs), today: '2026-12-31' }).findings.some((f) => /due for review/.test(f)));
});

// A JOB THAT WAS CANCELLED, OR NEVER GOT A RUNNER, IS NOT A JOB THAT SKIPPED (GitHub often has no Mac: ci 52069146320 has no
// macOS suite row at all). The lists that exist cannot say what the missing one would have: "skipped everywhere" would be false.
const fxUnseen = (records, results, over = {}) => ({ ...fxSkips(records), needs: results && Object.fromEntries(Object.entries(results).map(([k, result]) => [k, { result }])),
  manifest: { jobs: Object.keys(records).map((id) => ({ id, job: id })) }, ...over });
const CLASSED = [rec('x', { skip: 'no engine' }), rec('y', { skip: 'opt-in' })];

test('skipped-everywhere: a test skipped in every list there is, while a job left no list, is not judged, and says which job', () => {
  for (const [missing, result, said] of [[null, 'cancelled', 'cancelled'], [[], 'failure', 'failure'], [null, 'success', 'success'], [null, null, 'result unknown']]) {
    const r = G.checkSkippedEverywhere(fxUnseen({ a: [rec('t', { skip: 'ONLY darwin' }), ...CLASSED], mac: missing }, result && { a: 'success', mac: result }));
    assert.deepStrictEqual(r.findings, [`UNOBSERVED: cannot judge 1 test(s) skipped in every list there is, because mac (${said}, no gate list) may have run them: `
      + 'test/a.test.cjs: test "t". Re-run mac.']);
  }
  // CONTROL: the same records with the job there, and skipping it too, are the violation
  const seen = G.checkSkippedEverywhere(fxUnseen({ a: [rec('t', { skip: 'ONLY darwin' }), ...CLASSED], mac: [rec('t', { skip: 'ONLY darwin' })] }, { a: 'success', mac: 'success' }));
  assert.strictEqual(seen.findings.length, 2);
  assert.ok(seen.findings.every((f) => f.startsWith('DARK: test/a.test.cjs: test "t"')), seen.findings.join('\n'));
});

test('skipped-everywhere: a job that stopped part way is unobserved for what it did not reach, and judged on what it did', () => {
  const stopped = (own) => G.checkSkippedEverywhere(fxUnseen({ a: [rec('t', { skip: 'whatever' }), ...CLASSED], b: own }, { a: 'success', b: 'failure' })).findings;
  assert.match(stopped([rec('other')]).join('\n'), /^UNOBSERVED: cannot judge 1 test\(s\) .* because b \(failure, 1 test\(s\) reported\) may have run them/);
  // it reached t and skipped it, for a reason of its own (its engine is another matter: the next test)
  assert.ok(stopped([rec('t', { skip: 'whatever' })]).every((f) => f.startsWith('DARK')));
  // a job that SUCCEEDED ran all it runs: a test it never reported is one it does not have
  const done = G.checkSkippedEverywhere(fxUnseen({ a: [rec('t', { skip: 'whatever' }), ...CLASSED], b: [rec('other')] }, { a: 'success', b: 'success' }));
  assert.deepStrictEqual(done.findings.map((f) => f.slice(0, 5)), ['DARK:']);
});

// ci 52085926940: tjs-macos was cancelled, and node-shim-oracle-darwin ran on without an engine and reported 59 skips for
// want of one. It skipped them, but it would have run them: "skipped in every job" says nothing true about those tests.
test('skipped-everywhere: a skip for want of an engine, in a job whose engine leg did not succeed, is unobserved', () => {
  const jobs = [{ id: 'suite', job: 'suite', suite: true }, { id: 'oracle', job: 'oracle', engine: 'mac' }, { id: 'leg-mac', job: 'leg', leg: 'mac' }];
  const NEED = 'needs an engine and the pinned native (CLODE_TJS, CLODE_PROVIDER_BIN)';
  const run = (why, legRecs, legResult, oracle = 'failure') => G.checkSkippedEverywhere(fxUnseen(
    { suite: [rec('t', { skip: 'ONLY darwin' }), ...CLASSED], oracle: [rec('t', { skip: why }), rec('u')], 'leg-mac': legRecs },
    { test: 'success', oracle, leg: legResult }, { manifest: { jobs, files: { 'test/a.test.cjs': { jobs: ['oracle'] } } } })).findings;
  for (const oracle of ['failure', 'success']) {
    assert.deepStrictEqual(run(NEED, null, 'cancelled', oracle), ['UNOBSERVED: cannot judge 1 test(s) skipped in every list there is, because '
      + 'oracle (it had no engine: leg-mac cancelled, no gate list) may have run them: test/a.test.cjs: test "t". Re-run leg-mac, oracle.']);
  }
  // CONTROLS: the leg succeeded, so the job's missing engine is its own fault; or the skip is not for want of an engine
  assert.ok(run(NEED, [rec('h')], 'success').every((f) => f.startsWith('DARK')));
  assert.strictEqual(run(NEED, [rec('h')], 'success').length, 2);
  assert.ok(run('whatever', null, 'cancelled').every((f) => f.startsWith('DARK')));
});

// THE SKIP REASONS THE TREE GIVES FOR A MISSING ENGINE, read from test/'s own text, so that a new wording fails here and
// not in a run whose engine leg was cancelled. Only a string in a skip's own place is read (given to t.skip, to `skip:` or
// to SKIP), and only where the text beside it says why: right after a test of tjsPath(), or quoting another skip's reason.
// So an ordinary edit is not read, and a reason that comes by another road is not either: those are in the list below.
function engineAbsentReasons(files) {
  const PATH = String.raw`(?:[\w.]+\.|require\([^)]*\)\.)?tjsPath\(\)`;
  const AT = String.raw`(?:\bt\.skip\(|\bskip:|\bSKIP =)\s*`;
  const STR = String.raw`(?:'((?:[^'\\\n]|\\.)*)'|${'`'}((?:[^${'`'}\\]|\\.)*)${'`'})`;
  const shapes = [
    // const tjs = tjsPath(); if (!tjs) t.skip('...')   if (!tjsPath()) return { skip: '...' }
    String.raw`(?:\b(?<n>\w+)\s*=\s*${PATH};\s*if\s*\(!\k<n>\b|\bif\s*\(!${PATH})[^'"${'`'}{};]*\)\s*\{?\s*(?:return\s+)?\{?\s*${AT}${STR}`,
    // !tjsPath() ? { skip: '...' }   skip: a || (!tjsPath() ? '...' : false)   skip: tjsPath() ? false : '...'
    String.raw`!${PATH}\s*\?\s*\{\s*skip:\s*${STR}`,
    String.raw`\bskip:[^;{},\n]*?!${PATH}\s*\?\s*${STR}`,
    String.raw`\bskip:[^;{},\n!]*?\btjsPath\(\)\s*\?\s*false\s*:\s*${STR}`,
  ].map((r) => new RegExp(r, 'g'));
  const out = [];
  for (const [file, text] of files) {
    const src = text.replace(/^\s*\/\/.*$/gm, '');
    for (const re of shapes) for (const m of src.matchAll(re)) out.push({ file, reason: m.slice(-2).find((x) => x !== undefined).replace(/\\(.)/g, '$1') });
    // t.skip(`no quaude (${q.skip})`), tried with an engine's reason inside
    for (const m of src.matchAll(new RegExp(AT + STR, 'g'))) {
      if (/\$\{(?:\w+\.)?skip\}/.test(m[2] || '')) out.push({ file, reason: m[2].replace(/\$\{(?:\w+\.)?skip\}/g, 'no tjs engine (set CLODE_TJS)') });
    }
  }
  return out;
}
test('engineAbsentReasons reads a skip\'s reason and nothing else', () => {
  const read = (src) => engineAbsentReasons([['test/new.test.cjs', src]]).map((r) => r.reason);
  // the shapes, each with a wording NO_ENGINE_SKIP does not know
  for (const src of ["const e = tjsPath();\n  if (!e) { t.skip('a runtime'); return; }", "if (!tjsPath()) return { skip: 'a runtime' };", 'if (!helper.tjsPath()) { SKIP = `a runtime`; return; }',
    "if (!tjsPath() || !fs.existsSync(X)) {\n  t.skip('a runtime');", "const o = !tjsPath() ? { skip: 'a runtime' } : {};", "test('x', { skip: POSIX || (!tjsPath() ? 'a runtime' : false) }, f);",
    "const o = { skip: tjsPath() ? false : 'a runtime' };"]) {
    assert.deepStrictEqual(read(src), ['a runtime'], src);
    assert.doesNotMatch('a runtime', G.NO_ENGINE_SKIP);
  }
  // the re-review's ordinary snippets: none is a reason
  for (const src of ["for (const x of y) { if (!tjsPath()) continue; run('hello'); }", "if (!tjsPath()) process.exit(0); run('hello');", "const cmd = !tjsPath() ? 'node' : tjsPath();",
    "const e = tjsPath();\nuse(e);\nfunction f(t, e) { if (!e) t.skip('no entry'); }", 't.diagnostic(`quaude not driven here, ${q.skip}`);', 'assert.ok(q.path, `not built - ${q.skip}`);',
    "if (!tjsPath()) return;\nrun('hello');", "run({ skip: none, cmd: !tjsPath() ? 'node' : 'tjs' });"]) assert.deepStrictEqual(read(src), [], src);
  // and the one that is: a skip whose words before the quoted reason hide it from the pattern
  assert.deepStrictEqual(read('t.skip(`quaude is not built - ${q.skip}`);').map((r) => G.NO_ENGINE_SKIP.test(r)), [false]);
  assert.deepStrictEqual(read('t.skip(`no quaude (${q.skip})`);').map((r) => G.NO_ENGINE_SKIP.test(r)), [true]);
});
test('NO_ENGINE_SKIP is what the tests that need an engine say, read from the tree', () => {
  // these two files' own words
  const NOT_REASONS = ['test/ci-gates.cjs', 'test/ci/gates-ran-in-ci.test.cjs'];
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const tree = [...trackedFiles()].filter((f) => /^test\/.*\.cjs$/.test(f) && !NOT_REASONS.includes(f))
    .map((f) => [f, read(path.relative('test', f))]);
  const said = engineAbsentReasons(tree);
  assert.ok(said.length > 0, 'the scan reads nothing in the tree: the shapes above no longer look like it');
  assert.deepStrictEqual(said.filter((r) => !G.NO_ENGINE_SKIP.test(r.reason)), [], 'a missing engine said in words NO_ENGINE_SKIP (test/ci-gates.cjs) does not know');
  // the reasons that come by another road
  for (const [file, re] of [
    ['e2e/borrowed-login.test.cjs', /'(needs an engine and [^']+)'/],
    ['lib/built-binary.cjs', /skip: '(no tjs engine binary [^']+)'/],
    ['build/graph-runner.test.cjs', /'(no engine: neither [^']+)'/],
    ['../libexec/clode-extract.cjs', /'(need the engine\\'s own report[^']*)/],
    ['ci/guard-subcommands-gate.test.cjs', /'(no tjs engine [^']+)'/],
    ['build/inspect.test.cjs', /'(no tjs engine to stage [^']+)/],
    ['ci/oracle-binaries.test.cjs', /'(no tjs binary [^']+)'/],
    ['fidelity/rg-differential.test.cjs', /unavailable: `(no quaude built [^`]*\$\{q\.skip\}\))`/],
  ]) {
    const m = re.exec(read(file));
    assert.ok(m, `${file} no longer gives its engine-absent reason in the shape NO_ENGINE_SKIP keys on`);
    assert.match(m[1].replace(/\\'/g, "'").replace('${q.skip}', 'no tjs engine (set CLODE_TJS)'), G.NO_ENGINE_SKIP, file);
  }
  for (const other of ['CLODE_DEPSCAN_ENGINE is unset — no built engine to inspect', 'POSIX-only: a synthesized PATH — not a missing engine',
    'no tjsc: neither CLODE_TJSC nor a built tjsc', 'no vendor checkout at /x/tjs-vendor/txiki.js', 'no Windows leg builds on a stale (bootstrap) engine',
    'no template cache at /x — this oracle only runs on a box that has fetched engines']) assert.doesNotMatch(other, G.NO_ENGINE_SKIP);
});

test('every job that downloads an engine declares its leg, and the text agrees', () => {
  assert.strictEqual(G.JOBS.find((j) => j.id === 'node-shim-oracle-darwin').engine, 'darwin-arm64');
  assert.ok(G.JOBS.filter((j) => j.suite).every((j) => j.engine));
  const at = (engine, text) => {
    const m = fxPlacement({ manifest: {}, texts: { [G.CI]: FX_CI.replace('  gates-ran-in-ci:', () => `${text}  gates-ran-in-ci:`) } });
    m.manifest.jobs = m.manifest.jobs.map((j) => (j.id === 'oracle' && engine ? { ...j, engine } : j));
    return G.checkPlacement(m).findings.filter((f) => /engine/.test(f));
  };
  const dl = '      - uses: actions/download-artifact@v8.0.2\n        with:\n          name: tjs-mac   # bare engine\n';
  assert.deepStrictEqual(at('mac', dl), []);
  assert.deepStrictEqual(at(null, dl), ['job oracle downloads the engine of mac and declares no `engine`, so a skip for want of it would read as the job\'s own']);
  assert.deepStrictEqual(at('win', dl), ['job oracle declares the engine of win, but downloads mac']);
  assert.deepStrictEqual(at('mac', ''), ['job oracle declares the engine of mac, but downloads none']);
});

// needs.test is ONE result for the three rows ci.yml calls together: a red Ubuntu row made the finished Windows row
// "failure" too. The row's own list says it ran to its end (test/lib/run-end.cjs), and then its silence means something.
test('skipped-everywhere: a suite row whose list says it ran to its end is seen, whatever its neighbours did', () => {
  const END = { type: 'run:end' };
  const manifest = { jobs: [{ id: 'win', job: 'suite', suite: true }, { id: 'ubuntu', job: 'suite', suite: true }], files: {} };
  const run = (win, ubuntu) => G.checkSkippedEverywhere(fxUnseen({ win: [rec('t', { skip: 'whatever' }), ...CLASSED, ...win], ubuntu }, { test: 'failure' }, { manifest })).findings;
  assert.deepStrictEqual(run([END], [rec('other'), END]).map((f) => f.slice(0, 5)), ['DARK:']);
  assert.match(run([END], [rec('other')]).join('\n'), /^UNOBSERVED: .* because ubuntu \(failure, 1 test\(s\) reported\) may have run them.*Re-run ubuntu\.$/);
  assert.match(run([END], null).join('\n'), /^UNOBSERVED: .* because ubuntu \(failure, no gate list\)/);
});

// run:end says the runner ended, not that every file did: `node --test` reports a file whose process died under the FILE'S
// OWN NAME and goes on to its summary. What that file had left to say is unknown, whatever run:end or the result says.
const standIn = (file, type = 'test:fail') => ({ type, file: `/w/${file}`, name: file });
test('skipped-everywhere: a job is unseen for a file that died in it, and seen for every other', () => {
  const END = { type: 'run:end' };
  const manifest = { jobs: [{ id: 'win', job: 'suite', suite: true }, { id: 'ubuntu', job: 'suite', suite: true }], files: {} };
  const at = (file, name) => ({ ...rec(name, { skip: 'whatever' }), file: `/w/${file}` });
  const run = (ubuntu, { win = [], result = 'failure', registry } = {}) => G.checkSkippedEverywhere(fxUnseen(
    { win: [...CLASSED, at('test/b.test.cjs', 'b1'), at('test/b.test.cjs', 'b2'), at('test/c.test.cjs', 'c1'), at('test/c.test.cjs', 'c2'), ...win, END], ubuntu },
    { test: result }, { manifest, registry })).findings;
  const both = 'UNOBSERVED: cannot judge 4 test(s) skipped in every list there is, because ubuntu (2 file(s) ended there before reporting every test: test/b.test.cjs, test/c.test.cjs) may have run them: '
    + 'test/b.test.cjs: test "b1"; test/b.test.cjs: test "b2"; test/c.test.cjs: test "c1"; test/c.test.cjs: test "c2". Re-run ubuntu.';
  for (const result of ['failure', 'success']) {
    assert.deepStrictEqual(run([standIn('test/b.test.cjs'), standIn('test/c.test.cjs'), END], { result }), [both]);
  }
  // Windows' separators; and a file node calls passing though it reported nothing (it registered no test) is one too
  assert.deepStrictEqual(run([{ type: 'test:fail', file: 'D:\\a\\clode\\test\\b.test.cjs', name: 'test\\b.test.cjs' }, standIn('test/c.test.cjs', 'test:pass'), END]), [
    'EMPTY: test/c.test.cjs reported no test of its own in ubuntu, and node calls that a pass: it registered none there, or exited early. Register its tests, skipped with a reason', both]);
  // it died part way: judged on what it said, unknown for the rest
  const part = run([at('test/b.test.cjs', 'b1'), standIn('test/b.test.cjs'), at('test/c.test.cjs', 'c1'), at('test/c.test.cjs', 'c2'), END]);
  assert.strictEqual(part.filter((f) => f.startsWith('DARK')).length, 6, part.join('\n'));   // b1, c1, c2, in both jobs
  assert.match(part.filter((f) => !f.startsWith('DARK')).join('\n'), /^UNOBSERVED: cannot judge 1 test\(s\) .*test\/b\.test\.cjs: test "b2"\. Re-run ubuntu\.$/);
  // CONTROL: nothing died, so silence is absence
  assert.strictEqual(run([END]).length, 4);
  // a guard's record names test/guard.cjs: the registry says which file it is in
  const guard = { ...rec('guard gate: g', { skip: 'whatever' }), file: '/w/test/guard.cjs' };
  const g = (file) => run([standIn('test/b.test.cjs'), END], { win: [guard], registry: [{ name: 'g', file }] }).filter((f) => /guard gate: g/.test(f)).map((f) => f.split(':')[0]);
  assert.deepStrictEqual(g('test/b.test.cjs'), ['UNOBSERVED']);
  assert.deepStrictEqual(g('test/other.test.cjs'), ['DARK']);
});

test('skipped-everywhere: a file that passes having registered no test is a finding, in any job', () => {
  // no suite row, and nothing else wrong: node-shim-oracle's list with one such record changed no finding
  const run = (type) => G.checkSkippedEverywhere(fxUnseen({ a: [rec('t'), ...CLASSED], oracle: [rec('u'), ...(type ? [standIn('test/d.test.cjs', type)] : [])] }, { a: 'success', oracle: 'success' })).findings;
  assert.deepStrictEqual(run('test:pass').map((f) => f.slice(0, 63)), ['EMPTY: test/d.test.cjs reported no test of its own in oracle, a']);
  // CONTROLS: a failing one is already red in its job; and no such record, no finding
  assert.deepStrictEqual(run('test:fail'), []);
  assert.deepStrictEqual(run(null), []);
});

test('skipped-everywhere: a real file that kills itself, through the reporting test/run.mjs uses, is unseen there', (t) => {
  const { gatesReportArgs, writeRunEnd } = require('../lib/run-end.cjs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clode-dead-file-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'test'));
  const src = {
    'test/dead.test.cjs': "process.kill(process.pid, 'SIGKILL');",
    'test/part.test.cjs': "const { test } = require('node:test'); test('p1', { skip: 'whatever' }, () => {}); test('p2', () => new Promise((r) => { setTimeout(() => process.kill(process.pid, 'SIGKILL'), 500); })); test('p3', { skip: 'whatever' }, () => {});",
    'test/fine.test.cjs': "require('node:test').test('f1', { skip: 'whatever' }, () => {});",
  };
  for (const [f, text] of Object.entries(src)) fs.writeFileSync(path.join(root, f), text);
  const lists = path.join(root, 'lists');
  const report = path.join(lists, 'gates-ran-ubuntu');
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('NODE_TEST_')) delete env[k];   // a runner of its own, not this one's child
  delete env.NODE_OPTIONS;
  const res = require('node:child_process').spawnSync(process.execPath,
    ['--test', '--test-reporter', 'tap', '--test-reporter-destination', 'stdout', ...gatesReportArgs(report), ...Object.keys(src).map((f) => path.normalize(f))],
    { cwd: root, encoding: 'utf8', env, timeout: 60000 });
  writeRunEnd(report, res, /^# tests \d+/m.test(res.stdout));
  const jobs = [{ id: 'win', job: 'suite', suite: true }, { id: 'ubuntu', job: 'suite', suite: true }];
  const records = G.readRecords(lists, jobs);
  assert.ok(records.get('ubuntu').some((r) => r.type === 'run:end'), `the runner ended by itself: ${res.status} ${res.signal}\n${res.stderr}`);
  const at = (file, name) => ({ ...rec(name, { skip: 'whatever' }), file: `D:\\a\\clode\\clode\\${file.replace('/', '\\')}` });
  records.set('win', [at('test/dead.test.cjs', 'd1'), at('test/part.test.cjs', 'p3'), at('test/fine.test.cjs', 'f1'), { type: 'run:end' }]);
  const r = G.checkSkippedEverywhere({ records, manifest: { jobs, files: {} }, needs: { test: { result: 'failure' } }, classes: [], today: '2026-12-07' });
  const said = (w) => r.findings.filter((f) => f.startsWith(w)).join('\n');
  assert.match(said('UNOBSERVED'), /because ubuntu \(2 file\(s\) ended there before reporting every test: test\/dead\.test\.cjs, test\/part\.test\.cjs\) may have run them: .*test "d1"/);
  assert.match(said('UNOBSERVED'), /test "p3"/);
  assert.match(said('DARK'), /test "f1"/);
  assert.doesNotMatch(said('DARK'), /"d1"|"p3"/);
  assert.match(fs.readFileSync(path.join(path.dirname(__dirname), 'run.mjs'), 'utf8'), /const gatesReport = gatesReportArgs\(process\.env\.CLODE_GATES_REPORT\);/);
});

test('run-end: written when node --test ended by itself with a summary, and never else; test/run.mjs writes it', (t) => {
  const { writeRunEnd } = require('../lib/run-end.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clode-run-end-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const there = () => fs.readdirSync(dir).length;
  for (const [res, summary] of [[{ status: null, signal: 'SIGKILL' }, true], [{ status: 137, signal: null }, true], [{ status: 1, signal: null }, false]]) {
    writeRunEnd(dir, res, summary);
    assert.strictEqual(there(), 0, JSON.stringify(res));
  }
  writeRunEnd('', { status: 0, signal: null }, true);   // CLODE_GATES_REPORT unset
  writeRunEnd(dir, { status: 1, signal: null }, true);   // failing tests are an end too
  const [id] = ['gates-ran-row'];
  const root = path.join(dir, 'root');
  fs.mkdirSync(root);
  fs.renameSync(path.join(dir, 'run-end.jsonl'), path.join(root, 'run-end.jsonl'));
  fs.renameSync(root, path.join(dir, id));
  assert.deepStrictEqual(G.readRecords(dir, [{ id: 'row' }]).get('row'), [{ type: 'run:end' }]);
  assert.match(fs.readFileSync(path.join(path.dirname(__dirname), 'run.mjs'), 'utf8'), /writeRunEnd\(process\.env\.CLODE_GATES_REPORT, res, !!testsRan\)/);
});

test('skipped-everywhere: a missing job that does not run the file cannot have run the test: an engine leg hides nothing', () => {
  const recs = { suite: [rec('t', { skip: 'whatever' }), ...CLASSED], leg: null };
  const jobs = [{ id: 'suite', job: 'suite', suite: true }, { id: 'leg', job: 'leg' }];
  const by = (files) => G.checkSkippedEverywhere(fxUnseen(recs, { test: 'success', leg: 'cancelled' }, { manifest: { jobs, files } })).findings;
  assert.match(by({ 'test/other.test.cjs': { jobs: ['leg'] } }).join('\n'), /^DARK: test\/a\.test\.cjs: test "t"/);
  assert.match(by({ 'test/a.test.cjs': { jobs: ['leg'] } }).join('\n'), /^UNOBSERVED: .* because leg \(cancelled, no gate list\)/);
  // a guard's records name test/guard.cjs, whichever file defined it: any job may have run one
  const guard = { suite: [{ ...rec('guard gate: g', { skip: 'whatever' }), file: '/w/test/guard.cjs' }, ...CLASSED], leg: null };
  assert.match(G.checkSkippedEverywhere(fxUnseen(guard, { test: 'success', leg: 'cancelled' }, { manifest: { jobs, files: { 'test/other.test.cjs': { jobs: ['leg'] } } } }))
    .findings.join('\n'), /^UNOBSERVED: .* because leg \(cancelled, no gate list\).*test\/guard\.cjs: test "guard gate: g"/);
  // ...but an engine leg, which runs one file: only the guards placed in it
  const inLeg = (placed) => G.checkSkippedEverywhere(fxUnseen(guard, { test: 'success', leg: 'cancelled' },
    { manifest: { jobs: [jobs[0], { ...jobs[1], leg: 'x' }], placed, files: { 'test/other.test.cjs': { jobs: ['leg'] } } } })).findings.join('\n');
  assert.match(inLeg({}), /^DARK: test\/guard\.cjs: test "guard gate: g"/);
  assert.match(inLeg({ g: { jobs: ['leg'] } }), /^UNOBSERVED: .* because leg /);
  // a suite row runs every file there is
  const noRow = G.checkSkippedEverywhere(fxUnseen({ suite: null, leg: recs.suite }, { test: 'cancelled', leg: 'success' }, { manifest: { jobs, files: {} } })).findings;
  assert.match(noRow.join('\n'), /^UNOBSERVED: .* because suite \(cancelled, no gate list\)/);
});

test('skipped-everywhere: with a job unobserved, no class is called unused or overdue, and the note says so', () => {
  const recs = { a: [rec('t', { skip: 'no engine' })], mac: null };
  const r = G.checkSkippedEverywhere(fxUnseen(recs, { a: 'success', mac: 'cancelled' }, { today: '2027-01-01' }));
  assert.deepStrictEqual(r.findings, []);
  assert.match(r.note, /not observed: mac \(cancelled, no gate list\), so no skip class was judged/);
  // CONTROL: every job observed, the same date and records are two findings (opt-in unused, no-engine overdue)
  assert.strictEqual(G.checkSkippedEverywhere(fxUnseen({ a: recs.a }, { a: 'success' }, { today: '2027-01-01' })).findings.length, 2);
  // what a list does say stands: a skip with no reason is a finding whoever else is missing
  const bare = G.checkSkippedEverywhere(fxUnseen({ a: [rec('t', { skip: '' }), rec('t')], mac: null }, { a: 'success', mac: 'cancelled' }));
  assert.match(bare.findings.join('\n'), /^REASONLESS: /);
});

test('skipped-everywhere: every class is well formed, gaps are due before by-design decisions, and names are unique', () => {
  const { SKIP_CLASSES } = require('../skip-classes.cjs');
  assert.ok(SKIP_CLASSES.length > 0);
  assert.strictEqual(new Set(SKIP_CLASSES.map((c) => c.name)).size, SKIP_CLASSES.length);
  for (const c of SKIP_CLASSES) {
    assert.ok(['gap', 'by-design'].includes(c.kind), c.name);
    assert.ok(c.match instanceof RegExp, c.name);
    assert.match(c.until, /^\d{4}-\d{2}-\d{2}$/, c.name);
    assert.ok(typeof c.why === 'string' && c.why.length > 30, c.name);
    if (c.kind === 'gap') assert.ok(c.until <= '2027-01-31', `${c.name}: a gap is due within weeks, not months`);
  }
});

test('skip-classes: no class swallows a new skip that only looks like its own', () => {
  const { SKIP_CLASSES } = require('../skip-classes.cjs');
  const classOf = (r) => SKIP_CLASSES.filter((c) => c.match.test(r)).map((c) => c.name);
  for (const r of ['DEFERRED: 31 unreviewed Bun APIs', 'DEFERRED (BACKLOG.md, "something else"): x', 'POSIX sh', 'opt-in: set CLODE_SOMETHING_NEW=1',
    // tjs-reproducible-engine's, and the Ubuntu row has the checkout
    'no vendor checkout at /home/runner/.cache/clode/tjs-vendor/txiki.js — run `node scripts/build-tjs.cjs --source-only` once',
    'no tjs engine (CLODE_TJS)']) assert.deepStrictEqual(classOf(r), [], r);
  // what the sources say, each in one class
  const why = (f, re) => { const m = re.exec(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')); assert.ok(m, `${f}: ${re}`); return m[1]; };
  // CI runs this one (suite.yml sets the variable on the Ubuntu row), so a skip of it everywhere is a finding
  assert.deepStrictEqual(classOf(why('runtimes/tjs/build-tjs-cold-provision.test.cjs', /'(opt-in: set CLODE_BUNDLE_INPUTS_ONLINE=1[^']*)'/)), []);
  assert.deepStrictEqual(classOf(why('runtimes/node/naude-smoke.test.cjs', /'(opt-in only: set CLODE_NAUDE_SMOKE=1[^']*)'/)), ['naude-smoke-cost']);
  assert.deepStrictEqual(classOf(why('runtimes/blink/build-blink-script.test.cjs', /'(CLODE_OFFLINE=1: fetches ~4 MB from Alpine)'/)), ['musl-loader-download']);
});

// Only the Ubuntu row fetches a vendor checkout, so a gate that skips without one is DARK in every other row until it is
// PLACED there, and that showed only after a whole CI run (bundle-inputs-as-pinned, 2026-12-27). Asked of the gates
// themselves: which of them say so when the checkout is not there.
test('ci-gate-placement: a gate that needs the vendor checkout is placed where there is one', { timeout: 300000 }, (t) => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const none = fs.mkdtempSync(path.join(os.tmpdir(), 'no-vendor-'));
  t.after(() => fs.rmSync(none, { recursive: true, force: true }));
  const files = [...new Set(G.loadRegistry().map((g) => g.file))]
    .filter((f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8').includes('tjsVendorParentDir'));
  const env = { ...process.env, CLODE_TJS_VENDOR: none };
  delete env.NODE_TEST_CONTEXT;   // or the child reports to this run's runner instead of printing
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^guard gate: ', ...files.map((f) => path.join(__dirname, '../..', f))],
    { encoding: 'utf8', env, timeout: 240000, maxBuffer: 1 << 26 });
  const need = [...new Set([...r.stdout.matchAll(/^\s*ok \d+ - guard gate: (\S+) # SKIP .*no vendor checkout/gm)].map((m) => m[1]))].sort();
  assert.ok(need.includes('bundle-inputs-as-pinned'), `the gates did not answer:\n${r.stdout}${r.stderr}`);
  assert.deepStrictEqual(need.filter((g) => (G.PLACED[g] || { jobs: [] }).jobs.join() !== 'test-ubuntu-latest'), []);
});

test('gates-ran-in-ci: what each CI job ran, listed', (t) => {
  const inputs = readRan();
  if ('skip' in inputs) { t.skip(inputs.skip); return; }
  t.diagnostic(G.checkRan(inputs).note);
});

// ---- the checks, unit by unit --------------------------------------------------------------------
test('ci-gate-placement: the fixture world is clean', () => {
  const r = G.checkPlacement(fxPlacement());
  assert.deepStrictEqual(r.findings, []);
});

test('ci-gate-placement: each way the manifest can disagree with the tree is named', () => {
  const cases = [
    [{ manifest: { placed: { zz: { jobs: ['oracle'], why: 'x' } } } }, /PLACED names zz, which is not a registered gate/],
    [{ manifest: { placed: { b: { jobs: ['nowhere'], why: 'x' } } } }, /names job nowhere, which JOBS does not declare/],
    [{ manifest: { placed: { b: { jobs: ['oracle'], why: '' } } } }, /PLACED b gives no why/],
    [{ manifest: { exempt: { a: '' } } }, /EXEMPT a gives no reason/],
    [{ manifest: { exempt: { b: 'x' } } }, /b is both PLACED and EXEMPT/],
    [{ manifest: { files: { 'test/gone.test.cjs': { jobs: ['oracle'] } } } }, /FILES names test\/gone.test.cjs, which is not in the tree/],
    [{ manifest: { files: { 'test/c.test.cjs': { jobs: ['oracle'] } } }, files: ['test/c.test.cjs'] }, /FILES test\/c.test.cjs in oracle, which never runs it/],
    [{ registry: [...FX_REGISTRY, { name: 'b', file: 'test/z.test.cjs' }] }, /gate b is registered twice/],
    [{ registry: [{ name: 'a', file: 'test/a.test.cjs' }, { name: 'b', file: 'test/b.test.cjs' }] }, /PLACED b in oracle, which never runs test\/b.test.cjs/],
    [{ texts: { 'suite.yml': FX_SUITE.replace('CLODE_GATES_REPORT', 'X') } }, /test-ubuntu-latest .*never sets CLODE_GATES_REPORT/],
    [{ texts: { 'suite.yml': FX_SUITE.replace('os: ubuntu-latest', 'os: macos-latest') } }, /does not carry "os: ubuntu-latest"/],
    [{ texts: { [G.CI]: FX_CI.replace('needs: [test, oracle]', 'needs: [test]') } }, /the aggregator does not wait for oracle/],
    [{ texts: { [G.CI]: FX_CI.replace('  gates-ran-in-ci:', '  other:') } }, /the aggregator: .* has no job gates-ran-in-ci/],
    [{ texts: { [G.CI]: FX_CI.replace('NEEDS: ${{ toJSON(needs) }}', 'X: y') } }, /the aggregator never passes NEEDS/],
    [{ manifest: { aggregator: { workflow: G.CI, job: 'gates-ran-in-ci', guards: ['a', 'b'] } }, texts: { [G.CI]: FX_CI.replace('--test test/ci/gates', '--test --test-name-pattern=other --test-name-pattern=:.a test/ci/gates') } },
      /^the aggregator's --test-name-pattern \(other, :\.a\) never selects "guard gate: b", so that check runs in no job/],
    [{ texts: { [G.CI]: FX_CI.replace('gates-ran-oracle, overwrite: true', 'gates-ran-oracle') } }, /job oracle uploads gates-ran-oracle without overwrite: true/],
    [{ texts: { [G.CI]: FX_CI.replace("        with: { name: gates-ran-oracle, overwrite: true }", "        with:\n          name: gates-ran-oracle\n          overwrite: true\n          path: |\n            a\n            b") } },
      /job oracle uploads gates-ran-oracle from a multi-line path/],
    [{ texts: { 'suite.yml': FX_SUITE.replace('gates-ran-test-${{ matrix.os }}', 'gates-ran-oracle') } }, /artifact gates-ran-oracle is uploaded by suite.yml:suite and .*:oracle/],
    [{ legCallers: [{ workflow: 'w.yml', job: 'fast', only: 'fast', legs: ['a', 'b'] }, { workflow: 'w.yml', job: 'slow', only: 'slow', legs: ['b', 'c'] }] },
      /w.yml: jobs fast \(only: fast\) and slow \(only: slow\) both build b/],
    [{ manifest: { unjudged: {} } }, /job oracle runs test\/a\.test\.cjs, which FILES does not judge for it/],
    [{ texts: { [G.CI]: `${FX_CI}  stray:\n    steps:\n      - run: node --test test/a.test.cjs\n` } }, /ci.yml job stray runs gate file\(s\) test\/a.test.cjs but is not in JOBS/],
  ];
  for (const [over, re] of cases) {
    const r = G.checkPlacement(fxPlacement(over));
    assert.ok(r.findings.some((f) => re.test(f)), `${re} not among:\n${r.findings.join('\n')}`);
  }
});

test('ci-gate-placement: a glob in the job\'s text runs the files it matches, and only those', () => {
  assert.ok(G.names('node --test test/shim/node-shim-*.test.cjs', 'test/shim/node-shim-net.test.cjs'));
  assert.ok(!G.names('node --test test/shim/node-shim-*.test.cjs', 'test/node-shim/x.test.cjs'));
  assert.ok(!G.names('node --test test/shim/node-shim-*.test.cjs', 'test/shim/shim-surface.test.cjs'));
});

test('gates-ran-in-ci: the fixture world passes, and every declared gate counts', () => {
  const r = G.checkRan(fxRan({ records: { 'test-ubuntu-latest': [rec('guard gate: a'), rec('guard gate: b', { skip: 'no engine' })] } }));
  assert.deepStrictEqual(r.findings, []);
  assert.strictEqual(r.examined, 2);
});

test('gates-ran-in-ci: a test that skipped for want of the Node a naude embeds is a finding: no naude was judged there', () => {
  const { pinnedNode } = require('../lib/pinned-node-store.cjs');
  const { skip } = pinnedNode({ CLODE_STATE_ROOT: path.join(REPO, 'no-such-state'), CLODE_OFFLINE: '1' });
  const f = G.checkRan(fxRan({ records: { oracle: [rec('guard gate: b'), rec('naude paints', { skip }), rec('naude resizes', { skip })] } })).findings;
  assert.strictEqual(f.length, 1, f.join('\n'));
  assert.match(f[0], /DARK: oracle: no naude was built, so 2 test\(s\) that judge one skipped, test\/a\.test\.cjs: "naude paints" first/);
});

test('gates-ran-in-ci: each way a job can fail to run a gate is named', () => {
  const cases = [
    [{ records: { oracle: null } }, /oracle uploaded no gate list \(artifact gates-ran-oracle\)/],
    [{ records: { oracle: [] } }, /oracle uploaded no gate list/],
    [{ records: { oracle: [rec('guard gate: b', { skip: 'no engine' })] } }, /oracle: gate b skipped \(no engine\)/],
    [{ records: { oracle: [rec('guard gate: b', { type: 'test:fail' })] } }, /oracle: gate b failed/],
    [{ records: { oracle: [rec('guard gate: b'), rec('guard gate: b', { skip: 'second run' })] } }, /oracle: gate b skipped \(second run\)/],
    [{ records: { oracle: [rec('something else')] } }, /oracle: gate b never reported/],
    [{ records: { 'test-ubuntu-latest': [rec('guard gate: a', { skip: 'no x' })] } }, /test-ubuntu-latest: gate a skipped \(no x\).*places or exempts it/],
    // A gate only the records know (registered dynamically) still defaults to the suite.
    [{ records: { 'test-ubuntu-latest': [rec('guard gate: a'), rec('guard gate: dyn', { skip: 'y' })] } }, /test-ubuntu-latest: gate dyn skipped/],
    [{ manifest: { exempt: { a: 'measured: runs nowhere' } } }, /gate a is EXEMPT but passed in test-ubuntu-latest/],
  ];
  for (const [over, re] of cases) {
    const r = G.checkRan(fxRan(over));
    assert.ok(r.findings.some((f) => re.test(f)), `${re} not among:\n${r.findings.join('\n')}`);
  }
});

test('gates-ran-in-ci: what is ABSENT from a job that did not succeed is UNOBSERVED; a reported skip, or anything from a job that succeeded, is DARK; both stay red', () => {
  const missing = { records: { oracle: null } };
  const skipped = { records: { oracle: [rec('guard gate: b', { skip: 'no engine' })] } };
  const absent = { records: { oracle: [rec('other')] } };
  const rows = [
    // [case, needs, expected prefix]
    [missing, { oracle: { result: 'cancelled' } }, /^UNOBSERVED \(oracle concluded cancelled\): oracle uploaded no gate list/],
    [missing, { oracle: { result: 'skipped' } }, /^UNOBSERVED \(oracle concluded skipped\): oracle uploaded no gate list/],
    [missing, { oracle: { result: 'failure' } }, /^UNOBSERVED \(oracle concluded failure\): oracle uploaded no gate list/],
    [missing, { oracle: { result: 'success' } }, /^DARK: oracle uploaded no gate list/],
    [missing, null, /^DARK: oracle uploaded no gate list/],
    [skipped, { oracle: { result: 'success' } }, /^DARK: oracle: gate b skipped \(no engine\)/],
    [absent, { oracle: { result: 'success' } }, /^DARK: oracle: gate b never reported/],
    [absent, { oracle: { result: 'cancelled' } }, /^UNOBSERVED \(oracle concluded cancelled\): oracle: gate b never reported/],
    // A recorded skip means the gate was REACHED: DARK whatever the job concluded.
    [skipped, { oracle: { result: 'failure' } }, /^DARK: oracle: gate b skipped \(no engine\)/],
    [{ records: { oracle: [rec('guard gate: b', { type: 'test:fail' })] } }, { oracle: { result: 'failure' } }, /^DARK: oracle: gate b failed/],
  ];
  for (const [over, needs, re] of rows) {
    const r = G.checkRan({ ...fxRan(over), needs });
    assert.ok(r.findings.length > 0, `${re}: no finding, so it would be green`);
    assert.ok(r.findings.some((f) => re.test(f)), `${re} not among:\n${r.findings.join('\n')}`);
  }
  const r = G.checkRan({ ...fxRan({ records: { oracle: null, 'test-ubuntu-latest': [rec('guard gate: a', { skip: 'x' })] } }),
    needs: { oracle: { result: 'cancelled' }, test: { result: 'success' } } });
  assert.match(r.note, /\n  DARK: 1 finding\(s\)/);
  assert.match(r.note, /\n  UNOBSERVED: 1 finding\(s\)/);
});

test('cell-reporter attributes each result to the Node process running the tests', async () => {
  const { default: reporter } = await import('../cell-reporter.mjs');
  const rows = [];
  for await (const line of reporter([{ type: 'test:pass', data: { platform: 'fixture', arch: 'fixture' } }])) {
    const { platform, arch } = JSON.parse(line);
    rows.push([platform, arch]);
  }
  assert.deepStrictEqual(rows, [[process.platform, process.arch]]);
});

test('the BSD Blink jobs use the CI images, prebuilt Linux fixtures and only upload the guest lists', () => {
  const block = G.jobBlocks(read(G.CI)).get('bsd-x64-blink');
  assert.ok(block);
  assert.match(block, /^    needs: changes$/m);
  assert.match(block, /fail-fast: false/);
  assert.match(block, /node test\/lib\/build-guests\.cjs --loader /);
  assert.match(block, /uses: \.\/\.github\/actions\/guest/);
  assert.match(block, /arch: x86_64/);
  for (const platform of ['netbsd', 'openbsd']) {
    const leg = require('../../scripts/tjs-legs.mjs').legsFor('ci').find((l) => l.leg === `${platform}-amd64`);
    assert.ok(block.includes(`- platform: ${platform}\n            version: '${leg['guest-version']}'`));
  }
  assert.match(block, /assert\.equal\(guestArch, 'x64'\)/);
  assert.match(block, /assert\.equal\(guestPlatform, /);
  assert.strictEqual(block.match(/sh scripts\/build-blink\.sh/g)?.length, 2);
  assert.ok(block.includes('BLINK_DONTNEED_KEEPS=1 sh scripts/build-blink.sh "$BLINK_BUILT_DONTNEED_KEEPS"'));
  assert.match(block, /name: gates-ran-\$\{\{ matrix.platform \}\}-x64-blink/);
  assert.match(block, /path: build\/bsd-gates\/\*\.jsonl/);
  assert.strictEqual(block.match(/actions\/upload-artifact@/g)?.length, 1);
  assert.doesNotMatch(block, /actions\/cache@/);
});

test('both BSDs must run the native tools under Blink and OpenBSD must also observe real fstat', () => {
  const net = 'netbsd-x64-blink', open = 'openbsd-x64-blink';
  const jobs = G.JOBS.filter((j) => [net, open].includes(j.id));
  const manifest = { ...G.MANIFEST, jobs, placed: {}, exempt: {} };
  const blink = 'test/runtimes/blink/blink-build.test.cjs', launch = 'test/launcher/clode-launch.test.cjs';
  const host = 'patch 0022: host tools run natively (NetBSD x64, OpenBSD x64)';
  const real = 'runningProcs with the real ps and fstat sees a copy of sleep started as ./name and by bare name';
  const prune = 'prune-unpack-cache: an old baude run by ./name, bare name or symlink keeps its file and payload (real scan)';
  const direct = 'patches 0036, 0038: direct memory maps, faults and execs as Linux does';
  const forced = 'patches 0037, 0039: the forced DONTNEED path restores private pages';
  const blinkRows = ['blink-builds-and-runs', host, forced, direct].map((name) => rec(name, { file: blink }));
  const launchRows = [real, prune].map((name) => rec(name, { file: launch }));
  const on = (platform, rows) => rows.map((r) => ({ ...r, platform, arch: 'x64' }));
  const linux = ['linux-x64-blink', on('linux', [...blinkRows, ...launchRows])];
  const good = new Map([linux, [net, on('netbsd', blinkRows.map((r) => r.name === direct ? { ...r, skip: 'fixed map unavailable' } : r))], [open, on('openbsd', [...blinkRows, ...launchRows])]]);
  const judge = (records, result = 'success') => G.checkRan({ manifest, records,
    needs: { 'bsd-x64-blink': { result } } }).findings;
  const onlyLinux = judge(new Map([linux]));
  for (const id of [net, open]) assert.ok(onlyLinux.some((f) => f.includes(id + ' uploaded no gate list')), id);
  assert.deepStrictEqual(judge(good), []);
  // Also hold both default builds to the suite's other registrations, independent
  // of the critical names above. Linux alone runs patch 0003.
  const suite = G.JOBS.find((j) => j.id === 'test-ubuntu-latest');
  const inventory = new Map(good).set(suite.id, [
    rec('patch 0043: the guest sees denormals though the host process started with them flushed to zero', { file: blink }),
    rec('eventfd2-works', { file: blink }),
    rec('patch 0003: a shared mapping larger than vm.max_map_count pages works under -m', { file: blink }),
    rec('runningProcs on OpenBSD: a failing fstat fails the prune closed', { file: launch }),
  ]);
  const missing = G.checkRan({ manifest: { ...manifest, jobs: [...jobs, suite] }, records: inventory }).findings;
  assert.strictEqual(missing.length, 3);
  for (const id of [net, open]) assert.ok(missing.some((f) => f.includes(id) && f.includes('eventfd2-works')));
  assert.ok(missing.some((f) => f.includes(open) && f.includes('a failing fstat')));
  const classes = require('../skip-classes.cjs').SKIP_CLASSES.filter((c) => c.name === 'bsd-host-only');
  const gaps = (records, today = '2027-01-31') => G.checkSkippedEverywhere({ manifest, records, classes, today }).findings;
  assert.deepStrictEqual(gaps(good), []);
  assert.match(gaps(good, '2027-02-01').join('\n'), /bsd-host-only/);
  for (const id of [net, open]) {
    const rows = good.get(id);
    const replace = (rs) => new Map(good).set(id, rs);
    assert.match(judge(replace(null), 'failure').join('\n'), /^UNOBSERVED .*uploaded no gate list/);
    for (const row of rows) {
      const others = rows.filter((r) => r !== row);
      assert.ok(judge(replace(others)).some((f) => f.includes(row.name)), row.name);
      if (id === net && row.name === direct) continue;
      for (const change of [{ platform: 'linux' }, { platform: id === open ? 'netbsd' : 'openbsd' },
        { arch: 'arm64' }, { platform: undefined, arch: undefined }, { skip: 'wrong host' },
        { type: 'test:fail' }, { type: 'test:start' }, { todo: '' }]) {
        const bad = replace([...others, { ...row, ...change }]);
        assert.ok(judge(bad).some((f) => f.startsWith('DARK:') && f.includes(id) && f.includes(row.name)), JSON.stringify(change));
        assert.match(gaps(bad).join('\n'), /bsd-host-only/);
      }
    }
  }
});

test('the Linux translator job must use the current engine and report every lift test', () => {
  const id = 'linux-x64-lift';
  const suite = G.JOBS.find((j) => j.id === 'test-ubuntu-latest');
  const job = G.JOBS.find((j) => j.id === id);
  assert.strictEqual(job.engine, 'linux-x64-musl');
  const manifest = { ...G.MANIFEST, jobs: [suite, job], placed: {}, exempt: {} };
  const rows = ['map', 'tool', 'checkout'].map((name) => rec(name, { file: `test/runtimes/blink/lift-${name}.test.cjs` }));
  const judge = (actual) => G.checkRan({ manifest, records: new Map([[suite.id, rows], [id, actual]]) }).findings;
  assert.deepStrictEqual(judge(rows), []);
  for (const row of rows) {
    const others = rows.filter((r) => r !== row);
    assert.ok(judge(others).some((f) => f.includes(row.file)));
    assert.ok(judge([...others, { ...row, skip: 'missing tool' }]).some((f) => f.includes(row.file)));
  }
});

test('the online Linux job must report each Blink, unpack and loader test by name', () => {
  const id = 'linux-x64-blink';
  const job = G.JOBS.find((j) => j.id === id);
  assert.ok(job);
  const suite = G.JOBS.find((j) => j.id === 'test-ubuntu-latest');
  const manifest = { ...G.MANIFEST, jobs: [suite, job], placed: {}, exempt: {} };
  const bsd = rec('patch 0022: host tools run natively (NetBSD x64, OpenBSD x64)', {
    file: 'test/runtimes/blink/blink-build.test.cjs', skip: 'NetBSD x64 and OpenBSD x64 only',
  });
  const online = [
    rec('blink-builds-and-runs', { file: bsd.file }),
    rec('baude-soak-p-hello', { file: 'test/runtimes/blink/baude-soak.online.test.cjs' }),
    rec('argv0-relative', { file: 'test/runtimes/blink/baude-unpack.test.cjs' }),
    rec('creates-land-on-host', { file: 'test/runtimes/blink/baude-unpack.test.cjs' }),
    rec('blink -m runs machine-code Claude Code: --version and --help', { file: 'test/runtimes/blink/blink-claude.online.test.cjs' }),
    rec('baude-runs-claude', { file: 'test/runtimes/blink/blink-claude.online.test.cjs' }),
    rec('baude-state-on-host', { file: 'test/runtimes/blink/blink-claude.online.test.cjs' }),
    rec('the real PIN: every fallback musl-loader source yields the pinned loader', { file: 'test/runtimes/blink/build-blink-script.test.cjs' }),
  ];
  const offline = online.map((r) => ({ ...r, skip: r.file === 'test/runtimes/blink/build-blink-script.test.cjs'
    ? 'CLODE_OFFLINE=1: fetches ~4 MB from Alpine' : 'CLODE_OFFLINE=1 — the build fetches Blink and the musl apk;' }));
  const input = (rows, result = 'success') => ({ manifest, records: new Map([[suite.id, offline], [id, rows]]),
    needs: { [id]: { result } } });
  const good = [...online, bsd];
  const judge = (...args) => G.checkRan(input(...args)).findings;
  assert.deepStrictEqual(judge(good), []);
  for (const result of ['skipped', 'cancelled', 'failure']) {
    assert.match(judge(null, result).join('\n'), /^UNOBSERVED .*linux-x64-blink uploaded no gate list.*5 gate file/);
  }
  assert.match(judge(null).join('\n'), /^DARK: linux-x64-blink uploaded no gate list/);
  for (const row of online) {
    const others = good.filter((r) => r !== row);
    assert.ok(judge(others).some((f) => f.includes(row.file)), row.name);
    for (const change of [{ skip: bsd.skip }, { type: 'test:fail' }]) {
      const findings = judge([...others, { ...row, ...change }], 'failure');
      assert.ok(findings.some((f) => f.startsWith('DARK:') && f.includes(row.name)), row.name);
    }
  }
  // A passing neighbour in the same file cannot replace the real guest, even if the
  // guest row disappeared from the entire tree, including the offline suite.
  const guest = online.find((r) => r.name.startsWith('blink -m '));
  const withoutGuest = input(good.filter((r) => r !== guest));
  withoutGuest.records.set(suite.id, offline.filter((r) => r.name !== guest.name));
  assert.match(G.checkRan(withoutGuest).findings.join('\n'), /blink -m .* never reported/);
  // A first complete report closes these gaps in that run. Keep the original review deadline.
  const classes = require('../skip-classes.cjs').SKIP_CLASSES.filter((c) => ['baude-has-no-ci-job', 'musl-loader-download'].includes(c.name));
  const gaps = (today, rows) => G.checkSkippedEverywhere({ ...input(rows), classes, today }).findings;
  assert.deepStrictEqual(gaps('2027-01-31', online), []);
  assert.match(gaps('2027-01-31', online.map((r) => r === guest ? { ...r, type: 'test:fail' } : r)).join('\n'), /baude-has-no-ci-job/);
  assert.strictEqual(gaps('2027-02-01', online).length, 2);
});

test('F3 requires the real menu comparison even if its controls ran and a Darwin login test skipped', () => {
  const id = 'linux-x64-pty', file = 'test/fidelity/stale-frames.pty.test.cjs';
  const live = rec('F3 erases the slash menu on Esc like native, including after filtering', { file });
  const control = rec('F3 accepts a settled menu that closes cleanly twice', { file });
  assert.ok(G.FILES[file], file);
  const manifest = { ...G.MANIFEST, jobs: G.JOBS.filter(j => j.id === id), placed: {}, exempt: {},
    files: { [file]: G.FILES[file] } };
  const classes = require('../skip-classes.cjs').SKIP_CLASSES.filter(c => c.name === 'doctor-screen-gone');
  const input = rows => ({ manifest, records: new Map([[id, rows]]), classes, today: '2027-01-31' });
  const good = input([control, live]);
  assert.deepStrictEqual(G.checkRan(good).findings, []);
  assert.deepStrictEqual(G.checkSkippedEverywhere(good).findings, []);
  assert.match(G.checkSkippedEverywhere({ ...good, today: '2027-02-01' }).findings.join('\n'), /doctor-screen-gone/);
  for (const change of [null, { skip: 'no PTY' }, { type: 'test:fail' }]) {
    const bad = input(change ? [control, { ...live, ...change }] : [control]);
    assert.ok(G.checkRan(bad).findings.some(f => f.includes(live.name)));
    assert.match(G.checkSkippedEverywhere(bad).findings.join('\n'), /doctor-screen-gone/);
  }
  good.records.set('test-macos-latest', [rec('lent login', { file: 'test/e2e/borrowed-login.test.cjs',
    skip: 'live-render opt-in only on darwin' })]);
  assert.match(G.checkSkippedEverywhere(good).findings.join('\n'), /DARK: test\/e2e\/borrowed-login/);
});

test('gates-ran-in-ci: a gate file is accounted test by test, skips only by name', () => {
  const files = { 'test/a.test.cjs': { jobs: ['oracle'], skips: { 'opt-in row': 'opt-in' } } };
  const ok = G.checkRan(fxRan({ manifest: { files }, records: { oracle: [rec('guard gate: b'), rec('opt-in row', { skip: 'opt-in' })] } }));
  assert.deepStrictEqual(ok.findings, []);
  const bad = G.checkRan(fxRan({ manifest: { files }, records: { oracle: [rec('guard gate: b'), rec('other row', { skip: 'nope' })] } }));
  assert.ok(bad.findings.some((f) => /test\/a.test.cjs: test "other row" skipped \(nope\)/.test(f)), bad.findings.join('\n'));
  assert.ok(bad.findings.some((f) => /the accepted skip "opt-in row" was never reported/.test(f)), bad.findings.join('\n'));
  const none = G.checkRan(fxRan({ manifest: { files }, records: { oracle: [{ ...rec('guard gate: b'), file: '/x/test/other.test.cjs' }] } }));
  assert.ok(none.findings.some((f) => /oracle: no test of test\/a.test.cjs reported/.test(f)), none.findings.join('\n'));
});

test('gates-ran-in-ci: a job-only skip is accepted in that job alone, and must be reported there', () => {
  const files = { 'test/a.test.cjs': { jobs: ['oracle'], jobSkips: { oracle: { 'native row': 'no native on this host' } } } };
  const ok = G.checkRan(fxRan({ manifest: { files }, records: { oracle: [rec('guard gate: b'), rec('native row', { skip: 'no native' })] } }));
  assert.deepStrictEqual(ok.findings, []);
  const gone = G.checkRan(fxRan({ manifest: { files }, records: { oracle: [rec('guard gate: b'), rec('other row')] } }));
  assert.ok(gone.findings.some((f) => /the accepted skip "native row" was never reported/.test(f)), gone.findings.join('\n'));
  // the same skip in a job the entry does not name is a finding (PLANTED: the skip leaks to another job)
  const two = { 'test/a.test.cjs': { jobs: ['oracle', 'test-ubuntu-latest'], jobSkips: { oracle: { 'native row': 'no native' } } } };
  const leak = G.checkRan(fxRan({ manifest: { files: two }, records: { oracle: [rec('guard gate: b'), rec('native row', { skip: 'x' })],
    'test-ubuntu-latest': [rec('guard gate: b'), rec('native row', { skip: 'x' })] } }));
  assert.ok(leak.findings.some((f) => /test-ubuntu-latest: test\/a.test.cjs: test "native row" skipped/.test(f)), leak.findings.join('\n'));
  assert.ok(!leak.findings.some((f) => /^DARK: oracle: test\/a.test.cjs: test "native row"/.test(f)), leak.findings.join('\n'));
});

test('gates-ran-in-ci: a record\'s file is repo-relative on every runner', () => {
  assert.strictEqual(G.repoFile('/home/runner/work/clode/clode/test/fidelity/x.test.cjs'), 'test/fidelity/x.test.cjs');
  assert.strictEqual(G.repoFile('D:\\a\\clode\\clode\\test\\x.test.cjs'), 'test/x.test.cjs');
  assert.strictEqual(G.repoFile('file:///Users/runner/work/clode/clode/test/x.test.cjs'), 'test/x.test.cjs');
  assert.strictEqual(G.repoFile(undefined), null);
});

test('gates-ran-in-ci: the artifacts are read one dir per job, at any depth; a missing dir is no list', () => {
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-ran-'));
  try {
    fs.mkdirSync(path.join(root, 'gates-ran-oracle', 'cells'), { recursive: true });
    fs.writeFileSync(path.join(root, 'gates-ran-oracle', 'cells', 'a.jsonl'), `${JSON.stringify(rec('guard gate: b'))}\nnot json\n`);
    const r = G.readRecords(root, fxManifest().jobs);
    assert.strictEqual(r.get('test-ubuntu-latest'), null);
    assert.strictEqual(r.get('oracle').length, 2);
    assert.strictEqual(r.get('oracle')[1].type, 'test:fail', 'an unparseable line is a failure, never dropped');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// THE LIVE SHAPE, not a hand-made record (CI run 44597568635: the static guard and every unit row here were green, and
// the aggregator's first live run went red, because every fixture record named the gate's own file; the real reporter
// names test/guard.cjs for every guardTests() row). This runs node --test under test/cell-reporter.mjs on a file whose
// only tests are a guard, and judges what the reporter really wrote.
test('gates-ran-in-ci: a gate file whose only tests are guards is accounted from the real reporter\'s records', () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-ran-live-'));
  try {
    fs.mkdirSync(path.join(base, 'test'));
    const file = path.join(base, 'test', 'fx.test.cjs');
    // (the fixture names the registering function through a variable: guards-population counts every literal
    // call site of it in test/ source as a migrated guard)
    fs.writeFileSync(file, `const g = require(${JSON.stringify(path.join(REPO, 'test', 'guard.cjs'))}); const define = g['define' + 'Guard'];
g.guardTests(define({ name: 'fx-gate', read: () => ({ n: 1 }), scan: ({ n }) => ({ findings: n ? [] : ['x'], examined: 1 }), control: () => ({ n: 0 }) }));
`);
    const out = path.join(base, 'records.jsonl');
    const r = spawnSync(process.execPath, ['--test', `--test-reporter=${require('../lib/esm-href.cjs').esmHref(path.join(REPO, 'test', 'cell-reporter.mjs'))}`, `--test-reporter-destination=${out}`, file],
      // without NODE_TEST_CONTEXT: inside a node:test run it makes the nested --test report to its parent, not to the reporter
      { cwd: base, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')) });
    assert.strictEqual(r.status, 0, r.stderr);
    const records = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(records.some((x) => /guard\.cjs$/.test(x.file)), `the reporter no longer names guard.cjs: ${JSON.stringify(records)}`);
    const verdict = G.checkRan({
      manifest: fxManifest({ placed: { b: { jobs: ['oracle'], why: 'x' }, 'fx-gate': { jobs: ['oracle'], why: 'x' } }, files: { 'test/fx.test.cjs': { jobs: ['oracle'] } } }),
      registry: [...FX_REGISTRY, { name: 'fx-gate', file: 'test/fx.test.cjs' }],
      records: new Map([['test-ubuntu-latest', [rec('guard gate: a'), rec('guard gate: b', { skip: 'x' })]], ['oracle', [rec('guard gate: b'), ...records]]]),
    });
    assert.deepStrictEqual(verdict.findings, []);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

// THE REGISTRY IS WHAT REGISTERED, not what a regex saw: a guard defined through an alias (the live-reporter fixture
// above does it on purpose) is still a gate the manifest must place.
test('loadRegistry: a guard registered through an alias of its definer is in the registry', () => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-registry-'));
  try {
    fs.mkdirSync(path.join(base, 'test'));
    fs.copyFileSync(path.join(REPO, 'test', 'guard.cjs'), path.join(base, 'test', 'guard.cjs'));
    fs.writeFileSync(path.join(base, 'test', 'alias.test.cjs'), "const g = require('./guard.cjs'); const def = g['define' + 'Guard'];\n"
      + "g.guardTests(def({ name: 'aliased-gate', read: () => ({}), scan: () => ({ findings: [], examined: 1 }), control: () => ({}) }));\n");
    execFileSync('git', ['init', '-q'], { cwd: base });
    const reg = G.loadRegistry({ repo: base });
    assert.deepStrictEqual(reg, [{ name: 'aliased-gate', file: 'test/alias.test.cjs' }]);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
