'use strict';
// SUPERSEDED AT CELL LEVEL by the slash-menu session in
// test/fidelity/interactive-session-diff.test.cjs: a menu opened and closed, every frame
// compared cell for cell against native, under a mock-API-key profile, so CI can run it
// (this file cannot: see ci.yml). Kept as the F3 row's only driver until that row is re-expressed against a
// screen upstream still draws, or dropped.
//
// IT CANNOT RUN TODAY, LOGIN OR NOT. Upstream's /doctor stopped being a full-screen report by 2.1.251: it is a turn
// the model answers, native's and quaude's alike (test/fidelity/RESULTS.md, "F3 is unrunnable as written"), and the
// footer this file waits for, "Enter to close", occurs 0 times in the pinned 2.1.337 bundle (measured 2026-12-27).
// Its skips used to say "provider not logged in here", which sent a reader after a login that would not have helped.
//
// Worked example: capture-a-live-render-bug -> test, for RECIPE row F3
// (`test/fidelity/RECIPE.md`, category F, OPEN):
//
//   F3 | ? OPEN: stale frames -- a finished /login/doctor lingers; repaint
//   does not erase prior lines | repaint erases prior lines | - | NEW
//
// This drives a REAL built quaude under a real PTY (test/e2e-pty.cjs +
// test/tui-screen.cjs, the same harness test/e2e-tui-tjs.test.cjs
// uses): open /doctor (a full-screen report
// ending in the literal footer "Enter to close"), send a second Enter to
// close it, let the TUI repaint, and assert the FINAL rendered screen no
// longer shows the report's footer or its leading full-width rule
// (test/doctor-parity.cjs's own REPORT_RULE anchor) -- i.e. the finished
// command's frame was actually erased, not left lingering underneath/above
// the live prompt.
//
// NOTE (Task 6 brief): the plan's original Step-2 skeleton referenced
// `makeWsWorlds`/`worlds.naude`/`worlds.quaude` from ../e2e-pty.cjs -- those
// names do not exist. test/e2e-pty.cjs's real, exported surface is
// `seedClaudeProfile(home, opts)`, `captureSession(sbx, opts)`, `TUI_SCREEN`, and a
// "world" is `sandbox()` from test/e2e.cjs (a single {dir, home, stateRoot,
// env}), not a pair. There is also no ready-made "run naude and quaude side
// by side" helper for a full interactive render -- test/e2e-doctor-parity.
// test.cjs (deleted 2026-12-27) was the closest existing two-sided PTY capture, and it compares
// the NATIVE provider binary against quaude (not naude), with the strict
// comparison itself left `t.skip`'d pending an allowlist. Per the brief's
// fallback instruction, this worked example is therefore SINGLE-ENGINE
// (quaude only): it asserts a client-observable render invariant directly
// against the rendered screen, rather than diffing two live captures. A
// genuine two-engine (naude vs quaude, or native vs quaude) PTY diff for F3
// is noted in CONVERTING.md as a harness extension, not implemented here.
//
// Spawns a real `clode build` against a real provider bundle, then drives the
// built quaude under a real PTY. On darwin this is GATED behind
// CLODE_LIVE_RENDER=1 (touches the Keychain -- same boundary as
// e2e-tui-tjs.test.cjs); elsewhere it runs by
// default -- see live-render-helper.cjs. Without the flag, on darwin, this
// file must SKIP cleanly (exit 0, no error) -- verified by running
// `node --test test/fidelity/stale-frames.pty.test.cjs` with no env set.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sandbox, REPO } = require('../e2e.cjs');
const { seedClaudeProfile, captureSession, frameText } = require('../e2e-pty.cjs');
const { tjsPath } = require('../node-shim-helper.cjs');
const { buildProduct } = require('../built-binary.cjs');
const { liveRenderSkipReason } = require('../live-render-helper.cjs');

// The PINNED provider (test/provider-resolve.cjs), never the operator's own `claude` (clode-resolve ends at PATH and
// ~/.local/bin/claude, whatever version its updater last installed): a quaude built from it is not the pin's.
function realProvider() { return require('../provider-resolve.cjs').providerBin(); }

