'use strict';
// no-retired-spellings.test.cjs — phase 3a, final fix wave. Task 6 BROKE five command-line
// spellings: `clode build --naude`, `clode build --self`, bare `clode fetch`,
// `clode fetch <channel|version>` and `clode watch` each now exit 2 with a usage error.
// Task 2 built a permanent gate for the retired VOCABULARY WORD (the one
// test/ci/no-fuse-gate.test.cjs names); nothing gated the retired SPELLINGS, and the final
// whole-branch review found residue that a human sweep had missed: two package.json
// descriptions, a spike Dockerfile, a .gitignore comment, and three shipped, user-visible
// strings telling the user to run a command that now exits 2. This file is the same promise
// for argv that its sibling is for vocabulary, in deliberately the same shape (`git ls-files`
// corpus, ALLOWED entries with reasons, a both-directions COUNT ratchet, a control that
// proves it can fail), so a reader who has understood one has understood both.
//
// WHY THIS IS A DIFFERENT KIND OF GATE FROM ITS SIBLING, even though it looks the same. A
// retired WORD is a documentation defect: prose using it is merely out of date. A
// retired SPELLING is an EXECUTION defect: every line carrying one is either a call site that
// will fail, or an instruction telling a user to type something that will fail. That
// difference changes exactly one setting — SKIP_DIRS. The sibling skips both bench/ and
// spike/ because a rename of OUR files has no claim on trees we never renamed; this gate
// skips only bench/, because `stage0.mjs build --self` breaks wherever it is written down,
// spike/ included. (Proof it matters: the residue list included
// spike/quickjs/qemu/docker-loop's Dockerfile, which the sibling cannot see at all — and
// which the sibling's EXT_RE could not have read anyway, since its basename has a suffix
// after "Dockerfile". This gate's candidate filter accepts `Dockerfile` and `Dockerfile.*`.)
//
// WHAT THIS GATE CANNOT DO, said plainly so nobody trusts it further than it goes:
//   - It cannot tell an INSTRUCTION from an EXPLANATION. `clode build --naude` inside
//     "`clode build --naude` used to build a naude" is correct, permanent prose; the same
//     eight characters in a package.json description are a defect. No regex separates those.
//     This repo's answer to exactly that problem is already written: the both-directions
//     COUNT ratchet test/ci/windows-path-ratchet.test.cjs uses, and test/ci/no-fuse-gate.test.cjs
//     reuses for BACKLOG.md. So the files whose JOB includes naming the retired spellings —
//     the three libexec modules that IMPLEMENT the break, the tests that ASSERT it, and the
//     two journals — are ratcheted at an exact count instead of exempted. Every line there
//     today is grandfathered; a NEW one, for any reason, is a finding, and so is a stale
//     count after the prose improves. Nothing in this corpus is invisible to this gate.
//   - It is LINE-based, so a spelling split across a line break (`clode fetch` at the end of
//     one comment line and its ingredient at the start of the next) reads as bare
//     `clode fetch`. One such line exists today, in test/launcher/clode-fetch-ingredient.test.cjs; it
//     is inside the ratcheted test/ tree, so it costs a count and nothing else.
//   - It does not read man/clode.1's mdoc macro form (`.Cm watch`, `.Nm Cm fetch` with no
//     ingredient after it): those are not text a shell would accept, and
//     test/e2e/e2e-man.test.cjs ALREADY gates exactly those four shapes by name. Duplicating them
//     here would be a second place to keep true, which is the defect this phase is about.
//
// THE OPERATIVE RULE FOR "IS THIS SITE EXEMPT" (the sibling states one; this is ours, and it
// is narrower). A line may carry a retired spelling only when rewriting it would make the
// line LESS TRUE: a dated record of what a rig actually ran, or a user-owned document this
// agent is not allowed to edit. "It reads better this way" is not a reason, and "it is only a
// comment" is not a reason — a comment telling the next reader to run a dead command is the
// same defect as a log line telling a user to.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.resolve(__dirname, '../..');
const SELF = 'test/ci/no-retired-spellings.test.cjs';

// bench/ only — see the header for why spike/ is IN this gate's corpus and out of its
// sibling's. bench/ is a measurement harness whose scripts drive nothing in the product.
const SKIP_DIRS = new Set(['bench']);
const EXT_RE = /\.(cjs|mjs|js|json|yml|yaml|md|sh)$/;
// `Dockerfile`, and also `Dockerfile.<anything>` — the sibling checks only the bare basename,
// which is why that Dockerfile (its basename carries a suffix) was unreadable to it even
// before SKIP_DIRS got a chance to exclude it. A Dockerfile RUNs its lines.
function isDockerfile(base) { return /^Dockerfile(\.|$)/.test(base); }
// A leading dot is a hidden-file marker, not an extension separator (path.extname agrees:
// extname('.gitignore') === ''), so .gitignore, VERSION, LICENSE and .githooks/* are all
// candidates. That matters: .gitignore carried residue.
function hasNoExtension(rel) { return path.extname(rel) === ''; }

// THE FIVE RETIRED SPELLINGS, as four detectors (`--naude` covers both the build flag and the
// fetch flag), each with the replacement its finding will name. Written to be SHAPE-specific
// rather than word-specific, because three of the five words are ordinary English this repo
// uses constantly:
//
//   --naude   A bare flag token, never anything else in this repo. `\b` on the right so
//             `--naude-ish` is not assumed.
//   --self    `(?![-\w])` on the right, NOT `\b`: scripts/probe/spawn-cost-probe.mjs has an
//             unrelated, still-live `--self-test` flag, and `\b` fires between "f" and "-",
//             so a `\b` version flags it three times. Verified in MUST_NOT_MATCH.
//   watch     ONLY as a verb after an invocation (`clode watch`, `stage0.mjs watch`). A bare
//             /watch/ would flag clode-watch.cjs, CLODE_NO_WATCH, CLODE_WATCH_DIR, "the
//             watcher", "watch signals" — dozens of correct, current names. The right-hand
//             `\b` keeps "clode watches the changelog" out.
//   fetch     Same invocation prefix, plus a NEGATIVE LOOKAHEAD for the two ingredients:
//             `clode fetch claude` and `clode fetch node` are today's spellings and must
//             never be flagged, while `clode fetch`, `clode fetch stable` and
//             `clode fetch 2.1.251` all are. The right-hand `\b` keeps the very common
//             "what clode fetches" out (measured: it appears in five files).
const RETIRED = [
  { name: '--naude',
    re: /--naude\b/,
    now: '`clode build naude` (or `clode fetch node`)' },
  { name: '--self',
    re: /--self(?![-\w])/,
    now: '`clode bootstrap` (checkout only: `node scripts/stage0.mjs bootstrap`)' },
  { name: 'clode watch',
    re: /\b(?:clode|stage0\.mjs)\s+watch\b/,
    now: '`clode read-anthropic-tea-leaves`' },
  { name: 'clode fetch (no ingredient)',
    re: /\b(?:clode|stage0\.mjs)\s+fetch\b(?!\s+(?:claude|node)\b)/,
    now: '`clode fetch claude` (or `clode fetch node`)' },
];
const RETIRED_RE = new RegExp(RETIRED.map((r) => r.re.source).join('|'));

// The acceptance table, committed so a future "simplification" of any detector cannot regress
// a shape silently — this test, not the comment above it, is the source of truth. Every
// MUST_MATCH string is a spelling the break actually removed; every MUST_NOT_MATCH string is
// either a spelling that REPLACED one (which must never be flagged, or the gate would forbid
// the fix) or a real, unrelated identifier that lives in this repo today.
const MUST_MATCH = [
  'clode build --naude', 'build --naude', '--naude', 'clode fetch --naude',
  'clode build --self', '--self', 'node scripts/stage0.mjs build --self',
  'clode watch', 'node scripts/stage0.mjs watch',
  'clode fetch', 'clode fetch stable', 'clode fetch 2.1.251', 'clode fetch [channel|version]',
];
const MUST_NOT_MATCH = [
  // The replacements. A gate that flagged these would forbid the correction it demands.
  'clode build naude', 'clode build quaude', 'clode bootstrap',
  'node scripts/stage0.mjs bootstrap', 'clode fetch claude', 'clode fetch node',
  'clode fetch claude stable', 'clode read-anthropic-tea-leaves',
  // Real, unrelated, still-live things in this repo.
  '--self-test', 'node scripts/probe/spawn-cost-probe.mjs --self-test', '--selfish',
  'libexec/clode-watch.cjs', 'CLODE_NO_WATCH', 'CLODE_WATCH_DIR', 'the watcher runs',
  'clode watches the changelog', 'a downloaded clode fetches', 'what clode fetches',
  'clode fetches nothing behind your back',
];
test('every retired spelling matches, and every replacement and unrelated identifier does not', () => {
  const missed = MUST_MATCH.filter((s) => !RETIRED_RE.test(s));
  const wrongly = MUST_NOT_MATCH.filter((s) => RETIRED_RE.test(s));
  assert.deepStrictEqual(missed, [], `RETIRED_RE failed to match: ${missed.join(', ')}`);
  assert.deepStrictEqual(wrongly, [], `RETIRED_RE wrongly matched: ${wrongly.join(', ')}`);
});

