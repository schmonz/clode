'use strict';
// child_process characterization: the shim's spawn/spawnSync/execFile family
// must match host node's observable results for the same fixtures. Locks the
// surface bun-shim patches and the bundle's -p path may call. SKIPs without tjs.
//
// spawnSync/execFileSync: real, over the C primitive __tjs_spawn_sync
// (DIVERGENCE B in child_process.cjs's header is now RESOLVED on
// darwin/linux). The sync rows below run each fixture under BOTH host node
// and tjs and diff the observable result, same as the async rows.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLoader, resolveBin, binLiteral, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');
// libuv's ENOENT, the exit code node gives a child that could not launch: -2 on POSIX, -4058 on Windows (ci 47978115857)
const UV_ENOENT = [...require('node:util').getSystemErrorMap()].find(([, [name]]) => name === 'ENOENT')[0];

// The fixtures' programs, by PATH, never an absolute POSIX path (node-shim-helper.cjs binLiteral).
const bin = binLiteral;

function prog(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-cp-'));
  const f = path.join(dir, 'p.cjs');
  fs.writeFileSync(f, body);
  return f;
}

test('spawnSync: status + stdout + stderr match node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const r = cp.spawnSync(${bin('sh')}, ['-c', 'echo out; echo err 1>&2; exit 7'], { encoding: 'utf8' });
    console.log(JSON.stringify({ status: r.status, out: r.stdout, err: r.stderr }));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// A KILLED child is not a SUCCESSFUL child. node reports code=null + signal for a
// signal-terminated child, and exitCode=null/signalCode=<sig>; the shim used to
// hand back tjs's raw `exit_status` (0 for a signal kill), so every caller that
// asks the ONE question everyone asks — `code === 0`? — concluded the thing it had
// just killed had succeeded.
//
// This is not academic. It is how a whole day went sideways (2026-07-17): a hung
// attest on haiku-x64 was SIGKILLed by clode's own 20-minute timeout, the shim
// reported exit 0, and clode printed "ATTEST FAILED (exit 0)" — sending the
// investigation after a process that supposedly exited cleanly while printing
// nothing, when the truth was "we killed it". Claude Code's Bash tool kills
// timed-out commands through this same path, so a timed-out command looked
// successful too.
// 'close' comes after the child's pipes have drained, not at its exit. The shim emitted 'close' the moment the exit
// was reaped and cancelled the pipe readers there, so whatever had not been read yet was lost: a collected stderr
// came back short or empty whenever the event loop happened to reap the exit before the pipe's last read (CI run
// 46052302754: ExitWorktree remove's "Could not verify worktree state", upstream having read `git config
// --worktree`'s exit-128 stderr as empty). That ordering is the host's to choose, so this row makes it certain: a
// grandchild writes to the pipe after the child has exited. Node reads it and closes after; the shim must too.
test("spawn: 'close' waits for the pipes to drain, so output written after the exit is still collected, as node does", (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('sh')}, ['-c', '(sleep 0.3; echo late 1>&2) & echo early; exit 3']);
    let out = '', err = '', exited = false;
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('exit', () => { exited = true; }); // spawn-close: records only that exit came first; output is read at close
    c.on('close', (code, signal) => { console.log(JSON.stringify({ code, signal, out, err, exitFirst: exited })); });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  assert.deepStrictEqual(node, { code: 3, signal: null, out: 'early\n', err: 'late\n', exitFirst: true }, 'the reference');
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

//
// The oracle existed and this case simply was not in it — it only ever tests what
// someone thought to compare.
test('spawn: a SIGKILLed child reports code=null + the signal, like node (not exit 0)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('sh')}, ['-c', 'sleep 30']);
    setTimeout(() => c.kill('SIGKILL'), 300);
    c.on('exit', (code, signal) => {
      console.log(JSON.stringify({ code, signal, exitCode: c.exitCode, signalCode: c.signalCode }));
    });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  // Pin node's own contract too, so a node change is loud rather than silently
  // redefining what the shim must match.
  assert.deepStrictEqual(node, { code: null, signal: 'SIGKILL', exitCode: null, signalCode: 'SIGKILL' });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// The other half of the same seam: a NORMAL exit must keep reporting its code (and
// a null signal). A fix that mapped every exit to null would pass the test above
// and break everything else.
test('spawn: a normally-exiting child still reports its code + null signal', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('sh')}, ['-c', 'exit 3']);
    c.on('exit', (code, signal) => {
      console.log(JSON.stringify({ code, signal, exitCode: c.exitCode, signalCode: c.signalCode }));
    });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  assert.deepStrictEqual(node, { code: 3, signal: null, exitCode: 3, signalCode: null });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// A FORKED grandchild that outlives a KILLED child and inherits its stdio pipe
// must not keep the runtime alive after the child exits. dash (musl/alpine's
// /bin/sh) runs `sh -c 'sleep 30'` as a CHILD instead of exec-replacing, so
// SIGKILLing the sh left a live orphaned `sleep` holding the pipe; tjs's eager
// stdout drain then blocked on read() with no EOF and the process hung forever
// (the node-shim-oracle SIGKILL hang — musl only, since NetBSD sh exec-replaces,
// leaving no orphan). `sh -c 'sleep 30 & wait'` forces that fork on EVERY platform:
// the sh forks sleep and waits, so SIGKILLing the sh orphans a live sleep on the
// pipe. Node drains + exits (~350ms); the shim must too — a hang surfaces here as
// runLoader's timeout -> status null (verified: fails without the reader-cancel).
test('spawn: a killed child\'s orphaned grandchild on the pipe does not hang the runtime', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('sh')}, ['-c', 'sleep 30 & wait']);
    setTimeout(() => c.kill('SIGKILL'), 300);
    c.on('exit', (code, signal) => { console.log(JSON.stringify({ code, signal })); });
    // No process.exit and no stdout consumer: the runtime must still DRAIN + exit.`;
  const f = prog(body);
  // No live-node reference here: with a piped stdout AND a forced-fork orphan, node
  // ITSELF blocks ~30s on some hosts, so it is not a clean timing oracle for this
  // fixture. The value contract (a signal-killed child is code=null + the signal)
  // is already pinned by the SIGKILL test above; this test guards the RUNTIME
  // draining. Without the reader-cancel on child exit, the orphaned sleep holds the
  // pipe, tjs's eager drain never sees EOF, and runLoader times out -> status null.
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, `hung (orphan pipe kept the loop alive)? stderr=${r.stderr}`);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { code: null, signal: 'SIGKILL' });
});

