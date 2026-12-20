'use strict';
// baude-soak.online.test.cjs — plan 2a's reliability gate on linux-x64: real upstream Claude Code at baudePin(),
// blobulated into one baude file (test/baude-online.cjs), run as `baude -p hello` BAUDE_SOAK_N times (default 100)
// through scripts/baude-soak.sh. With no login, the expected result is exit 1 and "Not logged in" within 90 s; at
// least ceil(0.99 * N) runs must get it. The runs share one temp HOME and unpack cache, as one user's would, so only
// the first run unpacks. A hung run's whole tree is SIGKILLed by the harness (SIGTERM does not stop a hung Claude
// under Blink), and the harness itself is SIGKILLed if it overruns N runs' worth of time.
// It is marked todo until plan 2a Task 4's Blink fixes land: the baseline (docs/baude-reliability.md) is far below
// the gate. Online and Linux x64 only, like test/blink-claude.online.test.cjs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO, why, baudeFile, claudeEnv } = require('./baude-online.cjs');

const SOAK = path.join(REPO, 'scripts', 'baude-soak.sh');

test('baude-soak-p-hello', { todo: 'plan 2a Task 4' }, async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const n = Number(process.env.BAUDE_SOAK_N || 100);
  assert.ok(Number.isInteger(n) && n > 0, `BAUDE_SOAK_N must be a positive integer, not ${process.env.BAUDE_SOAK_N}`);
  const { baude } = await baudeFile();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-soak-'));
  try {
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(proj);
    const tsv = path.join(dir, 'soak.tsv');
    const r = spawnSync('/bin/sh', [SOAK, '-n', String(n), '-t', '90', '-e', '1', '-m', 'Not logged in', '-o', tsv,
      '--', baude, '-p', 'hello'],
    { encoding: 'utf8', cwd: proj, env: claudeEnv(dir), timeout: n * 120000, killSignal: 'SIGKILL' });
    const m = /soak: N=(\d+) ok=(\d+) crash=(\d+) hang=(\d+) wrong=(\d+)/.exec(r.stdout);
    assert.ok(m, `baude-soak.sh printed no summary (exit ${r.status}, signal ${r.signal}): ${r.stdout}${r.stderr}`);
    const rows = fs.readFileSync(tsv, 'utf8');
    assert.strictEqual(Number(m[1]), n, `the soak ran ${m[1]} of ${n}:\n${rows}`);
    const need = Math.ceil(0.99 * n);
    assert.ok(Number(m[2]) >= need, `${m[0]}: ${m[2]} ok, the gate needs ${need}.\nrun result rc seconds\n${rows}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
