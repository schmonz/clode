'use strict';
// tui-screen.cjs --script: a frame per scripted step, captured when output settles.
//
// The multi-frame harness is the instrument every CellSegmenter phase-5 session gate
// judges quaude with, so this file tests the INSTRUMENT, two ways:
//
//   1. PURE. parseArgs() of the script flags, parseScript()'s refusals, and
//      settleVerdict() -- the one decision "is this step's frame ready?". The last
//      pins the defect the first draft of the settle loop had: it measured quiet from
//      the last output BEFORE the step, so right after a keystroke the previous frame's
//      quiet already counted and the "settled" frame was taken before the TUI echoed
//      the key (see the RED row below).
//
//   2. A FAKE TUI under a real pty: a node child that paints on a delay, echoes each
//      keystroke late, reports its size on a resize, and never exits -- driven through
//      e2e-pty.cjs's captureSession(), the same call the gates make. No Claude Code
//      build, no network, no credentials. Skipped when the PTY harness is absent, and on
//      Windows (see ptyGroupSkip).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, parseScript, settleVerdict, SCRIPT_DEFAULTS, stopChild, snapshotTree, screenText } = require('../lib/tui-screen.cjs');
const { captureSession } = require('../lib/e2e-pty.cjs');
const { sandbox } = require('../lib/e2e.cjs');
const { frameShows, rowText } = require('../lib/frame-diff.cjs');
const { ptyHarnessSkipReason } = require('../lib/live-frame-gate.cjs');

const hex = (s) => Buffer.from(s, 'utf8').toString('hex');

// ---- 1. pure ---------------------------------------------------------------

test('parseArgs: the script flags parse, and --script implies --cells', () => {
  const o = parseArgs(['0', '--script', '/tmp/s.json', '--settle-ms', '300', '--max-settle-ms', '5000',
    '--boot-settle-ms', '2000', '--boot-max-ms', '9000', '--rows', '8', '--cols', '40', '--', 'prog', 'a']);
  assert.strictEqual(o.script, '/tmp/s.json');
  assert.strictEqual(o.settleMs, 300);
  assert.strictEqual(o.maxSettleMs, 5000);
  assert.strictEqual(o.bootSettleMs, 2000);
  assert.strictEqual(o.bootMaxMs, 9000);
  assert.strictEqual(o.cells, true, 'a script emits cell frames; there is no text form of a frame sequence');
  assert.deepStrictEqual([o.rows, o.cols], [8, 40]);
  assert.deepStrictEqual(o.cmd, ['prog', 'a']);
});

test('parseArgs: an unflagged script run takes the measured defaults', () => {
  const o = parseArgs(['0', '--script', '/tmp/s.json', '--', 'prog']);
  assert.deepStrictEqual(
    { settleMs: o.settleMs, maxSettleMs: o.maxSettleMs, bootSettleMs: o.bootSettleMs, bootMaxMs: o.bootMaxMs },
    SCRIPT_DEFAULTS);
  for (const [k, v] of Object.entries(SCRIPT_DEFAULTS)) assert.ok(Number.isInteger(v) && v > 0, `${k} = ${v}`);
  assert.ok(SCRIPT_DEFAULTS.maxSettleMs > SCRIPT_DEFAULTS.settleMs && SCRIPT_DEFAULTS.bootMaxMs > SCRIPT_DEFAULTS.bootSettleMs,
    'a cap below its own quiet window could never report a frame settled');
});

test('settleVerdict: a step whose until-text is not on screen does not settle on quiet alone', () => {
  const base = { now: 5000, since: 1000, lastOut: 2000, quietMs: 800, maxMs: 15000, needOutput: true };
  assert.strictEqual(settleVerdict({ ...base, shown: true }), 'settled');
  assert.strictEqual(settleVerdict({ ...base, shown: false }), 'wait', 'the reply has not painted: keep waiting');
  assert.strictEqual(settleVerdict({ ...base, now: 16001, shown: false }), 'timeout', 'and the cap still ends it');
  assert.strictEqual(settleVerdict(base), 'settled', 'a step without until is unchanged');
});

