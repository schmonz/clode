'use strict';
// Run a JS program INSIDE native Claude Code's own Bun runtime.
//
// Measured 2026-09-24: `BUN_OPTIONS="--preload prog.js" <native claude> --version` runs
// prog.js in native Bun (1.4.3 in 2.1.278) with the private Bun.ant.* namespace live,
// before Claude's own code starts. BUN_BE_BUN=1 is NOT honoured. This is a TEST/DEV
// instrument only; nothing in libexec/ may depend on it.
//
// SAFETY: stripped environment (PATH, a throwaway HOME, DISABLE_AUTOUPDATER and our three variables only),
// and the wrapper exits the process as soon as the program returns, so Claude never
// reaches its credential, network or Keychain code.
//
// REFUSAL IS THE POINT. A preload that did not run looks exactly like "native had
// nothing to say", so every such case throws NativeOracleRefusal instead of returning.
//
// TWO RESOLVERS, not one, because they answer different questions (controller ruling
// R1, phase-3 task 1). resolveNativeClaude() is the FRAME gate's reference: it must be a
// SAME-VERSION native build (test/fidelity/interactive-frame-diff.test.cjs proves
// version equality against the quaude under test), so it consults only
// CLODE_NATIVE_CLAUDE, never CLODE_NATIVE_ORACLE — an operator pointing CLODE_NATIVE_ORACLE
// at 2.1.278 to get CellSegmenter must not silently become the frame gate's reference
// too, comparing a 251 quaude against a 278 native and reporting nonsense. resolveNativeOracle()
// is the TEXT oracle every other phase-3 consumer wants (this file's own tests, a future
// Unicode-table generator, the freshness gate): CLODE_NATIVE_ORACLE first (so an operator
// can point it at whichever build has the feature under test), falling back to
// resolveNativeClaude() when unset.
//
// NEVER `claude` FROM PATH (fidelity-matrix Task 7b, 2026-12-25). Unset, both resolvers fall back to the PINNED
// provider the suite was handed, and only when it RUNS here: CLODE_PROVIDER_BIN, then CLODE_PROVIDER_RECORDED_PATH (a CI
// job hands the suite a minimised carve that cannot run, and records the full pinned native it installed beside it;
// test/provider-resolve.cjs nativeCandidates). They used to fall back to `command -v claude`, which is whatever the
// operator's own native updater last installed: on the dev Mac (2026-12-24/25) ~/.local/bin/claude 2.1.353, then
// 2.1.358, ahead-of-time compiled builds that ignore BUN_OPTIONS, so every "native still answers as recorded" test
// failed with "preload did not run". Twelve suite failures came and went with HOW the suite was started:
// test/run.mjs points CLODE_NATIVE_ORACLE at the pinned provider only when IT resolves the provider, so a run that
// exported CLODE_PROVIDER_BIN itself (as the fidelity-matrix tasks' runs did) skipped that and fell through to PATH.
// A reference is the pinned provider or nothing (a skip naming what to set); never whatever PATH holds.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

class NativeOracleRefusal extends Error {
  constructor(msg) { super(msg); this.name = 'NativeOracleRefusal'; }
}

// A candidate RUNS when `--version` answers a version. It does not run HERE only when this host cannot run it (cannotRun,
// below); then every native test is a skip. A native that started and failed is no such thing: its error passes through.
function runsHere(bin, opts) {
  try { return /^\d+\.\d+\.\d+/.test(nativeVersion(bin, opts)); } catch (e) {
    if (e.cannotRun) return false;
    throw e;
  }
}

// CLODE_NATIVE_CLAUDE, else the pinned provider that runs here (CLODE_PROVIDER_BIN, then
// CLODE_PROVIDER_RECORDED_PATH), else null. Never PATH (header).
function resolveNativeClaude(env = process.env, { runs = runsHere, exists = fs.existsSync } = {}) {
  if (env.CLODE_NATIVE_CLAUDE) {
    return exists(env.CLODE_NATIVE_CLAUDE) ? env.CLODE_NATIVE_CLAUDE : null;
  }
  for (const bin of [env.CLODE_PROVIDER_BIN, env.CLODE_PROVIDER_RECORDED_PATH]) {
    if (bin && exists(bin) && runs(bin)) return bin;
  }
  return null;
}

