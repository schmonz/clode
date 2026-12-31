#!/usr/bin/env node
// fidelity-matrix-record.mjs — record the fidelity-matrix cells of a machine CI cannot drive, into the repository.
//
//   node scripts/ci/fidelity-matrix-record.mjs --platform netbsd-arm64 [test files...]
//   node scripts/ci/fidelity-matrix-record.mjs --platform darwin-x64-10.9 --host <ssh host> [test files...]
//   node scripts/ci/fidelity-matrix-record.mjs --platform darwin-arm64 --real-token
//   node scripts/ci/fidelity-matrix-record.mjs --reference [--provider <native binary>]
//
//   --platform <id>   the box: one of RIGS below. It is driven over ssh when --host names it (netbsd-arm64 defaults to
//                     the local VM, localhost:2230), here when this machine is that platform.
//   test files        which provider tests (default: every one that has a reference on that box). Their cells replace
//                     what the file held for them; other files' cells stay.
//   --real-token      the live turn, on the reader's own Mac: reads of their login in the Keychain, and a few real
//                     tokens. Nothing else here uses either, and nothing of theirs is written (test/lib/borrowed-login.cjs).
//   --reference       re-record upstream's own answers on macOS arm64, which boxes with no reference are judged against
//                     (test/fidelity/matrix/recorded-reference.cjs). Mock APIs, a temp HOME, no Keychain, no token.
//   --esbuild FILE    for a box npm's esbuild does not run on: this one, of the pinned version, is handed over instead.
//   --engine FILE --engine-commit SHA
//                     a tjs for the box, built elsewhere (CI's tjs-<leg> artifact) from that commit, handed over instead of
//                     building one there. Refused unless that commit's engine sources are this tree's.
//   --port N, --node PATH, --queue 'CMD', --keep
//                     the ssh port; the box's node; a command to put before the box's own work (a shared box's job queue); keep
//                     the box's directory.
//
// WHAT IT DOES. Ships `git ls-files` to a throwaway directory on the box (scripts/lib/rig-run.mjs), builds the engine and a
// quaude THERE from that tree, runs the tests with CLODE_MATRIX_OUT set, and brings the cells back into
// test/fidelity/matrix/results/<platform>.jsonl, which the gate reads beside CI's. Then it prints what changed. Commit
// the file. naude is built on none of these boxes: it cannot run on the first two, and the live turn does not judge it.
//
// WHEN A CELL IS WRITTEN. Only by reportCell, so only against a reference that ran on the box (node, for node:*) or
// upstream's recorded observation of the same call of the same scenario. A test that passed with neither records nothing
// and is listed here as unjudged. EVERY CALL THE RECORDING HOLDS IS LOOKED FOR: one that the run never judged (its lane was
// killed, its test died first) is named, and its row gets no match, whatever the row's other calls said. So is a node:* test that
// never finished, and then no node:* row gets a match. The exit status is 0 only when every run was green and nothing was
// missing. Ordinary rig results replace the cells of the tests that ran, by nothing when nothing was judged.
// A live run that judged nothing leaves the existing file as historical evidence.
// A build that fails writes nothing at all. A stale file is never red in CI: its cells are
// unmeasured and the gate names this command.
//
// ON THE RECORDS. `source` is the platform and the commit, never a host name, and a detail's text loses the box's
// directories, home and host name; the live turn's details are withheld whole, since a screen can name an account.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import url, { pathToFileURL } from 'node:url';
import { recipe, gitSource, worktreeSource } from '../engine-recipe.cjs';
import { MIN, TIMEOUT_SCALE, FILES, LANES, layOutBox, fetchedProvider, buildEngineAndFetch, buildQuaude, installHarness, runLanes, gitIn, dirtyBut,
  packTree, commander, openBox, unpackInBox, putInBox, fetchLogs, removeBox } from '../lib/rig-run.mjs';

