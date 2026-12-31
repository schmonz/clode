'use strict';
// Node-native successor to test_argv0_shadow.bats. Exercises the shell-snapshot
// grep/find/rg SHADOW rewrite (libexec/bun-shim.cjs rewriteSnapshot): Claude Code's
// upstream shadow bodies invoke the provider under a custom argv0 (`ARGV0=ugrep …`
// / `exec -a ugrep …`) so the native binary dispatches its bundled multiplexer.
// Under clode that argv0 trick can't dispatch, so rewriteSnapshot replaces the body
// with `"$_bin" <upstream-flags> "$@"` routed to the REAL host applet (run as a child,
// never exec'd — see SHADOW_KEEPS_THE_SHELL in bun-shim.cjs), guarded fail-loud when
// the applet is absent. We render the rewritten snapshot, source it in a POSIX shell,
// and confirm `grep` runs the host ugrep (test 1) or fails loud
// (test 2). The argv0 mechanism lives inside the generated shell text, not in how we
// spawn — so this test drives /bin/sh, matching the bats which used `sh -c`.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sandbox, REPO, NODE } = require('../lib/e2e.cjs');

const BUN_SHIM = path.join(REPO, 'libexec', 'bun-shim.cjs');
const FIXTURE = path.join(REPO, 'test', 'fixtures', 'snapshot-execpath.sh');

// The rewritten snapshot uses `function name { … }` (bash/zsh); dash (/bin/sh on Ubuntu) can't parse
// it. Source under bash. Resolve bash's ABSOLUTE path once so a test's restricted env.PATH can't hide
// it; gate on bash being present (skip-with-reason where it isn't — e.g. Windows without Git Bash).
const BASH = (() => {
  const r = require('node:child_process').spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
})();
// Also skip on Windows: even Git-Bash can't source a `C:\…` snapshot path with the
// POSIX stub applets / POSIX PATH this test builds, and POSIX-shell-under-bash has no
// native Windows analog. The rewrite logic is covered cross-platform by the pure-string
// rewriteSnapshot(...) tests in snapshot-rewrite.test.cjs.
const BASH_SKIP = process.platform === 'win32'
  ? 'POSIX-shell snapshot sourcing has no Windows analog (rewrite logic covered by the rewriteSnapshot string tests)'
  : (BASH ? false : 'needs bash to source the function-keyword snapshot (rewrite logic is covered by the rewriteSnapshot string tests)');

// The bats rewrote the fixture in a SEPARATE node subprocess (so bun-shim.cjs's
// require-time side effects — Module._load / child_process patching, globalThis
// mutation — never touch the test runner). Replicate that isolation verbatim: same
// `-e` program, same argv[1]=shim / argv[2]=fixture positional args.
const REWRITE_SRC =
  'const fs=require("fs"), {rewriteSnapshot}=require(process.argv[1]);' +
  'process.stdout.write(rewriteSnapshot(fs.readFileSync(process.argv[2],"utf8")));';

function rewriteSnap(sbx) {
  const r = spawnSync(NODE, ['-e', REWRITE_SRC, BUN_SHIM, FIXTURE], {
    encoding: 'utf8', env: sbx.env, cwd: REPO,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const snap = path.join(sbx.dir, 'snap.sh');
  fs.writeFileSync(snap, r.stdout);
  return snap;
}

// Render a rewritten snapshot, then source it with a stub `ugrep` on PATH and
// confirm `grep` (the shadow) runs the stub with the upstream flags.
test('rewritten grep shadow runs the real ugrep with upstream flags', { skip: BASH_SKIP }, (t) => {
  const sbx = sandbox(t);
  const snap = rewriteSnap(sbx);

  // a stub ugrep that records argv
  const binDir = path.join(sbx.dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const ugrep = path.join(binDir, 'ugrep');
  fs.writeFileSync(ugrep, '#!/bin/sh\necho "ugrep-called: $*"\n');
  fs.chmodSync(ugrep, 0o755);

  const r = spawnSync(BASH, ['-c', `. '${snap}'; grep needle`], {
    encoding: 'utf8',
    env: { ...sbx.env, PATH: `${binDir}:${sbx.env.PATH}` },
    cwd: REPO,
  });
  const output = (r.stdout || '') + (r.stderr || '');
  assert.strictEqual(r.status, 0);
  assert.match(output, /ugrep-called:/);
  assert.match(output, /--ignore-files/);
  assert.match(output, /needle/);
});

test('rewritten grep shadow falls back to the system grep, without the applet flags, when ugrep is absent', { skip: BASH_SKIP }, (t) => {
  const sbx = sandbox(t);
  const snap = rewriteSnap(sbx);

  // The absence has to be REAL, not incidental. This used to run with
  // PATH=`${binDir}:/bin:/usr/bin`, which only means "no ugrep" on a host where
  // ugrep happens to live somewhere else — /opt/pkg/bin on the dev box. The
  // moment CI started installing ugrep (apt puts it in /usr/bin) "absent"
  // quietly became "present", and this asserted 127 against a run that had
  // found ugrep and exited 1. A test whose premise depends on the host's
  // package layout is not testing what it says it is.
  //
  // So: an EMPTY PATH containing nothing but a symlink to sh. Now no host can
  // accidentally satisfy `command -v ugrep`.
  const binDir = path.join(sbx.dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.symlinkSync(BASH, path.join(binDir, 'sh'));
  // The system grep the fallback must reach: a stub recording its argv.
  fs.writeFileSync(path.join(binDir, 'grep'), '#!/bin/sh\necho "system-grep-called: $*"\n');
  fs.chmodSync(path.join(binDir, 'grep'), 0o755);
  // Self-checking premise: if ugrep IS resolvable here, this test is measuring
  // something else and must say so rather than pass or fail by luck.
  const probe = spawnSync(BASH, ['-c', 'command -v ugrep'],
    { encoding: 'utf8', env: { ...sbx.env, PATH: binDir, CLODE_UGREP: '' } });
  assert.notStrictEqual(probe.status, 0,
    `ugrep is resolvable under the test PATH (${probe.stdout.trim()}) — the premise of this test is false`);

  const r = spawnSync(BASH, ['-c', `. '${snap}'; grep needle`], {
    encoding: 'utf8',
    env: { ...sbx.env, PATH: binDir, CLODE_UGREP: '' },
    cwd: REPO,
  });
  const output = (r.stdout || '') + (r.stderr || '');
  assert.strictEqual(r.status, 0, output);
  assert.strictEqual(output.trim(), 'system-grep-called: needle',
    'the system grep runs with the model\'s own arguments and none of upstream\'s ugrep flags');
});
