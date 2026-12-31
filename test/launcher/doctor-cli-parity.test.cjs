'use strict';
// `claude doctor` vs `quaude doctor` — the STRUCTURED, non-interactive doctor.
//
// WHY THIS EXISTS, AND WHY IT IS NOT test/e2e-doctor-parity.test.cjs (deleted 2026-12-27; this file is
// what covers doctor parity). That file drove
// the IN-SESSION `/doctor`, which as of 2.1.260 is an agent turn: a model runs shell
// commands and writes prose about them. Two runs of the SAME binary do not match, so a
// parity assertion over it is void (see BACKLOG.md). The CLI subcommand `claude doctor`
// is a different surface and still what it always was — `Label: value` lines, plus a
// warnings section — so it CAN be diffed, deterministically, with no PTY at all.
//
// WHAT IT ASSERTS, and why it is shaped as a characterisation test. Asked whether quaude
// SHOULD match claude here, the honest answer was "nobody knows yet" — some divergence is
// correct (quaude is not a native install and must not claim to be; it resolves ripgrep
// from the host on purpose), and some would be a bug. So this does not assert equality.
// It asserts:
//
//   1. INVARIANTS that must hold whatever else differs (below), and
//   2. that every OTHER differing label is one a human has already looked at and listed
//      in KNOWN_DIVERGENT. A new divergence fails and has to be triaged into the list or
//      fixed. That is the upstream-format-drift signal the old test wanted and could
//      never deliver.
//
// THREE PRECONDITIONS, CHECKED CHEAPEST-FIRST (see why() below).
//
// 1. THE KEYCHAIN GATE, and it belongs here for a MEASURED reason, not by analogy.
//    The header used to say "both are cheap to satisfy deliberately and absent by
//    default, so this SKIPS rather than lying" -- which stopped being true once task 3
//    wired this file to builtQuaude(): a built quaude is no longer absent by default,
//    so this file spawns the REAL bundle on every run. That is the exact hazard
//    test/fidelity/update-notify.pty.test.cjs and test/e2e/e2e-ctrlz-tui.test.cjs are
//    gated for, and `doctor` turns out to be a WORSE case than either, not an
//    exception to them. Measured on this box 2026-09-13 by putting a logging `security`
//    shim ahead of /usr/bin/security on PATH and running native `claude doctor`:
//
//      security find-generic-password -a <user> -w -s Claude Code-credentials   (x3)
//      security find-generic-password -a <user> -w -s Claude Code
//      security -i
//      security delete-generic-password -a <user> -s Claude Code-doctor-probe
//
//    Six invocations, including an INTERACTIVE `security -i` and a WRITE/DELETE against
//    the login keychain -- doctor does not merely read auth state, it probes the
//    Keychain by creating and removing its own item. A suite that does that by default
//    on darwin is one locked keychain away from a GUI modal nobody is sitting at.
//    (quaude's own side is clean -- it never shells out to `security`, per the filed
//    P0 -- but the native reference binary is half of every comparison here, and it is
//    a real Claude Code bundle.) So: liveRenderSkipReason(), same helper, same opt-in,
//    same darwin-only scope as its two siblings. Off darwin there is no Keychain and
//    this runs by default, unchanged.
// 2. A native `claude` on PATH -- one `command -v`, free.
// 3. A built quaude (built-binary.cjs's builtQuaude(); CLODE_QUAUDE wins, else one is
//    built once per process) -- a full `clode build`, ~28MB, 300s timeout. LAST,
//    because the common local case (engine + provider present, no native claude) used
//    to pay for the whole build and then skip all three tests anyway.
const { test } = require('node:test');
const { freshHome } = require('../lib/throwaway-home.cjs');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { builtQuaude } = require('../lib/built-binary.cjs');
const { liveRenderSkipReason } = require('../lib/live-render-helper.cjs');