test('parseScript: until rides a send step, and nothing else', () => {
  assert.deepStrictEqual(parseScript([{ label: 'send', send: '0d', until: 'end.' }]),
    [{ label: 'send', send: '0d', until: 'end.' }]);
  assert.throws(() => parseScript([{ label: 's', send: '0d', until: '' }]), /until must be non-empty text/);
  assert.throws(() => parseScript([{ label: 'r', resize: '60x30', until: 'x' }]), /until belongs to a send step/);
  assert.throws(() => parseScript([{ label: 'w', wait: 100, until: 'x' }]), /until belongs to a send step/);
});

test('parseArgs: --then-hex needs its @DELAY, and --signal delivers NAME@DELAY', () => {
  // Without a delay the keystrokes went at spawn (setTimeout with NaN), which is how
  // e2e-ctrlz-tui typed its marker before its own Ctrl-Z for as long as it existed.
  assert.throws(() => parseArgs(['9', '--then-hex', '6869', '--', 'prog']), /--then-hex 6869: needs @DELAY/);
  const o = parseArgs(['9', '--then-hex', '1a@6', '--signal', 'SIGCONT@7.5', '--', 'prog']);
  assert.deepStrictEqual(o.signals, [[7.5, 'SIGCONT']]);
  assert.strictEqual(o.sends[0][0], 6);
  for (const bad of ['CONT@1', 'SIGCONT', 'SIGCONT@soon']) {
    assert.throws(() => parseArgs(['9', '--signal', bad, '--', 'prog']), /--signal .*: want NAME@DELAY/);
  }
});

test('parseArgs: a limit that is not a positive integer is refused (NaN would never settle nor time out)', () => {
  for (const [flag, v] of [['--settle-ms', 'soon'], ['--max-settle-ms', '0'], ['--boot-settle-ms', '-5'], ['--boot-max-ms', '1.5']]) {
    assert.throws(() => parseArgs(['0', '--script', '/tmp/s.json', flag, v, '--', 'prog']),
      new RegExp(`${flag} must be a positive integer of milliseconds, not "${v.replace('.', '\\.')}"`));
  }
});

test('parseArgs: without --script nothing changes (single frame, text unless --cells)', () => {
  const o = parseArgs(['12', '--send-hex', '0d', '--resize', '60x30@4', '--', 'prog']);
  assert.strictEqual(o.script, null);
  assert.strictEqual(o.cells, false);
  assert.strictEqual(o.secs, 12);
  assert.deepStrictEqual(o.resizes, [[4, 60, 30]]);
  assert.strictEqual(o.sends.length, 1);
});

