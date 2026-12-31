'use strict';
require('./suite-home.cjs');   // the suite's own HOME, also for a standalone `node --test` run (ruling G33)
// Shared end-to-end harness for node:test launcher tests — the node-native successor
// to test_helper.bash's bash sandbox. Every clode subprocess is spawned with a
// CONSTRUCTED-CLEAN env (nothing from the real process.env), so no test can read or
// write real machine state (the hermetic-guard enforces it) and the suite is
// Windows-portable (no bash). Pure Node stdlib.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '../..');
const NODE = process.env.CLODE_NODE || process.execPath;
const MKFIXTURE = path.join(REPO, 'test', 'lib', 'mkfixture.cjs');

// The render ext-deps clode's TUI requires. Functional fakes (the same
// 0.0.0-clode-test stubs the bash harness used) so offline render paths resolve
// without a real npm install. Bodies copied verbatim from test_helper.bash.
const RENDER_FAKES = {
  'string-width': "module.exports = (s) => [...String(s).replace(/\\x1b\\[[0-9;?]*[ -\\/]*[@-~]/g, '')].length;\n",
  'strip-ansi': "module.exports = (s) => String(s).replace(/\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)|\\x1b\\[[0-9;?]*[ -\\/]*[@-~]/g, '');\n",
  'semver': "const P = (v) => String(v).replace(/^[v=]+/, '').split('.').map((n) => parseInt(n, 10) || 0);\n"
    + "exports.compare = (a, b) => { const x = P(a), y = P(b); for (let i = 0; i < 3; i++) if ((x[i]||0) !== (y[i]||0)) return (x[i]||0) < (y[i]||0) ? -1 : 1; return 0; };\n"
    + "exports.satisfies = () => true;\n",
};

function seedRenderDeps(nodeModulesDir) {
  for (const pkg of Object.keys(RENDER_FAKES)) {
    const d = path.join(nodeModulesDir, pkg);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'package.json'),
      JSON.stringify({ name: pkg, version: '0.0.0-clode-test', main: 'index.js' }) + '\n');
    fs.writeFileSync(path.join(d, 'index.js'), RENDER_FAKES[pkg]);
  }
}

// Create a private, disposable sandbox for one test. Pass the node:test `t` so cleanup
// registers via t.after (deterministic — no teardown race). NOTHING from process.env
// leaks in.
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-e2e-'));
  const home = path.join(dir, 'home');
  const stateRoot = dir;
  const depsDir = path.join(stateRoot, 'share', 'clode');   // == depsStore(CLODE_STATE_ROOT)
  fs.mkdirSync(home, { recursive: true });
  seedRenderDeps(path.join(depsDir, 'node_modules'));
  // The central `security`-shadow stub (test/run.mjs, CLODE_TEST_SECURITY_STUB_DIR)
  // MUST win PATH search here too, ahead of /usr/bin — this sandbox is deliberately
  // "NOTHING from process.env leaks in", so the ordinary `...process.env` inheritance
  // every OTHER test file gets for free does not apply; the stub dir is threaded
  // through by name instead, one specific value, not the whole environment. Without
  // this a sandboxed spawn of the real provider bundle (any e2e-*.test.cjs using this
  // helper) reaches the REAL /usr/bin/security and can pop a Keychain modal on the
  // operator's screen — the exact harm the emulation's deletion (BACKLOG.md,
  // 2026-09-02) exists to end, not reintroduce through a second, uncentralized PATH.
  const securityStubDir = process.env.CLODE_TEST_SECURITY_STUB_DIR;
  const env = {
    PATH: securityStubDir ? `${securityStubDir}${path.delimiter}/usr/bin:/bin` : '/usr/bin:/bin',
    HOME: home,
    // Windows' home is USERPROFILE (libuv's uv_os_homedir, which node's os.homedir and the engine's both read), and
    // without it libuv falls back to the account's REAL profile: every sandboxed spawn of the real bundle on the
    // Windows runner read the runner's own .claude.json, not the seeded one (update-notify's /status rows met the
    // login picker; Windows CI for b17dada1). POSIX ignores it. test/e2e/e2e-sandbox-home.test.cjs.
    USERPROFILE: home,
    CLODE_STATE_ROOT: stateRoot,
    // Point CLODE_DEPS at the seeded (no .deps-sig) store so ensureDeps takes its
    // user-managed opt-out (clode-deps.cjs) and NEVER shells out to npm — the bundle
    // boots offline against the fakes. Without this the launcher would try to
    // `npm install` the real ext-deps (the bash harness relied on npm being on PATH +
    // an npm cache to do that install into its throwaway sandbox; the constructed-clean
    // PATH here has no npm, so we take the npm-free path instead — strictly more
    // hermetic). Tests exercising ensureDeps itself (test_deps) override CLODE_DEPS to
    // an empty dir so the opt-out does not fire.
    CLODE_DEPS: depsDir,
    CLODE_NODE: NODE,
    CLODE_NO_WATCH: '1',
    CLODE_OFFLINE: '1',
  };
  // On Windows, clode must reach the command interpreter to run a .cmd (e.g. npm.cmd) —
  // the parallel of /bin/sh being reachable via the POSIX sandbox PATH above. ComSpec is
  // an OS constant (path to cmd.exe), not real user/app state, so surfacing it keeps the
  // sandbox hermetic while letting the Windows .cmd-spawn paths work.
  //
  // Likewise the POSIX PATH above (/usr/bin:/bin) is where the OS's own tools
  // live on Unix; the Windows equivalent is %SystemRoot%\System32 (it was added
  // for tar.exe, before every archive was read in process). System32 is an OS
  // constant like ComSpec, not user/app state, so this stays hermetic.
  if (process.platform === 'win32') {
    env.ComSpec = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    env.PATH = env.PATH + path.delimiter + sys32;
  }
  if (t && typeof t.after === 'function') {
    t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  }
  return { dir, home, stateRoot, env };
}