// Labels that legitimately differ, each with the reason. A label here is NOT ignored —
// it must still be PRESENT in both outputs; only its value may differ.
const KNOWN_DIVERGENT = {
  'Running': 'native reports its install kind; a quaude is not an install kind upstream knows',
  'Commit': 'different upstream bundle revisions are expected while UPSTREAM_PIN lags',
  'Path': 'the two binaries live in different places, necessarily',
  'Config install method': 'quaude is clode-managed, not npm/native-managed',
  'Search': 'rg-divergence-is-intentional: quaude resolves ripgrep from the host',
  'Managed settings (remote)': 'differs with the auth state of whoever runs it',
  'Last update attempt': 'reflects the running machine, not the binary',
};

// Labels only ONE side is expected to emit at all.
//
// 'Organization policy': triaged 2026-09-13, the first real run of this file once
// task 3 wired it to a built quaude instead of always skipping. Measured on this
// box: native auto-updated itself to 2.1.270; the provider clode's build resolves
// (and therefore the quaude built from it) reports 2.1.252 -- older, and its
// doctor report has no such line at all. Same root cause the 'Commit' entry
// already documents (upstream bundle revisions are expected to differ while
// UPSTREAM_PIN lags) -- this is that same lag showing up as an added LABEL
// instead of a changed VALUE, so it belongs beside Commit rather than as a
// mystery.
const NATIVE_ONLY = ['Organization policy'];
const QUAUDE_ONLY = ['Invoked'];   // quaude names its VFS entry; native has no analogue

