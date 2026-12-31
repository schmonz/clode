#!/usr/bin/env node
// THE NETBSD/ARM64 CELLS, DRIVEN ON THE LOCAL VM (USER RULING 2026-11-21, every-tool ruling E11): the ONE re-run
// command for the driven-local evidence that test/build-gates/tool-coverage-gates.test.cjs judges (LOCAL_CELL_RUNS).
//
//   node scripts/ci/netbsd-arm64-evidence.mjs [--port 2230] [--host localhost] [--keep]
//
// netbsd-arm64 is a shipping engine with no runner CI can drive at a usable speed: the emulated CI job this replaces
// (netbsd-arm64-cells, TCG on an x64 runner) ran 10-18x slower than hardware, and upstream's fixed 20 s ripgrep timeout
// tripped (CI 44838234742). The local NetBSD/arm64 guest (qemu+HVF, near native; boot it with `nb boot netbsd 10
// arm64`) runs the same files in minutes (2026-11-21: engine, provider, quaude and four lanes in 336 s). This script, on the developer's machine:
//   1. refuses a tree with uncommitted tracked changes (the evidence names the commit it ran);
//   2. ships a tarball of `git ls-files` ONLY (tracked files: a gitignored secret beside them never leaves the box) to
//      a throwaway directory on the guest (`mktemp -d /tmp/clode-evidence.XXXXXX`), over ssh;
//   3. runs itself there with --in-guest: builds the engine from the tree's sources, fetches the pinned provider (its
//      linux carve, as `clode fetch claude` does on NetBSD) into a throwaway store, builds a quaude, installs the PTY
//      harness, and runs the drivers in LANES (four parallel lanes, the layout the CI job used), each test recorded by
//      test/cell-reporter.mjs; native has no NetBSD build, so each test's native half skips there by name;
//   4. writes test/fidelity/evidence/netbsd-arm64.json: the commit, date, the guest's OS, the quaude's and engine's
//      identity, this tree's engine and quaude inputs (scripts/lib/evidence-inputs.cjs), this command, the lanes, every
//      test record, and the cells those records prove (filled in by the gate's own code), then judges it.
// Every remote command has a timeout; the guest work stays inside its throwaway directory (its own HOME, state root,
// caches and stores), which is removed afterwards unless --keep; nothing is searched for on the guest, and nothing on
// this machine outside the repository and a temp directory is written. No API is called: the drivers use mock APIs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import url, { pathToFileURL } from 'node:url';
import { MIN, TIMEOUT_SCALE, FILES, LANES, SECRET, tarballFindings, sha256File, layOutBox, buildEngineAndFetch, buildQuaude, installHarness,
  runLanes, readTestRecords, gitIn, dirtyBut, packTree, commander, openBox, unpackInBox, fetchLogs, removeBox } from '../lib/rig-run.mjs';

// The lanes, the tarball's rule and how the guest is driven are scripts/lib/rig-run.mjs's, shared with the matrix's
// recorder (scripts/ci/fidelity-matrix-record.mjs); what this record holds, and how it is judged, is this file's.
export { TIMEOUT_SCALE, FILES, LANES, SECRET, tarballFindings };

const REPO = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
export const RUN = 'netbsd-arm64-vm';
export const ENGINE = 'netbsd-arm64';
export const EVIDENCE = 'test/fidelity/evidence/netbsd-arm64.json';
export const COMMAND = 'node scripts/ci/netbsd-arm64-evidence.mjs';

// A RE-RUN UNTIL GREEN IS VISIBLE. The record already in the tree (committed, or a red run's left uncommitted) at the
// same engine and quaude (the product under test; a driver edit does not reset it) hands on its attempts and failures:
// this run is attempt N+1, and a red previous record joins priorFailures as { when, commit, failedLanes, failedTests }.
export function failureOf(ev) {
  const failedLanes = (ev.lanes || []).filter((l) => l.status !== 0 || l.signal).map((l) => ({ id: l.id, status: l.status ?? null, signal: l.signal || null }));
  const failedTests = (ev.tests || []).filter((r) => r.type === 'test:fail').map((r) => r.name);
  return failedLanes.length || failedTests.length ? { when: ev.when || ev.date, commit: ev.commit, failedLanes, failedTests } : null;
}
export function carryAttempts(prev, inputs) {
  const same = prev && prev.inputs && prev.inputs.engine === inputs.engine && prev.inputs.quaude === inputs.quaude;
  if (!same) return { attempts: 1, priorFailures: [] };
  const red = failureOf(prev);
  return { attempts: (Number.isInteger(prev.attempts) ? prev.attempts : 1) + 1,
    priorFailures: [...(Array.isArray(prev.priorFailures) ? prev.priorFailures : []), ...(red ? [red] : [])] };
}
function readPrevious() {
  try { return JSON.parse(fs.readFileSync(path.join(REPO, ...EVIDENCE.split('/')), 'utf8')); } catch { return null; }
}

