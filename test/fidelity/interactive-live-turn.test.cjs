'use strict';
// Interactive/PTY fidelity (G2) — a full human turn against the REAL API must
// render the streamed model response in the TUI. A mock CAN reach an interactive
// turn (CORRECTED 2026-11-20: the old "validates credentials with claude.ai, so a
// fake key spins forever" was a synchronous capture freezing the in-process mock;
// test/tool-driver.cjs's interactive turn drives every tools-local call against
// one). This row is about the REAL streaming API, so it does the real thing —
// it drives native Claude Code and a built quaude under a pseudo-terminal using
// the developer's OWN logged-in credentials, types a prompt whose answer is NOT
// present in the prompt text ("6 times 7" -> "42", so the echoed input can't be
// mistaken for the response), and asserts quaude renders the response like
// native does.
//
// Because it uses real credentials and spends real tokens (one trivial turn per
// engine), it always needs CLODE_LIVE_ONLINE=1 — that opt-in is about the
// network, not the platform, so it stays required everywhere on its own
// merits. It ALSO needs the render gate (CLODE_LIVE_RENDER, darwin-only —
// see live-render-helper.cjs) since spawning the real bundle probes the
// macOS Keychain there. It runs against the
// REAL HOME on purpose — a sandbox HOME makes the bundle decide "Not logged in"
// before it ever consults the Keychain — so it appends to the normal session
// history like any other turn. If native cannot complete the turn (logged out,
// offline, model non-compliant) BOTH tests skip rather than fail: that is an
// environment signal, not a quaude divergence.
//
// HONESTY FIX (phase 5, task 12, 2026-09-04): the code did not match the
// paragraph above. NO_REFERENCE_SKIP is the precise subset of NATIVE_SKIP that
// means "no confirmed logged-in reference to compare against" (native didn't
// run, its version didn't match quaude's, or it could not complete the live
// turn) — as opposed to "no native binary exists on this platform at all",
// which is NOT a precondition failure: NetBSD/BSD/etc. have no native Claude
// Code by design, and quaude's own turn is still judged standalone there (see
// the comment above the second test). Only NO_REFERENCE_SKIP now also skips
// the quaude test — so a red there still means quaude diverged from a
// confirmed-good reference, never "nobody was logged in here".
const { test, before, after } = require('node:test');
const { realHome } = require('../suite-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO } = require('../e2e.cjs');
const { captureSession, frameText, apeCmd } = require('../e2e-pty.cjs');
const { tjsPath } = require('../node-shim-helper.cjs');
const { buildProduct } = require('../built-binary.cjs');
const { liveRenderSkipReason } = require('../live-render-helper.cjs');
const { judgeCells } = require('./matrix/differential.cjs');
const { RENDERER, rendererFinding, rendererConditions } = require('../stated-renderer.cjs');

// The answer must not appear in the prompt, so a rendered match cannot be the
// echoed input line.
const PROMPT = 'Reply with only the numeric result of 6 times 7, nothing else.';
const ANSWER = /\b42\b/;
const ECHO = /6 times 7|Reply with/;

// THE PINNED native (scripts/lib/native-oracle.cjs resolveNativeClaude: CLODE_NATIVE_CLAUDE, else the pinned provider
// that runs here), never `claude` from PATH: that is the operator's own install, at whatever version its updater chose.
function nativeClaude() { return require('../../scripts/lib/native-oracle.cjs').resolveNativeClaude(); }
function version(cmd, env) {
  const w = apeCmd(cmd.concat('--version'));
  const r = spawnSync(w[0], w.slice(1), { encoding: 'utf8', env });
  return ((r.stdout || '') + (r.stderr || '')).split('\n')[0].trim();
}
function cleanEnv(extra) { const e = { ...process.env, ...extra }; delete e.NODE_PATH; return e; }
const STRIP = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[=>P]|\x1b\][^\x1b]*/g;
function lines(screen) { return screen.replace(STRIP, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')); }
// The model's answer rendered as output — on a line that is not the input echo.
function renderedAnswer(screen) { return lines(screen).some((l) => ANSWER.test(l) && !ECHO.test(l)); }

// Drive one real turn under a PTY against the real HOME (real credentials).
// THE ONE RUN THAT READS THE REAL HOME on purpose (test/suite-home.cjs; exempt by name in
// test/suite-home-hermetic.test.cjs): the suite runs under a throwaway HOME, and this opt-in turn needs the
// developer's own credentials and config.
//
// EACH STEP WAITS FOR ITS ANSWER, NOT A CLOCK (test/fixed-window-captures.test.cjs). This typed at
// 5 s, sent at 8 s and read the screen at 40 s, a guess a loaded box (or a slow API) outruns. Now:
// the prompt once boot has settled, held until it is in the input; Enter, held until "42" is on
// screen and output has then settled, for up to 40 s (a logged-out or offline side never paints
// it, and renderedAnswer then says so on the frame taken at the cap).
async function liveTurn(cmd) {
  const real = realHome() || { HOME: os.homedir() };
  const env = { ...process.env, HOME: real.HOME, USERPROFILE: real.USERPROFILE || real.HOME };
  if (real.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = real.CLAUDE_CONFIG_DIR; else delete env.CLAUDE_CONFIG_DIR;
  delete env.CLAUDE_CODE_CHILD_SESSION;   // else the child disables transcript saving
  const hex = Buffer.from(PROMPT, 'utf8').toString('hex');
  const s = await captureSession({ env, home: real.HOME }, {
    rows: 40, cols: 100, maxSettleMs: 40000,
    script: [{ label: 'type', send: hex, until: '6 times 7' }, { label: 'turn', send: '0d', until: '42' }],
    env: { DISABLE_AUTOUPDATER: '1', ...RENDERER.env }, cmd,
  });
  const last = s.frames[s.frames.length - 1];
  return { text: last ? frameText(last.frame) : '', frame: last ? last.frame : null };
}

// SKIP gates BOTH tests (no creds/tjs/build). NATIVE_SKIP gates only the native
// comparison, which needs a runnable native Claude Code — absent by design on the
// platforms that are quaude's whole reason to exist (NetBSD, the BSDs, …). There,
// the quaude turn still runs and is judged on its OWN merits: it renders 42, is
// logged in, and shows no shim-error markers. Its answer check (renderedAnswer) is
// native-independent, so no comparison reference is needed. NO_REFERENCE_SKIP is
// the strict subset of NATIVE_SKIP that means a reference COULD have been
// established (the pinned native resolved) but wasn't (didn't run / version drift /
// couldn't complete a live turn) — that subset gates the quaude test too, so a
// missing login reads as a skip everywhere, never as a hard failure.
let SKIP = null, NATIVE_SKIP = null, NO_REFERENCE_SKIP = null, NATIVE = '', QUAUDE = '', DIR = null, NVER = null, NATIVE_FRAME = null, QUAUDE_FRAME = null;
before(async () => {
  if (process.env.CLODE_LIVE_ONLINE !== '1') { SKIP = 'live ONLINE opt-in only (set CLODE_LIVE_ONLINE=1; uses your real credentials and spends real tokens)'; return; }
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  if (!tjsPath()) { SKIP = 'no tjs binary'; return; }
  const native = nativeClaude();
  // Build from the pinned native if it runs here, else the configured provider
  // binary (CLODE_PROVIDER_BIN, CLODE_CLAUDE_BIN) — the extractor carves the bundle from it either way.
  const provider = native || process.env.CLODE_PROVIDER_BIN || process.env.CLODE_CLAUDE_BIN;
  if (!provider) { SKIP = 'no pinned native claude and no CLODE_PROVIDER_BIN / CLODE_CLAUDE_BIN provider to build from'; return; }
  let nver = null;
  if (native) {
    nver = version([native], cleanEnv({ DISABLE_AUTOUPDATER: '1' }));
    // NO_REFERENCE_SKIP too: native exists but did not even run, so there is no
    // confirmed-good reference to judge quaude's login state against.
    if (!nver) { NATIVE_SKIP = 'native claude did not run here'; NO_REFERENCE_SKIP = NATIVE_SKIP; }
  } else {
    // NOT a NO_REFERENCE_SKIP: no native binary exists on this platform BY
    // DESIGN (NetBSD, the BSDs, ... — quaude's whole reason to exist), so the
    // quaude test below still runs and is judged on its own merits.
    NATIVE_SKIP = 'no runnable native Claude Code on this platform (expected off Linux/macOS — quaude is the point)';
  }
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-liveturn-'));
  const quaude = buildProduct({ dir: DIR, provider, engine: tjsPath(), timeout: 400000 });
  if (native && nver && !NATIVE_SKIP) {
    if (nver !== version([quaude], cleanEnv())) { NATIVE_SKIP = 'version mismatch native vs quaude'; NO_REFERENCE_SKIP = NATIVE_SKIP; }
    else {
      NVER = (/^(\d+\.\d+\.\d+)/.exec(nver) || [])[1] || nver;
      ({ text: NATIVE, frame: NATIVE_FRAME } = await liveTurn([native]));
      // Native is the comparison probe; logged out/offline means only the
      // comparison is unjudgeable — the quaude turn still stands on its own.
      // But it is ALSO a NO_REFERENCE_SKIP: without a confirmed logged-in
      // reference, a red on quaude's own login check below cannot be told
      // apart from "nobody is logged in here" — the exact ambiguity this
      // fix exists to remove (BACKLOG history, "Two defects found while wiring
      // the Linux PTY CI job").
      if (!renderedAnswer(NATIVE)) { NATIVE_SKIP = `native could not complete a live turn (logged out/offline/model non-compliant):\n${lines(NATIVE).filter((l) => l.trim()).slice(-6).join('\n')}`; NO_REFERENCE_SKIP = NATIVE_SKIP; }
    }
  }
  ({ text: QUAUDE, frame: QUAUDE_FRAME } = await liveTurn([quaude]));
});
after(() => { if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } } });

test('native renders a live streamed response (harness + credentials sanity)', (t) => {
  if (SKIP || NATIVE_SKIP) { t.skip(SKIP || NATIVE_SKIP); return; }
  assert.ok(renderedAnswer(NATIVE), 'native did not render the response');
  assert.doesNotMatch(NATIVE.replace(STRIP, ''), /Not logged in/, 'native was not logged in');
});

function quaudeRendered() {
  const q = QUAUDE.replace(STRIP, '');
  assert.doesNotMatch(q, /Not logged in/, 'quaude could not authenticate (credentials not reachable)');
  assert.doesNotMatch(q, /�|not implemented|not a function|TypeError|undefined is not|node-shim:/, 'quaude render shows a corruption/shim-error marker');
  assert.ok(renderedAnswer(QUAUDE),
    `quaude did not render the streamed response (expected the model to answer 42):\n${lines(QUAUDE).filter((l) => l.trim()).slice(-10).join('\n')}`);
}

// THE MATRIX CELL (test/fidelity/matrix/differential.cjs): RECIPE G2, only where the pinned native rendered the same
// live turn in this run (no NATIVE_SKIP). Where no native exists (NetBSD, the BSDs) the quaude turn is judged on its own
// merits and no cell is reported here: there is no reference that ran (Task 9's recorded reference is another path).
test('quaude renders the live streamed model response in the TUI (a real human turn)', (t) => {
  if (SKIP || NO_REFERENCE_SKIP) { t.skip(SKIP || NO_REFERENCE_SKIP); return; }
  if (NATIVE_SKIP) { quaudeRendered(); return; }
  judgeCells({ rows: ['recipe:G2'], reference: 'upstream', referenceVersion: NVER, referenceOutput: lines(NATIVE).filter((l) => ANSWER.test(l)),
    conditions: () => rendererConditions(NATIVE_FRAME, QUAUDE_FRAME) }, {
    reference: () => assert.strictEqual(rendererFinding(NATIVE_FRAME, 'native'), null),
    subject: () => { assert.strictEqual(rendererFinding(QUAUDE_FRAME, 'quaude'), null); quaudeRendered(); },
  });
});