const REPO = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const R = require('../../test/fidelity/matrix/recorded-reference.cjs');
const { hostPlatform, readResults, readMarks, readJsonl, RIG_RESULTS } = require('../../test/fidelity/matrix/report-cell.cjs');
const { identityOfRecord, compileNamed, NAMED } = require('../../test/fidelity/matrix/gate.cjs');
const { cellKey, judge, entryFor, standing, oweText } = require('../../test/fidelity/matrix/model.cjs');
const { NODE_API_PROVIDERS } = require('../../test/fidelity/matrix/rows/node-api.cjs');

const LIVE = ['test/fidelity/interactive-live-turn.test.cjs'];
const SELF = 'scripts/ci/fidelity-matrix-record.mjs';
const SYSTEM_BIN = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
// The boxes. `files`: the provider tests that have a reference there: the tool drivers against upstream's recording, and
// node-shim's against the box's own node.
const SDK = '-isysroot /usr/local/mavergreen/sdk113/SDKs/MacOSX11.3.sdk';
const MAVERICKS_CC = { CC: 'clang', CXX: 'clang++', CFLAGS: SDK, CXXFLAGS: SDK, LDFLAGS: '-isysroot /usr/local/mavergreen/clang22/SDKs/MacOSX10.9.sdk' };
export const RIGS = {
  'netbsd-arm64': { host: 'localhost', port: '2230', node: '/opt/pkg/bin/node', bin: ['/opt/pkg/bin', ...SYSTEM_BIN], files: [...FILES, ...NODE_API_PROVIDERS] },
  // Mavericks builds the engine with Mavergreen's clang 22 (measured 2026-12-26: Apple's clang 6 has no stdatomic.h),
  // compiled against its 11.3 SDK, since the 10.9 one lacks the task_vm_info fields libuv reads, and LINKED against the 10.9
  // one, since the 11.3 one names clock_gettime and pthread_fchdir_np, which 10.9 has not: linked there, that compiler's own
  // stand-ins for them (recaulk) are never taken, and the engine dies on its first call. Its knobs are those of the
  // darwin-x64 leg (scripts/tjs-legs.mjs), and an esbuild of its own (npm's needs clock_gettime, 10.12).
  'darwin-x64-10.9': { host: null, port: null, node: '/usr/local/mavergreen/node24/bin/node',
    bin: ['/usr/local/mavergreen/cmake/bin', '/usr/local/mavergreen/clang22/bin', '/usr/local/bin', '/opt/pkg/bin', ...SYSTEM_BIN], files: [...FILES, ...NODE_API_PROVIDERS],
    go: '/usr/local/mavergreen/go126/bin/go',
    engineEnv: { ...MAVERICKS_CC, CLODE_TJS_WASM: 'off', CLODE_TJS_MIMALLOC: 'off', CLODE_TJS_FFI: 'off' },
    harnessEnv: { ...MAVERICKS_CC, PYTHON: '/usr/local/mavergreen/python315/bin/python3' } },
  // CI drives this one; only what needs a person's login is recorded by hand
  'darwin-arm64': { host: null, port: null, node: process.execPath, bin: ['/opt/homebrew/bin', '/opt/pkg/bin', '/usr/local/bin', ...SYSTEM_BIN], files: LIVE, realToken: true },
};