test('parseScript: send, resize and wait steps normalise; bad scripts are refused by name', () => {
  const steps = parseScript([
    { label: 'type', send: hex('hi') },
    { label: 'shrink', resize: '60x30' },
    { label: 'pause', wait: 250 },
  ]);
  assert.deepStrictEqual(steps, [
    { label: 'type', send: hex('hi') },
    { label: 'shrink', resize: { cols: 60, rows: 30 } },
    { label: 'pause', wait: 250 },
  ]);
  const refuse = (s, re) => assert.throws(() => parseScript(s), re);
  refuse({}, /must be a JSON array/);
  refuse([], /no steps/);
  refuse([{ send: '0d' }], /step 0 needs a non-empty string label/);
  refuse([{ label: 'boot', send: '0d' }], /"boot" is the boot frame's label/);
  refuse([{ label: 'a', send: '0d' }, { label: 'a', send: '0d' }], /label "a" is used twice/);
  refuse([{ label: 'a', send: '0d', wait: 5 }], /exactly one of send, resize, signal, wait/);
  refuse([{ label: 'a' }], /exactly one of send, resize, signal, wait/);
  refuse([{ label: 'a', send: '0d', note: 'x' }], /unknown key "note"/);
  refuse([{ label: 'a', send: 'xyz' }], /send must be an even-length hex string/);
  refuse([{ label: 'a', send: '' }], /send must be an even-length hex string/);
  refuse([{ label: 'a', resize: '60by30' }], /resize must be "COLSxROWS"/);
  refuse([{ label: 'a', resize: '0x30' }], /resize must be "COLSxROWS"/);
  refuse([{ label: 'a', wait: -1 }], /wait must be a positive integer/);
  refuse([{ label: 'a', signal: 'CONT' }], /signal must be a name like "SIGCONT"/);
  refuse([{ label: 'a', signal: 'SIGCONT', send: '0d' }], /exactly one of send, resize, signal, wait/);
  refuse([{ label: 'a', signal: 'SIGCONT', until: 'x' }], /until belongs to a send step/);
  assert.deepStrictEqual(parseScript([{ label: 'fg', signal: 'SIGCONT' }]), [{ label: 'fg', signal: 'SIGCONT' }]);
});

// The step began at t=1000 (the keystroke). Everything is relative to that.
const at = (o) => settleVerdict({ since: 1000, quietMs: 800, maxMs: 15000, needOutput: true, ...o });

test('settleVerdict: quiet from BEFORE the step does not settle it (the echo has not arrived)', () => {
  // RED against the first draft, which returned settled whenever now - lastOut >= quiet:
  // here the last output was 5 s before the keystroke, so it "settled" 50 ms after sending,
  // before the TUI had painted the key. The frame said "after the step"; it was not.
  assert.strictEqual(at({ now: 1050, lastOut: -4000 }), 'wait');
  assert.strictEqual(at({ now: 1700, lastOut: -4000 }), 'wait', 'still nothing heard since the step');
});

test('settleVerdict: output after the step, then quiet for the window, settles', () => {
  assert.strictEqual(at({ now: 1500, lastOut: 1400 }), 'wait', 'heard, but only 100 ms quiet');
  assert.strictEqual(at({ now: 2200, lastOut: 1400 }), 'settled');
  assert.strictEqual(at({ now: 1800, lastOut: 1000 }), 'settled', 'output in the step\'s own millisecond counts');
});

test('settleVerdict: the cap turns a step that never goes quiet (or never answers) into a timeout', () => {
  assert.strictEqual(at({ now: 16000, lastOut: 15990 }), 'timeout', 'still painting at the cap');
  assert.strictEqual(at({ now: 16000, lastOut: -4000 }), 'timeout', 'never answered at all');
});

// stopChild (CI 44460009323, windows-amd64-tui: the built quaude.exe outlived the driver). A fake pty per shape, a
// fake clock: no process, no wait.
function fakeChild({ signals }) {
  const c = { pid: 4242, kills: [], live: true, exitedEvent: false };
  c.kill = (sig) => {
    if (sig !== undefined && !signals) throw new Error('Signals not supported on windows.'); // node-pty's Windows terminal
    c.kills.push(sig === undefined ? 'kill()' : sig);
  };
  return c;
}
// groups: false is Windows: a negative pid is refused (ESRCH), so no group is ever alive there, and the grandchildren
// are found only by the snapshot (node-pty's console process list). `tree` is that snapshot; `dies` maps a pid to the
// poll after which it is gone.
function stopWith(c, { diesAfterPolls = 1, exitEventAfterPolls = diesAfterPolls, groupDiesAfterPolls = diesAfterPolls,
  deadlineMs = 15000, groups = true, tree = [c.pid], dies = {} } = {}) {
  let t = 0; let polls = 0;
  return stopChild(c, {
    exited: () => polls >= exitEventAfterPolls,
    alive: (pid) => (pid < 0 ? groups && polls < groupDiesAfterPolls : polls < (pid in dies ? dies[pid] : diesAfterPolls)),
    killGroup: (pid) => { if (!groups) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }); c.kills.push(`group ${pid}`); },
    killPid: (pid) => { c.kills.push(`pid ${pid}`); },
    snapshot: async () => tree,
    deadlineMs, pollMs: 50, now: () => t, sleep: async (ms) => { t += ms; polls += 1; },
  });
}
test('stopChild: a terminal that takes no signal names (node-pty on Windows) still gets killed', async () => {
  const c = fakeChild({ signals: false });
  assert.deepStrictEqual(await stopWith(c, { groups: false }), { gone: true, ms: 50, tree: [4242] });
  assert.deepStrictEqual(c.kills, ['kill()', 'pid 4242']);
});
test('stopChild: a POSIX pty: SIGKILL to its process group, to it, then to every snapshotted descendant', async () => {
  const c = fakeChild({ signals: true });
  assert.strictEqual((await stopWith(c, { tree: [4242, 5000] })).gone, true);
  assert.deepStrictEqual(c.kills, ['group 4242', 'SIGKILL', 'pid 4242', 'pid 5000']);
});
test('stopChild: the child gone is not enough while its process group lives on', async () => {
  const c = fakeChild({ signals: true });
  const r = await stopWith(c, { diesAfterPolls: 1, groupDiesAfterPolls: Infinity, deadlineMs: 500 });
  assert.strictEqual(r.gone, false);
  assert.match(r.why, /had exited, but its process group had not/);
});
test('stopChild, Windows-shaped: no groups, so a grandchild from the console list is waited on until it is gone', async () => {
  const c = fakeChild({ signals: false });
  const r = await stopWith(c, { groups: false, tree: [4242, 6000], dies: { 4242: 1, 6000: 5 } });
  assert.deepStrictEqual(r, { gone: true, ms: 250, tree: [4242, 6000] }, 'the grandchild, not the child, set the wait');
  assert.deepStrictEqual(c.kills, ['kill()', 'pid 4242', 'pid 6000']);
  const stuck = await stopWith(fakeChild({ signals: false }), { groups: false, tree: [4242, 6000], dies: { 4242: 1, 6000: Infinity }, deadlineMs: 500 });
  assert.strictEqual(stuck.gone, false);
  assert.match(stuck.why, /had exited, but its descendant\(s\) 6000 had not/);
});
test('stopChild: the exit event alone is not "gone" (Windows fires it when node-pty closes its own end)', async () => {
  const c = fakeChild({ signals: false });
  const r = await stopWith(c, { exitEventAfterPolls: 0, diesAfterPolls: 4 });
  assert.deepStrictEqual(r, { gone: true, ms: 200, tree: [4242] }, 'waited for the pid, not the event');
});
test('stopChild: a child still alive at the deadline is reported by pid, never waited on forever', async () => {
  const c = fakeChild({ signals: false });
  const r = await stopWith(c, { diesAfterPolls: Infinity, deadlineMs: 500 });
  assert.strictEqual(r.gone, false);
  assert.match(r.why, /pid 4242\) was still running 500ms after it was killed/);
});
test('snapshotTree: the console list and the process table\'s descendants, transitively; nothing else', async () => {
  const child = { pid: 10 };
  const table = () => [[10, 1], [11, 10], [12, 11], [13, 99], [14, 13], [20, 1]];
  assert.deepStrictEqual((await snapshotTree(child, { listConsole: async () => [13], table })).sort((a, b) => a - b), [10, 11, 12, 13, 14]);
  assert.deepStrictEqual(await snapshotTree(child, { listConsole: async () => [], table: () => [] }), [10], 'no ps, no console: the child');
});