// Fake provider binary at `dest`, printing "CLODE-FIXTURE <label>" when booted.
function mkProvider(dest, label) {
  execFileSync(NODE, [MKFIXTURE, dest, label]);
  return dest;
}

// Write a fake npm at `dest`, used via CLODE_NPM to exercise ensureDeps without a real
// npm. `ok:true` (default) logs the invocation to `opts.log` (if given) and simulates a
// successful install by mkdir'ing node_modules/.installed under the `--prefix` dir;
// `ok:false` fails loud (exit 1). The log path is baked into the script (absolute), so
// no env plumbing is needed. Returns the path CLODE_NPM should point at.
//
// Cross-platform: on POSIX a `#!/bin/sh` shim; on Windows a `.cmd` shim (npm on Windows
// IS npm.cmd, and clode routes .cmd through cmd.exe) delegating to a paired `.cjs` run
// by NODE. spawnSync can't exec a `#!/bin/sh` on Windows. NODE is embedded absolute
// because the hermetic sandbox PATH (/usr/bin:/bin) carries no node.
function fakeNpm(dest, opts = {}) {
  const ok = opts.ok !== false;
  if (process.platform === 'win32') {
    const cjs = dest + '.cjs';
    let body;
    if (ok) {
      body = 'const fs=require("fs"),path=require("path");const a=process.argv.slice(2);\n'
        + (opts.log ? `fs.appendFileSync(${JSON.stringify(opts.log)},"npm "+a.join(" ")+"\\n");\n` : '')
        + 'let p="";for(let i=0;i<a.length-1;i++)if(a[i]==="--prefix")p=a[i+1];\n'
        + 'if(p)fs.mkdirSync(path.join(p,"node_modules",".installed"),{recursive:true});\n'
        + 'process.exit(0);\n';
    } else {
      body = 'process.stderr.write("boom\\n");process.exit(1);\n';
    }
    fs.writeFileSync(cjs, body);
    const cmd = dest + '.cmd';
    fs.writeFileSync(cmd, `@echo off\r\n"${NODE}" "${cjs}" %*\r\n`);
    return cmd;
  }
  let body;
  if (ok) {
    body = '#!/bin/sh\n'
      + (opts.log ? `echo "npm $*" >> "${opts.log}"\n` : '')
      + 'p=""; while [ $# -gt 0 ]; do [ "$1" = "--prefix" ] && p="$2"; shift; done\n'
      + '[ -n "$p" ] && mkdir -p "$p/node_modules/.installed"\n'
      + 'exit 0\n';
  } else {
    body = '#!/bin/sh\necho "boom" >&2\nexit 1\n';
  }
  fs.writeFileSync(dest, body);
  fs.chmodSync(dest, 0o755);
  return dest;
}

module.exports = { sandbox, mkProvider, fakeNpm, seedRenderDeps, REPO, NODE };