const say = (msg) => process.stdout.write(`fidelity-matrix-record: ${msg}\n`);
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export function parseArgs(argv, { here = hostPlatform } = {}) {
  const a = { platform: null, files: [], realToken: false, reference: false, keep: false, provider: null, inBox: null };
  const valued = { '--platform': 'platform', '--host': 'host', '--port': 'port', '--node': 'node', '--queue': 'queue', '--provider': 'provider', '--in-box': 'inBox',
    '--esbuild': 'esbuild', '--engine': 'engine', '--engine-commit': 'engineCommit' };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (valued[x]) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${x} needs a value`);
      a[valued[x]] = v;
    } else if (x === '--real-token') a.realToken = true;
    else if (x === '--reference') a.reference = true;
    else if (x === '--keep') a.keep = true;
    else if (x.startsWith('--')) throw new Error(`unknown argument ${x}`);
    else a.files.push(x.split(path.sep).join('/').replace(/^\.\//, ''));
  }
  if (!!a.engine !== !!a.engineCommit) throw new Error('--engine and --engine-commit go together: an engine is only as good as the sources it was built from');
  if (a.reference) {
    if (a.platform || a.realToken || a.files.length) throw new Error('--reference records upstream alone: it takes no --platform, --real-token or test files');
    if (here() !== R.PLATFORM) throw new Error(`--reference runs on ${R.PLATFORM}, and this is ${here()}`);
    return a;
  }
  if (a.provider) throw new Error('--provider is for --reference: a box fetches the pinned provider itself');
  const rig = RIGS[a.platform];
  if (!rig) throw new Error(`--platform ${a.platform || '(missing)'} is not a box this records; it is one of ${Object.keys(RIGS).join(', ')} (CI drives the others)`);
  if (!!rig.realToken !== a.realToken) {
    throw new Error(a.realToken ? `--real-token runs on the reader's own Mac (darwin-arm64), not ${a.platform}`
      : `CI records ${a.platform}; only its live turn is recorded by hand, with --real-token (the reader's own login, and a few tokens)`);
  }
  for (const f of a.files) if (!rig.files.includes(f)) throw new Error(`${f} has no reference on ${a.platform}, so it can record no cell there; these do: ${rig.files.join(', ')}`);
  a.files = a.files.length ? [...new Set(a.files)] : [...rig.files];
  a.host = a.host || (here() === a.platform ? null : rig.host);
  a.port = a.port || (a.host === rig.host ? rig.port : null);
  a.node = a.node || rig.node;
  if (a.realToken && a.host) throw new Error('--real-token runs here, never over ssh');
  if (!a.host && here() !== a.platform) throw new Error(`this machine is ${here()}, not ${a.platform}: name the box with --host`);
  return a;
}

// Why the committed recording cannot judge these tool files on this tree. [] = it can.
export function recordingProblems(files, { observations = R.readObservations(), staleness = R.staleness } = {}) {
  return files.filter((f) => FILES.includes(f)).flatMap((f) => {
    const mine = observations.filter((o) => o.file === f);
    if (!mine.length) return [`${f}: upstream's answers were never recorded`];
    const why = mine.map((o) => staleness(o)).find(Boolean);
    return why ? [`${f}: ${why}`] : [];
  });
}

// Why an engine built at `commit` is not this tree's, or null.
export function engineProblem(commit, { at = (rev) => recipe(gitSource(rev, REPO)), now = () => recipe(worktreeSource(REPO)) } = {}) {
  let theirs;
  try { theirs = at(commit); } catch (e) { return `the engine sources of ${commit} cannot be read here (git fetch it?): ${String(e.message).split('\n')[0]}`; }
  return theirs === now() ? null : `the engine sources of ${commit} are not this tree's, so an engine built there is another engine`;
}

// WHAT THE RUN DID NOT GET TO. missing: every call of the recording in the files that ran, with no record. unfinished: every
// node:* test that ran and never said it had finished judging (report-cell.cjs finishedJudging): killed, crashed or skipped.
// owed: what the tests themselves said they would judge and did not (report-cell.cjs readMarks).
export function coverage(records, files, { observations = R.readObservations(), finished = [], owed = [] } = {}) {
  const judged = new Set(records.filter((r) => r.recording).map((r) => R.callKey(r.recording)));
  return { missing: observations.filter((o) => files.includes(o.file) && !judged.has(R.callKey(o))),
    unfinished: files.filter((f) => NODE_API_PROVIDERS.includes(f) && !finished.includes(f)), owed };
}
// No match stands for a row that such a run also judges, whichever test or earlier run it is from: the gate's own rule
// (model.cjs standing), over what the run did not get to. An unfinished node:* test may have been about to report any row
// of that family (shim-surface looks at all of it, and says only what is missing).
export function withoutUnproven(records, { missing, unfinished, owed = [] }) {
  const { platform } = records[0] || {};   // a rig's file is one platform's
  return standing(records, [...missing.map((o) => ({ platform, file: o.file, row: o.row, call: o.call, mode: o.mode })),
    ...unfinished.map((file) => ({ platform, file, family: 'node:' })), ...owed]).kept;
}
// A run is green when its process exited 0 by itself.
export const notGreen = (runs) => runs.filter((r) => r.status !== 0 || r.signal);