test('settleVerdict: a wait step expects no output, so earlier quiet counts', () => {
  assert.strictEqual(at({ needOutput: false, now: 1050, lastOut: -4000 }), 'settled');
  assert.strictEqual(at({ needOutput: false, now: 1050, lastOut: 900 }), 'wait', 'something painted 150 ms ago');
});

// ---- 2. a fake TUI under a real pty ------------------------------------------

// NOT ON WINDOWS (ruling R6). The session harness has no Windows consumer: no session gate
// runs there (they run in CI's linux-x64-pty job and on darwin). And ConPTY is recorded as
// delivering a resize differently: node itself emits no stdout 'resize' through node-pty's
// resize() under ConPTY (test/shim/node-shim-tty.test.cjs, "process.stdout emits resize with
// updated columns on SIGWINCH"), so the resize step here would be judging ConPTY, not the
// harness. The pure tests above run everywhere.
function ptyGroupSkip(platform = process.platform) {
  if (platform === 'win32') {
    return 'no session gate runs on Windows (the session harness has no Windows consumer), and ConPTY '
      + 'delivers a resize differently: node emits no stdout resize through node-pty\'s resize() under '
      + 'ConPTY (test/shim/node-shim-tty.test.cjs, the SIGWINCH resize test)';
  }
  return ptyHarnessSkipReason();
}