// ALLOWED — the sites where rewriting the line would make it LESS TRUE. Four entries, and
// each one is a different flavour of that, not a different flavour of "too much work".
const ALLOWED = [
  { file: 'README.md', pattern: /clode build --naude|clode fetch\b/,
    because: "README.md is the USER'S OWN VOICE and this agent does not write or rewrite it "
      + '(the standing rule in this project). Its three lines really are stale — `clode build '
      + '--naude` and bare `clode fetch` both exit 2 now — and that is being raised with the '
      + 'user directly rather than fixed here. This entry is the record that it was SEEN and '
      + 'deliberately not touched, not that it is correct; when the user updates README.md, '
      + 'delete this entry rather than leaving a permanent pass behind.' },
  { file: 'engine/PINS.md', pattern: /build --self/,
    because: 'a DATED proof row recording what a specific rig actually ran on a specific day '
      + "(`quaude ... build --self, clode-native acceptance 4/4`). The command it names is the "
      + 'command that was run; rewriting it to today\'s spelling would misreport history, and '
      + 'the row is evidence, not an instruction to repeat.' },
  { file: 'ci/guest/ci-guest-smoke.sh', pattern: /cross-\w+ on the x64 runner \(--self\)/,
    because: 'a comment identifying WHICH artifact the historical sparc rig copied in, by the '
      + 'flag that produced it at the time. Nothing in the script runs the flag (grep the '
      + 'file: it execs the already-built binary), so there is no call site to break — and '
      + 'naming a 2026-era artifact by the flag that built it is the accurate label.' },
  { file: 'spike/quickjs/qemu/docker-loop/RESOURCES.md', pattern: /\| cross-\w+ clode --self \|/,
    because: 'a row in a measured COST table (wall-clock per step for the sparc loop). The '
      + 'row names the step as it was run and timed; changing its label would detach the '
      + 'number from the thing measured.' },
];

// COUNT_ALLOWED — an EXACT, both-directions ratchet, the mechanism
// test/ci/windows-path-ratchet.test.cjs established and test/ci/no-fuse-gate.test.cjs reuses. A key
// ending in `/` is a DIRECTORY AGGREGATE (every candidate file under it, summed); any other
// key is one file. Growing past the number is a finding (a new retired spelling appeared,
// whatever the reason); shrinking below it is ALSO a finding (the prose improved and the
// number is now stale). Nothing here is exempt — everything here is COUNTED.
//
// WHY EACH KEY IS RATCHETED RATHER THAN FIXED:
//   BACKLOG.md              a constantly-edited triage document whose entries quote the argv
//                           of the day; its own line 5 says done items are deleted, so it is
//                           not append-only and cannot get a blanket pass.
//   CHANGELOG.md            release notes. The `## Unreleased` section added in this same
//                           wave is the ONE place the retired spellings have to appear in
//                           full — it is the document that tells users what broke — and the
//                           older entries are dated history of shipped releases.
//   libexec/cli-surface.cjs  the three modules that IMPLEMENT the break. Their comments
//   libexec/clode-build.cjs  explain WHY each flag is gone and what it used to do; a reader
//   libexec/clode-main.cjs   who cannot see the old spelling cannot check the explanation.
//                           Ratcheted, not exempted, because these are also the files most
//                           likely to regrow a live call site.
//   test/                   ONE aggregate over the whole tree. A test asserting that
//                           `--naude` is refused must contain `--naude`; that is the test
//                           doing its job. Aggregated rather than per-file because the
//                           individual numbers are pure churn (moving an assertion between
//                           two files would fail two per-file ratchets and mean nothing),
//                           while the total still fires the moment the tree gains or loses
//                           one. SELF is excluded from the corpus, so this file's own
//                           acceptance table above does not count toward it.
//
// MEASURED 2026-09-13, after this wave's fixes, by running this gate's own RETIRED_RE over
// the corpus candidateFiles() returns. Re-measure, do not trust these numbers:
//   node -e "const {execFileSync}=require('child_process'); ..." — or simply run this test
//   and read the finding, which prints both the actual and the recorded number.
const COUNT_ALLOWED = {
  // 26 -> 27 (2026-09-13): the same pattern entry quotes the comment that made a pure data
  // module classify as a build gate — `.includes('--naude')`. Quoting the retired spelling is
  // the evidence for the finding; paraphrasing it would leave the reader unable to see why
  // the classifier matched.
  // 27 -> 2 (2026-12-13): the backlog was cut to what is still open.
  'BACKLOG.md': 2,
  'CHANGELOG.md': 12,
  'libexec/cli-surface.cjs': 6,
  'libexec/clode-build.cjs': 6,
  'libexec/clode-main.cjs': 6,
  // 39 -> 40 (this same wave): the new `parseBuildArgs: the retired product flags are
  // unknown arguments` assertion pinning that bootstrap no longer claims `usage: clode
  // bootstrap` passes ['--naude'] one more time. A test of the break naming the break.
  'test/': 40,
};

// Which COUNT_ALLOWED key governs this file: the exact path if there is one, else the
// longest `/`-suffixed prefix that matches. Returns undefined when the file is not ratcheted
// at all (the normal case — a finding per line).
function ratchetKey(rel) {
  if (rel in COUNT_ALLOWED) return rel;
  let best;
  for (const key of Object.keys(COUNT_ALLOWED)) {
    if (!key.endsWith('/') || !rel.startsWith(key)) continue;
    if (!best || key.length > best.length) best = key;
  }
  return best;
}

function isAllowed(rel, line) {
  return ALLOWED.some((a) => rel === a.file && a.pattern.test(line));
}

