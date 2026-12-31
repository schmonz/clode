'use strict';
// The parity oracle: ONE staged cli.cjs, run under BOTH build targets' runtimes
// against the same offline mock, diffed.
//
//   naude-model  = cli.cjs under real node   -> the REFERENCE (native built-ins)
//   quaude-model = cli.cjs under tjs + shim  -> the SUBJECT (our node-shim)
//
// This is what `clode build naude` and `clode build` produce, minus the
// packaging (test/ci/oracle-binaries.test.cjs proves the packaged binaries agree
// with these models). Nothing here touches scripts/stage0.mjs or CLODE_ENGINE: the
// builder-only surface has no runner, and the gate that guards quaude's shim
// must outlive it.
//
// SKIPs unless a Bun-packaged CC provider resolves (CLODE_PROVIDER_BIN,
// CLODE_CLAUDE_BIN, or the provider store); the quaude side also needs a tjs.
const test = require('node:test');
const assert = require('node:assert');
const { skipUnlessTjs } = require('../lib/node-shim-helper.cjs');
const { startMockAnthropic } = require('../lib/mock-anthropic-helper.cjs');
const { stageProviderCli, providerSkipReason, runNaudeModelAsync, runQuaudeModelAsync } = require('../lib/oracle-models.cjs');
const { runScanned, runReference } = require('../lib/debug-log-gate.cjs');

const TIMEOUT = 90000;

// HERMETICITY (2026-08-06): this used to inherit the operator's real HOME, so
// both models read the real ~/.claude — including ~/.claude/.credentials.json.
// The mere PRESENCE of that file was open bug #1, so this "hermetic mock" oracle
// failed on any box where the operator was logged in, for a reason unrelated to
// the mock. Worse for a DIFFERENTIAL: naude and quaude read the same real HOME
// and can disagree about it, so the diff under test stops being just the engine.
// One fresh HOME per model run.
const fsx = require('node:fs');
const osx = require('node:os');
const pathx = require('node:path');
function freshHome() {
  const home = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'oracle-home-'));
  fsx.mkdirSync(pathx.join(home, '.claude'), { recursive: true });
  return home;
}
// KEYCHAIN HERMETICITY: the naude-model side runs cli.cjs under REAL node with NO
// shim in the loop, so with a real HOME and ANTHROPIC_API_KEY already set,
// naude-model calls the REAL `security find-generic-password -a <user> -w -s
// "Claude Code"/"Claude Code-credentials"` against the operator's real login
// Keychain — the "naming the operator's own account" dialog half of the original
// bug report. `security` is shadowed centrally now: test/run.mjs prepends a stub
// dir to `process.env.PATH` before this file (or any other) is even loaded, so
// `...process.env` below already carries the shadow — nothing file-local to add.
// See test/run.mjs's own comment for why a PREPENDED stub dir (not an emptied
// PATH) is required to shadow `security` without also losing rg/bfs/ugrep/git/sh
// resolution, and test/ci/central-security-stub.test.cjs for the positive-control
// proof that a spawned child actually reaches the stub.
function mockEnv(mock, home = freshHome()) {
  return {
    ...process.env,
    HOME: home,                              // never the operator's real ~/.claude
    CLAUDE_CONFIG_DIR: pathx.join(home, '.claude'),
    CLODE_DEPS: pathx.join(home, 'deps'),
    CLODE_CACHE: pathx.join(home, 'cache'),
    ANTHROPIC_BASE_URL: mock.url,
    ANTHROPIC_API_KEY: 'sk-ant-mock',        // dummy; the mock ignores it. NOT a secret.
  };
}

function postedMessages(mock) {
  return mock.requests.some((q) => q.method === 'POST' && /\/messages$/.test(q.url.split('?')[0]));
}

test('naude-model (node reference): -p prints the mock response, exit 0', async (t) => {
  const staged = stageProviderCli();
  const skip = providerSkipReason(staged, 'no Bun-packaged CC provider (CLODE_PROVIDER_BIN / CLODE_CLAUDE_BIN)');
  if (skip) { t.skip(skip); return; }
  const mock = await startMockAnthropic();
  try {
    const r = await runNaudeModelAsync(staged.cli, ['-p', 'say PONG'], {
      cwd: staged.dir, env: mockEnv(mock), timeout: TIMEOUT,
    });
    // the mock's log says how far a hung run got (CI 45646543044: killed at the timeout, nothing else on the page)
    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}\nthe mock saw: ${JSON.stringify(mock.requests.map((q) => q.method + ' ' + q.url))}`);
    assert.match(r.stdout, /PONG/, `stdout was:\n${r.stdout}`);
    assert.ok(postedMessages(mock),
      `bundle never POSTed the messages endpoint; hit: ${JSON.stringify(mock.requests.map((q) => q.method + ' ' + q.url))}`);
  } finally {
    await mock.close();
  }
});

// The gate proper. The mock is canned, so the two runtimes running the same
// cli.cjs must produce the SAME bytes — any difference is a node-shim defect.
test('quaude-model (tjs + node-shim) matches the naude reference byte for byte', async (t) => {
  if (skipUnlessTjs(t)) return;
  const staged = stageProviderCli();
  const skip = providerSkipReason(staged, 'no Bun-packaged CC provider (CLODE_PROVIDER_BIN / CLODE_CLAUDE_BIN)');
  if (skip) { t.skip(skip); return; }

  const naudeMock = await startMockAnthropic();
  let naude;
  try {
    // each side writes a debug log (test/lib/debug-log-gate.cjs); naude's is the reference quaude's is held to below
    naude = await runReference(pathx.join(staged.dir, 'naude-debug.log'), (dbg) => runNaudeModelAsync(staged.cli, ['-p', 'say PONG', ...dbg], {
      cwd: staged.dir, env: mockEnv(naudeMock), timeout: TIMEOUT,
    }));
  } finally {
    await naudeMock.close();
  }

  // A fresh mock per side: same canned answers, independent request logs.
  const quaudeMock = await startMockAnthropic();
  let quaude;
  try {
    quaude = await runScanned(pathx.join(staged.dir, 'quaude-debug.log'), (dbg) => runQuaudeModelAsync(staged.cli, ['-p', 'say PONG', ...dbg], {
      cwd: staged.dir, env: { ...mockEnv(quaudeMock), CLODE_SHIM_TRACE: '1' }, timeout: TIMEOUT,
    }), { label: 'quaude-model (-p say PONG)', reference: naude.debugLog });
  } finally {
    await quaudeMock.close();
  }

  assert.strictEqual(quaude.status, 0, `quaude stderr:\n${quaude.stderr}`);
  assert.match(quaude.stdout, /PONG/, `quaude stdout:\n${quaude.stdout}`);
  assert.ok(postedMessages(quaudeMock), 'quaude never POSTed the messages endpoint');

  assert.strictEqual(quaude.status, naude.status, 'exit divergence: quaude vs the naude reference');
  assert.strictEqual(quaude.stdout.trim(), naude.stdout.trim(),
    `stdout divergence against the naude reference:\n--- naude ---\n${naude.stdout}\n--- quaude ---\n${quaude.stdout}`);

  // Axis 1: any API the shim was asked for and does not have.
  const walls = [...new Set(quaude.stderr.split('\n').filter((l) => l.includes('[wall]'))
    .map((l) => l.replace(/^.*\[wall\]\s*/, '').trim()).filter(Boolean))];
  assert.deepStrictEqual(walls, [], `the shim hit walls this round-trip exercised: ${walls.join(', ')}`);
});
