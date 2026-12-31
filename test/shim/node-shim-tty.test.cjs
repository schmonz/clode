'use strict';
// Characterization: node:tty + process stdio TTY behavior under tjs must match
// host node for the same fixture, run under a real PTY.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { skipUnlessTjs, LOADER, tjsPath } = require('../lib/node-shim-helper.cjs');
const { runLoaderPty, runNodePty, extractMark } = require('../lib/node-shim-tty-helper.cjs');

function fixture(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-tty-'));
  const f = path.join(dir, 'fx.cjs');
  fs.writeFileSync(f, body);
  return f;
}

test('isatty(0/1/2) is true under a PTY, matching host node', async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    const tty = require('node:tty');
    console.log('@@TTY@@' + JSON.stringify({
      i0: tty.isatty(0), i1: tty.isatty(1), i2: tty.isatty(2), i9: tty.isatty(9),
    }));
  `);
  const nodeOut = extractMark((await runNodePty(f, { ms: 12000 })).out);
  const tjsOut = extractMark((await runLoaderPty(f, { ms: 12000 })).out);
  assert.deepStrictEqual(tjsOut, nodeOut);
  assert.deepStrictEqual(tjsOut, { i0: true, i1: true, i2: true, i9: false });
});

test('process.stdout columns/rows/isTTY under an 80x24 PTY match host node', async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    console.log('@@TTY@@' + JSON.stringify({
      isTTY: process.stdout.isTTY === true,
      cols: process.stdout.columns, rows: process.stdout.rows,
      win: (process.stdout.getWindowSize ? process.stdout.getWindowSize() : null),
      colors: (process.stdout.hasColors ? process.stdout.hasColors() : null),
    }));
  `);
  const nodeOut = extractMark((await runNodePty(f, { cols: 80, rows: 24, ms: 12000 })).out);
  const tjsOut = extractMark((await runLoaderPty(f, { cols: 80, rows: 24, ms: 12000 })).out);
  assert.deepStrictEqual(tjsOut, nodeOut);
  assert.strictEqual(tjsOut.cols, 80);
  assert.strictEqual(tjsOut.rows, 24);
});