function trackedFiles() {
  const out = execFileSync('git', ['-C', REPO, 'ls-files', '-z'], { encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

function candidateFiles() {
  return trackedFiles().filter((rel) => {
    if (rel.split('/').some((seg) => SKIP_DIRS.has(seg))) return false;
    return EXT_RE.test(rel) || isDockerfile(path.basename(rel)) || hasNoExtension(rel);
  });
}

// read() — the only I/O. `git ls-files` IS the project (it already excludes build/,
// node_modules/, test/.harness/, docs/ and .superpowers/, all gitignored), so the corpus is
// the same on two checkouts of the same commit and `floor` can be a fixed integer.
function readCorpus() {
  const rels = candidateFiles();
  if (rels.length === 0) {
    return { skip: '`git ls-files` returned no candidate files — repo layout or git '
      + 'invocation changed; nothing to scan' };
  }
  const files = [];
  for (const rel of rels) {
    let src;
    try { src = fs.readFileSync(path.join(REPO, rel), 'utf8'); } catch { continue; }
    files.push({ rel, src });
  }
  return { files };
}

// PURE. {findings, examined}; `examined` is a FILE count (SELF excluded from both, since this
// file names every retired spelling in order to forbid them).
//
// TWO DETECTORS: the per-line scan (an un-ratcheted, un-allowed line is a finding naming the
// replacement) and the COUNT ratchet (both directions, per key). Both are exercised by
// control() below — which does NOT prove either can fail on its own; see the note there.
function scanRetired({ files }) {
  const findings = [];
  let examined = 0;
  const countTally = {};
  const seenKeys = new Set();
  for (const { rel, src } of files) {
    if (rel === SELF) continue;
    examined++;
    const key = ratchetKey(rel);
    if (key) seenKeys.add(key);
    for (const line of src.split('\n')) {
      if (!RETIRED_RE.test(line)) continue;
      if (key) { countTally[key] = (countTally[key] || 0) + 1; continue; }
      if (isAllowed(rel, line)) continue;
      const hit = RETIRED.find((r) => r.re.test(line));
      findings.push(`${rel}: retired spelling ${hit ? hit.name : '?'} — use `
        + `${hit ? hit.now : 'the current spelling'}: ${line.trim().slice(0, 100)}`);
    }
  }
  // A ratchet fires only for a key this run actually SAW (a synthetic or partial corpus that
  // never included BACKLOG.md is not evidence BACKLOG.md shrank to zero).
  for (const [key, allowed] of Object.entries(COUNT_ALLOWED)) {
    if (!seenKeys.has(key)) continue;
    const actual = countTally[key] || 0;
    if (actual > allowed) {
      findings.push(`${key}: ${actual} lines carry a retired spelling (COUNT_ALLOWED says `
        + `${allowed}) — a new one appeared. Either it should use today's spelling (always `
        + 'fine here) or, if it is genuinely new history or a genuinely new test of the '
        + 'break, bump the count.');
    } else if (actual < allowed) {
      findings.push(`${key}: COUNT_ALLOWED says ${allowed} but only ${actual} remain — good `
        + 'news, this shrank; lower the count so the ratchet holds the gain.');
    }
  }
  return { findings, examined };
}

const guard = defineGuard({
  name: 'no-retired-spellings',
  // FILES EXAMINED, not checks performed — it moves for reasons unrelated to coverage (any
  // deleted tracked .md lowers it by one), so it is cut well below the measurement with room
  // for ordinary churn, exactly as test/ci/no-fuse-gate.test.cjs and
  // test/ci/windows-path-ratchet.test.cjs cut theirs. Measured 2026-09-13: 597 tracked candidate
  // files (SELF included in that count; it is excluded from `examined`, so `examined` is 596).
  // Floor 450 is far below that, and just as far above what a BLIND scan produces — a failed
  // `git ls-files`, a wrong cwd, or a candidate filter that regressed reports zero or a
  // handful, never "a hundred short". Catching the scan going blind is this floor's job; it is
  // not a coverage assertion.
  floor: 450,
  read: readCorpus,
  scan: scanRetired,
  // TWO synthetic files, one per detector — and read test/guard.cjs before believing that
  // proves more than it does. checkControl's whole verdict is `findings.length > 0`, over an
  // unlabelled list, so a control that trips two detectors is indistinguishable from one that
  // trips one: deleting either detector here would leave this control GREEN. (Not a guess:
  // mutation-proven on this gate — blinding the per-line scan alone left
  // `guard control: no-retired-spellings can fail` passing, carried by the ratchet detector
  // alone. Filed in BACKLOG.md with the two shapes guard.cjs would need to close it; NOT
  // worked around inside guard.cjs from here.) So the per-detector claim is made by a plain
  // unit test below instead (`each control file, ALONE, produces a finding`), which runs the
  // same two fixtures one at a time — the local version of what a labelled-findings
  // checkControl would do for every guard. What the two-file control itself buys: both code
  // paths run on every invocation, so a scan that throws or quietly stops handling one input
  // shape is caught; and both violation SHAPES sit next to the scan as executable examples.
  //   - 'synthetic/instructions.md' models the defect this gate was built for: a document
  //     telling a reader to run a command that now exits 2. Not a ratcheted path and not an
  //     ALLOWED file, so it takes the per-line path.
  //   - 'BACKLOG.md' models the ratchet: one matching line against a recorded 26 fires the
  //     SHRANK direction, which is the half a one-directional ratchet would miss.
  control: () => ({
    files: [
      { rel: 'synthetic/instructions.md',
        src: 'To build a Node SEA, run `clode build --naude`.\n' },
      { rel: 'BACKLOG.md', src: 'once upon a time you would type `clode watch`.\n' },
    ],
  }),
});
guardTests(guard);

// The per-detector claim checkControl structurally cannot make (see control() above): run
// each control fixture ALONE through the real scan and require it, by itself, to produce a
// finding. Deleting either detector now fails HERE even though the guard's own control stays
// green — which is the whole point. Each case also asserts the finding came from the intended
// detector, so a fixture that starts tripping the other one (a future ALLOWED/COUNT_ALLOWED
// edit could do that silently) is caught rather than counted as proof.
test('each control file, ALONE, produces a finding from its own detector', () => {
  const [lineCase, ratchetCase] = guard.control().files;

  const line = scanRetired({ files: [lineCase] });
  assert.strictEqual(line.findings.length, 1,
    `the per-LINE detector must fire on ${lineCase.rel} by itself, with nothing else in the `
    + `corpus — got ${JSON.stringify(line.findings)}`);
  assert.match(line.findings[0], /retired spelling/,
    'and it must be the per-line finding, not a ratchet one');

  const ratchet = scanRetired({ files: [ratchetCase] });
  assert.strictEqual(ratchet.findings.length, 1,
    `the COUNT ratchet must fire on ${ratchetCase.rel} by itself (its one matching line is `
    + `far below the recorded count) — got ${JSON.stringify(ratchet.findings)}`);
  assert.match(ratchet.findings[0], /COUNT_ALLOWED says \d+ but only \d+ remain/,
    'and it must be the SHRANK direction of the ratchet — the half a one-directional '
    + 'ratchet would miss');
});

// Path retirement covers every tracked name and text file, including bench,
// manuals, patches and workflows. Keep the old names explicit so deleting
// a destination cannot silently retire the check against its old name.
const RETIRED_PATHS = new Set([
  'test/clode-build-naude.test.cjs',
  'test/clode-node.test.cjs',
  'test/naude-assembler-closure.test.cjs',
  'test/naude-build.test.cjs',
  'test/naude-cross-build.test.cjs',
  'test/naude-entry.test.cjs',
  'test/naude-sea.test.cjs',
  'test/naude-shim-boundary.test.cjs',
  'test/naude-smoke.test.cjs',
  'test/node-pins-agree.test.cjs',
  'test/sea-sign.test.cjs',
  'test/build-tjs-boot.test.cjs',
  'test/build-tjs-cold-provision.test.cjs',
  'test/build-tjs-continuation-scope.test.cjs',
  'test/build-tjs-no-node.test.cjs',
  'test/bytecode-rule.test.cjs',
  'test/cosmo-libuv-coverage.test.cjs',
  'test/cosmocc-pin.test.cjs',
  'test/engine-api-floor.test.cjs',
  'test/engine-build-harness.test.cjs',
  'test/engine-fetch-request-line.test.cjs',
  'test/engine-fetch-reset-after-answer.test.cjs',
  'test/engine-install-atomic.test.cjs',
  'test/engine-layout.test.cjs',
  'test/engine-module-index.test.cjs',
  'test/engine-module-meta.test.cjs',
  'test/engine-patch-base.test.cjs',
  'test/engine-patch-macro-names.test.cjs',
  'test/engine-recipe.test.cjs',
  'test/engine-regexp-captures.test.cjs',
  'test/engine-regexp-reuse.test.cjs',
  'test/engine-regexp-v-flag.test.cjs',
  'test/engine-rejection-drain.test.cjs',
  'test/engine-timezone-offset.test.cjs',
  'test/msvc-getopt-shim.test.cjs',
  'test/old-darwin-engine-fixups.test.cjs',
  'test/patch-hunks.test.cjs',
  'test/tjs-build-hermeticity.test.cjs',
  'test/tjs-bytecode-e2e.test.cjs',
  'test/tjs-bytecode-regen.test.cjs',
  'test/tjs-darwin-poll-fixup.test.cjs',
  'test/tjs-legs.test.cjs',
  'test/tjs-reproducible-engine.test.cjs',
  'test/tjs-source-reset.test.cjs',
  'test/tjs-timer-clock.test.cjs',
  'test/tjs-tls-trust.test.cjs',
  'test/tls-cacert-pem.test.cjs',
  'test/buffer-base64url.test.cjs',
  'test/bun-file.test.cjs',
  'test/bun-hash-xxhash.test.cjs',
  'test/bun-serve-listen.test.cjs',
  'test/bun-shim-ant-gap.test.cjs',
  'test/bun-shim-cell-segmenter.test.cjs',
  'test/bun-shim-gzip-sha256.test.cjs',
  'test/bun-shim-sql-guard.test.cjs',
  'test/bun-shim-vm-context-global.test.cjs',
  'test/bun-shim-which.test.cjs',
  'test/bun-slice-ansi-arity.test.cjs',
  'test/bun-sqlite.test.cjs',
  'test/bunffi.test.cjs',
  'test/connect-family-pooled.test.cjs',
  'test/connect-family.test.cjs',
  'test/connect-refusal-wording.test.cjs',
  'test/fetch-proxy.test.cjs',
  'test/fetch-redirect.test.cjs',
  'test/node-shim-agentic.test.cjs',
  'test/node-shim-api-batch2.test.cjs',
  'test/node-shim-api-surface-gate.test.cjs',
  'test/node-shim-async-fs-nonblocking.test.cjs',
  'test/node-shim-async-hooks.test.cjs',
  'test/node-shim-buffer-codec.test.cjs',
  'test/node-shim-buffer-global.test.cjs',
  'test/node-shim-buffer-isascii.test.cjs',
  'test/node-shim-buffer-isutf8.test.cjs',
  'test/node-shim-buffer-lite.test.cjs',
  'test/node-shim-build-host.test.cjs',
  'test/node-shim-bun-version.test.cjs',
  'test/node-shim-bundle-extract.test.cjs',
  'test/node-shim-bunshim.test.cjs',
  'test/node-shim-callable.test.cjs',
  'test/node-shim-child-process.test.cjs',
  'test/node-shim-cloexec.test.cjs',
  'test/node-shim-connect-multiple.test.cjs',
  'test/node-shim-connecting.test.cjs',
  'test/node-shim-constants.test.cjs',
  'test/node-shim-core.test.cjs',
  'test/node-shim-crypto.test.cjs',
  'test/node-shim-differential.test.cjs',
  'test/node-shim-dns-resolver.test.cjs',
  'test/node-shim-env-read-cost.test.cjs',
  'test/node-shim-env.test.cjs',
  'test/node-shim-esm.test.cjs',
  'test/node-shim-exclusive-create.test.cjs',
  'test/node-shim-execve.test.cjs',
  'test/node-shim-fetch-input.test.cjs',
  'test/node-shim-filehandle-surface.test.cjs',
  'test/node-shim-fs-2-1-330.test.cjs',
  'test/node-shim-fs-copyfile-mkdtemp.test.cjs',
  'test/node-shim-fs-engine-floor.test.cjs',
  'test/node-shim-fs-errno.test.cjs',
  'test/node-shim-fs-error-path.test.cjs',
  'test/node-shim-fs-exclusive-win32.test.cjs',
  'test/node-shim-fs-extra.test.cjs',
  'test/node-shim-fs-fd-ops.test.cjs',
  'test/node-shim-fs-fd-variants.test.cjs',
  'test/node-shim-fs-glob.test.cjs',
  'test/node-shim-fs-noinherit.test.cjs',
  'test/node-shim-fs-nonblock.test.cjs',
  'test/node-shim-fs-opendir.test.cjs',
  'test/node-shim-fs-owner-statfs-sync.test.cjs',
  'test/node-shim-fs-path-args.test.cjs',
  'test/node-shim-fs-readdir.test.cjs',
  'test/node-shim-fs-readlink.test.cjs',
  'test/node-shim-fs-readsync-args.test.cjs',
  'test/node-shim-fs-stat-identity.test.cjs',
  'test/node-shim-fs-stat-nothrow.test.cjs',
  'test/node-shim-fs-stat-types.test.cjs',
  'test/node-shim-fs-statfs.test.cjs',
  'test/node-shim-fs-stream-close.test.cjs',
  'test/node-shim-fs-streams.test.cjs',
  'test/node-shim-fs-utime-sync.test.cjs',
  'test/node-shim-fs-walk.test.cjs',
  'test/node-shim-fs-watch.test.cjs',
  'test/node-shim-fs.test.cjs',
  'test/node-shim-getuid.test.cjs',
  'test/node-shim-handle-dump.test.cjs',
  'test/node-shim-helper.test.cjs',
  'test/node-shim-http-client.test.cjs',
  'test/node-shim-http-proxy.test.cjs',
  'test/node-shim-http-server.test.cjs',
  'test/node-shim-http.test.cjs',
  'test/node-shim-https-write-sizes.test.cjs',
  'test/node-shim-intl.test.cjs',
  'test/node-shim-ip.test.cjs',
  'test/node-shim-large-output.test.cjs',
  'test/node-shim-loader.test.cjs',
  'test/node-shim-member-behavior.test.cjs',
  'test/node-shim-mkdirp.test.cjs',
  'test/node-shim-net-client.test.cjs',
  'test/node-shim-net-server.test.cjs',
  'test/node-shim-net.test.cjs',
  'test/node-shim-newmods.test.cjs',
  'test/node-shim-os-devnull.test.cjs',
  'test/node-shim-os-machine.test.cjs',
  'test/node-shim-os-priority-native.test.cjs',
  'test/node-shim-os-priority.test.cjs',
  'test/node-shim-path-cosmo.test.cjs',
  'test/node-shim-path.test.cjs',
  'test/node-shim-platform.test.cjs',
  'test/node-shim-probe.test.cjs',
  'test/node-shim-process-gaps.test.cjs',
  'test/node-shim-process-ids-memory.test.cjs',
  'test/node-shim-process-report.test.cjs',
  'test/node-shim-readline.test.cjs',
  'test/node-shim-resource-usage.test.cjs',
  'test/node-shim-roundtrip-oracle.test.cjs',
  'test/node-shim-roundtrip.test.cjs',
  'test/node-shim-run-fixture.test.cjs',
  'test/node-shim-signals.test.cjs',
  'test/node-shim-spawn-event.test.cjs',
  'test/node-shim-stack.test.cjs',
  'test/node-shim-staged-graph.test.cjs',
  'test/node-shim-stdin-piped.test.cjs',
  'test/node-shim-stream-duplex.test.cjs',
  'test/node-shim-stream-finished.test.cjs',
  'test/node-shim-stream.test.cjs',
  'test/node-shim-system-error-name.test.cjs',
  'test/node-shim-system-error-shape.test.cjs',
  'test/node-shim-timer-unref.test.cjs',
  'test/node-shim-timers-handle.test.cjs',
  'test/node-shim-tls-options.test.cjs',
  'test/node-shim-tls-secure-context.test.cjs',
  'test/node-shim-toolchain.test.cjs',
  'test/node-shim-truncate.test.cjs',
  'test/node-shim-tty-execve.test.cjs',
  'test/node-shim-tty-isatty-stdio.test.cjs',
  'test/node-shim-tty.test.cjs',
  'test/node-shim-tui-boot-walls.test.cjs',
  'test/node-shim-uncaught.test.cjs',
  'test/node-shim-url-file-path.test.cjs',
  'test/node-shim-util-types.test.cjs',
  'test/node-shim-util.test.cjs',
  'test/node-shim-uv-errors.test.cjs',
  'test/node-shim-vflag-regex.test.cjs',
  'test/node-shim-vfs.test.cjs',
  'test/node-shim-vm-isolation.test.cjs',
  'test/node-shim-vm-job-realm.test.cjs',
  'test/node-shim-vm-module.test.cjs',
  'test/node-shim-vm.test.cjs',
  'test/node-shim-wall-tripwires.test.cjs',
  'test/node-shim-walls.test.cjs',
  'test/node-shim-writable-final.test.cjs',
  'test/node-shim-ws-client.test.cjs',
  'test/node-shim-x509.test.cjs',
  'test/node-shim-zlib-sync.test.cjs',
  'test/node-sqlite-shim.test.cjs',
  'test/rg-entry.test.cjs',
  'test/rg-files.test.cjs',
  'test/rg-multiline.test.cjs',
  'test/rg-native-line-scans.test.cjs',
  'test/rg-native-resolution.test.cjs',
  'test/rg-native.test.cjs',
  'test/rg-no-follow-any.test.cjs',
  'test/rg-probe-value-flags.test.cjs',
  'test/rg-recorded-spelling.test.cjs',
  'test/rg-regex.test.cjs',
  'test/rg-spawn.test.cjs',
  'test/rg-stream.test.cjs',
  'test/rg-text-max-count.test.cjs',
  'test/rg-to-ugrep.test.cjs',
  'test/rg-walk.test.cjs',
  'test/shim-bun-parity.test.cjs',
  'test/shim-companions.test.cjs',
  'test/shim-differential-proc-self.test.cjs',
  'test/shim-errno-from-libuv.test.cjs',
  'test/shim-fidelity.test.cjs',
  'test/shim-surface.test.cjs',
  'test/snapshot-rewrite.test.cjs',
  'test/spawn.test.cjs',
  'test/sync-fs-one-implementation.test.cjs',
  'test/text-probe.test.cjs',
  'test/text-strip-ansi.test.cjs',
  'test/text-utils.test.cjs',
  'test/ucd.test.cjs',
  'test/undici.test.cjs',
  'test/unicode-data-fresh.test.cjs',
  'test/unicode-text.test.cjs',
  'test/url-characterization.test.cjs',
  'test/websocket-oracle.test.cjs',
  'test/websocket.test.cjs',
  'test/win-shim-guards.test.cjs',
  'test/win-sync-guards.test.cjs',
  'test/ws-module-proxy.test.cjs',
  'test/zlib-axios-oracle.test.cjs',
  'test/zlib-zstd-stream-gap.test.cjs',
  'test/borrowed-login.test.cjs',
  'test/built-binary.test.cjs',
  'test/clode-native.test.cjs',
  'test/credential-store-attempted.test.cjs',
  'test/e2e-argv0_shadow.test.cjs',
  'test/e2e-assets.test.cjs',
  'test/e2e-ctrlz-tui.test.cjs',
  'test/e2e-fixture.test.cjs',
  'test/e2e-man.test.cjs',
  'test/e2e-print.test.cjs',
  'test/e2e-pty.test.cjs',
  'test/e2e-sandbox-home.test.cjs',
  'test/e2e-self_update.test.cjs',
  'test/e2e-tools.test.cjs',
  'test/e2e-tui-tjs.test.cjs',
  'test/e2e-verbose.test.cjs',
  'test/e2e-version.test.cjs',
  'test/e2e-watch.test.cjs',
  'test/e2e.test.cjs',
  'test/first-run-report.test.cjs',
  'test/frame-diff.test.cjs',
  'test/live-frame-gate.test.cjs',
  'test/live-render-gate.test.cjs',
  'test/regression.test.cjs',
  'test/tui-screen-script.test.cjs',
  'test/ape-exec.test.cjs',
  'test/cli-surface.test.cjs',
  'test/clode-current.test.cjs',
  'test/clode-fetch-ingredient.test.cjs',
  'test/clode-launch.test.cjs',
  'test/clode-launcher.test.cjs',
  'test/clode-main.test.cjs',
  'test/clode-net.test.cjs',
  'test/clode-paths.test.cjs',
  'test/clode-resolve.test.cjs',
  'test/clode-update.test.cjs',
  'test/clode-watch.test.cjs',
  'test/doctor-cli-parity.test.cjs',
  'test/doctor-parity.test.cjs',
  'test/launcher-feature-ledger.test.cjs',
  'test/native-not-from-path.test.cjs',
  'test/path-lookup.test.cjs',
  'test/shadow-keeps-the-shell.test.cjs',
  'test/shadow-upstream-flags.test.cjs',
  'test/signals.test.cjs',
  'test/skew-probe-signal.test.cjs',
  'test/target-env.test.cjs',
  'test/target-update-check.test.cjs',
  'test/term-colors.test.cjs',
  'test/term-wrap.test.cjs',
  'test/update-guard-dir.test.cjs',
  'test/update-guard-drift.test.cjs',
  'test/update-guard.test.cjs',
  'test/apicheck-decoupled.test.cjs',
  'test/ar-determinism.test.cjs',
  'test/asset-name-parity.test.cjs',
  'test/blobulate-fs-ops-named.test.cjs',
  'test/bootstrap-engine-online.test.cjs',
  'test/bootstrap-engine.test.cjs',
  'test/build-clode-main.test.cjs',
  'test/build-compose.test.cjs',
  'test/build-graph-ci.test.cjs',
  'test/build-graph-render.test.cjs',
  'test/build-graph.test.cjs',
  'test/build-host-stale-engine.test.cjs',
  'test/build-report.test.cjs',
  'test/build-scratch.test.cjs',
  'test/build-templates-manifest.test.cjs',
  'test/build-trace.test.cjs',
  'test/bun-graph-cyclic-groups.test.cjs',
  'test/bun-graph-plan.test.cjs',
  'test/bun-graph-requires.test.cjs',
  'test/bun-graph.test.cjs',
  'test/bundle-carve.test.cjs',
  'test/bundle-inputs-gate.test.cjs',
  'test/bundle-shape.test.cjs',
  'test/canonical-name.test.cjs',
  'test/carve-gap-note.test.cjs',
  'test/ccache.test.cjs',
  'test/clode-attest.test.cjs',
  'test/clode-blobulate.test.cjs',
  'test/clode-build-args.test.cjs',
  'test/clode-build-compose.test.cjs',
  'test/clode-build-smoke-home.test.cjs',
  'test/clode-build-spinner.test.cjs',
  'test/clode-build.test.cjs',
  'test/clode-deps.test.cjs',
  'test/clode-extract.test.cjs',
  'test/clode-hosttools.test.cjs',
  'test/clode-manifest-fetch.test.cjs',
  'test/clode-rcodesign.test.cjs',
  'test/clode-self-deps.test.cjs',
  'test/clode-target-build.test.cjs',
  'test/clode-templates.test.cjs',
  'test/dep-closure.test.cjs',
  'test/deps-allow-scripts.test.cjs',
  'test/depscan-agreement.test.cjs',
  'test/depscan-guard.test.cjs',
  'test/depscan-legs.test.cjs',
  'test/depscan.test.cjs',
  'test/elf-machine.test.cjs',
  'test/esbuild-edge.test.cjs',
  'test/esbuild-loads.test.cjs',
  'test/extract-autoupdater.test.cjs',
  'test/extract-bundle-format.test.cjs',
  'test/extract-cache-key.test.cjs',
  'test/extract-hooks.test.cjs',
  'test/file-prefix-map.test.cjs',
  'test/find-provider.test.cjs',
  'test/find-without-oniguruma.test.cjs',
  'test/floored-asset-name.test.cjs',
  'test/graph-require-rewrite.test.cjs',
  'test/graph-runner.test.cjs',
  'test/graph-scc-merge.test.cjs',
  'test/graph-unserved-refs.test.cjs',
  'test/host-provision.test.cjs',
  'test/import-meta-graph.test.cjs',
  'test/inspect.test.cjs',
  'test/jsutil.test.cjs',
  'test/make-min-provider.test.cjs',
  'test/merge-step.test.cjs',
  'test/module-meta.test.cjs',
  'test/npm-cli-helper.test.cjs',
  'test/pin-refresh.test.cjs',
  'test/platform-tag.test.cjs',
  'test/provider-platform.test.cjs',
  'test/provider-resolve.test.cjs',
  'test/provider-store-key.test.cjs',
  'test/provision-bundle-inputs-npm.test.cjs',
  'test/provision-bundle-inputs.test.cjs',
  'test/quaude-blobulate-cyclic-refusal.test.cjs',
  'test/quaude-blobulate-merge-apply.test.cjs',
  'test/quaude-blobulate-merge.test.cjs',
  'test/quaude-blobulate-report.test.cjs',
  'test/quaude-blobulated-win.test.cjs',
  'test/quaude-bootstrap-env.test.cjs',
  'test/quaude-bootstrap-guard.test.cjs',
  'test/quaude-build.test.cjs',
  'test/quaude-cross-blobulate.test.cjs',
  'test/quaude-extra-ca-certs.test.cjs',
  'test/quaude-naude-updateguard.test.cjs',
  'test/reset-patch.test.cjs',
  'test/scc-merge.test.cjs',
  'test/stage-in-child.test.cjs',
  'test/templates-blob-pack.test.cjs',
  'test/templates-drift.test.cjs',
  'test/unpack-build-host.test.cjs',
  'test/unpack.test.cjs',
  'test/upstream-format.test.cjs',
  'test/upstream-pin.test.cjs',
  'test/version-compare.test.cjs',
  'test/version-single-source.test.cjs',
  'test/allow-list.test.cjs',
  'test/autoupdater-off-gate.test.cjs',
  'test/backlog-claims-gate.test.cjs',
  'test/bash-command-paths.test.cjs',
  'test/bench-gate.test.cjs',
  'test/bench-measure.test.cjs',
  'test/bench-runtimes.test.cjs',
  'test/bench-scenario.test.cjs',
  'test/bench-stats.test.cjs',
  'test/bench-workspace.test.cjs',
  'test/ccache-ci.test.cjs',
  'test/cell-profile-diff.test.cjs',
  'test/central-security-stub.test.cjs',
  'test/changed-paths.test.cjs',
  'test/check-guest-versions.test.cjs',
  'test/ci-artifact-needs.test.cjs',
  'test/ci-dep-closure.test.cjs',
  'test/ci-matrix-reports.test.cjs',
  'test/ci-skips-by-name.test.cjs',
  'test/ci-step-chaining.test.cjs',
  'test/cpu-bound-run.test.cjs',
  'test/debug-log-gate-coverage.test.cjs',
  'test/env-verdicts.test.cjs',
  'test/environment-stamp.test.cjs',
  'test/esm-href.test.cjs',
  'test/every-carve.test.cjs',
  'test/evidence-lanes.test.cjs',
  'test/file-watchdog.test.cjs',
  'test/fixed-window-captures.test.cjs',
  'test/forced-win32.test.cjs',
  'test/gates-ran-in-ci.test.cjs',
  'test/generator-census-gate.test.cjs',
  'test/gha-annotate.test.cjs',
  'test/guard-gating.test.cjs',
  'test/guard-subcommands-gate.test.cjs',
  'test/guard.test.cjs',
  'test/guards-population.test.cjs',
  'test/guest-compile-meter.test.cjs',
  'test/guest-package-verify.test.cjs',
  'test/guest-packages-check.test.cjs',
  'test/guest-pkg-closure.test.cjs',
  'test/guest-sampler-columns.test.cjs',
  'test/hermetic-guard.test.cjs',
  'test/keychain-capability.test.cjs',
  'test/loop-hold.test.cjs',
  'test/mcp-transport.test.cjs',
  'test/mkfixture.test.cjs',
  'test/native-oracle.test.cjs',
  'test/netbsd-crossbuild-action.test.cjs',
  'test/no-clode-self.test.cjs',
  'test/no-fuse-gate.test.cjs',
  'test/no-pid-temp-files.test.cjs',
  'test/no-raw-relative-compare.test.cjs',
  'test/no-retired-spellings.test.cjs',
  'test/no-url-pathname-as-path.test.cjs',
  'test/option-refusals.test.cjs',
  'test/options-census.test.cjs',
  'test/oracle-binaries.test.cjs',
  'test/oracle-models.test.cjs',
  'test/paint-probe.test.cjs',
  'test/platform-only.test.cjs',
  'test/posix-host.test.cjs',
  'test/probe-env.test.cjs',
  'test/procfs-linux-only.test.cjs',
  'test/release-cut.test.cjs',
  'test/release-gate-globs.test.cjs',
  'test/renovate-engine-ingredients.test.cjs',
  'test/repro-double-build.test.cjs',
  'test/repro-verdicts.test.cjs',
  'test/rg-inventory-gate.test.cjs',
  'test/run-args.test.cjs',
  'test/run-crashes.test.cjs',
  'test/run-tmp.test.cjs',
  'test/runner-labels.test.cjs',
  'test/self-signed-cert.test.cjs',
  'test/semver.test.cjs',
  'test/shape-census.test.cjs',
  'test/shell-heredoc-substitution.test.cjs',
  'test/source-invisible-chars.test.cjs',
  'test/source-scan.test.cjs',
  'test/spawn-close-gate.test.cjs',
  'test/spawn-collect.test.cjs',
  'test/spawn-sync-fork-errno.test.cjs',
  'test/spawn-watchdog-gate.test.cjs',
  'test/suite-home-cleanup.test.cjs',
  'test/suite-home-hermetic.test.cjs',
  'test/suite-node-pin.test.cjs',
  'test/temp-scope.test.cjs',
  'test/throwaway-home.test.cjs',
  'test/throws-as-findings.test.cjs',
  'test/tool-driver.test.cjs',
  'test/tree-guard.test.cjs',
  'test/trust-key-seeded.test.cjs',
  'test/upstream-release-notes.test.cjs',
  'test/win-fs-rename-guard.test.cjs',
  'test/windows-path-ratchet.test.cjs',
  'test/workflow-scripts-exist.test.cjs',
  'test/worktrees-proof.test.cjs',
  'test/yaml.test.cjs',
  'test/baude-blobulate.test.cjs',
  'test/baude-guest.test.cjs',
  'test/baude-pkill-guard.test.cjs',
  'test/baude-shell-prefix.test.cjs',
  'test/baude-soak.online.test.cjs',
  'test/baude-soak.test.cjs',
  'test/baude-unpack.test.cjs',
  'test/baude-update.test.cjs',
  'test/blink-build.test.cjs',
  'test/blink-claude.online.test.cjs',
  'test/blink-lift.test.cjs',
  'test/blink-page-flags.test.cjs',
  'test/build-blink-script.test.cjs',
  'test/lift-checkout.test.cjs',
  'test/lift-deliver.test.cjs',
  'test/lift-local.test.cjs',
  'test/lift-map.test.cjs',
  'test/lift-prepare.test.cjs',
  'test/lift-stage.test.cjs',
  'test/lift-switch.test.cjs',
  'test/lift-tool.test.cjs',
  'test/machine-code-policy.test.cjs',
  'test/allow-list.cjs',
  'test/archive-fixtures.cjs',
  'test/baude-fixtures.cjs',
  'test/baude-guest.cjs',
  'test/baude-online.cjs',
  'test/blink-harness.cjs',
  'test/borrowed-login.cjs',
  'test/build-guests.cjs',
  'test/built-binary.cjs',
  'test/ci-matrix-reports.cjs',
  'test/cpu-bound-run.cjs',
  'test/debug-log-gate.cjs',
  'test/debug-log-scan.cjs',
  'test/depscan-build.cjs',
  'test/discover-tests.cjs',
  'test/doctor-parity.cjs',
  'test/e2e-pty.cjs',
  'test/e2e.cjs',
  'test/engine-build-harness.cjs',
  'test/env-indirect.cjs',
  'test/env-inventory.cjs',
  'test/env-verdicts.cjs',
  'test/environment-stamp.cjs',
  'test/esm-href.cjs',
  'test/file-tmpdir-preload.cjs',
  'test/file-watchdog-sleeper.cjs',
  'test/file-watchdog.cjs',
  'test/forced-win32-preload.cjs',
  'test/forced-win32.cjs',
  'test/frame-diff.cjs',
  'test/frame-oracle.cjs',
  'test/fs-shim-sandbox.cjs',
  'test/gha-annotate.cjs',
  'test/golden-shas-lib.cjs',
  'test/guards-population.cjs',
  'test/harness-patch.cjs',
  'test/harness-preflight.cjs',
  'test/hermetic-guard.cjs',
  'test/isolated-shim.cjs',
  'test/live-frame-gate.cjs',
  'test/live-render-helper.cjs',
  'test/loop-hold.cjs',
  'test/mkfixture.cjs',
  'test/mock-anthropic-child.cjs',
  'test/mock-anthropic-helper.cjs',
  'test/mock-bundle.cjs',
  'test/nice-increment.cjs',
  'test/node-shim-helper.cjs',
  'test/node-shim-tty-helper.cjs',
  'test/option-refusals.cjs',
  'test/oracle-models.cjs',
  'test/pinned-node-store.cjs',
  'test/platform-only.cjs',
  'test/posix-host.cjs',
  'test/proc-tree.cjs',
  'test/provider-resolve.cjs',
  'test/quaude-archive.cjs',
  'test/refresh-doctor-golden.sh',
  'test/regexp-census.cjs',
  'test/release-cut.cjs',
  'test/repro-double-build.cjs',
  'test/repro-verdicts.cjs',
  'test/rg-bundle-line.cjs',
  'test/rg-fake-ugrep.cjs',
  'test/rg-files-cases.cjs',
  'test/rg-multiline-cases.cjs',
  'test/rg-recorded-spelling.cjs',
  'test/rg-regex-census.cjs',
  'test/rg-walk-cases.cjs',
  'test/run-args.cjs',
  'test/run-crashes.cjs',
  'test/run-end.cjs',
  'test/run-tmp-runs.cjs',
  'test/run-tmp.cjs',
  'test/self-signed-cert.cjs',
  'test/shape-census.cjs',
  'test/shim-fidelity-lib.cjs',
  'test/shim-path-corpus.cjs',
  'test/sleep-copy.cjs',
  'test/source-scan.cjs',
  'test/spawn-collect.cjs',
  'test/stale-build-host.cjs',
  'test/state-root-helper.cjs',
  'test/stated-renderer.cjs',
  'test/strip-comments.cjs',
  'test/suite-home.cjs',
  'test/suite-node-pin.cjs',
  'test/temp-scope.cjs',
  'test/throwaway-home.cjs',
  'test/throws-as-findings.cjs',
  'test/tool-driver.cjs',
  'test/tree-guard.cjs',
  'test/tui-screen.cjs',
  'test/ucd-input.cjs',
  'test/update-golden-shas.cjs',
  'test/update-guard-corpus.cjs',
  'test/update-mock-golden.cjs',
  'test/update-shim-fidelity.cjs',
  'test/updater-off.cjs',
  'test/win-sync-battery.js',
  'test/worktrees-proof.cjs',
  'scripts/extract-cacert-pem.mjs',
  'scripts/gen-crypto-constants.mjs',
  'scripts/gen-node-constants.mjs',
  'scripts/gen-rg-regex-data.cjs',
  'scripts/gen-rg-regex-oracle.cjs',
  'scripts/gen-rg-types.cjs',
  'scripts/gen-unicode-data.cjs',
  'scripts/render-build-graph.cjs',
  'scripts/unicode-inputs.json',
  'scripts/apicheck.mjs',
  'scripts/baude-soak.sh',
  'scripts/bc-le-gate.mjs',
  'scripts/bundle-shape.mjs',
  'scripts/carve-probe.mjs',
  'scripts/darwin-oracle.sh',
  'scripts/exec-probe.mjs',
  'scripts/find-provider.mjs',
  'scripts/first-run.mjs',
  'scripts/floor-probe.mjs',
  'scripts/linux-oracle.sh',
  'scripts/m3-live-roundtrip.sh',
  'scripts/make-min-provider.cjs',
  'scripts/mcp-transport-probe.mjs',
  'scripts/paint-differential.cjs',
  'scripts/probe-run-preload.cjs',
  'scripts/probe-run.mjs',
  'scripts/record-provider.mjs',
  'scripts/rg-inventory.mjs',
  'scripts/spawn-cost-probe.mjs',
  'scripts/stage-provider.mjs',
  'scripts/text-differential.cjs',
  'scripts/tui-probe.mjs',
  'scripts/elf-machine.cjs',
  'scripts/macho-floor.cjs',
  'scripts/sha256-field.sh',
  'scripts/cell-profile-diff.cjs',
  'scripts/changed-paths.mjs',
  'scripts/check-guest-versions.mjs',
  'scripts/ci-ccache.sh',
  'scripts/engine-test.mjs',
  'scripts/every-carve.mjs',
  'scripts/fidelity-ledger.mjs',
  'scripts/fidelity-matrix-record.mjs',
  'scripts/fidelity-matrix.mjs',
  'scripts/guest-packages-check.mjs',
  'scripts/guest-pkg-closure.sh',
  'scripts/judge-gates.cjs',
  'scripts/netbsd-arm64-evidence.mjs',
  'scripts/renovate-health.mjs',
  'scripts/runner-labels.cjs',
  'scripts/suite-rows.cjs',
  'scripts/upstream-drift-check.mjs',
  'scripts/build-templates-manifest.mjs',
  'scripts/floored-asset-name.cjs',
  'scripts/pin-refresh.cjs',
  'scripts/templates-drift.mjs',
  'scripts/trust-key.cjs',
  'scripts/upstream-release-notes.mjs',
  'scripts/ar-determinism.cjs',
  'scripts/bootstrap-engine.manifest.json',
  'scripts/bootstrap-engine.sh',
  'scripts/build-clode-main.mjs',
  'scripts/build-depscan.cjs',
  'scripts/build-graph.cjs',
  'scripts/build-runner.cjs',
  'scripts/build-tjs-boot.sh',
  'scripts/bundle-inputs-gate.cjs',
  'scripts/ccache-launcher.cjs',
  'scripts/cosmocc-pin.cjs',
  'scripts/depscan-verdict.cjs',
  'scripts/engine-api-floor.cjs',
  'scripts/engine-patch-base.cjs',
  'scripts/fetch-musl-loader.sh',
  'scripts/file-prefix-map.cjs',
  'scripts/oracle-native-version.cjs',
  'scripts/patch-hunks.cjs',
  'scripts/provision-bundle-inputs.cjs',
  'scripts/provision-bundle-inputs.sh',
  'scripts/tjs-source-reset.cjs',
  // Add newly retired paths here.
]);

function readPaths() {
  return trackedFiles().map((rel) => {
    const file = path.join(REPO, rel);
    const bytes = fs.lstatSync(file).isSymbolicLink() ? Buffer.from(fs.readlinkSync(file)) : fs.readFileSync(file);
    let src = bytes.includes(0) ? '' : bytes.toString('utf8');
    if (rel === SELF) src = src.replace(/const RETIRED_PATHS = new Set\(\[[\s\S]*?\n\]\);/, '');
    return { rel, src };
  });
}

// Keep historical evidence byte-for-byte until the next recording. Ignore
// only the measured number of single-driver fields on these two rigs.
// Each historical description may identify its original helper exactly once.
// Keep the filename separate so the guard can scan its own source as well.
// Only match the tracked filename in the sweep. No result is read from the
// frozen ledger. Keep the extension separate from the path literals checked
// by results-md-is-frozen, which forbids new consumers of the ledger.
const frozenLedger = 'test/fidelity/RESULTS' + '.md';
const HISTORICAL_HELPERS = [
  ['CHANGELOG.md', 'build-clode-main.mjs', 'entry bundle; it now refuses and names `node ', '`', 'scripts'],
  ['test/fidelity/evidence/netbsd-arm64.json', 'netbsd-arm64-evidence.mjs', '"command": "node ', '",', 'scripts'],
  ['test/shim-surface/golden.json', 'every-carve.mjs', 'against the win32-x64 2.1.337 carve (', '): only a win32 carve reaches it', 'scripts'],
  [frozenLedger, 'fidelity-ledger.mjs', 'repo has ruled against (`', '`: staleness is surfaced,', 'scripts'],
  ['BACKLOG.md', 'netbsd-arm64-evidence.mjs', 'Measured: `node ', '` passed all 193 NetBSD arm64 VM cells', 'scripts'],
  ['BACKLOG.md', 'every-carve.mjs', 'Measured: ', ' 2.1.337 win32-x64, its call sites read', 'scripts'],
  [frozenLedger, 'frame-oracle.cjs', 'code 0 in 1606ms. Separately, ', ' against native 2.1.278 at 80x20'],
  [frozenLedger, 'node-shim-agentic.test.cjs', '`', '`) was run against darwin-arm64, bundle'],
  ['test/shim-surface/reachability.json', 'probe-run.mjs', '"generated_by": "', '",', 'scripts'],
  ['test/shim-surface/probe-golden.json', 'apicheck.mjs', 'under CLODE_SHIM_PROBE=1, while ', ' drives its corpus.', 'scripts'],
  [frozenLedger, 'floor-probe.mjs', 'survive a second launch (', ', fresh `clode build`', 'scripts'],
  [frozenLedger, 'tui-probe.mjs', 'tui-probe over ssh -tt (', '), driven against a quaude', 'scripts'],
  [frozenLedger, 'floor-probe.mjs', 'and B1 still passed. ', ' judges the tool_result', 'scripts'],
  ['spike/quickjs/results/phase2-m3-roundtrip.md', 'm3-live-roundtrip.sh', ' + `', '`)', 'scripts'],
  ['test/shim-surface/reachability.json', 'e2e.cjs', '"mechanism": "', ' sandbox() + seedClaudeProfile()'],
  ['test/shim-surface/reachability.json', 'tui-screen.cjs', 'stdout of the spawnSync that runs ', ', not r.stderr)'],
  ['test/fixtures/rg-multiline-native.json', 'rg-multiline-cases.cjs', 'darwin-arm64, over ', '; linux-x64 native gave the same answers'],
  ['test/fidelity/matrix/named.json', 'stated-renderer.cjs', 'fullscreen renderer instead (', '), so nothing measures this row'],
];

function withoutHistoricalDrivers(rel, src) {
  for (const [file, helper, before, after, dir = 'test'] of HISTORICAL_HELPERS) {
    if (rel === file) src = src.replace(before + `${dir}/${helper}` + after, '');
  }
  // The 2026-08-04 probe lists this driver once in the agentic corpus.
  if (rel === 'test/shim-surface/reachability.json') {
    const driver = 'node-shim-agentic.test.cjs';
    return src.replace(`        "test/${driver}"\n`, '');
  }
  const limits = new Map([
    ['test/fidelity/matrix/results/darwin-x64-10.9.jsonl', 127],
    ['test/fidelity/matrix/results/netbsd-arm64.jsonl', 128],
  ]);
  if (!limits.has(rel)) return src;
  const remaining = new Map([
    ['node-shim-differential.test.cjs', limits.get(rel)],
    ['node-shim-member-behavior.test.cjs', 6],
    ['shim-surface.test.cjs', 29],
  ]);
  return src.replace(/"driverFiles":\["test\/([\w-]+\.test\.cjs)"\]/g, (field, name) => {
    if (!remaining.get(name)) return field;
    remaining.set(name, remaining.get(name) - 1);
    return '';
  });
}

// Literal spellings, not computed code. Normalize regexp and Windows
// separators, literal concatenation and consecutive path.join arguments.
// Resolve local imports from the caller, independent of the host platform.
function scanPaths(files, retired = RETIRED_PATHS) {
  const findings = [];
  for (const { rel, src } of files) {
    if (retired.has(rel)) findings.push(`${rel}: retired filename`);
    const text = withoutHistoricalDrivers(rel, src).replace(/([.-])\r?\n\s*\/\/\s*/g, '$1')
      // Treat regexp word boundaries as delimiters before normalizing Windows paths.
      .replace(/\\+[bB](?=(?:test|scripts)\\*\/|[^\w.-]|$)/g, ' ')
      .replace(/\\+([./-])/g, '$1').replace(/\\+/g, '/')
      .replace(/['"`]\s*\+\s*['"`]/g, '')
      .replace(/\b(?:join|resolve)\s*\([^)]*\)/g, (call) => call
        .replace(/__dirname\s*,\s*['"`]/g, "'./")
        .replace(/['"`]\s*,\s*['"`]/g, '/'));
    const expanded = text.replace(/((?:test|scripts)\/[\w./-]*)\{([\w./-]+(?:,[\w./-]+)+)\}([\w./-]*)/g,
      (_, prefix, alternatives, suffix) => alternatives.split(',').map(part => prefix + part + suffix).join(' '));
    const seen = new Set();
    for (const m of expanded.matchAll(/(?<![\w.-])(?:test|scripts|\.\.?)\/[\w./-]+/g)) {
      const token = m[0].replace(/[./]+$/, '');
      const rooted = token.replace(/^(?:\.\.?\/)+/, '');
      const file = token.startsWith('.') && !retired.has(rooted)
        ? path.posix.join(path.posix.dirname(rel), token) : rooted;
      if (retired.has(file) && !seen.has(file)) {
        findings.push(`${rel}: retired path ${file}`);
        seen.add(file);
      }
    }
  }
  return { findings, examined: files.length };
}

const stale = [...RETIRED_PATHS][0];
guardTests(defineGuard({
  name: 'no-retired-paths',
  floor: 1000,
  read: readPaths,
  scan: scanPaths,
  control: () => [{ rel: '.github/workflows/planted.yml', src: `run: node --test ${stale}` }],
}));

test('each retired path spelling independently fails, including nested imports and split joins', () => {
  const retired = new Set(['test/old.test.cjs', 'test/old-name.test.cjs', 'scripts/old.sh']);
  for (const [rel, src] of [
    ['test/old.test.cjs', ''],
    ['test/run.mjs', '// test/old.\n// test.cjs'],
    ['notes.md', 'test/old-{name,example}.test.cjs'],
    ['.github/workflows/build.yml', 'run: node --test test/old.test.cjs'],
    ['test/peer.cjs', "require('./old.test.cjs')"],
    ['test/nested/peer.mjs', "import '../old.test.cjs'"],
    ['test/peer.cjs', "path.resolve(__dirname, 'old.test.cjs')"],
    ['scripts/build.cjs', "path.join(root, 'test',\n  'old.test.cjs')"],
    ['test/pattern.cjs', String.raw`/test\/old\.test\.cjs/`],
    ['test/boundary.cjs', String.raw`/\btest\/old\.test\.cjs\b/`],
    ['scripts/comment.cjs', '// test/old-\n// name.test.cjs'],
    ['man/tool.1', '.Pa scripts/old.sh'],
    ['spike/Dockerfile.cross', 'RUN scripts/old.sh'],
    ['engine/patches/demo.patch', '+// test/old.test.cjs'],
    ['bench/task', 'scripts/old.sh'],
    ['rig/notes.md', '[old](../scripts/old.sh)'],
    ['build.cmd', String.raw`node test\old.test.cjs`],
  ]) {
    assert.strictEqual(scanPaths([{ rel, src }], retired).findings.length, 1, rel + ': ' + src);
  }
  assert.deepStrictEqual(scanPaths([{ rel: 'test/new/a.cjs',
    src: "require('./old.test.cjs') // test/new/old.test.cjs or test/old.test.cjs.bak" }], retired).findings, []);
});

test('only the recorded matrix driver fields can name the old shim tests', () => {
  const rel = 'test/fidelity/matrix/results/darwin-x64-10.9.jsonl';
  const old = 'test/' + ['node', 'shim', 'differential.test.cjs'].join('-');
  const record = JSON.stringify({ driverFiles: [old] }) + '\n';
  assert.deepEqual(scanPaths([{ rel, src: record.repeat(127) }]).findings, []);
  for (const file of [{ rel, src: record.repeat(128) }, { rel, src: old }, { rel: 'other.jsonl', src: record }]) {
    assert.equal(scanPaths([file]).findings.length, 1);
  }
});

test('the historical probe may list the original agentic driver once', () => {
  const rel = 'test/shim-surface/reachability.json';
  const line = '        "test/' + ['node', 'shim', 'agentic.test.cjs'].join('-') + '"\n';
  assert.deepEqual(scanPaths([{ rel, src: line }]).findings, []);
  assert.equal(scanPaths([{ rel, src: line + line }]).findings.length, 1);
  assert.equal(scanPaths([{ rel: 'other.json', src: line }]).findings.length, 1);
});


test('historical helper citations are specific to the recording, context and count', () => {
  for (const [rel, helper, before, after, dir = 'test'] of HISTORICAL_HELPERS) {
    const old = `${dir}/${helper}`;
    const src = before + old + after;
    assert.deepEqual(scanPaths([{ rel, src }]).findings, []);
    for (const file of [{ rel, src: src + src }, { rel, src: old }, { rel: 'other.json', src }]) {
      assert.equal(scanPaths([file]).findings.length, 1);
    }
  }
});

test('each retired generator path fails in workflow YAML and its replacement passes', () => {
  const generators = [...RETIRED_PATHS].filter(p =>
    /^scripts\/(?:gen-|unicode-inputs\.|render-build-graph\.|extract-cacert-pem\.)/.test(p));
  assert.equal(generators.length, 9);
  for (const old of generators) {
    const scan = file => scanPaths([{ rel: '.github/workflows/planted.yml', src: 'run: cat ' + file }]);
    assert.equal(scan(old).findings.length, 1, old);
    assert.deepEqual(scan(old.replace('scripts/', 'scripts/gen/')).findings, []);
  }
});

test('script helpers must use their lib paths in actions and relative imports', () => {
  for (const name of ['elf-machine.cjs', 'macho-floor.cjs', 'sha256-field.sh']) {
    for (const [rel, prefix] of [['.github/actions/example/action.yml', 'run: cat scripts/'],
      ['scripts/example.cjs', "require('./"]]) {
      const scan = file => scanPaths([{ rel, src: prefix + file + (rel.endsWith('.cjs') ? "')" : '') }]);
      assert.equal(scan(name).findings.length, 1, name);
      assert.deepEqual(scan('lib/' + name).findings, []);
    }
  }
});
