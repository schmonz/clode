'use strict';
// Interactive/PTY fidelity — the initial TUI render must match between native
// Claude Code and quaude. Captures both under a real pseudo-terminal (node-pty +
// @xterm/headless) and compares the ANSI-stripped meaningful text lines. This
// exercises the welcome-box + wide/unicode-char paint (the banner uses wide box-
// drawing glyphs) and the prompt, and asserts quaude shows no corruption.
// Builds a real quaude and spawns the bundle. On darwin that is opt-in
// (CLODE_LIVE_RENDER, matching the existing e2e-doctor-parity boundary)
// because it probes the macOS Keychain; elsewhere it runs by default — see
// live-render-helper.cjs.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sandbox, REPO } = require('../lib/e2e.cjs');
const { captureBoot, seedClaudeProfile, apeCmd } = require('../lib/e2e-pty.cjs');
const { tjsPath } = require('../lib/node-shim-helper.cjs');
const { buildProduct, naudeBeside } = require('../lib/built-binary.cjs');
const { liveRenderSkipReason } = require('../lib/live-render-helper.cjs');
const { judgeCells } = require('./matrix/differential.cjs');
const { RENDERER, rendererFinding, rendererConditions } = require('../lib/stated-renderer.cjs');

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
// Meaningful text lines: ANSI-stripped, trimmed, containing a letter, deduped.
function textLines(screen) {
  const seen = new Set();
  for (const raw of screen.replace(STRIP, '').split(/\r?\n/)) {
    const l = raw.replace(/\s+/g, ' ').trim();
    if (l && /[A-Za-z]/.test(l)) seen.add(l);
  }
  return seen;
}

const linesApart = (nat, ours) => ({ missing: [...nat].filter((l) => !ours.has(l)), extra: [...ours].filter((l) => !nat.has(l)) });

let SKIP = null, NATIVE = '', QUAUDE = '', SBX = null, SBX2 = null, SBX3 = null, DIR = null, NVER = null, QUAUDE_ERR = null, QUAUDE_BROKEN = null;
const NAUDE = { skip: null, broken: null, err: null, text: '' };   // no naude here, its build failed, its capture failed, its screen
const FRAMES = {};   // each side's judged frame, for what the cell may say of the renderer
before(async () => {
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  if (!tjsPath()) { SKIP = 'no tjs binary'; return; }
  const native = nativeClaude();
  if (!native) { SKIP = require('../lib/provider-resolve.cjs').runnableNativeSkip(); return; }
  // it runs here, so one that gives no version now is a failure, thrown, and no skip of the whole file
  const nver = require('../../scripts/lib/native-oracle.cjs').nativeVersion(native);
  NVER = (/^(\d+\.\d+\.\d+)/.exec(nver) || [])[1] || nver;
  SBX = sandbox();
  seedClaudeProfile(SBX.home, { cwd: REPO });
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-render-'));
  // Built from this very native, so another version, or none, is the build's failure, never a skip: thrown by every
  // quaude test below, and kept here so that naude is judged all the same.
  let quaude = null;
  try {
    quaude = buildProduct({ dir: DIR, provider: native, engine: tjsPath() });
    const qver = version([quaude], cleanEnv());
    if (nver !== qver) throw new Error(`the quaude built from native ${nver} says ${JSON.stringify(qver)}`);
  } catch (e) { QUAUDE_BROKEN = e; }
  // NAUDE, a second subject against the same native frame (test/lib/built-binary.cjs naudeBeside); its build failing, like
  // quaude's, fails its own tests and nobody else's
  let naude = null;
  try { const n = naudeBeside(native); if (n.skip) NAUDE.skip = n.skip; else naude = n.path; } catch (e) { NAUDE.broken = e; }
  // A FRESH, identically seeded sandbox per side, as test/lib/frame-oracle.cjs gives its captures.
  // One shared HOME let the first run's config writes decide what the second one painted:
  // 2.1.283 shows "Auto mode is now Claude Code's default permission mode" once and records
  // hasSeenAutoDefaultNotice, so native (run first) painted it and quaude never could (the
  // linux-x64-pty mirror, 2026-09-26: five "missing" lines, all of that notice).
  SBX2 = sandbox();
  seedClaudeProfile(SBX2.home, { cwd: REPO });
  // Each side's BOOT FRAME once its paint has settled (captureBoot: tui-screen's measured boot
  // window, which waits out the welcome screen's self-timed elements), not its screen at a fixed
  // 10 s: a window a loaded box outruns (test/ci/fixed-window-captures.test.cjs), and one that could
  // read the two sides at different points of the same self-timed notification.
  const opts = { rows: 40, cols: 100, env: { DISABLE_AUTOUPDATER: '1', ...RENDERER.env } };
  const shoot = async (sbx, cmd, who) => {
    const boot = await captureBoot(sbx, { ...opts, cmd });
    if (!boot.settled) throw new Error(`${who}'s boot frame never painted and settled (${boot.ms} ms):\n${boot.text}`);
    FRAMES[who] = boot.frame;
    const odd = rendererFinding(boot.frame, who);
    if (odd) throw new Error(odd);
    return boot.text;
  };
  NATIVE = await shoot(SBX, [native], 'native');
  // quaude's capture failing (never settled, after native's did) is quaude's finding, not the harness's: kept, and thrown
  // by the tests below, so the matrix cell can say diverge where a before() that threw would report nothing.
  if (!QUAUDE_BROKEN) try { QUAUDE = await shoot(SBX2, [quaude], 'quaude'); } catch (e) { QUAUDE_ERR = e; }
  if (naude) try { SBX3 = sandbox(); seedClaudeProfile(SBX3.home, { cwd: REPO }); } catch (e) { NAUDE.broken = e; }   // the harness's fault: naude's test fails, no cell
  if (naude && !NAUDE.broken) {
    try { NAUDE.text = await shoot(SBX3, [naude], 'naude'); } catch (e) { NAUDE.err = e; }
  }
});
after(() => {
  for (const sbx of [SBX, SBX2, SBX3]) {
    if (sbx) { try { fs.rmSync(sbx.dir, { recursive: true, force: true }); } catch { /* */ } }
  }
  if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } }
});