const die = (msg) => { process.stderr.write(`netbsd-arm64-evidence: ${msg}\n`); process.exit(1); };
// inside the guest-directory try: a failure must still reach the cleanup in its finally, so it throws
const fail = (msg) => { throw new Error(msg); };
const say = (msg) => process.stdout.write(`netbsd-arm64-evidence: ${msg}\n`);

// ==========================================================================
// IN THE GUEST
// ==========================================================================
async function inGuest(dir) {
  const box = layOutBox(dir, { bin: '/opt/pkg/bin:/usr/bin:/bin:/usr/sbin:/sbin', say });
  const { tjs, prov, pin } = buildEngineAndFetch(box);
  const quaude = buildQuaude(box, { tjs, prov });
  installHarness(box);
  const runs = await runLanes(box, LANES, { env: { ...box.base, CLODE_TJS: tjs, CLODE_QUAUDE: quaude, CLODE_TIMEOUT_SCALE: String(TIMEOUT_SCALE),
    CLODE_TEST_PROVIDER_STORE: path.join(dir, 'no-providers') } });
  const records = readTestRecords(box);
  const ver = (bin) => {
    const r = spawnSync(bin, ['--version'], { env: box.base, encoding: 'utf8', timeout: 2 * MIN, killSignal: 'SIGKILL' });
    return r.status === 0 ? r.stdout.trim() : `(--version exited ${r.status}${r.signal ? `, ${r.signal}` : ''})`;
  };
  const uname = spawnSync('uname', ['-srm'], { encoding: 'utf8', timeout: MIN }).stdout.trim();
  const result = { host: { platform: process.platform, arch: process.arch, os: uname, node: process.version },
    quaude: { sha256: sha256File(quaude), bytes: fs.statSync(quaude).size, version: ver(quaude), provider: pin,
      engine: { sha256: sha256File(tjs), bytes: fs.statSync(tjs).size } },
    steps: box.steps, runs, seconds: box.seconds(), records };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  say(`done after ${box.el()}: ${records.length} test record(s)`);
}

// ==========================================================================
// ON THE DEVELOPER'S MACHINE
// ==========================================================================
const git = gitIn(REPO);