test('spawn: writing a command to a persistent shell via child.stdin delivers + EOF closes it (Bash-tool pattern)', (t) => {
  if (skipUnlessTjs(t)) return;
  // Claude Code's Bash tool feeds short commands to a persistent shell via stdin.
  // A tjs C bug (mod_streams.c: sync-complete writes returned JS_TRUE where the JS
  // sink expects a byte-count number → awaited an onwrite that never fires) hung
  // every such write. This spawns a real shell, writes a command, ends stdin, and
  // asserts the command ran and the process closed — i.e. delivery + EOF work.
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('sh')}, []);
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code) => console.log(JSON.stringify({ code, out: out.trim() })));
    c.stdin.write('echo STDIN-DELIVERED\\n');
    c.stdin.end();`;
  const f = prog(body);
  const r = runLoader(f); // runLoader has a timeout; a hang here fails the test
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim());
  assert.strictEqual(got.code, 0, 'shell exited cleanly (got EOF)');
  assert.strictEqual(got.out, 'STDIN-DELIVERED', 'the command reached the shell and ran');
});

test('spawn: child.stdin is a Node Writable (on/write/end callable) — the hook-runner pattern', (t) => {
  if (skipUnlessTjs(t)) return;
  // The bundle's hook runner does exactly this to a spawned child's stdin:
  //   stdin.on('error', …); stdin.write(json + '\n', 'utf8'); stdin.end()
  // A raw WHATWG-writable passthrough has none of those methods, so stdin.write
  // was undefined → "not a function" (the interactive SessionStart hook crash).
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('echo')}, ['ok']);
    const types = { on: typeof c.stdin.on, once: typeof c.stdin.once, write: typeof c.stdin.write, end: typeof c.stdin.end };
    let threw = null;
    try { c.stdin.on('error', () => {}); c.stdin.write('hi\\n', 'utf8'); c.stdin.end(); }
    catch (e) { threw = e.message; }
    c.on('close', () => console.log(JSON.stringify({ types, threw, notNull: c.stdin != null })));`;
  const f = prog(body);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(got.types, { on: 'function', once: 'function', write: 'function', end: 'function' });
  assert.strictEqual(got.threw, null, 'the hook-runner stdin pattern must not throw');
  assert.strictEqual(got.notNull, true);
});

test('spawnSync: stdin input echoes like node (cat)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const r = cp.spawnSync(${bin('cat')}, [], { input: 'PING123', encoding: 'utf8' });
    console.log(JSON.stringify({ status: r.status, out: r.stdout }));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawnSync: env passthrough matches node (printenv)', (t) => {
  if (skipUnlessTjs(t)) return;
  // Resolved, not hardcoded: this row said '/usr/bin/printenv', which does not
  // exist on the musl reference container (busybox puts printenv in /bin). It
  // did not fail there — spawnSync reports ENOENT in the RESULT rather than
  // throwing, so both the reference and the shim returned {status:null,out:''}
  // and the differential matched on two identical non-answers. The row was
  // green and vacuous on every alpine run. See resolveBin's comment.
  const printenv = resolveBin('printenv');
  assert.ok(printenv, `no 'printenv' on PATH (${process.env.PATH}) — cannot run the env-passthrough differential`);
  const body = `
    const cp = require('node:child_process');
    const r = cp.spawnSync(${JSON.stringify(printenv)}, ['CLODE_X'], { env: { CLODE_X: 'yes', HOME: process.env.HOME }, encoding: 'utf8' });
    console.log(JSON.stringify({ status: r.status, out: (r.stdout||'').trim() }));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawnSync: cwd matches node (pwd)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const os = require('node:os');
    const r = cp.spawnSync(${bin('pwd')}, [], { cwd: os.tmpdir(), encoding: 'utf8' });
    // normalize the macOS /private symlink both sides for a stable compare
    console.log(JSON.stringify({ status: r.status, endsWithTmp: /tmp\\/?$/.test((r.stdout||'').trim()) }));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('execFileSync: returns stdout string like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    console.log(cp.execFileSync(${bin('echo')}, ['xyz'], { encoding: 'utf8' }).trim());`;
  const f = prog(body);
  // Diff against the host-node oracle like the sibling rows, not a hardcoded literal.
  const node = require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim();
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), node);
});

test('execFileSync: nonzero exit throws with status like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    try { cp.execFileSync(${bin('sh')}, ['-c', 'exit 5']); console.log('NO_THROW'); }
    catch (e) { console.log(JSON.stringify({ status: e.status })); }`;
  const f = prog(body);
  const node = require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim();
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), node);
});

// A FAILING CHILD'S STDERR MUST REACH THE LOG. CI run 44460009323, dragonflybsd leg:
// build-tjs's runOut('cmake', ['--version']) — execFileSync with no stdio — failed
// because cmake could not load libcrypto.so.17, and the log said only `Error: Command
// failed: cmake`. Under node that same call prints the child's stderr on the parent's
// stderr (execFileSync's documented default when stdio is unspecified) AND puts it in
// the error message; the shim did neither, so the one line naming the cause was dropped
// on every leg that runs the build under tjs. Both halves, diffed against node, plus the
// explicit-stdio case where node does NOT forward (stderr stays in the message only).
test('execFileSync: a failing child\'s stderr reaches the parent stderr AND the error, like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const rows = {};
    try { cp.execFileSync(${bin('sh')}, ['-c', 'echo out; echo CAUSE_DEFAULT 1>&2; exit 3'], { encoding: 'utf8' }); rows.a = 'NO_THROW'; }
    catch (e) { rows.a = { message: e.message, status: e.status, signal: e.signal, stdout: e.stdout, stderr: e.stderr }; }
    try { cp.execFileSync(${bin('sh')}, ['-c', 'echo CAUSE_PIPED 1>&2; exit 4'], { stdio: 'pipe' }); rows.b = 'NO_THROW'; }
    catch (e) { rows.b = { message: e.message, status: e.status }; }
    rows.c = cp.execFileSync(${bin('sh')}, ['-c', 'echo ok; echo WARN_ON_SUCCESS 1>&2'], { encoding: 'utf8' });
    console.log(JSON.stringify(rows));`;
  const f = prog(body);
  const nodeRun = require('node:child_process').spawnSync(process.execPath, [f], { encoding: 'utf8' });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), JSON.parse(nodeRun.stdout.trim()));
  for (const [marker, forwarded] of [['CAUSE_DEFAULT', true], ['WARN_ON_SUCCESS', true], ['CAUSE_PIPED', false]]) {
    assert.strictEqual(nodeRun.stderr.includes(marker), forwarded, `oracle drifted on ${marker}: ${nodeRun.stderr}`);
    assert.strictEqual(r.stderr.includes(marker), forwarded,
      `${marker}: node ${forwarded ? 'forwards' : 'does not forward'} it to the parent stderr; the shim's stderr was:\n${r.stderr}`);
  }
});

