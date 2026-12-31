'use strict';
// Interactive/PTY fidelity (D6) — a SIGWINCH resize must reflow the TUI. Starts
// both native Claude Code and a built quaude wide (100 cols), resizes the PTY
// down to 60 cols mid-run (node-pty's resize() delivers SIGWINCH to the child),
// and asserts quaude's frame reflows to the new width exactly like native — the
// bundle's Ink reflow depends on the shim delivering SIGWINCH AND an updated
// process.stdout.columns. A broken signal/columns path would leave stale wide
// lines (>65 cols) or corrupt the frame. Builds a real quaude and spawns the
// bundle. On darwin that is opt-in (CLODE_LIVE_RENDER, matching the other PTY
// differential tests) because it probes the macOS Keychain; elsewhere it runs
// by default — see live-render-helper.cjs.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sandbox, REPO } = require('../lib/e2e.cjs');
const { captureSession, frameText, seedClaudeProfile, apeCmd } = require('../lib/e2e-pty.cjs');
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
// The rendered line widths (ANSI-stripped, trailing space trimmed), non-empty.
function lineWidths(screen) {
  return screen.replace(STRIP, '').split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, '').length).filter((n) => n > 0);
}
const NARROW = 60;

let SKIP = null, NATIVE = '', QUAUDE = '', DIR = null, NVER = null, QUAUDE_ERR = null, QUAUDE_BROKEN = null;
const NAUDE = { skip: null, broken: null, err: null, text: '' };   // no naude here, its build failed, its capture failed, its screen
const SBXS = [];   // one per side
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
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-resize-'));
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
  // Start wide (100); once boot has settled, resize down to 60 cols; take the frame once the
  // reflow the resize causes has been painted and has settled. It used to resize at a fixed 5 s
  // and read the screen at 9 s, a guess a loaded box outruns (test/ci/fixed-window-captures.test.cjs).
  const opts = { rows: 40, cols: 100, script: [{ label: 'narrow', resize: `${NARROW}x40` }], env: { DISABLE_AUTOUPDATER: '1', ...RENDERER.env } };
  // A FRESH, identically seeded sandbox per side, as interactive-render-diff's: what an earlier side wrote in a shared
  // HOME would decide what a later one paints.
  const seeded = () => { const sbx = sandbox(); SBXS.push(sbx); seedClaudeProfile(sbx.home, { cwd: REPO }); return sbx; };
  const shoot = async (sbx, cmd, who) => {
    const s = await captureSession(sbx, { ...opts, cmd });
    const narrow = s.frames.find((f) => f.label === 'narrow');
    if (!narrow || !narrow.settled) {
      const last = s.frames[s.frames.length - 1];
      throw new Error(`${who} never repainted and settled after the resize (${JSON.stringify(s.frames.map((f) => [f.label, f.settled, f.ms]))}):\n${last ? frameText(last.frame) : ''}`);
    }
    FRAMES[who] = narrow.frame;
    const odd = rendererFinding(narrow.frame, who);
    if (odd) throw new Error(odd);
    return frameText(narrow.frame);
  };
  NATIVE = await shoot(seeded(), [native], 'native');
  // quaude's capture failing (never settled, after native's did) is quaude's finding, not the harness's: kept, and thrown
  // by the tests below, so the matrix cell can say diverge where a before() that threw would report nothing.
  // Its sandbox failing is the harness's: thrown here, and no cell.
  const quaudeSbx = seeded(), naudeSbx = naude && seeded();
  if (!QUAUDE_BROKEN) try { QUAUDE = await shoot(quaudeSbx, [quaude], 'quaude'); } catch (e) { QUAUDE_ERR = e; }
  if (naude) try { NAUDE.text = await shoot(naudeSbx, [naude], 'naude'); } catch (e) { NAUDE.err = e; }
});
after(() => {
  for (const sbx of SBXS) { try { fs.rmSync(sbx.dir, { recursive: true, force: true }); } catch { /* */ } }
  if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } }
});

function nativeReflowed() {
  const w = lineWidths(NATIVE);
  assert.ok(w.length > 3, `native render captured too little:\n${NATIVE.slice(-400)}`);
  // The frame reflowed: nothing wider than the new terminal (a small slack for
  // rounding), and the max line reaches the new width (the rule spans it).
  assert.ok(Math.max(...w) <= NARROW + 2, `native did not reflow: max width ${Math.max(...w)} > ${NARROW}`);
  assert.ok(Math.max(...w) >= NARROW - 4, `native reflow suspiciously narrow: ${Math.max(...w)}`);
}

test('native reflows to the narrower width on SIGWINCH (harness sanity)', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  nativeReflowed();
});

function reflowed(who, text, err) {
  if (err) throw err;
  const q = text.replace(STRIP, '');
  assert.doesNotMatch(q, /�|not implemented|not a function|TypeError|undefined is not|node-shim:/, `${who} render shows a corruption/shim-error marker`);
  const qw = lineWidths(text);
  assert.ok(qw.length > 3, `${who} render captured too little:\n${text.slice(-400)}`);
  // SIGWINCH delivered + columns updated: no line stayed at the original 100-col
  // width (a broken signal/columns path leaves the wide frame).
  const staleWide = qw.filter((n) => n > NARROW + 5);
  assert.deepStrictEqual(staleWide, [], `${who} left stale wide lines after resize (SIGWINCH/columns not honored): ${staleWide.join(',')}\n${text.slice(-500)}`);
  // And it reflows to the same max width as native (fidelity of the reflow).
  assert.strictEqual(Math.max(...qw), Math.max(...lineWidths(NATIVE)),
    `${who} reflow width != native\n  native: ${Math.max(...lineWidths(NATIVE))}\n  ${who}: ${Math.max(...qw)}`);
}

// THE MATRIX CELL (test/fidelity/matrix/differential.cjs): RECIPE D6, against the pinned native. Native's own reflow
// (the harness sanity above) is the reference's check: a native that did not reflow judges nothing.
function judgeReflow(subject, text, err) {
  judgeCells({ subject, rows: ['recipe:D6'], reference: 'upstream', referenceVersion: NVER, referenceOutput: lineWidths(NATIVE),
    conditions: () => rendererConditions(FRAMES.native, FRAMES[subject], subject) },
    { reference: nativeReflowed, subject: () => reflowed(subject, text, err) });
}
test('quaude reflows to the same width as native on SIGWINCH (no stale wide frame)', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  if (QUAUDE_BROKEN) throw QUAUDE_BROKEN;
  judgeReflow('quaude', QUAUDE, QUAUDE_ERR);
});
test('naude reflows to the same width as native on SIGWINCH (no stale wide frame)', (t) => {
  if (SKIP || NAUDE.skip) { t.skip(SKIP || NAUDE.skip); return; }
  if (NAUDE.broken) throw NAUDE.broken;
  judgeReflow('naude', NAUDE.text, NAUDE.err);
});