function doctor(bin) {
  // its own throwaway home: native `doctor` in a fresh HOME writes ~/.claude.json and ~/.claude/backups (measured)
  const r = spawnSync(bin, ['doctor'], { encoding: 'utf8', timeout: 120000, env: { ...process.env, ...freshHome('doctor-parity-') } });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

// `Label: value` lines from the REPORT BODY only.
//
// Stops at the warnings section, because its bullets carry their own `Fix:` lines and a
// naive trim-then-match reads those as report labels — which it did, on the first run,
// reporting `quaude emits labels native does not: Fix`. That is a parser artefact, not a
// divergence, and exactly the sort of false finding that discredits a new gate.
// Indented lines are skipped for the same reason: report labels start at column 0.
const WARNINGS_START = /^(No installation issues found\.|\d+ warnings? found)/;

function labels(text) {
  const m = new Map();
  for (const line of text.split('\n')) {
    if (WARNINGS_START.test(line.trim())) break;
    if (/^\s/.test(line)) continue;                       // indented => not a report label
    const hit = /^([A-Z][^:]{0,40}):\s*(.*)$/.exec(line);
    if (hit) m.set(hit[1], hit[2]);
  }
  return m;
}

// THE PINNED NATIVE that runs here (test/lib/provider-resolve.cjs runnableNative: the provider the suite is handed, else the full native a
// CI job records beside its minimised carve), NEVER `claude` from PATH (fidelity-matrix Task 7b): on a dev box PATH's
// claude is the operator's own install, whatever version its updater last fetched, not the version quaude was built from.
function nativeClaude() {
  return require('../lib/provider-resolve.cjs').runnableNative();
}

// CHEAPEST PRECONDITION FIRST, always -- see the file header for all three. The
// Keychain gate is a string compare, the pinned native's --version is one spawn, and
// builtQuaude() is a full `clode build`. Checking the build first (as this did
// until 2026-09-13) meant a box with an engine and a provider but no native
// claude -- the ordinary local case -- built a ~28MB binary and then skipped all
// three tests with it. Resolves the quaude ONCE (builtQuaude() memoizes per
// process) and folds its skip reason into why()'s, so a missing engine/provider
// reports as precisely as a missing native claude does.
function why() {
  const liveRenderSkip = liveRenderSkipReason();
  if (liveRenderSkip) return liveRenderSkip;
  if (!nativeClaude()) return require('../lib/provider-resolve.cjs').runnableNativeSkip();
  const built = builtQuaude();
  if (built.skip) return built.skip;
  return null;
}

test('quaude doctor reports the HOST platform, not the platform it was carved from', (t) => {
  const skip = why();
  if (skip) { t.skip(skip); return; }
  const QUAUDE = builtQuaude().path;

  // THE INVARIANT WORTH THE WHOLE FILE. Bun constant-folds process.platform/arch at CARVE
  // time, so a quaude assembled from a foreign-carved provider believes it is running on
  // that other OS — and says so here, to the user, on a line that looks authoritative.
  //
  // Found live 2026-09-04 on darwin-arm64: quaude reported `Platform: linux-x64`, because
  // this box's pinned 2.1.251 provider is a LINUX carve (the store is keyed by version
  // alone, so a foreign carve sits happily at the pinned path). `clode build` assembled it
  // without complaint, which contradicts target-matched assembly.
  //
  // This is the assertion a --version smoke or a PONG check can never make.
  const q = doctor(QUAUDE);
  assert.strictEqual(q.status, 0, `quaude doctor exited ${q.status}:\n${q.out}`);
  const platform = labels(q.out).get('Platform');
  assert.ok(platform, `quaude doctor emitted no 'Platform:' line:\n${q.out}`);

  // the bundle prints process.platform as it is: on Windows `win32-x64`, never "windows" (this row first ran on Windows
  // in ci 47978115857 and failed on a mapping no run had measured)
  const osToken = process.platform;
  assert.ok(platform.startsWith(osToken),
    `quaude says Platform=${platform} but this host is ${process.platform}-${process.arch}. `
    + 'A quaude built from a foreign-carved provider lies about its OS — check that the '
    + 'provider it was built from is carved for THIS platform.');
});

test('both doctors emit the same label set, modulo reviewed divergences', (t) => {
  const skip = why();
  if (skip) { t.skip(skip); return; }
  const QUAUDE = builtQuaude().path;

  const n = doctor(nativeClaude());
  const q = doctor(QUAUDE);
  assert.strictEqual(n.status, 0, `native doctor exited ${n.status}:\n${n.out}`);
  assert.strictEqual(q.status, 0, `quaude doctor exited ${q.status}:\n${q.out}`);

  const N = labels(n.out);
  const Q = labels(q.out);
  assert.ok(N.size > 3, `native doctor produced no label lines — surface changed?\n${n.out}`);
  assert.ok(Q.size > 3, `quaude doctor produced no label lines — surface changed?\n${q.out}`);

  const missing = [...N.keys()].filter((k) => !Q.has(k) && !NATIVE_ONLY.includes(k));
  const added = [...Q.keys()].filter((k) => !N.has(k) && !QUAUDE_ONLY.includes(k));
  assert.deepStrictEqual(missing, [], `quaude omits labels native emits: ${missing.join(', ')}`);
  assert.deepStrictEqual(added, [], `quaude emits labels native does not: ${added.join(', ')}`);
});

test('no UNREVIEWED value divergence between the two doctors', (t) => {
  const skip = why();
  if (skip) { t.skip(skip); return; }
  const QUAUDE = builtQuaude().path;

  const N = labels(doctor(nativeClaude()).out);
  const Q = labels(doctor(QUAUDE).out);

  const unreviewed = [];
  for (const [label, nv] of N) {
    if (!Q.has(label) || label in KNOWN_DIVERGENT) continue;
    const qv = Q.get(label);
    if (qv !== nv) unreviewed.push(`${label}: native='${nv}' quaude='${qv}'`);
  }
  // Zero is a pass here, but zero LABELS COMPARED would not be — that would mean the
  // parse found nothing and this test proved nothing.
  const compared = [...N.keys()].filter((k) => Q.has(k) && !(k in KNOWN_DIVERGENT));
  assert.ok(compared.length > 0,
    'no comparable labels at all — either doctor surface changed, or the parser is wrong');
  assert.deepStrictEqual(unreviewed, [],
    'unreviewed divergence — decide whether each is correct (add to KNOWN_DIVERGENT with a '
    + 'reason) or a bug, then fix it:\n  ' + unreviewed.join('\n  '));
});
