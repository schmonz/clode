// rig-run.mjs — build this tree's quaude on a box CI cannot drive and run drivers there: the parts its callers share.
//
// WHY. Two records come from such boxes, for two readers, and both need the same journey: ship the tracked files, build
// the engine, fetch the pinned provider, build a quaude, install the PTY harness, run the tool drivers in lanes, bring
// the answers back. scripts/netbsd-arm64-evidence.mjs records which tests passed (the tool gate's evidence);
// scripts/fidelity-matrix-record.mjs records the matrix cells they judged. One implementation, so a fix to how a box is
// driven (a timeout, a missing header, the secret rule) reaches both.
//
// RULES EVERY CALLER INHERITS. Only `git ls-files` leaves this machine, never a secret's name; every remote command has
// a time limit; the work stays inside one throwaway directory (its own HOME, state root, caches, stores, TMPDIR),
// which the caller removes; nothing is searched for on the box. Everything here THROWS on failure (the caller's
// `finally` still has a box to clean).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';

export const MIN = 60 * 1000;
// Every wait in the drivers is multiplied by this (CLODE_TIMEOUT_SCALE, test/tool-driver.cjs): HVF runs near native,
// but four lanes share the guest's four vCPUs.
export const TIMEOUT_SCALE = 3;

// THE LANES: disjoint sets of tests by name, their records unioned. The unit is one `run`: a node --test process whose
// file test/file-watchdog.cjs limits to 1800 s. Every heavy turn is its own run (agentic-grep-glob's six took 2750 s
// serially under TCG, CI 44782406152). test/evidence-lanes.test.cjs proves every test of FILES runs exactly once.
const TL = 'test/fidelity/tools-local.test.cjs';
const AG = 'test/fidelity/agentic-grep-glob.test.cjs';
const WF = 'test/fidelity/webfetch.test.cjs';
export const FILES = [AG, TL, WF];
// agentic-grep-glob's heavy turn for one mode: print is the unnamed one, a permission mode names itself
const agentic = (id, mode) => ({ id, file: AG, names: [`rg in a built quaude${mode}: every`] });
const modes = (id, ms) => ({ id, file: TL, names: [`Phase A call in (a built [qn]u?aude in )?(${ms})[: ]`] });
export const LANES = [
  [{ id: 'rest-tools', file: TL, skips: ['Phase A call in'] }, { id: 'rest-agentic', file: AG, skips: ['rg in a built quaude'] },
    agentic('rest-plan', ' in permission:plan'), { id: 'webfetch', file: WF }],
  [modes('modes1-tools', 'print|permission:acceptEdits|permission:auto'), agentic('modes1-print', '')],
  [modes('modes2-tools', 'permission:bypassPermissions|permission:dontAsk|permission:plan'),
    agentic('modes2-acceptEdits', ' in permission:acceptEdits'), agentic('modes2-auto', ' in permission:auto')],
  [modes('modes3-tools', 'unlisted|interactive'), agentic('modes3-bypassPermissions', ' in permission:bypassPermissions'),
    agentic('modes3-dontAsk', ' in permission:dontAsk')],
];
const runArgs = (r) => [...(r.names || []).map((p) => `--test-name-pattern=${p}`), ...(r.skips || []).map((p) => `--test-skip-pattern=${p}`), r.file];

// THE TARBALL'S RULE (no secrets in off-box tarballs): tracked files only, and never one of these names even if it is
// tracked by mistake. `files`: what `git ls-files` lists; `listed`: what the archive holds. test/build-gates/
// evidence-tarball-gates.test.cjs holds it to the real tree and to a planted secret.
export const SECRET = /(^|\/)(clode_gh_token|\.env(\..*)?|\.?credentials\.json|\.netrc|id_(rsa|ed25519|ecdsa))$/;
export function tarballFindings({ files, listed }) {
  const findings = files.filter((f) => SECRET.test(f)).map((f) => `${f}: a secret's name; it must never leave this machine`);
  const want = new Set(files);
  const got = new Set(listed);
  for (const f of listed) if (!want.has(f)) findings.push(`${f}: in the archive, but not a tracked file (git ls-files)`);
  for (const f of files) if (!got.has(f)) findings.push(`${f}: tracked, but missing from the archive`);
  return { findings, examined: listed.length };
}