// On every record of the live turn: what a match there does not say (test/lib/borrowed-login.cjs).
export const LENT = 'The login was lent through a stand-in `security`, without its refresh token: a client\'s own Keychain read, refresh and write-back were not tested.';

// The box's records as they are committed: the platform they claim, the commit, no host name, each verdict once.
export function normalizeRecords(records, { platform, commit, engineCommit = null, withhold = false }) {
  const seen = new Set();
  const out = [];
  for (const r of records) {
    if (r.platform !== platform) throw new Error(`a record says it is of ${r.platform}, and this run is ${platform}: ${r.row}`);
    const rec = { ...r, source: `rig:${platform}:${commit.slice(0, 12)}`, ...(engineCommit ? { engineFrom: engineCommit } : {}) };
    if (withhold) rec.detail = `${LENT}${rec.detail === undefined ? '' : ' (withheld: a live turn\'s screen can name an account)'}`;
    const k = JSON.stringify({ ...rec, date: null });
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(rec);
  }
  return out;
}

// Match the three pre-move rig drivers only when deciding which records a
// run owns. Freshness still uses the exact driver paths the evidence names.
const movedDrivers = new Map([
  'node-shim-differential.test.cjs', 'node-shim-member-behavior.test.cjs', 'shim-surface.test.cjs',
].map(name => [`test/${name}`, `test/shim/${name}`]));
const ownedBy = (record, files) => (record.driverFiles || []).some(f => files.includes(f) || files.includes(movedDrivers.get(f)));

// The files that ran own their cells: what the file held for them goes, even where this run judged nothing (a cell this
// tree could not measure must not stand on an old answer). The rest stay. Sorted, so a diff shows only what changed.
export function mergeRecords(previous, fresh, files) {
  const kept = previous.filter((r) => !ownedBy(r, files));
  const key = (r) => [r.row, r.subject, r.verdict, (r.driverFiles || []).join(' '), r.detail || ''].join('\0');
  return [...kept, ...fresh].map((r) => [key(r), r]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, r]) => r);
}

// A run replaces the cells of the tests it ran, even by nothing, so cells recorded and not yet committed could be lost for good:
// why it may not start, or null. Untracked counts: a platform's first recording is.
export function resultsProblem(run, rel) {
  return run(['status', '--porcelain', '--untracked-files=all', '--', rel]).trim()
    ? `${rel} holds cells that are not committed, and this run could replace them with nothing. Commit it, or move it away, and run again` : null;
}

