'use strict';
// throwawayHome's env leaves nothing in the box's shared /tmp/claude-<uid> (every-tool Task 3 fix round).
//
// WHAT HAPPENED. Claude Code's per-uid temp dir defaults to /tmp/claude-<uid>. A turn whose Bash tool runs makes a
// directory there named for its working directory, and every agentic row ran one with test/lib/throwaway-home.cjs's env
// spread, which set HOME and CLAUDE_CONFIG_DIR but not CLAUDE_CODE_TMPDIR: this box had 1110 dirs there
// named for a temp cwd (35 of them agentic-tools' `...-T-agtool-*`), beside the developer's own sessions. throwawayHome now sets
// CLAUDE_CODE_TMPDIR to a private dir under the test's own.
//
// THE ROW: one -p turn whose Bash tool runs, with exactly the spread the agentic rows use
// ({ ...process.env, ...throwawayHome(dir), mock }), by a quaude built from this tree and by native where one runs.
// Nothing named for the turn's cwd appears in /tmp/claude-<uid>, and the dir lands under the throwaway tmp instead.
// THE CONTROL: the same turn with CLAUDE_CODE_TMPDIR taken out of the env DOES leave one there (then removed), so the
// check can fail.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { throwawayHome } = require('../lib/throwaway-home.cjs');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { builtQuaude } = require('../lib/built-binary.cjs');
const { rgOracle } = require('../lib/provider-resolve.cjs');
const { startMockAnthropic, cannedSSE, cannedToolUseSSE } = require('../lib/mock-anthropic-helper.cjs');
const { toolResultText, assertFailsOnMissingOutput } = require('../../scripts/lib/tool-result.cjs');
const { debugFileArgs, readLog, assertDebugLogClean } = require('../lib/debug-log-gate.cjs');

const SKIP = process.platform === 'win32' ? 'the per-uid dir is /tmp/claude-<uid>, a POSIX path' : false;
// The shared dir a turn uses without CLAUDE_CODE_TMPDIR, as the carve chooses it. Bun constant-folds the platform at
// build time, so each carve has its own answer: darwin's returns "/tmp", linux's os.tmpdir() (2.1.337: `return"/tmp"`
// vs `return m()`, m being os's tmpdir). The test's TMPDIR is the run's own dir, so on linux the leak lands there (ci
// 48003080581: nothing in /tmp/claude-1001, the turn's dir under TMPDIR).
const SHARED = () => path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), `claude-${process.getuid()}`);
const BASH = { name: 'Bash', input: { command: 'echo TMP-PROBE-$((6*7))' }, id: 'toolu_tmp_probe' };
const ran = (m) => toolResultText(m, BASH.id).includes('TMP-PROBE-42');
// The entries a turn added to `dir`: those present after it and not before. Not by name: the cwd-named filter this
// replaced matched on macOS and found nothing on Linux, so the control failed there and left its dir behind for the
// suite's /tmp check (ci 47978115857, linux-x64-musl suite row).
const entries = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
// An added entry counts only if it OUTLIVES an fs.watch probe: every Claude Code on the box (the session running this
// suite among them) makes a transient `fswatch-probe-<random>` in the shared dir and removes it within ~1.5 s (the
// carve's zn=1500), so one caught mid-life was blamed on the turn (2026-12-08, native, fixed case). A turn's own
// leftover stays; a probe is gone after the wait, which is paid only when something was added.
const PROBE_LIFETIME_MS = 4000;
const turnEntries = async (dir, before) => {
  const added = entries(dir).filter((e) => !before.includes(e));
  if (!added.length) return added;
  await new Promise((r) => setTimeout(r, PROBE_LIFETIME_MS));
  const now = entries(dir);
  return added.filter((e) => now.includes(e));
};

async function turn(bin, withTmp) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-probe-')));
  const home = throwawayHome(dir);
  const mock = await startMockAnthropic({
    respond: (seen) => seen.includes(BASH.id) ? cannedSSE('TMP-DONE') : cannedToolUseSSE(BASH.name, BASH.input, BASH.id),
  });
  try {
    const env = { ...process.env, ...home, ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'sk-ant-mock' };
    if (!withTmp) delete env.CLAUDE_CODE_TMPDIR;
    // a debug log beside the turn (test/lib/debug-log-gate.cjs); quaude's is read by the test
    const debugFile = path.join(dir, 'turn-debug.log');
    const own = path.join(home.CLAUDE_CODE_TMPDIR, `claude-${process.getuid()}`);
    const before = { shared: entries(SHARED()), own: entries(own) };
    const r = await spawnCollect(bin, ['-p', 'probe', '--allowedTools', 'Bash', ...debugFileArgs(debugFile)], { cwd: dir, env }, { timeoutMs: 180000 });
    return { r, dir, home, mock, debugLog: readLog(debugFile), shared: await turnEntries(SHARED(), before.shared), own: await turnEntries(own, before.own),
      sharedAll: entries(SHARED()), sharedWasThere: fs.existsSync(SHARED()) && before.shared.length > 0 };
  } finally { await mock.close(); }
}

test('a turn with throwawayHome\'s env leaves nothing in /tmp/claude-<uid>; without its CLAUDE_CODE_TMPDIR it does', { skip: SKIP }, async (t) => {
  const bins = [];
  const q = builtQuaude();
  if (!q.skip) bins.push(['quaude', q.path]);
  const native = rgOracle(process.env);
  if (native) bins.push(['native', native]);
  if (!bins.length) { t.skip(`no quaude (${q.skip}) and no native that runs`); return; }
  assertFailsOnMissingOutput(ran, BASH);
  for (const [label, bin] of bins) {
    const fixed = await turn(bin, true);
    try {
      assert.strictEqual(fixed.r.status, 0, `${label}: ${fixed.r.stderr.slice(0, 800)}`);
      assert.ok(ran(fixed.mock), `${label}: the Bash tool ran: ${JSON.stringify(toolResultText(fixed.mock, BASH.id))}`);
      assert.deepStrictEqual(fixed.shared, [], `${label}: the turn left ${fixed.shared.join(', ')} in ${SHARED()}`);
      assert.ok(fixed.own.length >= 1, `${label}: the turn's dir is under the throwaway CLAUDE_CODE_TMPDIR`);
      // quaude's --debug log, READ: the absolute rules (native's turn, when it runs, comes after it here)
      if (label === 'quaude') assertDebugLogClean({ label: 'quaude (the CLAUDE_CODE_TMPDIR turn)', quaude: fixed.debugLog });
    } finally { fs.rmSync(fixed.dir, { recursive: true, force: true }); }
    // the control: the leak is real when CLAUDE_CODE_TMPDIR is not set (and what it leaves is removed at once)
    const leaky = await turn(bin, false);
    try {
      assert.ok(ran(leaky.mock), `${label} (control): the Bash tool ran`);
      assert.ok(leaky.shared.length >= 1, `${label} (control): without CLAUDE_CODE_TMPDIR the turn leaves its dir in ${SHARED()}; it added ${JSON.stringify(leaky.shared)}, which holds ${JSON.stringify(leaky.sharedAll)}`);
    } finally {
      for (const e of leaky.shared) fs.rmSync(path.join(SHARED(), e), { recursive: true, force: true });
      // the turn made the per-uid dir itself: remove it too, if it is empty (never another session's dir)
      if (!leaky.sharedWasThere) { try { fs.rmdirSync(SHARED()); } catch { /* not empty, or not there */ } }
      fs.rmSync(leaky.dir, { recursive: true, force: true });
    }
  }
});