test('spawnSync: ENOENT result shape matches node (full object, not just status)', (t) => {
  if (skipUnlessTjs(t)) return;
  // Node returns the launch failure as a RESULT (never throws): pid 0,
  // status/signal null, stdout/stderr undefined (dropped by JSON), output null,
  // error.code ENOENT. Diff the whole node-visible shape against the oracle.
  const body = `
    const cp = require('node:child_process');
    const r = cp.spawnSync('/no/such/binary_xyz', [], {});
    console.log(JSON.stringify({
      pid: r.pid, status: r.status, signal: r.signal,
      stdout: r.stdout, stderr: r.stderr, output: r.output,
      code: r.error && r.error.code,
    }));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  // Anchor the oracle so a node behavior change is loud, not silently absorbed.
  assert.deepStrictEqual(node, { pid: 0, status: null, signal: null, output: null, code: 'ENOENT' });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawnSync: timeout kills and reports like node (signal is a NAME, not a number)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const r = cp.spawnSync(${bin('sleep')}, ['5'], { timeout: 300 });
    console.log(JSON.stringify({
      statusNull: r.status === null,
      signal: r.signal,                 // must be a STRING name, never a raw int
      signalType: typeof r.signal,
      code: r.error && r.error.code,
    }));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  // Oracle anchor: node reports status null, signal STRING "SIGTERM", ETIMEDOUT.
  assert.strictEqual(node.statusNull, true);
  assert.strictEqual(node.signalType, 'string');
  assert.strictEqual(node.signal, 'SIGTERM');
  assert.strictEqual(node.code, 'ETIMEDOUT');
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  // Shape that MUST match node: status null on timeout, error code ETIMEDOUT,
  // and — the CRITICAL fix — signal reported as a STRING NAME, not the OS int.
  assert.strictEqual(out.statusNull, node.statusNull);
  assert.strictEqual(out.signalType, 'string', `signal must be a name string, got ${JSON.stringify(out.signal)} (${out.signalType})`);
  assert.strictEqual(out.code, node.code);
  // The child is killed with killSignal, node's default SIGTERM (txiki-spawn-options.patch). Before it the C primitive
  // always SIGKILLed, and an engine without the patch still does: that is the one route this row allows besides node's.
  const engineKillSignal = runLoader(prog('console.log(JSON.stringify((globalThis.__tjs_spawn_sync.options || []).includes("killSignal")))')).stdout.trim() === 'true';
  // On Windows there is no signal to send: libuv TerminateProcess()es whatever killSignal names, and node reports
  // killSignal's name, as the shim does (ci 48081381926: the row expected SIGKILL there and got node's SIGTERM).
  assert.strictEqual(out.signal, engineKillSignal || process.platform === 'win32' ? node.signal : 'SIGKILL');
});

// DIVERGENCE characterization (tjs-only — deliberately NOT diffed against node,
// the two differ BY DESIGN). The C primitive conflates a maxBuffer overrun with
// a timeout: both trip the same `timedOut` flag and SIGKILL the child. So the
// shim surfaces an over-maxBuffer child via the SAME ETIMEDOUT-shaped error it
// uses for a real timeout — NOT node's RangeError ERR_CHILD_PROCESS_STDIO_MAXBUFFER.
// This row pins that documented behavior so a future change to the conflation is loud.
test('spawnSync: maxBuffer overrun surfaces as the timeout error (tjs DIVERGENCE, not node RangeError)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    // Emit 10 bytes with a 4-byte cap -> overrun. In node this would be a
    // RangeError (ERR_CHILD_PROCESS_STDIO_MAXBUFFER); under the shim it comes
    // back as the conflated timeout error with code ETIMEDOUT.
    const r = cp.spawnSync(${bin('sh')}, ['-c', 'printf HELLOWORLD'], { maxBuffer: 4 });
    console.log(JSON.stringify({
      hasError: !!r.error,
      code: r.error && r.error.code,
      statusNull: r.status === null,
    }));`;
  const f = prog(body);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.strictEqual(out.hasError, true, 'overrun must set r.error under the shim');
  assert.strictEqual(out.code, 'ETIMEDOUT', 'overrun is surfaced via the conflated timeout error');
  assert.strictEqual(out.statusNull, true, 'a killed (overrun) child reports status null');
});