// What a run that judged nothing leaves in the file, in words, or null: the greens of an earlier run of the same tests.
export function leftStanding(before, files, states = cellStates) {
  const n = [...states(before.filter((r) => ownedBy(r, files))).values()].filter((s) => s === 'green').length;
  return n ? `unchanged, and still holds ${n} green cell(s) from an earlier run of these tests, which this run did NOT check` : null;
}
function saveRecords(file, records) {
  if (!records.length) { fs.rmSync(file, { force: true }); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

// Each record ran the tree this machine holds, or the box built something else.
export function identityProblems(records, inputsOf = identityOfRecord()) {
  const memo = new Map();
  const bad = new Set();
  for (const r of records) {
    const k = r.driverFiles.join(' ');
    const m = [k, r.subject, r.reference, r.recording ? R.callKey(r.recording) : ''].join('\0');
    if (!memo.has(m)) memo.set(m, inputsOf(r));
    for (const [name, now] of Object.entries(memo.get(m))) if (r.identity[name] !== now) bad.add(`${k}: its ${name} is not this tree's`);
  }
  return [...bad];
}

// cell -> green | red | named | stale
export function cellStates(records, { identityNow = identityOfRecord(), named = compileNamed(JSON.parse(fs.readFileSync(NAMED, 'utf8'))).named } = {}) {
  const by = new Map();
  for (const r of records) { const k = cellKey(r); by.set(k, [...(by.get(k) || []), r]); }
  return new Map([...by].map(([k, rs]) => {
    const { state } = judge(rs, identityNow, entryFor(named, rs[0]));   // the gate's own rule
    return [k, state === 'unmeasured' ? 'stale' : state];
  }));
}
const tally = (states) => ['green', 'red', 'named', 'stale'].map((s) => `${[...states.values()].filter((x) => x === s).length} ${s}`).join(', ');
export function deltaLines(before, after) {
  const lines = [`before: ${tally(before)}`, `after:  ${tally(after)}`];
  for (const k of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const [was, is] = [before.get(k) || 'unmeasured', after.get(k) || 'unmeasured'];
    if (was !== is && !(was === 'unmeasured' && is === 'green')) lines.push(`  ${k}: ${was} -> ${is}`);
  }
  const fresh = [...after].filter(([k, s]) => s === 'green' && !before.has(k)).length;
  if (fresh) lines.push(`  newly green: ${fresh}`);
  return lines;
}

// ==========================================================================
// IN THE BOX
// ==========================================================================
async function inBox({ inBox: dir, platform, files, realToken, esbuild, engine }) {
  if (hostPlatform() !== platform) throw new Error(`this box is ${hostPlatform()}, not ${platform}`);
  const rig = RIGS[platform];
  const box = layOutBox(dir, { bin: [path.dirname(process.execPath), ...rig.bin].join(':'), say });
  const built = buildEngineAndFetch(box, { esbuild, engine, go: rig.go, env: rig.engineEnv });
  const out = path.join(dir, 'matrix');
  const env = { ...box.base, CLODE_TJS: built.tjs, CLODE_TIMEOUT_SCALE: String(TIMEOUT_SCALE), CLODE_MATRIX_OUT: out,
    CLODE_TEST_PROVIDER_STORE: path.join(dir, 'no-providers') };
  const runs = [];
  const tools = files.filter((f) => FILES.includes(f));
  const apis = files.filter((f) => NODE_API_PROVIDERS.includes(f));
  const asRuns = (fs_) => [fs_.map((f) => ({ id: path.basename(f, '.test.cjs'), file: f }))];
  if (tools.length) {
    const quaude = buildQuaude(box, built);
    installHarness(box, { env: rig.harnessEnv });
    const lanes = LANES.map((l) => l.filter((r) => tools.includes(r.file))).filter((l) => l.length);
    runs.push(...await runLanes(box, lanes, { env: { ...env, CLODE_QUAUDE: quaude, CLODE_MATRIX_REFERENCE: R.REFERENCE } }));
  }
  if (apis.length) {
    // the shim's dependency closure, which the live differential loads. Its one install script is esbuild's, which only
    // checks a binary these tests never run, and which 10.9 cannot run.
    for (const d of ['deps/claude', 'deps/clode']) box.step(`npm-${path.basename(d)}`, 'npm', ['ci', '--prefix', d, '--no-audit', '--no-fund', '--ignore-scripts'], { timeout: 30 * MIN });
    runs.push(...await runLanes(box, asRuns(apis), { env: { ...env, CLODE_PROVIDER_BIN: built.prov } }));
  }
  if (realToken) {
    installHarness(box, { env: rig.harnessEnv });
    // The reader's home is named for one file, which lends the turn their login and nothing else (test/lib/borrowed-login.cjs).
    // test/lib/suite-home.cjs still puts its own HOME and `security` in front of everything else the file runs.
    runs.push(...await runLanes(box, asRuns(files), { env: { ...env, HOME: os.homedir(), USER: os.userInfo().username, LOGNAME: os.userInfo().username,
      CLODE_PROVIDER_BIN: built.prov, CLODE_LIVE_ONLINE: '1', CLODE_LIVE_RENDER: '1' } }));
  }
  const names = [dir, os.homedir()];
  const clean = (s) => R.withoutHostPaths(s, names).split(os.hostname()).join('<HOST>');
  const records = readResults(out).map((r) => (r.detail === undefined ? r : { ...r, detail: clean(r.detail) }));
  const said = (kind) => (!fs.existsSync(out) ? [] : [...new Set(fs.readdirSync(out).filter((n) => n.startsWith(`${kind}-`) && n.endsWith('.log'))
    .flatMap((n) => fs.readFileSync(path.join(out, n), 'utf8').split('\n').filter(Boolean)))].sort());
  const marks = readMarks(out);
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ node: process.version, os: `${os.type()} ${os.release()}`, runs, seconds: box.seconds(),
    records, unjudged: said('unjudged'), ...marks }));
  say(`done after ${box.el()}: ${records.length} record(s)`);
}

