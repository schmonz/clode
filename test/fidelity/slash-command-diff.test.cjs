'use strict';
// H2 — slash-command dispatch is identical under naude and quaude. A slash
// command is parsed and handled LOCALLY (no model call), so `-p '/status'`
// prints a deterministic client message ("/status isn't available in this
// environment"). Run it under both engines and assert the (ANSI-stripped)
// output and exit status match — the slash parser/dispatch path is fidelity-clean. That is RECIPE H2 and no more: what
// /status itself shows is not run here, so the row slash:/status is not reported.
const test = require('node:test');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { throwawayHome } = require('../lib/throwaway-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { REPO, tjsPath, skipUnlessTjs, LOADER } = require('../lib/node-shim-helper.cjs');

const { debugFileArgs, readLog, assertDebugLogClean } = require('../lib/debug-log-gate.cjs');
const { judgeCells } = require('./matrix/differential.cjs');
function providerBin() { const p = process.env.CLODE_PROVIDER_BIN; return p && fs.existsSync(p) ? p : null; }
// THROUGH CLODE'S OWN STAGING (../lib/oracle-models.cjs's stageCli), not the raw
// extractor directly. The raw libexec/extract-claude-js.cjs emits the graph
// EXACTLY as upstream shipped it, residual cyclic
// `import.meta.require("/$bunfs/root/chunk-….js")` edges and all; only clode's
// staging (libexec/clode-extract.cjs) merges those away. This file used to call
// the raw extractor directly and died on the first residual require — see
// oracle-models.cjs's own header for the full incident (five CI jobs at once).
function stage(bin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slash-'));
  const { cli } = require('../lib/oracle-models.cjs').stageCli(bin, { dir });
  return { dir, cli };
}
const STRIP = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[=>]|\r/g;
function run(cmd, argv) {
  const bin = providerBin();
  const { dir, cli } = stage(bin);
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'slashcfg-'));
  const env = { ...process.env, ...throwawayHome(`${dir}-home`), CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_API_KEY: 'sk-ant-mock', NODE_PATH: path.join(REPO, 'deps', 'claude', 'node_modules') };
  // 180 s, as the other quaude -p turns (agentic-workflow-complete's 90 s plus staging): quaude's /status takes ~25-48 s
  // here alone (naude ~10 s), and under the full suite's load it passed 60 s, came back EMPTY, and read as "quaude
  // printed nothing" (2026-11-21). A run that did not finish now says so instead of passing as an empty answer.
  // a debug log beside the run (test/lib/debug-log-gate.cjs): naude's is the reference quaude's is held to
  const debugFile = `${dir}-debug.log`;
  return spawnCollect(cmd, [...argv(cli), '-p', '/status', ...debugFileArgs(debugFile)], { cwd: dir, env }, { timeoutMs: 180000 })
    .then((r) => ({ status: r.status, signal: r.signal, timedOut: r.timedOut, debugLog: readLog(debugFile),
      out: r.error ? String(r.error) : (r.stdout + r.stderr).replace(STRIP, '') }));
}
const line = (o) => (o.match(/\/status[^\n]*/) || [''])[0].trim();

test('slash-command dispatch (/status in -p) is identical under naude and quaude', async (t) => {
  if (skipUnlessTjs(t)) return;
  if (!providerBin()) { t.skip('no CLODE_PROVIDER_BIN'); return; }
  const naude = await run(process.execPath, (cli) => [cli]);
  const quaude = await run(tjsPath(), (cli) => ['run', LOADER, cli]);
  const nl = line(naude.out), ql = line(quaude.out);
  // THE MATRIX CELL (test/fidelity/matrix/differential.cjs): RECIPE H2, judged by exactly the assertions below, naude
  // the reference that ran.
  judgeCells({ rows: ['recipe:H2'], reference: 'naude', referenceOutput: nl,
    referenceTimedOut: naude.timedOut, subjectTimedOut: quaude.timedOut }, {
    reference: () => {
      assert.ok(!naude.timedOut, `naude -p /status did not finish (signal ${naude.signal}); it printed:\n${naude.out.slice(-400)}`);
      assert.strictEqual(naude.signal, null, `naude -p /status died of ${naude.signal}`);
      assert.ok(nl.length > 0, `naude produced no /status line:\n${naude.out.slice(-400)}`);
    },
    subject: () => {
      assert.ok(!quaude.timedOut, `quaude -p /status did not finish (signal ${quaude.signal}); it printed:\n${quaude.out.slice(-400)}`);
      assert.strictEqual(ql, nl, `quaude slash-command output must match naude\n  naude:  ${nl}\n  quaude: ${ql}`);
      assert.deepStrictEqual([quaude.status, quaude.signal], [naude.status, naude.signal], 'quaude -p /status must exit as naude does [status, signal]');
      assertDebugLogClean({ label: 'quaude (-p /status)', quaude: quaude.debugLog, reference: naude.debugLog });
    },
  });
});