test('process.stdout color depth and count validation match host node under a PTY', async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    const stream = process.stdout;
    const xterm = { TERM: 'xterm-256color' };
    const truecolor = { COLORTERM: 'truecolor' };
    if (process.argv[2] === 'host' && process.platform === 'darwin') {
      const assert = require('node:assert/strict');
      assert.equal(stream.getColorDepth({ TERM: 'dumb' }), 1);
      assert.equal(stream.hasColors({ NO_COLOR: '1' }), false);
      assert.equal(stream.getColorDepth({ NO_COLOR: '1', FORCE_COLOR: '2' }), 8);
      assert.equal(stream.hasColors(257, { TERM: 'xterm-256color' }), false);
      assert.throws(() => stream.hasColors(1), { code: 'ERR_OUT_OF_RANGE' });
    }

    const cases = {
      'inherited depth': () => stream.getColorDepth(),
      'inherited default count': () => stream.hasColors(),
      'explicit empty env': () => stream.getColorDepth({}),
      'empty env alone': () => stream.hasColors({}),
      'TERM=dumb': () => stream.getColorDepth({ TERM: 'dumb', ...truecolor }),
      'TERM=xterm-256color': () => stream.getColorDepth(xterm),
      'COLORTERM=truecolor': () => stream.getColorDepth(truecolor),
      'COLORTERM=24bit': () => stream.getColorDepth({ COLORTERM: '24bit' }),
      'TERM containing truecolor': () => stream.getColorDepth({ TERM: 'xterm-truecolor' }),
      'TERM with basic colors': () => stream.getColorDepth({ TERM: 'screen-256color' }),
      'TERM with known truecolor': () => stream.getColorDepth({ TERM: 'xterm-kitty' }),
      'known TERM is case-insensitive': () => stream.getColorDepth({ TERM: 'XTERM-KITTY' }),
      'generic COLORTERM': () => stream.getColorDepth({ COLORTERM: 'yes' }),
      'Apple Terminal': () => stream.getColorDepth({ TERM_PROGRAM: 'Apple_Terminal' }),
      'iTerm 2': () => stream.getColorDepth({ TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '2.9' }),
      'iTerm 3': () => stream.getColorDepth({ TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.0' }),
      'tmux': () => stream.getColorDepth({ TMUX: '1' }),
      'CI takes priority over TERM': () => stream.getColorDepth({ CI: '', ...xterm }),
      'GitHub Actions': () => stream.getColorDepth({ CI: '', GITHUB_ACTIONS: '' }),
      'GitLab CI': () => stream.getColorDepth({ CI: '1', GITLAB_CI: '1' }),
      'Azure Pipelines': () => stream.getColorDepth({ CI: '1', TF_BUILD: '', AGENT_NAME: '' }),
      'TeamCity 9.0': () => stream.getColorDepth({ TEAMCITY_VERSION: '9.0.1' }),
      'TeamCity 9.1': () => stream.getColorDepth({ TEAMCITY_VERSION: '9.1.0' }),
      'NO_COLOR=1': () => stream.getColorDepth({ NO_COLOR: '1', ...xterm }),
      'NO_COLOR=0': () => stream.getColorDepth({ NO_COLOR: '0', ...xterm }),
      'NODE_DISABLE_COLORS': () => stream.getColorDepth({ NODE_DISABLE_COLORS: '1', ...truecolor }),
      'empty disable flags': () => stream.getColorDepth({ NO_COLOR: '', NODE_DISABLE_COLORS: '', ...xterm }),
      'FORCE_COLOR=0': () => stream.getColorDepth({ FORCE_COLOR: '0', ...truecolor }),
      'FORCE_COLOR=1': () => stream.getColorDepth({ FORCE_COLOR: '1', ...truecolor }),
      'FORCE_COLOR=2': () => stream.getColorDepth({ FORCE_COLOR: '2', ...truecolor }),
      'FORCE_COLOR=3': () => stream.getColorDepth({ FORCE_COLOR: '3', TERM: 'dumb' }),
      'FORCE_COLOR empty': () => stream.getColorDepth({ FORCE_COLOR: '' }),
      'FORCE_COLOR true': () => stream.getColorDepth({ FORCE_COLOR: 'true' }),
      'FORCE_COLOR invalid': () => stream.getColorDepth({ FORCE_COLOR: '4', ...truecolor }),
      'FORCE_COLOR overrides disable flags': () =>
        stream.getColorDepth({ NO_COLOR: '1', NODE_DISABLE_COLORS: '1', FORCE_COLOR: '2' }),
      'disabled env alone': () => stream.hasColors({ NO_COLOR: '1' }),
      '256-color env alone': () => stream.hasColors(xterm),
      'minimum count': () => stream.hasColors(2, { NO_COLOR: '1' }),
      'above disabled depth': () => stream.hasColors(3, { NO_COLOR: '1' }),
      '16 exact': () => stream.hasColors(16, { FORCE_COLOR: '1' }),
      'above 16': () => stream.hasColors(17, { FORCE_COLOR: '1' }),
      '256 exact': () => stream.hasColors(256, xterm),
      'above 256': () => stream.hasColors(257, xterm),
      '24-bit exact': () => stream.hasColors(2 ** 24, truecolor),
      'above 24-bit': () => stream.hasColors(2 ** 24 + 1, truecolor),
      'maximum safe count': () => stream.hasColors(Number.MAX_SAFE_INTEGER),
      'unsafe count': () => stream.hasColors(Number.MAX_SAFE_INTEGER + 1),
      'count 1': () => stream.hasColors(1),
      'count 0': () => stream.hasColors(0),
      'fractional count': () => stream.hasColors(16.5),
      'NaN count': () => stream.hasColors(NaN),
      'infinite count': () => stream.hasColors(Infinity),
      'string count': () => stream.hasColors('16'),
      'null count': () => stream.hasColors(null),
      'undefined count with explicit env': () => stream.hasColors(undefined, xterm),
      'object count with explicit env': () => stream.hasColors({}, xterm),
      'inherited flags after explicit calls': () => [process.env.NO_COLOR, process.env.FORCE_COLOR, process.env.TERM],
    };
    const results = {};
    for (const [name, check] of Object.entries(cases)) {
      try {
        results[name] = check();
      } catch (error) {
        results[name] = [error.name, error.code ?? null];
      }
    }
    console.log('@@TTY@@' + JSON.stringify(results));
  `);
  t.after(() => fs.rmSync(path.dirname(f), { recursive: true, force: true }));
  const opts = { env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '3' } };
  const nodeRun = await runNodePty(f, { ...opts, args: [f, 'host'] });
  const shimRun = await runLoaderPty(f, opts);
  assert.strictEqual(nodeRun.code, 0, nodeRun.out);
  assert.strictEqual(shimRun.code, 0, shimRun.out);
  const nodeOut = extractMark(nodeRun.out);
  const tjsOut = extractMark(shimRun.out);
  assert.ok(nodeOut, nodeRun.out);
  assert.ok(tjsOut, shimRun.out);
  assert.strictEqual(nodeOut['inherited depth'], 24);
  assert.deepStrictEqual(tjsOut, nodeOut);
});

test('process.stdout emits resize with updated columns on SIGWINCH', async (t) => {
  if (skipUnlessTjs(t)) return;
  // SIGWINCH is not a Windows signal, and node itself emits no stdout 'resize'
  // via node-pty's p.resize() under ConPTY (the nodeOut assertion fails there
  // too) — this is a platform-absent capability, not a shim divergence.
  if (process.platform === 'win32') { t.skip('SIGWINCH/resize N/A on Windows ConPTY (node emits none either)'); return; }
  // The fixture prints @@READY@@ AFTER its resize listener is registered, so the
  // driver resizes only once the child is actually listening — no guess that
  // "700ms is enough to boot".
  const f = fixture(`
    process.stdout.on('resize', () => {
      console.log('@@TTY@@' + JSON.stringify({ cols: process.stdout.columns }));
    });
    console.log('@@READY@@');
    setInterval(() => {}, 1000); // stay alive for the resize
  `);
  const { loadPty } = require('../lib/node-shim-tty-helper.cjs');
  const pty = loadPty();
  // Condition-based waiting, NOT fixed timers: a tjs child's PTY stdout can
  // surface with large, variable latency (the child prints at t=0 but the line
  // may not reach the master for >1s), so the old "resize@700ms, read-then-
  // kill@2500ms" raced the flush and flaked under load — the resize line often
  // arrived AFTER the kill. Here we resize once the child signals READY, then
  // resolve the instant the resize line arrives (or after a generous cap that
  // only trips on a real failure). SIGWINCH delivery + the resize event both
  // work under tjs; only the flush timing was fragile.
  const CAP_MS = 20000;
  const run = (cmd, args) => new Promise((resolve) => {
    const p = pty.spawn(cmd, args, { name: 'xterm-256color', cols: 80, rows: 24, env: process.env });
    let out = '';
    let resized = false;
    let settled = false;
    const finish = () => { if (settled) return; settled = true; clearTimeout(cap); try { p.kill(); } catch { /* */ } resolve(out); };
    p.onData((d) => {
      out += d;
      if (!resized && out.includes('@@READY@@')) { resized = true; try { p.resize(100, 30); } catch { /* */ } }
      if (/@@TTY@@\{"cols":100\}/.test(out)) finish();
    });
    const cap = setTimeout(finish, CAP_MS); // only trips on genuine failure
  });
  const { LOADER, tjsPath } = require('../lib/node-shim-helper.cjs');
  const nodeOut = await run(process.execPath, [f]);
  const tjsOut = await run(tjsPath(), ['run', LOADER, f]);
  assert.match(nodeOut, /@@TTY@@\{"cols":100\}/);
  assert.match(tjsOut, /@@TTY@@\{"cols":100\}/);
});

test('process.stdin isTTY + setRawMode toggles isRaw, matching host node', async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    const before = process.stdin.isRaw === true;
    process.stdin.setRawMode(true);
    const during = process.stdin.isRaw === true;
    process.stdin.setRawMode(false);
    console.log('@@TTY@@' + JSON.stringify({ isTTY: process.stdin.isTTY === true, before, during }));
  `);
  const nodeOut = extractMark((await runNodePty(f, { ms: 12000 })).out);
  const tjsOut = extractMark((await runLoaderPty(f, { ms: 12000 })).out);
  assert.deepStrictEqual(tjsOut, nodeOut);
  assert.deepStrictEqual(tjsOut, { isTTY: true, before: false, during: true });
});