async function main(argv) {
  const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const port = opt('--port', '2230');
  const host = opt('--host', 'localhost');
  const keep = argv.includes('--keep');
  // the evidence file itself may be dirty: a red run leaves its record there, for the next run to carry (below)
  const dirty = dirtyBut(git, EVIDENCE);
  if (dirty) die(`the tree has uncommitted tracked changes, and the evidence names the commit it ran; commit first:\n${dirty}`);
  const commit = git(['rev-parse', 'HEAD']).trim();
  const date = new Date().toISOString().slice(0, 10);
  const require = createRequire(import.meta.url);
  const inputs = require(path.join(REPO, 'scripts', 'lib', 'evidence-inputs.cjs')).evidenceInputs(REPO, FILES);
  const { attempts, priorFailures } = carryAttempts(readPrevious(), inputs);
  if (priorFailures.length) say(`attempt ${attempts} at this engine and quaude, after ${priorFailures.length} prior failure(s); they ride in the record`);
  const guest = commander({ host, port });

  const { local, tgz, files } = packTree(REPO, 'clode-evidence-');
  say(`tarball: ${files.length} tracked files at ${commit.slice(0, 12)} (${fs.statSync(tgz).size} bytes)`);

  // THE GUEST: a throwaway directory, and nothing outside it.
  const uname = guest.must('uname -sm', { timeout: 30000 }).trim();
  if (uname !== 'NetBSD evbarm' && !/^NetBSD (evbarm|aarch64)/.test(uname)) die(`${guest.where} is ${uname}, not a NetBSD/arm64 guest (boot it: nb boot netbsd 10 arm64)`);
  const dir = openBox(guest, 'clode-evidence');
  say(`guest directory ${dir}`);
  let ok = false;
  try {
    unpackInBox(guest, dir, tgz);
    say('building and driving in the guest (about 6 min measured; the timeouts allow far more)');
    const g = guest.run(`cd ${dir}/repo && /opt/pkg/bin/node scripts/ci/netbsd-arm64-evidence.mjs --in-guest ${dir}`, { timeout: 180 * MIN, inherit: true });
    // the logs, for whoever reads a red result
    const logs = fetchLogs(guest, dir, local);
    if (logs) say(`guest logs: ${logs}`);
    if (g.status !== 0) fail(`the guest run exited ${g.status}; its logs are in ${path.join(local, 'logs.tgz')}`);
    const result = JSON.parse(guest.must(`cat ${dir}/result.json`, { timeout: 5 * MIN }));
    const draft = { run: RUN, engine: ENGINE, commit, date, when: new Date().toISOString(), attempts, priorFailures, host: result.host, quaude: result.quaude, inputs, command: COMMAND,
      timeoutScale: TIMEOUT_SCALE, seconds: result.seconds, steps: result.steps,
      lanes: LANES.map((lane, i) => lane.map((r) => ({ lane: i + 1, id: r.id, file: r.file, ...(r.names ? { names: r.names } : {}),
        ...(r.skips ? { skips: r.skips } : {}), ...(result.runs.find((x) => x.id === r.id) || {}) }))).flat(),
      tests: result.records.map(({ type, file, line, name, nesting, skip, todo }) => ({ type, file, line, name, nesting,
        ...(skip !== undefined ? { skip } : {}), ...(todo !== undefined ? { todo } : {}) }))
        .sort((a, b) => (a.file + a.name < b.file + b.name ? -1 : a.file + a.name > b.file + b.name ? 1 : 0)) };
    const out = path.join(REPO, ...EVIDENCE.split('/'));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(draft, null, 2)}\n`);
    // the cells and counts, by the gate's own code
    const fill = spawnSync(process.execPath, ['--test', '--test-name-pattern=CLODE_LOCAL_EVIDENCE_WRITE', 'test/build-gates/tool-coverage-gates.test.cjs'],
      { cwd: REPO, env: { ...process.env, CLODE_LOCAL_EVIDENCE_WRITE: out }, encoding: 'utf8', timeout: 10 * MIN });
    if (fill.status !== 0) fail(`filling the evidence's cells failed:\n${fill.stdout}\n${fill.stderr}`);
    const ev = JSON.parse(fs.readFileSync(out, 'utf8'));
    say(`wrote ${EVIDENCE}: cells ${JSON.stringify(ev.counts)}`);
    for (const c of ev.cells.filter((x) => !x.passed)) {
      say(`  NOT PASSED ${c.tool} x ${c.mode}: ${c.tests.filter((t) => t.outcome !== 'passed').map((t) => `"${t.name}" ${t.outcome}`).join('; ')}`);
    }
    // the verdict on it, as a release judges it: fresh, true to its tests, every lane exited 0
    const judge = spawnSync(process.execPath, ['--test', '--test-name-pattern=driven-local-evidence', 'test/build-gates/tool-coverage-gates.test.cjs'],
      { cwd: REPO, env: { ...process.env, CLODE_EVIDENCE_RELEASE: '1' }, encoding: 'utf8', timeout: 10 * MIN });
    process.stdout.write(judge.stdout.split('\n').filter((l) => /^(✔|✖)|VIOLATION|examined/.test(l)).join('\n') + '\n');
    ok = judge.status === 0;
    if (!ok) say(`the red record stays in ${EVIDENCE} (do not commit it): the next run carries it as a prior failure`);
  } finally {
    if (keep) say(`kept ${dir} on the guest (--keep)`);
    else removeBox(guest, dir);
    // the local directory too, unless a red run's logs are in it (or --keep)
    if (ok && !keep) fs.rmSync(local, { recursive: true, force: true });
    else say(`kept ${local} (${keep ? '--keep' : 'the run was not green: its guest logs are there'})`);
  }
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--in-guest');
  if (i >= 0) inGuest(process.argv[i + 1]).catch((e) => { process.stderr.write(`${e.stack || e}\n`); process.exit(1); });
  else main(process.argv.slice(2)).catch((e) => die(e.message || String(e)));
}
