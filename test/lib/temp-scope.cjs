'use strict';
// temp-scope.cjs — a child whose env a test BUILT (not inherited) still keeps its temp files under the run's root.
//
// WHY (2026-12-08). test/run.mjs points TMPDIR, TMP, TEMP and CLAUDE_CODE_TMPDIR at the per-run root, and a child that
// inherits the environment inherits that. A test that hands a child a constructed env ({ PATH: '/usr/bin:/bin', HOME })
// does not: test/e2e/clode-native.test.cjs runs the native builder that way, the builder runs the built quaude's PONG smoke
// in the env it got, and Claude Code made /tmp/claude-1001 (ci 48034772902 with a fswatch-probe dir in it, 48081381926
// empty), failing the linux suite row after every test passed. The CLASS is any constructed env that names no temp dir;
// this fills it, at the one place every test process spawns from.
//
//   scopeEnv(env, parent)        -> env with the run's temp variables added when it names none of TMPDIR/TMP/TEMP and
//                                   the parent is inside a run (CLODE_TEST_RUN_TMP set); otherwise env itself. An env
//                                   that names a temp dir decided for itself (the throwaway-home control deletes
//                                   CLAUDE_CODE_TMPDIR from an env that keeps TMPDIR, and stays as it is).
//   installTempScope(cp, parent) -> wraps child_process so every spawn form applies scopeEnv to an explicit options.env.
//                                   Installed by test/file-watchdog-preload.cjs.
const ROOT_ENV = 'CLODE_TEST_RUN_TMP';
const NAMES = ['TMPDIR', 'TMP', 'TEMP'];
const CARRIED = [...NAMES, 'CLAUDE_CODE_TMPDIR'];
const WRAPPED = Symbol.for('clode.tempScope');

function scopeEnv(env, parent = process.env) {
  if (!env || typeof env !== 'object' || !parent[ROOT_ENV]) return env;
  if (NAMES.some((k) => Object.hasOwn(env, k))) return env;
  const out = { ...env };
  for (const k of CARRIED) if (parent[k] !== undefined && !Object.hasOwn(out, k)) out[k] = parent[k];
  return out;
}

function installTempScope(cp = require('node:child_process'), parent = process.env) {
  if (cp[WRAPPED]) return cp;
  const scoped = (o) => (o && typeof o === 'object' && o.env ? { ...o, env: scopeEnv(o.env, parent) } : o);
  // (file, args?, options?, ...): the options are the argument after an args array, else the one after file.
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']) {
    const orig = cp[name];
    if (typeof orig !== 'function') continue;
    cp[name] = function tempScope(...a) {
      const at = Array.isArray(a[1]) ? 2 : 1;
      if (a[at] && typeof a[at] === 'object' && !Array.isArray(a[at])) a[at] = scoped(a[at]);
      return orig.apply(this, a);
    };
  }
  // (command, options?, callback?)
  for (const name of ['exec', 'execSync']) {
    const orig = cp[name];
    if (typeof orig !== 'function') continue;
    cp[name] = function tempScope(...a) {
      if (a[1] && typeof a[1] === 'object') a[1] = scoped(a[1]);
      return orig.apply(this, a);
    };
  }
  Object.defineProperty(cp, WRAPPED, { value: true });
  return cp;
}

// A pseudo-terminal child is not a child_process one: node-pty's spawn(file, args, options) took the sandbox's
// constructed env as it stood, and the theme-picker rows (test/build/quaude-build.test.cjs, native Claude Code in a pty over
// e2e.cjs's sandbox env) made /tmp/claude-1001 (ci 48194213645: the leak line's time, 00:39:24.8, inside the
// xterm-color row). wrapPty applies scopeEnv to its options.env; installPtyScope wraps every node-pty a test process
// loads, from wherever it loads it (five sites: tty-helper, tui-screen, tool-driver, harness-preflight, and the
// probe scripts), by its resolved file.
function wrapPty(pty, parent = process.env) {
  if (!pty || typeof pty.spawn !== 'function' || pty[WRAPPED]) return pty;
  const orig = pty.spawn;
  const spawn = function tempScope(file, args, options) {
    const o = options && typeof options === 'object' && options.env ? { ...options, env: scopeEnv(options.env, parent) } : options;
    return orig.call(this, file, args, o);
  };
  try { pty.spawn = spawn; } catch { return pty; }
  if (pty.spawn !== spawn) return pty;   // a frozen export: left as it is
  Object.defineProperty(pty, WRAPPED, { value: true });
  return pty;
}
const isNodePty = (file) => /[\\/]node-pty[\\/]lib[\\/]index\.js$/.test(String(file));
function installPtyScope(Module = require('node:module'), parent = process.env) {
  if (Module[WRAPPED]) return Module;
  const load = Module._load;
  Module._load = function tempScopeLoad(request, ...rest) {
    const m = load.call(this, request, ...rest);
    if (/node-pty/.test(String(request))) {
      let file = null;
      try { file = Module._resolveFilename(request, ...rest.slice(0, 1)); } catch { /* an unresolvable request threw above */ }
      if (isNodePty(file)) wrapPty(m, parent);
    }
    return m;
  };
  Object.defineProperty(Module, WRAPPED, { value: true });
  return Module;
}

module.exports = { ROOT_ENV, scopeEnv, installTempScope, wrapPty, installPtyScope, isNodePty };