// An executable's name on this host (nothing here assumes which box it is).
const EXE = process.platform === 'win32' ? '.exe' : '';
// clode's canonical storage name for a fetched provider (libexec/clode-update.cjs binaryFor): carved, never executed.
const PROVIDER_FILE = 'claude';
// Where `clode fetch claude <pin>` left it under a state root of the caller's own, or throws.
export function fetchedProvider(stateRoot, pin) {
  const root = path.join(stateRoot, 'share', 'clode', 'providers', pin);
  const prov = fs.existsSync(root) ? fs.readdirSync(root).map((p) => path.join(root, p, PROVIDER_FILE)).find((f) => fs.existsSync(f)) : null;
  if (!prov) throw new Error(`clode fetch claude ${pin} left no provider under ${root}`);
  return prov;
}
export const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// ==========================================================================
// IN THE BOX
// ==========================================================================

// The box's directory layout, an environment that names nothing outside it, and a `step` that runs one command with a
// log and a time limit. `bin`: the PATH the box's own tools are on.
export function layOutBox(dir, { bin, say }) {
  const t0 = Date.now();
  const el = () => `${Math.round((Date.now() - t0) / 1000)}s`;
  const repo = path.join(dir, 'repo');
  for (const d of ['home', 'cache', 'deps', 'state', 'fetch-state', 'build-state', 'no-providers', 'cells', 'logs', 'npm-cache', 'tmp']) {
    fs.mkdirSync(path.join(dir, d), { recursive: true });
  }
  // EVERYTHING under the throwaway directory: HOME, XDG, clode's state/cache/deps, npm's cache, TMPDIR.
  const base = { PATH: bin, HOME: path.join(dir, 'home'), LANG: 'C.UTF-8', TERM: 'xterm-256color',
    TMPDIR: path.join(dir, 'tmp'), XDG_CACHE_HOME: path.join(dir, 'home', '.cache'), XDG_CONFIG_HOME: path.join(dir, 'home', '.config'),
    XDG_DATA_HOME: path.join(dir, 'home', '.local', 'share'), npm_config_cache: path.join(dir, 'npm-cache'),
    CLODE_CACHE: path.join(dir, 'cache'), CLODE_DEPS: path.join(dir, 'deps'), CLODE_STATE_ROOT: path.join(dir, 'state') };
  const steps = [];
  const step = (name, cmd, args, { env = {}, timeout }) => {
    const log = path.join(dir, 'logs', `${name}.log`);
    const s = Date.now();
    const fd = fs.openSync(log, 'w');
    const r = spawnSync(cmd, args, { cwd: repo, env: { ...base, ...env }, stdio: ['ignore', fd, fd], timeout, killSignal: 'SIGKILL' });
    fs.closeSync(fd);
    const rec = { name, seconds: Math.round((Date.now() - s) / 1000), status: r.status, signal: r.signal };
    steps.push(rec);
    say(`${name}: ${r.status === 0 ? 'ok' : `FAILED (status ${r.status}${r.signal ? `, ${r.signal}` : ''}${r.error ? `, ${r.error.code}` : ''})`} after ${el()}`);
    if (r.status !== 0) {
      const tail = fs.readFileSync(log, 'utf8').split('\n').slice(-40).join('\n');
      throw new Error(`${name} failed (log ${log}):\n${tail}`);
    }
    return log;
  };
  return { dir, repo, base, steps, step, el, say, node: process.execPath, seconds: () => Math.round((Date.now() - t0) / 1000) };
}

