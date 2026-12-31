'use strict';
// M1 (phase 3): the real Ink TUI renders under a built quaude (tjs + node-shim).
// Builds a real quaude (`clode build`) and spawns IT directly (no
// launcher/CLODE_ENGINE involved — a blobulated quaude carries its own engine and
// deps as members). On darwin this is opt-in (spawning the real bundle probes
// the macOS Keychain); elsewhere it runs by default — see
// live-render-helper.cjs. Gates: CLODE_TJS (or build/tjs/tjs) + a resolvable
// provider + (darwin only) CLODE_LIVE_RENDER=1.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sandbox, REPO } = require('../lib/e2e.cjs');
const { seedClaudeProfile, captureBoot } = require('../lib/e2e-pty.cjs');
const { tjsPath } = require('../lib/node-shim-helper.cjs');
const { buildProduct } = require('../lib/built-binary.cjs');
const { liveRenderSkipReason } = require('../lib/live-render-helper.cjs');
const { removeNamingRefusals } = require('../lib/suite-home.cjs');

// THE PINNED PROVIDER (test/lib/provider-resolve.cjs providerBin), never clode-resolve's resolveClaudeBin, which ends at PATH,
// nor the operator's ~/.local/bin/claude launcher (fidelity-matrix Task 7b): both are whatever version the operator's
// updater last fetched, an ahead-of-time build from 2.1.339 on that clode cannot build a quaude from.
function realProvider() {
  return require('../lib/provider-resolve.cjs').providerBin();
}

let SKIP = null, SCREEN = '', BOOT = null, CAPTURE_ERROR = null, SBX = null, DIR = null;
before(async () => {
  if (!tjsPath()) { SKIP = 'no tjs binary (CLODE_TJS or build/tjs/tjs)'; return; }
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  const provider = realProvider();
  if (!provider) { SKIP = require('../lib/provider-resolve.cjs').skipReason(); return; }
  SBX = sandbox();
  seedClaudeProfile(SBX.home, { cwd: REPO });
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-tui-tjs-'));
  const quaude = buildProduct({ dir: DIR, provider, engine: tjsPath() });
  // The boot frame once its paint has settled (captureBoot), not the screen at a fixed 12 s: a fixed
  // window is outrun on a loaded box (test/ci/fixed-window-captures.test.cjs). The capture THROWS when the
  // driver reports quaude outlived its stop (exit 4, tui-screen.cjs stopChild) or produced no frame
  // sequence; that error is kept for the second test, which is about exactly that. windows-amd64-tui
  // (CI 44460009323) found quaude.exe still mapped at cleanup, because the driver's kill never reached
  // it on Windows and nothing waited.
  try {
    BOOT = await captureBoot(SBX, { cmd: [quaude] });
    SCREEN = BOOT.text;
  } catch (e) { CAPTURE_ERROR = e; }
});
// A dir that will not go is a finding, named entry by entry (suite-home.cjs removeNamingRefusals), never swallowed:
// windows-amd64-tui (CI 44443821699) failed removing the suite home at exit with node's root-only EPERM, and these two
// (DIR holds the built quaude.exe) used to fail, if they did, silently. Both are tried before either failure is thrown.
after(() => {
  const failures = [];
  if (SBX) { try { removeNamingRefusals(SBX.dir, { what: 'the e2e sandbox' }); } catch (e) { failures.push(e); } }
  if (DIR) { try { removeNamingRefusals(DIR, { what: 'the build dir (quaude, its cache and state)' }); } catch (e) { failures.push(e); } }
  if (failures.length) throw new Error(failures.map((e) => e.message).join('\n'));
});

test('TUI renders the welcome box (Claude Code) under a built quaude', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  assert.ifError(CAPTURE_ERROR);
  assert.ok(BOOT.settled, `the TUI never painted and settled (${BOOT.ms} ms):\n${SCREEN}`);
  assert.match(SCREEN, /Claude Code/);
});

test('the driver stopped the built quaude and saw it gone before it returned (it outlives nothing)', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  // captureSession refuses a driver exit 4 (the TUI outlived its stop) and any exit that left no whole
  // frame sequence, so no error here is the driver's word that quaude was stopped and gone.
  assert.ifError(CAPTURE_ERROR);
});
