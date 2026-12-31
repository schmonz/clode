# Converting a RECIPE row into a test

`test/fidelity/RECIPE.md` rows come in three shapes. Each maps to one test
template below. Pick the template by the row's *nature*, not its category
letter — e.g. most of category F is "interactive/render" (template b), but F1
and F2 are really deterministic-engine claims exercised through a render, and
already have `→` tests (`test/shim/node-shim-vflag-regex.test.cjs`,
`test/shim/node-shim-agentic.test.cjs`).

**The rule, always:** a new divergence lands as a **failing test first** (see
`superpowers:systematic-debugging` / `superpowers:test-driven-development`),
*then* the fix. Never write the test to match whatever the buggy build
currently does. If, once written, the test genuinely surfaces a live
divergence, keep it failing (or `t.skip('FAILS: ...')` with the concrete
reason) and leave the RECIPE row at `?` — do not force it green just to get a
clean run. `test/shim/node-shim-cloexec.test.cjs` (RECIPE row E2) is the existing
example of this: it found a real quaude-vs-naude divergence and was left
skipped with a `// FAILS:` note rather than fudged.

After adding or mapping a test, update the row's `test` cell in `RECIPE.md`
and confirm `node test/fidelity/audit.mjs` still reports the row as guarded
(for `→` rows only; `?` rows are not audited). If the test reports the row to the
fidelity matrix (`rows: ['recipe:X1']` in its `judgeCells` or `guardCells` spec), take the row out of
`UNREPORTED` in `test/fidelity/audit.test.cjs`; until some test does, the row is unmeasured everywhere.

---

## (a) Deterministic engine row → an oracle-models naude-vs-quaude test

Use this when the row is a claim about engine/runtime *behavior* that should
be identical given identical inputs: file I/O, signals, spawn semantics,
env propagation, applet discovery, config writes. These convert to a test that
runs the SAME code under both runtimes and diffs the observable result — a
client-observable invariant (exit code, stdout, a written file's bytes), never
prose.

Two live shapes exist, pick whichever fits:

**a1. Shim-primitive shape** — a small fixture body run once under host node
(the reference) and once under `tjs run node-shim/loader.cjs` (the shim under
test), via `test/lib/node-shim-helper.cjs`'s `runLoader`/`skipUnlessTjs`. This is
the shape of Task 5's real tests:
- `test/shim/node-shim-large-output.test.cjs` (RECIPE C2) — spawn/read/write with a
  >64KB payload, asserting exact byte-for-byte match against the node
  baseline, no hang.
- `test/shim/node-shim-cloexec.test.cjs` (RECIPE E2) — an fd-inheritance oracle,
  diffed against real node's own `spawnSync` on the same fixture.

Skeleton:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runLoader, skipUnlessTjs } = require('./node-shim-helper.cjs');

function prog(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-<ROW>-'));
  const f = path.join(dir, 'p.cjs');
  fs.writeFileSync(f, body);
  return f;
}

const BODY = `
  // ... exercise the exact API/path the row is about, then:
  console.log(JSON.stringify({ /* client-observable result */ }));
`;

test('<row action>, matching node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(BODY);
  const node = JSON.parse(execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  // assert the node baseline itself is sane, THEN:
  const r = runLoader(f, [], { timeout: 20000 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node, 'quaude matches node exactly');
});
```

**a2. Full-CLI shape** — when the row needs the actual bundled `cli.cjs`
(a real agentic turn against a mock Anthropic server), use
`test/lib/oracle-models.cjs`'s `stageProviderCli()` +
`runNaudeModelAsync()`/`runQuaudeModelAsync()`. This is the shape of
`test/shim/node-shim-roundtrip-oracle.test.cjs`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { skipUnlessTjs } = require('./node-shim-helper.cjs');
const { startMockAnthropic } = require('./mock-anthropic-helper.cjs');
const { stageProviderCli, providerSkipReason, runNaudeModelAsync, runQuaudeModelAsync } = require('./oracle-models.cjs');

test('<row action> matches the naude reference byte for byte', async (t) => {
  if (skipUnlessTjs(t)) return;
  const staged = stageProviderCli();
  const skip = providerSkipReason(staged, 'no Bun-packaged CC provider (CLODE_PROVIDER_BIN / CLODE_CLAUDE_BIN)');
  if (skip) { t.skip(skip); return; }

  const mock = await startMockAnthropic();
  let naude;
  try {
    naude = await runNaudeModelAsync(staged.cli, ['-p', '<prompt>'], { cwd: staged.dir, env: mockEnv(mock), timeout: 90000 });
  } finally { await mock.close(); }

  const mock2 = await startMockAnthropic();
  let quaude;
  try {
    quaude = await runQuaudeModelAsync(staged.cli, ['-p', '<prompt>'], { cwd: staged.dir, env: mockEnv(mock2), timeout: 90000 });
  } finally { await mock2.close(); }

  assert.strictEqual(quaude.status, naude.status);
  assert.strictEqual(quaude.stdout.trim(), naude.stdout.trim());
});
```

Both shapes SKIP cleanly (no tjs binary, no provider) rather than fail —
never make a row's test hard-require infra a plain `npm test` run doesn't
have.

---

## (b) Interactive/render row → an e2e-pty capture, gated behind `CLODE_LIVE_RENDER`

Use this when the row is about what actually *renders* under a real
pseudo-terminal: TUI paint, slash-command output, repaint-on-close, resize,
trust-prompt keystrokes. These build a real quaude (`clode build`) and drive
it under `test/lib/tui-screen.cjs` (a real `node-pty` + `@xterm/headless` VT100
emulator) via `test/lib/e2e-pty.cjs`'s `captureSession()` (or `captureBoot()` for
the boot screen alone), asserting a **rendered-frame marker** in the frame's
text (`frameText(frame)`) — never model prose. Real exports:
`seedClaudeProfile(home, opts)`, `captureSession(sbx, opts)`,
`captureBoot(sbx, opts)`, `frameText(frame)`, where `sbx` is a `sandbox()` from
`test/lib/e2e.cjs` (`{dir, home, stateRoot, env}`). Live examples:
`test/e2e/e2e-tui-tjs.test.cjs` and this task's
`test/fidelity/stale-frames.pty.test.cjs`.