// The esbuild the engine's source phase pins (scripts/build-tjs.cjs ensureEsbuild), read from there.
export function esbuildPin(repo) {
  const m = /const pin = 'esbuild@(\d+\.\d+\.\d+)'/.exec(fs.readFileSync(path.join(repo, 'scripts', 'build-tjs.cjs'), 'utf8'));
  if (!m) throw new Error('scripts/build-tjs.cjs no longer names its esbuild pin where esbuildPin reads it');
  return m[1];
}

// The engine from this tree's sources, and the pinned provider into its own store (the lanes' store stays empty, so
// native resolves nowhere and skips). -> { tjs, prov, pin }. For a box the plain build cannot serve:
//   esbuild  an esbuild of the pinned version, already in the box. npm still installs the package (its install brings
//            txiki's own JS dependencies with it, which CLODE_ESBUILD would skip), and esbuild's own ESBUILD_BINARY_PATH
//            makes it run this one.
//   go       a Go that targets this box: build that esbuild with it (npm's needs a newer macOS than 10.9).
//   env      the compiler and the knobs the engine is built with there.
//   engine   an engine built elsewhere from this tree's engine sources (the caller has checked that): nothing is compiled.
export function buildEngineAndFetch(box, { esbuild = null, go = null, env = {}, engine = null } = {}) {
  const { dir, repo, node, step } = box;
  const pinned = esbuildPin(repo);
  const answers = (what, file, args, want) => {
    const r = spawnSync(file, args, { env: box.base, encoding: 'utf8', timeout: 2 * MIN, killSignal: 'SIGKILL' });
    const said = String(r.stdout || '').trim();
    if (r.status !== 0 || (want && said !== want)) {
      throw new Error(`${what} ${file} ${r.status === 0 ? `is ${JSON.stringify(said)}, not ${want}` : `does not run here: ${r.error ? r.error.message : r.signal || `exit ${r.status}`} ${String(r.stderr || '').trim().slice(0, 300)}`}`);
    }
  };
  let es = esbuild;
  if (!es && go) {
    step('esbuild', go, ['install', `github.com/evanw/esbuild/cmd/esbuild@v${pinned}`], { timeout: 20 * MIN, env: { GOPATH: path.join(dir, 'go'),
      GOCACHE: path.join(dir, 'go-cache'), GOBIN: path.join(dir, 'esbuild'), GOTOOLCHAIN: 'local', GOFLAGS: '-modcacherw', CGO_ENABLED: '0' } });
    es = path.join(dir, 'esbuild', `esbuild${EXE}`);
  }
  if (es) answers('the esbuild handed to this box', es, ['--version'], pinned);
  let tjs = engine;
  if (!tjs) {
    step('engine', node, ['scripts/build-tjs.cjs'], { timeout: 60 * MIN, env: { ...env, ...(es ? { ESBUILD_BINARY_PATH: es } : {}), CLODE_TJS_VENDOR: path.join(dir, 'vendor'),
      CLODE_TJS_OUT: path.join(dir, 'eng'), CLODE_TJS_BUILD: path.join(dir, 'engbuild') } });
    tjs = path.join(dir, 'eng', `tjs${EXE}`);
    if (!fs.existsSync(tjs)) throw new Error(`the engine build left no ${tjs}`);
  } else answers('the engine handed to this box', tjs, ['--version']);
  const pin = createRequire(import.meta.url)(path.join(repo, 'libexec', 'upstream-pin.cjs')).upstreamPin(repo);
  step('provider', node, ['scripts/stage0.mjs', 'fetch', 'claude', pin], { timeout: 30 * MIN, env: { CLODE_STATE_ROOT: path.join(dir, 'fetch-state') } });
  const prov = fetchedProvider(path.join(dir, 'fetch-state'), pin);
  return { tjs, prov, pin };
}
export function buildQuaude(box, { tjs, prov }) {
  const quaude = path.join(box.dir, `quaude${EXE}`);
  box.step('quaude', box.node, ['scripts/stage0.mjs', 'build', '--out', quaude], { timeout: 60 * MIN,
    env: { CLODE_CLAUDE_BIN: prov, CLODE_TJS: tjs, CLODE_STATE_ROOT: path.join(box.dir, 'build-state') } });
  return quaude;
}

