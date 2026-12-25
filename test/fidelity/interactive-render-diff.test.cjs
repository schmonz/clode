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
const { sandbox, REPO } = require('../e2e.cjs');
const { captureBoot, seedClaudeProfile, apeCmd } = require('../e2e-pty.cjs');
const { tjsPath } = require('../node-shim-helper.cjs');
const { liveRenderSkipReason } = require('../live-render-helper.cjs');
const { judgeCells } = require('./matrix/differential.cjs');
const { RENDERER, rendererFinding } = require('../stated-renderer.cjs');

const ENTRY = path.join(REPO, 'scripts', 'stage0.mjs');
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

let SKIP = null, NATIVE = '', QUAUDE = '', SBX = null, SBX2 = null, DIR = null, NVER = null, QUAUDE_ERR = null;
before(async () => {
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  if (!tjsPath()) { SKIP = 'no tjs binary'; return; }
  const native = nativeClaude();
  if (!native) { SKIP = 'no pinned native claude (set CLODE_PROVIDER_BIN to the pinned provider, or CLODE_NATIVE_CLAUDE)'; return; }
  const nver = version([native], cleanEnv({ DISABLE_AUTOUPDATER: '1' }));
  if (!nver) { SKIP = 'native claude did not run here'; return; }
  NVER = (/^(\d+\.\d+\.\d+)/.exec(nver) || [])[1] || nver;
  SBX = sandbox();
  seedClaudeProfile(SBX.home, { cwd: REPO });
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-render-'));
  const quaude = path.join(DIR, 'quaude');
  const build = spawnSync(process.execPath, [ENTRY, 'build', '--out', quaude], {
    encoding: 'utf8', timeout: 300000,
    env: { ...process.env, CLODE_CLAUDE_BIN: native, CLODE_CACHE: path.join(DIR, 'cache'), CLODE_TJS: tjsPath(), DYLD_INSERT_LIBRARIES: '' },
  });
  if (build.status !== 0) { SKIP = `clode build failed:\n${build.stdout}\n${build.stderr}`; return; }
  if (nver !== version([quaude], cleanEnv())) { SKIP = 'version mismatch native vs quaude'; return; }
  // A FRESH, identically seeded sandbox per side, as test/frame-oracle.cjs gives its captures.
  // One shared HOME let the first run's config writes decide what the second one painted:
  // 2.1.283 shows "Auto mode is now Claude Code's default permission mode" once and records
  // hasSeenAutoDefaultNotice, so native (run first) painted it and quaude never could (the
  // linux-x64-pty mirror, 2026-09-26: five "missing" lines, all of that notice).
  SBX2 = sandbox();
  seedClaudeProfile(SBX2.home, { cwd: REPO });
  // Each side's BOOT FRAME once its paint has settled (captureBoot: tui-screen's measured boot
  // window, which waits out the welcome screen's self-timed elements), not its screen at a fixed
  // 10 s: a window a loaded box outruns (test/fixed-window-captures.test.cjs), and one that could
  // read the two sides at different points of the same self-timed notification.
  const opts = { rows: 40, cols: 100, env: { DISABLE_AUTOUPDATER: '1', ...RENDERER.env } };
  const shoot = async (sbx, cmd, who) => {
    const boot = await captureBoot(sbx, { ...opts, cmd });
    if (!boot.settled) throw new Error(`${who}'s boot frame never painted and settled (${boot.ms} ms):\n${boot.text}`);
    const odd = rendererFinding(boot.frame, who);
    if (odd) throw new Error(odd);
    return boot.text;
  };
  NATIVE = await shoot(SBX, [native], 'native');
  // quaude's capture failing (never settled, after native's did) is quaude's finding, not the harness's: kept, and thrown
  // by the tests below, so the matrix cell can say diverge where a before() that threw would report nothing.
  try { QUAUDE = await shoot(SBX2, [quaude], 'quaude'); } catch (e) { QUAUDE_ERR = e; }
});
function assertQuaudeCaptured() { if (QUAUDE_ERR) throw QUAUDE_ERR; }
after(() => {
  for (const sbx of [SBX, SBX2]) {
    if (sbx) { try { fs.rmSync(sbx.dir, { recursive: true, force: true }); } catch { /* */ } }
  }
  if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } }
});

function paintsClean() {
  assertQuaudeCaptured();
  assert.ok(QUAUDE.length > 200, `quaude render too small:\n${QUAUDE.slice(0, 300)}`);
  const bad = /�|not implemented|not a function|TypeError|undefined is not|node-shim:/;
  assert.doesNotMatch(QUAUDE.replace(STRIP, ''), bad, 'quaude render shows a corruption/shim-error marker');
}

test('quaude initial TUI paints (welcome + prompt) without corruption', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  paintsClean();
});

// THE MATRIX CELL (test/fidelity/matrix/differential.cjs): RECIPE F6, against the pinned native, judged by this test's
// assertions and the paint check above (a corrupt paint is no match, whichever test reports it).
test('quaude initial TUI meaningful text lines match native Claude Code', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  const nat = textLines(NATIVE), qua = textLines(QUAUDE);
  judgeCells({ rows: ['recipe:F6'], reference: 'upstream', referenceVersion: NVER, referenceOutput: [...nat],
    conditions: RENDERER.conditions }, {
    reference: () => assert.ok(nat.size > 3, `native render captured too little (${nat.size} lines)`),
    subject: () => {
      paintsClean();
      // Every meaningful native line must also appear in quaude (fidelity of the paint).
      const missing = [...nat].filter((l) => !qua.has(l));
      assert.deepStrictEqual(missing, [], `quaude is missing native render lines:\n${missing.join('\n')}`);
    },
  });
});