// ==========================================================================
// ON THE MACHINE THAT DRIVES IT
// ==========================================================================
const git = gitIn(REPO);

const NO_LIVE_MEASUREMENT = 'No new live measurement was made. Any existing records are historical.';

export function recordResult(result, a, { file, rel, commit, before, print = say }) {
  const red = notGreen(result.runs);
  for (const r of red) print(`NOT GREEN: ${r.id} exited ${r.status}${r.signal ? ` (${r.signal})` : ''} after ${r.seconds}s (its log: lane-${r.id}.log)`);
  for (const w of result.unjudged) print(`unjudged: ${w}`);
  const records = normalizeRecords(result.records, { platform: a.platform, commit, engineCommit: a.engineCommit, withhold: a.realToken });
  const wrong = identityProblems(records);
  if (wrong.length) throw new Error(`the box did not run this tree:\n  ${wrong.join('\n  ')}`);
  if (a.realToken && !records.length) {
    print(NO_LIVE_MEASUREMENT);
    const left = leftStanding(before, a.files);
    if (left) print(`${rel}: ${left}`);
    return red.length || 1;
  }
  const gaps = coverage(records, a.files, { finished: result.finished, owed: result.owed });
  for (const o of gaps.missing) print(`NEVER JUDGED, so ${o.row} gets no match: ${o.call} (${o.mode}) of ${o.file}, turn ${o.scenario}`);
  for (const f of gaps.unfinished) print(`NEVER FINISHED, so no node:* row gets a match: ${f}`);
  for (const o of gaps.owed) print(`NEVER JUDGED, so its matches do not stand: ${oweText(o)}`);
  const after = withoutUnproven(mergeRecords(before, records, a.files), gaps);
  saveRecords(file, after);
  print(`${after.length ? `wrote ${rel}: ${after.length} record(s); commit it` : before.length ? `removed ${rel}: no record is left for it; commit that` : `no record, so no ${rel}`}`
    + ` (${result.os}, node ${result.node}, ${result.seconds}s)`);
  for (const l of deltaLines(cellStates(before), cellStates(after))) print(l);
  if (!records.length) print('NO CELL WAS JUDGED (each test\'s reason is above, or in the box logs)');
  return red.length + gaps.missing.length + gaps.unfinished.length + gaps.owed.length + (records.length ? 0 : 1);
}