**Never a fixed window.** A session is a script of steps (`send` a hex
keystroke, optionally held `until` some text is on screen; `resize`;
`signal`; `wait`), and each step's frame is taken once the TUI's output for
that step has been heard and has then gone quiet (see `test/lib/tui-screen.cjs`'s
`SCRIPT_DEFAULTS` for the measured windows). The old form, "read the screen
`seconds` after spawn, keys at `@<delay>`", is a guess about the box's speed
that a loaded box outruns: `test/e2e/frame-diff.test.cjs` took a BLANK frame that
way in a full-suite run. `test/lib/e2e-pty.cjs` refuses a `seconds` window without
a written `fixedWindowBecause`, and `test/ci/fixed-window-captures.test.cjs` holds
every such reason in `test/**` to an allowlist. Assert the frame `settled`: a
frame taken at its step's cap is a step the TUI never answered.

Use `liveRenderSkipReason()` for the Darwin opt-in (`CLODE_LIVE_RENDER=1`).
For session comparisons, `liveFrameGate({ session: true })` also checks the
PTY harness, provider and native binary, and leaves the live captures to
the serial PTY job. Synthetic controls run in the ordinary suite too.

Skeleton:

```js
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sandbox, REPO } = require('../lib/e2e.cjs');           // or './e2e.cjs' outside fidelity/
const { seedClaudeProfile, captureSession, frameText } = require('../lib/e2e-pty.cjs');
const { providerBin, skipReason } = require('../lib/provider-resolve.cjs');   // the PINNED provider, never `claude` from PATH
const { tjsPath } = require('../lib/node-shim-helper.cjs');
const { buildProduct } = require('../lib/built-binary.cjs');
const { liveRenderSkipReason } = require('../lib/live-render-helper.cjs');   // or './live-render-helper.cjs' outside fidelity/

let SKIP = null, SCREEN = '', SETTLED = false, SBX = null, DIR = null;
before(async () => {
  // Spawning the real bundle probes the macOS Keychain, so this stays opt-in
  // on darwin only (CLODE_LIVE_RENDER=1); it runs by default elsewhere.
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) { SKIP = liveRenderSkip; return; }
  if (!tjsPath()) { SKIP = 'no tjs binary (CLODE_TJS or build/tjs/tjs)'; return; }
  const provider = providerBin();
  if (!provider) { SKIP = `no provider binary resolved: ${skipReason()}`; return; }
  SBX = sandbox();
  seedClaudeProfile(SBX.home, { cwd: REPO });
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-<row>-'));
  const quaude = buildProduct({ dir: DIR, provider, engine: tjsPath() });
  const s = await captureSession(SBX, { rows: 120, cols: 100, cmd: [quaude], script: [
    { label: 'type', send: '<hex>', until: '<text the keystrokes put on screen>' },
    { label: 'enter', send: '0d', until: '<text the answer paints>' },
  ] });
  const last = s.frames[s.frames.length - 1];
  SCREEN = frameText(last.frame);
  SETTLED = last.label === 'enter' && last.settled;
});
after(() => {
  if (SBX) { try { fs.rmSync(SBX.dir, { recursive: true, force: true }); } catch { /* */ } }
  if (DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ } }
});

test('<row: a rendered-frame marker appears/disappears as expected>', (t) => {
  if (SKIP) { t.skip(SKIP); return; }
  assert.ok(SETTLED, `the last step never settled:\n${SCREEN}`);
  assert.match(SCREEN, /<marker>/);      // or assert.doesNotMatch for an "erased" claim
});
```

**Two-sided repaint checks.** Use `captureSessions()` from
`test/lib/frame-oracle.cjs` with a script from `test/fidelity/sessions.cjs`.
It seeds separate homes with a mock API key and directs both clients to
the same loopback mock. `judgeSessions()` compares every settled frame and
names the first differing step, row and cell. See
`interactive-session-diff.test.cjs` for native against quaude and for
the naude resize comparison.

