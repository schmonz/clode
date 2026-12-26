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
// macOS Keychain there. It runs in a HOME of its own, as the developer's
// login lent for the turn (test/borrowed-login.cjs): the Keychain is only read,
// nothing is written anywhere of theirs. THE LOGIN COMES FROM THAT KEYCHAIN AND
// NOWHERE ELSE, so off macOS no turn is started and both tests skip, saying so. (CORRECTED 2026-12-26: it used to run in the
// real HOME, on the belief that a sandbox HOME is "Not logged in" whatever the
// Keychain says. It is not, given a `security` that reads the real one.)
// If native cannot complete the turn (logged out,
// offline, model non-compliant) BOTH tests skip rather than fail: that is an
// environment signal, not a quaude divergence.
//
// HONESTY FIX (phase 5, task 12, 2026-09-04): the code did not match the
// paragraph above. NO_REFERENCE_SKIP is the precise subset of NATIVE_SKIP that
// means "no confirmed logged-in reference to compare against" (native didn't
// run, its version didn't match quaude's, or it could not complete the live
// turn) — as opposed to "no native binary exists on this platform at all",
// which is NOT a precondition failure: a Mac that the pinned native does not
// run on still judges quaude's own turn standalone. (CORRECTED 2026-12-26: this
// said so of NetBSD and the BSDs, where the lent login has no Keychain to come
// from.) Only NO_REFERENCE_SKIP now also skips the quaude test — so a red there
// still means quaude diverged from a confirmed-good reference, never "nobody
// was logged in here".
const { test, before, after } = require('node:test');
const { realHome } = require('../suite-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { REPO } = require('../e2e.cjs');
const { quaudeVersion } = require('../live-frame-gate.cjs');
const { nativeVersion } = require('../../scripts/lib/native-oracle.cjs');
const { borrowedTurn, loginProblem, replied } = require('../borrowed-login.cjs');
const { unjudged } = require('./matrix/recorded-reference.cjs');
const { tjsPath } = require('../node-shim-helper.cjs');
const { buildProduct } = require('../built-binary.cjs');
const { liveRenderSkipReason } = require('../live-render-helper.cjs');
const { judgeCells } = require('./matrix/differential.cjs');
const { RENDERER, rendererFinding, rendererConditions } = require('../stated-renderer.cjs');

// The answer must not appear in the prompt, so a rendered match cannot be the
// echoed input line.
const PROMPT = 'Reply with only the numeric result of 6 times 7, nothing else.';
const ANSWER = '42';

// THE PINNED native (scripts/lib/native-oracle.cjs resolveNativeClaude: CLODE_NATIVE_CLAUDE, else the pinned provider
// that runs here), never `claude` from PATH: that is the operator's own install, at whatever version its updater chose.
function nativeClaude() { return require('../../scripts/lib/native-oracle.cjs').resolveNativeClaude(); }
const STRIP = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[=>P]|\x1b\][^\x1b]*/g;
function lines(screen) { return screen.replace(STRIP, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')); }
// The model's answer rendered as its reply, never the input's echo or a clock (test/borrowed-login.cjs replied).
function renderedAnswer(screen) { return replied(lines(screen).join('\n'), ANSWER); }

// Drive one real turn under a PTY, as the developer's login lent to a HOME of its own (test/borrowed-login.cjs). The real
// home (test/suite-home.cjs; exempt by name in test/suite-home-hermetic.test.cjs) is named only so that `security`
// finds their Keychain: nothing in it is written, and no setting, hook or MCP server of theirs is loaded.
const lender = () => (realHome() || { HOME: os.homedir() }).HOME;
async function liveTurn(cmd) {
  const r = await borrowedTurn({ cmd, dir: fs.mkdtempSync(path.join(DIR, 'turn-')), realHome: lender(), prompt: PROMPT, echo: '6 times 7', answer: ANSWER, env: RENDERER.env });
  // a turn that rendered the answer was logged in, whatever was refused on the way
  return { ...r, refused: renderedAnswer(r.text) ? null : r.problem };
}

// SKIP gates BOTH tests (no creds/tjs/build). NATIVE_SKIP gates only the native
// comparison, which needs a native Claude Code that runs here. On a Mac without one
// the quaude turn still runs and is judged on its OWN merits: it renders 42, is
// logged in, and shows no shim-error markers. (Off macOS there is no login to lend,
// and neither turn starts.) Its answer check (renderedAnswer) is
// native-independent, so no comparison reference is needed. NO_REFERENCE_SKIP is
// the strict subset of NATIVE_SKIP that means a reference COULD have been
// established (the pinned native resolved) but wasn't (version drift / couldn't
// complete a live turn), or that the login was gone by quaude's turn — that subset gates the quaude test too, so a
// missing login reads as a skip everywhere, never as a hard failure. QUAUDE_ALONE is the opposite finding: quaude was
// refused on a login that native, asked again right after, was still answered on.
let QUAUDE_ALONE = null;
const VERSION_MS = Number(process.env.CLODE_VERSION_TIMEOUT_MS) || 60000;   // how long a --version may take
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
    // This throws when native hangs, crashes or says no version, and quaudeVersion does below: a failure of both
    // tests, never a skip that reads as "another version" (Task 9 fix round 2).
    nver = nativeVersion(native, { timeoutMs: VERSION_MS });
  } else {
    // NOT a NO_REFERENCE_SKIP: where a login can be lent (macOS), the quaude test
    // below still runs and is judged on its own merits. Elsewhere loginProblem
    // stops both turns a few lines down.
    NATIVE_SKIP = 'no pinned native Claude Code runs here';
  }
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-liveturn-'));
  const quaude = buildProduct({ dir: DIR, provider, engine: tjsPath(), timeout: 400000 });
  const said = quaudeVersion(quaude, { timeoutMs: VERSION_MS });
  // Both turns or neither: a token that ran out between them would read as quaude's divergence.
  const cannotStart = loginProblem({ realHome: lender() });
  if (cannotStart) { NO_REFERENCE_SKIP = `no turn was started: ${cannotStart}`; NATIVE_SKIP = NO_REFERENCE_SKIP; return; }
  if (native) {
    if (nver !== said) { NATIVE_SKIP = 'version mismatch native vs quaude'; NO_REFERENCE_SKIP = NATIVE_SKIP; }
    else {
      NVER = (/^(\d+\.\d+\.\d+)/.exec(nver) || [])[1] || nver;
      const n = await liveTurn([native]);
      ({ text: NATIVE, frame: NATIVE_FRAME } = n);
      // Native is the comparison probe; logged out/offline means only the
      // comparison is unjudgeable — the quaude turn still stands on its own.
      // But it is ALSO a NO_REFERENCE_SKIP: without a confirmed logged-in
      // reference, a red on quaude's own login check below cannot be told
      // apart from "nobody is logged in here" — the exact ambiguity this
      // fix exists to remove (BACKLOG history, "Two defects found while wiring
      // the Linux PTY CI job").
      if (!renderedAnswer(NATIVE)) { NATIVE_SKIP = `native could not complete a live turn (${n.refused || 'logged out/offline/model non-compliant'}):\n${lines(NATIVE).filter((l) => l.trim()).slice(-6).join('\n')}`; NO_REFERENCE_SKIP = NATIVE_SKIP; }
    }
  }
  if (NO_REFERENCE_SKIP) return;   // nothing would be judged, and the turn spends real tokens
  const q = await liveTurn([quaude]);
  ({ text: QUAUDE, frame: QUAUDE_FRAME } = q);
  if (!q.refused) return;
  // REFUSED ON QUAUDE'S TURN, AFTER NATIVE WAS ANSWERED. Either the login went away in between, or quaude used it wrongly:
  // the same login under native once more tells. Not when the lender itself did not hand it over: that is known already.
  if (!native || q.lenderRefused) { NO_REFERENCE_SKIP = `the login was refused on quaude's turn: ${q.refused}`; return; }
  const again = await liveTurn([native]);
  if (renderedAnswer(again.text)) QUAUDE_ALONE = `quaude alone was refused: ${q.refused}; native, asked again right after with the same login, was answered`;
  else NO_REFERENCE_SKIP = `the login was refused on quaude's turn: ${q.refused}; native, asked again, ${again.refused ? `was refused too: ${again.refused}` : 'did not answer either'}`;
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
// live turn in this run (no NATIVE_SKIP). On a Mac where the pinned native does not run, the quaude turn is judged on its own
// merits and no cell is reported here: there is no reference that ran. No other platform has a login to lend.
test('quaude renders the live streamed model response in the TUI (a real human turn)', (t) => {
  if (SKIP || NO_REFERENCE_SKIP) {
    // for the recorder (scripts/fidelity-matrix-record.mjs), without the screen the skip quotes: it can name an account
    unjudged(`quaude: recipe:G2: ${SKIP || NO_REFERENCE_SKIP.split('\n')[0]}`);
    t.skip(SKIP || NO_REFERENCE_SKIP);
    return;
  }
  if (NATIVE_SKIP) { quaudeRendered(); return; }
  judgeCells({ rows: ['recipe:G2'], reference: 'upstream', referenceVersion: NVER, referenceOutput: lines(NATIVE).filter((l) => replied(l, ANSWER)),
    conditions: () => rendererConditions(NATIVE_FRAME, QUAUDE_FRAME) }, {
    reference: () => assert.strictEqual(rendererFinding(NATIVE_FRAME, 'native'), null),
    // a refused login first: it is the cause of whatever else that screen lacks
    subject: () => { assert.strictEqual(QUAUDE_ALONE, null, QUAUDE_ALONE || ''); assert.strictEqual(rendererFinding(QUAUDE_FRAME, 'quaude'), null); quaudeRendered(); },
  });
});