test('process.stdin delivers raw keystrokes in order, matching host node', async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    let got = '';
    process.stdin.on('data', (d) => {
      got += d;
      if (got.length >= 3) {
        const hex = Buffer.from(got, 'utf8').toString('hex');
        console.log('@@TTY@@' + JSON.stringify({ hex }));
        process.exit(0);
      }
    });
    process.stdin.resume();
    // Raw mode + listener are live: signal readiness so the driver writes only
    // now (not on a fixed timer a loaded boot can outrun — see the pty helper).
    console.log('@@READY@@');
  `);
  const nodeOut = extractMark((await runNodePty(f, { input: 'xyz', readyMark: '@@READY@@', ms: 12000 })).out);
  const tjsOut = extractMark((await runLoaderPty(f, { input: 'xyz', readyMark: '@@READY@@', ms: 12000 })).out);
  assert.deepStrictEqual(tjsOut, nodeOut);
  assert.deepStrictEqual(tjsOut, { hex: '78797a' }); // 'xyz'
});

// Characterization for the streaming-utf8-decode fix (Finding 1): the 4-byte
// emoji U+1F642 (bytes F0 9F 99 82) is written to the PTY as TWO separate
// writes ~500ms apart, so the shim's async pump necessarily delivers it as two
// chunks. Each write is a raw Buffer (bypassing node-pty's string encoding, see
// its CustomWriteStream.write: `typeof data === 'string' ? Buffer.from(data,
// encoding) : Buffer.from(data)`) so the exact split bytes reach the pty fd
// untouched. A persistent decoder must reassemble the sequence across the two
// pump reads instead of emitting U+FFFD for the dangling lead bytes.
test('a UTF-8 char split across two PTY writes reassembles via streaming decode, matching host node', async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    let got = '';
    process.stdin.on('data', (d) => {
      got += d;
      if (got.length > 0) {
        const hex = Buffer.from(got, 'utf8').toString('hex');
        console.log('@@TTY@@' + JSON.stringify({ got, hex }));
        process.exit(0);
      }
    });
    // Signal readiness (raw mode set + listener attached) so the harness writes
    // only AFTER we can receive. Without this, a slow/loaded child boot lets the
    // first write land while the pty is still in COOKED mode, so the leading bytes
    // are line-disciplined away — a load-sensitive race (surfaced on NetBSD under
    // the full fidelity suite), not a shim bug: the split-UTF-8 decode is correct.
    console.log('@@READY@@');
  `);
  const { loadPty } = require('../lib/node-shim-tty-helper.cjs');
  const { LOADER, tjsPath } = require('../lib/node-shim-helper.cjs');
  const pty = loadPty();
  const emoji = Buffer.from('\u{1F642}', 'utf8'); // f0 9f 99 82 ('🙂')
  const run = (cmd, args) => new Promise((resolve) => {
    const p = pty.spawn(cmd, args, { name: 'xterm-256color', cols: 80, rows: 24, env: process.env });
    let out = '';
    let done = false;
    let armed = false;
    const finish = () => { if (done) return; done = true; try { p.kill(); } catch { /* */ } resolve(out); };
    p.onData((d) => {
      out += d;
      // Write the split char only AFTER the child says it is ready (raw mode +
      // listener), then split across two chunks with a gap so the streaming
      // decoder must hold the incomplete leading bytes across a chunk boundary.
      if (!armed && out.includes('@@READY@@')) {
        armed = true;
        try { p.write(emoji.subarray(0, 2)); } catch { /* */ }
        setTimeout(() => { try { p.write(emoji.subarray(2, 4)); } catch { /* */ } }, 200);
      }
    });
    p.onExit(finish);
    setTimeout(finish, 12000);
  });
  const nodeOut = extractMark(await run(process.execPath, [f]));
  const tjsOut = extractMark(await run(tjsPath(), ['run', LOADER, f]));
  assert.deepStrictEqual(tjsOut, nodeOut);
  assert.deepStrictEqual(tjsOut, { got: '\u{1F642}', hex: 'f09f9982' });
});

// Characterization for the _read()-starts-the-pump fix (Finding 2): touching
// process.stdin with ONLY an 'on(data)' listener — no resume(), no
// setRawMode(true) — must still start the async fd-0 pump. The shim's base
// Readable.on() calls this._read() on the first 'data' listener (stream.cjs),
// and ReadStream._read() now starts the pump; before the fix ReadStream passed
// a no-op read() to the base constructor and this trigger did nothing. Runs in
// cooked (non-raw) mode, so the input needs a trailing newline for the PTY
// line discipline to release it to the reading process.
test("process.stdin fires 'data' from on() alone, without resume()/setRawMode, matching host node", async (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    process.stdin.on('data', (d) => {
      const hex = Buffer.from(d).toString('hex');
      console.log('@@TTY@@' + JSON.stringify({ hex }));
      process.exit(0);
    });
  `);
  // Cooked (non-raw) mode: the PTY line discipline releases input only on its
  // line terminator — LF on POSIX, CR on Windows ConPTY console line-input. Send
  // the platform's terminator so the line completes for both readers (the fixture
  // hardcoding '\n' was the POSIX-only assumption).
  const input = process.platform === 'win32' ? 'ab\r' : 'ab\n';
  const nodeOut = extractMark((await runNodePty(f, { input, inputDelayMs: 500, ms: 12000 })).out);
  const tjsOut = extractMark((await runLoaderPty(f, { input, inputDelayMs: 500, ms: 12000 })).out);
  assert.deepStrictEqual(tjsOut, nodeOut);   // load-bearing: the shim matches host node
  if (process.platform === 'win32') {
    // Assert delivery + shim/node parity without hardcoding the exact Windows
    // terminator bytes (CR may arrive as 0d or be translated); 'ab' must lead.
    assert.ok(tjsOut && /^6162/.test(tjsOut.hex), `expected 'ab'+terminator, got ${JSON.stringify(tjsOut)}`);
  } else {
    assert.deepStrictEqual(tjsOut, { hex: '61620a' }); // 'ab\n'
  }
});