// The PTY harness for the interactive turns. node-pty has no netbsd-arm64 prebuild, and its source build misses three
// headers and libutil there (measured 2026-11-20 on that guest); elsewhere it needs nothing said.
export function installHarness(box, { env: extra = {} } = {}) {
  const env = { ...extra };
  if (process.platform === 'netbsd') {
    env.PYTHON = ['/opt/pkg/bin/python3.13', '/opt/pkg/bin/python3'].find((p) => fs.existsSync(p)) || 'python3';
    env.CXXFLAGS = '-include termios.h -include sys/ioctl.h -include util.h';
    env.LDFLAGS = '-lutil';
  }
  box.step('harness', 'npm', ['install', '--prefix', 'test', '--no-audit', '--no-fund'], { timeout: 30 * MIN, env });
  box.step('harness-preflight', box.node, ['test/harness-preflight.cjs'], { timeout: 5 * MIN });
}

// The lanes, in parallel; each run is one node --test process with its own timeout. -> the runs, by lane and id.
export async function runLanes(box, lanes, { env }) {
  const { dir, repo, node, say, el } = box;
  const runs = [];
  const runOne = (lane, r) => new Promise((resolve) => {
    const s = Date.now();
    const args = ['--require', './test/file-watchdog-preload.cjs', '--test', '--test-concurrency=1',
      '--test-reporter=spec', `--test-reporter-destination=${path.join(dir, 'logs', `lane-${r.id}.log`)}`,
      '--test-reporter=./test/cell-reporter.mjs', `--test-reporter-destination=${path.join(dir, 'cells', `${r.id}.jsonl`)}`, ...runArgs(r)];
    const c = spawn(node, args, { cwd: repo, env: { ...env, ...(r.env || {}) }, stdio: 'ignore' });
    const kill = setTimeout(() => c.kill('SIGKILL'), 40 * MIN); // spawn-watchdog: the run line prints the SIGKILL and its seconds
    c.on('close', (status, signal) => {
      clearTimeout(kill);
      const rec = { lane, id: r.id, status, signal, seconds: Math.round((Date.now() - s) / 1000) };
      runs.push(rec);
      say(`run ${r.id} (lane ${lane}): ${status === 0 ? 'every test passed or skipped' : `exited ${status}${signal ? ` (${signal})` : ''}`} after ${el()}`);
      resolve();
    });
  });
  await Promise.all(lanes.map(async (lane, i) => { for (const r of lane) await runOne(i + 1, r); }));
  return runs.sort((a, b) => a.lane - b.lane || a.id.localeCompare(b.id));
}

// What test/cell-reporter.mjs wrote, its files spelled as the repository spells them.
export function readTestRecords({ dir, repo }) {
  const records = [];
  for (const f of fs.readdirSync(path.join(dir, 'cells')).filter((n) => n.endsWith('.jsonl')).sort()) {
    for (const l of fs.readFileSync(path.join(dir, 'cells', f), 'utf8').split('\n')) {
      if (!l.trim()) continue;
      const r = JSON.parse(l);
      const abs = String(r.file || '').startsWith('file:') ? url.fileURLToPath(r.file) : String(r.file || '');
      records.push({ ...r, file: path.isAbsolute(abs) ? path.relative(repo, abs).split(path.sep).join('/') : abs });
    }
  }
  return records;
}