// "/doctor" then CR (open), then a second CR (close), as ONE session -- same
// bytes /doctor and Enter are typed as. The `open` frame is the report
// (held until its footer is on screen, to confirm it actually opened); the
// `close` frame is taken once the repaint that follows the second CR has
// settled. These used to be two runs read at fixed times (10 s and 15 s, the
// keys at 4, 6 and 11 s), a guess a loaded box outruns
// (test/fixed-window-captures.test.cjs); one session also judges the close in
// the very run whose open frame showed the report.
const SCRIPT = [
  { label: 'type', send: '2f646f63746f72', until: '/doctor' },   // "/doctor"
  { label: 'open', send: '0d', until: 'Enter to close' },        // CR (open)
  { label: 'close', send: '0d' },                                 // CR (close)
];

// The report's own footer, straight from test/doctor-parity.cjs's
// REPORT_FOOTER -- the client-observable marker of "the /doctor frame is
// still (or again) on screen". (A generic "40+ dashes" rule marker was tried
// first and rejected: quaude's ordinary prompt box border is ALSO drawn with
// long dash lines, so a bare rule-regex false-positives on ordinary UI chrome
// that has nothing to do with a stale /doctor frame -- see task-6-report.md.)
const FOOTER = /Enter to close/;

// What a capture without the report says; test/skip-classes.cjs classes it by these words.
const NO_REPORT = '/doctor drew no full-screen report (footer "Enter to close") for F3 to close';

let SKIP = null, REPORT_OK = false, OPEN_SCREEN = '', CLOSE_SCREEN = '', CLOSE_SETTLED = false, SBX = null, DIR = null;

before(async () => {
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  if (!tjsPath()) { SKIP = 'no tjs binary (CLODE_TJS or build/tjs/tjs)'; return; }
  const provider = realProvider();
  if (!provider) { SKIP = 'no resolvable Claude Code provider'; return; }
  SBX = sandbox();
  seedClaudeProfile(SBX.home, { cwd: REPO });
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-stale-frames-'));
  const quaude = buildProduct({ dir: DIR, provider, engine: tjsPath() });
  const s = await captureSession(SBX, { script: SCRIPT, rows: 120, cols: 100, cmd: [quaude] });
  const frame = (label) => s.frames.find((f) => f.label === label);
  OPEN_SCREEN = frame('open') ? frameText(frame('open').frame) : '';
  CLOSE_SCREEN = frame('close') ? frameText(frame('close').frame) : '';
  CLOSE_SETTLED = !!(frame('close') && frame('close').settled);
  REPORT_OK = FOOTER.test(OPEN_SCREEN);
});
after(() => {
  if (SBX) { try { fs.rmSync(SBX.dir, { recursive: true, force: true }); } catch { /* */ } }
  if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } }
});

test('the capture actually reached a /doctor report (precondition)', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  if (!REPORT_OK) {
    // Not the thing F3 is about: no full-screen report opened, so there is nothing whose repaint-erasure could be
    // tested. Why it does not open any more is in this file's header.
    t.skip(`${NO_REPORT}:\n${OPEN_SCREEN}`);
    return;
  }
  assert.match(OPEN_SCREEN, FOOTER, `never saw the /doctor report footer -- capture too short or /doctor didn't open:\n${OPEN_SCREEN}`);
});

// RECIPE F3: after the second Enter closes /doctor, the repaint must erase
// the report's frame -- not leave its footer lingering on screen. This is an
// OPEN ("?") row: if this assertion fails, that failure IS the captured
// divergence -- per systematic-debugging, it stays as the failing/skipped
// reference (see CONVERTING.md's rule: new divergence lands as a failing
// test FIRST, then the fix) and F3 stays a "?" in RECIPE.md rather than
// being forced green.
test('quaude erases a completed /doctor frame on repaint, like the rule requires', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  if (!REPORT_OK) { t.skip(NO_REPORT); return; }
  // Not held to `settled`: a close that repaints nothing at all (the lingering frame F3 names)
  // never answers the keystroke, and that is this assertion's red, not a harness one.
  assert.doesNotMatch(CLOSE_SCREEN, FOOTER,
    `stale /doctor footer ("Enter to close") lingered after close -- repaint did not erase it (RECIPE F3; `
    + `close frame ${CLOSE_SETTLED ? 'settled' : 'never settled: nothing answered the second Enter'}):\n${CLOSE_SCREEN}`);
});