test('the fake-TUI group skips on Windows with its reason, and elsewhere only for a missing harness', () => {
  assert.match(ptyGroupSkip('win32'), /^no session gate runs on Windows .*node-shim-tty\.test\.cjs/);
  assert.strictEqual(ptyGroupSkip('linux'), ptyHarnessSkipReason());
});

// The driver loads node-pty from the per-platform harness dir under $TMPDIR, and the
// e2e sandbox passes nothing from process.env through, so the driver's own scratch
// locators are threaded back in by name (frame-diff.test.cjs does the same).
const DRIVER_ENV = {};
for (const k of ['TMPDIR', 'CLODE_BUILD_SCRATCH']) if (process.env[k]) DRIVER_ENV[k] = process.env[k];

// Paints READY after 200 ms; echoes every input chunk 300 ms LATE (six of the settle
// loop's 50 ms polls, so a frame taken before the echo is a real risk the test can see);
// reports its size on every resize; stays alive until killed.
const FAKE_TUI = `
const ESC = String.fromCharCode(27);
const out = (s) => process.stdout.write(s);
setTimeout(() => out(ESC + '[2J' + ESC + '[H' + 'READY'), 200);
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.on('data', (d) => setTimeout(() => out(ESC + '[2;1H' + ESC + '[K' + 'got ' + d.toString('utf8')), 300));
process.stdout.on('resize', () => out(ESC + '[3;1H' + ESC + '[K' + 'size ' + process.stdout.columns + 'x' + process.stdout.rows));
setInterval(() => {}, 1000);
`;
// Never quiet: a counter every 100 ms, forever.
const CHATTY_TUI = `
let n = 0;
setInterval(() => process.stdout.write(String.fromCharCode(27) + '[H' + 'tick ' + (n++)), 100);
`;
// Exits on its first keystroke.
const QUITTER_TUI = `
process.stdout.write('READY');
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.on('data', () => process.exit(7));
setInterval(() => {}, 1000);
`;

let SKIP = null, SBX = null, DIR = null;
before(() => {
  SKIP = ptyGroupSkip();
  if (SKIP) return;
  SBX = sandbox();
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tui-screen-script-'));
});
after(() => { for (const d of [DIR, SBX && SBX.dir]) if (d) fs.rmSync(d, { recursive: true, force: true }); });

function child(name, src) {
  const f = path.join(DIR, `${name}.cjs`);
  fs.writeFileSync(f, src);
  return [process.execPath, f];
}

test('a scripted session: one frame per step, each taken only after that step\'s output settled', async (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  const s = await captureSession(SBX, {
    cmd: child('fake', FAKE_TUI), env: DRIVER_ENV, rows: 8, cols: 40,
    settleMs: 500, maxSettleMs: 8000, bootSettleMs: 500, bootMaxMs: 8000,
    script: [
      { label: 'type', send: hex('hi') },
      { label: 'shrink', resize: '30x6' },
      { label: 'pause', wait: 200 },
    ],
  });
  assert.deepStrictEqual(s.frames.map((f) => f.label), ['boot', 'type', 'shrink', 'pause']);
  for (const f of s.frames) {
    assert.strictEqual(f.settled, true, `${f.label} did not settle (${f.ms} ms)`);
    assert.strictEqual(f.frame.format, 'clode-frame-v1');
    assert.ok(Number.isInteger(f.ms) && f.ms >= 0, `${f.label}.ms = ${f.ms}`);
  }
  const [boot, type, shrink, pause] = s.frames.map((f) => f.frame);
  assert.ok(frameShows(boot, 'READY'), 'the boot frame waited for the first paint');
  assert.ok(!frameShows(boot, 'got'), 'nothing was typed before the boot frame');
  assert.ok(frameShows(type, 'got hi'), 'the step frame waited for the 300 ms-late echo');
  assert.ok(s.frames[1].ms >= 300 + 500, `the type frame came ${s.frames[1].ms} ms after the keystroke: before the echo plus a quiet window`);
  assert.deepStrictEqual([shrink.cols, shrink.rows], [30, 6], 'the emulator was resized with the pty');
  assert.ok(frameShows(shrink, 'size 30x6'), 'the child saw the resize and painted after it');
  assert.deepStrictEqual(pause.cells, shrink.cells, 'a wait with nothing happening repaints nothing');
  assert.strictEqual(s.exit, null, 'the child was alive until the harness killed it');
});