// ==========================================================================
// ON THE MACHINE THAT DRIVES IT
// ==========================================================================
export function gitIn(repo) {
  return (args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
}

// Uncommitted tracked changes, but for `except` (the record itself, which a run is about to replace).
export const dirtyBut = (git, except) => git(['status', '--porcelain', '--untracked-files=no']).split('\n')
  .filter((l) => l.trim() && l.slice(3) !== except).join('\n');

// The tarball: tracked files only, listed by git, checked before it moves. -> { local, tgz, files }. ustar, which carries no
// extended attributes: Mac OS X 10.9's tar exits 1 on the ones today's macOS writes ("malformed pax extended attribute").
export function packTree(repo, prefix) {
  const git = gitIn(repo);
  const local = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const files = git(['ls-files', '-z']).split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(repo, f)));
  fs.writeFileSync(path.join(local, 'files'), `${files.join('\0')}\0`);
  const tgz = path.join(local, 'src.tgz');
  const tar = spawnSync('tar', ['--format', 'ustar', '-czf', tgz, '-C', repo, '--null', '-T', path.join(local, 'files')],
    { env: { ...process.env, COPYFILE_DISABLE: '1' }, encoding: 'utf8', timeout: 10 * MIN });
  if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
  const listed = spawnSync('tar', ['-tzf', tgz], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 5 * MIN }).stdout.split('\n').filter(Boolean)
    .filter((f) => !f.endsWith('/'));
  const bad = tarballFindings({ files, listed }).findings;
  if (bad.length) throw new Error(`refusing to ship the tarball:\n  ${bad.slice(0, 20).join('\n  ')}`);
  return { local, tgz, files };
}

// Commands on the box, each with a time limit: over ssh, or (host null) in a shell here. `run` answers the result,
// `must` its stdout or throws. `port` null leaves it to the reader's ssh config.
export function commander({ host, port = null }) {
  const where = host ? `${host}${port ? `:${port}` : ''}` : 'this machine';
  const [cmd, pre] = host ? ['ssh', [...(port ? ['-p', port] : []), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=10', host]] : ['/bin/sh', ['-c']];
  const run = (line, { timeout, input, inherit } = {}) => {
    const r = spawnSync(cmd, [...pre, line], { input, timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 30,
      stdio: inherit ? ['ignore', 'inherit', 'inherit'] : ['pipe', 'pipe', 'pipe'] });
    if (r.error) throw new Error(`${host ? 'ssh ' : ''}${where} \`${line.slice(0, 120)}\`: ${r.error.code === 'ETIMEDOUT' ? `timed out after ${timeout / 1000}s` : r.error.message}`);
    return r;
  };
  const must = (line, o) => {
    const r = run(line, o);
    if (r.status !== 0) throw new Error(`on the guest, \`${line.slice(0, 160)}\` exited ${r.status}: ${String(r.stderr || '').slice(0, 2000)}`);
    return String(r.stdout || '');
  };
  return { where, run, must };
}

// A throwaway directory on the box with the tree unpacked in <dir>/repo. The caller removes it (removeBox).
export function openBox({ must }, name) {
  const dir = must(`mktemp -d /tmp/${name}.XXXXXX`, { timeout: 30000 }).trim();
  if (!new RegExp(`^/tmp/${name}\\.[A-Za-z0-9]+$`).test(dir)) throw new Error(`mktemp answered ${JSON.stringify(dir)}`);
  return dir;
}
export function unpackInBox({ must }, dir, tgz) {
  must(`cat > ${dir}/src.tgz`, { timeout: 10 * MIN, input: fs.readFileSync(tgz) });
  must(`mkdir ${dir}/repo && tar -xzf ${dir}/src.tgz -C ${dir}/repo`, { timeout: 10 * MIN });
}
// One file of this machine's, into the box and executable there. -> its path in the box
export function putInBox({ must }, dir, file, name) {
  must(`mkdir -p ${dir}/given && cat > ${dir}/given/${name} && chmod 755 ${dir}/given/${name}`, { timeout: 10 * MIN, input: fs.readFileSync(file) });
  return `${dir}/given/${name}`;
}
export function fetchLogs({ run }, dir, local) {
  const logs = run(`cd ${dir} && tar -czf - logs`, { timeout: 5 * MIN });
  if (logs.status !== 0) return null;
  const f = path.join(local, 'logs.tgz');
  fs.writeFileSync(f, logs.stdout);
  return f;
}
export const removeBox = ({ run }, dir) => run(`rm -rf ${dir}`, { timeout: 15 * MIN });