async function recordRig(a) {
  const rel = `${path.relative(REPO, RIG_RESULTS).split(path.sep).join('/')}/${a.platform}.jsonl`;
  const file = path.join(RIG_RESULTS, `${a.platform}.jsonl`);
  const dirty = dirtyBut(git, rel);
  if (dirty) throw new Error(`the tree has uncommitted tracked changes, and the records name the commit they ran; commit first:\n${dirty}`);
  const unsaved = resultsProblem(git, rel);
  if (unsaved) throw new Error(unsaved);
  const problems = recordingProblems(a.files);
  if (problems.length) throw new Error(`upstream's recorded answers cannot judge this tree, so the run would record nothing:\n  ${problems.join('\n  ')}\nre-record them on a macOS arm64 machine and commit them: node ${SELF} --reference`);
  const commit = git(['rev-parse', 'HEAD']).trim();
  if (a.engine) {
    a.engineCommit = git(['rev-parse', '--verify', `${a.engineCommit}^{commit}`]).trim();
    const why = engineProblem(a.engineCommit);
    if (why) throw new Error(why);
  }
  const box = commander({ host: a.host, port: a.port });
  const { local, tgz, files } = packTree(REPO, 'clode-matrix-');
  const before = fs.existsSync(file) ? readJsonl(file) : [];
  let dir = null, ok = false, short = 0, processed = false;
  try {
    say(`${files.length} tracked files at ${commit.slice(0, 12)}, to ${box.where}`);
    dir = openBox(box, 'clode-matrix');
    say(`box directory ${dir}`);
    unpackInBox(box, dir, tgz);
    const given = [...(a.esbuild ? ['--esbuild', putInBox(box, dir, a.esbuild, 'esbuild')] : []),
      ...(a.engine ? ['--engine', putInBox(box, dir, a.engine, 'tjs'), '--engine-commit', a.engineCommit] : [])];
    const cmd = [quote(a.node), SELF, '--in-box', dir, '--platform', a.platform, ...given, ...(a.realToken ? ['--real-token'] : []), ...a.files].join(' ');
    const g = box.run(`cd ${dir}/repo && ${a.queue ? `${a.queue} ` : ''}${cmd}`, { timeout: 300 * MIN, inherit: true });
    const logs = fetchLogs(box, dir, local);
    if (logs) say(`box logs: ${logs}`);
    if (g.status !== 0) throw new Error(`the box run exited ${g.status}; nothing was recorded`);
    const result = JSON.parse(box.must(`cat ${dir}/result.json`, { timeout: 5 * MIN }));
    short = recordResult(result, a, { file, rel, commit, before });
    processed = true;
    ok = !short;
  } finally {
    if (!processed && a.realToken) say(NO_LIVE_MEASUREMENT);
    const left = processed ? null : leftStanding(before, a.files);
    if (left) say(`${rel}: ${left}`);
    if (dir && a.keep) say(`kept ${dir} on ${box.where} (--keep)`);
    else if (dir) removeBox(box, dir);
    if (ok && !a.keep) fs.rmSync(local, { recursive: true, force: true });
    else say(`kept ${local} (${a.keep ? '--keep' : 'the run was not clean: the box logs are there'})`);
  }
  if (short) throw new Error('at least one run was not green or a cell was never judged (see above or the box logs)');
}