// THE VISIBLE SCREEN, NOT THE TOP OF THE SCROLLBACK (fidelity-matrix Task 8c, 2026-12-25). The driver read buffer rows
// 0..rows-1, which are the visible screen only until something scrolls off: on the MAIN screen (no 1049h), once the
// session was longer than the terminal, `until` and every frame were of the session's first rows, for good. tools-local's
// interactive turn "stalled" that way in three of four full musl runs while quaude had finished and painted its closing text. So a
// child here prints 60 lines, a link and a line wider than the terminal into 20 rows, and every reader of the buffer is
// held to the last 20: `until` (it settles), the frame's glyphs, its links and a wrapped line's rows.
const SCROLLING_TUI = `
const ESC = String.fromCharCode(27);
const out = (s) => process.stdout.write(s);
out('READY\\r\\n');
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.once('data', () => {
  for (let i = 0; i < 60; i++) out('line ' + i + '\\r\\n');
  out(ESC + ']8;;https://example.com/end' + ESC + '\\\\' + 'linked' + ESC + ']8;;' + ESC + '\\\\' + '\\r\\n');
  out('w'.repeat(70) + '\\r\\n' + 'ALL-DONE');
});
setInterval(() => {}, 1000);
`;
const SCROLLED = [...Array.from({ length: 16 }, (_, i) => `line ${44 + i}`), 'linked', 'w'.repeat(60), 'w'.repeat(10), 'ALL-DONE'];
test('a main-screen session longer than the terminal is judged by its visible screen', async (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  const s = await captureSession(SBX, {
    cmd: child('scrolling', SCROLLING_TUI), env: DRIVER_ENV, rows: 20, cols: 60,
    settleMs: 500, maxSettleMs: 8000, bootSettleMs: 500, bootMaxMs: 8000,
    script: [{ label: 'send', send: hex('x'), until: 'ALL-DONE' }],
  });
  const last = s.frames[s.frames.length - 1];
  const rows = Array.from({ length: 20 }, (_, y) => rowText(last.frame, y));
  assert.strictEqual(last.settled, true, `unsettled; its last row: ${JSON.stringify(rows[19])}`);
  assert.deepStrictEqual(rows, SCROLLED);
  assert.deepStrictEqual(last.frame.cells[16].slice(0, 7).map((c) => c.l), [...Array(6).fill('https://example.com/end'), null]);
});

// The text form's reader, without a fixed window: a buffer whose rows say where they are.
test('the text form reads the visible screen too', () => {
  const buffer = (baseY) => ({ rows: 3, buffer: { active: { baseY,
    getLine: (y) => (y < baseY + 3 ? { translateToString: () => `buffer row ${y}  ` } : undefined) } } });
  assert.strictEqual(screenText(buffer(40)), 'buffer row 40\nbuffer row 41\nbuffer row 42\n');
  assert.strictEqual(screenText(buffer(0)), 'buffer row 0\nbuffer row 1\nbuffer row 2\n', 'nothing scrolled off: the buffer is the screen');
});