function paintsClean(who, text, err) {
  if (err) throw err;
  assert.ok(text.length > 200, `${who} render too small:\n${text.slice(0, 300)}`);
  const bad = /�|not implemented|not a function|TypeError|undefined is not|node-shim:/;
  assert.doesNotMatch(text.replace(STRIP, ''), bad, `${who} render shows a corruption/shim-error marker`);
}

test('quaude initial TUI paints (welcome + prompt) without corruption', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  if (QUAUDE_BROKEN) throw QUAUDE_BROKEN;
  paintsClean('quaude', QUAUDE, QUAUDE_ERR);
});

// THE MATRIX CELL (test/fidelity/matrix/differential.cjs): RECIPE F6, against the pinned native, judged by this test's
// assertions and the paint check above (a corrupt paint is no match, whichever test reports it).
function judgeLines(subject, text, err) {
  const nat = textLines(NATIVE), ours = textLines(text);
  judgeCells({ subject, rows: ['recipe:F6'], reference: 'upstream', referenceVersion: NVER, referenceOutput: [...nat],
    conditions: () => rendererConditions(FRAMES.native, FRAMES[subject], subject) }, {
    reference: () => assert.ok(nat.size > 3, `native render captured too little (${nat.size} lines)`),
    subject: () => {
      paintsClean(subject, text, err);
      // Every meaningful native line must also appear in the subject's, and none of its own: a line native does not paint
      // is as much a wrong screen (fidelity of the paint).
      assert.deepStrictEqual(linesApart(nat, ours), { missing: [], extra: [] }, `${subject}'s render lines are not native's`);
    },
  });
}
test('a line only the subject paints is apart, as one it lacks is', () => {
  assert.deepStrictEqual(linesApart(new Set(['a', 'b']), new Set(['b', 'c'])), { missing: ['a'], extra: ['c'] });
});
test('quaude initial TUI meaningful text lines match native Claude Code', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  if (QUAUDE_BROKEN) throw QUAUDE_BROKEN;
  judgeLines('quaude', QUAUDE, QUAUDE_ERR);
});
test('naude initial TUI paints without corruption, and its meaningful text lines match native Claude Code', (t) => {
  if (SKIP || NAUDE.skip) { t.skip(SKIP || NAUDE.skip); return; }
  if (NAUDE.broken) throw NAUDE.broken;
  judgeLines('naude', NAUDE.text, NAUDE.err);
});