For F3, `stale-frames.pty.test.cjs` waits for the selected `/add-dir`
entry, then `/help` after filtering. Esc leaves `/he` in the prompt.
Check that the rows above it cleared immediately, then repeat with an
unfiltered menu. Two clients can agree perfectly when neither menu opened.
The controls exercise that case, a shared failure to close, and an obsolete
line visible for just one frame. On native 2.1.337 the former `/doctor`
probe received the mock reply and timed out waiting for `Enter to close`.

Run the files serially as in `linux-x64-pty`. With the pinned provider,
engine and harness installed, use
`CLODE_LIVE_RENDER=1 node --test --test-concurrency=1 test/fidelity/stale-frames.pty.test.cjs test/fidelity/interactive-session-diff.test.cjs`.

---

## (c) Model-nondeterministic row → assert only the client-observable side effect

Use this when the row necessarily involves what the *model* does (a 3-4 turn
conversation, an MCP tool call, a subagent) — the model's wording is not
reproducible or worth asserting on. Convert to a test against a **mock**
Anthropic server (`test/lib/mock-anthropic-helper.cjs`'s `startMockAnthropic()`)
with a **canned** scripted response, so the "model" side is fully
deterministic, and assert only the client-observable side effect: a file was
written with expected content, a specific tool was dispatched (inspect
`mock.requests`), the process exited 0, a specific string reached stdout.
Never assert on free-form model prose.

`test/shim/node-shim-agentic.test.cjs` (RECIPE F2's guarding test) is the live
example: it scripts a mock conversation (prompt → `tool_use(Bash)` → the tool
actually runs → its real stdout flows back in the `tool_result` → a final
`TOOLDONE` marker), and asserts only exit code + the presence/absence of
specific marker strings (`TOOLDONE`, never "bash output unavailable") — not
what the model "said" about the tool result.

Skeleton (building on `test/lib/oracle-models.cjs`'s `runQuaudeModelAsync`, or a
built binary via `runBinaryAsync`):

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { skipUnlessTjs } = require('./node-shim-helper.cjs');
const { startMockAnthropic, cannedSSE, cannedToolUseSSE } = require('./mock-anthropic-helper.cjs');
const { stageProviderCli, providerSkipReason, runQuaudeModelAsync } = require('./oracle-models.cjs');

const TOOL_ID = 'toolu_row_1';

test('<row: a full turn produces the expected side effect>', async (t) => {
  if (skipUnlessTjs(t)) return;
  const staged = stageProviderCli();
  const skip = providerSkipReason(staged, 'no Bun-packaged CC provider');
  if (skip) { t.skip(skip); return; }

  // startMockAnthropic({ respond }) -- `respond(requestBody)` picks the canned
  // SSE for THIS POST by inspecting the running conversation (e.g. whether
  // the tool_use id already appears, meaning the tool_result came back), so
  // one mock instance scripts a whole multi-turn exchange. Real shape, see
  // test/shim/node-shim-agentic.test.cjs.
  const mock = await startMockAnthropic({
    respond: (body) => body.includes(TOOL_ID)
      ? cannedSSE('TOOLDONE')                                    // 2nd POST carries the tool_result -> final text
      : cannedToolUseSSE('Bash', { command: '<scripted command>' }, TOOL_ID), // 1st POST -> request a tool call
  });
  try {
    const r = await runQuaudeModelAsync(staged.cli, ['-p', '<scripted prompt>'], {
      cwd: staged.dir,
      env: { ...process.env, ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'sk-ant-mock' },
      timeout: 90000,
    });
    assert.strictEqual(r.status, 0, r.stderr);
    // Assert the SIDE EFFECT, not model wording:
    assert.match(r.stdout, /TOOLDONE/);                                 // exact marker
    assert.ok(!/output unavailable|too large/i.test(r.stdout));         // known failure modes
    const followUp = mock.requests.find((q) => q.method === 'POST' && q.body && q.body.includes(TOOL_ID) && q.body.includes('tool_result'));
    assert.ok(followUp, 'the tool_result never made it back to the mock');
  } finally {
    await mock.close();
  }
});
```

---

## Quick reference

| Row nature | Template | Harness | Example |
|---|---|---|---|
| deterministic engine behavior (fs/signals/spawn/env) | (a1) | `node-shim-helper.cjs` | `test/shim/node-shim-large-output.test.cjs`, `test/shim/node-shim-cloexec.test.cjs` |
| deterministic behavior needing the full bundled CLI | (a2) | `oracle-models.cjs` | `test/shim/node-shim-roundtrip-oracle.test.cjs` |
| interactive TUI / render | (b) | `e2e-pty.cjs` + `tui-screen.cjs`, gated `CLODE_LIVE_RENDER` | `test/e2e/e2e-tui-tjs.test.cjs`, `test/fidelity/stale-frames.pty.test.cjs` |
| model-nondeterministic (turns, tools, MCP, subagents) | (c) | `mock-anthropic-helper.cjs` + `oracle-models.cjs` | `test/shim/node-shim-agentic.test.cjs` |