// Upstream's own half of every tool call, on this Mac. Each native test judges its answer by the check the box's quaude
// is judged by, so one failing means there is no reference to record.
export function recordingOf(observations) {
  const by = new Map();
  for (const o of observations) {
    if (!o.same || o.timedOut || o.turnFindings.length) throw new Error(`upstream's own turn did not pass its check: ${o.file} ${o.call} (${o.mode}): ${o.finding || o.turnFindings.join('; ') || 'timed out, or another answer'}`);
    const k = [o.file, o.row, o.call, o.mode, o.scenario].join('\0');
    if (!by.has(k)) by.set(k, o);
  }
  return [...by].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, o]) => o);
}
function recordReference(a) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-reference-'));
  try {
    // nothing of this shell's Claude or clode setup reaches the turns; test/lib/suite-home.cjs gives them a HOME of their
    // own and a `security` that is not the Keychain's
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|CLODE_)/.test(k)));
    // Preserve an explicit CLODE_BUILD_SCRATCH (for the PTY harness); otherwise suite-home derives it from the empty temp CLODE_CACHE.
    Object.assign(env, { CLODE_CACHE: path.join(dir, 'cache'), CLODE_DEPS: path.join(dir, 'deps'), CLODE_STATE_ROOT: path.join(dir, 'state'),
      ...(process.env.CLODE_BUILD_SCRATCH ? { CLODE_BUILD_SCRATCH: process.env.CLODE_BUILD_SCRATCH } : {}) });
    let provider = a.provider && path.resolve(a.provider);
    if (!provider) {
      const pin = require('../../libexec/upstream-pin.cjs').upstreamPin(REPO);
      say(`fetching the pinned provider ${pin}`);
      const r = spawnSync(process.execPath, ['scripts/stage0.mjs', 'fetch', 'claude', pin], { cwd: REPO, env, stdio: 'inherit', timeout: 30 * MIN });
      if (r.status !== 0) throw new Error(`fetching the provider exited ${r.status}`);
      provider = fetchedProvider(path.join(dir, 'state'), pin);
    }
    const out = path.join(dir, 'reference');
    const r = spawnSync(process.execPath, ['--require', './test/file-watchdog-preload.cjs', '--test', '--test-concurrency=3', '--test-name-pattern=^native ', ...FILES],
      { cwd: REPO, stdio: 'inherit', timeout: 120 * MIN, killSignal: 'SIGKILL',
        env: { ...env, CLODE_PROVIDER_BIN: provider, CLODE_E2E_NATIVE: '1', CLODE_TIMEOUT_SCALE: String(TIMEOUT_SCALE), CLODE_MATRIX_REFERENCE_OUT: out,
          CLODE_TEST_PROVIDER_STORE: path.join(dir, 'no-providers') } });
    if (r.status !== 0) throw new Error(`upstream's own tests exited ${r.status}${r.signal ? ` (${r.signal})` : ''}: there is no reference to record`);
    const observations = recordingOf(readResults(out));
    for (const f of FILES) if (!observations.some((o) => o.file === f)) throw new Error(`${f} recorded no answer of upstream's (its native tests skipped?)`);
    const file = R.recordingFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, observations.map((o) => `${JSON.stringify(o)}\n`).join(''));
    say(`wrote ${path.relative(REPO, file)}: ${observations.length} observation(s) of upstream ${observations[0].upstream}, ${new Set(observations.map((o) => o.row)).size} row(s); commit it`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Only the outer CLI owns the results. A damaged file must not mask the login problem
// or leak any of its contents in a JSON parse error.
function preflightHistory(a, resultsDir) {
  if (a.inBox) return '';
  const name = `${a.platform}.jsonl`;
  const file = path.join(resultsDir, name);
  try {
    const left = fs.existsSync(file) && leftStanding(readJsonl(file), a.files);
    return left ? `\n${name}: ${left}` : '';
  } catch {
    return `\nCould not check earlier results in ${name}.`;
  }
}

export async function main(argv, { here, login, runBox = inBox, record = recordRig, resultsDir = RIG_RESULTS } = {}) {
  const a = parseArgs(argv, { here });
  if (a.realToken) {
    // Check before packing the tree and again before the staged copy builds or fetches.
    const check = login || require('../../test/lib/borrowed-login.cjs').loginProblem;
    const why = check({ realHome: os.homedir() });
    if (why) throw new Error(`no live turn was started: ${why}. ${NO_LIVE_MEASUREMENT}${preflightHistory(a, resultsDir)}`);
  }
  await (a.inBox ? runBox(a) : a.reference ? recordReference(a) : record(a));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`fidelity-matrix-record: ${process.argv.includes('--in-box') ? e.stack || e : e.message || e}\n`);
    process.exitCode = 1;
  });
}