// Characterization/regression lock: merely READING tjs.stdout/tjs.stderr/
// tjs.stdin (as the old isatty(fd) implementation did) lazily constructs tjs's
// async libuv stream wrapper for that fd, which as a side effect flips the fd
// to O_NONBLOCK. That breaks writeSyncFd's blocking short-write loop: a
// process.stdout.write() bigger than the pipe's kernel buffer (~64KB) then
// throws EUNKNOWN / short-writes instead of blocking, silently losing bytes.
// This is exactly the -p path's shape: chalk/supports-color calls
// tty.isatty(1) at module load, then a later large stdout.write must still
// land in full. Runs under a real PIPE (runLoader), NOT a PTY — the bug only
// manifests on the non-terminal fast path. Must stay green: this test is RED
// on the pre-fix isatty() (reads tjs.stdout/tjs.stderr/tjs.stdin) and GREEN
// once isatty() decides via the side-effect-free fstat/S_IFCHR check instead.
test('a large process.stdout.write after isatty(1) still lands in full under a pipe (regression: isatty must not flip fd to O_NONBLOCK)', (t) => {
  if (skipUnlessTjs(t)) return;
  const N = 512 * 1024;
  const f = fixture(`
    const tty = require('node:tty');
    tty.isatty(1);
    tty.isatty(2);
    tty.isatty(0);
    const payload = 'A'.repeat(${N});
    process.stdout.write(payload);
    process.stdout.write('@@LEN@@' + payload.length + '\\n');
  `);
  const opts = { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 };
  const nodeR = spawnSync(process.execPath, [f], opts);
  const tjsR = spawnSync(tjsPath(), ['run', LOADER, f], opts);
  assert.strictEqual(nodeR.status, 0, `host node stderr: ${nodeR.stderr}`);
  assert.strictEqual(tjsR.status, 0, `tjs stderr: ${tjsR.stderr}`);
  assert.ok(!/EUNKNOWN/.test(tjsR.stderr), `tjs stderr contained EUNKNOWN: ${tjsR.stderr}`);
  const nodeAcount = (nodeR.stdout.match(/A/g) || []).length;
  const tjsAcount = (tjsR.stdout.match(/A/g) || []).length;
  assert.strictEqual(nodeAcount, N, 'host node baseline: full payload landed');
  assert.strictEqual(tjsAcount, N, 'tjs: full payload must land, not short-write/throw');
  assert.match(nodeR.stdout, new RegExp(`@@LEN@@${N}`));
  assert.match(tjsR.stdout, new RegExp(`@@LEN@@${N}`));
});