test('spawn: exit event + piped stdout resolve like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('echo')}, ['streamed']);
    let out = '';
    c.stdout.on('data', (d) => { out += d.toString(); });
    // The exit event is what this row checks: its code, and that it fires before 'close'. The OUTPUT is read at 'close',
    // once stdio has drained; read at 'exit' it races, under node as much as under tjs (spawn-close gate).
    let exitCode;
    c.on('exit', (code) => { exitCode = code; }); // spawn-close: records the code only; output is read at close
    c.on('close', (code) => { console.log(JSON.stringify({ code, exitCode, out: out.trim() })); });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  assert.deepStrictEqual(node, { code: 0, exitCode: 0, out: 'streamed' }, 'the reference: exit fired, before close');
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawn: nonzero exit code matches node', (t) => {
  if (skipUnlessTjs(t)) return;
  // Resolved, not hardcoded: this row said '/usr/bin/false', which exists on
  // macOS and does NOT exist on the musl reference container (busybox puts
  // false in /bin). There the REFERENCE side died first — cp.spawn's ENOENT
  // arrives as an unhandled 'error' event, so host node exited 1 and
  // execFileSync threw before the shim was ever consulted. Nothing about musl
  // or the shim was involved. See resolveBin's comment.
  const falseBin = resolveBin('false');
  assert.ok(falseBin, `no 'false' on PATH (${process.env.PATH}) — cannot run the nonzero-exit differential`);
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${JSON.stringify(falseBin)}, []);
    c.on('exit', (code) => { console.log(JSON.stringify({ code })); });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawn: ENOENT surfaces as an async error event, never a sync throw', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    let threw = false;
    try {
      const c = cp.spawn('/no/such/binary-xyz', []);
      c.on('error', (e) => { console.log(JSON.stringify({ threw, code: e.code })); });
      c.on('exit', () => { console.log(JSON.stringify({ threw, unexpectedExit: true })); });
    } catch (e) { threw = true; console.log(JSON.stringify({ threw, code: e.code })); }`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// Host-node parity for the FULL launch-failure lifecycle: on a spawn ENOENT
// node fires BOTH 'error' AND 'close' (order: error then close), 'close' with
// (code,signal)=(-2,null), and does NOT fire 'exit'. A caller using the
// 'close'-listener idiom must not hang. The fixture records the ordered event
// sequence and ends with a bounded self-timer that prints whatever fired — so
// if 'close' never came (a hang under the shim), the sequence would differ
// from node's and the deepStrictEqual would fail rather than the test timing
// out silently.
test("spawn launch failure: fires 'error' THEN 'close' (no 'exit'), args match node", (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const seq = [];
    const c = cp.spawn('/no/such/binary-xyz', []);
    c.on('error', (e) => { seq.push(['error', e.code]); });
    c.on('exit', (code, sig) => { seq.push(['exit', code, sig]); });
    c.on('close', (code, sig) => { seq.push(['close', code, sig]); });
    setTimeout(() => { console.log(JSON.stringify(seq)); }, 250);`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  // Sanity-anchor the oracle: node must show error then close(<libuv's ENOENT>, null), no exit.
  assert.deepStrictEqual(node, [['error', 'ENOENT'], ['close', UV_ENOENT, null]]);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('execFile (async, callback): stdout + exit code match node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    cp.execFile(${bin('echo')}, ['xyz'], { encoding: 'utf8' }, (err, stdout, stderr) => {
      console.log(JSON.stringify({ err: err ? err.code || err.message : null, stdout: stdout.trim(), stderr }));
    });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('exec (async, shell): stdout matches node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    cp.exec('echo shelled', { encoding: 'utf8' }, (err, stdout, stderr) => {
      console.log(JSON.stringify({ err: err ? err.code || err.message : null, stdout: stdout.trim(), stderr }));
    });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// Wall (Task 4, -p round-trip): the bundle spawns single command STRINGS with
// { shell: true } — `ps aux | grep …` (a pipeline) for IDE detection and the
// session-start hook. Without shell support the shim ENOENTs on a literal
// "ps ... | grep ..." path. With shell:true it must route through /bin/sh -c and
// produce node's observable stdout/exit.
test('spawn: shell:true runs a pipeline command string like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn('echo piped | cat', { shell: true });
    let out = '';
    c.stdout.on('data', (d) => { out += d.toString(); });
    c.on('close', (code) => { console.log(JSON.stringify({ code, out: out.trim() })); });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// Wall (Task 4): execa-style cleanup calls child.stdout.destroy() on the error
// path; the child stream wrappers must expose destroy() (emits 'close') so that
// cleanup doesn't throw `TypeError: not a function`.
test('spawn: child.stdout.destroy() is a function and emits close', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('echo')}, ['x']);
    const typ = typeof c.stdout.destroy;
    c.stdout.on('close', () => console.log(JSON.stringify({ typ, closed: true })));
    c.on('exit', () => c.stdout.destroy());`;
  const f = prog(body);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { typ: 'function', closed: true });
});

// Task 4b wall (the tjs-subscription-boot fix): execa/get-stream's collector
// (the staged bundle's `aLt`, confirmed by grepping the extracted cli.cjs)
// requires child.stdout to support pipe(), [Symbol.asyncIterator](), AND
// on('data') without dropping chunks — a bare EventEmitter (the old
// wrapReadable) had only on('data')/'end', so execa silently collected
// NOTHING from a spawned `security` read and the bundle read back "Not
// logged in" even on a real subscription. These three rows characterize all
// three consumption methods the shim's async child.stdout/stderr must now
// support, each diffed against the host-node oracle for the same fixture.
test('spawn: child.stdout.pipe(writable) collects data like node (execa/get-stream style)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const { Writable } = require('node:stream');
    const c = cp.spawn(${bin('echo')}, ['piped-data']);
    let out = '';
    const w = new Writable({ write(chunk, enc, cb) { out += chunk.toString(); cb(); } });
    w.on('finish', () => console.log(JSON.stringify({ out: out.trim() })));
    c.stdout.pipe(w);
    c.on('exit', () => c.stdout.on('end', () => w.end()));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.strictEqual(node.out, 'piped-data');
});

test('spawn: for await (const c of child.stdout) collects data like node (execa/get-stream style)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    (async () => {
      const c = cp.spawn(${bin('echo')}, ['iterated-data']);
      let out = '';
      for await (const chunk of c.stdout) out += chunk.toString();
      console.log(JSON.stringify({ out: out.trim() }));
    })();`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.strictEqual(node.out, 'iterated-data');
});

// Buffer-until-consumed: the consumer attaches its 'data' listener a
// MICROTASK after spawn() returns, not synchronously. A real child's stdout
// arrives via genuine async I/O (well beyond a microtask), so a late-attached
// listener must not miss it — the old wrapReadable emitted 'data' eagerly to
// whoever happened to be listening at read time, no buffering; this pins that
// the shim does not drop a chunk race like that.
test('spawn: child.stdout data is not dropped when the consumer attaches a tick late', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('echo')}, ['late-attach']);
    queueMicrotask(() => {
      let out = '';
      c.stdout.on('data', (d) => { out += d.toString(); });
      c.on('close', () => console.log(JSON.stringify({ out: out.trim() })));
    });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.strictEqual(node.out, 'late-attach');
});

