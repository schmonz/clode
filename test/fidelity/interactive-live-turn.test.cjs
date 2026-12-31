'use strict';
// Interactive/PTY fidelity (G2) — a full human turn against the REAL API must
// render the streamed model response in the TUI. A mock CAN reach an interactive
// turn (CORRECTED 2026-11-20: the old "validates credentials with claude.ai, so a
// fake key spins forever" was a synchronous capture freezing the in-process mock;
// test/lib/tool-driver.cjs's interactive turn drives every tools-local call against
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
// login lent for the turn (test/lib/borrowed-login.cjs): the Keychain is only read,
// nothing is written anywhere of theirs. THE LOGIN COMES FROM THAT KEYCHAIN AND
// NOWHERE ELSE, so off macOS no turn is started and both tests skip, saying so. (CORRECTED 2026-12-26: it used to run in the
// real HOME, on the belief that a sandbox HOME is "Not logged in" whatever the
// Keychain says. It is not, given a `security` that reads the real one.)
// If native cannot complete the turn (logged out,
// offline, model non-compliant) BOTH tests skip rather than fail: that is an
// environment signal, not a quaude divergence.
//
const { test, before, after } = require('node:test');
const { realHome } = require('../lib/suite-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { quaudeVersion } = require('../lib/live-frame-gate.cjs');
const { nativeVersion } = require('../../scripts/lib/native-oracle.cjs');
const { borrowedTurn, loginPlatformProblem, loginProblem, quotaProblem, replies, replied } = require('../lib/borrowed-login.cjs');
const { unjudged } = require('./matrix/recorded-reference.cjs');
const { tjsPath } = require('../lib/node-shim-helper.cjs');
const { buildProduct } = require('../lib/built-binary.cjs');
const { liveRenderSkipReason } = require('../lib/live-render-helper.cjs');
const { judgeCells } = require('./matrix/differential.cjs');
const { RENDERER, rendererFinding, rendererConditions } = require('../lib/stated-renderer.cjs');

// The answer must not appear in the prompt, so a rendered match cannot be the
// echoed input line.
const PROMPT = 'Reply with only the numeric result of 6 times 7, nothing else.';
const ANSWER = '42';

// THE PINNED native (scripts/lib/native-oracle.cjs resolveNativeClaude: CLODE_NATIVE_CLAUDE, else the pinned provider
// that runs here), never `claude` from PATH: that is the operator's own install, at whatever version its updater chose.
function nativeClaude() { return require('../../scripts/lib/native-oracle.cjs').resolveNativeClaude(); }
const STRIP = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[=>P]|\x1b\][^\x1b]*/g;
function lines(screen) { return screen.replace(STRIP, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')); }
// The model's answer rendered as its reply, never the input's echo or a clock (test/lib/borrowed-login.cjs replied).
function renderedAnswer(screen) { return replied(lines(screen).join('\n'), ANSWER); }

// Drive one real turn under a PTY, as the developer's login lent to a HOME of its own (test/lib/borrowed-login.cjs). The real
// home (test/lib/suite-home.cjs; exempt by name in test/ci/suite-home-hermetic.test.cjs) is named only so that `security`
// finds their Keychain: nothing in it is written, and no setting, hook or MCP server of theirs is loaded.
const lender = () => (realHome() || { HOME: os.homedir() }).HOME;
async function liveTurn(cmd) {
  let r;
  try {
    r = await borrowedTurn({ cmd, dir: fs.mkdtempSync(path.join(DIR, 'turn-')), realHome: lender(), prompt: PROMPT, echo: '6 times 7', answer: ANSWER, env: RENDERER.env });
  } catch {
    // The capture driver's error can quote its output.
    throw new Error('live turn capture failed (screen withheld)');
  }
  return { ...r, quota: quotaProblem(r.text), refused: renderedAnswer(r.text) ? null : r.problem };
}

// SKIP gates both tests. A missing login or quota after a valid native turn only gates
// quaude. A refusal unique to quaude still fails the comparison.
let QUAUDE_ALONE = null;
const VERSION_MS = Number(process.env.CLODE_VERSION_TIMEOUT_MS) || 60000;
let SKIP = null, NO_REFERENCE_SKIP = null, NATIVE = '', QUAUDE = '', DIR = null, NVER = null, NATIVE_FRAME = null, QUAUDE_FRAME = null;
before(async () => {
  if (process.env.CLODE_LIVE_ONLINE !== '1') { SKIP = 'live ONLINE opt-in only (set CLODE_LIVE_ONLINE=1; uses your real credentials and spends real tokens)'; return; }
  const liveRenderSkip = loginPlatformProblem() || liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  if (!tjsPath()) { SKIP = 'no tjs binary'; return; }
  const native = nativeClaude();
  if (!native) { SKIP = 'no pinned native Claude Code runs here'; return; }
  const nver = nativeVersion(native, { timeoutMs: VERSION_MS });
  NVER = /^(\d+\.\d+\.\d+)(?:\s|$)/.exec(nver)?.[1];
  if (!NVER || NVER !== require('../lib/provider-resolve.cjs').pinnedVersion()) { SKIP = 'native version does not match the upstream pin'; return; }

  const cannotStart = loginProblem({ realHome: lender() });
  if (cannotStart) { SKIP = `no turn was started: ${cannotStart}`; return; }
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-liveturn-'));
  const n = await liveTurn([native]);
  ({ text: NATIVE, frame: NATIVE_FRAME } = n);
  if (n.quota) { SKIP = n.quota; return; }
  if (!renderedAnswer(NATIVE)) { SKIP = `native could not complete a live turn (${n.refused || 'logged out/offline/model non-compliant'})`; return; }
  assert.ok(!/Not logged in/.test(NATIVE.replace(STRIP, '')), 'native was not logged in');
  assert.strictEqual(rendererFinding(NATIVE_FRAME, 'native'), null);

  const quaude = buildProduct({ dir: DIR, provider: native, engine: tjsPath(), timeout: 400000 });
  const said = quaudeVersion(quaude, { timeoutMs: VERSION_MS });
  if (nver !== said) { SKIP = 'version mismatch native vs quaude'; return; }
  const why = loginProblem({ realHome: lender() });
  if (why) { NO_REFERENCE_SKIP = `the login was refused on quaude's turn: ${why}`; return; }
  const q = await liveTurn([quaude]);
  ({ text: QUAUDE, frame: QUAUDE_FRAME } = q);
  if (q.quota) { NO_REFERENCE_SKIP = q.quota; return; }
  if (!q.refused) return;
  // REFUSED ON QUAUDE'S TURN, AFTER NATIVE WAS ANSWERED. Either the login went away in between, or quaude used it wrongly:
  // the same login under native once more tells. Not when the lender itself did not hand it over: that is known already.
  if (q.lenderRefused) { NO_REFERENCE_SKIP = `the login was refused on quaude's turn: ${q.refused}`; return; }
  const gone = loginProblem({ realHome: lender() });
  if (gone) { NO_REFERENCE_SKIP = `cannot recheck the login with native: ${gone}`; return; }
  const again = await liveTurn([native]);
  if (again.quota) { NO_REFERENCE_SKIP = again.quota; return; }
  if (renderedAnswer(again.text)) QUAUDE_ALONE = `quaude alone was refused: ${q.refused}; native, asked again right after with the same login, was answered`;
  else NO_REFERENCE_SKIP = `the login was refused on quaude's turn: ${q.refused}; native, asked again, ${again.refused ? `was refused too: ${again.refused}` : 'did not answer either'}`;
});
after(() => { if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } } });

test('native renders a live streamed response (harness + credentials sanity)', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  assert.ok(renderedAnswer(NATIVE), 'native did not render the response');
});

function quaudeRendered() {
  const q = QUAUDE.replace(STRIP, '');
  assert.ok(!/Not logged in/.test(q), 'quaude could not authenticate (credentials not reachable)');
  assert.ok(!/�|not implemented|not a function|TypeError|undefined is not|node-shim:/.test(q), 'quaude render shows a corruption/shim-error marker');
  assert.ok(renderedAnswer(QUAUDE), 'quaude did not render the streamed response (expected the model to answer 42)');
}

test('quaude renders the live streamed model response in the TUI (a real human turn)', (t) => {
  if (SKIP || NO_REFERENCE_SKIP) {
    unjudged(`quaude: recipe:G2: ${SKIP || NO_REFERENCE_SKIP}`);
    t.skip(SKIP || NO_REFERENCE_SKIP);
    return;
  }
  judgeCells({ rows: ['recipe:G2'], reference: 'upstream', referenceVersion: NVER, referenceOutput: replies(lines(NATIVE).join('\n')),
    conditions: () => rendererConditions(NATIVE_FRAME, QUAUDE_FRAME) }, {
    reference: () => assert.strictEqual(rendererFinding(NATIVE_FRAME, 'native'), null),
    // a refused login first: it is the cause of whatever else that screen lacks
    subject: () => { assert.strictEqual(QUAUDE_ALONE, null, QUAUDE_ALONE || ''); assert.strictEqual(rendererFinding(QUAUDE_FRAME, 'quaude'), null); quaudeRendered(); },
  });
});