test('process.stdin paused mode: on(readable)+read() delivers bytes, matching host node', async (t) => {
  if (skipUnlessTjs(t)) return;
  // Ink drives stdin in PAUSED mode (an 'readable' listener + read() loop, not
  // flowing 'data') — see the bundle's suspendStdin/resumeStdin. The shim's base
  // Readable is flowing-only; tty.ReadStream adds a real paused-mode buffer.
  const f = fixture(`
    process.stdin.setRawMode(true);
    let got = '';
    process.stdin.on('readable', () => {
      let c;
      while ((c = process.stdin.read()) !== null) {
        got += Buffer.isBuffer(c) ? c.toString('latin1') : c;
        if (got.length >= 3) {
          console.log('@@TTY@@' + JSON.stringify({ hex: Buffer.from(got, 'latin1').toString('hex') }));
          process.exit(0);
        }
      }
    });
    // Raw mode + paused-mode reader are live: signal readiness so the driver
    // writes only now (not on a fixed timer a loaded boot can outrun).
    console.log('@@READY@@');
  `);
  const nodeOut = extractMark((await runNodePty(f, { input: 'xyz', readyMark: '@@READY@@', ms: 12000 })).out);
  const tjsOut = extractMark((await runLoaderPty(f, { input: 'xyz', readyMark: '@@READY@@', ms: 12000 })).out);
  assert.deepStrictEqual(tjsOut, nodeOut);
  assert.deepStrictEqual(tjsOut, { hex: '78797a' }); // 'xyz'
});