test('bun-shim-style feature detection now patches (real functions, not {})', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const patched = [];
    for (const m of ['execFile','execFileSync','spawn','spawnSync','exec','execSync']) {
      const orig = cp[m];
      if (typeof orig !== 'function') continue;
      patched.push(m);
    }
    console.log(JSON.stringify(patched.sort()));`;
  const f = prog(body);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()),
    ['exec', 'execFile', 'execFileSync', 'execSync', 'spawn', 'spawnSync']);
});

// Numeric-fd stdio redirection (tjs Bash-tool wall): the bundle's Bash tool
// opens a log file via fs.promises.open() and passes the FileHandle's fd as
// child stdio ["pipe", fd, fd] so the subprocess writes stdout/stderr straight
// into the file; it then closes its OWN fd right after spawn, relying on the
// child having inherited its own dup. Under tjs this failed because tjs.spawn
// ignored a numeric fd (child output never reached the file → the tool returned
// empty / errored). Locks the full chain: fs.promises.open -> real fd ->
// spawn inherits the fd -> child writes -> parent reads the file back. Diffed
// against host node (which supports fd stdio natively).
test('spawn: numeric fd in stdio redirects child output to a file (Bash-tool pattern)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const fs = require('node:fs');
    const path = require('node:path');
    const os = require('node:os');
    (async () => {
      const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-fd-')), 'out.txt');
      const fh = await fs.promises.open(log, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND);
      // the writer is host node on every platform: on Windows Git's echo.exe (MSYS) wrote nothing to this O_APPEND
      // descriptor, under host node as under the shim (ci 49043372161), so the row measured echo, not the redirect
      const c = cp.spawn(${JSON.stringify(process.execPath)}, ['-e', 'process.stdout.write("redirected-to-fd")'],
        { stdio: ['pipe', fh.fd, fh.fd] });
      // LISTENER FIRST, THEN the await. '/bin/echo' is about as fast as a process gets,
      // and under load the await below can outlast it -- the child exits, 'exit' is
      // emitted with nobody listening, node does not replay it for a late listener, and
      // this program prints NOTHING and exits 0. The caller then parses '' and reports
      // 'Unexpected end of JSON input' from the NODE reference side, which is what made
      // it look like a shim or concurrency problem for two days. Attaching before the
      // await closes the window; the parent still drops its fd right after spawn, which
      // is the behaviour under test.
      const done = new Promise((res) => c.on('exit', res));
      await fh.close(); // parent drops its fd; child keeps the inherited dup
      await done;
      {
        // child.stdout must be null (fd redirected, no parent-side pipe)
        console.log(JSON.stringify({ stdoutNull: c.stdout === null, file: fs.readFileSync(log, 'utf8').trim() }));
      }
    })();`;
  const f = prog(body);
  // Parse through a helper that SAYS WHICH SIDE produced unparseable output and shows it.
  // This test flakes rarely and only under a full-suite run (2026-09-03/04, twice), and
  // its only symptom was a bare `Unexpected end of JSON input` — which names neither the
  // side nor the bytes, so every occurrence was undiagnosable after the fact. Two
  // hypotheses have already been disproven by measurement (a shared oracle-stage race;
  // file-level concurrency, six parallel runs all green), and the next occurrence should
  // cost evidence instead of another guess.
  const parse = (side, text, extra) => {
    try { return JSON.parse(String(text).trim()); } catch (e) {
      assert.fail(`${side} produced unparseable stdout (${e.message}).\n`
        + `  stdout (${String(text).length} bytes): ${JSON.stringify(String(text))}\n`
        + `  ${extra || ''}`);
    }
  };
  const nodeRun = require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' });
  const node = parse('the node reference run', nodeRun);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const got = parse('the tjs run', r.stdout, `status=${r.status} stderr=${JSON.stringify(r.stderr)}`);
  assert.deepStrictEqual(got, node);
  assert.strictEqual(node.file, 'redirected-to-fd');
});

// RECIPE G6: node's child_process OMITS an env key whose value is `undefined`
// entirely (verified against host node v26.3.0 by direct differential — see
// g6-env-fix-report.md); it does NOT stringify it. Every other primitive is
// stringified normally, including null ("null"), 0 ("0"), false ("false"),
// and '' (kept as an empty string, key still present). Before the fix, both
// spawn() (object handed to tjs.spawn, native env also stringifies blindly)
// and spawnSync() (`Object.entries(env).map(([k,v]) => \`${k}=${v}\`)`)
// turned an `undefined`-valued key into the literal string "undefined" — the
// G6 repro's `GIT_DIR: undefined` became `GIT_DIR=undefined` in the child,
// and `GIT_DIR=undefined git worktree list --porcelain` fails with
// `fatal: not a git repository: 'undefined'`.
const ENV_TYPES_SNIPPET = (spawnCall) => `
  const cp = require('node:child_process');
  function parseEnvDump(text) {
    const out = {};
    for (const line of text.split('\\n')) {
      if (!line) continue;
      const i = line.indexOf('=');
      if (i < 0) continue;
      out[line.slice(0, i)] = line.slice(i + 1);
    }
    return out;
  }
  const KEYS = ['A_UNDEF', 'B_NULL', 'C_ZERO', 'D_FALSE', 'E_EMPTY', 'KEEP'];
  function summarize(dump) {
    const o = {};
    for (const k of KEYS) {
      o[k + '_present'] = Object.prototype.hasOwnProperty.call(dump, k);
      o[k + '_value'] = dump[k];
    }
    return o;
  }
  const childEnv = {
    PATH: process.env.PATH,
    A_UNDEF: undefined,
    B_NULL: null,
    C_ZERO: 0,
    D_FALSE: false,
    E_EMPTY: '',
    KEEP: 'yes',
  };
  ${spawnCall}
`;