// A signal step (e2e-ctrlz-tui's SIGCONT, as a shell's `fg` sends it): the child gets the
// signal, and the frame waits for the output that answers it, as a keystroke's does.
const SIGNAL_TUI = `
const ESC = String.fromCharCode(27);
const out = (s) => process.stdout.write(s);
out('READY');
process.on('SIGCONT', () => setTimeout(() => out(ESC + '[2;1H' + 'continued'), 300));
setInterval(() => {}, 1000);
`;
test('a signal step delivers the signal, and its frame waits for the answer', async (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  const s = await captureSession(SBX, {
    cmd: child('signalled', SIGNAL_TUI), env: DRIVER_ENV, rows: 4, cols: 20,
    settleMs: 500, maxSettleMs: 8000, bootSettleMs: 500, bootMaxMs: 8000,
    script: [{ label: 'fg', signal: 'SIGCONT' }],
  });
  assert.deepStrictEqual(s.frames.map((f) => [f.label, f.settled]), [['boot', true], ['fg', true]]);
  assert.ok(!frameShows(s.frames[0].frame, 'continued'), 'nothing answered a signal before it was sent');
  assert.ok(frameShows(s.frames[1].frame, 'continued'), 'the fg frame waited for the 300 ms-late answer');
  assert.ok(s.frames[1].ms >= 300 + 500, `the fg frame came ${s.frames[1].ms} ms after the signal: before the answer plus a quiet window`);
});

test('a step that never goes quiet is reported unsettled at its cap, never as settled', async (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  const s = await captureSession(SBX, {
    cmd: child('chatty', CHATTY_TUI), env: DRIVER_ENV, rows: 4, cols: 20,
    // the quiet window is 15 ticks wide: a loaded suite (the full run) can stall the child's 100 ms timer for over
    // 400 ms, which a 4-tick window read as quiet, so `poke` "settled" (2026-11-20, once in a full run)
    settleMs: 1500, maxSettleMs: 3000, bootSettleMs: 1500, bootMaxMs: 3000,
    script: [{ label: 'poke', send: hex('a') }],
  });
  assert.deepStrictEqual(s.frames.map((f) => [f.label, f.settled]), [['boot', false], ['poke', false]]);
  for (const f of s.frames) assert.ok(f.ms >= 3000, `${f.label} gave up after ${f.ms} ms, before its cap`);
});

test('a child that exits mid-script ends the session and says during which step', async (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  const s = await captureSession(SBX, {
    cmd: child('quitter', QUITTER_TUI), env: DRIVER_ENV, rows: 4, cols: 20,
    settleMs: 300, maxSettleMs: 3000, bootSettleMs: 300, bootMaxMs: 3000,
    script: [{ label: 'poke', send: hex('a') }, { label: 'never', send: hex('b') }],
  });
  assert.deepStrictEqual(s.frames.map((f) => f.label), ['boot', 'poke'], 'no frame is invented for a step a dead child never saw');
  assert.strictEqual(s.frames[1].settled, false, 'a frame the child died during is not a settled frame');
  assert.deepStrictEqual({ during: s.exit.during, code: s.exit.code }, { during: 'poke', code: 7 });
});
test('stopChild, Windows: a node-pty with no console process list is a blind stop, reported, never "gone"', async () => {
  const { consoleList } = require('../lib/tui-screen.cjs');
  const c = fakeChild({ signals: false });
  let t = 0;
  const r = await stopChild(c, {
    exited: () => true, alive: () => false,
    killGroup: () => { throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }); }, killPid: () => {},
    snapshot: (child) => snapshotTree(child, { listConsole: (ch) => consoleList(ch, 'win32'), table: () => [] }),
    now: () => t, sleep: async (ms) => { t += ms; },
  });
  assert.strictEqual(r.gone, false);
  assert.match(r.why, /pid 4242\) is gone, but its tree was never seen: this node-pty has no _agent\._getConsoleProcessList/);
  assert.deepStrictEqual(await consoleList({}, 'darwin'), [], 'off Windows ps covers it: absence is no finding');
  await assert.rejects(consoleList({ _agent: { _getConsoleProcessList: async () => { throw new Error('agent died'); } } }, 'win32'), /failed \(agent died\)/);
  assert.deepStrictEqual(await consoleList({ _agent: { _getConsoleProcessList: async () => [1, 2] } }, 'win32'), [1, 2]);
});
