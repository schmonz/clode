'use strict';
// EVIDENCE ratchet, not a SHAPE ratchet (contrast: golden lists, anchor-guarded
// fixups that throw on pin drift, `deriveTag == assetName` — see
// test/runtimes/tjs/tjs-legs.test.cjs for the ci-tier "if we ship it, CI gates it" shape gate).
// Named node-shim-* (not the task's suggested shim-wall-tripwires.test.cjs) on
// purpose: CI's "node-shim oracle" step (.github/workflows/ci.yml, ~line 320)
// globs `test/shim/node-shim-*.test.cjs` with a real CLODE_PROVIDER_BIN already
// exported — this name rides that glob for free, no workflow edit needed.
//
// The node-shim deliberately leaves some Node APIs unimplemented — "walls" —
// documented only in code comments + BACKLOG.md, and they stay LATENT (nothing
// on clode's tested paths reaches them) right up until upstream's bundle starts
// calling one. That is not hypothetical: `fs.watchFile` sat as a documented
// "future wall" for weeks, until the bundle's git-state cache started calling it
// and the stub's silent non-firing produced the darwin-ppc "hangs right after
// 'No git remote URL found'" incident — a full day to root-cause, because
// nothing failed loudly; it just never resolved a promise. `http.request` /
// `https.request` were declared to be in the exact same latent state — and then
// turned out NOT to be (see the RETIRED note on the WALLS table below), which is
// the sharpest available illustration of this file's own limits.
// A wall that stays silent until it bites is invisible to every
// existing ratchet in this repo, because none of them look at what upstream's
// CODE actually calls — they check shapes (pins, name parity, gate presence).
// This file is the missing EVIDENCE check: for each declared wall, grep the
// PINNED upstream bundle for a call shaped like the wall being reached, and
// fail the day it appears — turning a silent future incident into a dated,
// named alarm that shows up in `npm test` output today, not a day of gdb later.
//
// PATTERN CHOICE (read before adding a wall — this is the part that's easy to
// get wrong): a minifier binds `require("http")` etc. to a short alias and
// calls `<alias>.request(...)` elsewhere. An alias-aware scan matching ANY such
// call would be RED ON DAY ONE against the real bundle: this 21MB bundle already
// contains genuine `<alias>.request(`/`<alias>.connect(` call sites today, from
// vendored deps (aws-sdk credential providers, proxy-agent, grpc's http-proxy
// transport, form-data, `chokidar`-style file watchers for fs.watch) that are
// dead code on clode's supported (-p / interactive, no-proxy) paths — verified
// empirically against the real 2.1.218 bundle while building this file (11
// `.request(` alias hits, 24 `.connect(`/`.createConnection(` alias hits, 4
// `.watch(` alias hits; see task-15-report.md).
//
// CORRECTION (2026-08-01), recorded because the rationale above overstates its
// case for ONE wall: the 4 `.watch(` alias hits were re-examined and only ONE is
// the vendored `chokidar` this paragraph assumes. The other three are FIRST-PARTY
// Claude Code (`jobStateNameSync`, `useBgSessionPr`, and an unref'd watcher in a
// private-field class with an empty `catch {}`), all resolving through
// `<alias> = require("fs")`. "Vendored dead code" is therefore NOT why fs.watch
// stays quiet; the actual reason is REACHABILITY — those paths are believed off
// clode's -p / interactive routes — and that belief is UNVERIFIED. The narrow
// pattern below is still the right call for the reasons in the next paragraph
// (an alias-aware scan is red on day one and would be trusted by nobody), but it
// buys LESS safety for fs.watch than for http/https/net, and the gap is
// reachability analysis this file deliberately does not do. Tracked as
// test/fidelity/RECIPE.md row C7 rather than papered over here.
//
// Chasing which alias sites are
// actually REACHABLE would mean reimplementing a data-flow linter, and a ratchet
// that's already red before it ever caught anything is a ratchet nobody trusts —
// which is exactly how `fs.watchFile` sat silent for weeks in the first place.
//
// Instead this alarms on a NARROW, low-noise signal: a DIRECT
// `require("http").request(` (no intermediate alias) with no assignment in
// between. That is the shape a freshly-inlined or freshly-vendored one-off call
// site takes — plausible for a small new dependency or first-party snippet —
// and NOT the shape the giant pre-existing SDK bundles above use (they always
// destructure to a variable first). Verified against the real bundle: zero
// matches for every wall below (see task-15-report.md, VERIFY step 2); a
// synthetic fixture below proves the pattern actually fires when the shape
// appears.
//
// MIGRATED 2026-09-04 (phase 5, task 3), because the paragraphs above stopped
// describing the artifact. Re-measured against the pinned staged carve at
// ~/.cache/clode/2.1.251/graph.json: `require("<builtin>")` — raw OR escaped
// inside cli.cjs's 49MB graph-runner string — has ZERO hits, anywhere. Upstream
// went code-split ESM at 2.1.243 and stopped emitting CJS builtin requires
// entirely; `import … from "<builtin>"` has 270 hits across graph.json's 1,839
// module sources. Both WALLS patterns were therefore green by construction, and
// this file's own "mechanism self-check" passed anyway, because it modeled the
// OLD syntax in a hand-written fixture — a control describing an encoding the
// artifact no longer has, passing for the wrong reason. That is the exact
// weak-control failure this phase's design predicted, found in the wild.
//
// Fixed by: (1) reading graph.json's `sources` map directly — real strings, no
// escape level to track — instead of grepping cli.cjs, the graph RUNNER, where
// module text rides as an escaped JSON string inside a JS string (the
// escape-blind class that has already killed three other gates in this repo,
// per BACKLOG.md); (2) widening each WALLS[].pattern to match BOTH the legacy
// require(...) chain and the ESM named-import form; (3) wiring the result
// through test/guard.cjs's defineGuard/guardTests so this gate carries a real
// positive control instead of a fixture that can silently drift from the
// artifact's actual encoding again, unnoticed, the way this one just did.
//
// MEASURED, re-running the corrected gate against the SAME pin: it is NOT
// clean. examined 1839, 16 findings — net.connect/createConnection reached via
// ESM `import{connect as <alias>}from"net"` in 11 distinct module chunks (one
// is first-party: a Unix-domain-socket client, `pe({path:e})`, logged as
// "[uds-client] Sent to ..."), and fs.watch reached the same way in another 5
// chunks. A literal "matches ANY import from net/fs regardless of which name"
// pattern — the shape this task's own brief sketched as an example — is even
// noisier: 22 and 100 hits respectively, most with nothing to do with
// connect/watch at all (isIP, createServer, readFile, ...). The pattern below
// instead filters the
// ESM half by the SAME specific method names the CJS half already does — the
// direct generalisation of this file's existing narrow, low-noise design, not a
// weakening of it. Even narrowed, the finding stands. This is the same category
// as the http.request/https.request RETIREMENT below — a wall the pinned bundle
// already reaches — except unlike that story this file does not resolve it here
// (implement the API, or prove non-reachability); it is reported as a live
// VIOLATION, on purpose, because silencing the pattern until it goes quiet again
// is the exact "gate that cannot fail" this phase exists to close off. Full
// commands + output: task-3-report.md.
//
// FIX ROUND 1 (2026-09-04), from a coordinator ruling on two things verified after the
// note above was written:
//
// (1) FALSE POSITIVE — the scan was counting OUR OWN emitted code. One of the 16
// findings was in `/$bunfs/root/__clode-scc-1.js`. Those modules are not upstream's:
// libexec/scc-merge.cjs:1119 names each merge group `/$bunfs/root/__clode-scc-` +
// groupIndex + `.js`, and graph.json's `sources` carries three of them
// (`__clode-scc-0/1/2.js`) — MERGED COPIES of real upstream modules the merger folded
// together to remove a residual cyclic require. Counting them is principle 3 of
// BACKLOG.md's "Nothing gates the gates" entry: "a scanner must not count our own
// emitted code." Fixed by deriving the exclusion prefix from libexec/scc-merge.cjs's own
// `mergedName` template at read() time (see `deriveOwnModulePrefix()` below) rather than
// hand-typing the literal string — a hard-coded `__clode-scc-` in this file would be the
// same declared-not-derived defect one layer over. Re-measuring after exclusion: the net
// wall's count moved 11 -> 10 (one of the eleven WAS an scc-merge artifact); fs.watch's
// 5 hits were all real modules and stayed 5.
//
// (2) THE REAL FINDING, and it belongs here, not just in a task report: the ESM
// migration above restored evidence-gathering, but the ORIGINAL narrow-pattern strategy
// this file was built on — "alarm on a DIRECT call with no intermediate alias, because
// that shape is a fresh one-off and the giant pre-existing SDK bundles always alias
// first" — has no ESM expression to fall back to AT ALL, not merely a harder-to-find
// one. Every ESM `import{x}from"m"` binds a local name by construction, and Bun's
// bundler renames that binding for every import it emits regardless of whether the
// original source aliased it. So post-2.1.243, "matches the wall's specific API name,
// imported by name" is the NARROWEST expressible signal, and it is exactly the
// "alias-aware scan matching ANY such call" this file's own header already predicted
// would be "RED ON DAY ONE" — measured here at 10 (net) + 5 (fs.watch) = 15 modules,
// none newly inlined, all pre-existing. Judging that population against a fixed
// zero-tolerance threshold makes this file the same untrusted, ignorable ratchet the
// header's `fs.watchFile` story warns about. So this is now a RATCHET, not a threshold:
// each wall carries a recorded `baseline` (the count the last human actually looked at),
// and `findings` is non-empty only when the CURRENT count differs from that baseline, in
// EITHER direction — a rise is a new reach, a fall means one vanished and the baseline
// needs a deliberate re-cut, and both need a human, but neither needs one on every run
// just because the population is nonzero. Full measurement, the control proving the
// ratchet actually fires, and confirmation this reports OK on the real pinned carve:
// task-3-report.md.
//
// FIX ROUND 2 (2026-09-04), from a coordinator-directed review of round 1's commit —
// two findings, one fixed here, one deliberately NOT fixed here:
//
// (1) FIXED — the ESM half was blind to NAMESPACE imports. `import*as ng from"net"` then
// `ng.connect(...)` elsewhere in the module matched neither wall: the named-import half
// requires the API name to appear literally inside `{...}`, which a namespace import
// never has. Verified against the real pinned carve: 11 namespace imports of net/fs
// exist today (`import*as ng from"net"` once, `import*as <x> from"fs"` ten times, across
// three chunks), and NONE of the eleven is currently called with `.connect(`/`.watch(` —
// which is why neither baseline moved. But that "not called today" is exactly why this
// was a live blind spot and not a moot one: the day a bundler emits namespace form for a
// call that IS reached, the old pattern would report zero findings AND an unchanged
// `examined` — a real reach landing completely invisibly, the same green-by-construction
// failure this task exists to close, one encoding down. Each wall's pattern now also
// matches `import*as <name>from"<module>"` followed later in the same module by
// `<name>.<api>(`, via a capture + backreference (`\1`) rather than two separate passes,
// so the "followed later" half only ever means "later in this specific match's own
// namespace binding," not any name anywhere. The same edit also covers the mixed
// `import net,{connect}from"net"` form (default + named in one statement) — 0
// occurrences today, so it moves nothing, but the named-import half no longer requires
// `{` to be the very first token after `import`.
//
// (2) DOCUMENTED, NOT FIXED — the ratchet in FIX ROUND 1 is a COUNT ratchet, and a count
// cannot see a same-pin SWAP. If one reach vanishes while a different one appears in the
// same scan, the count is unchanged (10 -> 10, or 5 -> 5), `findings` stays empty, and
// the per-module list — the thing this file's own ROSE/FELL language implies is a safety
// net — never prints, because it only prints on a count mismatch. This is real and
// proven by construction (swap module A's reach for module B's in a synthetic corpus:
// same count, zero findings), not a hypothetical. It is NOT fixed in this round. The
// obvious fix — a content-fingerprint SET per wall (not just a count) so a swap changes
// the set even when the count is stable — was considered and deliberately rejected FOR
// THIS PHASE: a fingerprint is carve-sensitive. Bun constant-folds `process.platform` /
// `process.arch` at carve time (measured for the signals scanner, commit 47d2e60 — two
// carves of the SAME upstream version are different bytes depending on which
// platform/arch carved them), and whether the wall-bearing regions of THIS file's
// sources differ between, say, a darwin-carved and a linux-carved 2.1.251 is unmeasured.
// A fingerprint ratchet that is green on the box that recorded the baseline and red in
// CI purely because CI carved on a different platform would be worse than the count
// ratchet it replaced — a new false-positive class in exchange for closing a real but
// narrower gap. Phase 4 owns keying the provider store by platform+arch; a fingerprint
// ratchet here only becomes meaningful once that exists, so this is filed as future
// work gated on that, not re-litigated as an omission in this file.
//
// FIX ROUND 3 (2026-09-04), from a scoped re-review of round 2's commit. Confirmed
// correct and left alone: the namespace fix, the swap-blindness documentation, no `g`
// -flag `.test()` statefulness bug, and a long list of over-match candidates that do NOT
// false-positive (`.createServer(`, `.readFileSync(`, `.isIP(`, `x.connection(`,
// `foo.connectTimeout`, `obj.watchFile(`, multiline import forms). One real sibling gap
// found and fixed:
//
// FIXED — the BARE-DEFAULT ESM form (`import net from"net"` / `import fs from"fs"` — no
// braces, no `* as`) matched neither wall, and it is live in the corpus: 6 occurrences
// today (`import FN from"net"`, `import $N from"net"` in one chunk; `import $g
// from"fs"` in another; `import j/K/L from"fs"` in a third), none currently called with
// a wall method, so neither baseline moved. This was the exact sibling of the FIX ROUND
// 2 namespace gap, left open by a mistake in that round's own reasoning: round 2 widened
// for the MIXED `import net,{connect}` form, which has ZERO occurrences, while leaving
// this plainer, POPULATED form uncovered — closing one gap and not its sibling with
// identical justification is not a position that survives the next reader. Fixed the
// same way as the namespace case: a fourth alternative per wall, `import\s+([\w$]+)\s*
// from"<module>"` captured via backreference, matched only against a LATER
// `<name>.<api>(` in the same module.
//
// DOCUMENTED, NOT CODE — two known limitations of a regex-based scan, recorded so
// neither is mistaken for new or silently accepted:
//
//   - OVER-MATCH SURFACE: the namespace/bare-default alternatives scan the REST OF THE
//     MODULE with `[\s\S]*?` looking for `<name>.<api>(`. A wall method name sitting
//     inside a STRING LITERAL or a COMMENT, in a module that ALSO happens to import
//     net/fs under that same local name, would false-positive — this file does not
//     parse an AST and cannot tell code from a string/comment. Zero instances in
//     today's 1,839-module corpus (verified: every current finding is 0, so there is
//     nothing to check this against directly, but the pattern shape admits it). What
//     makes this tolerable rather than merely accepted: BECAUSE this is a ratchet, a
//     spurious hit surfaces as a count RISE with the offending module named in the
//     printed finding list — visible and diagnosable by a human the day it happens, not
//     silently folded into "clean."
//   - SHADOWING/REASSIGNMENT is invisible, and always has been: `function f(net)
//     {net.connect(x)}` matches the net wall even though that `net` is a function
//     parameter, not the imported module. Pre-existing regex-is-not-AST limitation
//     (true of the CJS half too, and of every wall this file has ever had), called out
//     explicitly here so nobody mistakes it for something FIX ROUND 3 introduced.
//
// FIX ROUND 4 (2026-09-04) — THE GATE DID NOT RUN IN THE SUITE. Rounds 1-3 each verified
// the fix with `node --test test/shim/node-shim-wall-tripwires.test.cjs` directly — the fast
// loop everyone, coordinator and reviewers included, was told to use. Every one of those
// direct runs sees the real `~/.cache/clode/2.1.251/graph.json`, because plain
// `process.env` in an interactive shell has no `CLODE_STATE_ROOT`. `test/run.mjs:122`
// sets `CLODE_STATE_ROOT` to a fresh `mkdtemp` for hermeticity, and
// `libexec/clode-paths.cjs`'s `clodeCacheDir(env)` — what `read()` used through rounds
// 1-3 — ranks `CLODE_STATE_ROOT` above `XDG_*`/`HOME`. So under the suite (and therefore
// in CI), `read()` resolved to `<fresh empty tmpdir>/cache/clode/2.1.251/graph.json`,
// which never exists, and the gate SKIPPED — silently, every run, never observed by any
// of the three "fast loop" verifications, because the fast loop and the suite run in
// different environments and nobody checked the second one. That is precisely the error
// class this phase exists to remove: an instrument verified in a context other than the
// one it actually runs in. Confirmed by a full-suite run: skip count 34 -> 35 after round
// 3's commit, the new skip being this gate; the pre-Task-3 file's suite log for the same
// commit range shows it PASSING (not skipping) at that point, so this was a genuine
// regression Task 3 introduced, not a pre-existing gap.
//
// FIXED by routing `read()` through `test/lib/oracle-models.cjs`'s `stageProviderCli()` —
// exactly what the pre-Task-3 file did (see its old `resolveBundlePath`) — instead of a
// direct `clodeCacheDir(env)/<pin>/graph.json` read. `stageProviderCli()` resolves the
// provider BINARY via `CLODE_PROVIDER_BIN` (which `test/run.mjs` and CI's node-shim
// oracle step both export directly, bypassing the redirected provider STORE entirely —
// `test/lib/provider-resolve.cjs`'s `storeDir()` never consults `CLODE_STATE_ROOT` on
// purpose) and stages/extracts it under `os.tmpdir()` (via
// `CLODE_ORACLE_STAGE_ROOT || path.join(os.tmpdir(), 'clode-oracle-stage')`), a location
// `CLODE_STATE_ROOT` never touches. So this now works in the fast loop AND in the
// isolated suite AND in CI, by the same code path — no more "verified in one context, ran
// in another." DO NOT change this back to a direct cache-path read without re-reading
// this note; that is the exact regression being fixed.
//
// VERIFIED THE WAY THAT WOULD HAVE CAUGHT THIS: ran the file twice — once plain (the fast
// loop), once with BOTH `CLODE_STATE_ROOT` pointed at a fresh empty `mkdtemp` AND
// `CLODE_PROVIDER_BIN` exported to the pin-capped provider, faithfully reproducing what
// `test/run.mjs:122-163` actually does (sets the former, THEN resolves+exports the
// latter — omitting the second env var is not a faithful simulation: it was tried first,
// fell through `resolveProviderBin`'s `CLODE_PROVIDER_BIN`-absent branch to clode's own
// UNCAPPED resolver, and picked up whatever provider that finds — examined 1684 instead
// of 1839, baselines mismatched, a VIOLATION that was really "wrong provider version,"
// not a real reach). With both env vars set, matching the suite exactly: OK, examined
// 1839, baselines 10/5, not SKIP, same as plain. Both runs, including the misleading
// intermediate one: task-3-report.md. This also means the ratchet baselines are only
// meaningful when `CLODE_PROVIDER_BIN` names the pinned version — true under
// `test/run.mjs` and CI (both cap it at `UPSTREAM_PIN`), and the same assumption the
// pre-Task-3 file always made; not a new dependency this round introduced.
//
// CORRECTION (FIX ROUND 5, 2026-09-04) to the paragraph directly above: "the same
// assumption the pre-Task-3 file always made" UNDERSTATED the risk, and a coordinator
// probe proved it. The pre-Task-3 file only pattern-matched with no baseline at all, so
// scanning the WRONG provider version was harmless — the narrow patterns matched nothing
// anywhere, on any version, so a stray unpinned carve just produced the same "no walls
// reached" result as the real one. FIX ROUND 1's ratchet baselines (10 net / 5 fs.watch)
// are properties of 2.1.251 SPECIFICALLY, not of "whatever provider resolves" — so once
// baselines exist, scanning the wrong version can produce a DIFFERENT real count and
// report it as a VIOLATION, when the true state is "wrong artifact," not "upstream
// reached a wall." Measured: with `CLODE_PROVIDER_BIN` unset and a fresh
// `HOME`/`CLODE_STATE_ROOT`, `resolveProviderBin` fell through to clode's own uncapped
// resolver, found a DIFFERENT installed version, and the gate reported `VIOLATION —
// examined 1684, 2 finding(s)` — a confident-sounding false alarm about upstream calling
// a wall, when nothing had changed about the wall at all.
//
// FIXED: `read()` now determines the ACTUAL version of the resolved provider by spawning
// `<bin> --version` (the same mechanism `libexec/inspect-claude-bundle.cjs`'s
// `hostAppletVersion` uses for host tools — parse `\d+\.\d+\.\d+` out of stdout+stderr,
// never assume a path shape) and compares it against `UPSTREAM_PIN` — read fresh via
// `test/lib/provider-resolve.cjs`'s `pinnedVersion()`, never a hard-coded `'2.1.251'` literal
// in this file, which would rot silently on the next pin bump (the exact
// declared-not-derived defect this phase exists to remove). Three outcomes, in
// `versionMismatchReason()` below (a pure decision function, unit-tested directly,
// separate from the spawn that feeds it): version matches the pin -> proceed to scan as
// before; version differs -> SKIP naming both the pin and what was actually found, never
// a VIOLATION; version cannot be determined (spawn failed, no `--version` output, pin
// file unreadable) -> SKIP saying so, never a guess.
//
// FIX ROUND 6 (2026-09-05) — the spawn ITSELF was the bug, not the decision built on top
// of it. CI's node-shim-oracle job (ci.yml, the linux/alpine and darwin jobs) stages a
// provider via `scripts/probe/stage-provider.mjs`, which MINIMISES the real binary
// (`make-min-provider.cjs`) before handing it to `CLODE_PROVIDER_BIN` — the minimised
// artifact is not a runnable Bun container, so `<bin> --version` always fails there, the
// FIX-ROUND-5 gate always read "version unknown," and this gate SKIPPED on every CI run —
// invisible on a dev box, where the same env var names a real, spawnable binary (same
// shape as the FIX ROUND 4 story two rounds up: verified in one context, ran in another).
// Two jobs then failed CI's OWN "expected exactly 2 skips" assertion the moment this
// file's skip count rose to 3.
//
// FIXED by never spawning FIRST. `determineResolvedVersion()` below tries two
// derivations that read what staging ALREADY produced, before falling back to the spawn:
//
//   (A) `versionFromCacheDirName()` — `stageProviderCli()`'s `cacheDir` is named by
//       `libexec/clode-resolve.cjs`'s `cacheKey()`, which returns the version VERBATIM
//       when the resolved bin came from the real per-version store
//       (`.../providers/<version>/...` or `.../versions/<version>/...`) — true on a dev
//       box, and cannot lie: it IS the value the whole cache layout is keyed by. Falls
//       back to a content hash for anything staged outside that layout (a bare tmpdir,
//       no version segment) — which is exactly CI's shape, so this derivation is
//       correctly silent there, not wrong.
//
//   (B) `versionFromGraphSources()` — every module Bun emits carries an unminified
//       `// Version: x.y.z` banner near its top (`libexec/extract-claude-js.cjs`'s
//       `BUNDLE_VERSION`, the SAME marker that file already uses to name a version in a
//       format-change error — imported here, not hand-copied, so the two readers cannot
//       drift apart on the shape). Measured against the real pinned carve: 1,691 of
//       1,839 modules carry it, including the entry module itself. This reads content
//       `readGraphJson()` already had to parse to scan for walls anyway — no extra I/O,
//       no execution of anything — and it is exactly the derivation CI's minimised,
//       content-hash-named carve needs, since (A) comes back null there.
//
// Only if BOTH come back null does `resolvedProviderVersion()` (the spawn) still run —
// kept for a pre-graph.json (pre-2.1.243) provider that carves no graph at all and has
// nothing else on hand to read a version out of. `versionMismatchReason()` is unchanged:
// still a pure function, still the same three outcomes, still fed a value that may now
// come from three different sources instead of one, which is the point — a caller
// downstream of it cannot tell the difference and does not need to.
//
// Staging itself moved earlier in `readGraphJson()` — it now runs BEFORE the version
// check, not after — because (B) needs graph.json's already-parsed `sources` to read
// from. That does NOT reopen the FIX ROUND 5 risk (scanning a wrong-version carve
// against version-specific baselines): staging only carves bytes into a cache dir, it
// asserts nothing against a baseline; the version gate still runs, and still SKIPS
// before `scanWalls()` ever sees a mismatched carve's `sources`.
const test = require('node:test');
const { freshHome } = require('../lib/throwaway-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const { lexicalCodeMask } = require('../../libexec/scc-merge.cjs');
const models = require('../lib/oracle-models.cjs');
const { pinnedVersion } = require('../lib/provider-resolve.cjs');
const { BUNDLE_VERSION } = require('../../libexec/extract-claude-js.cjs');

const REPO = path.resolve(__dirname, '../..');

// Declared walls, as DATA — adding one later is a one-line addition here, not a
// new test. `pattern` matches source text; `why` is the shim module's own
// header/throw text (quoted verbatim so the failure message is self-explaining);
// `backlogRef` points at the dated BACKLOG.md entry when one exists, else the
// module comment that is the closest thing to one.
// RETIRED 2026-08-22 — http.request and https.request were the first two
// entries here. They are no longer walls: the client half is implemented over
// tjs.connect and characterized differentially against host node in
// test/shim/node-shim-http-client.test.cjs. Removing them was not a judgement call —
// the wall they guarded was MEASURED to be reached (CLAUDE_CODE_USE_BEDROCK=1
// drives http.request at the EC2 instance metadata service and https.request at
// bedrock.<region>.amazonaws.com), i.e. this tripwire's whole premise ("still
// latent") had already expired for that backend. Note what that says about the
// pattern below: the reaches were through ALIASES, the shape this file
// deliberately does not match, so the tripwire never fired. It is a low-noise
// alarm for freshly-inlined call sites, not a reachability proof — the same
// caveat the CORRECTION above records for fs.watch.
//
// ESM HALF (added 2026-09-04): every WALLS[].pattern is now an alternation of
// the legacy CJS chain (`require("net").connect(`, no intermediate alias) and
// the ESM named-import shape upstream actually emits since 2.1.243
// (`import{connect as <alias>}from"net"`). The two halves are NOT equally
// narrow, and that asymmetry is a known, accepted gap rather than an oversight:
// CJS lets a one-off call skip an intermediate variable entirely, so "no alias"
// is a real signal that separates a fresh inline call from the giant
// pre-existing SDK bundles that always destructure first. ESM syntax has no
// analogue — every `import{x}from"m"` binds a local name, and Bun's bundler
// renames that binding for EVERY import it emits (`isIP as b`, `connect as pe`,
// ...) whether or not the original source aliased it, so "was this written
// with `as`" carries no information once bundled. There is no narrow-equivalent
// ESM shape to fall back to. The ESM half therefore matches on IMPORTED NAME
// alone (does this module import `connect`/`createConnection` from "net", by
// name, at all) — narrower than "any import from the module" (which the CJS
// half's `.request(`/`.connect(` filtering never allowed either), but broader
// than the CJS half's "and calls it with no alias in between". Accept the
// resulting noise increase as the honest cost of upstream's move to ESM, not as
// something to regex away — see the MEASURED note above for what it actually
// found.
//
// NAMESPACE + MIXED FORMS (added FIX ROUND 2, 2026-09-04): a third alternative covers
// `import*as <name>from"<module>"` followed later in the SAME module by
// `<name>.<api>(` — captured via a backreference (`\1`), not a second pass, so it only
// ever matches a namespace binding calling its own captured name, not any name anywhere
// in the file. This closed a real blind spot: the named-import half above requires the
// API name to appear literally inside `{...}`, which a namespace import never has, so
// `import*as ng from"net";ng.connect(...)` matched neither wall before this round —
// verified against the real pinned carve (11 namespace imports of net/fs exist, all
// currently un-called with the relevant method — see the FIX ROUND 2 header note for
// why "un-called today" does not make this moot). The named-import half was widened at
// the same time to allow an optional leading default specifier (`import net,{connect}
// from"net"`) — 0 occurrences today, included for the same reason described in the FIX
// ROUND 2 note: fix it while in the same regex, not after it is found reached.
//
// BARE-DEFAULT FORM (added FIX ROUND 3, 2026-09-04): a fourth alternative covers
// `import <name>from"<module>"` — no braces, no `* as` — followed later in the same
// module by `<name>.<api>(`, same backreference technique as the namespace case. This
// was the exact sibling of the namespace gap above, missed by round 2's own reasoning:
// round 2 widened for the MIXED default+named form (`import net,{connect}`), which has
// ZERO occurrences in the real carve, while leaving this plainer BARE-default form
// uncovered — and it is not zero: 6 real bare-default imports of net/fs exist today
// (none currently called with a wall method, so this did not move either baseline
// either). See the FIX ROUND 3 header note for the over-match and shadowing caveats
// that apply to this alternative and the namespace one equally.
const WALLS = [
  {
    api: 'net.connect / net.createConnection (a unix-domain socket)',
    pattern: /require\(\s*["'](?:node:)?net["']\s*\)\s*\.(?:connect|createConnection)\s*\(|import\s*(?:[\w$]+\s*,\s*)?\{[^}]*\b(?:connect|createConnection)\b[^}]*\}\s*from\s*["'](?:node:)?net["']|import\s*\*\s*as\s+([\w$]+)\s*from\s*["'](?:node:)?net["'][\s\S]*?\b\1\.(?:connect|createConnection)\s*\(|import\s+([\w$]+)\s*from\s*["'](?:node:)?net["'][\s\S]*?\b\2\.(?:connect|createConnection)\s*\(/,
    // MEASURED 2026-09-04 against ~/.cache/clode/2.1.251/graph.json, EXCLUDING clode's
    // own scc-merge output (see deriveOwnModulePrefix() below) — 10 modules import
    // `connect`/`createConnection` from "net" by name via ESM (11 before exclusion; one
    // was an scc-merge artifact). RE-MEASURED after FIX ROUND 2 added namespace-form
    // matching: still 10 — none of the 11 real namespace imports of "net"/"fs" is
    // currently called with `.connect(`/`.createConnection(`/`.watch(`, so widening the
    // pattern to see that shape did not change what it currently finds; it only closes
    // the gap for the day one of them IS called that way. RE-MEASURED again after FIX
    // ROUND 3 added bare-default matching: still 10 — same reasoning, applied to the 6
    // real bare-default imports of "net"/"fs". Re-measure this on every pin bump:
    // task-3-report.md.
    //
    // RE-MEASURED AT THE PIN BUMP TO 2.1.283 (2026-09-26): 11, on the darwin-arm64,
    // linux-x64, linux-x64-musl and linux-arm64 carves alike (the carves CI's two
    // node-shim-oracle jobs stage). Matched by content, all ten 2.1.251 reaches are still
    // there (the peer-message socket, the sandbox MITM proxy's unix-socket dial, the daemon
    // pipe, the upstream-TLS proxy, the control socket, the background-session reaper,
    // bg-spare's ptySock, the adopt-exit reaper, the Chrome-extension bridge, the eval
    // socket). The ONE new module is the sandbox runtime's parent-proxy dialer
    // (`[SandboxDebug]`, HTTP_PROXY/HTTPS_PROXY/NO_PROXY, `dial:()=>...:v(port,host)`),
    // split out of and imported by the sandbox MITM proxy module already counted: the same
    // feature, one more module that can reach the wall. The win32 carves count 12 (a
    // win32-only `require('net').connect(` module); no CI leg stages a win32 carve with an
    // engine, so none judges it.
    //
    // RE-MEASURED AT THE PIN BUMP TO 2.1.330 (2026-11-21): 16, on the darwin-arm64 and
    // linux-amd64 carves alike. Matched by call site against the staged 2.1.283 graph: all
    // eleven 2.1.283 reaches are still there (the chunks were re-split, so the names all
    // changed). The five new ones each rejects a promise or reaches a catch when the wall
    // throws, and none is on the -p or TUI path:
    //   - the CA-certs "served-chain read" (`ht(host,port,network)` inside An's `new
    //     Promise` executor): a diagnostic that reads a server's chain after a TLS
    //     issuer error, so the wall's throw becomes that read's rejection;
    //   - the runner's dead-socket sweep (`[runner] nested model access: removed a dead
    //     socket directory`), runner mode only;
    //   - the CCR heartbeat-gap network probe (dns, connect, /api/hello), inside
    //     try/catch, gated, and switched off after 2026-12-20 by its own date check;
    //   - `mcp serve --transport http`'s session tunnel: its control/status port probe
    //     (`[control/status port=... listening=...]`, allowed ports only) and its early
    //     dial, whose `.catch` warns "[session tunnel] the dial during the start
    //     failed, so the server will dial once it has bound".
    //
    // NARROWED 2026-12-27: net.connect is real over TCP (test/shim/node-shim-net-client.test.cjs). What still throws is a
    // unix-domain socket (`{ path }`), and about half these modules dial one (the peer-message socket, the daemon pipe,
    // the control socket, bg-spare's ptySock, the sandbox proxies). An import says nothing about which kind it dials,
    // so the pattern and the count stay as they were: a new importer is still a module to read.
    baseline: 16,
    why: 'over TCP it is real; on a unix-domain socket (`path`) it throws ERR_SHIM_UNSUPPORTED_OPTION from the call, '
      + 'because the engine\'s connector dials TCP only (libexec/node-shim/modules/net.cjs)',
    backlogRef: 'no dedicated BACKLOG.md bullet yet: see DIVERGENCES in libexec/node-shim/modules/net.cjs',
  },
  {
    api: 'fs.watch',
    pattern: /require\(\s*["'](?:node:)?fs["']\s*\)\s*\.watch\s*\(|import\s*(?:[\w$]+\s*,\s*)?\{[^}]*\bwatch\b[^}]*\}\s*from\s*["'](?:node:)?fs["']|import\s*\*\s*as\s+([\w$]+)\s*from\s*["'](?:node:)?fs["'][\s\S]*?\b\1\.watch\s*\(|import\s+([\w$]+)\s*from\s*["'](?:node:)?fs["'][\s\S]*?\b\2\.watch\s*\(/,
    // MEASURED 2026-09-04, same run as net's: 5 modules import `watch` from "fs" by name
    // via ESM; none were scc-merge artifacts, so exclusion did not change this count.
    // RE-MEASURED after FIX ROUND 2's namespace-form widening: still 5, for the same
    // reason as net's — real namespace imports of "fs" exist but none is currently
    // called with `.watch(`. RE-MEASURED again after FIX ROUND 3's bare-default
    // widening: still 5, same reasoning.
    //
    // RE-MEASURED AT THE PIN BUMP TO 2.1.283 (2026-09-26): 6, on every carve (darwin,
    // linux, win32). Matched by content: four of 2.1.251's five are still there (the
    // vendored chokidar-style watcher, the task-list watcher, the directory-sync watch,
    // jobStateNameSync); the fifth, the storage-change bus whose `watchFn` defaulted to
    // fs.watch, is gone. Two are new: the settings-file watcher ("Watching for changes in
    // setting files"), whose own `[fs.watch probe]` writes a file and reads a watcher that
    // never fires as "silent", then switches itself to polling (the path the stub's
    // never-firing watcher sends it down); and the `claude --cloud` directory sync's
    // git-dir watcher (`n.watch??<fs.watch>`, startWorkerDirSync), which has no such probe.
    //
    // RE-MEASURED AT THE PIN BUMP TO 2.1.337 (2026-12-06): 7, darwin-arm64. The direct count FELL to 3 because upstream
    // routed five callers through one new wrapper module (`import{watch as i}from"fs"`, exporting r1e); scanWalls now
    // follows one wrapper hop (see wrapperExports). By content, the same six users as 2.1.283 (the vendored
    // chokidar-style watcher with its `[fs.watch probe]`, the directory-sync subscriber class, the settings-file
    // watcher, the task-list watcher, jobStateNameSync, and the direct startWorkerDirSync caller) plus the wrapper.
    baseline: 7,
    why: '"fs.watch (the inotify/FSEvents-style API): STILL a stub, unlike '
      + 'watchFile above ... this engine\'s uv_fs_event backend is ENOSYS on some '
      + 'legs, so there is no portable native primitive to poll-emulate cheaply." '
      + '(libexec/node-shim/modules/fs.cjs) — same silent-stub shape as the '
      + 'watchFile incident this file exists to prevent a repeat of. NOTE: unlike '
      + 'the other walls here, the pinned bundle DOES already call fs.watch via '
      + 'aliases (4 sites, 3 of them first-party — see the CORRECTION in this '
      + 'file\'s header). This narrow direct-shape pattern therefore does NOT '
      + 'certify fs.watch is unreached; it only catches a newly-inlined call. '
      + 'Reachability is tracked as RECIPE.md row C7',
    backlogRef: 'no dedicated BACKLOG.md bullet yet — see '
      + 'libexec/node-shim/modules/fs.cjs (fsMod.watch) and RECIPE.md C7',
  },
];

// Our own emitted merge output must never count as "upstream now calls this" — principle
// 3 of BACKLOG.md's "Nothing gates the gates" entry. libexec/scc-merge.cjs:1119 names
// each merged group '/$bunfs/root/__clode-scc-' + groupIndex + '.js'; graph.json's
// `sources` carries these as MERGED COPIES of real upstream modules (folded together to
// remove a residual cyclic require), so counting them both misattributes clode's own
// output to upstream AND double-counts whatever real reach the merge happened to fold
// in. Parsed from the real source rather than hand-typed here — a literal
// '__clode-scc-' in this file would be the same declared-not-derived defect the merge
// naming itself is meant to avoid — so a rename of the merge scheme breaks this LOUDLY
// (the regex stops matching, this throws) instead of silently going stale and starting
// to count our own modules again.
function deriveOwnModulePrefix() {
  const src = fs.readFileSync(path.join(REPO, 'libexec', 'scc-merge.cjs'), 'utf8');
  const m = src.match(/var mergedName = (['"])((?:(?!\1).)*)\1\s*\+\s*groupIndex/);
  if (!m) {
    throw new Error('could not locate the scc-merge mergedName template in '
      + 'libexec/scc-merge.cjs — it moved or changed shape; this guard can no longer '
      + 'tell clode\'s own emitted modules from upstream\'s');
  }
  return m[2];
}

// Test-only override, same convention the old CLODE_SHIM_WALL_BUNDLE var used — renamed
// to _GRAPH and repointed at graph.json directly, since that is what this file reads now
// (the old var pointed at a cli.cjs-shaped bundle; keeping the override MECHANISM, not
// the old variable's shape). Point the gate straight at a graph.json file instead of
// staging a provider. The normal/CI path never sets this.
//
// read()'s real half: graph.json's `sources` map for the pinned upstream carve.
// Reads graph.json, NOT cli.cjs (the 49MB graph RUNNER) — see the MIGRATED note
// above for why that distinction is load-bearing, not cosmetic.
//
// FIX ROUND 4 (2026-09-04): resolution goes through test/lib/oracle-models.cjs's
// `stageProviderCli()` — exactly what the pre-Task-3 file did — and NOT a direct
// `<clodeCacheDir>/<UPSTREAM_PIN>/graph.json` read, which is what rounds 1-3 used. See
// the FIX ROUND 4 header note for the full story (a full-suite run proved the direct
// path is invisible under `test/run.mjs`'s isolated `CLODE_STATE_ROOT`, and would be in
// CI too); DO NOT "simplify" this back to a direct cache path without re-reading that
// note.
//
// Spawns `<bin> --version` and parses a semver out of stdout+stderr. Same mechanism
// libexec/inspect-claude-bundle.cjs's hostAppletVersion uses for host tools — never
// infer a version from a path shape (cacheKey() falls back to `<basename>-<sig>` for a
// bin that isn't under a /versions//providers/ path, which is not a version at all).
// Returns null on any failure (missing binary, spawn error, no parseable version) —
// never throws, so a broken/unusual binary reads as "version unknown," not a crash.
function resolvedProviderVersion(bin) {
  if (!bin) return null;
  let p;
  try {
    p = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, env: { ...process.env, ...freshHome('wall-provider-version-') } });
  } catch {
    return null;
  }
  if (!p || p.error) return null;
  const text = `${p.stdout || ''}\n${p.stderr || ''}`;
  const m = /\d+\.\d+\.\d+/.exec(text);
  return m ? m[0] : null;
}

// Derivation A (FIX ROUND 6): the resolved provider's OWN cache-dir name, no spawn.
// stageProviderCli()'s cacheDir is path.join(root, cacheKey(bin)) — see
// libexec/clode-resolve.cjs's cacheKey() — which returns the version VERBATIM when bin
// came from the real per-version store (`.../providers/<version>/...` or
// `.../versions/<version>/...`): cannot lie, because it IS the value the whole cache
// layout is keyed by. Falls back to a `<basename>-<sig>` content hash for anything
// staged outside that layout, which is CI's shape (scripts/probe/stage-provider.mjs's
// minimised copy lives in a bare tmpdir with no version segment) — so this correctly
// comes back null there, not wrong; see versionFromGraphSources() below for what
// covers that case.
function versionFromCacheDirName(cacheDir) {
  if (!cacheDir) return null;
  const base = path.basename(cacheDir);
  return /^\d+(?:\.\d+){1,3}$/.test(base) ? base : null;
}

// Derivation B (FIX ROUND 6): graph.json's OWN content, no spawn. Every module Bun
// emits carries an unminified `// Version: x.y.z` banner near its top —
// libexec/extract-claude-js.cjs's BUNDLE_VERSION, the SAME regex that file already uses
// to name a version in a format-change error, imported (not hand-copied) so the two
// readers cannot drift apart on the shape. Measured against the real pinned carve:
// 1,691 of graph.json's 1,839 modules carry it, including the entry module itself.
// Checked first (cheapest, and the module extract-claude-js.cjs's own
// describeBundleFormat() effectively reads), falling back to every module in case a
// future encoding drops the banner from the entry module specifically without dropping
// it everywhere. `sources` here is the SAME map readGraphJson() already parsed to scan
// for walls — no extra file read, no execution of anything. This is the derivation
// CI's minimised, content-hash-named carve actually needs, since (A) above is null for
// it by construction.
function versionFromGraphSources(sources, entryName) {
  if (!sources) return null;
  const entryBody = entryName && sources[entryName];
  if (typeof entryBody === 'string') {
    const m = BUNDLE_VERSION.exec(entryBody);
    if (m) return m[1];
  }
  for (const body of Object.values(sources)) {
    if (typeof body !== 'string') continue;
    const m = BUNDLE_VERSION.exec(body);
    if (m) return m[1];
  }
  return null;
}

// Determine the resolved, STAGED provider's version WITHOUT executing it, whenever
// possible. Order matters: (A) and (B) both read what staging already produced; the
// spawn-based resolvedProviderVersion() is a LAST resort, tried only when both come
// back null — e.g. a pre-graph.json (pre-2.1.243) provider, which carves no graph at
// all and leaves nothing else here to read a version out of. See the FIX ROUND 6
// header note for why the old spawn-first order silently skipped this gate on every
// CI run.
function determineResolvedVersion({ bin, cacheDir, sources, entry }) {
  return versionFromCacheDirName(cacheDir)
    || versionFromGraphSources(sources, entry)
    || resolvedProviderVersion(bin);
}

// PURE decision, deliberately separate from the spawn that feeds it — unit-tested
// directly below without spawning a real binary. Three outcomes: null (proceed to scan,
// version confirmed) or a skip reason (never a guess, never scanned).
//
// FIX ROUND 5 (2026-09-04): the ratchet baselines (10 net / 5 fs.watch — see FIX ROUND 1)
// are properties of the 2.1.251 PIN specifically. Scanning any other version and judging
// it against those baselines can report a confident VIOLATION that is really "wrong
// artifact" — measured by the coordinator: CLODE_PROVIDER_BIN unset + a fresh
// HOME/CLODE_STATE_ROOT fell through to clode's own uncapped resolver, found a different
// installed version, and the gate reported VIOLATION (examined 1684) instead of naming
// the real problem. See the FIX ROUND 5 header note for why this is NOT the same
// "harmless if wrong" property the pre-Task-3 file's bare pattern-match had.
function versionMismatchReason(pin, resolved) {
  if (!resolved) {
    return 'could not determine the version of the resolved provider (spawning it with '
      + '--version failed, or produced no parseable version) — refusing to scan an '
      + 'unidentified carve against version-specific baselines';
  }
  if (!pin) {
    return 'UPSTREAM_PIN does not name a pinned version — cannot confirm the resolved '
      + `provider (${resolved}) is the one the ratchet baselines were measured against`;
  }
  if (resolved !== pin) {
    return `baselines are for ${pin}; resolved a ${resolved} carve — set CLODE_PROVIDER_BIN `
      + 'to the pinned provider to exercise this gate';
  }
  return null;
}

// Never returns an empty sources map to mean "not found" — that would scan zero
// modules and read exactly like a clean 1,839-module scan, the ambiguity
// test/guard.cjs exists to make impossible. An absent precondition is always a
// named skip.
function readGraphJson(env = process.env) {
  if (env.CLODE_SHIM_WALL_GRAPH) return readGraphFile(env.CLODE_SHIM_WALL_GRAPH);

  const bin = models.resolveProviderBin(env);
  if (!bin) {
    return { skip: 'no upstream provider available locally — set CLODE_PROVIDER_BIN to a '
      + 'real claude binary (or run somewhere clode has already resolved a local '
      + 'provider) to exercise this gate; see test/lib/oracle-models.cjs' };
  }

  // Staging moved BEFORE the version check (FIX ROUND 6) — determineResolvedVersion()
  // needs graph.json's own already-parsed `sources` (Derivation B) to avoid spawning
  // the binary, and staging is the only thing that produces it. This does not reopen
  // the FIX ROUND 5 risk: staging only carves bytes into a cache dir, it asserts
  // nothing against a baseline; scanWalls() still never runs against a mismatched
  // carve, because the version gate below still returns before this function ever
  // hands `sources` back to the caller.
  let staged;
  try {
    staged = models.stageProviderCli({ env, bin });
  } catch (e) {
    return { skip: `provider found but staging it failed: ${(e && e.message) || String(e)}` };
  }
  const reason = models.providerSkipReason(staged, 'no upstream provider available '
    + 'locally — set CLODE_PROVIDER_BIN to a real claude binary (or run somewhere clode '
    + 'has already resolved a local provider) to exercise this gate; see '
    + 'test/lib/oracle-models.cjs');
  if (reason) return { skip: reason };

  // graph.json rides in staged.cacheDir (the extraction target that extractIfNeeded
  // writes cli.cjs/bun-shim.cjs/graph.json into together) — NOT
  // path.dirname(staged.cli). That is a separate, per-call copy directory that
  // stageCli() only ever copies cli.cjs and bun-shim.cjs into; confirmed empirically
  // (task-3-report.md) that graph.json is never there. Using it would silently skip
  // again, the exact regression FIX ROUND 4 exists to fix.
  const graph = readGraphFile(path.join(staged.cacheDir, 'graph.json'));

  // VERSION GATE: refuse to hand a mismatched carve's sources back to the caller,
  // rather than let it scan and risk reporting a VIOLATION that is really "wrong
  // artifact." See versionMismatchReason() and determineResolvedVersion() above, and
  // the FIX ROUND 5 / FIX ROUND 6 header notes. Runs even when `graph` itself is a
  // skip (no graph.json at all — a pre-2.1.243 provider): a version mismatch is a
  // more useful diagnosis than "no graph.json" when both are true at once, and
  // determineResolvedVersion()'s spawn fallback is exactly what still identifies a
  // pre-graph.json provider.
  const versionSkip = versionMismatchReason(pinnedVersion(), determineResolvedVersion({
    bin, cacheDir: staged.cacheDir, sources: graph.sources, entry: graph.entry,
  }));
  if (versionSkip) return { skip: versionSkip };

  return graph;
}

function readGraphFile(graphPath) {
  if (!fs.existsSync(graphPath)) {
    return { skip: `no graph.json at ${graphPath} — a pre-2.1.243 provider carves to `
      + 'cli.cjs directly and has no graph at all' };
  }
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
  } catch (e) {
    return { skip: `${graphPath} could not be parsed as JSON: ${e.message}` };
  }
  const sources = doc && doc.sources;
  if (!sources || typeof sources !== 'object') {
    return { skip: `${graphPath} has no \`sources\` map — not a code-split graph doc `
      + '(a pre-2.1.243 provider carves to cli.cjs directly and has no graph at all)' };
  }
  return { sources, entry: doc.entry };
}

// PURE. sources: the module-source MAP from graph.json's `sources`, not the 49MB cli.cjs
// graph runner (see the MIGRATED note above for why that distinction matters — reading
// the runner is the escape-blind class, spec 3.7 item 8). walls: WALLS-shaped entries,
// each carrying a `baseline`. ownModulePrefix: modules under this prefix are clode's own
// scc-merge output (see deriveOwnModulePrefix above) and are excluded from wall matching
// entirely — they still count toward `examined` (the scan did look at them), they just
// cannot produce a finding.
//
// RATCHET, not a threshold — see the FIX ROUND 1 header note for why. A finding fires
// only when a wall's CURRENT match count differs from its recorded `baseline`, in EITHER
// direction: a rise means a new reach appeared, a fall means one vanished (the baseline
// itself needs a deliberate re-cut, not a silent shrink). The full list of matching
// modules rides in the finding text so whoever sees it can diff against the baseline.
// ONE LEVEL OF WRAPPER (2.1.337, 2026-12-06): the direct count FELL from 6 to 3 while the reach did not. A new module
// (`import{watch as i}from"fs";...function r1e(e,c,r){...n=r?i(e,r,o):i(e,o)...}`, exporting r1e) is imported by five
// others, which call r1e and no longer name fs.watch themselves; a per-module pattern cannot see through the import, so
// the ratchet read a refactor as a lost reach. So: a module that imports the wall's method BY NAME and exports a
// function calling it is a wrapper, and every module importing that function from it reaches the wall too.
const ESC = (n) => n.replace(/[$]/g, '\\$&');
function wrapperExports(body, api) {
  const [mod, method] = api.split('.');
  const imp = new RegExp(`import\\{([^}]*)\\}from"(?:node:)?${mod}"`).exec(body);
  if (!imp) return [];
  const m = new RegExp(`(?:^|,)\\s*${method}(?:\\s+as\\s+([\\w$]+))?\\s*(?:,|$)`).exec(imp[1]);
  if (!m) return [];
  const local = m[1] || method;
  const callsIt = new RegExp(`(?<![\\w$.])${ESC(local)}\\(`);
  const out = [];
  for (const f of body.matchAll(/function ([\w$]+)\(/g)) {
    const next = body.indexOf('function ', f.index + 9);
    if (!callsIt.test(body.slice(f.index, next === -1 ? body.length : next))) continue;
    for (const e of body.matchAll(/export\{([^}]*)\}/g)) {
      const x = new RegExp(`(?:^|,)\\s*${ESC(f[1])}(?:\\s+as\\s+([\\w$]+))?\\s*(?:,|$)`).exec(e[1]);
      if (x) out.push(x[1] || f[1]);
    }
  }
  return out;
}
// A REACH IS CODE. A match that starts or ends inside a string, template, regex or comment is text about the API,
// not a call to it: the win32 2.1.337 carve's uds-messaging logs a `node -e "require('net').connect(...)"` recipe for
// the user to run (a pipe is not reachable through socat), and the count rose 16 to 17 on Windows for a log line
// (ci 47978115857). libexec/scc-merge.cjs's lexicalCodeMask, reviewed and shipped, decides; it runs only on a module
// the pattern already matched.
function codeReach(pattern, body) {
  if (!pattern.test(body)) return false;
  const mask = lexicalCodeMask(body);
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  for (const m of body.matchAll(re)) {
    // the start is code; a match ending in a call's paren has that paren in code too (one ending in `from"net"` ends
    // inside the specifier string, rightly)
    const end = m.index + m[0].length - 1;
    if (mask[m.index] === 1 && (body[end] !== '(' || mask[end] === 1)) return true;
  }
  return false;
}

function scanWalls({ sources, walls, ownModulePrefix }) {
  const findings = [];
  let examined = 0;
  const hits = new Map(walls.map((w) => [w.api, []]));
  const counted = (module) => !(ownModulePrefix && module.startsWith(ownModulePrefix));
  for (const [module, body] of Object.entries(sources)) {
    if (typeof body !== 'string') continue;
    examined++;                                    // looked at it, own-emitted or not
    if (!counted(module)) continue;
    for (const wall of walls) {
      if (codeReach(wall.pattern, body)) hits.get(wall.api).push(module);
    }
  }
  for (const wall of walls) {
    const direct = hits.get(wall.api);
    for (const w of direct.slice()) {
      const names = wrapperExports(sources[w], wall.api);
      if (!names.length) continue;
      const from = new RegExp(`import\\{([^}]*)\\}from"${ESC(w).replace(/[.]/g, '\\.')}"`, 'g');
      for (const [module, body] of Object.entries(sources)) {
        if (typeof body !== 'string' || !counted(module) || direct.includes(module)) continue;
        for (const im of body.matchAll(from)) {
          if (names.some((n) => new RegExp(`(?:^|,)\\s*${ESC(n)}(?:\\s+as\\s+[\\w$]+)?\\s*(?:,|$)`).test(im[1]))) {
            direct.push(`${module} (through ${w})`); break;
          }
        }
      }
    }
  }
  for (const wall of walls) {
    const modules = hits.get(wall.api);
    if (modules.length !== wall.baseline) {
      const dir = modules.length > wall.baseline ? 'ROSE' : 'FELL';
      findings.push(`${wall.api}: reach count ${dir} from baseline ${wall.baseline} to `
        + `${modules.length}:\n` + modules.map((m) => `      ${m}`).join('\n'));
    }
  }
  return { findings, examined };
}

const guard = defineGuard({
  name: 'node-shim-wall-tripwires',
  floor: 100,   // 1839 modules today; 100 is a floor against an empty/moved sources map,
                // not a target. Under it, the scan read something that is not the graph.
  read: () => {
    const g = readGraphJson();          // returns { skip } when no provider is staged
    return g.skip ? g : { sources: g.sources, walls: WALLS, ownModulePrefix: deriveOwnModulePrefix() };
  },
  scan: scanWalls,
  // A synthetic corpus with its OWN zero baseline (not the real WALLS' recorded counts,
  // which describe a completely different corpus and would make this control's pass/fail
  // depend on what pin happens to be checked out). One extra reach in a fresh corpus
  // pushes its count from 0 to 1, past baseline, which is exactly what the ratchet must
  // catch — a positive control describing the SAME kind of violation the real gate is
  // built to notice, not a coincidental mismatch. If upstream changes encoding again,
  // this control keeps passing while the gate goes blind — so step 1 of any pin bump is
  // to re-measure the shapes, not to re-run this file.
  control: () => ({
    walls: WALLS.map((w) => ({ ...w, baseline: 0 })),
    sources: { 'synthetic/control.js': 'import{connect as q}from"net";q({})' },
  }),
});
guardTests(guard);

// Mechanism self-checks — always run, need no staged carve: prove the pattern
// actually fires on the ESM shape upstream emits today, still fires on the
// legacy CJS shape (so a pin regression back to CJS would still be caught), and
// stays quiet on the pre-existing aliased CJS shape this file has always
// deliberately ignored (the false-positive class the header explains rejecting).
test('the wall patterns match the ESM shape upstream ACTUALLY emits', () => {
  // Upstream emits `import{connect as x}from"net"` / `import*as n from"node:net"`,
  // never `require("net").connect(`. A pattern that only matches the require form
  // is green by construction, which is what this file was from 2.1.243 until
  // 2026-09-04.
  const esm = 'import{connect as q}from"net";function go(o){return q(o)}';
  const wall = WALLS.find((w) => w.api.startsWith('net.'));
  assert.ok(wall.pattern.test(esm),
    'the net wall must match the ESM import form — the only form upstream emits today');
});

test('the wall patterns still match the legacy require form', () => {
  const cjs = 'function boot(o){var s=require("net").connect(o);return s}';
  const wall = WALLS.find((w) => w.api.startsWith('net.'));
  assert.ok(wall.pattern.test(cjs), 'both encodings must be pinned, not one');
});

test('the fs.watch wall pattern matches the ESM shape upstream ACTUALLY emits', () => {
  const esm = 'import{watch as w}from"fs";function go(p){return w(p,()=>{})}';
  const wall = WALLS.find((w) => w.api === 'fs.watch');
  assert.ok(wall.pattern.test(esm),
    'the fs.watch wall must match the ESM import form too, not only net\'s');
});

test('the fs.watch wall pattern still matches the legacy require form', () => {
  const cjs = 'function boot(p){return require("fs").watch(p,()=>{})}';
  const wall = WALLS.find((w) => w.api === 'fs.watch');
  assert.ok(wall.pattern.test(cjs), 'both encodings must be pinned for fs.watch too');
});

test('the wall patterns match the NAMESPACE import shape upstream ALSO emits', () => {
  // FIX ROUND 2 (2026-09-04): `import*as ng from"net"` then `ng.connect(...)` elsewhere
  // in the same module matched NEITHER wall until this round — verified against the real
  // pinned carve: 11 such namespace imports exist today (none currently called with
  // .connect/.watch, which is why the baselines below did not move), but a pattern that
  // cannot see this shape at all would report zero findings AND an unchanged `examined`
  // the day a bundler picks namespace form for a reached call — the exact
  // green-by-construction failure this task exists to close, one encoding down.
  const netEsm = 'import*as ng from"net";function go(o){return ng.connect(o)}';
  const netWall = WALLS.find((w) => w.api.startsWith('net.'));
  assert.ok(netWall.pattern.test(netEsm),
    'the net wall must match import*as X from"net" followed by X.connect(');

  const fsEsm = 'import*as f from"fs";function go(p){return f.watch(p,()=>{})}';
  const fsWall = WALLS.find((w) => w.api === 'fs.watch');
  assert.ok(fsWall.pattern.test(fsEsm),
    'the fs.watch wall must match import*as X from"fs" followed by X.watch(');
});

test('the net wall pattern also matches the mixed default+named import form', () => {
  // `import net,{connect}from"net"` — 0 occurrences in the pinned 2.1.251 carve
  // (verified), so this does not move any baseline, but the widened named-import half
  // must not require the braces to be the very first token after `import`.
  const esm = 'import net,{connect as q}from"net";function go(o){return q(o)}';
  const wall = WALLS.find((w) => w.api.startsWith('net.'));
  assert.ok(wall.pattern.test(esm),
    'the net wall must match the mixed default+named import form too');
});

test('the wall patterns match the BARE-DEFAULT import shape upstream ALSO emits', () => {
  // FIX ROUND 3 (2026-09-04): `import net from"net"` — no braces, no `* as` — matches
  // neither wall until this round. Verified against the real pinned carve: 6 such
  // bare-default imports of net/fs exist today (none currently called with a wall
  // method, which is why the baselines below did not move), the exact sibling of the
  // namespace gap FIX ROUND 2 closed, left open by mistake: round 2 widened for the
  // MIXED `import net,{connect}` form (0 occurrences) while leaving this plainer,
  // populated (6 occurrences) form uncovered.
  const netEsm = 'import net from"net";function go(o){return net.connect(o)}';
  const netWall = WALLS.find((w) => w.api.startsWith('net.'));
  assert.ok(netWall.pattern.test(netEsm),
    'the net wall must match import <name> from"net" followed by <name>.connect(');

  const fsEsm = 'import fs from"fs";function go(p){return fs.watch(p,()=>{})}';
  const fsWall = WALLS.find((w) => w.api === 'fs.watch');
  assert.ok(fsWall.pattern.test(fsEsm),
    'the fs.watch wall must match import <name> from"fs" followed by <name>.watch(');
});

test('regression: our own scc-merge output is excluded, not counted as an upstream reach', () => {
  // A module under the derived own-module prefix that WOULD match the net wall must not
  // be counted, even though its content is wall-shaped — it is clode's own merged
  // output, not upstream's code (BACKLOG.md "Nothing gates the gates" principle 3).
  const walls = [{ ...WALLS.find((w) => w.api.startsWith('net.')), baseline: 0 }];
  const sources = { '/$bunfs/root/__clode-scc-0.js': 'import{connect as q}from"net";q({})' };
  const withExclusion = scanWalls({ sources, walls, ownModulePrefix: '/$bunfs/root/__clode-scc-' });
  assert.deepStrictEqual(withExclusion.findings, [],
    'a module under the own-emitted prefix must not produce a finding');
  assert.strictEqual(withExclusion.examined, 1, 'it is still examined, just not counted toward a wall');

  // Same source, no exclusion prefix supplied: the same content DOES count. Proves the
  // exclusion above is doing something, not a no-op that happens to pass either way.
  const withoutExclusion = scanWalls({ sources, walls });
  assert.strictEqual(withoutExclusion.findings.length, 1,
    'without the own-module exclusion the same source must be counted');
});

test('regression: the API named inside a string or comment is not a reach; the same call in code is', () => {
  const walls = [{ ...WALLS.find((w) => w.api.startsWith('net.')), baseline: 0 }];
  const logged = { '/$bunfs/root/chunk-log.js': "t(`run: node -e \"const c=require('net').connect(p)\"`);// require(\"net\").connect(\n" };
  assert.deepStrictEqual(scanWalls({ sources: logged, walls }).findings, [], 'a recipe in a log line and a comment reach nothing');
  const called = { '/$bunfs/root/chunk-call.js': 'let s=require("net").connect(p);' };
  assert.match(scanWalls({ sources: called, walls }).findings[0] || '', /ROSE from baseline 0 to 1/);
});

test('regression: a count that RISES past its baseline is reported', () => {
  const walls = [{ ...WALLS.find((w) => w.api.startsWith('net.')), baseline: 1 }];
  const sources = {
    'a.js': 'import{connect as x}from"net";x({})',
    'b.js': 'import{connect as y}from"net";y({})',
  };
  const r = scanWalls({ sources, walls });
  assert.strictEqual(r.findings.length, 1);
  assert.match(r.findings[0], /ROSE from baseline 1 to 2/);
  assert.match(r.findings[0], /a\.js/);
  assert.match(r.findings[0], /b\.js/);
});

test('regression: a count that FALLS below its baseline is reported', () => {
  const walls = [{ ...WALLS.find((w) => w.api.startsWith('net.')), baseline: 2 }];
  const sources = { 'a.js': 'import{connect as x}from"net";x({})' };
  const r = scanWalls({ sources, walls });
  assert.strictEqual(r.findings.length, 1);
  assert.match(r.findings[0], /FELL from baseline 2 to 1/);
});

test('regression: a module reaching the wall through a wrapper module counts (2.1.337\'s r1e, verbatim shape)', () => {
  const walls = [{ ...WALLS.find((w) => w.api === 'fs.watch'), baseline: 3 }];
  const sources = {
    '/$bunfs/root/chunk-wrap.js': 'import{watch as i}from"fs";function r1e(e,c,r){let n=r?i(e,r,c):i(e,c);return n}function l(e){e.close()}export{r1e,l as x};',
    '/$bunfs/root/chunk-user.js': 'import{r1e as W}from"/$bunfs/root/chunk-wrap.js";W(p,cb);',
    '/$bunfs/root/chunk-other.js': 'import{x}from"/$bunfs/root/chunk-wrap.js";x(w);',
    '/$bunfs/root/chunk-both.js': 'import{watch}from"fs";import{r1e}from"/$bunfs/root/chunk-wrap.js";watch(a);r1e(b);',
  };
  const r = scanWalls({ sources, walls, ownModulePrefix: null });
  assert.deepStrictEqual(r.findings, [], 'wrapper + its importer + a direct caller (counted once): 3; the importer of a non-watching export does not count');
  const fell = scanWalls({ sources: { ...sources, '/$bunfs/root/chunk-user.js': 'W(p,cb);' }, walls, ownModulePrefix: null });
  assert.match(fell.findings[0] || '', /FELL from baseline 3 to 2/);
});

test('regression: a count matching its baseline produces no finding', () => {
  const walls = [{ ...WALLS.find((w) => w.api.startsWith('net.')), baseline: 1 }];
  const sources = { 'a.js': 'import{connect as x}from"net";x({})' };
  const r = scanWalls({ sources, walls });
  assert.deepStrictEqual(r.findings, []);
});

test('the version gate passes through a resolved provider matching the pin', () => {
  assert.strictEqual(versionMismatchReason('2.1.251', '2.1.251'), null);
});

test('regression: the version gate SKIPS a mismatched provider, never reports a VIOLATION', () => {
  // The coordinator's proof-by-construction: CLODE_PROVIDER_BIN unset + a fresh
  // HOME/CLODE_STATE_ROOT resolved a different installed version and the OLD code
  // (no version gate) scanned it anyway, reporting VIOLATION — examined 1684 — when the
  // true state was "wrong artifact." The reason must name BOTH versions so a reader can
  // tell "wrong artifact" apart from "upstream reached a wall."
  const reason = versionMismatchReason('2.1.251', '2.1.252');
  assert.match(reason, /2\.1\.251/);
  assert.match(reason, /2\.1\.252/);
  assert.match(reason, /CLODE_PROVIDER_BIN/);
});

test('regression: the version gate SKIPS rather than guesses when the version is unknown', () => {
  assert.match(versionMismatchReason('2.1.251', null), /could not determine the version/);
});

test('regression: the version gate SKIPS when UPSTREAM_PIN itself cannot be read', () => {
  assert.match(versionMismatchReason(null, '2.1.251'), /UPSTREAM_PIN does not name/);
});

test('shim wall tripwire mechanism: does not fire on the pre-existing aliased CJS shape', () => {
  // The exact CJS shape found in the real 2.1.218-era bundle: require() result
  // assigned to a variable first, THEN .request()/.connect() called on the alias
  // elsewhere. This has no ESM `import{...}from` syntax in it, so it must not trip
  // the ESM half either.
  const fixture = 'var zCh=require("net"),Jfu=require("tls");'
    + 'function go(n){return n.secure?Jfu.connect(n):zCh.connect(n)}'
    + 'var w=require("fs");function go2(p){return w.watch(p)}';
  for (const wall of WALLS) {
    assert.ok(!wall.pattern.test(fixture),
      `${wall.api} pattern must not match the pre-existing aliased-call shape`);
  }
});

test('versionFromCacheDirName reads a pin-versioned cache dir name straight off, no spawn', () => {
  assert.strictEqual(versionFromCacheDirName('/tmp/clode-oracle-stage/2.1.251'), '2.1.251');
});

test('versionFromCacheDirName returns null for a content-hash-named cache dir (CI\'s shape)', () => {
  // scripts/probe/stage-provider.mjs's minimised copy lives in a bare tmpdir with no
  // /versions//providers/ marker, so libexec/clode-resolve.cjs's cacheKey() falls back
  // to a `<basename>-<sig>` content hash — this must not be mistaken for a version.
  assert.strictEqual(versionFromCacheDirName('/tmp/clode-oracle-stage/provider-min-a1b2c3d4'), null);
});

test('versionFromGraphSources reads the version banner straight out of graph.json content', () => {
  const sources = { '/$bunfs/root/cli': 'some header\n// Version: 2.1.251\nfunction a(){}' };
  assert.strictEqual(versionFromGraphSources(sources, '/$bunfs/root/cli'), '2.1.251');
});

test('versionFromGraphSources falls back to scanning every module when the entry module lacks the banner', () => {
  const sources = {
    '/$bunfs/root/cli': 'no banner in the entry module this time',
    '/$bunfs/root/chunk-x.js': '// Version: 2.1.251\nfunction b(){}',
  };
  assert.strictEqual(versionFromGraphSources(sources, '/$bunfs/root/cli'), '2.1.251');
});

test('determineResolvedVersion reads a pin-versioned cache dir name without touching graph or bin', () => {
  const v = determineResolvedVersion({
    bin: '/definitely/does/not/exist/claude',
    cacheDir: '/tmp/clode-oracle-stage/2.1.251',
    sources: null,
    entry: null,
  });
  assert.strictEqual(v, '2.1.251');
});

test('determineResolvedVersion finds the pinned version from graph.json content alone, even when the '
  + 'binary cannot be spawned at all — the exact CI shape this round fixes', () => {
  const sources = { '/$bunfs/root/cli': '// Version: 2.1.251\nfunction a(){}' };
  const v = determineResolvedVersion({
    bin: '/definitely/does/not/exist/claude',                    // spawning this always fails
    cacheDir: '/tmp/clode-oracle-stage/provider-min-deadbeef',    // content-hash name, not a version
    sources,
    entry: '/$bunfs/root/cli',
  });
  assert.strictEqual(v, '2.1.251');
});

test('determineResolvedVersion returns null (a skip, never a guess) when the cache dir name, the '
  + 'graph content, and the spawn all fail to name a version', () => {
  const v = determineResolvedVersion({
    bin: '/definitely/does/not/exist/claude',
    cacheDir: '/tmp/clode-oracle-stage/provider-min-deadbeef',
    sources: { 'x.js': 'no marker in here at all' },
    entry: 'x.js',
  });
  assert.strictEqual(v, null);
});

module.exports = {
  WALLS, scanWalls, readGraphJson, deriveOwnModulePrefix, versionMismatchReason,
  versionFromCacheDirName, versionFromGraphSources, determineResolvedVersion,
};