test('spawnSync: env omits undefined-valued keys, stringifies null/0/false/empty (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = ENV_TYPES_SNIPPET(`
    const r = cp.spawnSync(${bin('env')}, [], { env: childEnv, encoding: 'utf8' });
    console.log(JSON.stringify(summarize(parseEnvDump(r.stdout))));`);
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawn: env omits undefined-valued keys, stringifies null/0/false/empty (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = ENV_TYPES_SNIPPET(`
    const c = cp.spawn(${bin('env')}, [], { env: childEnv });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => { console.log(JSON.stringify(summarize(parseEnvDump(out)))); });`);
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// RECIPE G6: a failed spawn with 'pipe' stdio must still hand back REAL,
// already-ended stdout/stderr/stdin streams — never null — exactly as host
// node does (verified against node v24.18.1: c.stdout/stderr fire 'end' then
// 'close', readable=false, destroyed=true; c.stdin fires 'close',
// writable=false, destroyed=true; exitCode/signalCode land at the same
// (-2, null) the 'close' event carries). The shim used to hard-null every
// stdio slot on a launch failure regardless of what stdio was requested, so a
// caller that unconditionally does `child.stdout.on('end', …)` (execa's
// stream collectors do exactly this) got nothing back — a dangling
// listener/promise that never settled and kept the event loop alive after a
// bare, unresolvable command name failed to spawn (the RECIPE G6 hang).
test("spawn launch failure with pipe stdio: stdout/stderr fire 'end'+'close', stdin fires 'close', exitCode/signalCode set (matches node)", (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const seq = [];
    const c = cp.spawn('this-binary-does-not-exist-xyz', ['--version'], { stdio: ['pipe', 'pipe', 'pipe'] });
    c.on('error', (e) => seq.push(['error', e.code]));
    c.on('close', (code, sig) => seq.push(['close', code, sig]));
    c.stdout.on('end', () => seq.push(['stdout-end']));
    c.stdout.on('close', () => seq.push(['stdout-close']));
    c.stderr.on('end', () => seq.push(['stderr-end']));
    c.stderr.on('close', () => seq.push(['stderr-close']));
    c.stdin.on('close', () => seq.push(['stdin-close']));
    setTimeout(() => {
      console.log(JSON.stringify({
        seq,
        stdoutReadable: c.stdout.readable, stdoutDestroyed: c.stdout.destroyed,
        stdinWritable: c.stdin.writable, stdinDestroyed: c.stdin.destroyed,
        exitCode: c.exitCode, signalCode: c.signalCode,
      }));
    }, 250);`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  // Sanity-anchor the oracle: every event node fires must be present, streams
  // ended/destroyed, exitCode/signalCode carrying the close code.
  assert.deepStrictEqual(node.exitCode, UV_ENOENT);
  assert.deepStrictEqual(node.signalCode, null);
  assert.strictEqual(node.stdoutReadable, false);
  assert.strictEqual(node.stdoutDestroyed, true);
  assert.strictEqual(node.stdinWritable, false);
  assert.strictEqual(node.stdinDestroyed, true);
  const EXPECTED_EVENTS = ['error', 'close', 'stdout-end', 'stdout-close', 'stderr-end', 'stderr-close', 'stdin-close'];
  for (const ev of EXPECTED_EVENTS) {
    assert.ok(node.seq.some((e) => e[0] === ev), `node oracle missing ${ev}`);
  }
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const shim = JSON.parse(r.stdout.trim());
  // The flags/exitCode/signalCode must match EXACTLY.
  assert.strictEqual(shim.stdoutReadable, node.stdoutReadable);
  assert.strictEqual(shim.stdoutDestroyed, node.stdoutDestroyed);
  assert.strictEqual(shim.stdinWritable, node.stdinWritable);
  assert.strictEqual(shim.stdinDestroyed, node.stdinDestroyed);
  assert.strictEqual(shim.exitCode, node.exitCode);
  assert.strictEqual(shim.signalCode, node.signalCode);
  // The EVENT SET must match exactly — every event node fires, the shim must
  // also fire, and no extras. Exact INTERLEAVING is deliberately not asserted:
  // it is a microtask-scheduling implementation detail (this file's own
  // stream.cjs documents an analogous "load-sensitive" ordering flake), not an
  // observable contract any real caller depends on.
  const eventNames = (s) => s.seq.map((e) => e[0]).sort();
  assert.deepStrictEqual(eventNames(shim), eventNames(node));
  // What IS a real contract: 'error' must precede 'close' on the child, and
  // each stream's 'end' must precede its own 'close' — callers chain cleanup
  // off these orderings.
  const idx = (s, name) => s.seq.findIndex((e) => e[0] === name);
  for (const s of [shim, node]) {
    assert.ok(idx(s, 'error') < idx(s, 'close'), 'error must precede close');
    assert.ok(idx(s, 'stdout-end') < idx(s, 'stdout-close'), 'stdout end must precede stdout close');
    assert.ok(idx(s, 'stderr-end') < idx(s, 'stderr-close'), 'stderr end must precede stderr close');
  }
});

// 'ignore' stdio: node leaves stdout/stderr/stdin null on a launch failure
// (no pipe was ever requested) — matches the shim's pre-existing behavior,
// locked here so the pipe-stdio fix above doesn't regress it.
test('spawn launch failure with ignore stdio: stdout/stderr/stdin stay null (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn('this-binary-does-not-exist-xyz', ['--version'], { stdio: ['ignore', 'ignore', 'ignore'] });
    c.on('error', () => {});
    c.on('close', (code, sig) => {
      console.log(JSON.stringify({
        stdout: c.stdout, stderr: c.stderr, stdin: c.stdin,
        exitCode: c.exitCode, signalCode: c.signalCode,
      }));
    });`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  assert.deepStrictEqual(node, { stdout: null, stderr: null, stdin: null, exitCode: UV_ENOENT, signalCode: null });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// The actual RECIPE G6 regression: a program that spawns a bare,
// unresolvable command with pipe stdio, listens only for 'close' (the
// execa-style idiom), and never calls process.exit() must still DRAIN and
// exit — the dangling stdout/stderr/stdin streams from the failed launch must
// not keep the event loop alive. Before the fix this hung until runLoader's
// timeout (spawnSync's status/signal come back null on a timeout kill, never
// 0); after the fix the process drains promptly with exit code 0.
test('spawn launch failure: process DRAINS without process.exit (no dangling handle keeps the loop alive)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn('this-binary-does-not-exist-xyz', ['--version'], { stdio: ['pipe', 'pipe', 'pipe'] });
    c.on('error', () => {});
    c.stdout.on('data', () => {});
    c.stderr.on('data', () => {});
    c.on('close', () => { console.log('drained'); });`;
  const f = prog(body);
  const r = runLoader(f, [], { timeout: 8000 });
  assert.strictEqual(r.status, 0, `expected a clean drain, got status=${r.status} stderr=${r.stderr}`);
  assert.strictEqual(r.stdout.trim(), 'drained');
});