// CLODE_NATIVE_ORACLE, else whatever resolveNativeClaude() finds. Existence-checked the
// same way: a CLODE_NATIVE_ORACLE naming a path that is not there returns null OUTRIGHT —
// it does NOT fall through to resolveNativeClaude(), because a caller who set it meant a
// SPECIFIC build (e.g. the one that has Bun.ant.CellSegmenter) and a silent fallback to
// whatever the pinned provider is would answer a different question than the one asked.
function resolveNativeOracle(env = process.env, opts = {}) {
  if (env.CLODE_NATIVE_ORACLE) {
    return (opts.exists || fs.existsSync)(env.CLODE_NATIVE_ORACLE) ? env.CLODE_NATIVE_ORACLE : null;
  }
  return resolveNativeClaude(env, opts);
}

// THIS HOST CANNOT RUN IT: another system's or processor's binary, another libc's, or a file that is no program (a
// minimised carve is not executable). Said by exec, or by the loader before the program's own code starts. Measured
// 2026-12-26 with the pinned natives on macOS arm64: linux-amd64 and windows-amd64 give ENOEXEC. ENOENT for a file that is
// there is a loader that is not (a glibc binary on musl); errno 86 is macOS's "bad CPU type". Windows has a code of its own
// for a bad .exe, or none.
const CANNOT_EXEC = new Set(['ENOEXEC', 'EACCES', 'EFTYPE', 'EBADARCH', 'Unknown system error -86', ...(process.platform === 'win32' ? ['UNKNOWN'] : [])]);
const LOADER_REFUSES = /^(?:dyld(?:\[\d+\])?: |.*: error while loading shared libraries: |.*: version `GLIBC\w*_[\w.]+' not found|Error loading shared library |Error relocating )/m;
const SHORT_OF_MEMORY = /Cannot allocate memory|failed to map segment|Too many open files/;
// illumos and Solaris kill a Linux binary whose loader they have not got, and say so on the terminal alone.
function wantsLinuxLoader(bin) {
  if (process.platform === 'linux') return false;
  const head = Buffer.alloc(4096);
  const fd = fs.openSync(bin, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  return head.toString('latin1', 0, 4) === '\x7fELF' && /\/ld-(?:linux|musl)/.test(head.toString('latin1'));
}
function cannotRun(bin, r) {
  if (r.error) return CANNOT_EXEC.has(r.error.code) || (r.error.code === 'ENOENT' && fs.existsSync(bin));
  const said = String(r.stderr || '');
  return (LOADER_REFUSES.test(said) && !SHORT_OF_MEMORY.test(said)) || (!!r.signal && wantsLinuxLoader(bin));
}

// askVersion(bin, { argv0, withEnv, reads, a }) -> what `bin --version` printed: exit 0, and `reads` matches it (`a` names
// what that is). `withEnv(ask)` calls ask(env) with the environment to ask under. Kept per binary: by its path, the name it
// is run under, AND its identity (size, mtime), so a binary rewritten in place (an updater, a test's stand-in) is asked
// again.
//
// ANYTHING ELSE THROWS, SAYING WHY, AND NO FAILURE IS KEPT. In CI 51905880864 one naude ran into the 60 s limit; "" came
// back and was kept, and thirteen tests failed on it, none of them saying that anything had timed out. The load and the
// free memory are named because a naude's start needs gigabytes (test/built-binary.cjs firstRun). The error's `cannotRun`
// is true for a file this host cannot run, the one failure that a caller may take for "no native here".
const versionMemo = new Map();
const GB = 2 ** 30;
function askVersion(bin, { argv0, withEnv, reads, a, timeoutMs = 60000 }) {
  let key = null;
  try { const st = fs.statSync(bin); key = `${bin}\0${argv0 || ''}\0${st.size}\0${st.mtimeMs}`; } catch { /* absent: ask, and let it say so */ }
  if (key && versionMemo.has(key)) return versionMemo.get(key);
  const t0 = Date.now();
  const r = withEnv((env) => spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: timeoutMs, ...(argv0 ? { argv0 } : {}), env }));
  const ms = Date.now() - t0;
  const out = (r.stdout || '').trim() || (r.stderr || '').trim(), v = out.split('\n')[0].trim();
  const having = v ? `, having said ${JSON.stringify(v)}` : '';
  const how = r.error && r.error.code === 'ETIMEDOUT' ? `did not answer --version within ${timeoutMs} ms (stopped after ${ms} ms; load average `
      + `${os.loadavg()[0].toFixed(1)}, ${(os.freemem() / GB).toFixed(1)} of ${(os.totalmem() / GB).toFixed(1)} GB of memory free)`
    : r.error ? `could not be started: ${r.error.message}`
      : r.signal ? `--version was killed by ${r.signal} after ${ms} ms${having}`
        : !v ? `printed nothing for --version (exit ${r.status})`
          : r.status !== 0 ? `--version exited ${r.status}${having}`
            : !reads.test(out) ? `answered --version with ${JSON.stringify(v)}, which is not ${a}` : null;
  if (how) throw Object.assign(new NativeOracleRefusal(`${bin}${argv0 ? ` (run as ${argv0})` : ''} ${how}`), { cannotRun: cannotRun(bin, r) });
  if (key) versionMemo.set(key, out);
  return out;
}

// The first line `bin --version` prints ("2.1.337 (Claude Code)"; node's has a leading v), or a throw (askVersion). The HOME
// it runs under is its own and is removed after (it leaked one temp dir per call before, fidelity-matrix Task 7b review).
function nativeVersion(bin, { timeoutMs } = {}) {
  return askVersion(bin, { timeoutMs, reads: /^v?\d+\.\d+\.\d+/, a: 'a version', withEnv: (ask) => {
    // a home of its own, never the developer's (test/bundle-home-hermetic.test.cjs, ruling G32)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'native-version-home-'));
    try {
      const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), DISABLE_AUTOUPDATER: '1' };
      delete env.NODE_PATH;
      return ask(env);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  } }).split('\n')[0].trim();
}

// `--preload <path>` as BUN_OPTIONS must spell it. Bun splits that variable itself (src/bun_core/util.rs append_options_env):
// in a word, a backslash takes the next character literally, whitespace ends it, and quotes are taken off. So each of those
// characters in the path gets a backslash. Unescaped, a Windows path lost every separator (nine tests, CI 51849239267). Not
// quotes around the path: `--preload "a b"` is read as one argument, quotes and all; and not `--preload=<path>`, which
// cannot hold a space.
function preloadOption(file) {
  return `--preload ${file.replace(/[\\\s'"]/g, '\\$&')}`;
}

// The stripped environment a preload runs under. DISABLE_AUTOUPDATER even though the wrapper exits before Claude's own
// code starts: no native a test drives may update its own install (test/updater-off.cjs, CI 45354661143), and a
// preload that did not run would leave Claude to start.
function preloadEnv({ home, prog, outf, inf, tz }) {
  const env = { PATH: '/usr/bin:/bin', HOME: home, OUTF: outf, INF: inf, BUN_OPTIONS: preloadOption(prog), DISABLE_AUTOUPDATER: '1' };
  if (process.platform === 'win32') { env.USERPROFILE = home; env.SystemRoot = process.env.SystemRoot; }
  // a program whose answer reads the local clock (Date's local getters) names its zone
  if (tz) env.TZ = tz;
  return env;
}

function runInNative(bin, programSource, opts = {}) {
  if (!bin || !fs.existsSync(bin)) throw new NativeOracleRefusal(`native claude ${bin} does not exist`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-oracle-'));
  try {
    const prog = path.join(dir, 'prog.js');
    const outf = path.join(dir, 'out.json');
    const inf = path.join(dir, 'in.json');
    const home = path.join(dir, 'home');
    fs.mkdirSync(home);
    fs.writeFileSync(inf, JSON.stringify(opts.input === undefined ? null : opts.input));
    fs.writeFileSync(prog, [
      "const fs = require('fs');",
      'let r;',
      'try {',
      "  const input = JSON.parse(fs.readFileSync(process.env.INF, 'utf8'));",
      '  const value = (function (input) {', programSource, '\n  })(input);',
      '  r = { ok: true, value };',
      '} catch (e) { r = { ok: false, error: String(e && e.stack || e) }; }',
      'fs.writeFileSync(process.env.OUTF, JSON.stringify(r));',
      'process.exit(0);',
    ].join('\n'));
    const env = preloadEnv({ home, prog, outf, inf, tz: opts.tz });
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8', env, timeout: opts.timeoutMs || 120000, maxBuffer: 64 * 1024 * 1024 });
    let raw = '';
    try { raw = fs.readFileSync(outf, 'utf8'); } catch { /* absent */ }
    if (!raw) {
      throw new NativeOracleRefusal(`preload did not run in ${bin} (no output; exit ${r.status}, `
        + `signal ${r.signal}); stdout: ${(r.stdout || '').slice(0, 200)} stderr: ${(r.stderr || '').slice(0, 400)}`);
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) {
      throw new NativeOracleRefusal(`native output is not JSON (${e.message}): ${raw.slice(0, 200)}`);
    }
    if (!parsed.ok) throw new NativeOracleRefusal(`the program failed inside native: ${parsed.error}`);
    return parsed.value;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

module.exports = { resolveNativeClaude, resolveNativeOracle, nativeVersion, askVersion, runsHere, runInNative, preloadEnv, preloadOption, NativeOracleRefusal };