// RECIPE G6 root cause (a real, separately-verified leak — see
// child_process.cjs's wait().then handler comment): a child spawned with
// stdio:'pipe' whose caller never writes to / ends its stdin (the common
// shape for the bundle's git/sh context-gathering spawns, which have nothing
// to send) left the PARENT's end of that pipe's native handle open forever
// after the child exited — nothing in this file ever called the underlying
// stream's close()/abort() algorithm unless the caller did. Verified via the
// engine's own __tjs_dump_handles() introspection (not a hang-based test:
// a handful of such leaked handles do not, by themselves, block the tjs
// event loop from draining — confirmed empirically with up to 22 concurrent/
// sequential unclosed-stdin spawns exiting cleanly — but they are a real,
// unbounded-with-spawn-count resource leak matching what a live-process
// `lsof`/handle-dump diff on the actual G6 repro showed: ~15+ leaked
// `pipe ... ref=1 active=0` handles, one per 'pipe'-stdin spawn whose stdin
// went untouched).
test('spawn: an untouched pipe stdin does not leak its native handle after the child exits', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    function countPipes(dump) { return (dump.match(/^pipe /gm) || []).length; }
    async function spawnOne(i) {
      return new Promise((resolve) => {
        const c = cp.spawn(${bin('echo')}, ['hi', String(i)], { stdio: ['pipe', 'pipe', 'pipe'] });
        c.stdout.on('data', () => {});
        c.stderr.on('data', () => {});
        c.on('close', () => resolve());
        // deliberately never touch c.stdin, matching the bundle's git/sh spawns
      });
    }
    (async () => {
      const before = countPipes(globalThis.__tjs_dump_handles());
      for (let i = 0; i < 16; i++) { await spawnOne(i); }
      await new Promise((r) => setTimeout(r, 200));
      const after = countPipes(globalThis.__tjs_dump_handles());
      console.log(JSON.stringify({ before, after }));
    })();`;
  const f = prog(body);
  const r = runLoader(f, [], { timeout: 15000 });
  assert.strictEqual(r.status, 0, r.stderr);
  const { before, after } = JSON.parse(r.stdout.trim());
  assert.strictEqual(before, 0, 'unexpected pre-existing pipe handles');
  assert.strictEqual(after, 0, `expected no leaked pipe handles, found ${after}`);
});

// A caller that DOES write to and properly end() child.stdin must be
// completely unaffected by the child-exit cleanup (no double-close error, no
// missing 'finish'/'close' events) — the cleanup must be a no-op once the
// caller has already ended stdin itself.
test('spawn: an explicitly-ended pipe stdin still fires finish/close normally (cleanup is a no-op)', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const c = cp.spawn(${bin('cat')}, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const seq = [];
    c.stdin.on('finish', () => seq.push('finish'));
    c.stdin.on('close', () => seq.push('close'));
    c.stdin.write('hello');
    c.stdin.end();
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => {
      setTimeout(() => console.log(JSON.stringify({ seq, out })), 200);
    });`;
  const f = prog(body);
  const r = runLoader(f, [], { timeout: 10000 });
  assert.strictEqual(r.status, 0, r.stderr);
  const { seq, out } = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(seq, ['finish', 'close']);
  assert.strictEqual(out, 'hello');
});


// ---- stdio: 'inherit' -------------------------------------------------------
//
// MEASURED, CI run 35530707866, `tjs-slow / leg (netbsd-mips64eb)`. The leg failed
// having printed NOTHING between 19:04:52 and 19:05:48: no cmake configure output, no
// compiler output, no error message — a bare stack trace and `##[error]Process completed
// with exit code 1`. scripts/build-tjs.cjs runs every child through
// `execFileSync(cmd, args, { stdio: 'inherit' })`, and that leg runs build-tjs UNDER TJS.
// The cosmo leg, which runs it under node, showed the full compiler error.
//
// CAUSE, read in the source and then reproduced by hand against the v0.20260831.1
// bootstrap engine: spawnSync NEVER LOOKED AT `opts.stdio`. The C primitive always pipes,
// so every child's output was captured into a Buffer and dropped on the floor. A build
// that fails without saying why is its own defect — it is the reason the netbsd cause took
// a CI round-trip to find while cosmo's was legible on sight.
//
// The shim first REPLAYED (captured bytes written to the parent's fd after exit). Since
// 2026-11-22 the engine's spawner inherits for real (txiki-sync-spawn.patch, opts.stdio), and
// replay is only the route for an engine that predates it; the fd identity, the pty and the
// maxBuffer rows live in test/shim/node-shim-execve.test.cjs. These rows hold on either route.
test('spawnSync: stdio inherit reaches the PARENT\'s stdout/stderr, like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    cp.spawnSync(${bin('sh')}, ['-c', 'echo CHILD-OUT; echo CHILD-ERR 1>&2'], { stdio: 'inherit' });`;
  const f = prog(body);
  const node = require('node:child_process').spawnSync(process.execPath, [f], { encoding: 'utf8' });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(node.stdout, /CHILD-OUT/, 'the node reference must actually show it');
  assert.match(r.stdout, /CHILD-OUT/,
    "an inherited child's stdout vanished — a build under tjs prints no compiler output at all");
  assert.match(r.stderr, /CHILD-ERR/,
    "an inherited child's stderr vanished — this is how netbsd-mips64eb failed in silence");
});

test('execFileSync: a FAILING inherited child says why before it throws, like node', (t) => {
  if (skipUnlessTjs(t)) return;
  // The exact shape of the lost failure: cmake --build exits non-zero, and the compiler
  // error it printed is the only thing that explains it.
  const body = `
    const cp = require('node:child_process');
    try {
      cp.execFileSync(${bin('sh')}, ['-c', 'echo "fatal error: sys/syslog.h: No such file" 1>&2; exit 2'],
        { stdio: 'inherit' });
    } catch (e) { console.log('THREW'); }`;
  const f = prog(body);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /THREW/, 'a non-zero exit must still throw');
  assert.match(r.stderr, /fatal error: sys\/syslog\.h/,
    'the compiler output IS the diagnosis; losing it is what made the cross leg mute');
});

test("spawnSync: 'ignore' still ignores, and is not replayed by the inherit fix", (t) => {
  if (skipUnlessTjs(t)) return;
  const body = `
    const cp = require('node:child_process');
    const r = cp.spawnSync(${bin('sh')}, ['-c', 'echo LOUD; echo NOISY 1>&2'], { stdio: 'ignore' });
    console.log(JSON.stringify({ status: r.status, out: r.stdout, err: r.stderr }));`;
  const f = prog(body);
  const node = require('node:child_process').spawnSync(process.execPath, [f], { encoding: 'utf8' });
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!/LOUD/.test(r.stdout.replace(/\{.*\}/s, '')), 'an ignored child must stay silent');
  assert.ok(!/NOISY/.test(r.stderr), 'an ignored child must stay silent on stderr too');
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), JSON.parse(node.stdout.trim()),
    "node returns null for a slot it was told to ignore; so must the shim");
});

// PATH resolution of a bare name is node's (libuv's), via libexec/path-lookup.cjs: a NON-EXECUTABLE file and a
// DIRECTORY of the same name earlier on PATH are walked past (resolveExe used to take the first regular file, and the
// spawn then died EACCES where node ran the real one), and the PATH searched is the env HANDED to the spawn, not the
// parent's (spawnSync used to fall back to process.env whenever opts.env had no PATH).
test('spawn/spawnSync of a bare name: PATH from opts.env, non-executable file and directory skipped, like node', (t) => {
  if (skipUnlessTjs(t)) return;
  if (process.platform === 'win32') { t.skip('POSIX execute-bit semantics'); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-cp-path-'));
  fs.mkdirSync(path.join(root, 'a'));
  fs.writeFileSync(path.join(root, 'a', 'pltool'), '#!/bin/sh\necho WRONG-not-executable\n', { mode: 0o644 });
  fs.mkdirSync(path.join(root, 'b', 'pltool'), { recursive: true });
  fs.mkdirSync(path.join(root, 'c'));
  fs.writeFileSync(path.join(root, 'c', 'pltool'), '#!/bin/sh\necho right\n', { mode: 0o755 });
  const PATH = ['a', 'b', 'c'].map((d) => path.join(root, d)).join(':');
  const body = `
    const cp = require('node:child_process');
    const PATH = ${JSON.stringify(PATH)};
    const s = cp.spawnSync('pltool', [], { env: { PATH, HOME: process.env.HOME }, encoding: 'utf8' });
    const none = cp.spawnSync('pltool', [], { env: { HOME: '/' }, encoding: 'utf8' });
    const c = cp.spawn('pltool', [], { env: { PATH, HOME: process.env.HOME } });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code) => console.log(JSON.stringify({ sync: [s.status, s.stdout], none: none.error && none.error.code, async: [code, out] })));`;
  const f = prog(body);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8', env: { ...process.env, PATH: `${PATH}:${process.env.PATH}` } }).trim());
  assert.deepStrictEqual(node, { sync: [0, 'right\n'], none: 'ENOENT', async: [0, 'right\n'] }, 'the oracle itself');
  const r = runLoader(f, [], { env: { PATH: `${PATH}:${process.env.PATH}` } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

test('spawn: stdio slots >= 3 support pipe (duplex sync/info/lifeline) and numeric fd, like node', (t) => {
  if (skipUnlessTjs(t)) return;
  if (process.platform === 'win32') { t.skip('POSIX /bin/sh fd redirection'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-cp-extra-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const profile = path.join(dir, 'profile.txt');
  fs.writeFileSync(profile, 'bwrap-profile-ok');
  const body = `
    const cp = require('node:child_process');
    const fs = require('node:fs');
    const { Readable, Writable } = require('node:stream');
    const fd = fs.openSync(${JSON.stringify(profile)}, 'r');
    const script = 'printf "sync-ok" >&5; printf \\'{"child-pid":42}\\' >&6; read -r line <&7; cat <&9; printf ":%s" "$line"';
    const c = cp.spawn(${bin('sh')}, ['-c', script], {
      stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'pipe', 'pipe', 'pipe', 'ignore', fd],
    });
    fs.closeSync(fd);
    let out = '', err = '', s5 = '', s6 = '';
    const types = {
      s3: c.stdio[3],
      s4: c.stdio[4],
      s5R: c.stdio[5] instanceof Readable,
      s5W: c.stdio[5] instanceof Writable,
      s6R: c.stdio[6] instanceof Readable,
      s7W: c.stdio[7] instanceof Writable,
      s8: c.stdio[8],
      s9: c.stdio[9],
    };
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.stdio[5].on('data', (d) => { s5 += d; });
    c.stdio[6].on('data', (d) => { s6 += d; });
    c.stdio[7].unref();
    setTimeout(() => c.stdio[7].end('alive\\n'), 30);
    c.on('close', (code) => {
      console.log(JSON.stringify({ code, out, err, s5, s6, types }));
    });`;
  const f = prog(body);
  const nodeOut = require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' });
  const node = JSON.parse(nodeOut.trim());
  assert.deepStrictEqual(node, {
    code: 0,
    out: 'bwrap-profile-ok:alive',
    err: '',
    s5: 'sync-ok',
    s6: '{"child-pid":42}',
    types: { s3: null, s4: null, s5R: true, s5W: true, s6R: true, s7W: true, s8: null, s9: null },
  }, 'the oracle itself');
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});
