# clode — tactical backlog

Concrete clode-under-Node divergences from native Claude Code, to triage and fix.
(Strategic feasibility risks live in `LONG-TERM.md`; in-flight designs in
`docs/superpowers/`. Done items are DELETED from here — git history is the record.)

**Building this repo: `./build.sh`, and [`docs/build.md`](docs/build.md) says what that does.**
That page is GENERATED from `scripts/build-graph.cjs` — the one declaration of the build — so it
cannot drift from it; it is also where the honest answer to "does this need node?" lives.

## Upstream 2.1.339 ships no CLI source: the carve has nothing to extract (2026-12-08, OPEN, strategic)

2.1.339 became upstream's `latest` on 2026-12-07 (`stable` is 2.1.332; the pin is 2.1.337). Measured with clode's
own parser (libexec/bun-graph.cjs loadGraphFull) on the darwin-arm64 and linux-x64 natives (the latter fetched and
sha256-verified against the 2.1.339 manifest):

- 2.1.337: 4508 table rows, 4254 JS modules, 76.7 MB of source; the entry `/$bunfs/root/cli` is `// @bun @bytecode`
  ESM importing ~615k chunk specifiers' worth of `/$bunfs/root/chunk-*.js`.
- 2.1.339: ~155 rows. `/$bunfs/root/cli` and the other JS entries have contentsLength 0 and no bytecode blob; the
  only JS left is ~237 KB of library assets (highlight.js, chart.js). Same Bun 1.4.6, a new revision.
- The raw binary keeps the CLI's strings in a delimiter-less pooled table (Latin-1 and UTF-16), beside
  `canary-built-from-<sha>` / `canary-text-sha256-...` markers and a `scripts/native/leak-scan-canary.js` module:
  the shape of ahead-of-time compiled or source-stripped code, not a new container layout (the table still parses).
- `async function` occurrences in the binary: 12217 (2.1.337) -> 152 (2.1.339).

Measured: both natives' module tables with libexec/bun-graph.cjs, the binary's markers, and npm's 2.1.337 and 2.1.339 package metadata (2026-12-08).

WHY, from upstream's own CHANGELOG.md (2.1.339): "Changed the binaries for every platform to be compiled ahead of
time; they ignore `BUN_INSPECT` and most `BUN_OPTIONS` flags, and on Linux and macOS need a stack limit of at least
540 KB". So the JS is compiled away, not moved. It also ends the `BUN_OPTIONS=--preload` oracle (unit rows run inside
native Bun: CellSegmenter/stringWidth, connect-family's recording) for any native from 2.1.339 on. No other source:
the Agent SDK (0.3.339, tagged `next`) ships a 1.4 MB SDK library and a per-platform `claude` byte-identical to the
2.1.339 native (same sha256, darwin-arm64); `latest` tags still name JS builds (CLI stable 2.1.332, SDK 0.3.337).

DECIDED (user, 2026-12-08): HOLD the pin at 2.1.337 and make fidelity to it really good; drift past 2.1.337 is not a
pin-bump trigger. Decompiling is no route: about 175 MB of `__bun` is AArch64 machine code (~314k function prologues),
only the string pool is readable. Upstream: the user commented on the stale request to publish the JS bundle,
https://github.com/anthropics/claude-code/issues/105074#issuecomment-7513884226 (2026-12-08).

extract-claude-js refuses it ("the reference scan found no /$bunfs/root/... specifier"), correctly. clode's model
is carve the JS and run it on tjs, so 2.1.339 cannot be taken as things stand, and the pin cannot follow `latest`
past 2.1.337 until this is decided. OPEN QUESTION for the user (strategic, not sequencing): what clode does when
upstream ships no source. The npm package is no fallback: 2.1.337 and 2.1.339 alike are a
~210 KB wrapper whose bin is the per-platform native (optionalDependencies). Not yet checked: the win32 and musl
natives.

## The builder's stall bound counts the host's load as the builder's own (2026-12-12, FIXED, instrument)

test/clode-native.test.cjs acceptance 2 holds every build phase's longest event-loop stall under one second (the
frozen-spinner guard, 2026-11-25). The stall is wall time, so a busy host fails it with no change to the builder:
'Extracting bundle' stalled 1178 ms and 1112 ms in this checkout at load averages 127 and 26, and the same code passed
in a worktree and again here at load 4 (2026-12-12; bisected across the seven commits after 60a76f4f, none of which
touch the build path). A stall the builder causes holds its CPU; one the scheduler causes does not. The route:
libexec/build-trace.cjs records the process's CPU time across the longest stall, and the bound judges only a stall
during which the builder's own CPU advanced by most of it.

Measured: test/run.mjs test/clode-native.test.cjs on darwin-arm64, engine with txiki-memory-global.patch: fail at
load 127 (in the full suite) and 26, pass at 4; the worktree at 06109a5e and 275cd936 passed (2026-12-12).

FIXED 2026-12-12, by a different route: the builder's CPU cannot be the control, because the freeze this guards was a
spawnSync, the builder blocked and IDLE while its child worked. The control is an idle timer in a worker of the test
process over the same window (a worker, since the test thread's own loop blocks in runCpuBounded's ps spawnSync); a
phase is frozen only by the second it stalled beyond that lateness. A third load failure (1203 ms at load 121) came
the same afternoon.

## Extracting the bundle under tjs takes ~200 s on this Mac, against node's seconds (2026-12-08, OPEN, perf)

Measured: test/node-shim-bundle-extract.test.cjs's tjs leg across full suites p72-p88 on the arm64 dev Mac, 186-218 s
when the box was quiet, 254-346 s while another build loaded it (2026-12-08).

Every `clode build` runs this extraction (libexec/extract-claude-js.cjs) under the engine, so ~200 s is what a user
waits through on a fast machine before blobulation starts; on Tiger PPC or a TCG guest it is far longer. The test's
300 s bound now sits within one loaded box of failing (p85 and p87 did). Not the engine change of 7dc9a3e5: the time
is flat across eng10-eng13. NEXT: profile it on the SLOWEST target first (the Tiger PPC VM), not here, and name where
the time goes (zstd decode in JS, the module-table walk, string building) before choosing a lever; the zstd-in-engine
work already queued may be most of it. Do not raise the bound to hide it.

## quaude's rg on Windows: two answers native gives differently, answered, Windows CI to confirm (2026-12-13, OPEN)

Windows CI for ae59ef87 and 2e1b1e3f (rg-differential, after walked paths took Windows' separator: 311 findings to 6):
- `rg needle <pipe` under BUILT NAUDE searched ./ where native searches stdin (-n, -c, --json, "a slow writer"). The
  cause, from the sources: libuv's Windows fstat gives a pipe _S_IFIFO (fs__fstat_handle over uv_guess_handle), but
  node's Stats answer isFIFO() and isSocket() false on Windows whatever the mode (_checkModeProperty). rg-entry.cjs
  implicitPath now reads the mode bits. Under tjs the shim's Stats read the bits already, which is why that route
  was right.
- `rg … | head -1` with more than a pipe holds: native ends 1 there, stderr empty; quaude ended 141 (rg-entry.cjs's
  SIGPIPE stand-in). readerGoneStatus now answers 1 on win32.
Closes when the next Windows rg-differential holds with no findings.

Measured: both, on Windows CI for ae59ef87's rg-differential, native beside quaude in the same run (2026-12-13).

## Bun.secrets on Windows: quaude keeps credentials in the plaintext file where native uses Credential Manager (2026-12-08, OPEN)

Only a win32 carve reaches `Bun.secrets` (2.1.337: 5 get, 5 set, 12 delete). It is native's Windows credential store
(storage kinds `windows-credman` and `windows-credman-with-plaintext-fallback`), chunked into several entries under
one service name. Upstream feature-detects `globalThis.Bun?.secrets` and, finding no get/set/delete, takes the
plaintext credentials file, so quaude on Windows works but stores the OAuth token in `~/.claude/.credentials.json`
where native keeps it in Credential Manager. That diverges from native, and a token written by native to Credential
Manager is invisible to quaude, the same shape as quaude not reading the Keychain on macOS.

TO DO: `Bun.secrets` { get, set, delete } ({ service, name, value }) over Windows Credential Manager
(CredReadW / CredWriteW / CredDeleteW, generic credentials, as Bun does), as an engine binding; refused by name on
other platforms, which never reach it. Recorded as a reviewed win32 carve delta in test/shim-surface/golden.json
(`_carve_deltas`), so a new Windows-only gap still turns the shim-surface guard red.

Measured: scripts/every-carve.mjs 2.1.337 win32-x64, its call sites read in the decoded graph (2026-12-08); not
driven in a turn.

## 252 tests no CI job runs: the suite rows have no engine (2026-12-07, OPEN, release-blocking)

A test skipped in every CI job that runs it has never been judged by CI, and CI's green said nothing about it. The
shape surfaced when inspect.test.cjs's strict gate turned out to have been skipped by a constant for three months
(un-deferred 2026-12-06); measuring the whole class over one run's records found it is mostly not deferrals at all.

The ratchet: test/ci-gates.cjs's checkSkippedEverywhere, run by the gates-ran-in-ci job as the guard
`skipped-everywhere`. Every test that no ci.yml job ran must be skipped, in every job, for a reason matching a class in
test/skip-classes.cjs; each class is `gap` (due 2026-12-31) or `by-design` (due 2027-03-31). A class past its date, or
one that matches nothing, is red, so fixing a gap means deleting its class.

Measured: CI run 47773762552 (the last green run), 4524 tests, 252 skipped in every job that ran them (2026-12-07)

By class (skips, counted per job): no-engine-in-suite 293, windows-unmeasured 44, host-tool-missing-in-suite 35,
no-vendor-checkout-in-suite 22, darwin-only-no-darwin-suite 22, provider-not-native-in-suite 19, skip-without-reason 7,
no-darwin-provider-for-agentic 4, deferred 2, platform-branch-not-reached 1; by design: live-online 14,
heavy-opt-in 14, local-oracle 10, aggregator-only 4.

The fixes, biggest first:
- The test/suite rows take the engine the tjs legs build in the same run (CLODE_TJS), and the source checkout and
  templates the quaude rows read. That alone runs ~200 of the 252.
- zsh on the ubuntu row, ugrep on the windows row, mandoc.
- The full pinned provider of the runner's platform (not the minimised one) where rows run it as rg or native Bun.
- node-shim-oracle-darwin hands node-shim-agentic its darwin carve.
- Darwin-only rows: a job that is darwin runs their files (the suite matrix is ubuntu and windows only, though
  test/ccache-ci.test.cjs's skip text says a macos row runs it).
- test/ccache-ci.test.cjs skips with an empty reason on ubuntu.

## tools-local's native ListAgents answers without naming its session, in one batch of files (2026-12-07, OPEN)

`native answers the Task 5 script as T5_NATIVE records` (test/fidelity/tools-local.test.cjs) failed twice in a row
when run through test/run.mjs with the provider-resolve consumers (test/bun-shim-vm-context-global, provider-platform,
doctor-cli-parity, and every file that calls rgOracle). Native answered ListAgents with the bare "No reachable
agents." instead of "This session is work-NN [ref] ...". Its debug log had "[uds-messaging] Listening" 350-500 ms
before the call, so the socket was up. A same-turn re-drive failed the same way, so it is not a start-up race.
- Passes: the file alone (twice), the file beside test/fidelity/agentic-grep-glob.test.cjs, and full suite p63.
- The bundle (2.1.337) prints the self line only when `de()` has a name as well as a socket
  (`if(!n||i===null)return null`, with `i = dXo(<session>.name)`). What makes the name null here is not measured.
- First seen 2026-11-25 under a loaded full suite. The darwin oracle job runs at --test-concurrency=1.
- Did NOT reproduce from a clean worktree with the same 13 files (2026-12-08 ~00:45Z), so it is not those files.
- Unisolated, and a candidate: native's socket directory is /tmp/cc-socks-<uid> (the debug log's "Listening" line),
  shared by every Claude session this uid runs, real ones included; the test's throwaway HOME does not cover it.

Measured: two failures in that batch, both attempts, then no repro from a clean worktree (2026-12-07)
Next: when it recurs, list /tmp/cc-socks-<uid> in the failure message, and give the driven native its own TMPDIR.

## The pin bump to 2.1.337 (2026-12-06)

Measured: full suites p38 (28 failures) and p40 (18) at the 2.1.337 pin, darwin-arm64, then each failure's file
re-run to green (2026-12-06).

upstream-drift went red daily from at least 2026-12-01; latest and next are 2.1.337. every-carve 2.1.337: all 8
platforms accounted for. What absorbing it took is UPSTREAM_PIN's 2.1.337 entry. Found on the way, each with the
gate that now catches its class:
1. **Bun-ness is read at run time.** 2.1.337's `Xh(){return process.versions?.bun!==void 0}` gates Workflow (and
   bun:jsc's noInline on its path); the node-shim had no `process.versions.bun`, so Workflow was "disabled for this
   session" under quaude. bun-shim sets it to Bun.version; process-versions-accounted reads every
   `process.versions.<x>` in the carve.
2. **A provided Bun member with a missing sub.** Bun.hash had no xxHash32/64 (the file index failed every build:
   "[FileIndex] getPathsForSuggestions failed: not a function", so @-mention suggestions never built) and Bun.stdin
   no text()/stream(). bun-submembers-accounted reads every `Bun.<member>.<sub>`; Bun.unsafe.setJITPolicy is
   accepted (called through `?.()`).
3. **Async fs errors had no errno, syscall or path** (the old DIFF-ASYNC-ERRORS, 414 tolerated fields): node's
   shape now, the cause deleted. The linux pairs were dropped with it, unmeasured: the fix is portable, and CI's
   linux node-shim-oracle judges it.
4. **fs.futimesSync and fs/promises.chown** were absent and are called (futimesSync inside a catch that rethrows
   what it does not expect). futime is a new engine primitive (txiki-sync-utime.patch, engine-api-floor).
5. **The fs.watch tripwire read a refactor as a lost reach**: five callers now go through one wrapper module
   (r1e). The scan follows one wrapper hop; baseline 7, the same six users plus the wrapper.

What the push's CI said, and the classes behind it (CI 47721051216, 2026-12-06; every item re-measured on linux in
CI's own image, node:24.22.3-alpine, on ultimate-hat's docker, with CI's tjs-linux-x64-musl engine):
6. **Gates that skip locally passed a pin bump.** guard-subcommands-gate and guard-option-table-gate read the
   pinned carve from ~/.cache/clode only, so they skipped in every local suite; 2.1.337 added seven subcommands and
   three value options, and CI's node-shim-oracle (which seeds that cache) was the first to run them. Both tables
   are updated, and the gate now falls back to the run's own staged pinned provider (version read from the carve's
   banner), so it runs wherever the suite does.
7. **A stub accepted by name hides every new call site.** Bun.file was a throwing stub on a blanket
   ACCEPTED_STUBBED_BUN Set, and 2.1.337 reads it at four sites: Linux IDE detection (once statfs('/proc') answered,
   "IDE process detection failed: Bun.file not yet implemented" on every Linux turn, caught by linux-x64-pty's
   debug-log gate), the Windows sandbox, a frame reader, and the bg pty host's stderr. Bun.file is implemented
   (test/bun-file.test.cjs: native's rows under node and tjs). The Set is now a table of each stub's call-site
   count and cost, and --strict fails when a count moves; four stale names left it.
8. **Argument checks were per function, so most were missing.** One linux cell (`fs/promises.readdir()` answered
   ENOENT) led to a probe of every path-taking fs function: 41 forms of node's 49 answered otherwise, five sync
   forms acted on a file named "undefined" in the cwd, and writeFileSync(p, 42) wrote 42 zero bytes. One table in
   modules/fs.cjs now checks path and data arguments as node does (test/node-shim-fs-path-args.test.cjs, node vs
   tjs over the whole table), and util.formatWithOptions checks its options. DIFF-ARG-VALIDATION is gone.
9. **statfs answered a plain Object** (DIFF-STATFS-CLASS, gone): now a StatFs. **/dev/fd** was classified 'same'
   from one darwin measurement; it is the reader's own fds ('own'), as linux showed. **execFileSync** is called
   by darwin's carve only (UNCOVERED, only: darwin). known-divergences.json is frozen on both platforms at 2.1.337.
10. **Linux was left to CI.** scripts/linux-oracle.sh runs CI's node-shim-oracle file set (read from ci.yml's own
   FILES lines) in CI's image with a CI run's musl engine on ultimate-hat's docker, `--dump` for the linux freeze.
   Measured: 523 pass, 0 fail, engine of CI run 47742324164 (2026-12-06). Run it before pushing shim or pin work.
11. **A skip was red only in CI.** CI 47742324164's gates-ran-in-ci was DARK on two keychain rows that skipped in
   node-shim-oracle-darwin as "not a darwin carve", on the darwin carve 4ad367c7 had patched: the harness's own
   reading of the selection still required 2.1.332's override. Here they had passed, because a bare `node --test`
   resolves ~/.local/bin/claude (2.1.332) and the full suite counts a skip without judging it. Fixed as classes: the
   harness reads the selection through one helper held to the extractor's rewrite of every darwin shape, and its skip
   asserts its own reason; scripts/judge-gates.cjs runs the aggregator's checkRan for one job on local records,
   which scripts/darwin-oracle.sh (new: that job's file set, pinned minimised provider, CI's engine) and
   linux-oracle.sh both end with. Validated on CI's own records: the same two DARK rows. Running it found the
   same class twice more: test/zlib-axios-oracle.test.cjs looked for axios only in test/node_modules, so every
   full suite skipped it unjudged (it now resolves the harness run.mjs installs), and the script itself had skipped
   the job's harness preflight.

Measured: scripts/darwin-oracle.sh, engine of CI run 47742324164: 498 pass, 0 fail, 3 skipped, no DARK (2026-12-07)

LEFT:
- `zlib.zstdDecompress` (shim-surface layer 2): only `mcp serve`'s zstd-packed POST bodies call it. With the
  in-engine zstd decoder (latent-capabilities sequence), not before.
- Glob's pruning globs (ufs) through a real Glob turn under quaude: not yet driven.
- Bun.serve and Bun.listen SERVE (2026-12-07), over node:net/http on both runtimes: the engine binds an IP literal
  synchronously (txiki-direct-sockets-sync-bind.patch), node-shim's net.Server and http.Server bind through node's
  own `_listen2`, and test/bun-serve-listen.test.cjs holds naude and quaude to native Bun's rows. tls, websocket,
  unix and a host name are refused by name. Driving it found three engine fetch bugs, each fixed with a raw-server
  test (test/engine-fetch-request-line.test.cjs): `GET //` for a root URL, a Host without its port, and a response
  header lost when its name is a prefix of one lws knows (lws-custom-header-prefix.patch). LEFT: a JS tool-plugin's
  `$.tool.register` end to end still stops at vm.SourceTextModule (below), and the sandbox, which starts the
  agent-proxy, is refused; the model gateway with operator TLS is refused by name.
- `[Bootstrap] fetch failed` and `Failed to fetch org fast mode status` (401 from the mock) are a race on either
  runtime: native, naude and quaude all log them once the turn outlives the fetch (measured 2026-12-06, the same
  Workflow turn on all three), and under the full suite's load a short naude reference exited first (p41: the
  PONG and subagent differentials; green twice alone). KNOWN in test/debug-log-gate.cjs until the mocks answer
  both endpoints as the real API does, which retires it.

## External commands: which fall back and which are fatal when missing (or too old)

quaude and clode lean on host commands (ugrep, bfs, bash/zsh, git, `security`, zstd, and what the model itself
reaches for: curl, jq, ...), and today a missing one does whatever the code happened to do: fall back, refuse
with a message, or break silently. Decide it ONCE, per command, in one table: what it is used for, what a missing
one costs, and the verdict with its reason. The rule: FALL BACK when a system tool can answer correctly, even if
slower or with less fidelity; FATAL (refused, saying what to install) only when a wrong answer is worse than none.
Two failure kinds, both in the table: MISSING, and PRESENT BUT TOO OLD (Tiger's curl/OpenSSL 0.9.7 cannot speak
modern TLS; Tiger's `security` lacks -w/-U/-X and delete-generic-password).
Cases seen on Tiger 2026-11-27:
1. `grep`: upstream's shell setup shadows grep with a function that calls the embedded search (quaude: the host's
   ugrep). With no ugrep every model `grep` failed "clode: grep needs 'ugrep'" where Tiger's own grep would answer
   (seen again on NetBSD 2026-12-06). FIXED: fall back. With no ugrep (no bfs, for `find`) the shadow runs the system
   command of the same name with the model's own arguments and none of upstream's applet flags
   (libexec/bun-shim.cjs buildShadow; test/e2e-argv0_shadow.test.cjs). quaude's `rg` still refuses without ugrep.
2. `security`: too old, so the keychain can never work. FIXED: fall back. The prelude asks the tool for the usage of
   every verb upstream runs (one `security -i`, `-h` only) and, when a verb or option upstream passes is missing,
   upstream's darwin store selection takes its plaintext store, ~/.claude/.credentials.json 0600, as on Linux
   (libexec/extract-claude-js.cjs KEYCHAIN_PRELUDE + patchKeychainCapability; test/keychain-capability.test.cjs,
   whose guard requires every `security` verb and option in the carve to be probed).
3. curl: /doctor's model checked for updates with the host curl and got `tlsv1 alert protocol version`, while
   quaude's own update check (engine TLS) works; the model cannot know that.
4. jq: absent; the model used perl instead (fine, but the table should say so).
The "check all external tools" subcommand the user asked for (for clode, quaude, or both) reports this same table,
so the two share ONE source.

Measured: each of the four cases above, in quaude-2.1.332 on the Intel Tiger VM (2026-11-27).

## Build process: three fixes from the 2026-11-27 review

The review is docs/superpowers/findings/2026-11-27-build-process-review.md (untracked). Queued after the
remaining dedup clusters, before zstd-in-engine:
1. **Reproducible output.** `builtAt: new Date().toISOString()` (libexec/quaude-blobulate.js) is the only
   byte difference between two builds of `clode-native` from one commit, and it reaches every user's quaude.
   Take it from SOURCE_DATE_EPOCH / the commit time, and widen repro.yml past the engine (2 of 44 legs today)
   to cover `clode-native`.
2. **docs/build.md names every network fetch, and `--plan` fetches nothing.** The page says esbuild is the only
   fetch; the review saw six (prebuilt engine even under `--plan`, txiki clone + submodules, 12 npm tarballs,
   simde by an unverified movable tag at cmake configure, `npm ci` for esbuild, a silent `npm ci` into
   ~/.local/share/clode during blobulate).
3. **CI builds through `./build.sh`.** Every CI call uses `--only`, and release.yml assembles the builder by
   calling build-clode-main.mjs and `stage0.mjs bootstrap` directly, so the front door humans use is untested
   and the two recipes differ.
Also seen, not yet queued: no up-to-date check (a no-op rebuild takes 19s, 54 patches reapplied); any untracked
txiki-/quickjs-ng-/lws- patch in spike/quickjs/patches is applied silently; the engine recipe hash covers all
of build-tjs.cjs and platform-tag.cjs, so unrelated edits invalidate all 42 CI engine caches.

Measured: three builds of 25b1727f in scratch clones; the `clode-native` byte diff is only `builtAt` and its
sha; cold build 2m20s, no-op rebuild 19s (2026-11-27).

## Tiger's Terminal.app blinks on 256-color text (2026-11-27) -- FIXED 2026-11-28

On the Intel Tiger VM the theme picker blinked continuously. quaude was idle (CPU time frozen) while
Terminal.app was busy. The picker's bytes are identical to native 2.1.332's, including 33 `ESC[38;5;N m`
256-color codes that upstream emits even with FORCE_COLOR=1 (NO_COLOR=1 leaves 14). Tiger's Terminal.app
predates 256-color support and parses `38;5;174` as three attributes: 38, **5 (blink)**, 174; upstream closes
colors with 39/49/22, never 25 or 0, so the blink stays on for everything drawn afterwards, and an
"(ANSI colors only)" theme does not help.

Measured: the user ran `printf '\033[38;5;174mhello\033[0m\n'` in Tiger's Terminal.app and it blinked (2026-11-27)

FIXED, as a written-reason divergence from upstream: when the terminal lacks 256 colors, node-shim's
tty.WriteStream rewrites 256-color and 24-bit SGR (either spelling) to the 16 on output, and drops
underline color. Which of the 16 is upstream's own choice: the conversion its colour library (2.1.332's
chunk-3d163xan.js, `function R`) makes at level 1, so 174 is red, and the diff's dark green/red backgrounds
go black (the "(ANSI colors only)" themes are upstream's answer for diffs on 16 colours).
libexec/node-shim/internal/term-colors.cjs decides (upstream's supports-color level, except that
TERM_PROGRAM=Apple_Terminal alone no longer counts as 256 colors, since Tiger's Terminal sets it too) and says why; libexec/unicode-text.cjs's SGR-16 rewrites, holding a sequence a write cuts off. A
256-color terminal never loads the rewriter. Not yet driven on Tiger itself: the next Tiger session
should see the picker steady.

Measured: test/term-colors.test.cjs and the two "theme picker" tests in test/quaude-build.test.cjs: a built
quaude under TERM=xterm-color draws native's picker with zero 38;5/48;5/38;2/48;2 codes, and under
TERM=xterm-256color byte-identical to native; the quaude built before the fix fails the first (2026-11-28)

## Tiger: the trust dialog's selection reads inverted; underlines and dashes (2026-12-06, OPEN)

Measured: the trust dialog's raw pty bytes, quaude from main against native 2.1.337, under Tiger's TERM and
TERM_PROGRAM on darwin-arm64 (2026-12-06); not yet on Tiger's own Terminal.app, which the check below asks for.

The user, on Tiger after the 16-colour fix: "I thought I was selecting yes trust the folder, but I was selecting
no"; "lot of things are underlined or dashed lines". Measured HERE (2026-12-06), a quaude built from main and
native 2.1.337 under Tiger's environment (TERM=xterm-color, TERM_PROGRAM=Apple_Terminal, a pty, raw bytes):
1. **The dialog is native's.** Both list "No, exit" FIRST with the cursor on it, and both draw the selected row in
   one colour and the other in the default: native `38;5;153` (light blue), quaude `97` (bright white, upstream's
   own level-1 conversion of 153). Hypothesis: Tiger's default profile is black on WHITE, so the selected row is
   white on white, unreadable, and the visible "Yes, I trust this folder" reads as the selected one. The colours
   are the dark theme's: "Auto (match terminal)" asks the background with OSC 11 (`ESC]11;?`), which Tiger's
   Terminal very likely never answers.
2. **The dashed lines are upstream's.** The theme picker's diff preview is framed in `╌` (U+254C) rules on both.
3. **No underline code is drawn** on either screen (no `4m`, no `4:Nm`, no `58`). Candidates: `2m` (faint), drawn
   twice; the OSC 8 link "Security guide"; the DCS `tmux;` passthrough and OSC 11/7501 queries, if Tiger prints
   what it does not parse.
NEXT TIGER SESSION, in its Terminal.app: the profile's background colour; then
`printf '\033[97mWHITE\033[0m \033[2mFAINT\033[0m \033]8;;http://x\007LINK\033]8;;\007 \033]11;?\007END\n'`
and say what each word looks like. If 1 holds, choose between: the Light theme by hand (upstream's answer), or
Auto defaulting to light when OSC 11 goes unanswered on a pre-256-colour Terminal.app (a divergence, needing its
written reason).

## Four ratchets CI taught on 2026-11-27 and 2026-11-28

1. **A test that deletes PATH is not testing "nothing installed".** With PATH unset, libuv (so node's
   spawn) and `libexec/path-lookup.cjs` both search `/usr/bin:/bin`; an ubuntu runner has ugrep there,
   so `rg-inventory-gate` went red only on CI (fixed in 2739c072 by making PATH one empty directory).
   The class: a guard that refuses a test env built by FILTERING PATH OUT with no replacement PATH, in
   the shape of suite-home-hermetic's "env built from nothing with no HOME". Control: the old
   rg-inventory-gate filter.
2. **The midnightbsd leg depends on one mirror being up.** midnightbsd.org was down for hours, and the
   guest's `mport install` (expat, gmake, c-ares, ...) died with "Connection reset by peer", failing
   the leg on every push with no code at fault. Cache the guest's packages keyed by the leg's package
   list and OS version, so an outage costs nothing once the cache is warm; and say "upstream mirror
   unreachable" in the job, distinctly from a build failure. Check the other qemu legs for the same
   single-mirror dependency while there.
3. **One dropped artifact upload reads as seven unrelated reds.** On 55753da4 the musl leg's
   `upload-artifact` of its tjs died with "Failed to CreateArtifact: Unable to make request:
   ECONNRESET"; downstream, fast-smoke said "Artifact not found", three oracle jobs and linux-x64-pty
   said cells-ran-in-ci-job VIOLATION, and gates-ran-in-ci found 195 gaps, none naming the upload.
   Retry the upload once in the producer, and have a consumer whose input artifact is missing say
   "producer <job> did not upload <name>" before any cell or gate verdict.
4. **A test that runs the build provider as native fails wherever the provider is minimised.** The theme-picker
   tests (55753da4) spawned `providerBin()` as native; linux-x64-pty's is stage-provider's carve and never execs
   ("provider-min: Permission denied"). Fixed in bcbc6014 for those two. The class: a guard that refuses a test
   spawning `providerBin()`/`CLODE_PROVIDER_BIN` as a program unless it goes through one shared "native that runs
   here at quaude's version" helper (today interactive-render-diff and quaude-build each have their own).

Measured: the rg-inventory-gate failure on CI ubuntu-latest for 1d4c3c98, and midnightbsd.org timing out
(homepage and FTP tree) for the whole of 2026-11-27 while the leg failed in `mport install` (2026-11-27);
the ECONNRESET in run 46153156046's musl leg at 14:10:21Z and the seven failed jobs after it, and that run's
re-run failing linux-x64-pty on provider-min (2026-11-28).

## Tiger, first run from the released asset: three walls before quaude exists (2026-11-26)

Driven over ssh on the user's Intel Tiger VM (Mac OS X 10.4.11, Darwin 8.11.1 i386, Virtual Intel Mac, 4 CPUs,
clean HOME), from the v0.20261125.1 `clode-...-macos` asset, in a throwaway HOME. In order:

1. **The universal asset does not start on a 64-bit Intel Mac running 10.4 (or 10.5, unmeasured).** The kernel
   picks the x86_64 slice, linked for 10.6 (`LC_DYLD_INFO_ONLY`), and Tiger's dyld refuses it before any of our
   code runs: `dyld: unknown required load command 0x80000022`, rc 133. The i386 slice is correct (10.4 floor, no
   new load commands): with the x86_64 entry dropped from the fat header and every byte left in place (the blob
   is located by absolute file offset, so `lipo -thin` breaks it), Tiger runs `clode --version` in 2 s. Real Core
   2 Macs that shipped with Tiger are 64-bit, so this is every Intel Tiger and Leopard Mac but the first Core Duos.
   TO DO: choose between an x86_64 slice that loads on 10.4 (a 10.4 floor link, if Tiger's 64-bit libSystem is
   enough) and keeping 10.4/10.5 Intel off x86_64 some other way; whichever it is, a gate that reads every
   slice's load commands against the asset's stated floor.
2. **Tiger has no SHA-256 tool, so `clode fetch claude` refused to download.** None of host-provision's list
   existed or worked: no sha256sum/shasum, `cksum` has no `-a`, openssl 0.9.7 has no `-sha256`, perl 5.8.6 has no
   Digest::SHA, python 2.3 has no hashlib. FIXED with no engine patch: the engine already shipped txiki's
   `tjs:hashing` (mbedtls), unused. clode-net.cjs's sha256Of now streams the file into it under tjs (node:crypto
   under node), node:crypto's createHash/createHmac in the shim use it for every algorithm, and the host sha256
   tool list (CLODE_SHA256 in the JS, certutil included) and the shim's pure-JS SHA-256 are gone. Not yet run on
   Tiger: needs the next darwin-x86 build.
3. **`clode build` stops at "codesign of the embedded template failed:" (empty reason).** Tiger has no codesign
   and needs none; codesignAdHoc already treats an absent codesign as success, keyed on `error.code === 'ENOENT'`.
   It never saw one: the engine's pre-10.5 fork/exec `__tjs_spawn_sync` reported a failed execve as a child that
   exited 127. FIXED in txiki-spawn-sync-fork-errno.patch (the child writes its errno down a close-on-exec pipe),
   with test/spawn-sync-fork-errno.test.cjs as the source guard. Not yet run on Tiger: needs a darwin-x86 engine
   built from it (pack.yml, only=darwin-x86).

The class behind 3: code compiled only into no-exec legs (darwin-x86 and darwin-ppc never execute in CI) is never
run by anything. The Tiger VMs are now the oracle for it. TO DO: a scripted Tiger smoke (engine spawn, ENOENT,
tjs:hashing, `clode --version`) the user's VMs can run on demand.

Also from this session, user's idea: a subcommand that checks every external tool and reports what is missing,
for clode (tar, codesign or none, lipo) and for quaude (security, a shell by name, git, rg, and the rest).

Measured: each wall above, on the Intel Tiger VM (2026-11-26). Not measured: the PowerPC Tiger VM (no ssh forward
from Ptolemy yet), and whether a quaude built there keeps a login. The lead for "login wouldn't stick": upstream
gives every `security` call a 2000 ms timeout and treats a timed-out keychain write as transient, which SKIPS the
.credentials.json fallback. On this VM a bare `security` call takes 90 to 650 ms and Tiger's `security` rejects
-w, -X and -U with a clean rc 2, which does fall back.

## string-width 9 does not load under tjs: the engine rejects one of its v-flag regexes (2026-11-26)

Renovate PR #82 moves deps/claude's string-width to 9.0.0, which writes its tables as v-flag regexes: class-set
subtraction (`[\p{Format}--[...]]`, `[\p{Emoji_Presentation}--[\u{10000}-\u{10FFFF}]]`), nested classes and the
property of strings `\p{RGI_Emoji}`. Under tjs, loading it throws `SyntaxError: invalid class range`
(test/node-shim-vflag-regex.test.cjs, test/node-shim-esm.test.cjs); host node loads it. The bump was reverted, so
deps/claude stays at 8.3.0 until the engine compiles these. Not a hold: the bundle can take the same syntax any day.

Measured: the full suite with string-width 9.0.0 installed, two failures, both this error (2026-11-26); again
2026-12-12, and #82 dropped from the batch again. REDUCED 2026-12-12: not one regex but the whole `v` mode.
libregexp keeps `is_unicode` false under `v` (its "is_unicode ^ unicode_sets" invariant), so `\u{61}` is read as
Annex B `u{61}` and `[\u{61}-z]` becomes the backwards range `}-z`: "invalid class range". `[a-\u{7A}]` compiles
and matches the wrong set. The same root is the `\p` item under "found building the corpus" below. TO DO: v mode
in the engine (unicode semantics, set operations, nested classes, \q{}, properties of strings), then re-apply #82.
ENGINE PART DONE 2026-12-12: spike/quickjs/patches/quickjs-ng-regexp-v-flag.patch (Bellard's v support ported);
test/engine-regexp-v-flag.test.cjs holds it to node. string-width 9.0.0 loads under the loader on that engine and
gave node's widths for 18 probe strings (emoji, ZWJ, keycap, flag, tag, VS15, CJK, Hangul, marks). Still to do:
re-apply #82, and retire loader.cjs's fixVFlagPropertyEscapes v→u downgrade, whose premise this patch removes.

## node constructors the shim lacks entirely: 23 of the 63 node lets an ES5 subclass call (2026-11-25)

test/node-shim-callable.test.cjs asks host node which constructors an ES5 subclass may `.call(this)` (61, over every
module the shim provides; 63 on node 26, which added sqlite's Database and Statement as aliases the shim now
exports too) and holds the shim to it. The 40 the shim HAS now all accept the call and initialize the
caller's object (libexec/node-shim/internal/callable.cjs; they used to throw "class constructors must be invoked with
'new'", which failed every Remote Control session create on a real Linux box). The other 23 are not refused but
ABSENT, which is a different gap and is recorded exactly in that test's ABSENT list: assert.Assert,
child_process.ChildProcess, the crypto classes (Certificate, Cipheriv, Decipheriv, DiffieHellman, DiffieHellmanGroup,
ECDH, Hash, Hmac, Sign, Verify), fs.WriteStream, http.OutgoingMessage, https.Server, module and module.Module,
sqlite.Session, stream Readable.ReadableState and Writable.WritableState, url.URLPattern, zlib.BrotliCompress and
BrotliDecompress.

Measured: test/node-shim-callable.test.cjs, whose fixture run under the shim reports `absent` as exactly those 23
(2026-11-25). TO DO: for each, find whether the pinned bundle reaches it (the shim-surface
map answers that), and provide it or refuse it by name; a reached absent constructor is a wall.

## 2.1.332 reaches for two node APIs the shim lacks: `fs/promises.glob` and `dns/promises.Resolver` (2026-11-25)

Found by the shim-surface map once it enumerated subpath modules (test/shim-surface/collect.cjs reads loader.cjs's
KNOWN list; before 2026-11-25 no `x/y` module was measured at all). Both are in test/shim-surface/golden.json with a note.

- `fs/promises.glob`: the SDK agent toolset's glob tool (chunk-e92g7wvg, betaAgentToolset) binds `Kt=w.glob` from
  `import*as w from"fs/promises"` and runs `for await (const a of Kt(pattern, {cwd, withFileTypes:true, exclude}))`.
  Under quaude `Kt` is undefined, so that tool's every call fails "not a function". Reached only through the agent
  toolset (an SDK AgentToolContext), not the CLI's own Glob tool. TO DO: node's fs.promises.glob (an async
  iterator; withFileTypes gives Dirents with parentPath; exclude takes a Dirent) over the shim's own walk, held to
  host node by a differential, or refused by name. Until then, a quaude agent-toolset glob is a wall.
- `dns/promises.Resolver`: the Datadog sender's offline check (chunk-8hn4ym54) does
  `new Resolver({timeout:1000,tries:1}).resolve4(host)` inside try/catch and reads only `code==="ENOTFOUND"` as
  offline. Absent, the constructor throws, the code is not ENOTFOUND, and the check reads ONLINE: telemetry is tried
  as on a connected box (what native does online). Harmless until a box is offline. TO DO: a Resolver over the shim's
  dns.lookup (resolve4 as node's: ENOTFOUND, ETIMEOUT), or leave it and say so.

Measured: test/shim-surface.test.cjs against the 2.1.332 darwin-arm64 carve, and both call sites read in its decoded graph (2026-11-25); neither path was driven in a turn

## Under heavy CPU load quaude's startup still holds its loop past axios's 5 s timers; naude's does not (2026-11-24)

The full suite red `test/fidelity/slash-command-diff` and `agentic-sandbox-fail-closed` with quaude-only `[Bootstrap]
fetch failed: AxiosError: timeout of 5000ms exceeded`, `Failed to fetch org fast mode status ... timeout of 10000ms
exceeded` and `Failed to fetch MCP registry: canceled`. Reproduced alone with `-p /status` beside N `yes` processes
(8 cores): a probe timing every https request and the loop's lag showed the requests' TLS connects arriving 10-37 s
after request() while the loop did not turn for 15-20 s at a stretch, inside ONE microtask drain (`sample`: uv__run_timers
-> tjs__drain_microtasks -> async function resumes). The dominant cost in it was the engine's env read: tjs.env answers
an unset name by throwing and catching an Error (backtrace built), 18-23 us a read against node's 0.35 us, and 2.1.330
reads unset knobs everywhere (a stretch node runs in 3 ms took quaude 3.9 s). FIXED for that cause by
txiki-getenv-global.patch + node-shim's process.env (test/node-shim-env-read-cost.test.cjs, a same-process cost ratio).
After it, at 16 `yes`, the longest post-boot stall fell from 3.3-19.9 s (2 of 3 runs timed out) to 1.0-1.4 s (none of 3); at 32 `yes` from 15.8-20.8 s to
4.0-5.6 s, and 2 of 3 such runs still timed out (naude at 32: longest stall 1.3 s, no timeouts).

What remains is interpreter cost, not one pathology: naude runs the same post-boot stretches 10-20x faster, so at
enough oversubscription quaude's longest synchronous stretch outlasts a 5 s wall-clock budget that naude's does not.
Measured hot spots left (sample, 32 `yes`, the patched engine): parsing/compiling the carve's 3,574 modules
(resolve_scope_var, resolve_variables and the parser lead the boot profile now), libc getenv's linear scan
(__findenv_locked, ~18% of one post-boot slice), and regexp backtracking. The fourth, QuickJS's QUADRATIC module
resolution (js_find_loaded_module walked ctx->loaded_modules for every import), is FIXED by
quickjs-ng-module-name-index.patch, a name index beside the list (test/engine-module-index.test.cjs, a 4N/N
growth-ratio gate): a no-load -p /status boot went from 11.8-12.6 s to 8.3-9.3 s user CPU, the resolver from 2,699
1-ms samples to 7. At 32 `yes` its user CPU went from 13.2-13.6 s to 9.1-11.1 s (3 runs each), but neither engine
timed out in those 6 runs (a different scratch harness from the 2-of-3 runs above: no request/loop-lag probe), so
whether it removes the timeouts is unmeasured.

Also measured, not changed: node-shim's fs.promises forms that run on the sync core (stat, lstat, readdir, mkdir,
access, realpath, ...) settle in the SAME macrotask, where node's settle on a later loop turn; deferring them to a
setImmediate did not on its own remove the timeouts (1 of 3 runs at 32 `yes` still failed), so it was not kept.

The Datadog half of the original finding (`Failed to flush logs to Datadog: AxiosError: timeout of 5000ms exceeded`
on every turn longer than ~15 s, with no load) was a different, deterministic cause, now closed: the engine's TLS
write took one ~16 KiB record and dropped the rest, so every https POST body of 16 KiB or more never arrived
(txiki-tls-write-all.patch; test/node-shim-https-write-sizes.test.cjs). Its KNOWN entry is gone from
test/debug-log-gate.cjs.

Measured: scratch `-p /status` turns of the 2.1.330 carve under 8, 16 and 32 `yes` with a request/loop-lag probe and
`sample`, quaude before and after, naude alongside; the -p `sleep 20` Bash turn for the Datadog flush (2026-11-24)

Seen again (2026-12-13, suite p143): the interactive Phase A turn of test/fidelity/tools-local.test.cjs did not
reach its answer within its 240 s bound (`unsettled send`) at load averages 54-61, driven from outside the suite (a
qemu VM at a full core, Spotlight and XProtect); the other quaude modes in that file took 24-32 s, and the file
passed again alone at load 15. test/tool-driver.cjs now names the host's load in that refusal, so the next one says
whether the box was starved.

Unmeasured. Whether native's Datadog flush is ever attempted on the same turn (naude's never was: no https.request
to the intake in its probe log, where quaude made two); the full suite's actual load level relative to these `yes`
counts; how much of the remaining gap the module-resolution and getenv-scan hot spots account for after boot.

## The bundle's first-run config race logs `Failed to save config with lock: ... ENOENT` on either runtime (2026-11-23)

On a session's first start in a fresh home, 2.1.330 sometimes logs `[ERROR] Failed to save config with lock: Error:
ENOENT: no such file or directory, lstat '<home>/.claude.json'` before it creates the file, then carries on. It is the
bundle's, not the shim's: a -p turn of the carve under naude logged it in one fresh home and not in the next, and
under quaude likewise, so a differential read of quaude against naude (scripts/apicheck.mjs Axis 4) saw it on one side
only and failed for the order of a race. test/debug-log-gate.cjs KNOWN names it, so the gate does not flake on it;
the gate's tool drivers and pty sessions give each side its own fresh home, where either side may log it.

Measured: scripts/apicheck.mjs Axis 4 (quaude only, twice) and a scratch -p turn of the carve per runtime, each in its own fresh home (naude logged it) (2026-11-23)

Unmeasured. Whether native logs it as often (its single-binary start is faster, which may narrow the race), and what
the bundle races against (a second writer of .claude.json during startup).
## Options census: what "honoured or refused by name" (2026-11-23) refuses, exempts, and left open

Every key node or native Bun reads from an options object at a shim entry point is now honoured (a behavioural row,
compared with host node or with native Bun's recorded answer) or refused by name (`ERR_SHIM_UNSUPPORTED_OPTION` /
`ERR_SHIM_HTTP_UNSUPPORTED_OPTION` / `ERR_CLODE_UNSUPPORTED_OPTION`, thrown before anything is started, opened, created
or sent), or is on the short exempt list below. The ratchet is `test/options-census.test.cjs` (guards
`options-census-node` and `options-census-bun`); the tables are `libexec/node-shim/internal/options.cjs` and
`libexec/bun-shim.cjs` BUN_OPTION_TABLES. "Default?" says whether the bundle reaches the refusal with default settings
(read from the 2.1.330 carve).

**Refused (node-shim)** — none reached by default:
- child_process.spawn `serialization`: no IPC channel (stdio 'ipc' is refused already). Only Bun's own cluster code.
- spawnSync / execFileSync / execSync `detached`, `uid`, `gid`: the synchronous spawner starts no session and changes
  no ids. (The bundle's `detached:!0` sites are all async spawn, which honours them.)
- http.request / https.request socket-level keys: `createConnection`, `socketPath` (both refused before; `ws` and the
  bundle's unix-socket health probe hit them, unchanged), `localAddress`, `localPort`, `hints`, `blockList`, `fd`,
  `handle`, `onread`, `manualStart`, `pauseOnCreate`, `readable`, `allowHalfOpen`, `objectMode`,
  `readableObjectMode`, `writableObjectMode`, `typeOfService`, `keepAlive`, `keepAliveInitialDelay`, `noDelay`,
  `highWaterMark`, `insecureHTTPParser` (axios passes `false`, which asks for nothing), `joinDuplicateHeaders`,
  `maxHeaderSize`, `uniqueHeaders`, `setDefaultHeaders`, `httpValidation`; https adds `socket`.
- http.Agent / https.Agent: the same socket keys, plus an agent-wide `host`, `port`, `signal`, `noDelay`;
  https.Agent `maxCachedSessions`, `highWaterMark`, `path`, `socket`. (The bundle's agents pass keepAlive/maxSockets,
  exempt below, and `lookup` and `timeout`, honoured: its own keep-alive agent passes `timeout: 5000` and clears it in
  an overridden createConnection, so in node, and now here, its requests get no socket timeout. Refusing `timeout`
  at first silenced every `-p` turn: the throw was swallowed and the turn printed nothing.)
- fs.readFileSync / fs.promises.readFile `buffer`; fs.createReadStream / createWriteStream `fd`, `fs`,
  `windowsHandle`; fs.cp `mode: COPYFILE_FICLONE_FORCE` (a clone cannot be forced).
- zlib `dictionary`, `info`, `memLevel`, `strategy`, `windowBits` (each but its default), `rejectGarbageAfterEnd`.

**Refused (bun-shim)** — none reached by default:
- fetch `unix` (ANTHROPIC_UNIX_SOCKET, or the credentialed unix-socket proxy), `maxRedirects`, `session`, `protocol`,
  `verbose: true`; `compress: true` with a stream body; `decompress: false` when the server encodes anyway (the engine's
  fetch decodes every encoded body; the bundle pairs it with `accept-encoding: identity`, which this honours).
- Bun.spawn `ipc`, `onDisconnect`, `terminal` (the bg-session PTY path; Bun.Terminal was already absent), `maxBuffer`,
  `lazy: true`, `cgroup` (linux, only with a configured cgroup layout), a stdio array longer than 3, a Bun.file stdio
  target (Bun.file itself is absent).
- Bun.spawnSync `detached`, `uid`, `gid`, `signal`, `terminal`, `onDisconnect`, `maxBuffer`, `cgroup`; a Blob or
  Response as stdin.
- fetch / WebSocket `proxy` with an `https://` proxy URL (TLS to the proxy itself), from the option or from the
  environment: the engine speaks plain HTTP to a proxy. Native Bun does TLS to it. Everything else about `proxy` is
  HONOURED since 2026-11-23: see "fetch and WebSocket `proxy`: honoured as native Bun honours it" below.

**Exempt** (neither honoured nor refused: refusing would break a default path and honouring is not cheap):

- **node-shim http has no connection pool.** http.Agent / https.Agent `keepAlive`, `keepAliveMsecs`, `maxSockets`,
  `maxFreeSockets`, `maxTotalSockets`, `scheduling`, `agentKeepAliveTimeoutBuffer`: every request is its own
  connection (`Connection: close`). The bundle's agents are built with `keepAlive: true, maxSockets: 50/1` by default.
  Bun's fetch `keepalive: true` (its default) is the same gap on the fetch side.
- **fs.watch is a never-firing stub.** fs.watch `encoding`, `ignore`, `maxQueue`, `overflow`, `persistent`,
  `recursive`, `signal`, `throwIfNoEntry`: the whole function is a stub (test/fidelity RECIPE C7); chokidar watches
  settings and keybindings through it by default, so refusing its options would make those watchers throw.
- **node-shim fs's `flush` does not fsync.** fs.writeFile* / createWriteStream `flush`: the bytes are written but not
  flushed. fsyncSync is real since txiki-sync-fd-ops.patch (2026-12-08); `flush` is not wired to it yet. The bundle
  writes with `flush: true` at 17 sites.
- **WebSocket perMessageDeflate is never offered.** Bun's WebSocket `perMessageDeflate`: an offer a server may decline;
  neither the engine's WebSocket nor this shim offers it, and the connection works uncompressed.

**Divergences the census found that are not options:**
- node-shim fs: read-and-append opens (`a+`, `ax+`, `as+`, O_RDWR|O_APPEND) are honoured by PAIRING: the engine's
  synchronous open has no such mode, so the caller's fd is a write-only O_APPEND open (atomic appends, as node's) and
  reads go through a second, read-only descriptor at the position node's single fd would have. Two descriptors where
  node has one (an fd count, and `fs.readSync(fd)` after the file is replaced reads the old inode only while the
  pair's read side is open). The bundle takes this by default (its session transcript, `appendOwedEntryAtExit` /
  `reAppendSessionMetadata`): the first version of the census REFUSED it, and every `-p` turn's read failed. An `a+`
  base in mod_fs_sync.c's open, advertised in `__tjs_fs_sync.openFlags`, would retire the pairing.
- Bun's fetch `timeout` is a switch (measured: a number, even 1, does not cut off a 2.5 s answer; `false` turns Bun's
  idle timeout off). The engine's fetch has **no idle timeout**, which is what `false` asks for; Bun's default one, which
  a number keeps, is not reproduced, so a stalled body waits forever where native gives up.
- The engine's fetch Response has no `redirected` (native: true after a followed redirect).
- node 24's fs.cpSync answers `dereference: true` with ERR_FS_EISDIR for a link to a FILE and keeps the links of a
  recursive copy (24.21 and 26.10); its fs.cp does what the docs say, and the shim's cp and cpSync both do that.
- Fixed on the way: fs string encodings beyond utf8/latin1 (hex, base64, base64url, ucs2/utf16le, ascii) and node's
  ERR_INVALID_ARG_VALUE for an unknown one; fs.rm of a directory without `recursive` (node's ERR_FS_EISDIR, not a
  silent rmdir); a stream Writable's `defaultEncoding`/`decodeStrings` (createWriteStream `encoding: 'hex'` wrote
  UTF-8); createWriteStream open errors are its 'error' event, as node's; http's Host header leaves out the request's
  OR AGENT's default port; a truncated zlib stream under the default finishFlush is node's "unexpected end of file";
  zlib streams never emit a chunk larger than chunkSize; Bun.spawn's defaults (stdin ignored, stderr inherited) and
  `exited` (128+signal for a signalled child).

**The census's limits.**
- The Bun reference was recorded on darwin-arm64: keys Bun reads only elsewhere (`windowsHide`,
  `windowsVerbatimArguments`, `cgroup`) are listed by hand as `platform` keys. Re-record on linux and win32 to check.
- A key passed THROUGH an object the reference does not follow is invisible: the http agents now include net.connect's
  keys (an agent's options reach every connection), but a stream's own options (`stream.Writable`'s `highWaterMark`,
  ...) are not censused.

Measured: test/options-census.test.cjs under node 24.21.0, native 2.1.330 (Bun 1.4.4), darwin-arm64 (2026-11-23)

Unmeasured: the Bun rows and refusals on linux and win32 (the rows run /bin/sh and are skipped on Windows); a turn
behind a real proxy (to see the refusal's message where a user would).

## fetch and WebSocket `proxy`: honoured as native Bun honours it (2026-11-23)

Bun's fetch `proxy` (a URL, or `{ url, headers }`; `false` for none) and its own per-request reading of the proxy
environment, and WebSocket's `proxy`, now do under quaude what they do under native Bun 1.4.4: an http URL goes to the
proxy as an absolute-form request, an https URL (and ws/wss) through a CONNECT tunnel named by the URL's host and
verified against the same trust as a direct request; `Proxy-Connection: Keep-Alive`, Basic auth from the proxy URL's
userinfo, the caller's own proxy headers (proxyAuthHelper's `Proxy-Authorization` of any scheme) on the CONNECT or the
request; the environment read per request with Bun's precedence (lower case first; https never uses HTTP_PROXY;
ALL_PROXY last; a scheme-less value is http); no_proxy for explicit and environment proxies alike, with Bun's matcher;
a refused CONNECT as Error ERR_PROXY_TUNNEL with the proxy's status line, a dead proxy as TypeError ECONNREFUSED, and
WebSocket's error-event messages. Before: refused by name (2026-11-23, the options census), and before that silently
ignored (every such request direct, past the proxy). The engine's own environment handling, which `fetch` used, also
read the environment once at start (so a proxy set later, as settings.json `env` does, was never used), tunnelled
plain http through CONNECT, resolved the target locally (a proxy-only network cannot) and named it by IP in the
CONNECT. Engine: spike/quickjs/patches/txiki-fetch-proxy.patch and spike/quickjs/patches/lws-proxy-connect.patch
(floor entry `__tjs_proxy_routes`); policy: libexec/bun-shim.cjs `_bunProxyPolicy`.

What is still not native:
- **An `https://` proxy URL is refused by name** (option or environment): native does TLS to the proxy, lws cannot.
- **A redirect hop whose proxy cannot be used** (only an environment proxy can differ by scheme) is routed to the
  discard port on loopback so it fails, rather than given native's own error for it.
- **Header case from a `Headers` instance**: native keeps `X-Proxy-Extra` as given; the engine's Headers lowercases
  names. The bundle passes a plain object, whose case is kept.
- **A non-407 refusal of a WebSocket CONNECT** is reported as "Proxy refused to open a tunnel: <status line>"; native's
  wording for anything but 407 was not measured.
- **Not proxy-specific, found on the way:** a fetch to `localhost` of a server on 127.0.0.1 only failed where native
  connects. FIXED 2026-11-24, see "A name's addresses" below; the rows still address loopback by IP where the request is
  direct, which is not wrong.

Measured: test/fetch-proxy.test.cjs (43 rows recorded under native 2.1.330 / Bun 1.4.4 in test/fixtures/fetch-proxy-native.json, darwin-arm64), red against the previous libexec/bun-shim.cjs on the same engine (2026-11-23)

Unmeasured. A real `-p` or TUI turn behind an authenticating proxy (and with proxyAuthHelper), linux and win32 rows,
and a proxy reached by a name with several addresses.

## A name's addresses: what connecting as native Bun and node do (2026-11-24) left open

Every client quaude provides now reaches a name with an address of each family as its reference does (measured:
test/connect-family.test.cjs, `localhost` = ::1 then 127.0.0.1 on darwin-arm64, against a server on the first family
only, the second only, and both at one port; recorded in test/fixtures/connect-family-native.json, the bun rows under
native 2.1.330, the node rows under host node 24.21.0). Native Bun's fetch (http and https) and WebSocket, and node's
http/https, go to the resolver's first address and on to the next when a connection is refused. Before: quaude's fetch
went on only when lws could not START a connection, so the second-family-only rows failed ECONNREFUSED; its WebSocket
asked lws's own resolver, which asks for A records only, so it never reached ::1 and reached a dual-stack server by IPv4
(4 of 18 rows red on daf39c8's engine). node-shim's http/https already connected as node does
(internal/connect-multiple.cjs). Engine: spike/quickjs/patches/txiki-connect-next-address.patch (WebSocket, and the
shared address list) and scripts/build-tjs.cjs fixupHttpclientAsyncDns (fetch); floor entry
`__tjs_connect_next_address`. On the way: fetch's `abort()` before a connection existed (still resolving) did nothing,
so the request answered as if never aborted (measured: `ok` where native rejects AbortError); it now aborts.

Still open:
- **An address that never answers** (a blackhole before a live address): node gives each address but the last 250 ms
  (autoSelectFamilyAttemptTimeout); the engine waits out lws's connect timeout (the context's `timeout_secs`, lws's
  default when tjs sets none) before the next. Native Bun's behaviour is UNMEASURED: no name resolving to such a pair
  can be made without editing the system resolver (/etc/hosts), which the oracle must not touch.
- **WebSocket through an ENVIRONMENT proxy** (no `proxy` option, HTTPS_PROXY & co set) still lets lws resolve the
  proxy's name, A records only. bun-shim's own WebSocket passes no route when given no options, so this is reachable.
- **WebSocket `close()` before the connection is made** now answers an error event and close 1006 (the WHATWG "fail the
  connection"); before, close() armed a 1 s lws timeout that a local upgrade beat, and the socket opened anyway.
  Native's answer was not measured. A DNS failure's error message is now the resolver's (`unknown node or service`), as
  fetch's is, where it was lws's `closed before established`; native's wording not measured.
- **node-shim net.connect / tls.connect** are throwing stubs (no rows); wss is not among the rows.
- **Linux and Windows rows** are unrecorded: the test skips win32 and skips wherever localhost does not resolve to both
  ::1 and 127.0.0.1; families are named by the host resolver's order so the darwin recording holds elsewhere.
- **Linux's refused connect** (ci run 48003080581) reaches the client as lws's `closed before established`, not
  `conn fail: ECONNREFUSED`: now a failed connect while the attempt has sent nothing (APPEND_HANDSHAKE_HEADER not yet
  fired), reported `conn fail: closed before established`, which bun-shim answers ECONNREFUSED (2026-12-08;
  test/connect-refusal-wording.test.cjs pins it without Linux). Green on darwin; the Linux rows await CI. lws does not
  say which errno Linux's connect() got, so an unreachable address answers ECONNREFUSED too.

Measured: test/connect-family.test.cjs, 18 rows against test/fixtures/connect-family-native.json, darwin-arm64 (2026-11-24).

Unmeasured. Native Bun against a blackholed first address, native's close-before-connect and DNS-failure wording, and
linux/Windows rows: each needs a resolver or a host the oracle may not touch or does not have.

## TLS options: what the honour-or-refuse work (2026-11-23) left open

Every TLS option a client is given is now honoured or refused by name (test/node-shim-tls-options.test.cjs, whose
two censuses are the ratchet). What remains differs from node or native without being silent:

- **A fetch/WebSocket client certificate is REFUSED, so quaude cannot do mTLS** (CLAUDE_CODE_CLIENT_CERT/KEY): native
  presents it; quaude fails the request closed with ERR_CLODE_UNSUPPORTED_TLS_OPTION naming `cert`. Honouring it is an
  engine patch: a per-request client identity on lws's client vhost (as txiki-default-ca.patch did for the CA set).
- **A fetch `tls.ca` other than the default trust is refused.** The bundle passes its default list on every request we
  have run; a per-host list (its customer CA path) that differs would be refused, not ignored.
- **A server that requires a client certificate, contacted without one:** node fails
  ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED; the node-shim's https fails ECONNRESET "socket hang up".
- **Verification messages** are node's OpenSSL reason without node 24's trailing `--use-system-ca` hint or, for a name
  mismatch, the certificate's altnames list (the codes are node's exactly).
- **The engine's fetch errors** (lws's "server's cert didn't look good") carry no node/Bun code.

Measured: test/node-shim-tls-options.test.cjs, and scratch probes of host node 24.21.0 and native 2.1.330 (2026-11-23)

Unmeasured. Whether the bundle's per-host CA list ever differs from its default list (an MCP server over https with a
custom CA would show it); an mTLS turn against a real gateway.

## The engine's sync open on Windows shares no DELETE access, unlike libuv's (2026-11-22)

FIXED 2026-12-08, pending a Windows run: txiki-sync-fs-libuv.patch makes the sync open uv_fs_open on every platform
(the fd the CRT gives back for libuv's HANDLE, which shares read, write and delete). What follows is the record.

libuv's uv_fs_open (what node's fs.openSync is) opens with FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
so a file node holds open can still be renamed or deleted by someone else. The engine's sync open
(txiki-sync-fs.patch js_fss_open) is the CRT's open(), whose share mode has no FILE_SHARE_DELETE. While quaude holds
a file open, a rename over it or an unlink of it, by quaude itself or another program, fails with a sharing
violation where node's would succeed. The other difference, inheritable handles, is closed: txiki-sync-open-excl.patch
adds _O_NOINHERIT (row: test/node-shim-fs-noinherit.test.cjs). The fix is the sync open through uv_fs_open (no
callback) on Windows, as readlink and symlink went (txiki-sync-links.patch), taking the fd the CRT gives back for
the HANDLE libuv opens.

Unmeasured. Read from libuv's fs__open and the CRT's documented share mode; no row holds a file open in quaude
while another process renames it.

## windowsProcessPin is absent: taskkill /T /F by bare PID can kill an unrelated process tree (2026-11-21)

2.1.330's Windows killProcessTree pins the target first (`Bun.ant.windowsProcessPin(pid)` holds a process
handle, so the PID cannot be recycled), then runs `taskkill.exe /PID <pid> /T /F`, then unpins. Under quaude
the member is absent (KNOWN_BUN_ANT), so the pin is null and taskkill runs by bare PID. If the target exits and
Windows hands its PID to a new process before taskkill runs, `/T /F` force-kills that unrelated process AND
its whole tree. It is a narrow window, the same one every pre-2.1.330 build had. The fix is a C primitive:
OpenProcess(SYNCHRONIZE|PROCESS_QUERY_LIMITED_INFORMATION) held in a handle table and returned as an id, with
CloseHandle on unpin. Then bun-shim's `Bun.ant.windowsProcessPin` and `windowsProcessUnpin`.

Unmeasured. The race needs a real Windows box that recycles a PID between the pin and the taskkill. This entry is
read from the win32-x64 2.1.330 carve's killProcessTree only.

## posixFsAt and windowsFsAt are absent, so quaude's held-directory file operations fail OPEN on macOS and Windows (2026-11-21)

Accepted absent in KNOWN_BUN_ANT (libexec/inspect-claude-bundle.cjs). The bun-ant-member-surface review of the
darwin-arm64 and win32-x64 2.1.330 carves recorded them. This entry is the cost of that acceptance.

**What native guards.** 2.1.330's held-directory backend (`openTreeAnchor`, the
`darwin_at` / `win32_handle` / Linux `/proc` backends) opens the working root once and holds it: a directory fd
with O_NOFOLLOW on macOS, a handle on Windows. Every later lstat, open, mkdir, rename, link, symlink, readlink
and unlink beneath it then goes relative to that held directory: openat, lstatat, mkdirat, renameat, linkat,
symlinkat, readlinkat, unlinkat and rmdirat on macOS, and NtCreateFile with a RootDirectory handle on Windows. A
component swapped for a symlink or junction between the check and the use cannot redirect the operation out of
the tree; it fails ELOOP/ENOTDIR and native refuses ("is a link, or changed while it was being opened"). The
same members back the worktree-removal check, and the stale-link cleanup (`k3`) does its lstat, rename and
unlink at the held fd.

**What quaude loses.** Without the member, the backend answers `{unavailable:"no_ffi"}`:
- On Windows, the anchor maps that to `{outcome:"unanchored",reason:"no_ffi"}`. The operation goes ahead BY
  PATH, with no TOCTOU guard: fail open, reported but not refused.
- On macOS, the same happens, except the worktree-removal path falls back to `darwinNoFollowAnyEnforced`.
- The `k3` cleanup does path-based lstat and unlink on both platforms.
- Linux is NOT affected. Its backend uses /proc/self/fd paths, which node-shim answers on Linux (no_procfs only
  where /proc is absent).
A local attacker who can race a link into the working tree can make a file write or delete land outside it on
quaude where native would refuse. That is the same exposure every pre-2.1.330 build had.

**What a C primitive would take.**
- POSIX: an engine module (`__tjs_fs_at`, sync like `__tjs_fs_sync`) exposing openat (O_NOFOLLOW, O_DIRECTORY),
  fstatat (AT_SYMLINK_NOFOLLOW) shaped as the shim's Stats, mkdirat, renameat, linkat, symlinkat, readlinkat and
  unlinkat (with AT_REMOVEDIR for rmdirat). These go over fds from the existing sync open. libuv has no *at
  calls, so this is raw POSIX, with a per-platform floor check (Tiger has no *at family: such legs keep the
  fallback, by name). Then a `Bun.ant.posixFsAt` in bun-shim with the member shape the carve probes
  (`typeof e?.openat==="function"`, plus lstatat, renameat and unlinkat for `k3`).
- Windows: a HANDLE table exposed to JS. NtCreateFile/NtOpenFile with OBJECT_ATTRIBUTES.RootDirectory and
  FILE_OPEN_REPARSE_POINT, renames through SetFileInformationByHandle(FileRenameInfoEx with RootDirectory),
  deletes through FileDispositionInfoEx, and closing the handle. Then `Bun.ant.windowsFsAt` with the shape
  `y()` checks (`typeof e?.open==="function"`).
- Each needs a differential against native: race a link swap during an anchored write and confirm both refuse.

Unmeasured. No link-swap race has been driven against native or quaude yet; that differential is the measurement.
The behaviour above is read from the darwin-arm64 and win32-x64 2.1.330 carves.

## txiki-sync-fs.patch's other Windows branches answer differently from node; none is ENOSYS any more (2026-11-21)

ALL FIXED 2026-12-08: txiki-sync-fs-libuv.patch moves open, read, write, close, rmdir, unlink, mkdir, access, chmod
and rename to libuv too, so mod_fs_sync.c has no per-platform branch left in any function, held by
test/sync-fs-one-implementation.test.cjs (once the realpath-only ratchet). ci 48034772902 (Windows suite,
node-shim-differential, 298 findings) measured what the audit below had not: the CRT open refused a directory
(EACCES where node opens it and the read fails EISDIR), unlink of a directory link or junction failed, rmdir of a
file said EINVAL. The rows await the next Windows run. What follows is the record.

Audited when readlink and symlink moved to libuv (txiki-sync-links.patch). Those two were the only `#if
defined(_WIN32)` branches that threw ENOSYS. These Windows branches remain in mod_fs_sync.c. Each runs, but none
is the call node makes. Each fix is the same move: the uv_fs_* call with no callback, on every platform.

- **realpath**: FIXED 2026-12-08 (txiki-sync-links.patch: uv_fs_realpath on every platform, held by
  test/sync-fs-one-implementation.test.cjs). `_fullpath(3)` only normalised the path: it followed no symlink or
  junction and did not fail ENOENT for a missing path; ci 48015686641 (windows-amd64, node-shim-differential and
  node-shim-fs-path-args) measured both. OPEN, unmeasured: node-shim's fs.realpathSync and callback fs.realpath call
  the engine's realpath, which is now what node's `.native` is (GetFinalPathNameByHandleW: the on-disk spelling, 8.3
  short names such as `RUNNER~1` expanded, letter case as stored). Node's own fs.realpathSync and fs.realpath are its
  JS walk (lstat each component, readlink a link), which keeps the caller's spelling of every component that is not
  a link. On Windows the two can disagree for an 8.3 or differently-cased path; on POSIX they agree. If a Windows
  run shows it, the fix is node's walk (lib/fs.js realpathSync) in node-shim over lstat and readlink, not a guess.
- **read / write at a position**: FIXED 2026-12-08 (txiki-sync-fs-libuv.patch). `_lseeki64` to the position, then `_read`/`_write`, then seek back. Node's
  calls are uv_fs_read/uv_fs_write, which use pread semantics (an OVERLAPPED offset) and leave the file pointer
  alone. The emulation is not atomic: a second user of the fd between the seeks reads or writes at the wrong
  place. Fix: uv_fs_read/uv_fs_write with the offset.
- **mkdir**: FIXED 2026-12-08 (txiki-sync-fs-libuv.patch: uv_fs_mkdir). `_mkdir(p)`, which drops the mode. Node ignores the mode on Windows too, so this one is not a
  divergence. It is listed so the next audit need not reread it.

Unmeasured. Read from mod_fs_sync.c only; no Windows run has compared realpathSync over a junction, or a positional
read racing a second fd user, with node's.

## QuickJS keeps captures across quantifier iterations: `/(?:(a)|(b))*/.exec("ab")` keeps group 1 (2026-11-21)

The spec (RepeatMatcher, step 4) clears every capture inside a quantified atom at the start of each
iteration, so after `ab` matches `(?:(a)|(b))*` group 1 is undefined: native Claude Code
(JavaScriptCore) and node (V8) both answer `["ab",null,"b"]`. QuickJS-ng answers `["ab","a","b"]`:
libregexp.c emits save_reset only when the quantifier's minimum is 0 AND only once before the loop,
not per iteration. Same for `/((a)|b)*/` on `ab` (native `["ab","b",null]`, tjs `["ab","b","a"]`)
and `/(?:(a)|b)*/` (native `["ab",null]`, tjs `["ab","a"]`). An optional group that does not take
part (`(?:(a)?b)+` on `abb`) is cleared correctly. Any bundle code that reads a group from a
repeated alternation can see stale text under quaude. Not caused by quickjs-ng-regexp-capture-u16.patch:
the engine built without it answers the same. test/engine-regexp-captures.test.cjs leaves those
shapes out and says why; the fix is a save_reset emitted at the head of each loop iteration (inside
the loop body, before the atom), with this file's corpus as its native oracle.

Measured: the same five-pattern probe inside native 2.1.330 (BUN_OPTIONS=--preload), under node
24.21.0, and under tjs built with and without the u16 patch (2026-11-21).

## The engine's fetch and XMLHttpRequest send `Host` without the port, and an XHR to `http://h:p/` asks for `//` (2026-11-20)

Seen while driving WebFetch against a local target (test/fidelity/webfetch.test.cjs; the security review of that fix
asked for these lines). (1) fetch and XHR under tjs send `Host: 127.0.0.1` for `https://127.0.0.1:<port>/page`, where
native (and RFC 9110 7.2, for a non-default port) sends `Host: 127.0.0.1:<port>`: a name-based virtual host, or a
reverse proxy that routes on Host, on a non-default port can misroute or refuse WebFetch's request, or any API call
through ANTHROPIC_BASE_URL at such a host. (2) An XMLHttpRequest to the bare origin `http://h:p/` requested the path
`//` rather than `/`, so a server that does not fold slashes answers a different resource (404, or a redirect). Both
look like the engine's client (src/httpclient.c or the XHR polyfill; not yet located), not the shim. Neither was on WebFetch's failing
path (the TLS 1.2 rsa_pss_rsae_* rejection was), and the webfetch test's target accepts both; the fix is an engine
patch plus a row in that test asserting the target saw `Host: 127.0.0.1:<port>` and `GET /` for a bare origin.

Measured: the webfetch target's request log on darwin-arm64 (2026-11-20); not yet a test.

## A fresh worktree on the NFS share arrives with a `._*` AppleDouble sidecar beside every file (2026-11-20)

A new git worktree under `.claude/worktrees/` on this NFS-mounted checkout held 999 `._*` files
outside `.git` right after checkout (all timestamped at its creation; this box cannot create a
`._*` name itself, `touch` refuses). Two suite findings followed from them and nothing else: the
toolchain test in test/file-prefix-map.test.cjs counted `._x.toolchain.cmake` as a toolchain
file (7 !== 14), and test/run.mjs's checkout guard reported `build/._clode-...` as written into
the checkout. The test was not wrong to read the directory; the checkout needs a sweep
(`find . -name '._*' -not -path './.git/*' -delete`), after which the suite was green. Ratchet:
that test now names AppleDouble sidecars as the cause instead of miscounting. The mount fix in
the AppleDouble entry further down would remove the cause; worktree creation has no sweep yet.

Measured: test/file-prefix-map.test.cjs, failing in a fresh worktree then passing after the sweep, and red by name with a
planted `._netbsd.toolchain.cmake` in its scripts/ listing (2026-11-20)

## test/procfs-linux-only.test.cjs sometimes kills node with SIGSEGV (2026-11-20, seen three times)

One full suite on this box (darwin-arm64, during the every-tool plan's Task 3 fix round 2, with the temp-root
ratchet's code in the tree) ended RC=1 on the forced-win32 pass alone: `run: forced-win32:
test/procfs-linux-only.test.cjs reported NO tests of its own`, `not ok 12 - test/procfs-linux-only.test.cjs`,
320 tests where the same set ran 355. The file died or exited before reporting; its stderr went to the TAP copy,
which the runner deletes, so the cause was not kept. It did not come back: the file alone under the forced
preload, the whole forced set with the runner's env, and the next full suite (same code) were all green. The log
was kept outside the repo, in the session scratchpad, as tools/t3-fix2-suite.log. If it repeats, keep the forced
pass's TAP (run.mjs unlinks winTap) and rerun the file with `node test/forced-win32.cjs --run
test/procfs-linux-only.test.cjs`.

It came back the same day, in the MAIN pass this time, and the runner kept the cause: `not ok 301 -
test/procfs-linux-only.test.cjs`, `signal: 'SIGSEGV'`, `exitCode: ~` after 377 ms (the full suite on 61d7dae, kept
in the session scratchpad as tools/t4-suite.log). So node itself (host node 24.21.0, darwin-arm64) segfaults running
this file, not a test failing; the forced-win32 "reported NO tests" was most likely the same crash. The file runs its
guards in node:vm contexts. 30 runs of the file alone right after were all green: it shows only under a full suite's
load (two in about eight full suites).

Measured: where node crashes (2026-11-20). macOS had kept a crash report for BOTH (~/Library/Logs/DiagnosticReports,
node-2026-11-20-022615.ips and node-2026-11-20-034404.ips, the forced-win32 one and the main-pass one): the same
native stack each time. EXC_BAD_ACCESS / SIGSEGV, KERN_INVALID_ADDRESS at 0xe, on the main thread in V8's garbage
collector: `ClearStaleLeftTrimmedPointerVisitor::VisitRootPointers` < `InternalFrame::Iterate` < `Isolate::Iterate` <
`Heap::IterateRoots` < `MarkCompactCollector::MarkRoots` < a full MarkCompact GC entered from
`StackGuard::HandleInterrupts` (`Runtime_StackGuardWithGap`), with `node::contextify::ContextifyScript::RunInContext`
(a node:vm script) below it, from a microtask. So it is a V8 GC defect in host node 24.21.0 (asdf's official
darwin-arm64 build) while a vm context's script runs, not this repo's code: no test of ours can make V8 visit a stale
left-trimmed pointer. test/run-crashes.cjs now keeps such reports (and node's own fatal-error reports) for any file
that dies of a signal, so the next one needs no luck, ON MACOS ONLY: on Linux and in CI a SIGSEGV leaves no node
report (--report-on-fatalerror does not fire on a signal) and no core (ubuntu-latest's core_pattern pipes to apport;
capturing one there means `sudo sysctl kernel.core_pattern=<dir>/core.%p`, `ulimit -c unlimited` in the suite step,
and uploading a node core of hundreds of MB, not done: no Linux crash has been seen yet). Whether a newer node 24 fixes it: answered below
(2026-11-24).

A third time on 2026-11-21, in the main pass of a full suite on the 2.1.330 pin branch (`not ok 311`, `signal:
'SIGSEGV'`, 378 ms in, no test reported; run.mjs kept the TAP). 63 reruns right after were all green: 8 through the
suite's own runner (`node --require ./test/file-watchdog-preload.cjs --test`), 25 the same way on this branch and 25
on main's tree (an archive of main, so not this branch's code), and 30 under plain `node`. Still only under a full
suite's load.

Measured: test/procfs-linux-only.test.cjs alone, in a loop, darwin-arm64 (2026-11-24): node 24.21.0 crashed 1 in 40 with
the same stack (node-2026-11-24-082126.ips), node 24.22.0 0 in 160. A fourth full-suite crash on 24.21.0 came the same
day. .tool-versions had pinned 24.22.0 since fca2e9f, and every CI job sets node up from it; the local suites were the
only runs on 24.21.0, because the command that ran them forced it. test/run.mjs now refuses a node other than
.tool-versions' (test/suite-node-pin.cjs; CLODE_SUITE_NODE_BECAUSE=<why> to run anyway), so a local suite judges the node
CI runs. Still open: nothing filed upstream, since 24.22.0 does not show it.

## The shipped macOS arm64 floor is 14.0, not the 11.0 it is labelled (2026-11-20)

Measured: HTTP range reads of the fat header and the arm64 slice's load commands, and otool -l of the downloaded
release asset, captured into test/fixtures/macho-floor/ and refused by test/build-gates/macho-floor-gates.test.cjs
(2026-11-20).

- release v0.20260831.1, asset `clode-0.20260831.1-macos`: arm64 slice (fat_arch 3, offset 15384576) carries
  `LC_BUILD_VERSION minos 14.0 sdk 14.5`. The ppc/i386/x86_64 slices carry their real floors (10.4/10.4/10.6).
- the bootstrap template engine `macos-11.0-arm64` (scripts/bootstrap-engine.manifest.json, templates-26.6.0-1a230d3
  bytes 51510246+2550351, sha256 b8b05b31... matches the manifest): also `minos 14.0 sdk 14.5`.

So the shipped release's real arm64 floor is macOS 14.0, and its `macos-11.0-arm64` template tag is a label, not the
binary's floor. A macOS 11-13 arm64 Mac's dyld refuses that slice. Cause: the darwin-arm64 leg pinned no deployment
target, so clang took the runner's (macos-14). Fixed by a0a2d4e for the next release (`'macos-min': '11.0'`); 95016d8 added
the noticing: the floor gate reads LC_BUILD_VERSION minos via scripts/macho-floor.cjs, and test/tjs-legs.test.cjs
holds every darwin leg's floor to its macos-min. Open until a release ships with an arm64 slice measured at minos 11.0, and
until the bootstrap manifest is re-pinned to that release (the bootstrap engine runs only on the build host, so its
14.0 floor limits which Macs can BUILD, not which can run a built quaude).

## Windows process-table and priority claims have not run on a real Windows box (2026-11-19)

Three Windows code paths are judged only off Windows, through fakes, and each code comment that says so cites this
entry (the backlog gate holds every UNMEASURED code comment to a BACKLOG citation):

- test/proc-tree.cjs's CIM process table (pid, parent, user + kernel CPU, CreationDate) and the reused-pid filter, as
  test/file-watchdog-sleeper.cjs and test/tui-screen.cjs use it to kill a tree, and test/cpu-bound-run.cjs to sum CPU.
- libexec/node-shim/internal/priority.cjs's PowerShell answers for a missing or protected process (EINVAL, EPERM),
  from PowerShell's documented messages. The common path (getPriority/setPriority of the running process) now has a
  real-kernel row on windows-amd64-tests (test/node-shim-os-priority.test.cjs); the error paths do not.

Unmeasured. A windows-latest run of test/file-watchdog.test.cjs's CONTROL (the sync hang's grandchild gone afterwards)
measures the first; a real-Windows row that asks for a pid that is no process, and for a protected one, measures the
second.

## quaude's rg parses every ugrep record before printing, so a huge answer can hit the Grep tool's 20 s timeout where native ends at maxBuffer (2026-11-19)

The async twin (libexec/rg-native.cjs ugrepMatchesAsync) reads all of ugrep's output, parses EVERY record, and only then
prints; the caller's maxBuffer stops the printing, not the parse. So the work grows with all matches, not with
maxBuffer. `-n -o e` over 200,000 lines is 1.2M records (30.6 MB from ugrep): parse 3.2-4.0 s, then printing to a 1 MB
maxBuffer 1.8-2.2 s, alone; under 16 CPU hogs, 14-16 s plus 7-12 s. The Grep tool runs rg with a 20 s timeout, so on a
loaded machine it gets the timeout (nothing printed) where native, which streams, ends in the maxBuffer error within
about 100 ms. The fix is to bound the parse by what can still be printed: stream records into the printer, or stop
parsing once the printed answer must exceed maxBuffer (careful: -c, -l and -v print nothing per match). When it lands, the
maxBuffer probe's ugrep child will END BY A SIGNAL (SIGPIPE or SIGTERM, killed at maxBuffer) as the right outcome: the
probe counts a signal as a STALL only when its own timeout fired, which stays true; re-check that row's expectations.

Measured: test/rg-native.test.cjs's maxBuffer probe, row `-n -o e lines.txt`, with ugrep wrapped to tee its stdout and
phase timestamps in a scratch copy of rg-native.cjs, alone and beside 16 CPU hogs and an IO loop: ugrep closed and all
30.6 MB reached the tjs reader within 0.9 s every run, and 4 of 4 loaded runs hit a 20 s timeout before printing
(2026-11-19)

## RULED: at 2.1.330 a bad --settings file that names the sandbox makes quaude refuse to START (USER-standing fail-closed, applied 2026-11-21)

2.1.330 refuses to start a session that requires the sandbox when a --settings file names the sandbox and fails
validation ("Error: sandbox required but unavailable: ... Refusing to start without a working sandbox"). quaude
requires the sandbox (sandbox.failIfUnavailable), so it refuses on such a file. ACCEPTED, under the standing fail-closed
ruling. test/fidelity/agentic-sandbox-fail-closed.test.cjs's two rows now expect native's exact refusal (STARTUP_REFUSED).
Its native test keeps that expectation native-derived, measured on 2.1.330 darwin-arm64:
- The unparseable file `{"sandbox": ` makes native refuse with this text, both with quaude's --managed-settings layer
  and WITHOUT it. The coordinator's premise was "native without the layer starts"; it does not, so that is not a
  control.
- In merge mode the user's file `{"permissions":5}` does not name the sandbox, and native starts on it with or without
  the layer. quaude merges its own failIfUnavailable into the file. Native given that merged file refuses with
  quaude's exact text.
- The control that pins the reason: the same input with the sandbox NOT named (`{"env": `, or the user's merge-row
  file as written) starts, with and without the layer.
- OPEN, the merge-mode message misleads (review, 2026-11-21): it tells the user "the settings passed with --settings
  ... configure the sandbox", but THEIR file did not; quaude's merge (libexec/quaude-bootstrap.mjs, planGuardSettings,
  merge mode only: Windows/WSL, or wherever a managed-policy source may exist) put sandbox.failIfUnavailable in. The
  text is upstream's own (native prints it, byte for byte, given the merged file), so quaude cannot reword it. Two
  ways out, neither taken yet: quaude prints its own line first naming the key it merged (when the user file fails
  the schema), or merge mode stops putting the sandbox key into the user's file and relies on --managed-settings
  alone, which reopens the policy-shuts-the-parent-out residual named in the bootstrap's comment.

Measured: test/fidelity/agentic-sandbox-fail-closed.test.cjs on darwin-arm64, native 2.1.330 and a fresh quaude (2026-11-21)

## 2.1.330 is the pin and the suite is RED on it: 39 failures, each named here (2026-11-21)

The pin moved 2.1.283 -> 2.1.330 (UPSTREAM_PIN). upstream-drift.yml's five red anchor steps (red since 2026-10-23)
were each re-pinned to the 2.1.330 shape, not loosened: the Remote Control and snapshot-generator hooks (5900e8e),
the text tripwires and the text oracle (d7a5a6b), shadow-writer-from-carve plus the flagged shadows it found
(0f1f334), rg-matrix-from-carve (813c3f4), and the regexp census (588 groups is no finding: the engine allows
native's 32,768, 7a707d6; lead-scrub retired, ded6a49). What 2.1.330 still asks that quaude does not answer:

1. FIXED: **node-shim-differential, darwin and linux GREEN at 2.1.330.** Fixed in node-shim fs
   (test/node-shim-fs-2-1-330.test.cjs, node against quaude with no provider needed): fs.open's callback form
   dropped its mode (`fs.open(p, O_WRONLY|O_APPEND|O_CREAT, 0o600, cb)` made the file 0644); utimesSync of a
   missing path returned as if it had worked, and lutimesSync was absent (both now throw node's errors, and since
   item 16 set the times synchronously); readdir errors say scandir, opendir's say opendir (no path
   from opendirSync, the path from the promise), and opendir honours `{recursive}`, breadth-first like node's Dir;
   recursive readdir is breadth-first too; the JS realpath walk's errors; promises.lstat()/mkdtemp() argument
   checks. zlib.deflateRawSync joins DIFF-ZLIB. known-divergences.json is frozen for both platforms from measured
   runs (freeze.cjs): darwin on this box, linux in node:24.22.0-alpine with this tree's static musl engine and the
   linux-x64-musl provider, as ci.yml's node-shim-oracle runs it. The linux run found os.machine() answering
   process.arch ("x64" for node's "x86_64"), fixed by txiki-uname-global.patch rather than listed. buffer.constants
   (engine limits, 7004b47) is DIFF-BUFFER-ENGINE-LIMITS on both.
2. **rg-carve-argv-answered: quaude's rg refuses two NEW production searches.** `--text --fixed-strings --glob
   *.jsonl* --regexp "type":"hybrid-organization"` (runner apo) and the environment scan's `--max-count N`
   (runner rre, beside the already-answered --line-buffered). Until answered, those searches reach the model as
   refusals. Both translate to ugrep (-a, -m) but need rg-differential rows first.
3. **NetBSD/arm64 VM evidence** (test/fidelity/evidence/netbsd-arm64.json) names 9e20ba4 and the old pin; stale
   by design until re-run.

The full suite at the pin (darwin-arm64, node 24.21.0, CLODE_TJS = main's engine plus the capture patch,
CLODE_TEST_PROVIDER_STORE = 2.1.330) ended RC=2 with 39 failures. Fixed on the way there, each with its test:
buffer.constants (every PreToolUse hook was refused as "input can't be written as JSON"), the dep-closure
allowlist (every build refused 'Cocoa'/'CoreGraphics'/'mod', all string text), the builtin facade dropping
`import Ce,{ChildProcess as $t}` (every naude turn died at link), the extractor signature missing bun-graph-plan,
Bun.SHA256/gzipSync. STILL RED, beyond 1 and 2 above, by gate:

4. FIXED (the re-records, 61d8b41; Date/Number toLocale*, fdd1c39; Intl.ListFormat, the interactive turn): **The tool fidelity rows, against native 2.1.330** (test/fidelity/tools-local.test.cjs, every "native answers
   ... as recorded" and "in a built quaude ... equal native's" row, 20 tests): the recorded native answers moved
   (re-record them against native 2.1.330 and review each diff), and quaude now differs from native too, e.g.
   CronCreate's "Next run: 01/01/2027 02:59:00am" where native says "Jan 1 2:59am" (a date-formatting path 2.1.330
   took), ReportFindings and Workflow input validation.
5. FIXED: **every-tool-driven** and forced-win32's row read the 2.1.330 registry (101 tools) and modes again; the
   scans were re-derived for its shapes, each with a fixture. NEEDS REVIEW: 2.1.330 added 12 tools, and each got an
   exemption read from its isEnabled, its phase following its peers' (tool-coverage-gates.test.cjs, PIN_330):
   GetGoal, PauseGoal, WrapUp, Yield, REPL and OfferChromeSetup go to Phase B. PublishPlugin, SendToProject and
   SendToProjectContext (claude.ai) and ReadWidgetContext and McpTaskResumePolling (MCP) go to Phase C.
   ProposeGoal became SetGoal (ProposeGoal is its alias now), and its exemption moved with it.
6. **bun-ant-member-surface**: 11 Bun.ant members new in 2.1.330 with no review (isVmContextGlobal, loginTty,
   posixFsAt, stringifyToBytes, stringifyToBytesFallbacks, ttyName, windowsFolderSecurity,
   windowsProcessCreationTime, windowsProcessList, windowsSandboxDeniesArg, withThreadWorkingDirectory).
7. FIXED (the tables, 8a1b1c8; --text, --fixed-strings and --max-count, which 2.1.330 passes in production and
   rg-carve-argv-answered found refused, 58bbf87). **The rg tables**: rg-regex-data-fresh, rg-regex-oracle-fresh, rg-bundle-line-fresh and rg-types-fresh: 2.1.330's
   embedded rg is ripgrep 14.1.1 rev 6634fc3b5b, the tables were generated from rev 7c1d0ed28a; regenerate from it.
   rg-differential also red on this.
8. **API surface** (node-shim-api-surface-gate): Bun.Archive (live: `new Bun.Archive(G,{compress:"gzip"}).bytes()`
   builds a .tgz to push files) needs a tar writer. The gzip half exists now: node-shim's zlib.gzipSync is real under
   tjs, so Bun.gzipSync answers there too (test/bun-shim-gzip-sha256.test.cjs pins that).
9. **node-shim-wall-tripwires**: net.connect/createConnection reach rose 11 -> 16 modules; review the five new
   sites before the baseline moves.
10. FIXED: **shim-surface** re-measured on 2.1.330, each new gap read at its site and noted in golden.json (db2405a).
11. FIXED: **paint-probe-damage-packing** reads 2.1.330's two damage-decode sites (re-derived, both carves measured).
12. **Workflow under quaude** (agentic-workflow-complete): no wf_<id>.json, even with main's job-realm engine fix.
13. FIXED since: WebFetch over TLS 1.2 (tls.createSecureContext, 4ae7fc5), Workflow (Bun.ant.isVmContextGlobal,
    3b2100f), /status in -p (a load timeout read as an empty answer, ac28804). Sandboxed Bash: RULED (accept the
    startup refusal, 2026-11-21), the entry above.
14. **quaude -p is slow and two node APIs it reaches are missing** (seen in /status's --debug log, 2026-11-21):
    `-p /status` takes 23-48 s wall, ~12 s user CPU, where naude takes ~10 s; the event-loop-stall detector logs
    "process.resourceUsage() failed: not a function". FIXED since (2026-11-23): zlib.gzipSync and its siblings
    (miniz, txiki-zlib-sync.patch) and crypto.X509Certificate (constructor, raw, validity, serial, fingerprint256,
    ca, toString; the rest walls by name), both oracle-tested against node, and test/fidelity/debug-log-errors now
    goes red on any shim-fault or timeout line in quaude's --debug log. Bun.Archive (new in 2.1.330: the hosted project folder's .tgz)
    waits on the same gzip compressor; accepted-missing for now with its review (inspect-claude-bundle.cjs).
15. FIXED: **the interactive TUI never painted** at 2.1.330: the REPL chunk builds `new Intl.ListFormat(...)` at
    module load and the polyfill had none, so the REPL import threw and quaude sat idle with 13 bytes written. -p
    never loads that chunk. Intl.ListFormat added; the ratchet intl-members-the-bundle-names (node-shim-intl) now
    requires every `Intl.<member>` the carve names to exist under tjs.
16. FIXED (ruling 2026-11-21: a *Sync call that is not synchronous is a product bug): **fs.utimesSync and
    lutimesSync were not synchronous.** They threw node's errors at once but set the times with tjs's ASYNC utime,
    so under the full suite's load the differential read mtime "recent" (`fs.utimesSync(<file>, 1000, 1000)`, then
    `fs.lutimesSync(<empty>|<emptydir>, 1700000000.5, ...)`). Now txiki-sync-utime.patch gives the engine a sync
    utime/lutime (libuv, no callback, every leg), node-shim calls it, and an engine without it is refused by name:
    engine-api-floor at build time, ERR_CLODE_ENGINE_FLOOR plus CLODE_ENGINE_FLOOR_LOG at the call.
    test/node-shim-fs-utime-sync.test.cjs sets the times and stats in the same tick against node. THE AUDIT of every
    node-shim/bun-shim *Sync for an async tjs call found only these two (fs.cjs: utimesSync, lutimesSync); fs.futimesSync
    does not exist in node-shim, and nothing in the 2.1.330 carve calls it. The same run's two DIFF-WRITESTREAM-THROWS
    fd pairs (`createWriteStream(<dir>|<missing/x>, {fd, autoClose})` r.end) agreed with node under load and not
    alone: Unmeasured whether that is the same kind of race; it did not recur in the next run.
17. The host node SIGSEGV in test/procfs-linux-only.test.cjs came back once: added to its own entry, above.
18. **tls.createSecureContext({ca}) answers as native does, so 2.1.330's per-block NODE_EXTRA_CA_CERTS filter now
    runs under quaude, and keeps NOTHING** (review of 4ae7fc5, 2026-11-21). 4ae7fc5 copied node, which takes any
    string or bytes; native refuses invalid CA input with "Invalid CA" (64 rows, test/fixtures/tls-secure-context-native.json).
    So a file with a corrupt block before a good root was refused whole by native and trusted whole by quaude. Now
    quaude refuses it too, and the bundle's CA-trust builder takes its fallback ("cannot load ... as one CA list
    entry; kept only the N certificate(s) in it that the runtime loads one by one"). That fallback keeps a block only
    when `new crypto.X509Certificate(block)` succeeds. FIXED (2026-11-23): node-shim/internal/x509.cjs parses the
    certificate the way node does (PEM, then DER; OpenSSL's error codes for what does not parse), so the fallback
    keeps the good root as native does; test/node-shim-x509.test.cjs holds it to node over every node root and
    malformed inputs. Still walls (named, thrown): subject, issuer, subjectAltName, publicKey, checkIssued, verify
    and the rest of the class; the bundle's CA builder reads only the constructor and `raw`.
19. **Without zoneinfo, quaude's local time is UTC; native's is not** (found 2026-11-21 running node-shim-oracle's
    files in node:24.22.0-alpine). The engine reads local time through libc. musl with no /usr/share/zoneinfo (a bare
    alpine) answers UTC for TZ=America/New_York, where native (and node) carry ICU's zone data and answer New York:
    node-shim-intl's TZ rows read off by the zone's offset (15 of 120). ci.yml's node-shim-oracle now installs tzdata so
    the row asks its formatting question; the divergence itself stays open (an engine-side zone database, or
    reading TZ through the ICU-shaped polyfill).

The full suite after 15 (2026-11-21, same setup): 4011 pass, 6 fail, 113 skip, RC=1. The six were: 16 and 17 above;
backlog-claims-measured (the RULED entry had no Measured line), live-checks-judge-output (the sandbox test's native
run judged no tool_result under a control), guards-population (bun-shim-vm-context-global unexcluded,
node-shim-intl unmigrated) and forced-win32 (rg-probe-value-flags undeclared). Those four are fixed.

Measured: CLODE_PROVIDER_BIN=<2.1.330 darwin-arm64 and linux-x64 from npm pack> CLODE_TJS=<engine with
quickjs-ng-regexp-capture-u16.patch> node --test test/node-shim-differential.test.cjs (VIOLATION, 2092 calls
examined, 130 findings) and test/build-gates/rg-carve-argv-gates.test.cjs (52 shapes, 4 findings); freeze.cjs on
the darwin dump refuses 166 pairs (2026-11-21)

## upstream-drift.yml runs gates that no aggregator judges (release.yml: judged since 2026-11-19)

test/ci-gates.cjs judges ci.yml (gates-ran-in-ci) and, since the observability plan's final fix wave, release.yml
too: RELEASE_MANIFEST holds release.yml's suite rows, be-bytecode-oracle (now under test/cell-reporter.mjs, uploading
gates-ran-be-bytecode-oracle) and every non-soft-fail release-tier engine leg, and its gates-ran-in-release job must
pass before `release` (ci-gate-placement checks that edge). One workflow is still unjudged:

- **upstream-drift.yml** (daily, and on dispatch) runs four `node --test` steps against `next`
  (test/build-gates/text-probe-gates.test.cjs, test/build-gates/shadow-writer-gates.test.cjs,
  test/build-gates/rg-probe-gates.test.cjs, test/fidelity/regexp-capture-census.test.cjs) under no reporter and uploads
  no gate list. A probe gate that skips there is invisible. Same fix shape: a manifest and an aggregator job.

Measured: `grep -c gates-ran .github/workflows/upstream-drift.yml` prints 0, and the file holds 4 `node ... --test`
lines; `grep -c gates-ran-in-release .github/workflows/release.yml` prints 4 (2026-11-19)

## vendored-archive-rule-overrides reads a vendor path the build no longer uses, so it has never run in CI (2026-11-19)

The guard in test/ar-determinism.test.cjs reads the txiki.js tree at `spike/quickjs/vendor/txiki.js`. scripts/build-tjs.cjs
no longer checks it out there: it clones into `tjsVendorParentDir()` (scripts/platform-tag.cjs: CLODE_TJS_VENDOR,
CLODE_TJS_LOCAL_ROOT, else ~/.cache/clode/tjs-vendor). So no CI checkout has that path, and the guard skipped in both
suite rows ("the vendored txiki.js tree is not present"); no other job runs it. On a dev box it reads whatever stale
checkout is still at the old path (this one: a txiki.js tree last committed 2026-06-22), which is dev-box state hiding
the gap. Only the engine legs hold the tree, inside the build-leg action. The fix is to read the tree through
`tjsVendorParentDir()` and run the guard in a leg after the build. Until then test/ci-gates.cjs EXEMPTs it, citing this
entry.

Measured: CI run 44572930594 (666fb91), jobs 135732626586 and 135732626734, where the guard's gate line reads
`vendored-archive-rule-overrides # SKIP ... the vendored txiki.js tree is not present`; and here `git log -1` in the
old-path txiki.js checkout prints 1a230d3, 2026-06-22 (2026-11-19)

## Six test generators drew from a JS "LCG" that cycles; their inputs were replaced (2026-11-19)

`(seed * 1103515245 + 12345) & 0x7fffffff` rounds past 2^53 into a 10,466-state cycle (419 for the `>>> 0` form). Task 4
of the observability plan replaced the inputs of six property and random tests: the rg-regex oracle (500 cases,
regenerated from native 2.1.283), the 5 MB bundle line (NATIVE_BUNDLE_LINE re-measured), RG-RE-LITERAL-RANGES, wrapAnsi's
40,000 fast-path inputs, and UTF8-REPLACEMENT's fuzz. A case the old inputs caught and the new ones do not would be a
lost catch. For wrapAnsi, the guard wrapAnsi-fast-path-mutants-caught proves the new inputs still catch a broken ESC_ONLY
width sum: two stand-in mutants, caught by 84 and 742 of the new inputs against 1 and 416 of the old. The 2026-09-26
mutant was never committed. The old rg-regex cases had no mutant to replay; the new 500 equal native on every case.

Measured: test/unicode-text.test.cjs wrapAnsi-fast-path-mutants-caught; test/rg-regex.test.cjs census (2026-11-19)

Unmeasured. Whether the old rg-regex cases caught anything the new ones miss: replaying a planted RG-RE-ALT-LIFT
regression against both fixtures would measure it.

## quaude created the config file world-readable (~/.claude/.claude.json 0644 at creation, native's 0600): FIXED in the shim for new files; the full-turn row is still to write (2026-11-19)

Found by observability Task 2: after one `-p` turn that CREATED the config file (account and project state) it was
`-rw-r--r--` under quaude and `-rw-------` under native, with the same umask. The call is 2.1.283's atomic writer
(the async one in the carve's chunk-fsbhbn29.js): `fs.promises.open(tmp, O_WRONLY|O_CREAT|O_EXCL, 0o600)`,
`FileHandle.writeFile`, `sync`, `close`, then a rename over the target. node-shim's `fs.promises.open` dropped its
mode argument, so the temp file, and after the rename the config, kept the engine's default 0644. Fixed with every
other open flag the shim collapsed (libexec/node-shim/modules/fs.cjs openPath and createExclusive).

0600 is native's answer ONLY when the file is created. The writer preserves an existing file's mode (`Preserving
file permissions`), so a config file that already exists at 0644 (written by an earlier quaude, or by anything
else) stays 0644 under native too, and under quaude now; the fix does not tighten files already on disk. 46bd197's
title ("so ~/.claude.json is 0600") says more than that: it is 0600 when this quaude creates it.

Measured: the writer's exact sequence (open with O_WRONLY|O_CREAT|O_EXCL and 0o600, writeFile, sync, close, rename)
creating a new file under `tjs run libexec/node-shim/loader.cjs`: 600 with the fix, 644 without it; node 24.21.0:
600 (2026-11-19).

Measured: `ls -l $CLAUDE_CONFIG_DIR/.claude.json` after one canned-mock Read-tool turn that created it: a quaude
built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): `-rw-r--r--`; native 2.1.283,
same probe and umask: `-rw-------` (2026-11-18).

Unmeasured. A turn of a quaude built with the fix, asserting 0600 on creation (the row this entry asked for; not
cheap here: it needs a fresh quaude build and the canned-mock turn harness of Task 2); other files the bundle
writes owner-only (credentials, history) were not checked by a turn, though their writes go through the same opens
the differential now judges.

## SECURITY: node-shim's exclusive create was not exclusive, and a 0600 file was briefly 0644: closed, what is left (2026-11-19)

The engine's sync open (spike/quickjs/patches/txiki-sync-fs.patch, js_fss_open) takes only r/w/a/r+/w+, creates
0666 minus the umask, and has no O_EXCL, O_NOFOLLOW or mode; the engine has no link(2) or fchmod either. The
2.1.283 carve creates with O_EXCL or "wx" for its config writer, the launcher settings, the MCP config and the seed
reads' batch files. 46bd197 answered O_EXCL with an lstat before FSS.open(p, 'w') (which follows links and
truncates) and the mode with a chmod after it: two creators could both win one path, and an owner-only file existed
at 0644 until the chmod. openPath now creates through createExclusive (libexec/node-shim/modules/fs.cjs): a private
0700 directory beside the path, the file made and chmodded inside it, the path claimed with symlink(2) (never
follows, EEXIST if anything is there), then the file renamed over its own claim. Every step is atomic; nobody can
reach the file before it has its mode, and a racing creator either got there first or meets the claim.

Measured: test/node-shim-exclusive-create.test.cjs on darwin-arm64 (node 24.21.0, the scratch tjs): 4 tjs workers
racing `openSync(p, "wx")` over 400 paths: 327 paths with two winners under 46bd197's node-shim, 0 with this one; a
node watcher lstat-ing 1500 `fs.promises.open(p, O_WRONLY|O_CREAT|O_EXCL, 0o600)` creates under umask 022: 6 files
seen at 644 under 46bd197's, 0 of 215699 looks under this one; `wx` and O_NOFOLLOW over a planted link: EEXIST and
ELOOP, the victim untouched, as node (2026-11-19).

Measured: the same three rows in a node:24.22.0-alpine container (linux-x64 musl, tjs-linux-x64-musl of CI run
44460009323): 0 double winners, 0 of 92857 looks at another mode, the planted link refused (2026-11-19).

Windows (2026-11-22) does not take that route: once txiki-sync-links.patch made symlink work there, the claim
succeeded and the rename over it failed (the CRT rename refuses an existing link and an open file: "EACCES ...
rename '...\\.clode-create-...\\f'", CI 44977529851), and the claim link was left dangling at the path. Windows now
creates with the engine's O_EXCL (txiki-sync-open-excl.patch, CREATE_NEW, node's own call); its mode is only the
read-only attribute, set as node sets it. An engine without it is ALWAYS refused by name (ERR_CLODE_ENGINE_FLOOR),
with no environment-dependent fallback (security review 2026-11-22: a fallback keyed on CLODE_ENGINE_FLOOR_LOG was
removed, since any user environment could set it). A claim left by any failed rename
is removed. Row:
test/node-shim-fs-exclusive-win32.test.cjs, off Windows (a vm load of fs.cjs as win32 over a CRT-like stand-in).

Unmeasured. What is still not node's: where a POSIX filesystem refuses a symlink (FAT) the create falls back to
check-then-open, with both windows; O_NOFOLLOW without O_CREAT is an lstat before the
open and an identity check after it, so a link swapped in between is opened (and, with O_TRUNC, truncated) before
the check refuses it; O_WRONLY without O_TRUNC on an existing file opens 'r+' and so needs read permission; and the
transient `.clode-create-*` directory and claim link are visible to a directory watcher. Each needs the engine's
open to take O_* bits and a mode. No row exercises the fallback or the O_NOFOLLOW swap.

## node-shim against node: what the behaviour differential names (2026-11-19)

test/node-shim-differential.test.cjs (observability Task 3) replays every call the 2.1.283 carve makes to fs,
fs/promises, os, path, child_process, net, stream, events, buffer, util, tty, process and zlib, with the arguments
it passes, under host node and under tjs + node-shim, and judges every field of every answer against node's. What
it tolerates is a list of EXACT (case, field) pairs, test/shim-differential/known-divergences.json, each under one
of the causes below; any other field of a listed case, or a listed pair that stops diverging, fails it
(test/shim-differential/freeze.cjs regenerates the list from a measured run, as a reviewed diff). Its first
version tolerated causes as patterns over APIs, eight of which named no field: 276 of 1785 cases were tolerated
whatever they answered, among them every `fs.promises.unlink(<path>)`; a no-op unlink now fails the gate (its
control row).

NOT JUDGED, said on every run and listed here: 35 APIs the carve calls that the table does not drive yet, each
with its reason in test/shim-differential/table.cjs UNCOVERED: `child_process.exec`, `child_process.execFile`, `child_process.execFileSync`, `child_process.execSync`, `child_process.spawn`, `child_process.spawnSync`, `events.once`, `events.setMaxListeners`, `fs.watch`, `fs.watchFile`, `fs.unwatchFile`, `net.connect`, `net.createConnection`, `os.setPriority`, `process.exit`, `stream.finished`, `stream.PassThrough`, `stream.pipeline`, `stream.Readable`, `stream.Transform`, `stream.Writable`, `tty.ReadStream`, `util.debuglog`, `util.deprecate`, `util.inherits`, `util.promisify`, `util.TextDecoder`, `zlib.createBrotliDecompress`, `zlib.createGunzip`, `zlib.createGzip`, `zlib.createInflate`, `zlib.createInflateRaw`, `zlib.createUnzip`, `zlib.createZstdDecompress`. Also printed on every run: the cases the
per-API cap leaves out (path.join, path.resolve, path.basename, the open and writeFile families) and the carve
shapes cut to the driver's argument count.

- DIFF-SCANDIR: readdir and opendir errors say syscall `readdir`; node says `scandir` (`opendir` for opendir).
  FIXED 2026-11-21 (no darwin pair left); the linux pairs stay listed until linux is frozen at 2.1.330 (item 1 of
  the 2.1.330 entry). Not judged by the differential, which sorts: the engine's readdir is the directory's raw
  order, where node's readdirSync is sorted (libuv's scandir sorts; measured on APFS, `z a emp sub two` against
  node's `a emp sub two z`).
- DIFF-ENCODINGS: `readFileSync(p, {encoding: "ascii"})` answers a Buffer where node answers a string. (readlink and
  readdir with `encoding: "buffer"` answer Buffers since c61f4a9, 2026-11-20; opendir's entries too since its fix
  round.) Not compared, on purpose: readdir `recursive` with a non-utf8 encoding, because node 24.21.0 itself breaks
  there (measured 2026-11-20: 'buffer' throws ERR_INVALID_ARG_TYPE from path.join, 'hex' lists the top level only,
  'hex' with withFileTypes throws ENOENT), so no caller can depend on it; the shim answers the encoded relative paths.
- DIFF-FD-PRIMITIVES: `fs.fchmod` (callback) is absent; `fchmodSync`, `fsyncSync` and `ftruncateSync` on a bad or
  read-only descriptor do not throw node's EBADF/EINVAL (`ftruncateSync` is absent, as the gap map says). FIXED
  2026-12-08 (txiki-sync-fd-ops.patch: uv_fs_ftruncate/fchmod/fsync/fdatasync on the fd, node's calls; the callback
  forms, truncateSync and FileHandle truncate/chmod/sync/datasync with them; test/node-shim-fs-fd-ops.test.cjs).
  Every pair dropped, darwin's measured, linux's not; Windows ci 48153459462's findings pending a Windows run.
- DIFF-READSYNC-RANGE: `readSync` with a length past the buffer reads first and fails in the engine; node throws
  ERR_OUT_OF_RANGE before reading. FIXED 2026-12-12: readSync judges buffer, options, offset, position (number or
  bigint), an empty buffer and offset+length in node 24's order before the read; util.inspect prints a Buffer as node's
  `<Buffer ..>` (the empty-buffer message names it so); a bigint out of range carries its 'n'
  (test/node-shim-fs-readsync-args.test.cjs, 18 shapes against host node). Every pair dropped.
- DIFF-REALPATH-SYSCALL: realpathSync of a dangling link says syscall `realpath`; node says `stat`. FIXED
  2026-11-21 for realpathSync and the callback realpath (node's JS walk: lstat, or stat for a link); `.native` and
  fs.promises.realpath keep the realpath syscall, as node's do. Linux pairs as DIFF-SCANDIR's.
- DIFF-RM: `rmSync(dir)` without recursive says ENOTEMPTY/rmdir where node says ERR_FS_EISDIR; `rmSync` with
  force through a regular file throws ENOTDIR where node succeeds. The ERR_FS_EISDIR half FIXED 2026-11-23 by the
  options census (112 fields gone on each of darwin and linux, linux measured by CI's node-shim-oracle,
  run 45343043007). The constructor half FIXED 2026-12-08: rm's error is node's SystemError, NodeError under
  SystemError, from node-errors.cjs systemError (14 pairs gone on each of darwin and linux; Windows CI 48153459462
  judged the same 14); the 8 pairs left are the force-through-a-file half, on both.
- DIFF-MKDTEMP-ERROR: mkdtemp's error names syscall `mkdir` and the random name; node says `mkdtemp` and
  `prefixXXXXXX`. FIXED 2026-12-08 (txiki-sync-copyfile-mkdtemp.patch: the engine's sync mkdtemp is uv_fs_mkdtemp,
  node's call; the async forms name the path libuv tried, as node's do). Every pair dropped, darwin's measured,
  linux's not (CI's node-shim-oracle judges them); Windows (errorPath's un-namespaced template) pending a Windows run.
- DIFF-COPYFILE: `fs.promises.copyFile` is a read and a write, so its errors are the read's (EISDIR `read`), never
  node's `copyfile 'a' -> 'b'`, and a directory symlink source says EISDIR where node says ENOTSUP. FIXED 2026-12-08
  (same patch: uv_fs_copyfile, with node's COPYFILE_EXCL/FICLONE/FICLONE_FORCE and its mode check; sync, promises
  and callback forms; test/node-shim-fs-copyfile-mkdtemp.test.cjs). Every pair dropped, darwin's measured, linux's
  not; Windows' 14 findings (EPERM, copyfile 'a' -> 'b') pending a Windows run.
- DIFF-MISSING-MEMBERS: `fs.promises` lacks chown, constants, glob, lchmod, lchown, mkdtempDisposable;
  `fs/promises.constants` is absent; `util.types` has 2 of node's predicates. (`path` is node's lib/path.js, ported,
  every member; `path.matchesGlob` refuses by name, ERR_CLODE_UNSUPPORTED, since node's is minimatch.)
- DIFF-STDIO-CLASS: `process.stdout`/`stderr` are EventEmitters, node's (a pipe here) Sockets; `process.env` is a
  plain object, node's has no prototype. `process.stdin` from /dev/null is a Readable where node's is an
  fs.ReadStream (libuv calls a character device that is not a terminal a FILE): listed 2026-12-12 when isatty took
  uv_guess_handle, because it had matched only by mistake (the shim took /dev/null for a terminal and named its
  tty.ReadStream). The route for all four is node's getStdout/getStdin: the class follows uv_guess_handle's kind.
- DIFF-ZLIB: the one-shot helpers are real now (miniz in the engine, txiki-zlib-sync.patch); what is left is the
  message for a corrupt deflate block (`inflateRawSync("data\n")`): miniz reports no reason, so node-shim says
  "invalid compressed data" where node names zlib's (code and errno agree). `zlib.constants.ZLIB_VERNUM` is not node's.
- DIFF-OS-MEMORY-RELEASE: `os.totalmem()` and `os.freemem()` answered 0 (`os.release()`/`os.version()` answer from uname since 25b1727f). FIXED 2026-12-12: libuv's uv_get_total_memory/uv_get_free_memory, node's calls, through the engine's __tjs_memory (txiki-memory-global.patch); an engine without it is refused by name. Every pair dropped.
- DIFF-NET-SERVER: `net.createServer` throws (the named stub; the sandbox entries below).
- DIFF-ISATTY-DEVNULL: `tty.isatty(0)` is true when fd 0 is /dev/null. FIXED 2026-12-12: terminal-ness is libuv's
  uv_guess_handle == UV_TTY, node's test, through __tjs_guess_handle (txiki-guess-handle-global.patch), for
  tty.isatty (any int32 fd, as node takes) and process.stdin/stdout/stderr; an engine without it keeps fstat's
  S_ISCHR and logs a character device it cannot tell from a terminal (test/node-shim-tty-isatty-stdio.test.cjs).
- DIFF-UTIL-FORMAT: `util.inspect` is a home-grown approximation, not node's: an object node breaks over lines past
  breakLength (7 short keys at 80) prints on one. The route is path.cjs's: port node's lib/internal/util/inspect.js
  and hold it to host node with a corpus. (`util.format("%%")` FIXED 2026-12-08: a lone format string is returned
  as it is; `util.inspect("a")` answering a for 'a' is fixed: util.inspect is now its own entry, which also stopped
  throwing when given options.)
- DIFF-BUFFER-ENGINE-LIMITS: `buffer.constants.MAX_LENGTH` and `MAX_STRING_LENGTH` are QuickJS-ng's own limits
  (INT32_MAX, 2**30-1), on purpose: node's numbers (2**53-1, 2**29-24) and native's (2**32, 2**31-1) promise a buffer
  or string this engine refuses (libexec/node-shim/modules/buffer.cjs; test/node-shim-buffer-isascii.test.cjs).

Measured: `node --test test/node-shim-differential.test.cjs` on darwin-arm64 (the scratch tjs built from this
tree, node 24.21.0, the 2.1.283 macos-arm64 provider): at c7d7716, 1785 calls judged, 372 diverging; after
46bd197, 34431f4 and 435f78c, 301 of 1785; with fix round 1's uncapped hand-picked rows, 305 of 1793 diverging,
1240 (case, field) pairs listed, every other field node's (2026-11-19). With the reader seeing destructured requires and `X.promises.m(`
(28 promises-member sites and 17 destructured builtin requires in the 2.1.283 carve; none destructure fs, os or
child_process), 1836 judged, 302 diverging, 1237 pairs listed (2026-11-19).

Measured: the same test in a node:24.22.0-alpine container (linux-x64, musl) with the tjs-linux-x64-musl engine of CI
run 44460009323 (HEAD 2cca33a) and the 2.1.283 linux-x64-musl provider: 308 of 1808 calls diverging, 1271 pairs
listed for linux (1202 shared with darwin), every other field node's (2026-11-19).

Measured: test/node-shim-differential.test.cjs at 2.1.330 (2026-11-21): darwin-arm64 with a fresh engine, 2092 calls
judged, OK; node:24.22.0-alpine on ultimate-hat's docker (linux-x64, musl) with the static musl engine built from this
tree and the 2.1.330 linux-x64-musl provider, 2089 judged, OK; 1323 darwin pairs and 1297 linux pairs listed.

Unmeasured. NetBSD and Windows: the gate does not run there (no job has an engine, a provider and a node at once on
NetBSD; the Windows jobs run named files only); running it on the NetBSD VM would measure it.

## Grep, Glob and the Bash tool's `rg` are native's; what the grep-native plan left open (2026-10-05)

The plan closed with its Task 11 (2026-10-05): the Grep and Glob tools answer as native in every mode, end to end
on macOS, NetBSD and Linux, and CI's linux-x64-pty judges both rg gates against native on every push from now on
(the first such run is the push that carries this). Its open threads, by where each is written:
- below: the Bash tool's `rg` (startup cost, closed descriptors, streaming, a `-U` stdin error, RIPGREP_CONFIG_PATH,
  a terminal, dev-mode bundles, Windows);
- under "The NetBSD spike found three bugs": the closed Grep/Glob entry's left-open items (the bundle's Linux
  descriptor forms judged only end to end; a host rg AT RG_PATH); the regex dialect, THE written divergence, and
  every refusal by rule; the -l/-c/standard printer entry (special paths, ugrep failures, error text under Node);
  --json (names that are not UTF-8); the walk (Windows, 1-CPU hosts, the -j1 line buffer); -U and --files (the
  flags still refused by name: --sort path/accessed/created, --files -); binary files;
- under "`net.createServer` is ABSENT": sandboxed Bash never runs under quaude (measured in Task 11), and the
  round-3 residuals (a schema-invalid user `--settings` file; policy-set bwrapPath/socatPath, registry-only under
  WSL; the Windows gate read from its cache only);
- under "Ten agentic rows": every quaude still creates ~/.tjs.
- **Some rg unit rows run on dev boxes only.** In CI's ubuntu suite (ugrep installed, no tjs, a MINIMISED provider)
  the literal rows DO run under node: rg-walk's P9 rows (RG-ERROR-TEXT read through libuv's words, node's named
  divergence), rg-native's, rg-files', rg-entry's in-process rows. What does not run there: every row that SPAWNS the
  native oracle (a minimised carve cannot run; those skip by name, rgOracleSkip; before Task 11 they failed with
  EACCES and would have been red), and every tjs variant (the suite has no engine). linux-x64-pty has both, a runnable
  native (the rg step's oracle) and tjs-linux-x64-musl: adding rg-entry, rg-walk, rg-files and rg-native to that step
  would judge them on every push, with the macOS-only rows as its named skips. Its engine is MUSL, so that needed
  RG-ERROR-TEXT's libc keying (done in Task 11's fix round: rg-walk tells a musl engine by its strerror(0) and reads
  native's glibc rows through musl's words; red then green on a musl engine in an alpine container). Measured
  pieces: a real native with a glibc engine, 212 pass and 1 macOS-only skip; the musl engine, rg-walk 35 pass and
  rg-entry + rg-native 119 pass. The combination with the step itself was not run, so it was not added blind.
- **CLOSED 2026-11-18 (observability Task 1): every-tool-driven read the end to end's drivers as FIRM, and the end
  to end could skip.** The gate now counts cells (tool x mode x engine), and a cell is driven only through a CI job in
  its CELL_JOBS that names the driver's file, records its tests with test/cell-reporter.mjs, and runs the guard
  `cells-ran-in-ci-job`: a claimed test that skipped or failed in that job fails the job. Where a test merely exists,
  or skips in a suite leg, drives nothing.

grep-native Task 10c (user ruling 2026-10-04) made the Bash tool's `rg` quaude's own tested rg, run as native runs
its embedded one (the entry under "The Grep tool in quaude, and the Glob tool" says how). Left open:

- **Every Bash `rg` pays the rg command's startup.** Measured on this Mac (M-series, a quaude built from the tree,
  10 runs each): `rg --version` 112 ms (native 12 ms; the same quaude's bundle `--version` 1075 ms), a 13-file
  `rg -c` 146 ms. Of the 112: the node-shim loader's boot 28 ms, rg-native.cjs and the node-shim modules it requires
  about 60, all parsed from source; the archive read is 1.3 MB of the binary's 80 (the bootstrap skips the bundle,
  the engine template and node_modules). On Tiger PPC, where the bundle's boot is about 40 times this Mac's, that
  suggests seconds per Bash `rg`: UNMEASURED there, and the doctrine is to profile on that box before a lever.
  The lever it would point at is compiling rg-entry.cjs, its companions and the node-shim modules to bytecode, as
  the bundle already is.
- **A closed fd 0 (or 1) under tjs.** Native's `rg x <&-` finds no readable stdin and searches ./. CORRECTED in the
  fix round (review M-3; this item first said libuv's first PIPE took the number): by the time any JS runs, libuv's
  KQUEUE has taken a closed fd 0 on darwin and NetBSD (lsof `0u KQUEUE`; ktrace), which fstat reads as a FIFO and
  read(2) fails with ENXIO; on Linux it is the epoll fd, which reads as no FIFO, so the search is ./ at once. The
  rg command reads ENXIO (and EBADF) as the end of stdin, as Rust's stdin does, and a pathless search that meets
  it first searches ./ (native's answer); nothing spins (EAGAIN, a non-blocking stdin with nothing yet, is rg's
  `<stdin>` error, as native's). A closed fd 1 is the same kqueue (writes fail ENXIO) or, on Linux, the epoll fd
  (`readlink /proc/self/fd/1` = anon_inode:[eventpoll]; writes fail EINVAL, which printed a JS stack and rc 1 until
  grep-native Task 11, found by the Linux run of the gate's `>&-` row): both read as a closed stdout. The root fix
  is still the engine's: reopen a closed 0, 1 or 2 on /dev/null at startup, as node does (naude is unaffected).
- **Streaming (RG-STREAM, fix round, review I-2).** The rg command searches stdin and named files as they arrive:
  `yes needle | rg needle | head -1` 0.39 s (native 0.01 s; naude 0.08 s; before: never ended); a 150 MB file under
  `| head -1` 0.27 s, 17 MB RSS (native 0.02 s, 6.9 MB; naude 0.24 s; the reviewer's 138 MB before: 117 s, 1.77
  GB). WHERE THE TIME GOES (fix round 2): ~0.1 s is the rg command's start, the rest is the first window's search,
  which the matcher makes before anything prints. The fix round 1 build spent ~2.0 s there, whatever the file's size
  (5 MB and 150 MB alike): its first window was the BOM sniff's 1 MiB read plus the next 1 MiB, ~45,000 lines all
  matching, decided by the JS matcher at ~25 us a line in a built quaude (~0.55 s per MB) before the first line was
  printed. Now a named file is read 64 KiB at a time and the first read is searched at once: 0.19 s to the first
  line. Left: (1) a streamed file is decided by the JS matcher alone (no ugrep proposals), so a FULL search of a big
  file is slow: `rg -c needle` over those 150 MB, every line a match, 86 s (native 0.25 s); ugrep proposals per
  window are the lever. (2) WALKED files are still read whole, one at a time (memory: the largest file walked).
  (3) The built quaude runs the same matcher about 3 times slower than the same engine binary under `tjs run`
  (2 MB: 1.26 s against 0.42 s; same template sha256): unexplained, worth measuring before a bytecode lever.
  (4) A slow stdin under the standard printer prints a fill (64 KiB) at a time, as the all-there read model
  RG-STDIN-ALL-THERE says rg's reads go; native over a trickling pipe prints as each read ends.
- **A `-U` stdin read error.** The multi-line search still reads stdin whole; a read error there (EAGAIN)
  is thrown rather than printed as rg's `<stdin>` error.
- **RIPGREP_CONFIG_PATH is refused.** Native's shell function passes no --no-config, so native's Bash `rg` reads
  the config file; quaude's rg reads none, so with RIPGREP_CONFIG_PATH set (and no --no-config) it refuses by
  name (RG-CONFIG). Reading the file (one argument per line, `#` comments) is small; it needs native rows.
- **A terminal.** quaude's rg prints as rg prints to a pipe or a file. Native rg on a terminal adds headings,
  colour and line numbers. The Bash tool never gives rg a terminal; a person running a quaude as rg by hand
  in one gets the pipe form.
- **Dev-mode bundles.** The bundle sets CLAUDE_CODE_EXECPATH to process.execPath. Under `tjs run loader.cjs
  cli.cjs` (some test harnesses) that is tjs, which does not answer as rg, so the Bash tool's `rg` fails there; a
  built quaude or naude answers. No test drives the Bash tool's `rg` through such a harness.
- **Windows, unmeasured.** RG-ARGV0's leaf rule reads `\` as a separator and does not take `rg.exe` (native on
  macOS does not); the shell function's fallback is spelled as msys sees it (C:\a -> /c/a), as native's writer
  spells its own; upstream's msys branch reaches rg through ARGV0=rg, which the rule honours.

Measured: `(exec -a rg <quaude> --version)` and `rg -c needle` over 13 files, 10 runs each, with a quaude built from
b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): 90 ms and 121 ms per run, native 8 and 11 ms
(2026-11-18).

Measured: `rg needle <&-` in a directory holding a match: quaude searches ./ and prints it, rc 0, as native does; `rg
needle d >&-` rc 0 on both (2026-11-18).

Measured: `yes needle | rg needle | head -1` 0.40 s (native 0.01 s); a 178 MiB file under `| head -1` 0.30 s and 18 MB
max RSS (native 0.01 s, 6 MB); `rg -c needle` over that whole file, every line a match, 115.5 s (native 0.26 s): the
full-search item (1) stands, at the same ~1.6 MB/s (2026-11-18).

Measured: with RIPGREP_CONFIG_PATH naming a one-flag config (`--ignore-case`), quaude refuses by name, rc 2 ("cannot
yet read the config file RIPGREP_CONFIG_PATH names"), and native reads it and matches both cases (2026-11-18).

Measured: `ARGV0=rg quaude --version` in a fresh HOME with TJS_HOME unset leaves an empty $HOME/.tjs; native leaves
nothing (2026-11-18).

Unmeasured. The `-U` stdin EAGAIN error, a terminal, dev-mode bundles and Windows were not driven here; the first
needs a non-blocking empty stdin under `rg -U`, the last a Windows box. The Tiger startup cost needs the Tiger PPC VM.
The CI rg-unit-row claims need a linux-x64-pty run.

## Every agentic row left a directory in the box's shared /tmp/claude-<uid>: FIXED (2026-11-19)

Claude Code's per-uid temp dir defaults to /tmp/claude-<uid>, shared by every run on the box, the developer's
own sessions included. A turn whose Bash tool runs makes a directory there named for its working directory,
and nothing removed it. test/throwaway-home.cjs's env spread (the G30 spread every agentic row uses: agentic-tools,
node-shim-agentic, agentic-subagent-diff, agentic-grep-glob, clode-native acceptance 3, regexp-census and the rest)
set HOME and CLAUDE_CONFIG_DIR but not CLAUDE_CODE_TMPDIR, so every row left one: this box held 1110 dirs named for
a temp cwd, 35 of them agentic-tools' `-T-agtool-*`. A background task's output went there too. Found by the
every-tool plan's Task 3 (driveTool's TaskStop row), fixed in its fix round: throwawayHome now also returns
CLAUDE_CODE_TMPDIR, a private 0700 dir under the test's own, and test/tool-driver.cjs takes it from there. The
dirs already on this box were left as they are (they are the developer's to remove).

Measured: test/throwaway-home.test.cjs, a quaude built from the tree and native 2.1.283 on darwin-arm64: a
Bash turn with the spread leaves nothing in /tmp/claude-<uid> and its dir under the throwaway tmp; with
CLAUDE_CODE_TMPDIR taken out it leaves one there (the control) (2026-11-19)

## Ten agentic rows run the developer's own ~/.claude, hooks included (2026-10-04)

Measured during grep-native Task 10b's full suite (RC 1, 10 failures, every one at its cap with empty
stderr): test/fidelity/agentic-tools.test.cjs (Write, Grep, multi-turn, hook rows), node-shim-agentic
(Bash, Edit), clode-native acceptance 3, quaude-build's strict-mode sweep and both
quaude-naude-updateguard deny turns hand the bundle the runner's real HOME, so it reads
~/.claude/settings.json and runs its hooks. This box's hooks call ~/.config/iterm2/cc-status, which today
takes 30.4 s per call ("Socket recv failed: Resource temporarily unavailable", it2 exits 2; measured
directly), so every turn outlives its 60-120 s cap. It is not the code under test: the hang reproduces with
bd33e8d's libexec; the same turn with a temp HOME takes 9.5 s; all 10 pass with only CLAUDE_CONFIG_DIR
pointed at an empty directory (agentic-tools, node-shim-agentic and updateguard 12 of 12; acceptances 1-3
5 of 5; the strict-mode sweep). The same rows also WRITE the real ~/.claude (the headless plugin install
stamped ~/.claude/plugins/known_marketplaces.json's lastUpdated during the run). Give them a throwaway
config dir (CLAUDE_CONFIG_DIR, or HOME) as the --continue row and the Grep-outside-cwd row already do.
FIXED (Task 10b fix round, ruling G30): every env that talks to a model in test/ now spreads
`...throwawayHome(<its own temp dir>)` (test/throwaway-home.cjs: HOME, USERPROFILE and CLAUDE_CONFIG_DIR under that dir,
outside the run's cwd) or sets both itself; the guard bundle-runs-own-home (test/bundle-home-hermetic.test.cjs) fails any
literal that does not, or that sets HOME to process.env.HOME (18 literals; exempt by name: a unit test's input, a fixture
string, and frame-oracle, whose env is built from nothing and whose captures each get test/e2e.cjs's seeded HOME).
clode-update's fixture unsets CLAUDE_CONFIG_DIR as it unsets CLODE_STATE_ROOT, with its own CLAUDE_CONFIG_DIR test.
The 15 edited files pass with the real HOME present (43 pass, 8 opt-in skips), and ~/.claude/plugins/known_marketplaces.json
was not touched again.
CORRECTED (fix round 2, ruling G32): that guard read only env objects that set ANTHROPIC_*, and missed `doctor` run
with no env at all (native `doctor` in a fresh HOME writes ~/.claude.json and ~/.claude/backups), --version and
--clode-attest runs, `HOME: os.homedir()`, `process.env['HOME']`, an ambient CLAUDE_CONFIG_DIR, a process.env spread
after the throwaway home, and an env built by assignment. bundle-runs-own-home now finds every spawn of the bundle by
WHAT IS SPAWNED (test/bundle-spawn-scan.cjs: derived from a few seeds through bindings, helpers and launchers, over
test/ and scripts/lib/; 81 spawns) and judges the env it gets; 27 more were given their own home. Known limit: a
launcher handed in as a callback (frame-oracle's capture) is not followed; its captures are hermetic by construction
(test/e2e.cjs sandbox()).
SUPERSEDED (fix round 3, ruling G33): the evaluator and its guard are retired; inferring every spawn left holes (shell
strings, sh -c, callbacks, a pty spawn, unseeded names), and a live one in PRODUCTION: `clode build`'s PONG smoke booted
the freshly built bundle with clode's inherited HOME, so every build (and every test that builds a quaude) ran the
user's ~/.claude/settings.json hooks and left ~/.claude.json, ~/.claude/backups, ~/.claude/projects and
~/.tjs/{localStorage.db,cookies.txt} in the user's home. FIXED (c9826cd): the smoke runs in a home of its own, every tjs
child of a build gets a TJS_HOME of the build's own, naude's self-check too; quaude-build proves a real build leaves a
sentinel HOME byte-untouched. The SUITE now runs under its own HOME, USERPROFILE and CLAUDE_CONFIG_DIR
(test/suite-home.cjs, applied first by test/run.mjs and by every bundle-launching helper), the real values kept under
CLODE_TEST_REAL_HOME, what the suite needs from the real home handed over as explicit paths (provider store, clode
cache, tjs vendor, native install, git safe.directory); test/suite-home-hermetic.test.cjs keeps the way back closed,
fail-closed. Proved: the full default suite with HOME/USERPROFILE/CLAUDE_CONFIG_DIR pointed at a sentinel dir holding
hooks that would touch a marker: RC 0, the sentinel byte-untouched, no hook ran, and ~/.claude.json and
~/.claude/plugins/known_marketplaces.json did not move. (CHANGELOG material for Task 11's record: `clode build` no
longer runs your hooks or writes into your home.) Left: a quaude RUN (not a build) still creates ~/.tjs (txiki's own
home: cookies.txt, localStorage.db) in the user's home, as it always has. And (grep-native Task 10c, review M-4) EVERY
run of a quaude as rg creates $HOME/.tjs too (measured: an empty `.tjs` after `ARGV0=rg quaude --version` in a fresh
home): each Bash tool `rg` touches the user's home.
FIX ROUND 4: run.mjs removed `process.env.HOME` at exit, and with CLODE_TEST_REAL_HOME preset (a runner under a suite
child, a developer exporting it) that was the REAL home: it would have deleted it. Now only suite-home.cjs removes a
suite home, the one its own process made, under os.tmpdir(), with the clode-test-home- prefix, never the real home or an
ancestor (test/suite-home-cleanup.test.cjs, sentinel only); standalone runs stop leaking clode-test-home-* dirs.
KNOWN LIMITS of suite-home-hermetic: it is line-based, so a `userInfo()` split from its `.homedir` across lines, or a
real home path hard-coded as a string, slips through; the central default (the suite home) is the protection, the guard
only keeps the obvious ways back closed. A standalone `node --test file` gets the suite home only through the four
launch helpers that require suite-home.cjs (provider-resolve, oracle-models, node-shim-helper, e2e); a test that spawns
the bundle without any of them, run standalone, runs it under the real home.

Measured: a `-p` turn of a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock)
with TJS_HOME unset creates $HOME/.tjs holding localStorage.db only (no cookies.txt in that turn); native creates no
.tjs (2026-11-18).

Unmeasured. The suite-hermeticity claims (suite home, sentinel HOME byte-untouched, the 18/81 spawn counts) were not
re-run; test/suite-home-hermetic.test.cjs and a full suite with a sentinel HOME would.

## Every-tool Phase A is DONE (2026-11-21): of the 2166 tool x mode x engine cells, 363 are CLAIMED by a CI job and a green run showed them ran (ci.yml run 44892635437 on 7263c8b, gates-ran-in-ci green), 181 (netbsd-arm64) are DRIVEN-LOCAL by committed VM evidence (not CI), 12 are not applicable; Phase A's 18 tools, Agent, Edit and Bash in print, interactive, unlisted and every permission mode (cells 2026-11-18; tools 2026-09-28; Grep and Glob driven 2026-10-05; Read, Write, NotebookEdit, the Task tools and TaskStop 2026-11-19; Skill, the worktree and cron tools, ScheduleWakeup, ReportFindings, Workflow and ListAgents 2026-11-20; the -p modes, interactive, Agent and the Grep/Glob modes 2026-11-20)

Since observability Task 1 (2026-11-18) the gate counts CELLS, tool x mode x engine: 90 tools, 722
tool x mode pairs (permission modes, sandbox, Bash shells, interactive, unlisted, from the carve where
it says) over darwin-arm64, linux-x64-musl and netbsd-arm64, 2166 cells. Measured: the every-tool-driven
gate's verdict over the 2.1.283 darwin-arm64 carve (test/build-gates/tool-coverage-gates.test.cjs, 2026-11-21):
363 claimed by a CI job (16 hold the ListAgents pinned divergence), 181 driven-local (committed VM evidence, NOT CI:
netbsd-arm64-vm 2026-11-21 @ 9e20ba4; 8 of them hold the ListAgents pinned divergence), 1610 exempted, 12 not applicable, 0 neither, over four CI jobs (CELL_JOBS). CLAIMED IS NOT SEEN (final-review C1): the verdict is a static scan of what each job's
files declare. Only cells-ran-in-ci-job, gathered by gates-ran-in-ci on a green CI run, shows a cell ran, and no CI
run has yet completed gates-ran-in-ci on the code that claims the interactive, Agent, not-applicable and E12 cells.
The numbers here are updated from the first green run.

What is claimed. test/fidelity/tools-local.test.cjs (node-shim-oracle-darwin and linux-x64-pty, each installing the
pinned native that runs and building a quaude from it; on netbsd-arm64 the local VM run, driven-local) claims 23 tools (Read, Write, NotebookEdit, Edit, Bash, Agent,
the Task* tools, TaskStop, Skill, the worktree, cron and ScheduleWakeup tools, ReportFindings, Workflow, ListAgents)
in print, `interactive`, `unlisted` and each of the five permission modes, each test judging every answer against
native's. ListAgents' quaude answer is held as a NAMED divergence ("No reachable agents." without
native's self-address line: net.createServer is the shim's throwing stub, the entry "`net.createServer` is a named
throwing stub" below). Per mode (MEASURED on native): acceptEdits, bypassPermissions and dontAsk answer as print;
plan refuses the writes and the Edit; unlisted asks for a grant -p cannot give and holds an inline Workflow for
review; in plan and auto an Agent call is first put to the auto-mode safety classifier (the mock answers it), and in
auto a subagent must hand back through SubagentHandback; interactive (a typed pty turn, test/tool-driver.cjs
interactiveTurn) runs in auto mode and backgrounds Agent. Ruling E10: a refusal that is the mode's own behaviour
drives its cell, judged by a check and control of its own; a tool the mode does not REGISTER is not applicable
(NOT_APPLICABLE: the Task list tools when unlisted, 4 tools x 3 engines). Each engine's cell is claimed only by an
assertNotRegistered control in the job ON that engine (final-review I2): node-shim-oracle-darwin, linux-x64-pty, and
on netbsd-arm64 the driven-local VM evidence. The proof's turn must be exactly the mode's own (ruling E12, modeTurnFinding).
test/fidelity/agentic-grep-glob.test.cjs claims Grep and Glob in print and every permission mode, and tools-local's
interactive turn claims them interactive (final-review I4). Bash is also claimed in bypassPermissions, sandbox:on
and shell:bash on musl, and shell:bash on darwin.

RECIPE G2's premise was wrong (MEASURED 2026-11-20, native 2.1.283 darwin-arm64): an interactive first turn does
not validate credentials with claude.ai. It sends HEAD /api/hello, then POST /v1/messages to ANTHROPIC_BASE_URL, once
the profile is past onboarding, trusts the working directory and approves the key (test/e2e-pty.cjs seedClaudeProfile
had recorded this on 2026-09-25: the old hang was a synchronous capture freezing the in-process mock). Two more
things a mock-driven interactive turn needs, both seeded by interactiveTurn: interactive defaults to auto mode, whose
first classifier call through a gateway opens a billing notice that waits for Enter
(autoModeClassifierBillingNoticeAcknowledgedAt in the profile shuts it for a day), and the classifier's own request,
which does not stream (the mock's cannedMessage answers it).

NETBSD-ARM64: DRIVEN-LOCAL (USER RULING 2026-11-21, superseding E11b; ruling E11). The emulated CI job
netbsd-arm64-cells is gone: CI 44838234742 showed it cannot pass (TCG ran 10-18x slower and upstream's fixed 20 s
ripgrep timeout tripped). netbsd-arm64's cells are proven by the local NetBSD/arm64 VM (qemu+HVF, `nb boot netbsd 10
arm64`, ssh -p 2230) through ONE re-run command, `node scripts/netbsd-arm64-evidence.mjs`: a `git ls-files` tarball
to a mktemp dir on the guest, the engine and a quaude built there, tools-local, agentic-grep-glob and webfetch in the
CI job's four lanes, and the committed evidence test/fidelity/evidence/netbsd-arm64.json (commit, date, guest OS,
quaude/engine sha256, this tree's engine, quaude and driver input hashes, every lane's exit status, every test record,
the cells they prove). The gate counts those cells apart (DRIVEN-LOCAL) while the evidence is FRESH: at most 30 days
old AND recorded at a tree with the same engine recipe, quaude inputs (libexec/, scripts/stage0.mjs, UPSTREAM_PIN) and
driver inputs (the three claimed driver files plus their closure, derived from the source: relative require literals
and paths built from __dirname, or a binding of it, and string literals only, naming a file: 63 files,
test/tool-driver.cjs, the mock helper, scripts/lib/tool-result.cjs, test/fixtures/snapshot-2.1.283.sh among them).
NOT HASHED (scripts/lib/evidence-inputs.cjs EVIDENCE_UNHASHED): a file named by a path with any non-literal part (a
variable, a template string, an environment value, a function's return), and anything under node_modules (the
harness's node-pty and its kin, installed on the guest by `npm install --prefix test`). Cell rows carry no line
numbers. Each record carries `attempts` and `priorFailures` at the same engine and quaude, and the verdict prints
them by test name. OPEN (review 2026-11-21): that history lives only in the working-tree record, so a checkout,
stash, fresh clone or deleted file resets it with no engine or quaude change, and the gate cannot tell. Fix: compare
against the last COMMITTED record (`git log -p` of the evidence file) and go red if attempts or priorFailures shrink
at the same engine+quaude. At a release (full clone) the inputs are also recomputed at the record's own commit (`git archive`)
and must equal the record's, so hashes copied from another tree are red there. STALE IS RED ONLY AT RELEASE (USER RULING 2026-11-21): in CI and the local suite a stale record is a WARNING
printed every run ("NetBSD/arm64 VM record stale since <commit> (<what changed>); run node
scripts/netbsd-arm64-evidence.mjs"), and its cells a separate drivenLocalStale count; release.yml's
gates-ran-in-release runs driven-local-evidence with CLODE_EVIDENCE_RELEASE=1 on a full clone, and refuses it. A
record that is malformed, hand-edited (it must be true to its own tests even when stale), whose commit is not an
ancestor of HEAD (skipped, by name, in a shallow clone), or one of whose lanes did not exit 0 is red everywhere.
COST, MEASURED: in the 30 days before the ruling, 44 commits touched the quaude or driver inputs (all of them libexec/,
on 3 distinct days, 2026-11-18..20), so on a day of shim work the record goes stale with nearly every commit; expect a
re-run before each release, not after each commit. One re-run is 337 s wall end to end (2026-11-21, at 9e20ba4: tarball,
upload, the in-guest engine and quaude build, all four lanes, the judge), plus a commit of the evidence. MEASURED
2026-11-21 at 9e20ba4 (NetBSD 11.0_RC2 evbarm, quaude 2.1.283): 193 evidence cells, 193 passed; 21 tests passed, 20
native tests skipped by name (no native Claude Code on NetBSD), 0 failed; 310 s in the guest. The webfetch test first
needed test/self-signed-cert.cjs: NetBSD's base openssl has no /etc/openssl/openssl.cnf, so `openssl req` died until
the config was written beside the key (test/self-signed-cert.test.cjs now reproduces that shape on any host).

FIXED, NETBSD-ARM64 INTERMITTENT SIGSEGV (2026-11-21): the first evidence run at 9e20ba4 failed one test: quaude died
of SIGSEGV mid-turn in tools-local's "ReportFindings, Workflow and ListAgents in a built quaude" (the Workflow tool_use,
then ListAgents and Agent never answered), so lane rest-tools exited 1 and the gate refused the record (193 cells, 189
passed); the immediate re-run passed. CAUSE, an engine use-after-free: quickjs-ng's JS_EnqueueJob kept the queuing
JSContext as a bare pointer, so a vm context (the Workflow script's realm, src/mod_vm.c) could be freed by the cycle
collector while a promise job it had queued was pending, and the job then ran in freed memory. FIX:
quickjs-ng-job-realm-ref.patch (the job holds a context reference). Found beside it and fixed too: a vm child context
had no TJSRuntime opaque, so the first promise rejection inside one SIGABRTed the engine (a Workflow script that
throws); txiki-vm-context.patch gives the child its parent's runtime. Test: test/node-shim-vm-job-realm.test.cjs, both
rows deterministic (unpatched: SIGSEGV on darwin-arm64 and SIGBUS on NetBSD/arm64 every run, and SIGABRT; patched:
pass on both).

Measured: that one test looped in the VM at 7263c8b (the 9e20ba4 engine and quaude inputs): 2 SIGSEGV in 25 runs, cores
identical (free_gc_object reading a NULL shape under js_new_promise_capability <- js_promise_then_finally_func <-
promise_reaction_job <- tjs__drain_microtasks); on darwin-arm64, 0 in 40 (four parallel loops of 10). An
AddressSanitizer engine running a vm workflow shape (darwin-arm64): heap-use-after-free READ of the JSContext in
js_async_function_resume, freed by JS_FreeContext <- js_c_function_finalizer <- gc_free_cycles. With both patches,
the same loop in the VM: 0 in 40, no cores (2026-11-21).

UPSTREAM: the job-realm bug is unfixed in quickjs-ng (master and v0.18.0, 2026-11-21); Bellard's QuickJS holds the
reference (JSJobEntry.realm, and hands back *pctx only while ref_count > 1, the guard our patch copies) and is the
reference implementation to cite when filing it. OPEN DIVERGENCE the opaque fix leaves: import() inside a vm context
now loads through txiki's module loader, where node throws ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING (no
importModuleDynamically given). Better than the old abort, but not node's answer.

OPEN, an observability gap the crash showed: scripts/netbsd-arm64-evidence.mjs keeps no crash evidence in the guest.
A quaude that dies of a signal leaves only `the turn exited null (SIGSEGV)` with empty stderr in the lane log; no core
is kept (NetBSD writes `%n.core` in the process's cwd, which is the test's temp dir, removed after the test) and no
backtrace is taken. What worked by hand: before the lane runs, `ulimit -c unlimited` and `/sbin/sysctl -w
proc.$$.corename=<dir>/cores/%n.%p.core` in the lane's shell (per process, inherited, no system setting changes; base
NetBSD has /usr/bin/gdb), then `gdb -batch -ex 'bt 40' <quaude> <core>` into logs/ (a core is ~300 MB, so the
backtrace travels, not the core).

Nothing falls due 2026-12-15 any more: UNTIL_PHASE_A is retired (2026-11-20, plan Task 5 step 3), because it covered
0 cells. USER RULING 2026-11-20 settled the last 8 Bash cells. The 3 shell:zsh cells are driven now (tools-local's
SHELL=zsh turn, whose answer only zsh gives, against native, in all three jobs). The 5 sandbox cells
(sandbox:on@darwin-arm64 and @netbsd-arm64, sandbox:required on every engine) move to UNTIL_PHASE_B (2027-01-15):
"needs net.createServer (BACKLOG)", planned below. A Phase A cell that no job claims is now an exemption with no
date, which the gate reports by name. The tool-level account below is as of 2026-09-28.

Deferred from the Phase A final review (2026-11-20), no plan yet:
- M5: the shim's fs.realpath and fs.mkdtemp ignore the `encoding` option (readdir, readlink and opendir were fixed
  in Phase A; these two were not). An upstream caller passing { encoding: 'buffer' } gets a string.
- M6: RESOLVED 2026-11-27 by removal: no tar spawn is left to force through tarPlan (gone too). Every archive is
  read in process (libexec/unpack.cjs) and deps.tar is written by scripts/tar-pack.cjs; the ratchet is
  test/build-gates/unpack-gates.test.cjs's no-host-archive-tool, which refuses any tar/gzip/unzip spawn.

`every-tool-driven` (test/build-gates/tool-coverage-gates.test.cjs; the grep-native plan's task
0c) reads the tool registry from the pinned carve and requires each tool to have a live check
that judges its tool_result, or a dated entry in that file's EXEMPTIONS table. At 2.1.283 the
darwin-arm64 and linux-amd64 carves both register the same 90 tools (87 in getAllBaseTools, 3
outside it: SubagentHandback, ObserverReport, the MCP template). Five are driven: Agent, Bash,
Edit, and since grep-native Task 11 Grep and Glob (test/fidelity/agentic-grep-glob.test.cjs, every
output mode against native; agentic-tools' Grep rows no longer skip). The other 85 are the table,
and the table is the to-do list, grouped by what a driver would need:
- **18 local tools a canned-mock turn could drive today** (Read, Write, NotebookEdit, the Task*
  list, TaskStop, Skill, the worktree and cron tools, ScheduleWakeup, ReportFindings, Workflow,
  ListAgents). Read and Write are near misses: floor-probe B4 and node-shim-agentic's Edit row
  script Read, agentic-tools' Write row and floor-probe C1 script Write, and none of them judges
  the tool_result.
- 16 more, each with its own need: a subagent or observer turn, a teammate, a language server,
  PowerShell, a local HTTP server (WebFetch), the web_search server tool, tool-search mode, the
  "tools" memory mode, the Task*-off switch (TodoWrite), a GrowthBook config (EndConversation),
  the brief channel, and two whose gates were not decoded (Poll, SendFeedback).
- 4 off in every `-p` turn (AskUserQuestion, ExitPlanMode, EnterPlanMode, ProposeGoal: a pty
  driver); 4 behind a default-off GrowthBook flag; 6 MCP (agentic-mcp-ws is DEFERRED); 16
  claude.ai features and 8 remote/bridged-session tools; 9 self-hosted runner operator tools; 4
  device-relay stubs.
The entries fall due by phase (the every-tool plan): Phase A 2026-12-15 (moved from 2026-10-15 by
USER RULING 2026-11-18), Phase B 2027-01-15 (moved from 2026-11-30 by USER RULING 2026-11-19), Phase C 2027-02-15 (moved from 2026-12-31 by USER RULING 2026-11-19), the runner/relay tools' quarterly
review 2026-12-31 (unchanged). That day
the gate goes red, and each must be driven or re-dated with a new reason.

**Tool coverage: the plan that works the table down.** The plan is
.superpowers/sdd/2026-09-28-every-tool-driven/plan.md (spec: design.md beside it; both untracked on
purpose). Its phases, each tool's `until` in the gate being its phase's constant (UNTIL_PHASE_A/B/C):
- Phase A, before the release, 2026-12-15 (release-blocking): the 18 local tools Read, Write,
  NotebookEdit, TaskCreate, TaskGet, TaskUpdate, TaskList, TaskStop, Skill, EnterWorktree,
  ExitWorktree, CronCreate, CronDelete, CronList, ScheduleWakeup, ReportFindings, Workflow,
  ListAgents; and the undriven cells of Agent, Bash, Edit, Grep and Glob. STATE (2026-11-20, every-tool Task 5 and
  the final-review fix wave; cells closed by USER RULING 2026-11-20): COMPLETE AT CELL LEVEL, PENDING THE GREEN CI RUN. TOOL LEVEL: all 18 are driven in a -p turn
  against native, no tool exemption is left with UNTIL_PHASE_A, and driving them found and fixed shim defects (each in
  its task's report; among them readdir/readlink/opendir ignoring `encoding`, which kept quaude's ExitWorktree from
  removing a worktree) and named one divergence (ListAgents, above). CELL LEVEL: every Phase A cell is claimed by a
  CI job (363) or, on netbsd-arm64, driven-local by committed VM evidence (181). DONE 2026-11-21: ci.yml run
  44892635437 (7263c8b) was green, linux-x64-pty and gates-ran-in-ci included, so the CI claims are shown ran. The
  5 sandbox cells moved to Phase B. UNTIL_PHASE_A is removed.
  PARKED from the plan's reviews (minor; take before or during Phase B):
  - live-checks' CONTROL_CALL regex does not know assertFailsOnMissingOutputClaimingNoCell, so bashDisabled reads as
    uncontrolled there and passes only because other controls are in reach;
  - tui-screen-script's never-quiet step's 1500 ms settle window rests on one failure, not a measured stall length;
  - builtQuaude() honours CLODE_QUAUDE, so a job env pointing at a wrapper still passes modeTurnFinding's binary check;
  - an unclaimed Phase A cell's finding names the date fault, not the PHASE_A_CLOSED reason;
  - PHASE_A_CELLS still receives a LOCAL_CELLS argument it ignores (tool-coverage-gates.test.cjs).
- PLANNED, before Phase B's SendMessage (2026-11-20): a real `net.createServer` in the shim (unix-socket and loopback
  TCP listen, accepted sockets with data/end/close, server close). It is the one prerequisite shared by the sandbox's
  network proxies (sandboxed Bash under quaude), UDS peer messaging (SendMessage between sessions), and ListAgents'
  self-address line, which tools-local pins as a named divergence until it lands.
- Phase B, after the release, 2027-01-15 (moved from 2026-11-30, which fell before Phase A's moved
  date, by USER RULING 2026-11-19): 24 tools needing a local helper, a pty or a default-off flag (WebFetch,
  SendMessage, LSP, ToolSearch, the memory tools, TodoWrite, SubagentHandback, ObserverReport,
  SendUserMessage, EndConversation, Poll, SendFeedback, PowerShell; AskUserQuestion, EnterPlanMode,
  ExitPlanMode, ProposeGoal; GetTask, Monitor, PushNotification, SendFile).
- Phase C, 2027-02-15 (moved from 2026-12-31 by USER RULING 2026-11-19): 30 tools needing claude.ai, a remote session or MCP, each given a harness or
  a permanent exemption with evidence (WebSearch is server-side).
Every driver runs its turn through ONE harness, test/tool-driver.cjs `driveTool` (every-tool Task 1):
the mock scripts the caller's `tool: USE`, the built quaude and then native 2.1.283 (the pinned
provider, never PATH's `claude`) each run one -p turn over the same tree in a HOME and
CLAUDE_CONFIG_DIR of their own, and the caller judges each side's tool_result (toolResultText, with
its assertFailsOnMissingOutput control in the caller's file, where both gates read it) and compares
quaude's with native's, or names in one line why native cannot run the turn. The LAST task of each
phase updates this entry: what it drove, what it exempted permanently and why, and the phase's
new state.

Measured: test/tool-driver.test.cjs, driveTool against fake quaude and native targets (2026-11-19)

Measured: a scratch script (not committed) calling driveTool to drive Read over a one-file tree with the
built quaude and native 2.1.283 darwin-arm64: both exited 0 with the same tool_result text, byte for
byte, in 26 s for both turns (2026-11-19)

Measured: test/build-gates/tool-coverage-gates.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve:
every-tool-driven OK, examined 2166 cells: 90 tools (87 in getAllBaseTools, 3 outside it), 2166 cells over
darwin-arm64, linux-x64-musl and netbsd-arm64, 9 driven, 2157 exempted, 0 neither; 4 CI jobs report cells (2026-11-18).

Measured: test/build-gates/tool-coverage-gates.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve,
after every-tool Task 2: 12 driven, 2154 exempted, 0 neither (2026-11-19)

Measured: test/fidelity/tools-local.test.cjs on darwin-arm64, a quaude built from the tree and native 2.1.283: all
nine tool_results and the tree left equal native's recorded answers, and native gives them too (2026-11-19)

Unmeasured. native 2.1.283 on Linux answering tools-local's script as the darwin-measured literals say: the
file's second test in linux-x64-pty is the first run that will say; a difference fails it, naming each call.
Kept until a green linux-x64-pty run. Likewise unmeasured: the node-shim-oracle-darwin step that runs the
file (a macos-latest runner building a quaude from the npm darwin-arm64 native) until its first green run.

Measured: test/build-gates/tool-coverage-gates.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve,
with tools-local also claimed by node-shim-oracle-darwin: 15 driven, 2151 exempted, 0 neither (2026-11-19)

Measured: test/build-gates/tool-coverage-gates.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve,
after every-tool Task 3: 25 driven, 2141 exempted, 0 neither (2026-11-19)

Measured: test/fidelity/tools-local.test.cjs's task tests on darwin-arm64: the 14 Task*/TaskStop calls of a quaude
built from the tree and of native 2.1.283 give the recorded answers (a background task's by shape, its id and
its sandboxed output path); a target that sends no tool_results fails the quaude test with 15 findings (2026-11-19)

## The NetBSD spike found three bugs, all fixed; what it left open (2026-09-26)

**Found by the NetBSD 11 arm64 spike, fixed the same day.** The spike cross-built a
netbsd-arm64 quaude and found that it scored 3/5 on `scripts/floor-probe.mjs`. With the probe
corrected (below), a quaude built from the tree before these fixes scores 2/5, and one built
after scores 5/5, under zsh and under bash.

- **F2, every platform: a Bash command died after its first grep, find or rg** (b4ff3f2). The
  rewritten snapshot shadows are functions in the ONE shell that evals the model's whole
  command, and they ended in `exec "$_bin" ...`. So `grep -q x f && echo A; echo B` printed
  neither echo. Under zsh, `... | grep x; echo after` also lost the tail. The rule is
  SHADOW_KEEPS_THE_SHELL: a shadow runs its applet as a child. That is upstream's shape too
  (`ARGV0=` in zsh, `( exec -a ... )` in bash).
- **F1, NetBSD and any non-Linux host with a procfs: Write and Edit failed** (0e24947,
  narrowed in 7a9dc77). The linux carve (every OS upstream does not build) writes through
  `/proc/self/fd/<dirfd>/<name>` whenever readlink of that path answers. NetBSD's procfs
  answers the readlink for a directory, then returns EROFS for the rename and unlink. The rule
  is PROC_FD_IS_LINUX_ONLY: off Linux, our own `/proc/<self|own pid>/fd` is not magic-link
  procfs, and everything on or beneath it is hidden except reading one descriptor by name. So
  the carve takes its own "no procfs" route. The rule is false on the reference box.
  0e24947 hid opens as well, which broke token-on-a-file-descriptor auth (below); 7a9dc77
  restored reading one descriptor.
- **A skewed grep shadow warned under a healthy `grep ... | head -1`** (f7c6ff4). The skew
  trailer read SIGPIPE (141) as a usage error. It was found in review of the three fixes and
  is fixed: a status above 128 is a signal, never skew.
- **F3, a source checkout with a fresh deps store: `clode build` refused its own install**
  (f650045). The store copied only package.json and ran `npm install`, which landed
  get-east-asian-width 1.7.0 against the lock's 1.6.0. The rule is DEPS_STORE_FROM_LOCKFILE:
  the manifest's own lockfile, `npm ci`, and a sig that covers the lock. A released clode
  never reached this code: a blobulated builder builds from its embedded node_modules and
  never calls ensureDeps. The 0.20260831.1 NetBSD builder embeds get-east-asian-width 1.6.0.
- **F4, every platform: the shadow rewrite dropped every upstream flag** (6e34eae; found while
  fixing F2, approved "before release" 2026-09-27).
  Upstream's shadows spell their args `${1+"$@"}`, as every carve on this box from 2.1.185
  to 2.1.283 writes them. parseShadow knew only `"$@"` (the fixtures' spelling), so on every
  real snapshot, in every clode release, the flags were read as "none". Measured on a real
  native 2.1.283 snapshot: collectShadows gave `flags: ""` for rg, find and grep. Results:
  - grep ran ugrep without `-G --ignore-files --hidden -I --exclude-dir=...`;
  - find ran bfs without `-S dfs -regextype findutils-default`;
  - the skew probe was blind.
  The rule is SHADOW_ARG_SPELLINGS. Both spellings are read; anything else is UNPARSED: a
  marker comment goes in the rewritten function, a stderr warning is printed, and the flags
  are never silently empty. Through a real quaude's Bash tool, with a mock turn, under zsh
  and bash:
  - darwin: `grep -rl NEEDLE .` went from `ignored.txt kept.txt sub/deep.txt` to
    `.hidden.txt kept.txt sub/deep.txt`;
  - NetBSD: the same, and `find -regex '.*/\(kept\|nope\)\.txt'` went from no match to
    `./kept.txt`;
  - floor-probe 5/5 and D1 on NetBSD, 5/5 on darwin.
  test/fixtures/snapshot-2.1.283.sh is the verbatim shadow text (its provenance is in the
  header).

**The probe could not have seen F2, and could not see a missing Bash output at all.** Before
b4ff3f2, B1 ran `echo MARK` and B4 ran a Grep tool, and both checked the WHOLE follow-up
request body for the marker. That body also carries the assistant's tool_use, so the command's
own text satisfied the check. Both rows now read the tool_result. B1 runs a shadowed grep and
then echoes a computed marker. B4 searches with `grep` through Bash, because 2.1.283 answers a
Grep tool_use with "No such tool available: Grep ... search file contents with `grep` via the
Bash tool instead".

**Still open:**

- **F1b, the engine's errno map.** errno_code (spike/quickjs/patches/txiki-sync-fs.patch ->
  mod_fs_sync.c) names 13 values. EROFS, EXDEV, ENOTEMPTY, EBUSY, EMFILE and ENAMETOOLONG
  come out EUNKNOWN, which is why the spike saw EUNKNOWN where node says EROFS. It was not
  changed here, because changing it is an ENGINE change: a rebuild on every leg, and the
  stale-engine refusal. There is a contained route that needs no engine change. The error
  already carries the raw `errno`, and the engine already reports every one of those names in
  `__tjs_constants.errno` (scripts/gen-node-constants.mjs lists EROFS, EXDEV and ENOTEMPTY).
  So the shim can name an EUNKNOWN from its errno with that table. Either route is
  diff-reducing (node names them). Pick one, with a test that throws each errno.
- **A bfs without Oniguruma: find runs without `-regextype findutils-default`. A WRITTEN
  DIVERGENCE from upstream's argv** (the user's decision, 2026-09-27: "drop only that flag").
  With F4's flags back, the probe saw this Mac's pkgsrc bfs 4.1.3 (built
  --without-oniguruma) reject `-regextype findutils-default`, and EVERY Bash `find` failed
  with the skew trailer. Yet only a regex find depends on that flag.
  The rule is FIND_WITHOUT_ONIGURUMA (libexec/bun-shim.cjs, warnAppletSkew/buildShadow). When
  the host bfs rejects that flag but accepts the rest:
  - the rewritten find runs with `-S dfs` alone, so results and order match native;
  - it refuses (exit 1, with the fix) only a find whose own arguments include -regex,
    -iregex or -regextype. Such a find would otherwise silently read its regex in another
    dialect: `\(a\|b\)` alternation is a GNU basic-regex extension that macOS's libc lacks;
  - the session-start line now says "`find` works without it, but a find using -regex,
    -iregex or -regextype will refuse";
  - /doctor records the same.
  A bfs that rejects even `-S dfs` keeps the every-find skew trailer. A bfs with Oniguruma
  (NetBSD's pkgsrc bfs 4.1.3) runs upstream's flags unchanged.
  Measured through a real quaude's Bash tool on this Mac, zsh and bash:
  `find . -name kept.txt` gives `./kept.txt`, rc 0; `find . -regex '.*x'` refuses, rc 1.
  Tests: test/find-without-oniguruma.test.cjs, 9 rows, red on 87678b6 and green on this Mac
  and on NetBSD.
- **FIND_WITHOUT_ONIGURUMA refuses a literal `-regex`, `-iregex` or `-regextype` that is not
  a primary** (from the F4 fix-round review, 2026-09-27). The refusing body matches every
  argument exactly, so `find . -name -regex` (a file NAMED -regex) and `find -- -regex` refuse
  too. It is a false positive that fails LOUD (rc 1, with the fix), never a silently wrong
  search. Not fixed: telling a primary from an operand needs find's expression grammar (which
  primaries take a value), which is not trivial. Fix it with that, and a row per case.
- **The Grep tool in quaude, and the Glob tool: native's, in every mode (grep-native plan, closed 2026-10-05).**
  Both were broken in every carve since 2.1.185: files_with_matches and count answered "No files found" (ugrep
  exited 2 on `--max-columns`), content mode and Glob "ripgrep not found on PATH. Install it", a Grep outside the
  working directory "Install ripgrep at an absolute path", and a host rg on PATH answered instead; git history (and
  this entry's earlier versions) has the measurements. quaude's rg (libexec/rg-native.cjs, rg-regex.cjs,
  rg-walk.cjs, rg-types.cjs, rg-entry.cjs) now answers every argv the tools build as native's embedded rg does:
  judged byte for byte by test/fidelity/rg-differential.test.cjs (253 cells over three fixture trees, then the
  Bash tool's route through bash and zsh, a built quaude and naude, and a tripwire rg), and end to end by
  test/fidelity/agentic-grep-glob.test.cjs (a built quaude, 27 Grep, Glob and Bash-`rg` calls in one turn, every
  tool_result equal to native's, with no rg and with a tripwire rg on PATH): green on macOS arm64, NetBSD 11 arm64
  and Linux x64 (ubuntu:24.04, ugrep 5.0.0); CI's linux-x64-pty runs both. The Grep and Glob tools never run a host
  rg and never tell the model to install one; bun-shim's Bun.which('rg') answers quaude's own absolute path
  (RG_PATH, beside the binary, never created). The Bash tool's `rg` is quaude's tested rg unless the user installed
  one: upstream's guard defines its rg only when none is on PATH, and native does the same.
  The Linux end to end found what the gate could not: the 2.1.283 bundle on Linux spawns its Grep's rg with cwd
  /proc/self/fd/N and names a single file /proc/<its pid>/fd/N, and quaude's rg refused both as descriptor paths,
  failing every Grep there (RG-SPAWN-CWD, RG-PID-FD; Task 11). Left open:
  (1) rg-differential spawns every cell from a plain directory, so the bundle's own descriptor forms are judged
  only end to end; a cell kind handing the gate's "ours" a /proc/self/fd/N cwd would judge them cell by cell.
  (2) A host rg that sits AT RG_PATH (ripgrep installed in the very directory the quaude or naude binary is in) is
  what a route that execs the path for real would run; every spawn is answered by basename and the snapshot's rg
  runs quaude itself, so no known route reaches it. (3) Such a route that does meet ENOENT is worded by the
  bundle's own YE as "ripgrep not found on PATH. Install it ..." in system mode; no route is known to reach it.
  (4) WHEN THE TOOLS EXIST (read from the 2.1.283 carve, F4 review): upstream swaps Grep and Glob for `grep`/`find`
  via Bash when bash is available (`wa()`) unless `searchToolsOptIn` is set, which it is whenever `--tools` or
  `--allowedTools` names Grep or Glob; they are also kept under CLAUDE_CODE_ENTRYPOINT=local-agent and on Windows
  without Git Bash. `--allowedTools Bash,Grep` keeps Grep; `--disallowedTools Bash` still removes it. So most
  sessions reach rg through the Bash tool's `rg` (above) and grep/find shadows, not these tools.
- **`rg --version` was answered by ugrep's own version, so /doctor reported rg not working.** FIXED
  (grep-native Task 9, user ruling 2026-10-03): quaude's rg answers `--version`, `-V` and `--type-list`
  from libexec/rg-types.cjs, generated from the pinned native by scripts/gen-rg-types.cjs and held fresh
  by test/build-gates/rg-types-gates.test.cjs (rg-types-fresh: an upstream bump that moves rg's version or
  a type fails there, by regeneration, never a skip). The simd lines are rg's own per-architecture rule for
  the host (RG-VERSION-SIMD): aarch64 `+NEON` both (cfg constants); no lines on architectures rg has no rule
  for; on x86_64 the compile line linux-x64 native was measured printing (`+SSE2,+SSSE3,-AVX2`, a Xeon
  E5-1650 v2 container) and, as the NAMED EXEMPTION, that same set for the runtime line, which native reads
  from the CPU (an AVX2 CPU prints `+AVX2`). The bundle's probe reads only `ripgrep ` at the start.
  rg-differential's comparer forgives that one line on x86_64 hosts only (its third named normalization,
  scripts/lib/rg-probe.cjs, controller ruling 2026-10-04), so a linux-x64 CI runner with AVX2 is judged on
  every other byte. Unmeasured: darwin-x64 native's compile line (its default target may differ).
- **Deferred from the grep-native Task 4 review (2026-10-03):**
  - an applet's LEGITIMATE rc 2 (an rg-compatible error, with nothing printed) becomes
    quaude's refusal today; when the emulation owns the printers, rc 2 must be native's own
    (plan Task 6). FIXED (grep-native Task 6, RG-EXIT): a path rg cannot read is rg's own error
    on stderr (`rg: ./locked.txt: Permission denied (os error 13)`), the rest still searched and
    printed, exit 2, never quaude's refusal; native's literals in test/rg-native.test.cjs;
  - one carve reader shared by test/build-gates (see "readCarve has seven copies"), and one list
    of bun-shim's companions shared by the build sites (test/shim-companions.test.cjs derives
    COMPANIONS from bun-shim.cjs, transitively since rg-native.cjs gained rg-regex.cjs; the
    staging sites still each name all three);
  - a tjs probe that hangs (scripts/lib/text-probe.cjs runProbeOurs) is reported as "our probe
    failed under tjs (exit null)", which names neither the hang nor the timeout;
  - quaude's rg child (libexec/rg-native.cjs rgSpawn) holds the applet's stderr until exit (so a
    stderr maxBuffer fires late) and pushes stdout without backpressure; no 2.1.283 consumer is
    affected (review N3).
- **quaude's rg regex dialect: what ugrep-proposes / rg-regex-decides leaves open (grep-native
  Task 5b, 2026-10-03).** THE WRITTEN DIVERGENCE (the grep-native design's one in scope, restated at its close,
  2026-10-05): rg's Rust regex and ugrep's dialect cannot be made equal (leftmost-first against leftmost-longest
  alternation, `\b` and POSIX classes over UTF-8, measured in Task 5), so quaude never translates one into the
  other. ugrep only PROPOSES candidate lines, by a prefilter proved a superset of rg's matches; rg-regex.cjs (a port
  of regex-syntax 0.8.4 and regex-automata 0.4.7's Pike VM, its tables generated from native) DECIDES every line and
  every range as rg does; and what it cannot decide as rg does is REFUSED BY NAME (rc 2, the rule on stderr; the
  tools show the model an error), never answered differently. The gate's patterns are the dialect both read alike
  plus the hostile corpora the reviews ran (thousands of patterns, 0 diff). The refusals, each by rule, are below.
  ugrepMatches now decides every line ugrep proposes with
  libexec/rg-regex.cjs (rg's own matcher semantics over character data generated from native), so
  Task 5's dialect rows are native's on ugrep 7.8.2 and 5.0.0 alike (the task-5b report has the
  table). What remains, each by name:
  - REFUSED, by rule (rg-regex.cjs REFUSALS): `\p`/`\P` classes (no tables carried); `\A`, `\z`,
    `(?-m)` (measured: rg's line selection and its matches disagree for them, `\A` selects a line
    and reports no submatch); `(?-u)`; `(?x)`; `(?R)`; nested classes and `&&`/`--`/`~~`; non-ASCII
    group names; 100 levels of nesting; and every pattern rg itself rejects (rc 2: syntax, a `\n`
    without -U, a lone NUL, judged after single-character branches merge as rg merges them).
    Our refusal's text is not rg's own `regex parse error:` text; both reach the model as errors;
  - REFUSED WHERE NATIVE ANSWERS, conservatively: RG-RE-REFUSE-SIZE-LIMIT bounds regex-automata's
    NFA memory from ABOVE (no UTF-8 suffix sharing), so it refuses before rg's 100 MiB limit does
    for Unicode classes. First refusals, ours / rg's: `\w{752}` / `{2099}`, `\W{816}` / `{2251}`,
    `\d{10457}` / `{20465}`, `.{85668}` / `{104858}`, `(?:ab|cd){161817}` / `{416101}` (a literal
    and an ASCII class are exact). Exact would mean porting the UTF-8 compilers' caches and every HIR
    simplification. And the 50,000-state cap (RG-RE-REFUSE-SIZE) refuses `a{50001}`,
    `x{1,50000}`, `a{1000}{1000}`, which native answers;
  - RG-RE-REFUSE-LOOKBEHIND, at run time: `\B` and `\b{start-half}` one byte into a line that
    starts with a UTF-8 continuation byte, where native answers by where the line sits in its
    buffer (`\b{start-half}` on `\x80 x`: offset 1 reported when the line starts at byte 4, not at
    byte 2) and its line selection reads the line alone;
  - RG-RE-REFUSE-COST, at run time: one line may take 64 matcher steps a byte, plus 2^20. One search
    is linear (2 x states x positions), but the constant is the NFA's state count and rg's find_iter
    can search a line once per match, so a line is O(states x length^2) at worst. Steps a byte,
    measured 2026-10-03: ordinary patterns over a 5 MB slice of the pinned carve's one-line cli.cjs
    at most 12 (`\w+` 3.4, `"[^"]*"` 3.8, `[a-zA-Z_]\w*\(` 4.4, `import.*from` 5.0, `x|` 7.0,
    `[^,;]{20,}` 12.0); the pathological lines 194 (`[a-z]{1,64}@` over letters), 303
    (`.{0,100}needle`), 2,000 (`\w{2000}`), 12,500 (`a.*z|a`). Native answers every one in
    milliseconds. The budget scales with the line (a flat 2^24 refused ordinary patterns past about
    3 MB, review N1), so ordinary patterns on that 5 MB line answer under tjs in 3.7-4.7 s (`x|`,
    with 5 million matches, 11.8 s), and a pathological one refuses only after 64 steps a byte:
    `.{0,100}function` over the same 5 MB line refuses after 62 s under tjs (the async twin can be
    aborted meanwhile; the sync twin cannot);
  - ugrep, the proposer, stalls on some prefilters over a long line (7.8.2, a 5 MB line with no
    match): an unbounded repetition (`needle` 46 ms, `(?:.)*needle` over 20 minutes,
    `x(?:.)*needle` past 20 s), a counted repetition inside another (`(?:(?:.){0,16}b){2}` 1.6 s,
    `{4}` and beyond past 30 s; review round 3), and a wide window (`(?:.){0,k}needle` about linear:
    340 ms at 16, 696 at 32, 2,276 at 128). So a prefilter holds none of the first two, and no exact
    part heavier than 32 (rg-regex.cjs, THE PIECES RULE): it is the best piece every match must
    contain (`.{0,100}needle` proposes by `needle`, `(?:[^a]{0,16}b){16}` by `(?:.){0,16}b`);
  - FOR THE PRINTERS (Tasks 6/7; Task 6's -l, -c and standard printer DONE, RG-RE-MATCH-AT-
    UNTERMINATED-END and RG-TEXT-BOM measured per printer; --json is Task 7's): ugrepMatches returns the MATCHER's matches, including the one at
    the end of an unterminated last line (RG-RE-MATCH-AT-UNTERMINATED-END: `$` on `abc\nxyz`, native
    selects line 2 and prints submatches []); rg's printers do not print that match. And
    RG-TEXT-BOM: offsets are into rg's decoding of a file with a BOM (UTF-8 stripped, UTF-16
    transcoded the WHATWG way, `rgText`); the printers must slice lines from that same text;
  - FOR BINARY RULES (Task 8, DONE): the matcher splits lines at `\n` only, so a file rg reads in
    convert mode (a NUL as a line break) is decided again over rg's converted text (a plain literal's
    ugrep ranges stand: they are the same in both);
  - SPEED under tjs (this Mac, 2026-10-03), over this repo's 816 files, against native's counts:
    `function` 100 ms (native 57), `const` 118 ms (54), `require\(` 63 ms (29), `(?i)error` 148 ms
    (107), `a` (446,198 matches) 1.3 s (289 ms), `\w+` (1,538,276 matches) 11.5 s (658 ms). A plain
    literal takes ugrep's ranges as they are (RG-RE-LITERAL-RANGES); everything else is the Pike VM,
    about 1 microsecond a byte here, which is where `\w+`'s time goes. The async twin decides in
    slices of 65,536 steps and hands the event loop back every 20 ms, inside a line too, so the
    caller's abort lands within a slice (measured under tjs, mid-line on a 200 KB line: a 300 ms
    timer fired 13-15 ms late, and the search ended in the same turn).
- **quaude's rg answers -l, -c and the standard printer itself (grep-native Task 6, 2026-10-03):
  what is interim, what it refuses, what is unmeasured.**
  - THE WALK IS rg's (grep-native Task 9; it was ugrep's listing under today's flags, two ugrep passes
    per directory): libexec/rg-walk.cjs walks in JS by rg's ignore crate 0.4.23 and globset 0.4.15 (rules
    stated there, native literals in test/rg-walk.test.cjs: 94 rows, and linux-x64 native agreeing with
    darwin's on every one), and ugrep searches only the files it lists. A NAMED file skips the walk
    (RG-EXPLICIT-FILE).
  - THE DENY-RULE ANGLE (review M-1) is CLOSED for searches: the Grep tool's Read-deny `--iglob` shapes
    (`Vin`: `!/S`, `!/S/**` with `!/S` beside it, `!**/S`, `!**`, braces as `[{]`) are walked as rg walks
    any glob (RG-GLOB-DENY-RULES rows; `--glob '!private'` and `--iglob '!/private'` now exclude what
    native excludes). CLOSED for the Glob tool too (grep-native Task 10): `--files` is quaude's rg's own walk
    now (RG-FILES; RG-FILES-DENY rows for every shape), and the old ugrep/bfs listing that let a deny rule
    naming a directory list what native hides is deleted.
  - A NAMED special path is decided UNREAD (Task 7 review I1). /dev/stdin, /dev/std{out,err},
    /dev/fd/N and /proc/self/fd/N refuse by name (to native they are the rg child's descriptors;
    quaude's rg runs inside its caller, and opening /dev/fd/0 there froze the engine under a
    terminal), as do a FIFO, any character device but /dev/null, and a block device that opens
    (RG-REFUSE-SPECIAL-FILE): native reads each until it ends. A walked one is skipped by both
    (review M-2). /dev/null (by its resolved path) is an empty file and a socket's failed open is
    rg's per-path error (RG-SPECIAL-FILE, re-review N1); neither takes the rest of the search down.
    Accepted, not changed: /dev/fd/1 refuses where native says EACCES (review M4).
    NARROWED 2026-11-21 (RG-HELD-FD): 2.1.330's Linux Grep spawns rg for a single file it holds open
    with stdio[3] = that file and the target /proc/self/fd/3, so the by-name refusal failed EVERY
    single-file Grep on Linux (darwin never takes that route: the bundle's choice is a runtime
    platform branch, so the darwin suite was green). A descriptor name is now looked up in the call's
    descriptor table (the spawn's stdio; a command's rg its own) and one holding a REGULAR FILE is
    searched through it. STILL REFUSED, open: a descriptor holding a FIFO or a device (native reads it
    to its end; quaude's in-process rg would block its caller), and a descriptor the spawn never handed
    over (native: that fd's open error).
  - A UGREP PASS THAT FAILS refuses, whatever it printed first (re-review N3): the Grep tool shows
    rc-2 output to the model as the whole answer. Only ugrep's per-path warnings (`cannot read X:
    ...`, `X: No such file or directory`, naming a path it was given) are rg's own errors, the rest
    answered, rc 2.
  - ERROR TEXT IS LIBUV'S, NOT rg's strerror: CLOSED by grep-native Task 10's fix round 2 (review N1) for tjs on
    darwin, NetBSD and a glibc Linux engine; NOT on quaude's published Linux engine, which is static MUSL: there the
    words are musl's strerror, a NAMED DIVERGENCE (Task 11 review I1; stated in rg-native.cjs RG-ERROR-TEXT; 74 of
    errnos 0..133 differ, e.g. ELOOP "Symbolic link loop" for glibc's "Too many levels of symbolic links",
    ENAMETOOLONG "Filename too long", EIO "I/O error"). Closing it would mean glibc's table in our code, or a glibc
    engine. For tjs, the engine quaude ships: txiki-strerror.patch adds __tjs_fs_sync.strerror (the platform libc's strerror(3);
    engine-api-floor refuses an engine without it), and rg-native prints that text (RG-ERROR-TEXT; native rows per
    platform, darwin and linux; NetBSD's binding checked on the VM). Still libuv's wording under NODE (naude, the
    test runner): node exposes no strerror, a named divergence of the node engine. NAUDE IS PRODUCTION, NOT A TEST
    HOST: libexec/naude-entry.cjs materializes rg-native.cjs (and its companions) beside bun-shim, and bun-shim wraps
    node's own child_process, so every Grep and Glob call a naude user makes is answered by rg-native under Node,
    and its per-path errors read libuv's table: `Too many symbolic links encountered` for native's `Too many levels
    of symbolic links` (ELOOP), libuv's wording for ENAMETOOLONG and EISDIR, and `Unknown system error -102 (os
    error 102)` for an errno libuv cannot name (macOS's EOPNOTSUPP on a socket). stderr only; the Grep tool shows
    the model rc-2 output, but these lines are per-path messages beside the answer. Listed among the named
    exceptions in the grep-native constraints (2026-10-04). Closing it needs a libc strerror under Node (an addon,
    or the text carried by the error), not a table here. NOT CLOSED ON WINDOWS, and
    unmeasured there: rg built for Windows does not print the C library's text. Rust's std formats an OS error with
    FormatMessageW and the raw Win32 code (`The system cannot find the file specified. (os error 2)`, `Access is
    denied. (os error 5)`); quaude's rg prints the MSVC CRT's strerror with the CRT errno libuv mapped the Win32
    error to (`No such file or directory (os error 2)`, `Permission denied (os error 13)`). libuv has already lost
    the Win32 code when JS sees the error, so the strerror binding cannot reach native's text there; matching it
    needs the Win32 code carried up from libuv. No native rg row has been recorded on Windows. What it said before (re-review
    N2; stderr only, which the Grep tool never shows the model): `Too many symbolic links encountered` where native says `Too many levels of
    symbolic links` (ELOOP), `i/o error` with no `(os error 5)` for EIO, and libuv's wording for
    ENAMETOOLONG and EISDIR; an errno libuv has no name for (EOPNOTSUPP on a socket, darwin 102)
    reads `Unknown system error -102 (os error 102)` where native says `Operation not supported on
    socket (os error 102)`; ENXIO (a socket's open on Linux) is libuv's `No such device or address`,
    which is Linux's strerror but not macOS's `Device not configured`. The fix is the engine's
    strerror, not a table here.
  - THE SYNC TWIN'S BOUND reaches every spawn (ugrep --version included) and is checked before each
    file is read; one read, once started, runs to its end (review M-2).
  - BINARY FILES ARE rg's LINE BUFFER'S (grep-native Task 8; RG-BINARY-QUIT, RG-BINARY-CONVERT,
    RG-BINARY-MMAP replace the interim RG-BINARY-QUIT-FIRST-READ): see the entry for Task 8 below.
  - REFUSED BY NAME, never passed to ugrep: every flag outside the set a search reads (-l -c -i -s
    -n -N -H -I -0 -o -. -A -B -C -M -e -g -j, their long names, --iglob --no-ignore --no-hidden
    --case-sensitive, and since Task 10 -U/--multiline, --multiline-dotall, --files, --sort/--sortr), so
    -S/--smart-case, -w, -F, -v and the rest; more than one -e;
    an rg with no path (rg then reads stdin or walks `./` by what its stdin is). A number flag that
    is not a number is rg's own usage error, its text measured.
  - STDIN (target `-`) is decided by the matcher alone, every line, no ugrep: about 1 microsecond a
    byte under tjs. A caller whose stdin slot is not a pipe ('inherit', 'ignore') gives quaude's rg
    nothing to read, where rg would read an inherited stdin.
  - THE SYNCHRONOUS TWIN (spawnSync, execFileSync) is bounded by the caller's timeout (each ugrep run
    gets the time left; each slice of deciding checks it; ETIMEDOUT as node reports it), and per
    line by RG-RE-REFUSE-COST with or without one. 2.1.283 reaches rg through no synchronous surface.
  - THE ASYNC TWIN asks `ugrep --version` without blocking (ugrepCapabilitiesAsync): measured in a
    noble container, the synchronous probe held the loop ~300 ms on a first search.
  - UNMEASURED ON WINDOWS: a walked file's path joins its target with `/` (Rust's Path::join gives
    `\` there), and a path's error text is the MSVC CRT's strerror with the CRT errno (`No such file or
    directory (os error 2)`), where rg built for Windows prints FormatMessageW's text with the raw Win32 code
    (`The system cannot find the file specified. (os error 2)`, `Access is denied. (os error 5)`): see "ERROR
    TEXT IS LIBUV'S" above.
- **quaude's rg prints --json itself (grep-native Task 7, 2026-10-04): what it leaves to later tasks.**
  The Grep tool's content mode is answered, message for message (RG-JSON and its siblings in
  libexec/rg-native.cjs); driven end to end through the real 2.1.283 bundle under tjs, its
  tool_results equal native's up to rg's own (nondeterministic) file order. Left:
  - (DONE, Task 8) `binary_offset`, a named binary's line breaks at NUL and a walked file's quit:
    RG-BINARY-*, the entry below.
  - A NAME THAT IS NOT UTF-8 refuses the search by name (RG-REFUSE-NAME-NOT-UTF8, grep-native Task 9),
    where Linux native lists it (`./f\377`, measured in a bookworm container) and names it `{"bytes": ...}`
    in --json. Carrying it as bytes needs the engine: node-shim's readdir hands over strings (tjs's
    FSS.readdir decodes d_name; node decodes unless asked for buffers), its open takes a string, and
    ugrep's file list is argv (strings on both engines). Needs: a bytes readdir and open in the tjs sync
    binding, and the match pass for such a file decided by the matcher alone. APFS will not create such a
    name (EILSEQ), so on macOS the test skips naming it.
  - SPEED, -l over a repository: `-l e` over this repo takes 2.5 s under tjs where native takes 35 ms
    (Task 8 review, pre-existing): every file's matches are found and decided before rg's first-match
    stop is applied.
  - SPEED: linear, and bounded by the caller's maxBuffer and event loop since Task 7 review I2 (the
    search stops printing past execFile's maxBuffer; the async twin hands the loop back at least
    every 20 ms while it reads ugrep's records, decides and prints). Before that the whole answer
    was built first, holding the loop: under tjs with the Grep tool's execFile options, `--json ''`
    over 200,000 lines blocked 20.3 s (the 20 s timeout could not fire). Still slow beside native
    (~100 ms each): that case takes 12.9 s with a 138 ms longest gap; every match of a 5 MB line
    3.4 s (32 ms); `--json -n e .` over this repo 7.0 s (77 ms); `-o -n e .` 9.4 s (44 ms).
- **quaude's rg walks as rg walks (grep-native Task 9, 2026-10-04): what is measured, what is not.**
  libexec/rg-walk.cjs (ignore crate 0.4.23, globset 0.4.15, read from the crates; rules stated there) and
  libexec/rg-types.cjs (type table and version text, generated from native). rg-differential: 118 -> 42
  of 184 cells differ, every one Task 10's (-U 24, Glob's --null 18).
  - WALK ORDER (ruling G15), measured 20 runs each: -j1 is native's order exactly, 20 of 20, on APFS (this
    Mac) and overlayfs (bookworm container); quaude's rg prints it, and rg-differential now JUDGES order
    on six -j1 cells (compareRg forgives order only for a parallel walk). The parallel walk's order is
    NOT fixed on either: on this Mac a small tree (one directory, or top/tree) gives the LIFO-over-readdir
    order 20 of 20, which quaude's rg prints, but the root of a many-directory tree gives 19-20 orders in
    20 runs; on a 12-thread Xeon in the container even small trees give 5-15 orders (commonest 3-7 of 20).
    G15's "modal order" holds for small trees on macOS only; the normalization stays for parallel cells.
    ONE behaviour everywhere: a one-CPU host runs native rg on one thread (available_parallelism, a
    performance choice), and quaude's rg still walks as the parallel walk's LIFO.
  - IGNORE-FILE ERRORS: a line of an ignore file that does not parse is skipped and named on stderr
    (`rg: ./.gitignore: line 2: error parsing glob '[z-a]': invalid range; 'z' > 'a'`, several joined
    with newlines), rc unchanged; one in an ancestor's file is an error (rc 2); a line that is not UTF-8
    ends that file silently. All measured and pinned (RG-IGNORE-FILE-ERRORS).
  - .git/info/exclude through a worktree's `.git` FILE (gitdir + commondir) follows dir.rs; the review
    measured real worktrees (absolute and relative gitdir, commondir) byte-equal to native.
  - FOUND IN REVIEW, FIXED (Task 9 fix round 1): an ignore file's UTF-8 BOM is part of its first line to rg
    (TextDecoder had dropped it, so `<BOM>*.log` excluded what native lists); several roots share the
    ancestors' matchers the previous root built (dir.rs's cache), so `-j1 sub docs .` lists docs/a.md as
    native does. In PARALLEL the roots race to build those ancestors and native's file SET varies (two sets
    in 30 runs, 12/18 and 14/16): quaude's rg gives -j1's sharing, but a root that is no directory (a file, a
    missing path) drops the chain ON ONE THREAD ONLY; the parallel walk never drops it (CORRECTED, Task 10
    Step 0, ruling G26: `-l needle sub nosuch docs` lists docs/a.md 12 of 12 in parallel, never under -j1;
    quaude's rg had dropped it in both).
  - SPEED (fix round 1, review I-2): under tjs a walk of 20,000 files in 2,000 directories (local disk,
    warm) takes ~1.0 s (2.3-2.6 s before an ASCII path skipped the UTF-8 encode); `-l` over it 2.1 s sync;
    the async twin's longest loop gap 75 ms (700-800 ms before the BOM sniff yielded in slices). Over this
    repo `-l --hidden --glob !.git needle .` 154 ms warm (283-304 ms before; native 30 ms; the first, cold run
    of the day took 20 s on this NFS checkout). CORRECTED: the 22 s walk over this
    checkout that this entry first gave was a COLD NFS cache, not the walk; native's own cold `--files
    --no-ignore --hidden` over it took 10.7 s, warm 0.36 s (review). Still open: node-shim's opendirSync
    reads each entry's type with an lstat (the engine's sync readdir returns names only); d_type from the
    engine's readdir (libuv has it) would drop one syscall an entry.
  - UNMEASURED ON WINDOWS: rg joins walked paths with `\` (Path::join), treats FILE_ATTRIBUTE_HIDDEN as
    hidden, and strips ignore-file roots by path component (not bytes); quaude's rg joins with `/`, hides
    dot names only, and strips by bytes. Real platform facts in rg's source, to be measured on a Windows
    native before they are copied (test/rg-walk.test.cjs skips there, saying so).
  - --type-add, --type-clear, --ignore-file, the --no-ignore-* flags but --no-ignore-vcs, --no-require-git,
    --max-filesize, --one-file-system are refused by name. CORRECTED (Task 10 fix round, review I-1): this said
    "no upstream tool passes them" of --max-depth, --follow and --no-ignore-vcs too, and 2.1.283 passes all three
    in production (orphanedVersionGlobExclusions, rt and the sandbox scan: --max-depth; the FileIndex fallback
    outside a repo: --follow and --no-ignore-vcs; and, found in fix round 2 (review N2), the environment scan
    eo(): --no-messages, --max-filesize, --no-heading, --color=never, now RG-NO-MESSAGES and RG-MAX-FILESIZE). Task 10 had made it worse: the old translation answered
    --max-depth, quaude's rg refused it, and upstream cached [] (orphaned plugin versions went unexcluded from
    Glob and Grep; rt listed nothing). All three are walked as rg walks now (RG-WALK-MAX-DEPTH, RG-WALK-FOLLOW,
    RG-NO-IGNORE; 24 native rows), and test/build-gates/rg-carve-argv-gates.test.cjs (guard
    rg-carve-argv-answered) reads EVERY rg argv the carve builds and requires it answered, never refused. Fix round
    2: it first read only `["--files"` arrays and missed eo(); it now finds the bundle's rg RUNNERS by structure
    (bD, NQ, dTo, jv, oX in 2.1.283) and reads every array or array variable they are called with (44 shapes).
- **quaude's rg under -U, its \n refusal, and --files for Glob (grep-native Task 10, 2026-10-04).**
  rg-differential is GREEN: 0 of 184 cells differ (42 before: -U 24, Glob's --null 18), only the named
  normalizations; proved to bite (a listing left unsorted: 10 Glob cells; --multiline-dotall ignored: the 9
  -U cells). Fix round: 253 cells (three more -U variants and root's sp.txt), 0 differ. Rules stated in libexec/rg-native.cjs ("rg's multi-line search", "rg --files"), native rows in
  test/rg-multiline.test.cjs (379; the first 374 equal to linux-x64 native too, and ours there) and
  test/rg-files.test.cjs (46; linux-x64 equal). The real bundle end to end under tjs vs native (one canned
  mock): Glob x3 and Grep count/files_with_matches (multiline too) byte-equal; multiline content equal but
  for file order, rg's own parallel walk order (the gate's named normalization).
  - THE GATE'S MULTILINE COVERAGE was one pattern (`one.beta`): a mutation of lines::locate passed it. FIXED in
    the fix round: `needle.`, `^\w` and `ab|^c.d` (with root's sp.txt) are gate variants, and on a scratch copy
    the locate, merge and slice mutations name 7, 9 and 2 cells.
  - SPEED UNDER -U (tjs, this Mac, warm): a 3.9 MB file of 130,000 two-line blocks, -c 5.1 s (native 40 ms),
    --json 8.5 s (native 130 ms); the same size with 60 blocks 340 ms; -l 320 ms. Linear and bounded (one step
    budget per file, RG-RE-REFUSE-COST; the async twin yields every 256 finds and inside a long one: its longest
    loop gap stays under 600 ms on that file, it was 4.6 s before; execFile's timeout and maxBuffer end it).
    Not optimised: profile the slow box first. FIXED in the fix round (review I-2): many matches on ONE long line
    were QUADRATIC (each located from its line's start: a 1 MB minified line stepped back over 23.3 GB, 7.6 s
    under node, native 0.8 s); each search now covers only the bytes since the last match (51 ms; counted test).
  - A multi-line search reads each file whole, as rg does (memory as the file's size).
  - RG-MULTILINE-PRINTED refuses where a match the printers find again reaches past the block rg's searcher
    gave it: native's --json PANICS there (`rg -U --json 'a|^b|b\nc\nd'` over `ab\nc\nd\n`: "range end index 6
    out of range for slice of length 3", no exit status; measured in the fix round); -c, -l, -o and the standard
    printer answer it, ours as native's.
  - -U with a pattern the LINE searcher answers, over a NAMED binary, is RG-MMAP-EVERYWHERE's divergence
    (three such rows differed on macOS); the -U rows name no binary for line-mode patterns, P8 pins it.
  - REFUSED BY NAME: --sort/--sortr path, accessed, created (no upstream tool passes them); --files over `-`;
    --files naming no path. The last of --files, -l, -c and --json decides the mode, as ripgrep 14.1.1's
    Mode::update lets any mode override (its comment says otherwise; measured).
  - THE OLD TRANSLATION IS GONE for a spawned rg (bun-shim's _rgTranslate and rgFilesToListing deleted),
    and since grep-native Task 10c for the shell's too (rgToUgrep and rgShadowBody deleted: the Bash tool's
    `rg` is libexec/rg-entry.cjs).
  - Windows path spelling for --files is unmeasured, as the walk's is.
- **quaude's rg's binary detection is rg's line buffer (grep-native Task 8, 2026-10-04).** Read from
  grep-searcher 0.1.14, encoding_rs_io 0.1.7, grep-printer 0.2.2 and ripgrep 14.1.1's hiargs.rs, every
  rule measured against native 2.1.283 on darwin-arm64 and linux-x64 (test/rg-native.test.cjs P8 rows;
  a scratch differential of 561 darwin and 374 linux cells over NUL positions, peeks, BOMs, UTF-16
  chunks, buffer growth and context: 0 differ before the ruling below; 334 of the 561 differed before;
  the review's 1,665 darwin and 1,110 Linux-native hostile cells: 0). rg-differential's binary cells
  (late.dat 10 content + 4 count, early.dat 7 content) are equal now (139 -> 118 findings).
  - RG-BINARY-QUIT (a walked file): the 64 KiB fills (the 3-byte BOM peek as the first read; the
    UTF-16 decoder's 8 KiB reads; the buffer tripling for a long line; the roll keeping context lines)
    and the fill that meets the first NUL ending the search. -c prints nothing for a file with a NUL.
    -l reads a walked file only up to the fill that decides it (a prefix, doubled until it does: review
    I-1; reading it whole failed for a 3 GiB file and took an 800 MB log to 851 MB of memory).
  - RG-BINARY-CONVERT (stdin; more than 10 paths, or a path that is not a regular file, `-` included;
    a file with a BOM): NUL as a line break. A pattern that is not a plain literal is decided again over
    that text with the matcher alone (every line): about a microsecond a byte under tjs, for such a file
    with a NUL only.
  - RG-BINARY-MMAP + RG-MMAP-EVERYWHERE (**user ruling 2026-10-04**): up to 10 named regular files are
    answered as rg searching a memory map, a NUL inside its line, on EVERY host. Native rg maps them
    everywhere but macOS, a clause its own source calls a guess (grep-searcher 0.1.14 mmap.rs:73-75, "I
    guess memory maps on macOS aren't great. Should re-evaluate."). So on macOS a named binary's answer is
    Linux native's (early.dat: lines 1 and 3, bytes_searched 19, where macOS native says 1 and 4, 40): the
    ONE written platform divergence, stated once in scripts/lib/rg-probe.cjs MMAP_EVERYWHERE with both
    natives' literals. rg-differential judges its 8 cells on macOS against Linux native's answer and
    requires macOS native to still print its recorded one; its control plants a byte off and a stale
    record, and both are named. The P8 rows keep the 7 darwin rows that differ as P8_MACOS_DIVERGENCE.
    The 10-path cap is pinned by Linux-native rows for 10 and 11 named files.
  - RG-STDIN-ALL-THERE: stdin is read as if all of it had arrived (the BufReader's 8 KiB, then as much
    as fits), ONE behaviour everywhere, and a NAMED macOS PIPE-CAPACITY DIVERGENCE (corrected 2026-10-04,
    Task 8 re-review; it was first written up as "a race"): a macOS pipe holds 64 KiB, so a one-shot
    writer's data reaches native there 64 KiB first (20 of 20 in the re-review across spawnSync, spawn,
    4 KiB chunks and `cat |`; 15 and 18 of 20 re-measured under spawnSync, the rest whole), a file
    descriptor as stdin reads whole (10 of 10), and only a writer that pauses varies; Linux reads it whole
    (40 of 40). test/rg-native.test.cjs P8_MACOS_PIPE_DIVERGENCE keeps macOS native's literal beside the
    Linux row, and a darwin test requires macOS native still to print it, so a change there is noticed.
    Only the standard printer's stop over more than 8 KiB of stdin depends on it. NetBSD, Windows and
    Haiku pipe capacities unmeasured.
  - The fills scan back with the engine's lastIndexOf (a JS byte loop over a 55 MB minified bundle held
    the event loop 761-1011 ms under tjs: review I-2); each byte is stepped over at most max(-A, -B) + 2
    times (worst measured 1.98).
  - NOT MODELLED, named: (1) rg's line buffer belongs to a searching thread and keeps its grown size
    for the next file that thread searches (measured: under -j1, a file with a 100 KB line before a
    file whose NUL lies at 70 KB hides the second from -l; alone, it is listed); quaude's rg starts
    every file at 64 KiB. In the parallel walk which thread searches what is native's own
    nondeterminism; under -j1 quaude's rg now walks in rg's order (Task 9), but carrying the size
    needs every walked file READ up to its longest line, the ones ugrep finds no match in too (rg grows
    its buffer on any long line it reads, matching or not), which is a whole-tree read the bundle never
    asks for (no upstream tool passes -j1). Left until something passes -j1. (2) A UTF-16 read that the line buffer's room cuts short
    (a line longer than about 52 KB of text) is taken to end on a whole character; encoding_rs's
    exact cut is unmeasured.
  - FOUND, not this task's: -l over a file with millions of a LITERAL's matches asks ugrep for every
    match (RG-RE-LITERAL-RANGES' range format), and past RG_MAX_BUFFER (256 MB of records) the search
    fails (an 800 MB log with `needle` on every line: rc 2, before and after Task 8); rg stops at the
    first. And ugrep reads a 3 GiB file to its end for -l (3.9 s) where rg answers from its first fill.
- **node-shim's sync stat has no dev, ino or rdev: an engine gap. FIXED** (6d43ee6 engine, 3008358
  bigint; ruling G18, 2026-10-04). The sync stat/lstat/fstat (txiki-sync-stat-identity.patch) now
  answer from libuv's uv_stat_t, as the async tjs.stat and node's statSync do, and hand JS every
  field exactly (64-bit fields as BigInt, times as sec + nsec); node-shim builds Stats and, for
  `{ bigint: true }`, BigIntStats with node's arithmetic. test/node-shim-fs-stat-identity.test.cjs
  judges every field of a file, a hard link, another file, a directory, a symlink, a FIFO, a
  socket, /dev/null and /dev/zero through every stat call, both ways, against host node: red
  2466 of 3450 answers, now 0 (darwin-arm64). The engine-api-floor refuses an engine without it,
  and node-shim refuses one at its first stat (ERR_CLODE_ENGINE_FLOOR) instead of reporting zeros.
  OTHER LEGS (round 2, 2026-10-04): the engine rebuilt and the identity, throwIfNoEntry,
  engine-floor and stat-types tests all GREEN on NetBSD 11 arm64 (VM, node 24.18.0; before: 2620 of
  3450 answers differed, incl. a regular file's rdev, NODEV, as 0 where node has
  18446744073709552000 / -1n) and on Linux x86_64 (node:24.21.0-bookworm container; before: 2492 of
  3450). The identity test now judges a directory fd and a socket fd too, and can judge win32 for
  the files, directory and (privilege permitting) symlink. CORRECTED (round 3): un-skipping it
  ran nothing, since it skips without an engine and the only Windows jobs with one (ci.yml's
  windows-amd64/arm64 engine jobs) ran just node-shim-roundtrip and node-shim-agentic; suite.yml
  has no engine. Those two jobs now also run node-shim-fs-stat-identity and node-shim-os-devnull,
  so the next push is their first Windows run. Not yet seen green there.
  CONSUMERS, driven through the real 2.1.283 graph (scratch probe: the staged cli.cjs with its
  entry swapped for a module that imports the chunk and calls the bundle's own function; node,
  quaude now, and quaude before = the old engine + old shim), all now equal to node:
  - git worktree commondir identity (g3e): a directory whose .git names another worktree's gitdir
    is rejected; before, accepted as that worktree (bigint ignored, so `0 !== 0n` and ino 0 === 0);
  - the approval-bound reopen (xan, identity from XOt): an approved file replaced by a link to
    another file is refused ("Refusing to read ...: its symlink resolution changed"); before, the
    other file's content was read;
  - the plugin-eval credentials reader (Ip): /dev/zero refused, "it is a device, whose content
    cannot be inspected"; /dev/null skipped (null); a regular mock file read. Before, /dev/zero was
    skipped as if it were /dev/null;
  - M8 / dirSync's stamp (jD): /dev/null stamps `nulldevice`, /dev/zero `special`; before, both
    `undigested` with 0:0 identities. It also needed os.devNull (06316f4): with only the stat
    fixed, both still stamped `undigested`;
  - the staging-dir checks (f$o, vft, h5n): a staging dir replaced after it was recorded is
    refused (StagingDirTamperedError); before, allowed. Yin's check was not separately driven.
  Not a committed gate: those functions' names and chunks are minified and move with every pin,
  so the gate is the field-level tests above; the probe is the way to re-drive them.
  STILL OPEN from the round 2 review (each to MEASURE where it lives):
  - CLODE_TARGET_TEMPLATE is not probed for this binding: a stale TARGET engine (cross-build)
    passes the front door and fails at its first stat at runtime (loud, ERR_CLODE_ENGINE_FLOOR);
  - uid/gid >= 2^31 are unexercised (now read unsigned, as node does; macOS's nobody is the case);
  - Windows: libuv codes this file does not map now surface as errno 4xxx (EUNKNOWN) where the CRT
    gave its own errno;
  - Windows semantics to measure on CI: lstat no longer follows a reparse point; fstat goes through
    uv_guess_handle, so a NUL stdin no longer reads as S_IFCHR / a TTY (check
    libexec/node-shim/internal/terminal-fd.cjs and anything else deciding "is a TTY"); stat now
    converts UTF-8 to UTF-16 while open and readdir stay on the ANSI CRT, so stat and open can
    disagree about a non-ASCII path.
- **An unhandled rejection exits 0 under node-shim; node exits 1** (noticed 2026-10-04, ruling G18).
  libexec/node-shim/loader.cjs's 'unhandledrejection' listener prints the reason and calls
  preventDefault(), and with no process listener the program then ends with status 0. A test that
  trusts the exit status alone passes on an empty stdout (node-shim-fs-stat-identity now also
  checks that stdout is there). Measured: `Promise.reject(new Error('boom'))` under the loader,
  rc 0; node 24, rc 1.
- **A throw in a raw-timer callback does not reach process.on('uncaughtException')** (round 3
  review of ruling G18, 2026-10-04). node-shim's own pollers schedule on the engine's timer
  (`__shimRawTimer`, see fs.cjs _pollerSchedule), not the loader's wrapped setTimeout, so a throw
  there ends the process with the engine's stack and status 1 instead of being routed to the
  program's 'uncaughtException' listeners as node routes every timer throw. Measured with
  test/node-shim-fs-engine-floor.test.cjs's program: its listener never ran; ce62732 relies on the
  process ending loudly instead. A general divergence from node, not specific to the floor error.
- **NEXT PIN BUMP WALL: upstream 2.1.289 dies under quaude at `new Intl.ListFormat(...)`**
  (`TypeError: not a function`, chunk-2df325cf.js, the plugin-name check), and the unhandled
  rejection that follows exits 0 with an empty stdout (the entry above). Reported by the round 2
  review of ruling G18; not reproduced here.
- **A credential handed over an inherited fd, on Linux: PASSES** (round 2, 2026-10-04; was an
  acceptance to run). fdauth.cjs, a canned mock token on fd 3 from a socketpair, against a mock API:
  in a node:24.21.0-bookworm container native linux-x64 2.1.283 and quaude each made 2 requests, 1
  carrying the fd's token, and printed the canned answer; on NetBSD 11 arm64 quaude the same (no
  native there). Original note: The 2.1.283 bundle's
  CLAUDE_CODE_{API_KEY,OAUTH_TOKEN,GATEWAY_TOKEN,WEBSOCKET_AUTH}_FILE_DESCRIPTOR reader takes an fd
  that fstat calls a socket directly, and otherwise opens `/dev/fd/N`. Before eba6c57 node-shim's
  fstat called no fd a socket, so quaude always took `/dev/fd/N`; on macOS that works for a pipe or
  socket (measured end to end, a canned mock token on fd 3 from a socketpair: native and quaude
  both send it, before and after the fix), but on Linux opening /dev/fd/N of a socket fails
  (ENXIO), so the credential would be lost. Driven on macOS only (scratch fdauth.cjs); run the
  same on Linux (and NetBSD) with a canned token, never a real one.
- **The Grep tool's files_with_matches ORDER differs from native's under quaude: node-shim's stat
  had whole-second mtimes** (FIXED: the stat half by 6d43ee6, mtimeMs now carries the nanoseconds, equal
  to node's; RE-DRIVEN END TO END in grep-native Task 10 (ruling G12): the real 2.1.283 bundle under tjs
  against native, one canned mock, a tree of sub-second mtimes: the Grep tool's files_with_matches (plain
  and multiline) and the Glob tool's `--sort=modified` listings are byte-equal to native's; and
  test/rg-files.test.cjs lists files written within one second in native's order under tjs) (found driving the real 2.1.283 bundle end to end, grep-native Task 6,
  2026-10-03). The tool sorts -l's files in JS, newest mtime first, then by name; node-shim's
  Stats carries `mtimeMs` at second resolution (libexec/node-shim/modules/fs.cjs: FSS.stat exposes
  only st_mtime, a documented divergence), so two files written within one second tie and sort by
  name. Measured: a.txt then sub/b.txt written a moment apart; native's tool_result lists
  `tree/sub/b.txt` then `tree/a.txt`, quaude's `tree/a.txt` then `tree/sub/b.txt` (count mode,
  which keeps rg's order, was byte-equal). The Glob tool's `--sort=modified` (the plan's Task 10) leans on the same mtimes. Fix
  in the engine's stat (nanoseconds), not in rg; Task 11's end to end will show it.
- quaude's rg plumbing, deferred from the Task 5 review (2026-10-03): the sync ugrepMatches
  reports a run that hit its maxBuffer (ENOBUFS) as "could not be run", and the async twin
  buffers without any cap (M4); ARGV_BUDGET counts only the file names, not the pattern, against
  Windows' 32,767-character command line, so a pattern near that size overflows it (M6).
- **Upstream's rg shadow is guarded by `if ! (unalias rg; command -v rg)`**, so with a host rg
  on PATH the snapshot defines no rg function, and Bash `rg` runs the host rg. That is the
  shell-path exception to "a host rg is never called" (rg-divergence), and it is not changed
  here.
- **The two older fixtures' labels do not match the carves.** snapshot-execpath.sh says 2.1.179
  and snapshot-installpath.sh says 2.1.185, and both spell `"$@"`. The 2.1.185 carve on this
  box writes `${1+"$@"}`. Treat them as hand-shaped, and prefer snapshot-2.1.283.sh.
- **The real-bfs find-semantics rows skip on the dev Mac and on CI.**
  test/shadow-upstream-flags.test.cjs "the rewritten find applies upstream's regex type"
  needs a bfs with Oniguruma. The dev Mac's pkgsrc bfs has none, and CI's apt bfs 3.1.2
  predates bfs 3.3's regex types. They last PASSED on NetBSD 11 arm64 (pkgsrc bfs 4.1.3,
  node 24.18.0), on 2026-09-27: the whole file 14/14, find-without-oniguruma 9/9 and
  shadow-keeps-the-shell 22/22. Nothing runs them daily.
- **test/fidelity/agentic-tools.test.cjs checked the whole body, as B1 and B4 did. FIXED
  (f4d763d)**: the Grep, multi-turn and hook rows read the tool_result. The Grep row then went
  red, for the reason in the Grep-tool item above.
- **quaude's Agent tool: too many captures. A subagent never finished under quaude from
  2.1.278 on. FIXED (4d0a067, 00591cf)**: the artifact-lead scrubber's builder
  (bracketedLeadScrubPattern) spells a constant list (24 phrases, 104 words, 554 letters) with
  one atomic separator, and so one capture group, per letter gap and word gap: 559. QuickJS
  allows 254, and its capture index is a byte in the regexp bytecode, so the engine route was a
  bytecode format change. The LEAD-SCRUB-POSSESSIVE graph hook builds each separator
  possessively, with no group (the equivalence argument is in libexec/extract-claude-js.cjs).
  test/fidelity/lead-scrub-equivalence.test.cjs runs the real carve's builder inside native Bun
  and the hooked one under quaude: identical over 7055 inputs, while a backtracking joiner
  differs on 30. The pattern was read on EVERY turn, not only when a subagent completed: a plain
  -p turn logged `SyntaxError ... at RegExp (native) ... at get lead` twice and a Task turn six
  times, and the harness-content scan of the model's text never ran. subagent-diff now passes on
  the subagent's answer and holds quaude's --debug-to-stderr log free of refused RegExps.
  - Repro, the engine alone (still true): `"$CLODE_TJS" eval 'try { new RegExp("(a)".repeat(255))
    } catch (e) { console.log(String(e)) }'` prints `SyntaxError: too many captures` (254 groups
    compile); `node -e 'new RegExp("(a)".repeat(255))'` is silent.
- **The rewritten scrub pattern was compiled again for every assistant reply, about 8 s a
  reply on an emulated G4. DONE (REGEXP-REUSE-SAME-FLAGS, 2026-09-28)**: the engine now reuses
  a RegExp's compiled bytecode when it is rebuilt with the flags that bytecode was compiled
  with (spike/quickjs/patches/quickjs-ng-regexp-reuse-same-flags.patch, whose header states the
  invariant; test/engine-regexp-reuse.test.cjs). DECISION (user, 2026-09-27): "Engine patch:
  reuse compiled regex", over a shim override of `RegExp.prototype[Symbol.matchAll]`.
  - The cause. The pattern is 1,557,878 characters (native's 879,796: each separator's class
    appears twice). The harness-content scan (`BAt()`, chunk-wyjbafrm) runs `text.matchAll(re)`
    for every text block of every assistant message against every pattern in its table, and
    `RegExp.prototype[@@matchAll]` always constructs its species copy WITH the flags, while
    `js_regexp_constructor` reused bytecode only when the flags argument was undefined. V8 and
    JavaScriptCore cache compiled patterns.
  - The patch: 56 added lines at the RegExp constructor, no format change. It parses the flags
    exactly as `js_compile_regexp` does and reuses only on an exact match with the bytecode's
    flag bits; anything else compiles as before, so refusals throw from the unchanged code. It
    takes the bytecode BEFORE `ToString(flags)`, which can run JS that recompiles the source
    RegExp in place. The test's semantics half compares the clone with the uncloned RegExp over
    26 patterns and 17 texts (3,402 checks) and the edge cases with node; two deliberately wrong
    builds (reuse regardless of flags; take the bytecode after ToString) each fail it.
  - darwin-arm64 (tjs, 2026-09-28): a `matchAll` of the rewritten pattern 131 ms before, 0.01
    ms after; the tag-scrub patterns 23 and 22 ms before, 0.01 ms after. A clone with other
    flags still compiles (132 ms). Against the canned mock, 3 interleaved runs each: the gap
    between reply requests fell from about 0.65 s to 0.27 s (the first, 1.12 to 0.75 s); a
    5-reply turn took 10.1 s before and 8.4 s after (medians), a plain turn 7.7 and 7.0 s.
  - EMULATED G4 (the Tiger PPC VM: qemu mac99 TCG, Mac OS X 10.4.11, 1 CPU, not real hardware),
    quaudes cross-blobulated from this tree onto the 0.20260831.1 release's darwin-ppc engine
    (before) and onto a darwin-ppc engine built with the patch (after):
    - a `matchAll` of the rewritten pattern 4.06-4.08 s before, 0.13-0.73 ms after; the
      tag-scrub ones 0.71 and 0.61 s before, under 0.5 ms after. A darwin-ppc engine built
      from this tree WITHOUT the patch measured as the release engine did (3.6-4.3 s), so the
      release engine is a fair before;
    - the gaps between reply requests: 64.3, 40.3, 41.4, 39.3 s before; 42.3, 16.8, 17.9,
      16.9 s after, about 23 s less per reply (before the lead-scrub hook they were 33.7, 32.1,
      33.4, 30.6 s, so replies are now faster than before the hook: the tag-scrub patterns
      were being recompiled too);
    - a 5-reply turn (--debug) took 367.5 s before and 265.6 s after; a plain `-p` turn 203.5
      and 208.3 s before, 199.0 and 196.7 s after. The before 5-reply run logged "Streaming
      stall detected: 30.4s gap between events"; the after run logged none.
  - Still paid: the two one-time compiles of the rewritten pattern (`lead` itself and the scan
    table's clone, `KTo`: `new RegExp(t.source, t.flags)`, a string source that must compile),
    about 8 s per process on the emulated G4 and 0.26 s on darwin-arm64.
  - How the darwin-ppc engine was built, since `docker pull` of the pinned
    gcc-powerpc-apple-darwin8 image no longer fits ultimate-hat's daemon disk (18G, 5.5G free;
    one layer holds a multi-GB gcc build tree a later layer deletes): the image's 16 layers,
    each digest-checked, were extracted into a helper container without /home, whiteouts
    applied in order, then chrooted into for `./build.sh --only engine.compile --needs assume`
    with the darwin-ppc leg's environment, over a tree whose source and bytecode phases ran
    on the dev Mac (as CI's exec=cross step does).
- **A tag-scrub pattern sits three capture groups under QuickJS's limit.** A census of every
  RegExp naude builds at run time on a plain and on a Task turn (2.1.283, 2026-09-27) found
  three over 100 groups: the lead pattern (559, now 0 under the hook) and two built by `h6()`
  from the harness-envelope tag lists, with 251 and 229 groups (191,957 and 175,475
  characters). Its builder uses the same atomic letter separator (`Hpt`/`pRe`). One more tag,
  or a longer one, at an upstream bump, and quaude refuses it the same way. The census is now a
  guard, test/fidelity/regexp-capture-census.test.cjs: it fails on any pattern above 254 groups
  and its verdict names the headroom (3 at 2.1.283). It runs in the suite and daily in
  upstream-drift.yml against `next`. RESOLVED 2026-11-21 in the engine: the limit is now
  native's 32,768 groups (quickjs-ng-regexp-capture-u16.patch), and the census judges that.
- **The lead-scrub hook is RETIRED (2026-11-21).** At 2.1.327 upstream changed the builder (a
  LEAD_OPEN_END token) and the anchor stopped matching, so regexp-capture-census went red on a
  588-group pattern. The engine now accepts native's limit, 32,768 groups
  (spike/quickjs/patches/quickjs-ng-regexp-capture-u16.patch, test/engine-regexp-captures.test.cjs),
  so quaude builds upstream's own pattern and the hook, test/fidelity/lead-scrub-equivalence and
  test/lead-scrub-oracle.cjs were deleted. The h6() siblings are covered by the same engine fix.
- **tjs's TextDecoder drops U+FEFF anywhere in the text, not only a leading BOM.**
  `new TextDecoder().decode(new TextEncoder().encode("a" + String.fromCharCode(0xfeff) + "b"))`
  has length 2 under tjs and 3 under node; with `{ ignoreBOM: true }` it is 3 under both. The
  shim's `fs.readFileSync(p, 'utf8')` decodes through it, so quaude loses every U+FEFF in a file
  it reads as text, including JS source through the loader (Buffer's own `toString('utf8')`
  keeps it). Found building lead-scrub-equivalence's corpus: 1,134 of 25,056 inputs came back
  one character short. The oracle ships its corpus as ASCII-escaped JSON meanwhile. Not fixed.
- **QuickJS-ng honors `\p`/`\P` only under the `u` flag; under `v` alone they are literal
  characters, not a property escape.** CORRECTED 2026-09-28 (was: "QuickJS-ng parses v-flag
  set subtraction after a property escape as a range" — the wrong cause). At
  spike/quickjs/vendor/txiki.js/deps/quickjs/libregexp.c:727, `\p`/`\P` is honoured only
  `if (s->is_unicode)`, and `is_unicode` comes from the `u` flag alone; `v` never sets it. So
  under `v`, `\p{Lu}` is the four literal characters `p`, `{`, `L`, `}`. Measured on this box:
  `/\p{Lu}/v.test("B")` is `false` under tjs (93c6a64f…, the patched local build) and `true`
  under node v24.21.0; `/[\p{Lu}]/v.test("p")` is `true` under tjs and `false` under node —
  opposite verdicts both ways. `[\p{L}&&[A-Z]]` parses in both engines but matches nothing
  under QuickJS. The refused-RegExp log check (the subagent row) cannot see any of this: such
  a pattern is ACCEPTED, it just matches the wrong text, never refused. A heuristic scan of
  the 2.1.283 cli found 819 `\p{` occurrences, none under a `v` flag. Found 2026-09-28
  building test/engine-regexp-reuse.test.cjs's corpus, which now uses only forms both engines
  parse and agree on. Not fixed. LIVE IN THE HELD TARGET (2026-12-12): 2.1.337's graph has two `v` regexes,
  `/^(?:\p{RGI_Emoji}|\p{Emoji_Presentation}\uFE0F)$/v` and `/^\p{RGI_Emoji}$/v`. Under tjs both match no emoji
  (😀, a ZWJ family, ❤️ all false) and do match the literal text `p{RGI_Emoji}`; node matches the emoji. The first
  guards the function that turns suspicious characters into `<U+xxxx>` and keeps emoji graphemes whole, so emoji
  there are likely escaped under quaude (not yet driven end to end). loader.cjs's v→u downgrade leaves both alone,
  rightly (RGI_Emoji is v-only) and also by its 1 MB ceiling. Found reducing the string-width 9 failure.
  FIXED 2026-12-12 by quickjs-ng-regexp-v-flag.patch: `v` now does everything `u` does, and both 2.1.337 patterns
  match emoji and refuse the literal text (test/engine-regexp-v-flag.test.cjs). Not yet driven end to end in a
  quaude turn.
- **On big-endian hosts, `OP_regexp` recompiles little-endian regexp literals on every
  evaluation, not once.** Pre-existing in the canonical-LE patch, not caused by
  REGEXP-REUSE-SAME-FLAGS; found reviewing it, 2026-09-28.
  spike/quickjs/patches/quickjs-ng-canonical-le-bytecode.patch:33 (`CASE(OP_regexp)`) calls
  `js_re_recompile_le(ctx, sp[-2], sp[-1])` and replaces only the STACK copy, `sp[-1]`; the
  function's cpool entry that supplies that operand keeps the original LE bytecode, so the
  same literal — inside a loop, or on each call — recompiles again next time it evaluates.
  Not fixed.
- **A second pre-existing bug in the canonical-LE patch: its native-vs-LE guard can misread
  a genuine LE literal as already-native.** Found reviewing REGEXP-REUSE-SAME-FLAGS,
  2026-09-28; not caused by it.
  spike/quickjs/patches/quickjs-ng-canonical-le-bytecode.patch:291
  (`js_re_recompile_le`, quickjs.c:39633 as applied) treats a bytecode as already native
  whenever `bswap32(L) <= cap`, where `L` is the true little-endian bytecode length and `cap`
  the buffer's usable length — the wrong direction: it should test `L` itself. On a
  big-endian host this misreads any LE literal whose bytecode length `L` is at least 64 KiB,
  a multiple of 256, with byte1 <= byte2 (e.g. `L = 65536`, whose bswap32 is 256 <= cap): the
  function hands back the untouched LE bytecode as "native", so that literal is broken on BE.
  Not fixed.
- **The agentic rows run in the operator's own ~/.claude.** node-shim-agentic,
  fidelity/agentic-tools (all but --continue), fidelity/agentic-mcp-ws, quaude-build's
  strict-mode sweep, quaude-naude-updateguard and clode-native's acceptance 3 spread
  process.env and set no CLAUDE_CONFIG_DIR. So the operator's settings (permission mode,
  model) shape what they measure, and each run writes sessions under the real
  ~/.claude/projects. subagent-diff now runs in a fresh config dir (see the item above). The
  others pass here because an `echo`, an explicitly allowed tool, a hook's deny, or
  --dangerously-skip-permissions never reaches the auto-mode classifier. (Unmeasured: whether
  the classifier round-trip quaude-naude-updateguard's header describes also came from the
  operator's settings rather than the harness.)
- **The floor-probe B1/B4 rows in test/fidelity/RESULTS.md before 2026-09-26 came from a check
  that could not fail on missing output.** They could still fail with no follow-up request or
  a non-zero exit. The 2026-07-30 darwin-arm64 and cosmo-macos-aarch64 B4 rows ("the agentic
  suite", "tools 5/5") are affected too: at 2eaebbb, agentic-tools asserted its Grep,
  multi-turn and hook rows on `followUp.body`, the same whole-body check (fixed in f4d763d).
  Four B1 rows came from instruments that read the tool_result itself, and they are not
  affected:
  - 2026-07-09 netbsd-arm64 B1;
  - 2026-07-29 darwin-arm64 and cosmo B1;
  - 2026-07-31 darwin-ppc B1.
  tjs-legs.mjs derives floor notes from these rows (netbsd-arm64 says 6/6). RESULTS.md now
  carries a dated note saying so, and the first netbsd-arm64 rows driven with the corrected
  probe (2026-09-27, 2.1.283, 6/6). Every other run-target still needs a re-drive. Without
  `--bundle`, the probe reads deps/claude/package.json, which is the target-deps manifest
  (version 0.0.0), so every row it prints says bundle 0.0.0: default it to the staged
  provider's version.
- **Over ssh the probe needs the applets on PATH.** A NetBSD guest's non-interactive PATH has
  no /opt/pkg/bin, so the Bash tool's grep fails loud with 127. The fixed B1 still passes
  (the echo runs), but B4's grep cannot. The 5/5 was driven with
  `--ssh 'ssh -p 2230 schmonz@localhost env PATH=/opt/pkg/bin:/usr/bin:/bin:/usr/pkg/bin sh'`.
  Either document that, or let the probe take a PATH.
- **Every linux-carve site PROC_FD_IS_LINUX_ONLY turns** (read from the 2.1.283 linux-x64 carve,
  2026-09-27; NetBSD behaviour measured with real node on the guest). Turned to the carve's
  own non-procfs branch:
  - the write path (chunk-skc0kcp7) takes the path route: this is F1;
  - the sync hardened read (chunk-379zyrv7 `Yl`): before F1 it read "descriptor path
    unreadable" and refused, because readlink of a FILE descriptor is EINVAL there and
    `/proc/self/fd` stats; now it reads "no procfs" and proceeds;
  - the hardened-read availability probe (chunk-m8ebe51k, lstat of `/proc/self/fd`) now says
    unavailable and uses its post-open recheck;
  - the fd-relative directory walk (chunk-fjegvw7t, lstat of `/proc/self/fd/N/.`) now takes
    paths;
  - the search tool's ripgrep spawn cwd (chunk-gpsyc3w1) now uses the canonical path instead
    of `/proc/self/fd/N`. Both work on NetBSD; spawning with that cwd was measured;
  - the TUI's nonblocking-stdout reopen of `/proc/self/fd/1` (chunk-14ycq111) is now
    `open_failed`, not installed, the route macOS quaude always takes. That is deliberate,
    and it is better; see the stall below;
  - the sandbox's secure mkdir chain (chunk-gpsyc3w1 `NO`) now returns false. It runs only
    for the Linux sandbox, which NetBSD does not have;
  - a diagnostics readdir of `/proc/self/fd` (chunk-h06g0wet) reports no fd count.
  Unchanged in practice:
  - the task-output ioPath (chunk-spmtf5nr): readlink of a file descriptor was already
    EINVAL on NetBSD, so it already took the path;
  - the other readlink-a-file-descriptor callers already caught that EINVAL.
  Not ours to hide: chunk-gayc48yd reads OTHER pids' `/proc/<pid>/fd` to find a socket's
  owner, in a Linux-only format.
- **Auth tokens on a file descriptor, in the linux carve: /proc, not /dev/fd.** The auth-token
  readers (CLAUDE_CODE_{OAUTH_TOKEN,API_KEY,WEBSOCKET_AUTH}_FILE_DESCRIPTOR, chunk-3cvbcwb5)
  read a socket directly. Any other descriptor they open by name:
  - `/proc/self/fd/N` in the linux carve;
  - `/dev/fd/N` in the darwin carve.
  So F1 does affect them, unless reading one descriptor passes, which is what 7a9dc77 made
  it do. Measured on NetBSD with a mock that records Authorization and a token on fd 3 from a
  regular file:
  - pre-F1 build: Bearer, PONG;
  - 0e24947: none, "Not logged in";
  - 7a9dc77: Bearer, PONG.
  Upstream's own eval children get the token on a fourth `stdio: "pipe"` fd. libuv (our
  engine's) creates such pipes as socketpairs, which the readers read directly. Whether our
  child_process shim supports a fourth stdio pipe at all was not checked.
- **A token on a PIPE descriptor cannot be read on NetBSD at all**, before or after F1.
  NetBSD's fstat of a pipe fd reports neither FIFO nor socket, and `/proc/self/fd/N` for it is
  ENOENT (measured with real node). So neither the direct read nor the /proc read applies.
  This is not ours to fix in fs.cjs; it would need the carve's direct read to accept a pipe.
- **The TUI's nonblocking stdout stalled a turn's paint under this engine; on NetBSD the
  unref'd retry timer was the cause (measured, below), and Linux does not stall in an unloaded
  run.** When chunk-14ycq111 installs its
  nonblocking writer (writeSync to a reopened O_NONBLOCK fd, an EAGAIN queue,
  `setTimeout(...).unref()` retries), every write after the first EAGAIN joins the queue, and only
  the retry timer (or a flush) drains it. node-shim's Timeout#unref STOPPED the real timer (the
  engine had no per-timer unref it could call), so the retry never ran and the answer waited for
  the next keystroke. On NetBSD, tui-probe D1 turn=false in 7 of 8 runs with the reopen allowed.
  The change (TIMER-UNREF-STILL-FIRES): txiki-timer-ref-global.patch gives the shim
  `__tjs_timer_setref(id, ref)`, a real uv_unref, so an unref'd timer still fires while the loop
  is alive, as in node; test/node-shim-timers-handle.test.cjs drives the bundle's writer shape
  over a FIFO and asserts it really met EAGAIN (red on the old engine, green on the new), and
  test/node-shim-fs-watch.test.cjs guards G6 against it (an unref'd interval that fires beside a
  watchFile poller must still let the process exit; its control re-counts unref'd timers and hangs).
  Measured 2026-11-20 on the NetBSD 11 arm64 VM, engine built on the guest from this commit's
  tree, the /proc/self/fd/N write-open ALLOWED in a test-only copy of fs.cjs, scripts/tui-probe.mjs
  over ssh -tt, two quaudes interleaved: with the fix, D1 PASS 8 of 8 (/quit in 1.7-1.9 s); the
  same tree with the shim forced onto the old stop-and-re-arm route, turn=false 7 of 8, as before.
  So with the fix, the TUI writer no longer needs PROC_FD_IS_LINUX_ONLY to hide its reopen on
  NetBSD for D1. The rule is unchanged this round.
  On Linux the writer installs (the
  writer installs with CLAUDE_CODE_NONBLOCKING_STDOUT unset too, and the /proc/self/fd/1 reopen
  succeeds), but the pty never answered EAGAIN in the runs measured, so it did not stall.
  NOT FIXED, cause not found: under load on the guest, 4 turns painted late in both arms, the
  writer installed or forced off (rows below).
- **pP, the linux carve's hardened open of a git-written file (chunk-5t3x93y6), refuses every
  file on NetBSD**, before and after F1. It readlinks `/proc/self/fd/N` for a FILE descriptor
  with no fallback, and NetBSD answers EINVAL. What reads through pP, and what degrades,
  is not measured.
- **The spike's secondary findings, not re-measured here:**
  - The TUI's startup `npm config get prefix` dumps node.core (SIGTRAP) into $HOME on
    NetBSD.
  - There are 3 RegExp SyntaxErrors per turn (bracketedLeadScrubPattern), and one
    `[uds-messaging]` TypeError per run.
  - netbsd-arm64 has no `ci: true` engine artifact (scripts/tjs-legs.mjs: publish true,
    soft-fail, no ci), so the spike compiled its engine on the guest.
  - The netbsd provider is the linux-x64 carve, and the carve check only NOTES it. The note
    (clode-build.cjs carveVerdict) says "The quaude will report itself as linux". That is
    wrong: process.platform is honest ('netbsd'), and only the carve's constant-folded
    branches are linux, which is exactly the gap F1 fell into.

Measured: the bfs-without-Oniguruma divergence, through the Bash tool of a quaude built from b4eb2f5 (darwin-arm64,
the 2.1.283 carve; throwaway HOME, canned mock) on this Mac's pkgsrc bfs 4.1.3: every Bash-tool turn prints the
session-start line on stderr ("clode: host bfs rejects `-regextype findutils-default` — `find` works without it,
but a find using -regex, -iregex or -regextype will refuse"), a naude built from b4eb2f5 prints the same, and a turn
with only a Read call prints nothing; `find . -name a.txt` answers `./a.txt` on both; `find . -regex ".*a[.]txt"`
refuses with the fix under quaude, where native's embedded bfs answers `./a.txt`. The written divergence holds as
written (2026-11-18).

Measured: D1 on Linux, a modified scripts/tui-probe.mjs (the prompt no longer holds the answer's word, the time from
Enter to the answer on screen recorded, then one keystroke) over `ssh -tt` to the Ubuntu 24.04 arm64 guest, against a
canned mock on the Mac, with quaude built on the guest from fb46200's tree (2.1.283 linux-arm64 carve, throwaway HOME).
Unloaded runs: writer installed (`nonBlockingStdout: active` in the --debug-file; with and without
CLAUDE_CODE_NONBLOCKING_STDOUT=1) turn=true 21 of 21, answer at 3.9-4.3 s; writer forced off (the shim built to
refuse the /proc/self/fd/1 write-open on Linux too: `not installed (open_failed, ENOENT)`) 14 of 14, 3.9-4.3 s;
native 6 of 6, 0.5-0.7 s. In the two rounds that ran beside other load (host builds, a 59 MB scp off the guest)
turns painted at 17 s and 23 s (installed) and at 40 s and 45 s, after the keystroke and /quit (forced off, and
installed with the env var unset; native in those rounds 1.7-1.8 s), though the --debug-file says each turn ended 5-10 s after Enter. A CPU hog on the
guest (7 runs, the fixed build among them) and a 300 MB ssh transfer beside the turn (4 runs, under strace: no write
failed, fd 1 blocking) reproduced none (2026-11-20).

Unmeasured. The late paints under load: their cause, and whether the slirp network, the probe or quaude held the
bytes (the probe records no byte timestamps).

Measured. NetBSD 11 arm64 D1, the /proc/self/fd/N write-open allowed (test-only fs.cjs), engine built on the guest
with TIMER-UNREF-STILL-FIRES, tui-probe over ssh -tt, interleaved: fixed shim PASS 8 of 8; same tree forced onto the
old stop-and-re-arm unref, turn=false 7 of 8 (2026-11-20).

Unmeasured. Not re-run in observability Task 2: the left-open items here need the NetBSD VM (`ssh -p 2230`) and a
netbsd-arm64 quaude, or the named rg rows (rg-entry, rg-walk, rg-files, rg-native) per platform.

## 2.1.283 broke every `clode build`, and nothing daily could see it (2026-09-26)

**Found moving UPSTREAM_PIN to 2.1.283, fixed in the same change.** The first full suite at the
new pin had 26 failures, from three upstream changes a carve cannot see, and the live frame gate
(not in the full suite) found a fourth:

- **The filesystem asset reader was reworded** ("embedded text asset is missing or corrupt" ->
  "embedded asset is missing or corrupt"; 2.1.274/275/281/282 still say "text") and 2.1.283
  reads one asset at module init. The `embedded_asset_reader` hook was anchored on the old words
  and is `if-present`, so zero matches read as the benign "no filesystem-backed embedded assets",
  and every build died in its own PONG smoke with ENOENT on
  `/$bunfs/root/claude-code.d.ts-8ef3f324.txt.zst`. Users follow `latest`, which was 2.1.283:
  their `clode build` was failing. Now both spellings match, and a module with the reader's
  structure (the zstd magic beside both fs imports) the anchor misses is a dead hook, not
  benign (1ad8e8b).
- **Two woff2 font rows** are the first rows the carve decodes whose invalid bytes node and tjs
  decode differently (tjs's TextDecoder is not WHATWG's for ill-formed input), so the
  extractor's output differed between node and tjs by 184 bytes. They are not the first
  invalid rows: 14 loader-13 text rows of 2.1.251 fail a fatal UTF-8 decode, as do 16 of
  2.1.274, 2.1.278 and 2.1.281 and 15 of 2.1.282 and 2.1.283 (all of them the UTF-16LE rows
  below), and both engines read those alike (measured 2026-09-26, darwin-arm64: every
  non-napi invalid row, node vs tjs non-fatal decode). bun-graph now decodes invalid rows
  itself (UTF8-REPLACEMENT, f851ff2).
- **Builtin plugins read `import.meta.dir` and `import.meta.dirname`** (already in 2.1.282), which
  neither host gives a runner-hosted module; node's path.join throws on undefined, and a naude
  answered `-p` with nothing, exit 0. The runner now assigns both from the module's name
  (RUNNER-META-DIR, 70d2bd7).
- **A built-in plugin's hooks module took upstream's dev-tree branch.** Upstream loads it from the
  bundle when `Bun.isStandaloneExecutable` is true and from a source folder on disk otherwise;
  our targets report false on purpose, so they took the folder branch with no folder, and every
  2.1.283 quaude TUI painted "agents-md: hooks module did not load: cannot read property
  'replace' of undefined" (interactive-frame-diff red on all three scenes, on darwin and in the
  linux-x64-pty mirror). A graph hook keeps the bundled branch, native's (BUILTIN-PLUGIN-BUNDLED,
  bac26f0).
  It changes older providers too, so it was driven there (2026-09-26). Staged through
  planGraph and transformGraph, the hook applies exactly once, every other hook applying too,
  on 2.1.274 (npm `stable` that day), .275, .278, .281, .282 and .283 on darwin-arm64, .278
  and .283 on linux, .283 on win32; it is the benign absent case on .251, .252 and .257 (no
  folder descriptor) and on every older carve tried. A fresh quaude from native 2.1.278 with
  the hook passed its PONG and attest smokes and matched native 2.1.278 cell for cell on all
  three frame scenes (353 / 336 / 398 cells, 0 differences; test/fidelity/RESULTS.md).
  NOT driven at 2.1.278 since bac26f0: the sessions (session-determinism,
  interactive-session-diff) and tui-probe D1; only PONG/attest and the three frame scenes
  were. 2.1.280 was not checked at all: it is not on this box. (RESULTS.md holds driven runs
  only, so these have no row there.)
  The two canaries that keep this hook and `embedded_asset_reader` from reading as benign
  no longer share the anchors' patterns: the zstd magic in a module that imports or requires
  fs in any form, and the folder descriptor in either key order.

**Still open:**

- **upstream-drift could not see the first one.** Its anchors job has no row for this hook
  (inspect does not report it, and adding a key rewrites the golden `--json` shas), its `carve`
  job prints the staging's hook report without judging it, and `boots` builds the pin. The
  2026-09-26 drift run was green against 2.1.283. Either judge the hook report in the carve job
  (a non-benign, non-applied hook is a red) or give inspect the row.
- **quaude's modules have no `import.meta.dir` either.** The runner fix covers naude and the
  oracle's quaude model, not a blobulated quaude, whose meta the engine attaches at deserialize
  (url, main, dirname, basename, path). It went unnoticed because the shim's
  `path.join(undefined, 'x')` returns `/x` where node throws ERR_INVALID_ARG_TYPE (and
  `path.resolve(undefined, '..')` returns a cwd-relative path). BUILTIN-PLUGIN-BUNDLED removed
  the one reader that showed; making the shim's path strict before the bytecode modules carry
  `dir` would turn any other into naude's silent hang.
- **Binary assets are served as mangled text.** The two woff2 rows reach a reader (`u0r`) that
  expects BYTES for `.toString("base64")` into an `@font-face` data URL. The carve decodes
  every non-zstd row as UTF-8 (lossy for binary) and the patched reader returns that string,
  so the data URL is not the font. Serving binary rows as bytes means typing the asset map.
- **UTF-16LE text assets are served NUL-interleaved** (standing since before the pin moved).
  The carve ignores Bun's per-row encoding byte (`enumBytes[0]`, row offset +48). Measured
  2026-09-26, darwin-arm64: every row marked 2 is a loader-13 text row, none zstd, all valid
  UTF-16LE — 15 in 2.1.251, 22 in 2.1.274, 20 in 2.1.278 and 2.1.281, 19 in 2.1.282 and
  2.1.283. `loadAssetsFromBytes` decodes them as UTF-8 and serves a NUL beside nearly every
  character: 2.1.251's `SKILL-e1sgkfee.md` (the plan-artifact skill) carries 2,303 NULs in
  4,606 bytes, 2.1.283's `design-6m4nsdef.md` 5,656 in 11,312. Fix direction: decode by the
  encoding byte, as a named rule whose test takes its literals from what native's Bun hands
  the bundle for such a row (the preload oracle can read it).
- **tjs's TextDecoder** (txiki's `src/js/polyfills/text-encoding.js`) still decodes ill-formed
  UTF-8 unlike WHATWG (F0 9F C3 9F: node U+FFFD U+00DF, tjs U+FFFD U+FFFD; 36 of a 4,014-string
  fuzz differ) for every non-fatal decode outside the carve, the shim's Buffer
  `toString('utf8')` included.
- **One error every 2.1.283 quaude turn logs** (`--debug`): `[event-loop-stall]
  process.resourceUsage() failed: not a function` (the shim has no process.resourceUsage). The
  turn completes. CORRECTED (observability Task 2, 2026-11-18): this said TWO errors, the other a
  QuickJS `SyntaxError` constructing the artifact `bracketedLeadScrubPattern` RegExp; 4d0a067
  (LEAD-SCRUB-POSSESSIVE) made that pattern compile, and a `-p` turn and a Bash-tool turn of a
  quaude built from b4eb2f5 log no SyntaxError (darwin-arm64; linux not re-run).
- **A quaude turn at 2.1.283 is slower than native's, and no gate sees it now.** In the
  linux-x64-pty container mirror the resize session's quaude went at least 800 ms with no
  output mid-turn (its `send` frame settled at 2.7-2.9 s with the turn in flight, 4 runs in
  4) and, waited for, answered at 3.6-3.8 s (3 runs in 3), against native's 1.2 s (f0eee15).
  At 2.1.251 the same session settled after the reply with no `until` (CI's linux-x64-pty
  sessions step, green through run 36253515217). The resize and scroll send steps now wait
  `until` their reply is on screen, which is right for a paint gate and blind to the time it
  took. On macOS (observability Task 2, 2026-11-18) a canned-mock `-p` turn takes 8.4-8.9 s under
  quaude and 0.7-1.1 s under native: about 8x. On the Ubuntu arm64 guest (2026-11-20) a TUI turn
  answers at 3.9-4.3 s against native's 0.5-0.7 s, and the nonblocking-stdout stall is NOT the
  cause: forced off, the turn takes the same time. Where it goes, from --debug-file timestamps
  (one run): Enter to `turn 1 start` 0.62 s (native 0.10), to the request 1.31 s (native 0.10),
  first byte 0.24 s (native 0.05), first byte to `turn 1 end` 1.31 s (native 0.11). A perf profile
  of the Enter-to-turn-end window (one run, 2.38 s) has the engine ON the CPU for 1.18 s of it:
  22% the interpreter loop, about 20% building RegExp character classes (libregexp's cr_op,
  cr_compress, unicode_case1, unicode_general_category1), about 12% mimalloc. The other 1.2 s it
  is off the CPU, and what it waits on is not measured. Whether it is the `[event-loop-stall]`
  line above is not measured.
- **Image processing is unavailable under quaude** and now fails through `new Bun.Image(...)`,
  three of whose six call sites have no catch of their own (reviewed in
  test/shim-surface/golden.json's Bun.Image note; callers not verified). Standing since before
  the pin moved (2.1.251 loaded a native processor, then sharp, neither of which loads under
  tjs); now the constructor is what is missing.
- FIXED (2026-11-23; zlib.gzipSync is real, test/node-shim-zlib-sync.test.cjs): the export now gets past gzip and
  stops where naude's does, at "this runtime has no Bun.FetchSession"; native sends. That residual is the
  Bun.FetchSession gap, not zlib. Was: **Every quaude turn's 1P event export fails: the node-shim has no `zlib.gzipSync`** (found by
  observability Task 2, 2026-11-18). `zlib.gzipSync` exists as a function and throws `node-shim:
  zlib.gzipSync not implemented (tjs has no native zlib; the -p mock path sends no compressed
  bodies)`. The bundle gzips its first-party event batches with it, so every batch fails before
  it is sent: `[ERROR] 1P event logging: 9 events failed to export (...)`, then 116 more at exit,
  in one one-tool turn. The turn completes and nothing outside `--debug` says so: a silent
  divergence from native, whose export runs. A gzip encoder (deflate plus the gzip frame) closes
  it; the shim's zlib is where it belongs.
- **1P event export never sends under quaude or naude: neither runtime has `Bun.FetchSession`** (2026-11-23).
  2.1.330's exporter posts through `Bun.FetchSession` and logs `[ERROR] 1P event logging: N events failed to export
  (this runtime has no Bun.FetchSession)` under both; native Bun sends, so the batches pile up on disk under the
  two Node-shaped runtimes. Same shape for both, so test/fidelity/debug-log-errors does not flag it.
- **`os.totalmem()` and `os.freemem()` answer 0 under the node-shim** (observability Task 2,
  2026-11-18; node 24 on the same Mac: 17179869184 and a live figure). Any bundle code that sizes
  a cache or a heap limit from them, or divides by them, sees a machine with no memory. Which
  call sites read them was not audited. The engine can report both (`sysctl hw.memsize`,
  `/proc/meminfo`, `uv_get_total_memory`): diff-reducing, one call each.
- **scripts/probe-run.mjs's default provider path is stale**: it looks for
  `providers/<BUNDLE>/claude` (BUNDLE from golden.json), but the store is now
  `providers/<ver>/<os>-<arch>/claude`, so without CLODE_PROVIDER_BIN it finds nothing.

Measured: `--debug` logs of a `-p` turn and a Bash-tool turn of a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283
carve; throwaway HOME, canned mock): `[event-loop-stall] process.resourceUsage() failed: not a function` in both, no
SyntaxError (the correction above) (2026-11-18).

Measured: under the node-shim on the tjs engine, `path.join(undefined, "x")` is "/x" and `path.resolve(undefined,
"..")` a cwd-relative path (node throws ERR_INVALID_ARG_TYPE for both); `new TextDecoder().decode(F0 9F C3 9F)` is
U+FFFD U+FFFD (node U+FFFD U+00DF) and the shim's Buffer toString gives U+FFFD U+FFFD U+00DF (2026-11-18).

Measured: wall time of a `-p` turn against a canned mock (the slower bullet above), a quaude built from b4eb2f5
(darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): 8.4-8.9 s; native 0.7-1.1 s (2026-11-18).

Measured: a TUI turn on the Ubuntu 24.04 arm64 guest (the tui-probe D1 runs in "The NetBSD spike found three bugs"
above): Enter to the answer on screen 3.9-4.3 s for quaude with the nonblocking writer installed (21 runs) and forced
off (14 runs), 0.5-0.7 s for native (6 runs); phases from one quaude and one native --debug-file; `perf record -F 999
-g -k CLOCK_REALTIME` of one quaude TUI session, samples cut to the Enter-to-`turn 1 end` window from the same run's
--debug-file (2026-11-20).

Measured: `$CLAUDE_CONFIG_DIR/debug/*.txt` after a `--debug` Bash-tool turn of a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): `1P event logging: 9 events
failed to export (node-shim: zlib.gzipSync not implemented ...)` and `116 events failed to export` at exit; the
probe's `zlib.gzipSync(Buffer.from("hello"))` under `tjs run libexec/node-shim/loader.cjs` throws the same, under
node returns 25 bytes (2026-11-18).

Measured: `--debug --debug-to-stderr -p hi` against a canned mock, naude (node 24.21.0) and quaude (tjs from
txiki-zlib-sync.patch, this tree) on darwin-arm64: both log `1P event logging: N events failed to export (this runtime
has no Bun.FetchSession)`; quaude no longer logs the gzipSync or "A bundled root does not parse" lines (2026-11-23).

Measured: `os.totalmem()` and `os.freemem()` under `tjs run libexec/node-shim/loader.cjs`: 0 and 0; under node
24.21.0 on the same Mac 17179869184 and 169115648 (2026-11-18).

Measured: `grep -n providers/ scripts/probe-run.mjs`: line 107 still builds `providers/<BUNDLE>/claude` (2026-11-18).

Unmeasured. The asset-reader items (binary woff2 rows, UTF-16LE rows served NUL-interleaved), image processing through
`new Bun.Image`, and upstream-drift's blind hook row were not re-run; a carve of 2.1.283 read row by row with the
preload oracle would measure the first two.

## Four more tests let a global install choose their provider (2026-09-25)

**Context, done:** upstream 2.1.281 moved the Remote Control gate's anchor (its reason helper
gained a code: `(e,o)=>({reason:o,code:e,orgPolicyDenied:!1})`; 2.1.280 is still the old
shape). Re-pinned as a fourth shape in `REMOTE_CONTROL_SHAPES` (libexec/extract-claude-js.cjs),
which inspect-claude-bundle now reads instead of mirroring; proven on 2.1.251/278/280/281/282.
It surfaced through `test/bun-graph-plan.test.cjs`, which tested whatever
`scripts/find-provider.mjs` found in the global npm root (2.1.282); that file is now pin-scoped
through `test/provider-resolve.cjs` and names its provider.

**Open:** the same ambient discovery (env, then find-provider's global root; three also add
the golden-shas store) is still in four tests. Under `test/run.mjs` the pin is always among their
subjects, but so is any global install. None is the same one-line fix:
- `test/bun-graph.test.cjs` `providers()`: its CJS-decode test has subjects only in the
  golden-shas store (2.1.210/215/218); pin-scoped alone it would check nothing, silently
  (`if (!checked) return`). Decide the CJS fixture first.
- `test/extract-bundle-format.test.cjs` `realProvider()`: named "the installed provider", and
  its skip says `npm i -g`. Either its subject is the pin (use `providerBin()`) or it is upstream
  (then it is upstream-drift's job).
- `test/graph-unserved-refs.test.cjs`, `test/make-min-provider.test.cjs` `providers()`: also add
  `resolveClaudeBin()` (PATH / `current`) and want both CJS and split shapes on purpose.

Measured: `grep -l find-provider` over the four named tests: all four still use it (2026-11-18).

## build-clode-main cannot recover from a reaped toolchain in the same run (2026-09-25)

**Pre-existing, found by CellSegmenter phase 3's task-8 suite run; not fixed.** macOS's
dirhelper reaps `$TMPDIR` files by atime (03:35 daily; `scripts/build-clode-main.mjs`'s own
comment says so). When it has taken the esbuild toolchain (`$TMPDIR/toolchain/<os>-<arch>-node24`),
`ensureToolchain()` re-runs `npm ci`, which succeeds, and then still throws "esbuild does not
load ... even after `npm ci` reported success": its post-install `loadable()` re-requires esbuild
IN THE SAME PROCESS, whose module system remembers the broken tree. Proven on a scratch copy of
the toolchain (task-8 report, `tc-probe.cjs`): with esbuild's JS removed and restored, or its
native binary removed and restored, the second in-process check still fails, and a fresh process
loads it both times. So the first build-clode-main run after every reap is red, whatever npm did;
on 2026-09-25 that was four suite failures (build-clode-main, and quaude-cross-blobulate's three,
refusing the stale clode-main bundle it left behind). **Fix:** run the post-install probe in a
child process (`spawnSync(process.execPath, ['-e', "require('esbuild').transformSync('')"])`),
proven red then green by taking the toolchain's esbuild away between the two checks.

Measured: `grep -n loadable scripts/build-clode-main.mjs`: the post-install check at line 104 is still the in-process
`loadable()` (2026-11-18).

Unmeasured. The reap itself was not reproduced; taking the toolchain's esbuild away between the two checks would.

## Bun.secrets (Windows Credential Manager) — accepted absent, implement later (2026-09-24)

`windows-latest`'s API-surface gate went red (CI run 36039332441, at `54de06b`) on
`Bun.secrets (unrecognized)`. Reviewed and accepted-absent in
`libexec/inspect-claude-bundle.cjs` (KNOWN_BUN + ACCEPTED_MISSING_BUN, where the full
reasoning lives); pinned by two rows in `test/node-shim-api-surface-gate.test.cjs`. The
measured facts:

- **Win32 carve only.** 22 `Bun.secrets` + 2 `Bun?.secrets` in the win32-x64 carve of
  2.1.251 and of 2.1.278; zero in darwin-arm64 and linux-x64. Upstream constant-folds
  `process.platform`, so no darwin or linux provider could ever have shown it — the same
  per-carve class as `Bun.ant`'s members.
- **Used only when asked for.** The credman backend is selected only when
  `CLAUDE_CODE_FORCE_WINDOWS_CREDMAN=1` or `~/.claude.json`'s
  `cachedGrowthBookFeatures.tengu_windows_credman === true`. Otherwise credentials are the
  plaintext `~/.claude/.credentials.json` — native `claude.exe`'s default too.
- **Absent = inert, measured.** Upstream's feature detection wants get/set/delete all to be
  functions, and its probe turns the backend off when `Bun.secrets` or `.get` is missing, so
  under quaude reads and writes fall back to the plaintext file: nothing throws or hangs; a write
  logs `plaintext_fallback_used` and warns "Storing credentials in plaintext".
- **The one real divergence (flag on).** Native's first successful credman write DELETES the
  plaintext file, so a user who logged in with native `claude.exe` reads "Not logged in" under
  quaude. `/login` under quaude works. A quaude `/logout` cannot remove native's credman entry.
  An honest failure, not the stale-file 401 of the darwin Keychain P0.
- **Do NOT stub it.** A stub whose `get` resolves switches credman ON while storing nothing.

**Future acceptance:** a Windows twin of `test/credential-store-attempted.test.cjs` (which
skips non-darwin today), run with `CLAUDE_CODE_FORCE_WINDOWS_CREDMAN=1`, asserting the built
quaude really writes and reads the credential store.

**Implementation route:** advapi32 `CredReadW` / `CredWriteW` / `CredDeleteW` with
`CRED_TYPE_GENERIC`, as a tjs C primitive patch (the tjs legs ship with ffi off, so it cannot be
done from JS; precedent: `spike/quickjs/patches/txiki-sync-spawn.patch`). It is Windows-only,
with the written reason "upstream calls it only from win32". The target/user naming and the blob
encoding must match Bun's exactly, proven by a round trip against native `claude.exe` with
FORCE=1 on a Windows runner (write with one, read with the other, both ways). A helper process
was considered and rejected: `cmdkey` cannot read a secret back, and a PowerShell P/Invoke
likely overruns upstream's 2000 ms per-call timeout (unmeasured).

**Class fix (follow-up):** have the ubuntu suite also carve and inspect the win32 and darwin
providers, so Windows-only (and darwin-only) surface shows up on every leg instead of only on
the one whose provider happens to contain it.

Measured: libexec/inspect-claude-bundle.cjs on the darwin-arm64 2.1.283 carve reports no Bun.secrets; the bun-shim has
no Bun.secrets (`"secrets" in Bun` false under node) (2026-11-18).

Unmeasured. The win32-carve counts and the credman behaviour need the win32 carve and a Windows box.

## `Bun.ant.CellSegmenter` — the 2.1.278 TUI's real blocker, and it is NOT small (2026-09-22)

**Status: OPEN, phases 1-5 of 6 DONE (phase 5 closed 2026-09-26), and the pin no longer waits on
it: UPSTREAM_PIN moved to 2.1.283 on 2026-09-26 (the next block).** What remains ends the phase-5
block: phase 6 (`reordered`, slow-box performance) and the recorded nits. `Bun.wrapAnsi` is
DONE (2026-09-26, recorded 2026-11-20: the phase-3 follow-ups below). Phase 5's record follows the pin move, then phase 4's and phase 3's; phases 1-2's follows
them.

**The pin moved to 2.1.283 (2026-09-26), so CI judges the CellSegmenter painter users run.**

- **One oracle, one version.** Native 2.1.283 (Bun 1.4.3, another build than 2.1.278's) against
  the tree's shim under tjs: every text corpus 0 differences through all four consumers
  (1,178,263 strings, the 2,990 bundle literals of 2.1.283's own carve included), the paint
  corpus 0 of 526 scenarios (577 ops), cell-profile-diff 0. No rule changed; the generated table
  changed only in the version it names, so the text oracle moved to 2.1.283 with the pin.
- **The painter, on darwin** (fresh quaude of the final tree against native 2.1.283,
  CLODE_LIVE_RENDER=1): the three frame scenes 0 differences (637 / 634 / 682 cells); native
  repaints every session identically (29,119 cells); the four sessions identical, every frame
  settled (type-edit 6 frames, 3,795 cells; resize 6, 4,393; scroll 8, 15,937; slash-menu 7,
  4,994); reset-invisibility identical over the same 29,119 cells with the resets firing on
  every call (type-edit 205 of 205, resize 403 of 403, scroll 652 of 653 plus the grow retry,
  slash-menu 520 of 520; the counts follow renders and vary run to run) and reset-patch-landed
  over 2,193 modules; D1 pass (1573 ms). Re-run after the sessions' `until` change (below):
  the same cells, frames and verdicts.
- **What CI now covers that it did not.** linux-x64-pty's sessions exercise the CellSegmenter
  painter instead of the classic one, both reset guards RUN, and the session step accepts no
  skip at all (it accepted the reset guards' named no-consumer skip while the pin had no
  consumer). The carve checks that skipped on a consumer-less bundle (paint-probe-gates,
  reset-patch-gates, text-probe-gates, bun-slice-ansi-arity) now also run in the ubuntu and
  windows suites, whose CLODE_PROVIDER_BIN is the pin.
- **The move was not free** (the section above this one, "2.1.283 broke every `clode build`"):
  four upstream changes a carve cannot see, each fixed; three carve scans that misread 2.1.283
  (paint-probe-word-packing read another module's `Lr`); the pin-keyed ratchets re-measured
  (wall tripwires, the shim-surface golden, the guard's SUBCOMMANDS, module-count floors); and
  three PTY harness assumptions the container mirror caught. e2e-ctrlz-tui typed its marker at
  spawn (a `--then-hex` with no delay ran at NaN) and never sent SIGCONT; it now suspends,
  continues (tui-screen `--signal`) and types. interactive-render-diff shared one HOME between
  native and quaude, and 2.1.283's one-time auto-mode notice went to whichever ran first; each
  side now gets its own. And the session turns settled on quiet alone: in the container a
  quaude's reply came after more than the 800 ms window (4 runs in 4), so the resize session
  compared a turn in flight with native's answered one; a send step may now wait `until` its
  reply is on screen (resize and scroll do).
- **In the Linux container mirror** (node:24.21.0-bookworm on ultimate-hat, 6 x86_64 CPUs;
  engine `tjs-linux-x64-musl` from CI run 36253515217; the final tree), every step of
  linux-x64-pty green in 2,266 s (37.8 minutes; 1,865 s at the old pin): the frame step 23 of
  23; the session step with no skip (native repainted every session identically over 28,275
  cells; type-edit 6 frames, 3,549 cells; resize 6, 4,147; scroll 8, 15,872; slash-menu 7,
  4,707; reset-invisibility over the same 28,275 cells, the resets firing on every call, and
  reset-patch-landed over 2,177 modules); the text and paint step 96 tests, `skipped 0`,
  against the linux-x64 2.1.283 oracle (the paint gate 577 ops, 0 differences);
  cell-profile-diff 0. The session step now takes 837 s (reset-invisibility RUNS, about 320 s
  of it), so the job costs about 6.7 minutes more than at the old pin, in that container.

**Phase 5 landed (2026-09-25/26): paint(), setCell() and the screen across frames are native's.**

- **Paint and damage, exactly native's** (the user's decision: damage rects EQUAL to native's,
  not merely covering). `scripts/lib/paint-probe.cjs` runs one probe inside native 2.1.278's Bun
  and under tjs + bun-shim; `test/fidelity/paint-differential.test.cjs` compares, after every op,
  every screen cell (decoded: grapheme, style key, link, width bits) and the packed return (end
  column, damage x1..x2). Scenarios that differ: **214 -> 0** on the original corpus (397
  scenarios, 409 ops) and **316 -> 0** on the extended one (526 / 577; before, per part: ascii
  64, clip 32, wide 21, tabs 52, zero-width 32, overwrite 23, runs 20, setcell 71, grow 1). Ten
  named rules in bun-shim.cjs, each with a same-named test whose literals are native's:
  PAINT-DAMAGE (every column written, same-value writes and cleared orphans included; nothing
  written is x1 65535, x2 0), PAINT-END, PACK-END, PAINT-TAB, PAINT-EDGE-WIDE, SCREEN-SPACER,
  PAINT-SPACERS, SCREEN-BOUNDS, SCREEN-ORPHANS, SETCELL-END. They answer the contract's named
  experiments (a wide glyph at the last column, x past the width, same-value writes, tab
  damage). Native is 2.1.251's JS painter, except that its damage covers every cell it writes.
- **A contract correction: `spacerHead` is not free.** The contract below called it free; native
  paint() writes one wherever a cluster does not fit before the right edge, not only at the last
  column (an advance-4 cluster at column 2 of 5 hits it too; PAINT-EDGE-WIDE), and the shim now
  writes it where native does.
- **Four sessions, frame by frame.** `test/tui-screen.cjs --script` takes a frame per scripted
  step once output settles (boot waits out a 12 s window: Clawd's random entrance animation and an
  effort notice that clears itself ~10 s in); `test/fidelity/sessions.cjs` states the four once.
  `interactive-session-diff`, native vs a fresh quaude: identical, every frame settled.

  | session | what repaints | frames | painted cells, 2.1.278 / 2.1.251 |
  | --- | --- | --- | --- |
  | type-edit | wide CJK, an emoji + skin tone, base + combining marks typed, erased, retyped | 6 | 2,035 / 2,035 |
  | resize | a wrapped reply at 100x40, 60x30, 120x40, 100x40 | 6 | 2,675 / 2,675 |
  | scroll | 121 lines at 320 columns (a 300-character token: grow-and-retry at first paint), paged and wheeled | 8 | 15,341 / 15,329 |
  | slash-menu | the menu opened and closed, the prompt cleared | 7 | 2,968 / 2,968 |

  `session-determinism` runs every session twice on native first and requires identical frames
  (2.1.278 three times, 23,019 cells; 2.1.251 once, 23,007), so a racy script fails as a racy
  script. Scroll's wheel step runs with `CLODE_TTY_MOUSE=1` on both sides: quaude's mouse and
  focus tracking are off by design (RECIPE.md X1), not a finding.
- **No session can see paint damage (measured, the scroll session's wheel-up step included).**
  Quaudes whose paint()/setCell() report no damage, or damage one column short, paint all four
  sessions exactly like native -- scroll's wheel notch too (15,341 cells on 2.1.278, both
  perturbations, re-measured after the wheel step landed): upstream's renderer clears and
  damages every region it repaints, so every cell paint() writes already lies inside damage it
  holds. **The paint gate is the only damage judge.**
- **Real-frame red proofs.** A quaude whose segment() never asks to grow fails scroll at "boot"
  (256 cell-classes: the 320-column rules stop at column 256); one whose tty never turns SIGWINCH
  into 'resize' fails resize at "back 100x40" (94); scroll without the X1 mouse knob fails at
  "wheel up"; a shim that carries the previous segmenter's grapheme index across a reset fails all
  four at "boot" in reset-invisibility (179; unpatched, the same shim paints like native).
- **Pool resets never change a frame.** A test-only quaude with the reset thresholds (16384 /
  2048; `scripts/lib/reset-patch.cjs`) patched to 0 resets before every segment() call.
  `reset-invisibility` judges it against the unpatched quaude over the four sessions (identical,
  23,019 cells on 2.1.278) and requires that the resets fired: every segment() call ran on a
  freshly reset segmenter -- type-edit 161 of 161, resize 237 of 237, scroll 588 of 589 (the
  other is the grow retry), slash-menu 187 of 187 (the counts follow renders per step and vary
  run to run; the frames do not). `reset-patch-landed` proves the test build is the patch alone:
  of 1,958 compiled modules only the patched one differs. A carve with no CellSegmenter consumer
  makes both SKIP with one named reason.
- **In CI.** linux-x64-pty's text step runs the paint gate, with the
  paint probe's packing check and the reset-site check, against the 2.1.278 text oracle,
  asserting `skipped 0`. A new step runs session-determinism, then interactive-session-diff, then
  reset-invisibility, one `node --test` each (node sorts the files it is given), and accepts only
  the reset guards' named no-consumer skip. **Before the pin moves**, CI builds from 2.1.251,
  which has no CellSegmenter consumer: its sessions exercise only the classic painter, the grow
  path is judged only locally against 2.1.278 (and at unit level by the paint gate's `grow`
  part), and the reset guards skip. **Once the pin moves**, CI covers CellSegmenter end to end
  with no workflow change: with the provider shaped as CI shapes it (minimised, 2.1.278), both
  reset guards ran ON DARWIN and passed (1,958 modules; 23,019 cells) -- the Linux container
  mirror below ran them only at the CURRENT pin (2.1.251), where they skip by name; it does not
  itself confirm the reset guards passing off darwin. Found on the way:
  reset-invisibility asked its provider for `--version`, which a minimised provider cannot
  answer, so in CI it would have skipped forever with the wrong reason; it now judges the version
  by what is built from it. Verified before any push in a node:24.21.0-bookworm container on
  ultimate-hat (6 x86_64 CPUs) mirroring every step of the job, engine `tjs-linux-x64-musl` from
  CI run 36172348016: all 13 steps green. The session step gave exactly the two named skips;
  native 2.1.251 linux-x64 repainted every session identically (22,163 cells), and the quaude
  matched it in all four (type-edit 1,789, resize 2,429, scroll 15,264, slash-menu 2,681: 41 cells
  a frame fewer than darwin, the banner's shorter cwd). The text step ran 95 tests, `skipped 0`,
  the paint gate 577 ops, 0 differences, against the linux-x64 2.1.278 oracle. **CI cost,
  measured there:** +502 s for the session step (determinism 226 s, sessions 273 s, the reset
  skip 1 s on the carve the session build warmed) and ~18 s in the text step (the paint gate 1 s,
  its two carve checks 17 s): the mirrored job went from ~22.4 to 31.1 minutes. **Once the pin
  moves**, reset-invisibility itself adds about 5 more minutes (two builds -- patched and
  unpatched -- and 8 session captures; measured locally at 268 s for that pair, task 6).

**Recorded, not fixed (phase 5):**

- **refreshGenerations' reset branch never fires live.** No session moves the style or chalk
  generation, so under the patched quaude it fired 0 times; only `test/reset-patch.test.cjs`
  runs it (it calls the same resetNative() every other reset takes).
- **`readCarve` has seven copies** in test/build-gates (shadow-writer-gates.test.cjs added a
  fifth, 2026-09-28, task 0b, tool-coverage-gates.test.cjs a sixth the same day, task 0c, and
  rg-probe-gates.test.cjs a seventh, grep-native task 4 — same convention, not a fix), and
  their consumer tests have drifted (`sgrCloseKeys` in one, `/\bCellSegmenter\b/` in
  another): one shared carve reader.
  One is unnamed: bun-ant-surface-gate.test.cjs's carve reader is an inline `read()`
  on its `defineGuard({...})` call, not a standalone `function readCarve`, so `grep -rn
  'function readCarve' test/build-gates` finds only the other six — check for this shape
  too before trusting that grep's count.
- **The naude deps fix (ccc2a04) is partial.** It detects a purge by each package's
  `package.json` only, so a lazily required file inside a used package that the $TMPDIR cleaner
  aged out is still lost, and the comment at naude-sea.cjs:32 claims more. On Windows a failed
  rmSync is swallowed and the move-aside's EPERM is a new hard failure; the legacy no-marker tree
  and the lost-race branch are untested. Options: a marker that lists every file, or the cache
  out of os.tmpdir() (NAUDE_CACHE exists). **A second, ordering bug (naude-sea.cjs:89):** the
  stale tree is rm'd BEFORE the fresh one is published, so `dir` is briefly missing and a
  concurrently running older naude's lazy require() can fail there; the fix is rename-to-stale,
  publish, THEN rm. **And (naude-sea.cjs:92-97):** a failed publish while `dir` is not whole
  currently throws; it could instead return `tmp` (already whole), which would turn the Windows
  EPERM first-run risk into a working launch rather than a hard failure -- recorded, not
  implemented this wave.
- **upstream-drift does not run the two phase-5 carve checks** (paint-probe-gates,
  reset-patch-gates) against `next`, the bundle they exist to warn about; one line in its
  tripwire step. It would have named paint-probe-word-packing's misread of 2.1.283 (another
  module's `Lr=8` taken for packWord's link shift) the day 2.1.283 was `next`.
- **Phase-5 test-infrastructure nits** (final-review triage, none blocking):
  - `scripts/lib/paint-probe.cjs:89` `String(e && e.message || e)` stringifies the whole error
    when `message` is empty.
  - `scripts/paint-differential.cjs:37` compares outside its try/catch (fix alongside
    text-differential.cjs; a throw there should exit 2 "harness", not surface uncaught).
  - `scripts/lib/text-probe.cjs:128` `runProbeOurs`'s shared error text no longer names the
    probe (thread `tmpPrefix` through).
  - `libexec/bun-shim.cjs:1326` SCREEN-ORPHANS clause 3 restates clause 1 (:1318) -- phase 6's
    `_csWrite` restructuring is the place to fold them.
  - `libexec/bun-shim.cjs:1295` setCell's "the word is written as given" is not a named rule.
  - `test/tui-screen.cjs:129` `--script` silently ignores `--send-hex`/`--then-hex`/`--resize`/
    SECONDS; `parseArgs` should refuse the combination.
  - `test/frame-diff.cjs:265` the capture-failure finding drops the thrown message (stderr
    only).
  - `test/fidelity/session-determinism.test.cjs:137` the control test asserts only
    `findings[0]`.
  - `test/frame-diff.cjs:214,273` `diffSessions().unsettled` is computed and tested, but
    `judgeSessions` recomputes the same thing from raw frames instead of using it.
  - `test/guards-population.cjs:134` no test pins `FRAME_CAPTURE_CALLS`' narrowness (only the
    82/28 floors it feeds).
  - Three identical control builders -- `staleCellControl`
    (`test/fidelity/interactive-session-diff.test.cjs:96`), `plantedControl`
    (`test/fidelity/reset-invisibility.test.cjs:367`), `plantedRuns`
    (`test/fidelity/session-determinism.test.cjs:99`) -- one `staleCellSessions()` in
    `test/frame-diff.cjs`.
  - `test/guards-population.test.cjs:66` hand-builds a POSIX path
    (`.split(path.sep).join('/')`) instead of `toPosixRel()`.
  - `test/fidelity/paint-differential.test.cjs:69` copies `text-differential.test.cjs`'s
    (`:147`) oracle skip chain; consolidate when the next oracle gate arrives.
  - Re-run the reset red proof with BOTH builds perturbed (`Q=<t6>/qstale-unpatched`), so
    `reset-patch-landed` cannot also read BROKEN and mask `reset-invisibility`'s own verdict.
  - `libexec/clode-build.cjs:596-599` builds the staging path inline and does not export it;
    `stageCarve` (test/build-gates) re-derives the same path by hand.
  - `test/bun-shim-cell-segmenter.test.cjs`'s `PAINT_RULES` tests run in no CI leg (they need
    tjs, and the file's Windows-only skips complicate wiring into the text step); the paint
    gate already covers the same behaviour in CI (Ruling R12).
  - First-run risks to watch, unproven either way: ubuntu-latest running
    `test/tui-screen-script.test.cjs`'s fake-TUI pty group for the first time inside the
    concurrent suite ("hi" arriving as two chunks); windows-latest's two new
    `test/naude-sea.test.cjs` tests adding a second directory rename right after extraction
    (Defender/indexer EPERM).

**What remains:**

- **Phase 6.** `reordered`: the contract below said it was false everywhere quaude normally
  runs, but the 2.1.278 carve sets it from a host-terminal check (`xf()` ->
  `yC.of(G().host).isNeeded()`, rp2.pretty.js:16606: `WT_SESSION` set, or `TERM_PROGRAM` is
  `vscode`), so Windows Terminal and VS Code's terminal reach it. And performance, measured
  under tjs (the task-2 review's figure was Node-only): paint() of a 120-column ASCII line is
  ~1.9x slower than before phase 5 (22.9 -> 43.7 microseconds); of 60 CJK clusters, ~1.5x
  (20.5 -> 30.7 microseconds); structural, not allocation. **Phase-6 lead:** a narrow-cell fast
  path (keep `this.*` in locals; write a narrow cell directly when the target cell is neither
  wide nor spacerTail) measured 21.3 microseconds on the ASCII sample, with a matching screen
  and return -- it restates part of SCREEN-BOUNDS/PAINT-DAMAGE, so it belongs behind the paint
  gate. Profile on the slow boxes first.
- ~~**`Bun.wrapAnsi`** (the phase-3 follow-up below): measure whether it ever changes a PAINTED
  cell before a phase-3-sized effort.~~ DONE: it did (98 cells of a wrapped table), and it is
  native's now (below).

**Phase 4 landed (2026-09-25): OSC-8 hyperlinks are native's.** CellSegmenter parsed OSC 8 but
never interned a link (`uris` stayed `['']`, every run's link 0), so a link painted as plain
text where native paints a hyperlink, and the segmenter gate could not see it (it judged text,
advance, tab and style, never the link). Measured against native 2.1.278 (Bun 1.4.3) -- every
UTF-16 code unit in the parameter and in the URI position of a link, and a links corpus through
all four text consumers -- the rules are stated once in `libexec/unicode-text.cjs`:

- **OSC-8, shared with `Bun.sliceAnsi`.** It is exactly the grammar SLICE-LINKS already read,
  now ONE function (`oscLink`) both readers call, each finding where an OSC ends by its own
  escape grammar: a body `8;`, parameters up to the next `;`, the URI after it verbatim
  (controls, C1, NUL, lone surrogates, any length; `8;a;b;u` links `b;u`) up to BEL, U+009C or
  ESC \. An empty URI closes; there is no nesting; anything else (one `;`, `08;;`, `88;;`,
  another OSC, an ESC that is not ST, CAN, SUB, unterminated) opens and closes nothing, and so
  do SGR 0 and RIS. A mutation of it turns the segmenter AND sliceAnsi gates red; old and new
  sliceAnsi agree on 300,000 random link-heavy strings.
- **CELL-LINK, the segmenter's own.** A cell takes the link in force where its cluster STARTS
  (as it takes its style); each `segment()` starts with none; `uris` holds the URI alone, one
  entry per URI whatever its `id=`; a URI is interned as it is READ, even after the last cell,
  where a style key is interned only for a cell that has it. The escape layer now records an
  ESC \ terminator as such, so the segmenter can tell the ST from any other ESC.

Gate first, then the fix. The segmenter gate's rows now carry each cell's link as the caller's
`runWords()` reads it, and `test/build-gates/text-probe-gates.test.cjs` gained
`text-probe-caller-link`, which checks that restatement against the carve (green on 2.1.278 and
2.1.282; red when the probe's read drifts). A new corpus part, `links` (395 strings, its own
floor 380). **text-diff-segmenter: 1,168 of 1,177,506 strings differ -> 0** (escapes 413, slice
probes 393, links 362; one class: native links the cells, ours none); stringWidth, Intl and
sliceAnsi stayed 0 over the new part; cell-profile-diff exit 0; the freshness gate green. Each
CELL-LINK sub-rule is load-bearing in the corpus: keeping the parameters in the URI, letting any
ESC end a link, an empty URI closing nothing, carrying a link into the next `segment()` and
applying a link to the cluster it falls inside turn the gate red (366, 8, 311, 32, 8 strings of
the links part). `test/bun-shim-cell-segmenter.test.cjs`'s phase-4 pin went red with the fix, as
written, and was re-taken as three CELL-LINK tests with native's literals.

**On the screen.** `test/fidelity/interactive-frame-diff.test.cjs` gained a third guard,
`tui-reply-hyperlinks`: a turn typed into the prompt, answered by the canned mock with a
markdown link and a bare URL, the frame compared cell for cell with links judged; the reference
must show the reply and paint both links. Native paints NO OSC 8 under the harness
(TERM=xterm-256color, TERM_PROGRAM removed: upstream's detection finds no support and prints
`the docs (https://example.com/docs)`), so both sides get `FORCE_HYPERLINK=1`, the switch that
detection reads first, and the user setting `showTurnDuration: false`, whose line carries the
wall-clock time. darwin-arm64, 100x40, examined 353 / 336 / 398 for the three scenes: native vs
itself 0; the pre-phase-4 quaude (whose shim members hash to 1d98cc1's) 64 cell-classes on the
reply row (link 32, sgr 32: native underlines what it links), the other two scenes 0; fresh
quaudes of this tree 0 on all three against native 2.1.278 and against native 2.1.251. D1 PASS
on both (1762 / 1488 ms).

**An instrument fix the scene needed, and a finding it makes.** `captureFrames`
(`test/frame-oracle.cjs`) captured with `spawnSync` from the very process serving the canned
mock, so the mock never ran during a capture and no typed turn could ever be answered: the TUI
spun with zero requests seen. It now captures asynchronously (`captureFrameAsync`,
`test/e2e-pty.cjs`), which left the other two scenes at 0. That is likely also what RECIPE G2's
"a mock key spins forever without ever dialing ANTHROPIC_BASE_URL" observed: measured with an
answering mock, native 2.1.278's interactive first turn sends HEAD /api/hello, then POST
/v1/messages, and paints the canned reply. G2's row is not edited here; it should be re-driven.

**Recorded, not fixed (phase 4):**

- **Style keys for styles no cell has.** Native interns an `sgrKeys` entry only for a cell's
  style (`ESC[1m ESC[0m a` leaves `sgrKeys` at `['']`); the shim interns each intermediate
  style as it applies it. The caller reads keys only by a cell's run, so the one observable is
  the pool size the caller resets at (16,384 entries): at worst an earlier reset. Measured
  2026-09-25.
- ~~**The link scene has not been mirrored on linux-x64.** CI's linux-x64-pty job runs the frame
  gate against the pinned 2.1.251 and will run the new scene on the next push; the darwin
  2.1.251 drive above is the evidence so far.~~ DONE: CI run 36172348016 (9abb067) ran
  `tui-reply-hyperlinks` green in linux-x64-pty.

**Phase 3 landed (2026-09-24/25): quaude clusters, sizes and slices text exactly as native Bun
does.** One module, `libexec/unicode-text.cjs`, serves all four text consumers through three
MEASURED profiles of one clusterer (controller rulings R15-amended, R20, R31): `uax29` for
`Intl.Segmenter` (native's ICU is UAX #29 17.0.0; GraphemeBreakTest 17.0.0 766/766), `bun-cell`
for `Bun.ant.CellSegmenter` and `Bun.stringWidth` (Bun's own clusterer: Unicode 16.0.0 cluster
data plus eleven named, measured rule deltas, uncapped cluster widths, the escape layer, 255
cell-advance saturation), and `bun-slice` for `Bun.sliceAnsi` (bun-cell plus two deltas, and
native's separate escape grammar and style replay). Its tables are GENERATED, never typed, by
`scripts/gen-unicode-data.cjs` from sha256-pinned UCD files plus native's own per-code-point
widths, and `test/unicode-data-fresh.test.cjs` regenerates and compares them.

Against native 2.1.278 (Bun 1.4.3), exact equality, strings that differ:

| consumer | before phase 3 | now |
| --- | --- | --- |
| `Bun.ant.CellSegmenter` (cells: text, advance, tab bit) | 234,044 | 0 |
| `Bun.ant.CellSegmenter` (the style each cell PAINTS; judged since the final fix wave) | 2,014 | 0 |
| `Bun.stringWidth` (both ambiguous settings) | 49,910 | 0 |
| `Intl.Segmenter` | 5,694 | 0 |
| `Bun.sliceAnsi` (eleven cuts per string) | 250,673 | 0 |

The gates are `test/fidelity/text-differential.test.cjs` (four defineGuards) over 1,177,111
strings: every code point (1,114,112, lone surrogates included), 19 composed cases, 586 cell
probes, 50,081 escape-layer strings, 4,855 slice probes (every SGR code 0-107 among them), the
5,225 sequences of emoji-test 17.0 and the 2,233 non-ASCII literals of the 2.1.278 carve. (The
"before" counts are over the corpora of the tasks that took them to 0: 1,172,256 strings for the
first three, 1,176,930 for sliceAnsi.) `scripts/cell-profile-diff.cjs` re-proves both clusterer
profiles against native's own two clusterers, 0 differences: GraphemeBreakTest 17.0 (766) and
16.0 (1,093), emoji-test, the probes, and a 25,624,576-string per-code-point sweep.

**Unicode version.** Widths track 17.0.0, chosen by counting width disagreements with native
over every code point: 15.1.0 382 (215 assigned), 16.0.0 184 (27), 17.0.0 27 (27) — and those
27 are the same in every version (the 26 Regional Indicators are 1 wide alone, U+20E3 is 2
wide alone), so they say nothing about the version and none needed an override. CellSegmenter's
CLUSTERER data is 16.0.0 (`CELL_UNICODE`: thirteen join templates over every code point match
16.0.0 and no other pinned version). That constant is measured, not read from anything the
freshness gate regenerates, so a Bun clusterer bump would not move the table: CI's
`cell-profile-diff` step is its detector (R24).

**On the screen.** `test/fidelity/interactive-frame-diff.test.cjs` gained a second guard,
`tui-prompt-wide-glyphs`: U+4E2D U+6587, U+1F44D U+1F3FD, the U+1F1FA U+1F1F8 flag, e U+0301 and
U+2764 U+FE0F typed into the prompt (no Enter, 6 s after boot), then the frame compared cell for
cell with native's. 0 differences against native 2.1.278 and 2.1.251 on darwin-arm64, and
against 2.1.251 in a linux-x64 container mirroring CI; the pre-phase-3 builds differ on the
prompt row (2.1.278: 14 cell-classes, 2 of them width; 2.1.251: 8). D1 passes on both fresh
builds (test/fidelity/RESULTS.md, 2026-09-25). Typing needed an instrument fix first:
`test/tui-screen.cjs` sent hex payloads as latin1, so every byte >= 0x80 reached the child as two.

**In CI (task 8, not yet pushed).** `linux-x64-pty` installs the TEXT ORACLE native at the
version the generated header names (`scripts/oracle-native-version.cjs`, independent of
UPSTREAM_PIN: it judges, it is never built from), warms every pinned UCD file online (a failed
fetch fails that step by name), runs the text gates, the freshness gate, the UAX #29 test and
the sliceAnsi arity tripwire OFFLINE from that cache asserting `skipped 0`, and runs
`cell-profile-diff`, which now REFUSES (exit 2) a native of another version instead of warning.
Verified before any push in a node:24.21.0-bookworm container on ultimate-hat mirroring every
step of the job (task-8 report), twice (before and after the lazy-Intl commit): all twelve
steps green, every text gate RAN (67 tests, `skipped 0`), and the linux-x64 2.1.278 native agrees with the darwin-generated table (the
freshness gate is green there), so one table serves both. **CI cost, and it is real:** that
container (6 x86_64 CPUs) spent 11m37s and 11m47s in the text-gates step, almost all of it the
text-differential gate, plus 41 s in cell-profile-diff; on darwin-arm64 the same gate takes
3m43s under tjs (it was ~68 s before sliceAnsi's eleven cuts per string). If the runner's time
is ever worth more than the gate's breadth, the lever is the corpus (by count, the 1,114,112
single code points are 95% of it; not measured per corpus), not a skip.

**Three gate blind spots closed in task 8 (R32).** (1) The sliceAnsi close/attribute table was
only SAMPLED (of the colours, 31, 91 and the 38/48/58 extended forms; chalk's everyday 30,
32-37, 40-47, 90, 92-97 and 100-107 never): the slice corpus now carries every SGR code 0-107
in two templates, and dropping 97 from the bright-foreground range turns
`text-diff-sliceansi` red (2 findings) where it had stayed green. (2) The ellipsis refusal had no
carve-time alarm: `test/bun-slice-ansi-arity.test.cjs` fails if any `Bun.sliceAnsi(` call in a
carved bundle passes a 4th argument or is reached through an alias (2.1.278: 5 calls, all three
arguments; it skips on 2.1.251, which does not use Bun.sliceAnsi). The refusal stays on a WIDTH,
not on `ellipsis !== ''`: measured first, native treats a zero-width non-empty ellipsis (U+200B,
a mark, an SGR, an OSC-8 open; 448 cases) exactly as no ellipsis. (3) The probe now
availability-checks `Bun.sliceAnsi` like the segmenter (2.1.251's Bun 1.4.1 has it anyway).

**The painted style, and R29 corrected (final fix wave, 2026-09-25, ruling R33).** R29 said that
native keeping unknown and colon SGR keys (`ESC[99m`, `ESC[4:3m`) where the shim dropped them
could change only the run COUNT, which nothing paints. That was asserted, not measured, and it
was wrong. The segmenter gate now judges what is painted: each cell's row carries its run's
`sgrKeys` entry as the bundle's own `ansiCodes()` reads it (index 0 is no style; each open code
the bundle's SC regex accepts, with its close code). Against native 2.1.278 that column differed
on 2,014 of the gate's 1,177,111 strings (4 escapes, 2,010 slice probes; the text identical
everywhere): 1,392 a code native keys that ours dropped (5 6 10-19 20 21 26 50-52 56-89 98 99
108+, 58 the underline colour among them); 375 a bare or short 38/48 (native keeps it bare and
reads what follows as codes, ours dropped the whole SGR); 129 more than 32 parameters and 71 a
colon form (native keys each WHOLE in its first parameter's attribute, where SC then drops it, so
`ESC[4m ESC[4:3m` is NOT underlined); 30 a parameter over 255 (whole too); 17 order only (native
moves a replaced style to the end). Measured rule by rule (every code 0-130 alone and after
another, compound, extended, colon and over-long forms, values past 2^32), the rules now live
once in `libexec/unicode-text.cjs`: the SGR- rules both native readers share (SGR-PARAMETERS,
-CLOSES, -ATTRIBUTES, -APPLY, -WHOLE) and each reader's own (SLICE-STYLES, CELL-SGR); bun-shim's
hand-written attribute table is gone. 2,014 -> 0 over the full gate, 0 over 40,000 random SGR
strings (segmenter and sliceAnsi), and on a fresh 2.1.278 quaude both frame scenes are 0 and D1
passes (1555 ms). The column restates the bundle's `ansiCodes()`/SC, so
`test/build-gates/text-probe-gates.test.cjs` checks that restatement against the carve it is
given. In the same wave each corpus part got its own floor (a truncated part is BROKEN, naming
it; before, only the total, 95% code points, was floored), and the arity tripwire also refuses a
spread argument and runs, with the style check, against upstream's `next` in upstream-drift.

**Recorded, not fixed — each a written divergence or a finding, with its ruling:**

- **R22, darwin libicucore's PUA quirk.** darwin's native `Intl.Segmenter` treats 39 private-use
  code points (U+F870-F87F, F884-F899, F89F; Apple's corporate-use variant tags, apparently) as
  extending. The polyfill does NOT copy it: `uax29` stays pure UAX #29, one implementation
  everywhere, and linux native presumably lacks it. The intl gate's corpora hold none of them.
- **R27, 17 stringWidth probes under the pinned 2.1.251.** The rules follow Bun 1.4.3 (the
  bundle this phase exists to absorb). Under 2.1.251's Bun 1.4.1 every broad corpus is 0 where
  it was 4,206 code points + 42,134 escape strings + 445 probes before; 17 exotic probes still
  differ (1.4.1 takes the FIRST code point as the cluster's width base and caps at 2: a
  zero-width Prepend base, spacing marks before VS16). A per-Bun-version profile is YAGNI while
  the pin is moving to 2.1.278.
- **R28, two pre-existing product bugs found by the instruments.** tjs's `TextDecoder` drops
  EVERY U+FEFF it decodes, not just a leading BOM (`a U+FEFF b` reads back as `ab` through
  node-shim's `fs.readFileSync(f, 'utf8')`, `TextDecoder` and `string_decoder`;
  `Buffer.toString` keeps them) — a product bug whose root fix is in the engine; the text probe
  works around it with all-ASCII JSON. And the naude smoke (clode-native acceptance 4) runs with
  the AMBIENT HOME: a cached GrowthBook `.claude.json` there makes the 2.1.278 bundle under Node
  exit 0 after `HEAD /api/hello` without ever POSTing — likely the root of the
  "load-sensitive naude smoke flake" task 5 saw; a hermetic HOME in `smokeTarget` is the fix.
- **The graphemes pool's pre-seed.** Native starts `graphemes` with 98 entries; ours starts
  empty. The caller only ever reads the indices a `segment()` hands it, so it is unobservable.
- **`string-width` stays in `deps/claude`, now for two reasons that are not the product's
  `Bun.stringWidth`.** Measured: no product code requires it since task 6. Until 2026-09-26
  `wrap-ansi` (which backed bun-shim's `Bun.wrapAnsi`) also depended on it; wrap-ansi has left
  the closure since (below), so the one reason now is that `test/node-shim-esm` and
  `test/node-shim-vflag-regex` exercise the npm package itself under tjs, which the shipped
  stringWidth cannot stand in for. Its direct listing is therefore kept.

**Phase-3 follow-ups (LATER, as the final review triaged them, 2026-09-25):**

- ~~**`Bun.wrapAnsi` is a fifth width consumer, still on npm rules.**~~ **DONE (2026-09-26;
  recorded 2026-11-20): `Bun.wrapAnsi` is native's.** It was npm `wrap-ansi`; it is now
  `wrapAnsi` in libexec/unicode-text.cjs, the ONE text implementation, its rules MEASURED in
  native 2.1.283 and stated once as twelve named rules (WRAP-ARGUMENTS, -NARROW, -NEWLINE,
  -VERBATIM, -SPACE, -TAB, -TRIM, -HARD, -WIDE, -ROW-WIDTH, -SGR, -LINK), each with a
  same-named test in test/unicode-text.test.cjs whose literals are native's. The ones that
  differed from npm: a tab is a 0-wide word character, never expanded (WRAP-TAB); only the last
  one-number SGR is closed and reopened at a row end, so italic holding bold keeps its italic
  across the break (WRAP-SGR); CR and CRLF become LF (WRAP-NEWLINE); text is never normalised
  (WRAP-VERBATIM: npm NFC-normalised, so U+0340 came back as U+0300); a word wider than the row
  breaks code point by code point with U+20E3 at 0 (WRAP-HARD); the row width is summed across
  an ASCII seam, as Bun does (WRAP-ROW-WIDTH, linear where a first cut was quadratic).
  - **The text gates, native 2.1.283 vs ours under tjs** (test/fidelity/text-differential.test.cjs):
    `text-diff-wrapansi` (every corpus part, 18 width/option cases a string) 235,366 of
    1,180,218 strings -> **0**; `text-diff-wrapansi-cases` (corpusWraps() at 84 cases) 1,032 of
    1,955 -> **0**. Per part, re-measured 2026-11-20 against
    native with the baseline's own npm wrap-ansi 10.0.1 (45d8ca5's bun-shim under tjs, and the
    package under node: the same 235,366 strings, string for string): code points 183,005 of
    1,114,112, composed 9 of 19, cell probes 525 of 586, escapes 42,339 of 50,081, slice probes
    3,199 of 4,855, links 294 of 395, emoji-test 4,799 of 5,225, wraps 1,032 of 1,955, bundle
    literals 164 of 2,990; ours 0 in every part. wrap-ansi 10.0.2 (Renovate's later bump) differs
    on 46 fewer (composed 8, escapes 42,294): the package moved, not the engine. The other four text gates, the paint gate and
    cell-profile-diff stayed 0. text-probe-wrap-options checks that the carve's 18 call sites
    pass only option shapes the gates judge (its floor raised 1 -> 18 on 2026-11-20; at 18 it
    has run only on this box and in the container below, never in CI: it awaits its first run
    on main).
  - **The screen.** `tui-reply-wraps` (interactive-frame-diff: a reply whose markdown table wraps
    tabs and italic-around-bold) was VIOLATION before, 98 of 1,239 cells (glyph 85, sgr 13), and
    is OK after, on darwin and in CI's linux-x64-pty (run 44718991403). In a
    node:24.21.0-bookworm container mirroring that job (2026-11-20): the scene OK over 1,214
    cells, the frame step 28 of 28 and the text step 121 of 121 with 0 skipped, the text step
    taking 1,509 s on 6 x86_64 CPUs (CI's took about 21 minutes in run 44718991403).
  - **The npm package.** wrap-ansi and its ansi-styles left deps/claude and quaude's derived
    closure (18 -> 16 packages; a quaude 44,224 bytes smaller). string-width stays (above).
  - **Speed.** Under tjs ours takes 1.09x to 1.18x of npm wrap-ansi's time on the measured
    samples; 8,000 zero-width words take 6 ms in node and 2,000 take 9 ms under tjs. Not yet
    profiled on the slow boxes (phase 6).
  - **Quadratic, as native is (final-review fix wave, 2026-11-20).** With trim on, a word of
    0-width non-ASCII text after a separator (a combining mark, a ZWJ) makes WRAP-ROW-WIDTH
    re-measure the whole row, so N such words cost O(N^2). Native does the same: measured at 80
    columns, `{trim:true}` and `{trim:true,hard:true}`, with the preload oracle and the same
    inputs, each doubling of N quadruples the time on both sides. U+0301 + SP, N times: native 39
    / 163 / 662 ms at N = 4,000 / 8,000 / 16,000, ours under node 175 / 735 / 2,883 ms. `a` + (SP
    U+0301) x N: native 147 / 569 / 2,309 ms, ours 422 / 1,657 / 6,641 ms. U+200D + SP: native
    39 / 155 / 661 ms, ours 221 / 837 / 3,448 ms. Every output identical. Faithful, so not
    changed; ours costs 3-5x native's constant, and tjs more again.
  - **Every SGR code crosses a wrap as native's (2026-11-20).** WRAP-SGR reuses SGR-CLOSES, which
    was measured against native's slice and segmenter. corpusWraps() now also opens each
    single-number SGR code 0-110 over two bodies that wrap (222 strings; the corpus is 2,175).
    Native and ours differ on 0 of them at FULL_WRAPS. A planted SGR-CLOSES error (74 no longer
    closed by 75) reads 2 differing.
  - **joinsSpace is held to the clusterer.** A test checks that joinsSpace(cp) equals "space +
    cp is one bun-cell cluster" for every code point. The one exception is the lone surrogates,
    where native sums (measured; WRAP-ROW-WIDTH's U+DC00 literal). OPEN (final re-review
    2026-11-20): only the LOW half is native-measured; the exception covers D800-DFFF. Add one
    native-literal row with a lone U+D800 at a word's start. Also OPEN: time the quadratic case
    above under tjs on the slow boxes (phase 6), and confirm floor 18 (text-probe-wrap-options)
    on the Windows carve from its first CI run. joinRows' redundant
    `code !== 0` check is gone; the ESC[m literal in WRAP-SGR's test pins sgrCloseCode(0) === 0.
- **Next candidate: `Bun.stripANSI` is still npm `strip-ansi`** (bun-shim's `_stripAnsiFn`), and
  nothing judges it against native. The 2.1.283 carve calls it once. To measure it: add a
  `stripANSI` key to scripts/lib/text-probe.cjs's PROBE_SOURCE and KEYS, run
  `node scripts/text-differential.cjs --native <2.1.283> --corpus escapes` (and `links`, `wraps`)
  and read its count; a sixth text gate follows only if it is not 0.
- **The UCD warm-up fetches from unicode.org on every CI run.** Recommended: an
  `actions/cache` step before it, keyed on `hashFiles('scripts/unicode-inputs.json')` with NO
  restore-keys (a restore-key is a rolling prefix and would hand back another pin's files), so
  the warm-up only verifies what the cache restored.
- **Task 3 M1:** offline, an EMPTY sha256 pin reads as a cold cache (exit 3, the freshness gate
  SKIPS) instead of being refused as "no sha256 pin"; online, `fetchVerified` downloads the
  unpinned file before refusing. Check the pin before the cache and the network.
- **Task 3 M2:** no test that a cached file not hashing to its pin is never returned (the core
  "refuses unverified inputs" invariant).
- **Task 3 M4:** the generator does not refuse an empty `nativeVersion()`, which would write a
  header the text gates then SKIP against forever (R11).
- **Task 4b M1, the CELL_UNICODE self-check:** generation does not re-measure which Unicode
  version CellSegmenter's clusterer tracks; it should probe the three CLUSTER-DATA-16 literals
  (and a 15.1 discriminator) against native and refuse on disagreement. CI's cell-profile-diff
  catches a drift only after the fact.
- **Task 6, companion sites derived rather than listed:** shim-companions' SITES is
  hand-maintained, and missed `scripts/m3-live-roundtrip.sh` (it now copies unicode-text.cjs;
  it is still not a SITE, the scan wanting quoted names), `spike/quickjs/qemu/stage-m4.sh:31` and
  `stage-p3.sh:58` (they stage bun-shim.cjs without its companion, whose require then throws at
  load) and `test/clode-build-naude.test.cjs:49`. Derive the sites by scanning for whatever
  stages bun-shim.cjs; fix or mark dead the spike scripts.
- **Task W, seven `--out quaude` tests:** seven build tests still pass `--out quaude` without
  `.exe` on win32 (the class A2 fixed for windows-amd64-tui); one shared quaudeOutName() would
  fix them and the two inlined choices.
- **Rules restated in two or three places:** the SLICE string terminators in `sliceString` and
  `readString` (plus a redundant `ESC \` consumption, measured unobservable); the 7-bit
  introducer letters, three times; the caller's SC regex in test/bun-shim-cell-segmenter.test.cjs
  beside the probe's (only the probe's copy is checked against the carve); the "which sequences
  apply" rule in test/unicode-text.test.cjs's SGR helper beside bun-shim's.

**Slow box (step 6, measure only).** Tiger PPC: BLOCKED on 2026-09-25 — no qemu guest was
running on this Mac (nothing listening on port 1215) and no current darwin-ppc engine was at
hand (the last CI run published none; a stale engine template breaks `clode build`), so the
cross-built first-frame timing is still owed. On darwin-arm64, first frame to the prompt
glyph, 10 interleaved runs each, canned mock: pre-phase-3 quaude 1522 ms median, phase-3 1575 ms
(+3.5%), native 2.1.278 369 ms. The one lever measured (the task 6 review's note): the Intl
polyfill evaluated unicode-text.cjs's tables at EVERY tjs loader boot, including the builder
and workers that never segment; requiring it at the first `segment()` instead takes a bare
loader boot from 44.1 to 20.0 ms and `clode --version` under tjs from 90.5 to 66.4 ms, and was
applied. It does not move a quaude's first frame (1572 ms), because bun-shim loads the module
anyway.

**What remains:** ~~phase 4 (OSC-8 interning — links are consumed, never interned)~~ DONE
2026-09-25 (the block above), ~~phase 5 (the stateful surfaces below)~~ DONE 2026-09-26 (the
phase-5 block), phase 6 (`reordered`, and performance on the slow boxes — starting with the Tiger
first-frame number above).

**Phases 1-2 landed: the 2.1.278 TUI paints, and its initial frame matches native.**
`libexec/bun-shim.cjs` now provides `Bun.ant` with exactly one member, `CellSegmenter`
(pools, packing, `segment`/`paint`/`setCell`, the SGR parser with the exact open/close
spellings). Measured on darwin-arm64 against native 2.1.278 with `test/frame-oracle.cjs`:
**709 differing cell-classes -> 0**, and D1 (`scripts/tui-probe.mjs`) went from "paints
nothing" to PASS; the pinned 2.1.251 still passes D1. `test/bun-shim-cell-segmenter.test.cjs`
pins the contract by playing the caller's own arithmetic, and `test/bun-shim-ant-gap.test.cjs`
pins the membership (a second member is red). What is NOT done, and is pinned as wrong in that
test so fixing it forces a re-take:

- ~~**phase 3, clustering and width.** Clustering is per CODE POINT and every non-control code
  point is one column wide. A CJK glyph or an emoji anywhere on a line shifts the rest of it.
  The initial frame is 0-diff only because it contains nothing wide.~~ DONE 2026-09-25 (the
  block above); the pins were re-taken as native's measurements in task 6.
- ~~**phase 4, OSC-8.** Hyperlinks are consumed but never interned, so links do not work.~~
  DONE 2026-09-25 (the phase-4 block above); the pin was re-taken as native's measurements.
- ~~**phase 5, the stateful surfaces** (damage under partial repaint, scroll, resize; the
  grow-and-retry and pool-reset paths under a real session)~~ DONE 2026-09-26 (the phase-5
  block); **phase 6** (`reordered`, performance on the slow boxes) not started.
- ~~**Unmeasured choice:** a re-applied SGR slot is replaced IN PLACE (so chalk re-opening an
  outer colour reuses one style id). The initial frame never re-applies, so what native does
  there is an open experiment for a multi-frame oracle script.~~ MEASURED 2026-09-25 (final fix
  wave): native moves a replaced style to the END, unless it is re-opened exactly as it is
  (CELL-SGR); the in-place choice was wrong, and the shim now does what native does.
- **The NetBSD leg has not been re-driven** with the segmenter. Its 2026-09-22 D1 failure was
  earlier than painting (no reply to the capability handshake, exits in the boot window), so
  the segmenter alone is not expected to fix it.

Upstream 2.1.278 moved Ink's screen model onto a NATIVE cell segmenter in Anthropic's own
private Bun namespace. The bundle asks for it once, unconditionally, and refuses to
degrade:

```js
function vs(n){ if (typeof Bun.ant?.CellSegmenter !== "function")
                  throw Error("This build of @anthropic-ai/bun-internal has no "
                            + "Bun.ant.CellSegmenter; src/ink needs bun-internal >= "
                            + "the version pinned in package.json.");
                return new Bun.ant.CellSegmenter({ ambiguousIsNarrow: !0, substitute: n,
                  screen: { widthMask: 3, narrow: 0, wide: 1, spacerTail: 2, spacerHead: 3,
                            emptyCharIndex: 0, spacerCharIndex: 1, emptyWord: jn(0,0,0),
                            tabWidth: cwt } }) }
```

`vs()` is a CLASS FIELD initialiser on the object the screen painter builds
(`class Mf { native = vs(qot); ... }`), and the painter (`cOe`) constructs one in its
constructor with no flag, no env lever and no fallback branch. So on a host without it
every frame throws from `onRender`, which is a microtask — the runtime stops, and before
today's engine patch it stopped in total silence.

**Measured surface** (from `chunk-rp2p2mxd.js` in the 2.1.278 carve, so this is what an
implementation has to satisfy — not a guess):

| member | shape |
| --- | --- |
| `segment(text, cells, runs, reordered)` | fills two caller-owned `Int32Array`s, returns the cell count, or a NEGATIVE number meaning "your buffers are this small, grow and call again" |
| `paint(cells, width, x, y, segCells, count, undefined, charIndices, runWords)` | composites a segmented run into the screen grid; returns a packed damage rect the caller unpacks with `Math.floor(u/1048576)%65536` and `Math.floor(u/68719476736)` — a 64-bit value handed back as a double |
| `setCell(cells, width, x, y, charIndex, word)` | one cell; same packed-damage return |
| `graphemes` | grow-only intern pool of grapheme strings, indexed by the cell words |
| `sgrKeys` / `sgrCloseKeys` | NUL-joined SGR open/close code strings, indexed the same way |
| `uris` | OSC-8 hyperlink pool |

Cell words are packed `style << 17 | link << 2 | width`, widths are
`narrow/wide/spacerTail/spacerHead` under a 2-bit mask, and the whole thing is
re-created (`resetNative()`) whenever a pool crosses 16384 entries. None of that is
documented anywhere; all of it has to match, or the screen corrupts rather than fails.

**Why this is not a shim-sized job.** It is a full text -> grapheme -> terminal-cell
pipeline with an undocumented binary contract, and the only oracle is native Claude Code
on macOS/Linux — which means frame-differential testing, not unit tests. It is the same
class of work as `Bun.Transpiler`, and considerably more load-bearing: without it there is
no TUI at all on any target quaude exists to serve.

**What is already done, so nobody redoes it:** `Bun.sliceAnsi` (npm slice-ansi on 2026-09-22;
since 2026-09-25 it is libexec/unicode-text.cjs's own, judged against native — see phase 3 above),
`Intl.Segmenter`'s missing `segments.containing()`, `Bun.sleepSync`, and the engine's
unhandled-rejection-drain use-after-free are all fixed and driven on darwin-arm64 and on
the live NetBSD/arm64 guest; the pinned 2.1.251 build still passes D1 on both. The gate
that would have named this on the day .278 appeared now exists
(`test/build-gates/bun-ant-surface-gate.test.cjs`), and it is RED against .278 on purpose.

**The contract is now derived, not guessed (2026-09-22).** The caller is the spec: every
call site lives in one carved module (`chunk-rp2p2mxd.js`), and what it never reads, we may
choose. Only three sites exist — `class Mf { native = vs(qot) }`, the `A0 ??= vs([])`
singleton `px()` uses for `setCell`, and `Mf.resetNative()`. The distinction that makes this
tractable:

- **OBSERVED, must match:** the three fields the caller reads out of the scratch cells
  (`cells[2i+1] & 255` = advance width, `& 256` = tab, `>>> 10` = run index); `runs[2j]` /
  `runs[2j+1]` as pool indices with **0 reserved** in both (`ansiCodes(0)` short-circuits;
  a uri index of 0 means no link); pool index STABILITY and append-only growth (the caller
  memoises `styleIds[]`/`linkIds[]` across calls); the exact SGR open spellings, their
  ORDER (style identity is order-sensitive), and their close codes compared by identity
  (`22m` bold/dim, `23m` italic, `24m` underline, `27m` inverse, `29m` strike, `39m` fg,
  `49m` bg, `55m` overline); the packed return's three fields (bits 0-19 the new cursor
  column, 20-35 damage x1, 36+ damage x2); `spacerTail` (2) as the spelling for the second
  half of a wide grapheme, because `Yd()`'s blit fixups test for exactly `1` then `2`.
- **FREE, the caller never looks:** how `cells[2i]` encodes a grapheme; whether a wide
  grapheme takes one scratch cell or two (`width()` only SUMS the advances); the exact
  negative `segment()` returns, as long as its magnitude is >= the cell count (the caller
  reallocates to `2*max(-u, oldLen)` and retries exactly ONCE); the 7th `paint` argument
  (always `undefined`); the low 20 bits of `setCell`'s return; ~~**`spacerHead` (3) — nothing
  in the bundle ever produces or distinguishes it**~~ WRONG (phase 5): native paint() produces
  it (PAINT-EDGE-WIDE) and the screen is compared cell by cell, though every reader still treats
  2 and 3 alike.
- **Also measured:** `tabWidth` is 8 (`cwt`, chunk-xpg5m2n8.js); `substitute` is a list of
  codepoint RANGES to replace with U+FFFD, passed the bidi controls
  `[[1564,1564],[8234,8238],[8294,8297]]`; `emptyCharIndex`/`spacerCharIndex` index the
  SCREEN charPool (`[" ", ""]`), not `graphemes`; `reordered` is
  `WT_SESSION || TERM_PROGRAM==="vscode"`, ~~i.e. **false everywhere quaude normally runs**~~
  i.e. true in Windows Terminal and VS Code's terminal (phase 6, above).

Full derivation, the per-member call sites, the named experiments for the handful of things
only native can answer, and the implementation plan: see the CellSegmenter contract note in
`.superpowers/sdd/2026-09-22-cellsegmenter/` (untracked, per the no-plans-in-git rule).

(Resolved by phase 3, 2026-09-25; kept as the record of why.)
**The thing that makes this bigger than it looks, measured on the real engine 2026-09-22:
WE HAVE NO GRAPHEME SEGMENTER.** `typeof Intl === "undefined"` in bare tjs; what exists is
our own polyfill (`libexec/node-shim/modules/intl.cjs`), and it splits on CODE POINTS and
re-joins only trailing `\p{Mark}` and a simple ZWJ pair. `loader.cjs`'s own comment already
called this out — "a future path needing true grapheme segmentation … is a real wall" —
and CellSegmenter IS that path. Variation selectors, regional-indicator flag pairs, emoji
modifiers (skin tone is `Symbol`, not `Mark`), Prepend and Hangul jamo all cluster wrongly
today, and `Bun.stringWidth` / `Bun.sliceAnsi` sit on the same polyfill, so they already
diverge on multi-code-point emoji. A wrong width is not a wrong cell, it is a wrong OFFSET:
everything after it on the line shifts. Real UAX #29 clustering belongs in `intl.cjs` where
every consumer gets it, not privately inside the segmenter — which also means the existing
`node-shim-intl` / `node-shim-esm` parity tests become part of that change's gate.

**The instrument exists, and it has been proven able to fail (2026-09-22).** A text-line
differential cannot judge a segmenter — three of the four ways a segmenter corrupts a screen
leave the stripped text identical. So:

- `test/tui-screen.cjs --cells` dumps a CELL-level frame (glyph, emulator width, fg/bg,
  a 9-bit attribute mask, OSC-8 target), `test/e2e-pty.cjs captureFrame()` parses it,
  `test/frame-diff.cjs` classifies every differing cell as `glyph`/`width`/`sgr`/`link`,
  and `test/frame-oracle.cjs` drives a reference and a subject through the same scripted
  pty session against the canned local mock (no credentials, no tokens, no network).
- `test/frame-diff.test.cjs` PROVES the differ distinguishes identical frames, a one-cell
  glyph change, a wide char's spacer placement, an SGR-only change and an OSC-8-only
  change — from real pty captures AND from deliberate one-cell corruption — and asserts
  that the text view is blind to three of them.
- Measured with it: **native 2.1.278's initial TUI frame is bit-identical across runs**
  (0 differing cells), so this can be an exact-equality gate; and quaude-from-.278 paints
  a completely EMPTY screen (709 differing cell-classes, all of them native's content).
- **Correction, 2026-09-24: native is NOT always bit-identical to itself.** Across 17
  capture pairs, row 1 col 8 (the space between the logo and "Claude Code") comes back as a
  written `" "` in some native runs and an unwritten `""` in others, and quaude does the same.
  The two look identical on a terminal; it is the renderer's redraw timing, not the
  segmenter. `frame-diff` now treats an unwritten narrow cell and a plain space as the same
  visible cell (proven both ways against real pty captures in `frame-diff.test.cjs`), and
  the initial frame is a CI GATE: `test/fidelity/interactive-frame-diff.test.cjs`, in the
  `linux-x64-pty` job, exact equality against native with a 200-cell floor. Verified green
  on darwin-arm64 (2.1.251 and 2.1.278) and in a Linux x64 container mirroring that job
  (2.1.251), and red with VIOLATION against the blank-screen q278f build.
- Two ways the instrument itself was wrong, found and fixed before trusting it:
  `tui-screen.cjs` truncated its own stdout at 64 KiB (`write()` then `process.exit`), so
  every cell frame came back as broken JSON; and a shared `HOME` let the SIGKILL teardown
  of one capture leave a "fullscreen didn't finish starting" marker that pushed the NEXT
  capture onto the classic renderer — native-vs-native differed in 1431 cells purely from
  that. `frame-oracle` now seeds a fresh sandbox per capture.

**Two smaller things found alongside it, both open:**

- `[uds-messaging] Failed to create server: TypeError: not a function` at startup on both
  legs, in both 2.1.251 and 2.1.278 — a nameless throw, so the missing member is not
  named. Pre-existing, non-fatal (upstream logs and continues), never investigated.
- A teardown SIGSEGV after the runtime stops with work still in the libuv threadpool:
  `TJS_FreeRuntime -> uv_run -> uv__work_done -> tjs__readfile_after_work_cb ->
  tjs_new_error -> <null>`. Only reachable on the abrupt-stop path, so it follows a
  fatal error rather than causing one — but it turns a clean exit code into a signal, and
  a probe that reads exit status will report the wrong thing about the wrong event.

Measured: scratch quad.cjs, native 2.1.283's Bun.wrapAnsi through scripts/lib/native-oracle.cjs runInNative vs
libexec/unicode-text.cjs under node, timed at N = 1,000-16,000 (2026-11-20)

Measured: scratch gap.mjs, wrap-ansi 10.0.1 under tjs (45d8ca5's scripts/lib/text-probe.cjs runOurs) and under node, and
10.0.2 under node, each against native 2.1.283 over every corpus part at BASIC_WRAPS (2026-11-20)

Measured: test/fidelity/text-differential.test.cjs text-diff-wrapansi and text-diff-wrapansi-cases against native
2.1.283, 0 differences; test/fidelity/interactive-frame-diff.test.cjs tui-reply-wraps OK, per ci.yml run 44718991403's
per-job gates-ran record for linux-x64-pty (no gates-ran-in-ci verdict: that job was cancelled) (2026-11-20)

Unmeasured. Phase 6 (`reordered`, slow-box performance) was not re-run here;
test/bun-shim-cell-segmenter.test.cjs and the text/paint probe gates measure the shipped phases, the Tiger PPC VM the
slow box.

## The SCC merger's mask: four residuals recorded, not fixed (2026-09-22)

Filed out of the review of `0689837..a41df80` and the fix pass that followed it. None is
release-blocking; all four are ways `libexec/scc-merge.cjs` can be wrong that nothing
currently watches. The merger has no AST — every brace classification is a heuristic with a
stated safe direction — so these are the places where the safe direction is not available.

- **An escaped BINDING never renames, while plain references to it still do.**
  `lexicalCodeMask` now masks an escaped IdentifierName 0 in full, which is right (the engine
  reports bindings by VALUE, `µs`, never by the escaped spelling, so no whole-token rename was
  ever possible). The residual: `var \u0075=1;console.log(u)` leaves the DECLARATION verbatim
  and the reference renameable, so a collision moves the reference and strands the declaration.
  Strictly better than the old garbage output, and there is no live exposure — all 55 escape
  sites in the pinned 2.1.251 carve are property keys — but nothing gates it, and
  `assertNoRenamedFixedNames` cannot see this direction at all (it only catches names the
  merger DID rename).

- **A labelled block as the first statement of a block reads as an object, and the member-modifier
  rule now fires inside it.** `function f(){lbl:{get in x}}` masks `get` 0 where `6032f77`
  masked it 1: if `get` collides, the declaration renames, this reference does not, and the
  merged module parses and reads the wrong binding — the silent class. This is the ONE false
  protection the whole member-modifier change can produce. Zero occurrences in the pinned
  corpus (measured). The three rules added on 2026-09-22 each carry a tail confirmation
  (`[…](…){`, `*name(…){`, `static{` in a class body only) specifically so they do NOT
  inherit it; the original modifier+identifier rule has no tail to confirm and does.

- **The merger's five renameable-position guards SKIP in CI.** `read()` resolves
  `~/.cache/clode/<pin>/graph.json`, which is absent on a fresh runner, so all five are
  dev-box gates. That is the established pattern (`test/build-gates/dep-closure-gates.test.cjs`
  does the same) and not a new deficiency — but the release gate IS CI, and in CI these guards
  measure nothing. Either stage the pinned carve on one leg, or accept it in writing.

- **A generator member's NAME is still unprotected**, one token past the modifier that now is.
  `async*iterPages(){}` protects `async`; `iterPages` stays renameable, because the member-start
  walk stops at the `*`. Same for `class C{*m(){}}`. That is the silent-wrong-property class,
  not a syntax error. Deliberately out of scope for the 2026-09-22 pass: the obvious rule
  ("an identifier after a `*` is a member name") is catastrophically wrong — the pinned corpus
  has 361 `*name(` sites at mask 1 and most are `function*name(){}` DECLARATIONS that must
  rename. The correct rule walks the modifier chain back across the star to a member boundary;
  it needs its own measured pass.

Unmeasured. Four latent merger defects with no live instance; a carve-probe over newer upstream versions
(scripts/carve-probe.mjs) or a targeted fixture per residual would measure them.

## The carve gate refused nine platforms it can never be satisfied on (2026-09-21)

The 2026-09-04 carve refusal is right: Bun folds `process.platform` at carve time, and a
darwin quaude built from a linux carve ships with upstream's whole macOS credential store
dead-coded away (that shipped, 2026-08-27). But it asked **which OS**, and the answer it
needed is **whether a matching carve is obtainable**.

Upstream carves three OSes; clode targets twenty. On the other seventeen there is nothing
to fetch — and clode's OWN fetch policy says so, in `clode-update.cjs`'s `providerFor`:
"OSes upstream does not build (netbsd/freebsd/...) fall back to linux-x64 (Unix-closest
branches), LOGGED, never silently." The gate refused the exact carve the fetcher is
designed to hand it, printing a remedy ("Fetch a freebsd provider") that names something
that cannot exist.

**Why it only fired now.** The check computed its wanted OS through a private three-entry
map, `CARVE_TO_CANON = { darwin, linux, win32 }`. On every other host that yielded
`undefined`, and `if (wantOs && gotOs && ...)` then skipped the whole check — the gate was
silently OFF on seventeen OSes and nobody knew. Replacing that map with the shared
`canonOsFromNode` (456fe10, correct in itself: a private third spelling of the one
vocabulary, inside the very check whose failure mode is a vocabulary mismatch) made
`wantOs` resolvable everywhere and woke the refusal up where it is unsatisfiable. Nine
`exec=guest` legs went red at once in run 35554516795 — freebsd, openbsd, dragonflybsd,
netbsd-amd64, netbsd-sparc64, haiku, solaris, omnios, openindiana — against 49/49 green on
the immediately preceding run 35546045465 (`952f193`).

**Fixed at the policy layer, not with an OS list.** `clode-update.upstreamCarvesOs` asks
`providerFor` itself — hand it a hypothetical manifest offering both a same-OS carve and
the linux fallback and see which it takes — so the fetcher and the builder cannot disagree
about the same provider, and the day upstream adds an OS the gate follows with no edit. A
hand-kept list of Bun's targets would have been a second policy free to drift from the
first, which is the bug, not the fix. The refusal is unchanged wherever a carve can be
fetched (macos/linux/windows, host or `--target`), and the unavoidable case is NOTED on
stderr rather than passing silently. `carveVerdict` is now a pure exported function, so all
four branches are tested directly instead of only reachable through a real build.

Unmeasured. The refusal's four branches are unit-tested by carveVerdict's own tests; the "noted on stderr" behaviour
on an unobtainable carve was not driven here.

## ccache never hits because the entries are EVICTED, not mis-keyed (2026-09-21)

**Measured, not guessed.** `ci-ccache: linux-x64-glibc: HITS=0 MISSES=368 TOTAL=368
RATE=0.0% VERDICT=ALL-MISS` has now been predicted-away twice on a keying theory. The keys
are fine. The evidence, from run 35554516795 and its predecessor 35546045465 (both on
`refs/heads/main`):

- **The restore-keys are wired and were tried.** `Cache not found for input keys:
  ccache-linux-x64-glibc-ubuntu26-3.22-----35554516795-1,
  ccache-linux-x64-glibc-ubuntu26-3.22-----` — both the run-scoped primary AND the prefix.
- **The save happened.** `2026-09-20T23:59:44Z Cache saved with key:
  ccache-linux-x64-glibc-ubuntu26-3.22-----35546045465-1`, 9,237,496 bytes, on main.
- **It was gone 2h33m later**: the next run's restore at `2026-09-21T02:33:06Z` found
  nothing under that exact prefix. That run then saved its own 9,228,031-byte entry at
  02:36:21, and THAT entry is already absent from the repository's cache list too.

**Where the budget went** (`/repos/schmonz/clode/actions/cache/usage`, 2026-09-21T03:30Z):
34 entries, 7,770,191,495 bytes against the documented 10 GB per-repository limit. FOUR
entries hold 89% of it, and not one of them is a ccache:

| size | ref | key |
|---|---|---|
| 4828 MB | refs/pull/52/merge | `solaris-11.4-gcc-14-2.0.8-amd64-v3` |
| 815 MB | refs/pull/45/merge | `cosmocc-4.0.2` |
| 623 MB | refs/pull/45/merge | `haiku-r1beta6-2.0.3-amd64-v3` |
| 623 MB | refs/pull/52/merge | `haiku-r1beta6-2.0.3-amd64-v3` |

Every surviving ccache entry is 6-8 MB; eight exist repo-wide, ~60 MB total. **The premise
that ccache costs "200 MB x 17 legs" is false by a factor of ~50** — the 200M figure is
ccache's own in-dir `max_size`, not what the tarball weighs. ccache is not the capacity
problem; it is the capacity problem's first victim. A run-scoped key means every run mints
a NEW entry that is written once and (because it is evicted before the next run reads it)
never read, so its `last_accessed_at` never advances and it sits permanently at the tail of
GitHub's LRU eviction order. The two Renovate PRs pushing multi-gigabyte VM images in the
same window cross the limit and take the tail with them.

**This also explains the one hit anyone has ever seen.** `Cache hit for restore-key:
ccache-cosmo-ubuntu24-3.22-----35537960554-1` landed before those PR image caches filled
the budget.

**Not fixed — the fix is not in the ccache wiring, and loosening its key would buy
nothing** (a key that is already tried and already absent does not become present).
Options, in decreasing order of how much they reclaim:

1. **Stop the 4.8 GB solaris VM image (48% of the whole repository budget by itself) from
   being cached per-PR-ref.** A cache saved on `refs/pull/N/merge` is unreadable from main,
   so the PR copies buy main nothing while evicting it. Either hoist those image caches to
   a main-branch-only save, or do not cache them at all on PR runs.
2. **Delete a PR's caches when the PR closes** (`gh cache delete` in a `pull_request:
   closed` job). Renovate PRs currently leave gigabytes behind indefinitely; that is ~7 GB
   of the current 7.77 GB.
3. **Make ALL-MISS attributable rather than mysterious.** `scripts/ci-ccache.sh report`
   says the rate but cannot say why; one line of `actions/cache/usage` beside it would have
   answered this in one run instead of three.

Until (1) or (2) lands, **predict ALL-MISS**, because the budget has no headroom.

Unmeasured. A CI fact (ccache HITS=0 on linux-x64-glibc); the latest ci-ccache line in a linux-x64-glibc run, and
`actions/cache/usage`, would re-measure it.

## Thirteen gates that could not fail, and the one rule that outranks a harness (2026-09-20)

**Design shelved, not started.** Spec:
`docs/superpowers/specs/2026-09-20-behavioral-gate-harness.md` (gitignored, like every
in-flight design here — this entry is the durable record).

`test/guard.cjs` models *read → scan → findings* and its mandatory, frozen control is
cheap because `scan` is pure. It does not fit an EXPENSIVE BEHAVIORAL observation — "build
the engine twice and compare bytes", "run with node off PATH", "compile warm and check the
objects match" — where the cost is producing the observation, not judging it. Five agents
today independently split those along the same line (`judgeObservation`,
`arControlVerdict`/`applyControlVerdict`, `doubleBuildEnv`, `ccacheDecision`/
`describeCcacheDecision`, `archiveRuleReachVerdict`): **observe (expensive, real) / judge
(pure, cheap)**, control = a synthetic observation that must judge to a failure.

**The spec's central claim is that such a harness WOULD NOT have caught the day's worst
failure.** `test/repro-double-build.cjs` passed `PATH`/`HOME` through and never opted out
of ccache, so phase B was served from the cache phase A warmed: **neither phase re-ran the
compiler**, and the weekly "same bytes twice" verdict proved only that the linker is
deterministic. The judge was right; the OBSERVATION was contaminated by shared mutable
state. Worse, **it had a control and the control passed** — moving the build path made
47/372 objects differ, but that changed the preprocessed source, so ccache MISSED and the
compiler genuinely ran. The control incidentally cleared the contamination it should have
exposed.

> **A gate that measures "doing X twice gives the same result" must assert that X ran
> twice.**

That sentence would have caught it; the harness would not. Generally: a control must
exercise the observation APPARATUS, not merely the judgment, and any gate whose cost is
absorbed by shared mutable state (compiler cache, shared vendor checkout, warm
`node_modules`, cached engine) needs a POSITIVE assertion that the work happened —
"N compilations occurred", not "the bytes differ when I expect them to". The no-Node gate
has the same exposure via the warm vendor checkout, live today.

**Countable set MEASURED, not guessed: 16 files** hold an expensive behavioral
observation. 12 invoke a compiler or a full engine build (`ccache`, `ccache-ci`,
`repro-double-build`(+`.test`), `build-tjs-no-node`, `tjs-bytecode-e2e`,
`tjs-reproducible-engine`, `bootstrap-engine`(+`-online`), `ar-determinism`,
`engine-build-harness`(+`.test`)); 4 assemble/compare a shipped artifact (`clode-native`,
`quaude-cross-blobulate`, `clode-blobulate`, `tjs-darwin-poll-fixup`). Five already have a
hand-rolled judge seam. **Zero have a work-count floor.** Not 82 + 29 — those are the
scanner ratchets and a different population.

**Scope discipline, and why the ratchet needs a different predicate.** A text regex for
"spawns a builder" returned 28 files, 12 of them false positives (43%) — the same noise
ratio that got today's proposed Windows lint rejected at 66:1. So derive the set
STRUCTURALLY: a require of `test/engine-build-harness.cjs` (make it the choke point for
every engine build) plus any `defineCapability` registration. Same move
`scripts/engine-recipe.mjs` made when its FILES set became derived; hand-maintained lists
have gone stale three times here.

**New verdict the harness would add: `VACUOUS`** — the observation was produced but the
work floor was not met. Distinct from `BROKEN` because nothing errored: a complete, clean,
green run that measured nothing. That is what `repro-double-build` should have printed for
months.

**Cost: harness ~a day; retrofitting all 16 is two to three weeks.** MINIMUM USEFUL
INCREMENT is neither — it is **increment 0, a few hours, no new abstraction**: give
`repro-double-build` and `ccache` a work-count assertion (ccache miss delta or
compiler-invocation count) that refuses the verdict below floor, and RUN IT RED first on a
ccache box. That closes the actual hole in the two gates where it is live. Increment 1
(the harness, adopted by the five files that already have a seam) and increment 2 (the
ratchets) only after that earns its keep.

**Does NOT solve:** cheap controls are still the weaker half; properties with NO gate are
counted by nothing; an observation measuring the WRONG config (the WASM-off linux proof)
stays a human job; the 40 `unproven` legs stay unproven; `-ffile-prefix-map` is separate.

Unmeasured. A shelved design; the thirteen gates it counts were not re-audited here.

## Getting Node out of the ENGINE build — all three modes PROVEN under tjs (2026-09-19)

The standing claim further down this file is that "Node lives in `scripts/build-tjs.cjs`
(the ENGINE half) and in the test suite." The first half of that is now almost entirely
wrong, and it was wrong before this session started — nobody had run it.

**Measured on darwin-arm64, node/npm/npx symlink-filtered off PATH and `command -v node`
asserted empty first, every phase driven by
`tjs run libexec/node-shim/loader.cjs scripts/build-tjs.cjs <mode>`:**

    --source-only   11s   `source tree ready:`                    (gate existed)
    --build-only    68s   `built <out>/tjs (tjs-shim-ok)`         NEW — worked first try
    --regen-only    27s   `18 bytecode arrays regenerated`        NEW — worked first try

`--build-only` was the gating unknown: it is where the script stops manipulating files and
starts shelling out — two cmake configures, `cmake --build`, the host tjsc, and an exec of
the engine it just produced for the API-floor smoke, all `child_process` under node-shim.
The engine it produced passes the hermeticity check and reports tjs 26.6.0 when run.

**`--regen-only` never needed esbuild.** `regenOnly` implies `buildOnly` (build-tjs.cjs:99)
and the `if (buildOnly)` branch *verifies* the bundles rather than re-esbuilding them, so
`ensureEsbuild` is unreachable there. Earlier recon had esbuild down as the `--regen-only`
blocker; it is a `--source-only` blocker.

**The build gate is opt-in** (`CLODE_TJS_BUILD_GATE=1`) because it compiles txiki for real
and the nine CI jobs exporting `CLODE_TJS` would each rebuild a tree they already built.
Both new assertions were RUN RED before being trusted: `#error` in `src/vm.c` → exit 1, no
marker; and pointing the row at `--source-only` (exit 0, cheerful line, no compile) → RED
on the marker in 10s.

**`ensureEsbuild` was the one real hole, and it is half-closed.** It shelled to `npm`;
cold on a node-free host that was `Error: spawnSync npm ENOENT`, naming nothing.
`CLODE_ESBUILD` now short-circuits it and the refusal names the pin, the path and the
override. NOT a fallback to any esbuild on PATH: the 0.28.1 pin is load-bearing, since a
different minifier changes the bundles and then the bytecode arrays.

**The other half, which no recon had noticed:** that same `npm install` also materializes
txiki's OWN package.json deps — web-streams-polyfill, urlpattern-polyfill, ipaddr.js, uuid,
getopts, `@jsr/std__tar`, `@jridgewell/trace-mapping` — and esbuild BUNDLES them
(`src/js/polyfills/index.js:30` imports `web-streams-polyfill/polyfill`). Nothing else
installs them; `npm ci --prefix deps/claude` is clode's own closure, not txiki's. So a COLD
checkout on a node-free host needs a bundler AND that tree. A WARM one needs neither, which
is exactly why this stayed invisible: the acceptance test copies a warm checkout, and so
does every leg's cache restore.

**Nothing in `.github/` was touched, deliberately.** Flipping the six call sites in
`build-leg/action.yml` (:313, :428, :446, :516, :550, :601) while `--source-only` can still
need npm on a cache MISS buys a leg that is Node-free on Tuesday and red on Wednesday.

**DECIDED (user, 2026-09-20): the cached vendor checkout is NOT a contract.** A build that
is Node-free only when the cache is warm is the dev-box-state-hides-bugs pattern, and
shipping it as done would be a half-measure dressed as a finish. Full provisioning is a
spec-sized job, so the step taken instead was to make the dependency LOUD:
`scripts/bundle-inputs-gate.cjs` refuses a `--source-only` whose checkout cannot bundle,
naming BOTH halves — the pin plus `CLODE_ESBUILD`, and every missing package with the
`src/js/**` import that needs it. The list is DERIVED (bare imports under `src/js/**`,
closed over each installed package's declared dependencies), not a hand-written seven.
It fires between the patch stack and the first source fixup, so a cold checkout is refused
in ~10s instead of failing at ~40s with `Command failed: <path>/esbuild`. The cold path is
now covered by a test that deletes `node_modules` outright, which is the masking every
other row inherits.

**Still open:** the provisioning itself, and the six call sites (nothing in `.github/` was
touched, still deliberately — see `.superpowers/sdd/node-removal-phase2.md` for the
per-site verdict; the short version is that the three host `--build-only`/`--regen-only`
sites are provable today given a bootstrap engine for the RUNNER, the three guest/container
sites need that engine staged INSIDE the guest, `:313` still needs npm on a cache miss, and
flipping all six would not remove `actions/setup-node` because ten other Node/npm host call
sites remain, several of them `.mjs` entries the shim cannot host at all). The provisioning
shape: `provisionEsbuild` (the `provisionCosmocc` shape — `downloadFile` + pinned sha256 +
`provision('tar')` against the prebuilt `@esbuild/<plat>-<arch>` tarball; only the
GitHub-runner platforms matter, since `--source-only` runs exactly once in the matrix and
always on the host) plus a fetch of txiki's seven runtime deps is the next work, and it
wants a spec. Two snags to design around, not discover: `esbuildBundles` is called at
module top level ABOVE the async continuation opener (build-tjs.cjs:3463 vs :3573), so an
`await` there moves the boundary `test/build-tjs-continuation-scope.test.cjs` guards; and
`test/run.mjs` forces `CLODE_OFFLINE=1`, so no gate over this may reach the network.

Unmeasured. The node-free engine build was not re-run here; `env -i PATH=/usr/bin:/bin` plus scripts/build-tjs.cjs
under tjs would.

## Phase 4 umbrella CLOSED — all eight §11 acceptances met (2026-09-21)

Spec: `docs/superpowers/specs/2026-09-14-phase4-declared-edges-design.md` (untracked).
Proof for acceptance 8: CI run 35562521239 at `0677e7b`, **49/49 jobs success**.

| § | acceptance | how |
|---|---|---|
| 1 | engine build runs without Node | all 7 call sites under tjs via `build-tjs-boot.sh`; `nodejs` removed from the alpine and cross-docker containers; a bootstrap resolver fetches sha-verified engine slices from the `templates-<pin>` pack |
| 2 | bytecode regen is an OUTPUT/DEPENDS rule | cmake rules, staleness tripwire retired in favour of `assertBytecodeRulesPresent` |
| 3 | a `src/js/**` edit changes the compiled `.c` | demonstrated, no flag set |
| 4 | the verifier meets §6's four criteria | `tools/depscan/` over ELF/Mach-O/PE incl. cross-built |
| 5 | provider store keyed version × platform × arch | `providers/<version>/<os>-<arch>/`, migrated IN PLACE from container bytes, not from paths |
| 6 | `clode build` refuses an incapable engine | asks the engine (a string scan would false-PASS: the moduleMeta C half is present even when the JS binding is not) |
| 7 | ccache wired, hit rate recorded | 59.4s→34.0s locally, 371/371 warm; wired into CI at parity |
| 8 | full suite + CI green on every leg | 2481 local tests / 2438 pass / 0 fail; 49/49 CI |

**Pulled in by the standing bar "ccache is not done until every leg has a reproducibility
verdict":** darwin and linux-x64-glibc reproducible (WASM off AND on), NetBSD archives
deterministic, and PATH-INDEPENDENCE — which took three separate causes, none of which was
the one originally suspected: mimalloc's `__DATE__` banner, `ar` member mtimes folded into
`LC_UUID`, and `MI_GIT_DESCRIBE` baking THIS repo's commit into every engine, so every clode
commit changed the engine's bytes.

**What the session is actually worth remembering for.** Roughly 17 gates that could not fail
were found, several by accident, most of them green beforehand:
- the per-leg reproducibility gate shipped in this very session was VACUOUS — it leaked PATH/HOME so ccache served phase B from phase A's cache and neither phase re-ran the compiler
- the provider carve check had been silently OFF on 17 OSes since 2026-09-04, because a private `CARVE_TO_CANON` returned `undefined` and the guard read that as "nothing to compare"
- `NODE_CONSTANTS` was missing an entire source function — node fills `os.constants.errno` from `DefineErrnoConstants` AND `DefineWindowsErrorConstants`; 79 keys on POSIX, 137 on Windows
- `engine-recipe.mjs`'s FILES was found incomplete three times, and is now DERIVED from build-tjs.cjs's require graph
- the shim discarded every `stdio:'inherit'` child's output, and QuickJS's `Error#stack` dropped the message, so a failing cross leg reported a bare stack trace with no compiler error

The durable lesson, now enforced in several places: **a gate that cannot demonstrate its own
failure is not a gate**, and the way to find out is to run it RED on purpose.

No open claim: CLOSED 2026-09-21 (CI run 35562521239, 49/49); kept for the acceptance table and its lesson.

## The build graph names one machine and CI names another (2026-09-21)

`scripts/build-graph.cjs`'s `engineHomeForLeg` says in its own comment that it applies "the
SAME rule `.github/actions/build-leg/action.yml`'s 'Resolve the exec mode' step applies". **It
does not**, and that sentence is the defect — found by the final whole-branch review of the
build-graph work, investigated here, not fixed.

**The disagreement, exactly.** `action.yml:184-191` sends `guest-platform: alpine` down the
`*) exec=host` arm. `build-graph.cjs:284`'s `engineHomeForLeg` sends the same leg to
`container`. Everything else maps cleanly: `cross-image`/`cross-dockerfile`/`netbsd-src` ->
`exec=cross` / `container`, `qemu-*` -> `exec=qemu` / `qemu-guest`, the nine named VM platforms
-> `exec=guest` / `guest`.

**Which one is right: both, about different questions.** The eight alpine legs DO compile the
engine inside a docker container — `action.yml:746` "Build tjs (alpine guest)" runs
`./.github/actions/guest` with `platform: alpine`, and `scripts/build-tjs-boot.sh alpine-guest
--build-only` runs in there, six of the eight under qemu-user emulation. So the GRAPH's answer
is the physically true one for `engine.compile`. The YAML's `exec` is not answering "which
machine compiles": it is answering "which orchestration mode, and where do vendor/out live" —
and alpine is `host` there because the container bind-mounts the runner's own filesystem, so
there is no separate machine to sync a tree to. Two true answers to two different questions,
with one comment claiming they are the same rule.

**What the disagreement costs.** Nothing functional today: the graph's `runsOn` drives the
generated fleet view in `docs/build.md` and `./build.sh`'s own native plan, not CI's leg
orchestration. What it costs is the truth of the picture. The fleet view's 4/25/12/1 split is a
SECOND classification of the same 42 leg descriptors, and `grep -rn engineHomeForLeg test/`
finds nothing that pins the two in agreement. The concrete drift waiting to happen: the YAML
ENUMERATES its nine guest platforms (`netbsd|freebsd|openbsd|dragonflybsd|omnios|solaris|
midnightbsd|haiku|openindiana`), while the graph says "any non-native, non-alpine, non-qemu
guest-platform is a guest". Add a tenth guest OS to `scripts/tjs-legs.mjs` and forget the YAML
case, and CI runs it `exec=host` while the page draws it in a VM — the resolving-for-the-wrong-
machine class `runsOn` exists to express, arriving through the classifier instead of the plan.

**Shape of the fix, when it is taken.** Either derive one from the other (the graph reads the
YAML's case arms, or the YAML asks the graph) with the alpine difference named as a difference
rather than papered over, or leave both and add a gate that walks all 42 legs and asserts the
mapping `cross->container, qemu->qemu-guest, guest->guest, host->host EXCEPT alpine`. The
second is cheap and would have caught this; the first removes the restatement. Whichever, the
comment at `build-graph.cjs:284` must stop claiming a sameness that is not there — that is what
made this invisible.

**Update 2026-09-21 (re-review, finding 2): the SENTENCE is corrected; the RECONCILIATION is
still open.** `engineHomeForLeg`'s comment no longer claims the same rule. It now says the two
answer different questions, names alpine as the known disagreement with both file:lines, and
points here. Nothing else changed: there is still no gate pinning the two classifications, and
a tenth guest OS still drifts silently. That is what remains of this item.

Unmeasured. The two classifications (engineHomeForLeg vs build-leg's exec-mode step) were not re-compared; a table of
every leg through both would measure the drift.

## The toolchain directory is named for the interpreter that PLANS (2026-09-21)

Found by the re-review of the build-graph fix pass (finding 3). Recorded, not fixed — the fix
is a decision about what the shim reports or about how the graph names a per-interpreter path,
and neither belongs in a fix pass.

**The mechanism.** `scripts/platform-tag.cjs`'s `toolchainDir()` returns
`buildPath('toolchain', platformTag())`, and `platformTag()` (`platform-tag.cjs:97-103`) builds
`${osToken}-${arch}-node${nodeMajor}` out of `process.versions.node`. So the answer depends on
WHICH INTERPRETER ASKS:

* `libexec/node-shim/modules/process.cjs:426` hardcodes `versions: { node: '24.0.0-node-shim-m1' }`
  — the shim presents as a Node 24 host, deliberately, and that is not up for renegotiation
  here.
* `scripts/build-clode-main.mjs:25` resolves `toolchainDir(REPO)` under the REAL node, because
  `bundle.clode-main` shells out to `node` (it is one of the two steps `docs/build.md` says
  still needs it).

**When they diverge.** A graph planned under tjs — which is what `./build.sh` does on a machine
with no node, the whole point of this work — ALWAYS declares `toolchain/<os>-<arch>-node24` in
`bundle.clode-main`'s `provisions`. The step then fills `toolchain/<os>-<arch>-node<real major>`.
The two agree if and only if the host's node major is 24. They agree on this box (node 24.21.0)
and in CI (`.tool-versions` pins `nodejs 24.21.0`), and nowhere else. `ctx.engine` and
`ctx.checkout` do NOT have this problem: `platform-tag.cjs`'s own comment says `tjsBin` carries
no node major on purpose, so `toolchain` is the first context field with an interpreter-
dependent answer.

**Why nothing could catch it, and what does now.** The pinning test
(`test/build-graph.test.cjs`, "the provisioned toolchain is the directory the emitter
resolves") calls both sides in ONE process, so both read the same `process.versions.node`: it
is green by construction and could never have failed for this. It now says so in its own
header, and a second row beside it — "the toolchain directory names the node major that RUNS
the step" — reads the shim's hardcoded version out of the shim's own source and compares
`platformTag({ nodeVersion: <shim> })` against `platformTag()`. On a node-24 host that is
green; on any other host it is RED, with the two directory names in the message. That is a
tripwire, not a fix.

**Shape of the fix, when it is taken.** Either drop the node major from `toolchainDir` (it is a
cache key for native tools, and esbuild's ABI, not node's, is what it is really keyed on), or
resolve the toolchain against the node that will RUN the step rather than the one planning it
(the graph knows the step shells out to `node`, so it could ask that binary). The first is
smaller and probably right; it touches `platform-tag.cjs`, which several other things key on,
so it is a decision and not an edit.

Measured: `grep -n "function toolchainDir" scripts/platform-tag.cjs`: it is still `buildPath('toolchain',
platformTag())`, keyed by the planning interpreter's platform tag (2026-11-18).

## Two literals in the build graph that a new step would walk past (2026-09-21)

Both found by the final whole-branch review; both small, both latent, neither fixed.

**1. `runsOnForLegs` carries a two-element literal list of step ids.**
`scripts/build-graph.cjs`'s `runsOnForLegs` decides a step's per-leg home with
`step.id === 'engine.compile' ? engineHomeForLeg(leg) : step.id === ROOT_ID ?
blobulateHomeForLeg(leg) : step.runsOn`. Those are the two steps that MOVE per leg today, and
the third arm (the source phase runs on the runner for every leg) is right and explained. But a
NEW step that moves per leg would silently resolve to its native answer, and every view would
agree with it. This is the same shape as every other hand list this file's header is a monument
to, one level down — the set of movers is a property of the steps, and a step could declare its
own per-leg rule (`home: (leg) => ...`) instead of being named here.

**2. `libexec/quaude-blobulate.js:579` still has the in-place-write defect fixed in the engine
install at `f3b6b16`.** `await tjs.writeFile(out, total, { mode: 0o755 })` writes over the
destination in place. The engine case was fixed by staging beside the target and `rename`ing,
because writing over a RUNNING executable's image truncates it and kills the process using it.
Narrower here, which is why it is recorded rather than done: `./build.sh` runs the graph under
the ENGINE, not under `clode-native`, so re-blobulating does not kill the build. It bites when
a running `clode-native`/`quaude` blobulates over ITSELF. It wants its own acceptance (a copy
of the binary executing while it is rewritten, surviving), not a drive-by copy of the engine
fix.

Unmeasured. Both literals are latent (no new step has walked past them); `grep` shows runsOnForLegs still exists
(scripts/build-graph.cjs:351) but its step-id test was not re-read.

## Gate 3 catches a typo'd step id, not a bypassed graph (2026-09-21) — CLOSED 2026-09-21

CLOSED by `--needs assume` (scripts/build-runner.cjs) plus the widened gate in
`test/build-graph-ci.test.cjs`. What follows is kept because the reproduction is now that
gate's own control and its `a bare run: appended to a REAL workflow is seen` test; a future
narrowing has to make one of those go red.

`test/build-graph-ci.test.cjs` enforced that every CI call site NAMING a step id names one the
graph declares. The wider property — *a call site that spells out a command instead of naming a
step is a step the graph never hears about* — was NOT enforced, and the file header used to
claim it was.

**The reproduction (final whole-branch review, run against the real file).** Append to
`.github/actions/build-leg/action.yml`:

    run: node scripts/build-tjs.cjs --regen-only

`node --test test/build-graph-ci.test.cjs` -> **4 pass, 0 fail**. Nothing saw it.

**Why a wider gate could not be green.** Six call sites were un-converted, and they shared one
blocker: `--only engine.compile` selects that step AND its transitive `needs`, so it drags
`engine.bytecode` and `engine.source` into containers and guests that cannot run a source phase.

**The decision (the user's), and what landed.** Of the two options — (a) a runner mode that runs
the NAMED step alone, or (b) a separate guest-side compile step declaring the already-complete
tree as its input — the user chose (a), *"if there's a choice between duplication and not, I
agree, we must avoid duplication"*: (b) would put a second declaration of the same work in the
graph, which is the disease the graph exists to cure.

`./build.sh --only <id> --needs assume` runs the named step alone and still REFUSES an absent
declared input, with the same greppable message shape — the refusal is what makes the mode safe
and is the whole reason (a) beats (b). The selection lives in `build-graph.cjs`'s `select`, so
the runner's synthetic controls drive the same selector a real build does.

The gate's `scan` now DERIVES the engine phase's invocation spellings by observing each engine
step's `run` with a recording exec (`observedNodeRouteFindings`), walks every `.yml` under
`.github/` rather than one path, and refuses any line that invokes one of them. Its allowlist is
empty: all ten call sites across three files converted — MEASURED, not added up (the first
cut of this sentence said "six + 1 + 1", which is eight): **eight** in `build-leg/action.yml`,
plus one in `cross-blobulate/action.yml` and one in `workflows/repro.yml`. Those ten join the
one site that already named a step (build-leg's qemu bytecode regen), so the gate reads
**eleven** named lines today — nine logical sites, two of which have a Windows half and a POSIX
half on consecutive lines. The count to trust is `examined` out of `checkGate()`, which is the
gate's own and cannot go stale. The Windows halves name step ids too,
through `node scripts/build-runner.cjs --only <id>`, so the per-platform split now lives in
`build-graph.cjs`'s `runBuildTjs` (the one place that already discloses it to docs/build.md)
rather than in YAML.

**What it exposed on the way.** `defaultContext`'s `engine` ignored `CLODE_TJS_OUT`, which every
leg sets and which `build-tjs.cjs` installs to — so `engine.compile` declared its output at
platform-tag's default, a path no CI build writes, and the runner's output check would have
refused a perfectly good engine. Fixed in the same commit; it had never bitten because no leg
ran the graph.

No open claim: CLOSED 2026-09-21 by `--needs assume` and the widened gate in test/build-graph-ci.test.cjs; kept
because its reproduction is that gate's control.

## Smaller things the build-graph review found and left (2026-09-21)

Recorded so they are not re-found. None is a correctness bug in what ships.

- **`bundleOutputPaths` restates `build/bundle`.** The bundle NAMES are derived by regex out of
  `scripts/build-clode-main.mjs`; the DIRECTORY (`OUT`, `build-clode-main.mjs:30`) is not. It
  fails LOUDLY if `OUT` moves (the runner's output check names the path), so it is the mildest
  of the restatements — and the same regex could capture the directory.
- **A step refused on its INPUTS leaves no trace entry.** `checkInputs` throws BEFORE the
  try/catch that pushes `traceSteps`, so a step stopped at its input boundary appears in
  `build-trace.jsonl` not as `failed` but not at all. The run line is still written by the
  `finally`. Pre-existing, unchanged by this work, mildly misleading history.
- **The node-shim's `renameReplace` is not atomic on win32.** `libexec/node-shim/modules/fs.cjs:
  90-101` does `unlink(b); rename(a,b)`, which can leave NO file if the rename then fails.
  Unreachable today (win32 runs `build-tjs.cjs` under node, not the shim), but it contradicts
  the install-by-rename guarantee `f3b6b16`'s comment states, if that ever changes.
- **Nothing sweeps a stale `.tjs.new-<pid>`** if a build dies between the staged copy and the
  rename. Nothing enumerates that directory, so it is wasted space only.
- **`entryPointGuard`'s `floor: 7` against 8 rules cannot bite** — `examined` is always 8.
  Harmless, and the floor means nothing where the population is a constant.
- **The three mermaid blocks in `docs/build.md` have never been RENDERED.** Hand-checked as
  valid (shapes, `subgraph id["label"]`, edge labels, `<br/>` inside quotes, em-dashes inside
  quotes); GitHub is the renderer and a break would be visible.
- **`action.yml:1116` says "STILL THE BOOTSTRAP RESOLVER, AND STILL NO NODE HERE"** while
  `node scripts/engine-api-floor.cjs --emit-check` runs at `:1137`, inside the same step. A
  charitable reading scopes "here" to the build invocation; a literal one is false. One word.
- **`BACKLOG.md:NNNN` citations in code comments rot silently.** The `BACKLOG.md:4595` /
  `:4686` references in `scripts/build-graph.cjs`, `scripts/build-runner.cjs` and
  `test/build-graph.test.cjs` were already pointing at unrelated lines before this file was
  edited again; they now quote the SECTION title instead. Any new citation should do the same.
- **A `pgrep -qf test/run.mjs` wait loop can never terminate**, because the waiting shell's own
  command line contains that string. Wait on a PID. This is a likely source of "waiting forever"
  and false-completion reports in long sessions.

Unmeasured. Small latent items, none re-checked here; each names the file and line that would show it.

### Added by the review of the runner-step-mode branch (2026-09-21)

- **`IDIOM` in `test/build-tjs-boot.test.cjs` gained an unexercised loosening** (review F7).
  The idiom now ends `(?:\s+#.*)?`, permitting arbitrary trailing text after a `#`. No call
  site in the file that guard reads (`build-leg/action.yml`) uses a trailing comment; the one
  that does (`cross-blobulate/action.yml:35`) is not read by that guard. A permission with no
  current user, inside a rule whose whole point is "one idiom, no per-call-site invention" —
  so the next site is free to invent one and stay green. Either point the guard at the file
  that needs the loosening, or drop it until something needs it.
- **`defaultContext().engine` keys `.exe` off the HOST, not the TARGET** (review F8, latent).
  `process.platform === 'win32' ? 'tjs.exe' : 'tjs'` — while the NEIGHBOURING `out` field was
  deliberately re-keyed off the target after exactly this confusion, and records the
  divergence in its own comment; `runBuildTjs` reads `ctx.platform`. Correct today ONLY
  because both Windows legs are MSVC-native (`tjs-legs.mjs:271,281`), so host == target. A
  cross-built Windows engine would have cmake emit `tjs.exe` (`build-tjs.cjs:4469`, keyed off
  what cmake emitted) while the graph declared `tjs`, and `checkOutputs` would refuse a good
  engine — the same defect class the `CLODE_TJS_OUT` fix just closed, one field over. The fix
  is one expression; what it needs is a leg that can prove it, which is why it is recorded
  rather than changed blind.
- **Two gates are now load-bearing for each other.** A bare `node scripts/build-tjs.cjs` in
  `build-leg/action.yml` is invisible to `test/build-tjs-boot.test.cjs` (its `NODE_SITE` names
  `scripts/build-runner.cjs` now, not that program) and is caught ONLY by gate 3
  (`test/build-graph-ci.test.cjs`), whose control includes exactly that line. That is a real
  dependency between two guards that previously overlapped, and it is fine while gate 3's
  control keeps firing — which is the thing to check before narrowing either one.

Unmeasured. Review findings about two guards' regexes; not re-read here.

## The recipe does not hash the recipe (2026-09-21)

Found while converting `scripts/engine-recipe.mjs` to CJS. `engine-recipe` computes what an
engine is made of, and is NOT itself in the `FILES` set it expands. So editing the LOGIC that
decides what counts as an engine source moves no hash, and the cache can restore an engine
keyed by the old rule while the tree now says something different.

This is the same blindness the file's own header is a monument to — the cosmo patches were
missing from the key, "the recipe hash did not move, so nothing said the engine sources had
changed", and it cost 13 commits of red — except one level up: there the omission was a
SOURCE, here it is the RULE.

Not fixed, no ruling taken. Adding it to its own FILES is a one-line change with a 42-leg
rebuild attached, and it wants a deliberate decision rather than a drive-by. Note the
self-reference is not circular in practice: the file's bytes are an input to a hash it
computes, which is exactly what `spike/quickjs/PINS.md` and the patches already are.

Measured: scripts/engine-recipe.cjs's FILES list (lines 69-100) names PINS.md, the patches and six scripts, and not
engine-recipe.cjs itself: the recipe still does not hash the recipe (2026-11-18).

## Seams worth naming, even if nothing leaves this repo (2026-09-21)

Asked "what else is in the trenchcoat." Measured, ranked by how close the seam already is.
Nothing here proposes extraction — a library with one consumer has an imaginary boundary.
What it proposes is naming the seams so violations become visible, which is the thing that
actually bites: today's guest-leg outage was a THIRD private spelling of the carve
vocabulary (`CARVE_TO_CANON`) sitting beside `canonical-name.cjs` and returning `undefined`
on 17 OSes, which silently disabled a gate for two weeks.

**Already standalone, seam work ~zero:**
- `tools/depscan/` (593 lines C, own CMakeLists, no install()/export(), line protocol
  `format=`/`slice=`/`dep=`/`run=`/`deps=`, exit 0/2/3/4). Reads ELF/Mach-O/PE, answers
  "what does this depend on, is it hermetic." Only thing keeping it here is that nothing
  else calls it.
- `test/guard.cjs` (158 lines) — read/scan/control/floor, verdicts OK/VIOLATION/BROKEN/
  CANNOT_FAIL/SKIP, frozen so a control cannot be reassigned. The most transferable idea in
  the repo: A GATE THAT CANNOT DEMONSTRATE ITS OWN FAILURE IS NOT A GATE. It caught ~17 of
  those in one session. 158 lines of framework vs 1079 in guards-population.cjs, which is
  clode-specific POLICY — the split is already in the right place.
- `scripts/canonical-name.cjs` (204 lines). Value is not reuse; it is that a second spelling
  becomes visible.

**Real seams, some work:**
- Bun carve extraction, 2162 lines (`libexec/bun-graph.cjs` + `extract-claude-js.cjs`).
  Takes a Bun single-file executable apart: module graph, text assets, zstd rows. Genuinely
  general; nothing else does it. Measure how thin the claude-specific coupling actually is.
- Reproducible-C-builds toolkit, 810 lines (`ar-determinism.cjs` + `file-prefix-map.cjs`)
  plus a 1503-line gate. Probes archiver and compiler BY RUNNING THEM, five outcomes each,
  capability-detected never platform-branched. Encodes expensive facts: ZERO_AR_DATE is
  cctools-only; GNU ar needs -D; ranlib re-stamps what -D zeroed; ld64's N_OSO stabs carry
  absolute paths; mimalloc bakes `git describe` from whatever repo it is built in.
- Bootstrap interpreter resolver, 671 lines (`bootstrap-engine.sh` + `build-tjs-boot.sh`).
  Solves "bootstrap X without already having X": sha-verified slice from a published pack,
  KAT'd hasher chain, functional acceptance probe, honest cross-target deferral.

**Argued AGAINST seaming:** `scripts/tjs-legs.mjs` (1252 lines). Looks like "build a C
project for 42 targets," but its value is entirely the specific measured facts — which
floors are proven, which archivers take -D, which guests lack a hasher. Abstracted away
from those it is a config format. Keep the seam internal.

**The through-line.** Four of these (depscan, guard.cjs, the repro toolkit, the resolver)
are VERIFICATION tools, not build tools. If something is trying to get out of this repo it
is probably not the node-shim — it is a toolkit for PROVING THINGS ABOUT BUILDS YOU DO NOT
CONTROL.

**On extracting the node-shim specifically: argued and declined, with a trigger.** Measured
11,767 lines / 32 modules — the SMALLEST of the four candidates, not the biggest (spike/
17,939; scripts/ 17,018; libexec-minus-shim 15,055; test/ 106,087). The corpus that would
specify a standalone Node-compat layer ALREADY EXISTS HERE: 106k lines of tests, 294 files
using fs, 287 child_process, 280 path, 214 os. Splitting moves the library away from its own
best test suite, adds absorption latency against "keeping up IS the job", strands shared
infrastructure (canonical-name, engine-recipe, the resolver, the 42-leg matrix), and there
is no second consumer. Revisit when a second consumer appears, or when the shim's
conformance suite stops needing clode's fixtures to be meaningful.

Also measured while arguing it: node v24.20.0 has 50 public builtin modules / 1249
top-level exports (a FLOOR — export counts miss instance methods, stream class
hierarchies, options objects, error-code contracts). 16 builtins have no shim module;
only three matter here — `test`, `console`, and `worker_threads` (listed in the loader's
KNOWN set with no backing module, so every property throws through wallProxy).
"Implement all of Node" is unbounded and has no finish line; "implement the Node our
corpus uses" is nearly done. That difference is the argument against the split.

Unmeasured. A ranking of seams, measured by its author then; not re-measured.

## Phase 4c3 (ccache) — spec §11 acceptance 7 MET (2026-09-19)

**Task 1** (`24e4157`) wired `scripts/ccache-launcher.cjs` through `build-tjs.cjs`:
`-DCMAKE_C_COMPILER_LAUNCHER=<ccache>` lands when a `ccache` binary is found on PATH,
`CLODE_TJS_CCACHE=0` opts out, and absence is a byte-for-byte no-op. **Task 2** installed
one (pkgsrc: `pkg_add ccache`, landing at `/opt/pkg/bin/ccache`, package `ccache-4.13.6`)
and proved the cache does not lie. A review fix wave then corrected three things this
entry used to get wrong; what follows is the corrected record, not the original one.

**The opt-out was a no-op where it mattered** (`0f7b772`). `CLODE_TJS_CCACHE=0` pushed no
flag, which is correct for a build dir cmake has never configured and does NOTHING for one
it has: cmake persists `-D` values in CMakeCache.txt and `build-tjs.cjs` reuses build dirs.
It now pushes an EMPTY `-DCMAKE_C_COMPILER_LAUNCHER=` on the **explicit opt-out branch
only** — never on the tool-absent branch, which would change the cmake command line on all
42 legs and destroy task 1's negative property. Both halves asserted, plus a real cmake
configure/reconfigure.

**The engine is now byte-reproducible** (`52af601`) — this replaces the claim that it
cannot be. The old entry named two causes and one of them was **false**: ld64's `LC_UUID`
is a CONTENT HASH, not a per-link nonce (three links of one identical object give one
identical UUID; a relink to the same path is byte-identical). The differing UUIDs were a
consequence of differing content. There were two REAL causes, both platform-neutral, both
removed:

1. `deps/mimalloc/src/options.c` printed `(built on %s, %s)` from `__DATE__`/`__TIME__`.
   `fixupMimallocBuildBanner` rewrites it to epoch-zero literals — a SOURCE fixup, not a
   compile flag, because `-D__DATE__=... -Wno-builtin-macro-redefined` is a gcc/clang
   spelling MSVC does not take and two Windows legs use `cl`. It rides the same anchored,
   unconditional source-phase machinery as the other ~50 fixups, so a txiki bump that moves
   the line throws instead of silently skipping (the `src/js`-patches scar).
2. Found only by RUNNING the whole-binary check after fixing (1): with all 372 objects
   byte-identical, two engines still differed by 571 bytes. Apple's cctools `ar`/`libtool`
   stamp member mtimes into archive headers, so the 14 static archives differed and ld64
   folded that clock into the UUID. `ZERO_AR_DATE=1`, set unconditionally at top level in
   `build-tjs.cjs` (inert where unread; GNU `ar` wants `-D` and is already deterministic on
   most distros).

Result: two full builds a minute apart produce byte-identical `tjs`, and all three phases
of the gate link to one hash. `OBJECTS_EXPECTED_VOLATILE` is now **empty** (its self-check
kept, so a new volatile object fails loudly), and the whole-binary acceptance the spec
originally asked for is asserted BESIDE the object-grain comparison, on every platform —
observed on darwin/arm64 only, so a red elsewhere is a finding about that leg.

**The numbers, reconciled.** Two different sets were in circulation (59.4/62.3/34.0 and
56.2/60.2/33.4) because the absolute wall clock on this box varies ±20% run to run. Two
runs of the current gate, same tree, minutes apart:

| phase                              | run A | run B | cacheable calls | hits | misses |
|------------------------------------|------:|------:|----------------:|-----:|-------:|
| cache OFF (`CLODE_TJS_CCACHE=0`)   | 59.3s | 72.1s | n/a (no launcher) | n/a | n/a  |
| cache ON, cold (empty cache)       | 65.5s | 71.6s |             371 |    0 |    371 |
| cache ON, warm (unchanged rebuild) | 34.7s | 41.7s |             371 |  371 |      0 |

**The load-bearing figure is the RATIO, which is stable where the absolute is not: 41.5%
and 42.2% off an unchanged rebuild.** Do not quote an absolute second count from here as
if it were a constant. The original diagnosis holds exactly: the source phase resets the
checkout on every build, forcing recompiles when nothing changed, and ccache converts all
371 of them into hits (it was 370/371 before the mimalloc fix — options.c.o was the one
miss, corroborating the byte comparison).

**Object accounting, so prose and code agree.** The main engine build dir holds **372**
objects: 371 `.c.o` plus one `.s.o` (WAMR's hand-written aarch64 SIMD trampoline). The gate
byte-compares all **372**; ccache reports **371** cacheable calls, exactly the `.c.o` count,
and the gate asserts that identity so partial coverage cannot pass for full. A **373rd**
object, `build-depscan/.../depscan.c.o`, lives in a different build dir, is not part of the
engine, is not ccached and is not compared. The ASM TU is deliberately not routed through
ccache (`CMAKE_ASM_COMPILER_LAUNCHER` stays unwired: one assembly file, milliseconds, not
worth a second cache-key surface) but it IS byte-compared.

**The standing gate**: `test/ccache.test.cjs`'s `'a real, warm ccache serves byte-identical
objects for a full engine build (host leg only)'` — opt-in (`CLODE_CCACHE_ENGINE_E2E=1`,
three real engine builds, ~3 minutes), because the property is not optional but the cost is
too high for the default suite. It re-derives the whole table above on every run.
`test/tjs-reproducible-engine.test.cjs` carries the cheap always-on half (the fixup is
wired unconditionally, `ZERO_AR_DATE` is set, and no compiled source in the patched tree
references `__DATE__`/`__TIME__`). **Scope**: host leg only. The 17 cross legs and the two
Windows hard publishers are not exercised.

Unmeasured. Acceptance 7 was met on the host leg; the 17 cross legs and two Windows publishers it names as unexercised
still need their own double-build.

### Open, deliberately not done in the fix wave

* **The opt-in gate is not scheduled anywhere.** Nothing in `.github/` sets
  `CLODE_CCACHE_ENGINE_E2E`, so it has only ever run by hand and nothing would notice if it
  stopped working. The spec's own Step 3 asked for "a gate that runs on a schedule or on the
  engine-build legs". Scheduling is being decided separately.
* ~~**ccache auto-enables on mere presence, and that is fine TODAY.**~~ **FALSE PREMISE,
  corrected 2026-09-19 — see the section below.** Runner images DO ship ccache.
* **Reproducibility is proven on darwin/arm64 only.** Both fixes are platform-neutral so the
  other legs should follow, but nobody has watched them. Known suspects for a per-leg gate:
  archivers that ignore `ZERO_AR_DATE` (GNU `ar` wants `-D`), absolute build paths baked in
  (`-ffile-prefix-map`), and the PE `TimeDateStamp` on the two Windows legs (`/Brepro`).

Measured: `grep -rn CLODE_CCACHE_ENGINE_E2E .github`: one hit, a comment in repro.yml saying nothing sets it; the
opt-in gate is still unscheduled (2026-11-18).

Unmeasured. The per-leg reproducibility suspects (GNU ar, absolute paths, PE TimeDateStamp) need those legs.

## ccache + MSVC: a false premise, and what was silently running (2026-09-19)

**The premise was false.** Phase 4c3's record (and `scripts/ccache-launcher.cjs`'s own
comment) justified auto-enabling ccache on mere presence with "no runner image we use ships
ccache, so the wiring is a fleet-wide no-op". GitHub's **`windows-latest` image ships ccache
at `C:\Strawberry\c\bin\ccache.EXE`** — Strawberry Perl bundles it. CI run 35468190935
proved it outright: `test / suite (windows-latest)` failed on an assertion that the box had
none, with `actual: 'C:\Strawberry\c\bin\ccache.EXE'`. (That test is fixed at `bd5bb7e`,
which replaced the ambient-PATH assumption with an empty `mkdtemp` PATH.)

**What was silently happening.** `C:\Strawberry\c\bin` is also on the PATH of the `tjs /
leg (windows-amd64, windows-latest, ...)` engine-build job — it appears in that job's PATH
dump — and that leg builds the engine with **MSVC `cl.exe`** and **produces a release
artifact**. So ccache has very likely been acting as the compiler launcher for MSVC on a hard
publisher. It could not be confirmed from the log, because **the log never echoed the cmake
`-D` arguments at all**: `grep -c -- '-DCMAKE'` over its 2475 lines returns 0. Two
aggravating facts: ccache's MSVC support is partial and this repo has never verified it, and
the Windows legs are exactly where phase 4c3's object-grain reproducibility harness is
**skipped** — the least verification where the most risk is.

**Fix 1, the ratchet: the decision is now visible** (`c2067a0`). `ccacheDecision()` returns
the decision as one value; `describeCcacheDecision()` renders it as ONE greppable ASCII line
printed on EVERY build (`build-tjs: ccache: ENABLED launcher=… compiler=… (found on PATH)` /
`DISABLED (opted out: CLODE_TJS_CCACHE=0)` / `DISABLED (not found: no ccache on PATH)` /
`DISABLED found=… compiler=… (declined: …)`), and the object that is logged is the object
that is applied. Separately, every cmake **configure** now goes through `cmakeConfigure()`,
which echoes its argv first — four lines per build, and the end of the blindness that hid
this. Guards: `ccache-decision-is-logged` (the log call must sit at column zero: indentation
means a branch, and a branch means some builds stay silent) and
`cmake-configure-argv-is-logged`.

**Fix 2: ccache declines a compiler nobody has proven it with** (`3702675`). A `declined`
state, with the reason as a value (`UNTRUSTED_COMPILERS`: `cl`, `clang-cl`), not a comment.
The compiler is read back out of **the cmake arguments the build just assembled**
(`compilerFromCmakeArgs`) — the same signal that selects it (`-DCMAKE_C_COMPILER=cl` for
MSVC, `=gcc` for the opt-in mingw path), not `process.platform`, so a win32 host building
with gcc keeps its cache. Absence is decided BEFORE trust, so task 1's negative property
survives: no ccache installed still means byte-identical cmake args, on the MSVC legs too. A
decline DOES push the empty clearing flag, because a warm windows-amd64 build dir may have
been configured while the launcher was silently on. Guard:
`ccache-declines-untrusted-compiler`, which also pins the ORDER dependency (the decision must
stay below the compiler-selection push, or it reads an empty array and trusts it).

No open claim: the false premise is corrected and guarded (`ccache-declines-untrusted-compiler`); what stays open is
the entry below.

### Open

* **ccache + MSVC can be ENABLED again once someone proves it.** The bar is the one phase 4c3
  already set for the host leg, run on a real Windows box: a cold build, a warm rebuild, and
  byte-identical objects with a full-coverage ccache stat line. Nothing about MSVC is
  believed to be broken — it is *unverified*, and the decline is a scope limit, not a verdict.
  Removing the `cl` entry from `UNTRUSTED_COMPILERS` is the whole change.
* **Nobody has watched the new log line on a Windows leg.** The decline is proven by unit
  tests and a source guard on this Mac; the first CI run after this lands is where
  `build-tjs: ccache:` should be read on windows-amd64 to confirm it says `declined` and that
  the leg still builds.
* **The `compiler=cmake-default` blind spot.** When no `-DCMAKE_C_COMPILER` is pushed, cmake
  chooses and this code cannot name the compiler. Every such leg is gcc/clang today, but a
  future cross toolchain file that selected an MSVC-mode compiler from inside the file would
  not be caught. `compiler=cmake-default` in the log is the string to grep if that changes.

Unmeasured. ccache under MSVC needs a Windows box (cold build, warm rebuild, byte-identical objects).

## Build reproducibility — measured, per platform (2026-09-19)

Doctrine: ccache is not "done" until every leg has a reproducibility verdict.
A cache that returns a different object than a fresh compile is the only
failure mode that matters, and "build twice, compare the whole binary" is the
only check that catches it without trusting the cache's own accounting.

**darwin: REPRODUCIBLE.** Two causes, both fixed and both platform-neutral:
mimalloc's `__DATE__`/`__TIME__` banner (anchored source fixup, chosen over a
compiler flag because `-D__DATE__=` is a gcc/clang spelling MSVC rejects), and
Apple `ar`/`libtool` stamping member mtimes into the 14 static archives, which
ld64 folds into `LC_UUID` (`ZERO_AR_DATE=1` — which is the CCTOOLS lever and
only that; see the NetBSD section below for what that sentence used to claim).
CORRECTION to an earlier claim in this file: Apple's `LC_UUID` is a CONTENT
hash, NOT a per-link nonce. Differing UUIDs were a symptom, never a cause.
Note for anyone comparing mach-o binaries: the ad-hoc signature's identifier
derives from the output FILENAME, so compare identically-named outputs or you
will chase a phantom one-byte delta.

**linux-x64-glibc: REPRODUCIBLE, no extra flags.** Two full engine builds
(ubuntu:26.04, gcc 15.2, glibc 2.43, WASM off, same `CLODE_TJS_OUT`) gave
byte-identical SHA-256 `648221ea...` over a 7,531,360-byte ELF. GNU binutils
2.38 `ar` is ALREADY deterministic by default — `ZERO_AR_DATE` and `ar -D` are
both no-ops there, so the darwin fix is inert, not corrective.
CORRECTED 2026-09-19: "already deterministic by default" is a property of
**Debian/Ubuntu's binutils packaging** (`--enable-deterministic-archives`), not
of GNU ar. Same GNU ar, built without that flag, is not — see below. GNU ld output is
stable and the build-id is content-derived. `__FILE__` absolute paths do not
break it while the build dir is held constant; `-ffile-prefix-map` (supported,
used nowhere) is future hardening for the stronger "different host, same
output" tier.

Unmeasured. A per-platform reproducibility table; repro.yml's weekly runs re-measure it, not this task.

### Open, ranked

1. ~~**NetBSD: entirely UNMEASURED**~~ — MEASURED and FIXED 2026-09-19, see
   the section immediately below. What remains open there: a real NetBSD
   **engine** double-build, which qemu makes too slow to have done here.
2. **`linux-x64-glibc`'s documented `os: ubuntu-22.04` does not build at all** —
   `mod_spawn_sync.c` trips `-Werror=implicit-function-declaration` on
   `posix_spawn_file_actions_addchdir_np` for want of `_GNU_SOURCE` (which
   appears 0 times in `build-tjs.cjs`). Invisible because `ci-os` overrides to
   ubuntu-26.04, so CI never exercises the value the leg table documents for
   local dev. Adjacent to reproducibility, not caused by it.
3. ~~**WASM-on was never double-built**~~ — DONE: re-run with WAMR on
   (`fc3608dc...`, 8,191,584 bytes), which is the release config.
4. ~~MSVC `lib.exe`/`link.exe`: undetermined.~~ — DETERMINED at mechanism
   grain and recorded as `known-not-reproducible` for both Windows legs; see
   the per-leg gate section immediately below. `/Brepro` still appears nowhere.
5. ~~Absolute-path stability is an informal invariant~~ — MEASURED 2026-09-20:
   perturbing the build path changed 47 of 372 objects and the linked size, and
   two runs differing only in a same-LENGTH tmpdir suffix produced different
   engines. Now a costed item (`-ffile-prefix-map`), not a suspicion. Below.

Unmeasured. The NetBSD engine double-build needs the NetBSD VM (slow under qemu); the ubuntu-22.04 leg and
`-ffile-prefix-map` items need CI runs.

## The per-leg reproducibility gate is BUILT, and two of 44 legs are proven (2026-09-20)

The doctrine above ("ccache is not done until every leg has a reproducibility verdict") is
no longer prose. Three files under `test/`, none of them in `scripts/engine-recipe.mjs`'s
FILES set, so **the engine recipe hash did not move and no leg rebuilt**:

* **`test/engine-build-harness.cjs`** — one copy of the engine-build machinery.
  `copyCheckout` had existed FOUR times byte-identically; `findBuildDir`/`listObjects`/
  `sha256Of`/`snapshotPhase` once each and about to be copied. New here:
  `compareArtifacts()`, which **refuses** two paths whose basenames differ (the mach-o
  ad-hoc signature identifier derives from the filename, so `tjs-a` vs `tjs-b` manufactures
  a phantom delta) and reports WHERE and HOW MANY bytes differ. `copyCheckout` lost its
  `process.platform` branch: the fast-copy flags are tried in turn, which is what the branch
  fell through to anyway.
* **`test/repro-double-build.cjs`** — `node test/repro-double-build.cjs --leg <name>`. Two
  builds, one throwaway checkout, one fixed outDir, one basename, whole binary compared,
  exit 1 on a finding. Engine knobs come from `scripts/tjs-legs.mjs` (the first
  linux-x64-glibc proof was run WASM-off while the leg ships WASM-on and had to be redone).
* **`test/repro-verdicts.cjs`** — the manifest, the ratchet and four guards.

**Three states, ranked `unproven < known-not-reproducible < reproducible`.** Knowing a leg
is broken outranks never having looked, because a recorded failure carries its reason and
its named fix. `grain` is a separate field and `reproducible` requires `whole-binary` —
NetBSD's archive-grain result (above) is real evidence and is NOT an engine verdict, and
the shape rules refuse to let it be recorded as one.

**Seeded from measurement only: 2 reproducible, 2 known-not-reproducible, 40 unproven.**
`REPRODUCIBLE_BASELINE=2` must not fall and `UNPROVEN_BASELINE=40` must not rise without a
deliberate edit; movement the good way passes but says to re-cut.

**darwin-arm64 MEASURED 2026-09-20 on this Mac**: sha256
`559224b931dd9a658b14aee1606f8c0c3a05a6078e4ddb09c1b171082f723877` over 5,464,448 bytes,
372 objects, two builds 76.2s + 48.6s.

Unmeasured. "Two of 44 legs proven": repro.yml's latest scheduled run, or test/engine-build-harness.cjs on a leg,
would re-measure it.

### A NEW measurement, and it demotes an "informal invariant" to a measured fact

The open item "absolute-path stability is an informal invariant (constant build dir), not an
enforced one" is now **measured**. Forcing the gate red by moving `CLODE_TJS_OUT` and
`CLODE_TJS_BUILD` between two otherwise identical builds changed **47 of 372 objects** and
the linked engine's SIZE (5,464,448 -> 5,466,496 bytes). Two further data points from the
same pair of runs: two separate invocations of the runner, differing only in their
`mkdtemp` suffix (same LENGTH, different characters), produced different engines —
`559224b9...` vs `5901f0fe...`. So the build path's CONTENT is baked in, not merely its
length.

Consequence for how a proof is read: a recorded sha256 is evidence that **two builds in one
run agreed**, not a value a future run must re-match. Different host, different tmpdir,
different sha — and `judgeObservation()` says so rather than going red. The stronger
"different host, same output" tier needs `-ffile-prefix-map` (supported, used nowhere), and
it is now a costed item rather than a suspicion.

No open claim: a dated measurement (47 of 372 objects moved with the build path); the costed `-ffile-prefix-map` item
it produced is tracked in "Open, ranked" above.

### The cost decision, and its cadence

`.github/workflows/repro.yml`, **Mondays 07:41 UTC**, plus `workflow_dispatch` with a `legs`
input. The matrix is DERIVED from the manifest's `cadence` field joined against
`scripts/tjs-legs.mjs`'s CI tier — promoting a leg is a one-word edit in the file that also
records why it was not scheduled. `cancel-in-progress: false`, deliberately: ci.yml cancels
because it is build FEEDBACK and the newer commit reproduces it; this is a MEASUREMENT, and
on a weekly cron the "newer run" is seven days away. An empty derived matrix FAILS the plan
job — a run that measures nothing must not report green.

Weekly and not per-push because the property changes on the timescale of a toolchain bump,
not a commit: ~2 minutes on three legs of every push to notice within seven days something
that moves monthly is the wrong trade. The cheap half — manifest shape, coverage of every
leg, and the ratchet — is four guards in `npm test`, on every push, costing milliseconds.

No open claim: a cost decision and its cadence (repro.yml, Mondays), recorded.

### What is NOT covered, and what it would cost

The runner drives `scripts/build-tjs.cjs` **natively on the job host**. It does not start a
cross-platform-actions VM, enter an alpine container, build an osxcross image or bake inside
a qemu guest. Pointed at such a leg it would double-build the HOST engine and record the
verdict under that leg's name, so `nonNativeMechanism()` **refuses** it — in the CLI before
two builds, in the matrix builder, and in the coverage guard (a leg with a non-`none`
cadence that is not natively built is a finding).

1. **The three musl publishers** (`linux-x64-musl`, `linux-arm64-musl`, `linux-x86-musl`)
   are the next legs to wire and the cheapest: an 8-9 minute native-runner job, and
   linux-x64-musl is a PUBLISHED artifact. The blocker is the alpine container boundary, not
   time. Cost: teach the runner to drive `.github/actions/guest`'s build step twice.
2. **The two Windows legs** are natively built and reachable by `workflow_dispatch` today,
   which is why they are `on-demand` rather than `none`. They are not scheduled because the
   harness shells out to `find` and `cp`, never exercised on a windows runner — a weekly job
   whose failure mode is "the script did not start" teaches people to ignore it. Proving
   those two spawns is the whole promotion.
3. **The 12 VM guests, the 5 qemu-user musl legs, the 14 tier-2 cross legs and cosmo** carry
   `unproven` with the cost as the reason. netbsd-mips64eb's 115-minute cold run makes a
   double-build ~4 hours.
4. **`darwin-x64`/`darwin-x86`/`darwin-ppc`** are expected to pass (platform-neutral fixes, a
   cctools archiver that reads `ZERO_AR_DATE`) and are unmeasured for the container reason.
   Expected is not measured.

Unmeasured. The uncovered legs (VM, container, osxcross, qemu-guest) need those hosts; expected-to-pass is stated as
unmeasured by the entry itself.

### How the gate was shown RED

Not synthetically alone. Two REAL engine builds on this Mac with the output and build paths
moved between them: 47 differing objects, a size delta, `judgeObservation()` returning
`ok=false` with `REGRESSION — this leg is recorded reproducible and two builds of identical
sources produced DIFFERENT bytes`. Plus, always-on: each of the four guards has a positive
control through `test/guard.cjs`, the ratchet goes red on a demoted `darwin-arm64` in a copy
of the real manifest, `matrixForLegs` refuses `netbsd-m68k`/`linux-x64-musl`/`cosmo`, and
`judgeObservation` THROWS for a leg it has no verdict for rather than reporting OK.

No open claim: how the gate was shown red (two real engine builds); a record, not a claim about today.

## NetBSD archives were NOT reproducible, and two assumptions said they were (2026-09-19)

Twelve of the fleet's legs. Measured on a live NetBSD 11.0_RC2 evbarm qemu guest
(`ssh -p 2230 127.0.0.1` — use the literal address, `localhost` does not connect and
`nc -z` lies about the port), two runs two seconds apart, over three real `.o` files:

| what was run | result |
|---|---|
| `ar rc` (bare, no ranlib) | **DIFFERS** |
| `ZERO_AR_DATE=1 ar rc` | **DIFFERS — no effect whatsoever** |
| `ar rcD` | IDENTICAL |
| link twice, same output basename | IDENTICAL |

**Dead assumption 1: "NetBSD's `ar` is BSD-derived with its own history."** It is
`GNU ar (NetBSD Binutils nb1) 2.42`. The open item above said the GNU result could not
speak for NetBSD; in fact it is the same program — built without
`--enable-deterministic-archives`, which is the Debian/Ubuntu packaging choice that made
`linux-x64-glibc` come back clean. Same GNU ar, different configure flag, opposite verdict.
No version string, vendor name or platform token distinguishes them.

**Dead assumption 2: "`ZERO_AR_DATE` is the reproducible-builds.org lever ... inert on
toolchains that do not read it."** That comment stood above
`process.env.ZERO_AR_DATE = '1'` in `scripts/build-tjs.cjs` and was half right in the way
that hides things: it IS inert elsewhere, but inert is not handled. It is the **cctools**
lever. GNU ar ignores it; Apple's `ar` rejects `-D` outright (`ar: illegal option -- D`).
**There is no single portable incantation**, so there is no one-line version of this fix.

**A third thing the original measurement could not see, found while fixing it.** cmake does
not run `ar rc`. Its archive rules are `<CMAKE_AR> qc <TARGET> <LINK_FLAGS> <OBJECTS>`
followed by `<CMAKE_RANLIB> <TARGET>`, and re-run in that shape the table changes:

| cmake-shaped sequence | result |
|---|---|
| `ar qc` + `ranlib` | DIFFERS |
| `ZERO_AR_DATE=1 ar qc` + `ranlib` | DIFFERS |
| `ar qcD` + `ranlib` | **DIFFERS — the `D` on `ar` alone buys nothing** |
| `ar qcD` + `ranlib -D` | IDENTICAL |
| `ar qc` + `ranlib -D` | IDENTICAL |

The trailing `ranlib` re-stamps the symbol index that `ar -D` had just zeroed. A fix that
touched only `CMAKE_C_ARCHIVE_CREATE` would have logged a decision, changed the command
line, and left the twelve legs exactly as non-reproducible as before.

**The fix**: `scripts/ar-determinism.cjs` — one goal, a capability probe, no platform
branch. It resolves the archiver cmake will actually use (`-DCMAKE_AR`, else `cmake -P`
`include()`ing the very toolchain file the configure will load — not a text parse of it),
RUNS that binary, and returns one of five states. `flags` sets
`CMAKE_C_ARCHIVE_CREATE/APPEND/FINISH` to `qcD` / `qD` / `ranlib -D`; `zero-ar-date`,
`unavailable` and `opted-out` add nothing at all, so a leg that needs nothing keeps a
byte-identical cmake command line. Every build logs the decision
(`build-tjs: ar-determinism: ...`), for the reason c2067a0 established — except that this
one hid worse than the ccache launcher did, because there was no log line to be wrong.

Reach was verified, not assumed: a real configure of the vendored tree shows the rule on
11 of the 14 archives (libuv, libwebsockets, mimalloc, quickjs ×2, sqlite3, miniz, wurl,
everest, p256-m, tjs_core), and the other 3 are mbedtls's own AppleClang-only `ar Scr`
override — which only fires on the legs whose `ar` rejects `D` anyway. A guard follows the
`add_subdirectory` closure and goes red if another vendored override appears, or if
mbedtls's stops being AppleClang-guarded.

Unmeasured. The NetBSD archive-grain fix was measured on the NetBSD 11 guest when it landed; not re-run here (`ssh -p
2230`, two `ar` runs over the same objects).

### Open

1. **A real NetBSD ENGINE double-build is still unmeasured.** What was proven on the guest
   is the ARCHIVE-grain property, through the mechanism that ships; whether two full NetBSD
   engines are byte-identical is a separate question, and qemu makes it too slow to answer
   there. Nothing else on that leg has been double-built either — the object-grain harness
   has only ever run on darwin/arm64.
2. **The native archiver resolution is an assumption, checked rather than removed.** With no
   `-DCMAKE_AR` and no toolchain file, this probes `ar` off PATH while cmake runs its own
   `CMakeFindBinUtils` search, which can prefer a compiler-relative or `llvm-` prefixed one.
   The build now compares its probe against `CMakeCache.txt`'s `CMAKE_AR` after configuring
   and prints `build-tjs: ar-determinism: WARNING` on a mismatch. Grep CI for that line
   before trusting any leg's verdict.
3. **The cross legs' archivers have never been probed for real.** The resolution path is
   exercised (`scripts/darwin-x64.toolchain.cmake` resolves to
   `x86_64-apple-darwin10-ar`), but no cross toolchain was installed here, so which of them
   take `D` is still unknown — the log line on the first CI run of each is the answer.
4. **`ranlib -D` on a `partial` toolchain.** A toolchain whose `ar` takes `D` but whose
   `ranlib` does not gets the create/append rules and a `PARTIAL` line saying its archives
   may still be nondeterministic. No such toolchain has been seen; if one appears, the
   answer is probably `CMAKE_C_ARCHIVE_FINISH` set to `:` with `ar s` folded into create.
5. **C only.** The vendored project is `project(tjs LANGUAGES C)` and a real cache has no
   `CMAKE_CXX_COMPILER`, so the CXX archive rules are deliberately not set (cmake would warn
   about unused variables on every leg). A future C++ archive needs the CXX triple added.
6. **The two Windows legs log `FLAGS` but may not be able to USE them (found 2026-09-20,
   unmeasured).** Both publisher legs of CI run 35487107745 printed
   `build-tjs: ar-determinism: FLAGS ar=C:\mingw64\bin\ar.EXE ranlib=C:\mingw64\bin\ranlib.EXE
   source=path` — an ar-shaped archiver found on PATH, probed, and accepted `D`. But both legs
   are `msvc: true` (`scripts/tjs-legs.mjs`) and `scripts/build-tjs.cjs` configures them with
   `-G Ninja -DCMAKE_C_COMPILER=cl`, so cmake loads `Modules/Platform/Windows-MSVC.cmake`,
   which sets `CMAKE_C_CREATE_STATIC_LIBRARY` — and `Modules/CMakeCInformation.cmake` documents
   that entry as OVERRIDING `CMAKE_C_ARCHIVE_CREATE/APPEND/FINISH`. If that holds on the legs,
   the three `-D`s those legs push reach `CMakeCache.txt` and nothing else, the archiver those
   archives are actually built with is `lib.exe`, and the `FLAGS` line overstates what happened.
   Reproduced as a MECHANISM on this darwin host (a configure handed
   `-DCMAKE_C_CREATE_STATIC_LIBRARY=...` inherits both archive rules into the subproject scope
   and still generates a command with no `qcD` in it); test/ar-determinism.test.cjs's reach
   guard now names this outcome out loud, which is how it would be noticed. NOT reproduced on
   Windows, and deliberately not fixed here: `scripts/ar-determinism.cjs` is engine-recipe
   source, so any change moves the recipe hash and rebuilds every leg.
   A SECOND datum from the same logs, CORRECTED 2026-09-20 by reading the log rather than
   inferring from it: the `WARNING` line DOES exist on both Windows legs. An earlier draft of
   this entry said none appears and guessed at two reasons; that was wrong. Verbatim from
   `windows-amd64`: `build-tjs: ar-determinism: WARNING probed C:\mingw64\bin\ar.EXE but cmake
   chose .../MSVC/14.51.36231/bin/Hostx64/x64/lib.exe (state=flags source=path) -- the
   archive-rule decision was made about a different archiver`. So item 1 above is CONFIRMED,
   not suspected: the probe found mingw's GNU `ar`, it accepted `-D`, cmake then chose MSVC's
   `lib.exe`, and the deterministic rules were composed for an archiver that never ran.
   Windows archive determinism is therefore UNSOLVED, not uncertain, and the `FLAGS` line is
   misleading on these two legs — it should say the decision was superseded. `lib.exe` has no
   `-D`; the MSVC lever is `link.exe /Brepro` plus `lib.exe`'s own determinism, neither of
   which appears anywhere in this repo. The mismatch check itself earned its keep on its
   first real CI run: it exists because "the native branch probes PATH while cmake runs
   CMakeFindBinUtils" was an admitted assumption, and it caught precisely that.

Unmeasured. Each open item names its own measurement (a NetBSD engine double-build, the native-branch PATH probe);
none was re-run here.

## A full-suite flake, seen once and not yet named (2026-09-19)

One `npm test` run at `31a0342` reported `# tests 2172 / pass 2134 / fail 1`.
Two further runs of the SAME tree reported `pass 2135 / fail 0`, exit 0. The
failing test's NAME was lost: the run was piped to `tail`, so only the summary
survived. `test/ccache.test.cjs` was the obvious suspect (it is the file this
phase churned, and it touches real cache state) and it is NOT it — 5/5 clean
runs in isolation.

So there is a flaky test somewhere in the suite and we do not know which. This
is recorded rather than shrugged off because a flake is a green that sometimes
lies, and this repo's standing rule is that CI's job is to tell the truth.

**How to catch it:** always capture the full TAP output to a file, never pipe
the suite to `tail` — the summary alone cannot name the test. Re-run the suite
in a loop redirecting to distinct files until one exits non-zero, then read the
`not ok` line. Do NOT assume it is in the phase 4c3 files.

Unmeasured. A one-off unnamed flake; only repeated full suites with distinct log files can name it.

### A SECOND one-off, this one fully named (2026-09-19)

`CLODE_CCACHE_ENGINE_E2E=1` on darwin/arm64, three real engine builds:

    ccache served DIFFERENT bytes than a cache-off compile for 1 object(s)
    deps/mimalloc/CMakeFiles/mimalloc-static.dir/src/options.c.o:
      off=7cb69c48e10d on-cold=543209a477aa on-warm=543209a477aa

Not reproduced. Two further runs — one at the parent commit `f30f59b`, one at
the same HEAD that produced the red — both PASS, so it is neither a regression
from the archive-determinism work (which adds nothing to the cmake command line
on darwin, where the decision is `zero-ar-date`) nor a standing failure.

Note the SHAPE, because it is the informative part and it is written down here
so the next sighting is the second data point rather than the first: the two
CACHED phases agreed with each other and disagreed with the UNCACHED one. That
is not the mimalloc `__DATE__`/`__TIME__` banner (`fixupMimallocBuildBanner`
runs in the source phase of every phase, before any compile, so all three see
the same fixed source) and it is not a clock (a clock would have made all three
differ). It looks like something about the cache-off phase specifically —
`CLODE_TJS_CCACHE=0`, which is also the phase that runs FIRST over a
freshly-copied vendor tree. `OBJECTS_EXPECTED_VOLATILE` is deliberately empty
and must stay empty: do not allowlist this.

Unmeasured. Needs `CLODE_CCACHE_ENGINE_E2E=1` and three real engine builds on darwin-arm64 (minutes); not run here.

### And a NAMED CANDIDATE for the unnamed flake above (2026-09-19)

Four more reds, all in one run, all with the same shape — and this one has a
mechanism, not just a sighting:

    not ok 2002 - a src/js/** edit changes its compiled src/bundles/c/** bytecode ...
      add_subdirectory given source "deps/wurl" which is not an existing directory
    not ok 2032..2034 - the poll-backend fixup lands its seven edits in the patched tree
      ... 'project(tjs LANGUAGES C CXX)' ...

`deps/wurl` absent and `LANGUAGES C CXX` are both **pristine upstream**: those two
test files were reading the shared vendor checkout at a moment when it had been
RESET and not yet re-patched. By the time the run finished it was patched again
(`LANGUAGES C`, `deps/wurl` present, three `CLODE_DARWIN_POLL` hits), so nothing
was left broken — which is exactly why it reads as a flake.

**Eight test files touch that one shared checkout**, and four of them drive the
real source phase, which RESETS it:
`build-tjs-no-node`, `ccache`, `hermetic-guard`, `esbuild-edge`,
`tjs-darwin-poll-fixup`, `tjs-bytecode-regen`, `tjs-bytecode-e2e`,
`tjs-reproducible-engine`. `node --test` runs files in parallel processes, so one
file's reset lands inside another file's read. Nothing serialises them.

Consistent with the unnamed flake above (which was also "one run red, two runs
green, `ccache.test.cjs` cleared in isolation" — in isolation is precisely where
this race cannot happen). Not yet proven to be the same one.

**Fix shape, not yet done:** give the resetting tests their own copy (the way
`ccache.test.cjs`'s `copyCheckout` already does) rather than a lock, so the
suite keeps its parallelism.

**Observed run-to-run on this box, same tree:** 3 timeouts (cold engine-template
caches right after a recipe change), then these 4, then `2192 tests / 2154 pass /
0 fail / 37 skipped / 1 todo` in 341s. Warm-vs-cold is worth a THIRD of the wall
clock here (1134s cold, 341s warm), which is enough on its own to push the
slowest tests past their timeouts.

Unmeasured. A candidate mechanism (a torn vendor copy under load); not reproduced here.

## Phase 4c-2 (bytecode as a build rule) — spec §11 acceptances 2 and 3 MET (2026-09-18)

**§11.2 (the tripwire is deleted, regen is a cmake OUTPUT/DEPENDS rule)** — met in task 2
(`f007460`): `bundleFingerprint`/`bytecodeIsFresh`/`assertBytecodeFresh` are gone, replaced
by `fixupTjsCmakeBytecodeRules` injecting `add_custom_command(OUTPUT … DEPENDS …)` for all
18 bundles plus `add_dependencies(tjs clode_bytecode)`. Task 3 (this entry) added the one
thing task 2's own report flagged as unverified: an END-TO-END run, not just text/fixture
assertions, in `test/tjs-bytecode-e2e.test.cjs`.

**§11.3 (a `src/js/**` edit changes the compiled `.c`, no flag set)** — the defect that
motivated the whole phase. Demonstrated by hand (CoW copy of the warm vendor checkout,
never the shared one): configure+build a host-native `tjsc` (`buildHostTjsc`'s own
recipe — its only dependency is the `qjs` library, none of libuv/mbedtls/libwebsockets/
sqlite), second configure with `-DCLODE_HOST_TJSC=<tjsc>`, then `cmake --build … --target
clode_bytecode` alone (never a whole engine — link-graph cost avoided on purpose). Measured
transcript:

```
before (pristine):            bcc0b52a52141389c35c6d2f3a58ee976d5ae1128337d55af47318cb67bb76
no-op rebuild:                bcc0b52a52141389c35c6d2f3a58ee976d5ae1128337d55af47318cb67bb76  (unchanged)
after `echo 'globalThis.__task3BytecodeProbe = "task3-demo-marker";' >> src/js/internal/path.js`:
                               fc5282e317b23c2759c593e715084adbc0dd21b5e92d7f9c8d57c3f43fb15f0
```
— `src/bundles/c/internal/path.c` changed, and the rebuild log shows exactly ONE `tjsc`
line (`[ 50%] tjsc src/bundles/c/internal/path.c`), not all 18: the edge is per-file, not a
blind regeneration. `CLODE_TJS_REGEN` was unset throughout — the whole point.

**Turned into a committed test**: `test/tjs-bytecode-e2e.test.cjs` reproduces the same
steps (CoW-copy the shared vendor checkout into a mkdtemp, same `buildHostTjsc` recipe
extracted from `scripts/build-tjs.cjs` rather than reimplemented, `clode_bytecode` target
only) and asserts: a genuine no-op rebuild touches nothing; editing
`src/js/internal/path.js` directly (no esbuild step needed — it is one of the two bundles
`bytecodeBundlePairs()` feeds to `tjsc` straight from `src/js/**`) touches exactly
`src/bundles/c/internal/path.c` and changes its bytes; no `CLODE_TJS_REGEN` is read, set,
or named anywhere in the file. POSIX-only (stated reason: the harness assumes a
single-config generator, which MSVC's default is not); skips honestly when no vendor
checkout is warm. Passes: 1/1. **Cost, measured 2026-09-18 on an 8-core box:** ~32s run
ALONE (n=3, tight: 31.9-32.4s), and **45-80s inside `npm test`** (n=11) — a deliberately
LOOSE band, rounded outward past the observed extremes (46.4-74.9s), because there it
competes with every other test file for the same cores and any tight range will be wrong on
somebody's next run. Dominated by the one-time cold `tjsc`/`qjs` compile. The test's own
header carries the same two lines; change both. The band is loose because the point estimate
was wrong FOUR times: a guessed "60-90s" against this line's "~32s"; "up to ~40s",
contradicted by the very next three-suite run; "55-61s", contradicted by the three green runs
verifying it (48.5 / 62.3 / 66.5); and "48-75s", contradicted by the next three (46.4 / 47.2
/ 47.3). Treat it as an order of magnitude, not a budget.

**Proven to go red** (the pre-phase silent drop, reproduced on purpose): reverted the
fixup CALL only (`fixupTjsCmakeBytecodeRules(tjsDir, bytecodeBundlePairs(...))` in
`scripts/build-tjs.cjs`'s source phase, commented out — the fixup itself untouched), ran
`node scripts/build-tjs.cjs --source-only` against a CoW-copied scratch checkout
(fully offline — no clone, no npm install, `ensureCheckout` just resets+reapplies
patches locally), restored the call immediately, then ran the real test against that
scratch checkout via `CLODE_TJS_VENDOR=<scratch>`. Result: **1 fail, 0 pass** —
`AssertionError: …CMakeLists.txt carries no CLODE_BYTECODE_RULES block — either the
fixupTjsCmakeBytecodeRules CALL … was reverted, or the shared checkout predates it`,
in 3.6s (fails before paying for the cmake configure). That is a genuine test FAILURE,
not a skip: the checkout-exists precondition is a skip, but "checkout exists yet carries
no rules block" is asserted as a failure on purpose, so a reverted call cannot hide behind
the skip path the way the original defect hid behind an unset flag.

**Suite**: 2101 tests / 2065 pass / 0 fail / 35 skip / 1 todo (baseline 2100/2064/0/35 + 1
new test). `test/guards-population.cjs` needed one new `GUARD_EXCLUSIONS` entry for the new
file (same shape as `build-tjs-no-node.test.cjs`'s: a live acceptance run whose
artifact-reading/pattern-matching signals fire on its own self-produced bytes, not on a
fixed artifact) — `UNMIGRATED_BASELINE` (82) unchanged.

**FIX ROUND 1 — a transient full-suite fail, ROOT-CAUSED (2026-09-18).** An initial full
run showed 1 fail whose detail was lost to an over-eager `tail` in the invoking shell; two
immediate reruns were clean, and that was wrongly treated as "not chased further." The
coordinator reproduced it (3 full runs, whole logs retained: 1 fail on run 2) and it
recurred with full detail captured independently on this end too: `CMake Error: Cannot
find source file: src/mod_fs_sync.c`, ~40s into `buildHostTjsc`'s own configure. This is
**not CPU/job-count contention** (a job count cannot make a file disappear) and **not
purely environmental** — it is a real race in `copyCheckout`, in this test alone.
`src/mod_fs_sync.c` is OURS (patch-added, not upstream); `scripts/tjs-source-reset.cjs`'s
`resetCheckoutToPristine` does `git checkout -- .` + `git clean -fd` against the SHARED
vendor checkout before `applyPatches` re-adds patch-created files, and a `--source-only`
running anywhere on the host (another test, a concurrent build) passes that shared tree
through states where `CMakeLists.txt` already references `src/mod_fs_sync.c` while the
file is momentarily absent. `copyCheckout`'s clonefile()/`cp -R` walk is not a snapshot; if
it lands in that window it faithfully copies the half-applied tree. Confirmed with process
and mtime evidence (other clode build activity live on the same host; the shared
checkout's own file mtimes landed inside the failing run's window).

**Fixed**: `copyMissingSources()` checks the copy's self-consistency (every source file its
own `CMakeLists.txt` lists must exist); on failure, `copyCheckout` retries once (the reset
window is short) and re-checks; if still torn, the test **skips** with a precise reason
naming the missing file and the mechanism — never fails, never silently tolerates the gap.
Demonstrated deterministically: a copy with `src/mod_fs_sync.c` deleted by hand (CMakeLists
left intact) produces exactly that skip, not a cmake error — `skipped 1 / fail 0`. Job cap
(`-j2`, not `os.cpus().length`) and `execFileSync` timeouts were also added as separate,
independently-justified hygiene (test-file-level parallelism in `test/run.mjs` plus this
being the only file in the suite doing a real native compile is real oversubscription risk
on its own merits) — but they are NOT the fix for this race and are not presented as one.
Verified with **three consecutive full suites, whole logs retained**: 2101/2065/0 fail/35
skip/1 todo, all three, no recurrence, no new skip.

**FIX ROUND 2 — a whole-branch review, and one Critical that was a correction to fix round 1
(2026-09-18).**

* **C1 (the flake fix closed one of TWO tear windows) — and the first fix for it was ALSO
  wrong, caught by its own three-suite run.** `resetCheckoutToPristine` does `git checkout
  -- .` + `git clean -fd`, and only THEN re-applies patches and ~50 fixups, with
  `fixupTjsCmakeBytecodeRules` near the END of that list. Fix round 1 closed **W1**
  (`CMakeLists.txt` references `src/mod_fs_sync.c`, file momentarily absent → retry → skip).
  It left **W2**: `CMakeLists.txt` PRISTINE, every source it lists present, so
  `copyMissingSources` returns `[]` and nothing fires — but no `CLODE_BYTECODE_RULES` block
  either, so the premise assertion FAILED with *"the fixupTjsCmakeBytecodeRules CALL was
  reverted"* in a tree where nothing was reverted. W2 spans reset → patches → 45 fixups; it
  is **wider** than W1, so the likelier race produced the harder-to-read result.

  **The first attempt took the review's suggested shape — a marker from a fixup that runs
  AFTER the bytecode one — and put it in a DIFFERENT FILE** (`fixupQjscMsvcGetopt`'s "MSVC
  ships no getopt" shim in `src/qjsc.c`, the last fixup the source phase runs). It passed
  both polarities by hand and then **failed on run 1 of its own three-suite verification**,
  on a copy whose `CMakeLists.txt` was pristine while its `src/qjsc.c` already carried the
  shim. That pair is not a state the source phase ever writes — it is a state `copyCheckout`
  CONSTRUCTS: `cp`/clonefile walks a ~785MB tree over seconds and is not a snapshot, so two
  files in one copy can come from two different instants of the shared checkout.
  **Cross-file evidence about a non-atomic copy is worth nothing**, and the three-run
  requirement is what surfaced it.

  **The fix that ships is FILE-LOCAL.** `fixupTjsCmakeWinStack` edits the SAME
  `CMakeLists.txt` and runs on the very next line after the bytecode fixup, over the text
  the bytecode fixup just wrote — so its `-Wl,--stack,8388608` marker cannot appear in any
  single snapshot of that file without `CLODE_BYTECODE_RULES` also being there. The file is
  read ONCE and the assertion judges those same bytes (never a second read of a file a
  concurrent build may have rewritten in between): neither marker → pristine/pre-fixup →
  retry-then-skip; win-stack marker present, rules block absent → **FAIL** with the
  reverted-call message, exactly as before. The fail-not-skip is deliberate and load-bearing;
  widening the skip to swallow it would have been the easy wrong fix.

  **Demonstrated on four synthetic vendor checkouts via `CLODE_TJS_VENDOR`**, each a state
  the shared checkout really passes through: pristine `CMakeLists` → `skipped 1 / fail 0`
  naming W2 and `fixupTjsCmakeWinStack`; fully patched `CMakeLists` with the rules block cut
  out → `fail 1 / skipped 0` with the reverted-call message; patched tree minus
  `src/mod_fs_sync.c` → skip naming W1; and **the exact pair that broke the first fix**
  (pristine `CMakeLists` + patched `src/qjsc.c`) → skip, where it previously failed.

* **I3 (release-blocker class).** `-DCLODE_HOST_TJSC=<host tjsc>` is the FIRST
  Windows-PATH-valued `-D` on the native MSVC path and has run on **zero** Windows legs
  (`tjsc` is `EXCLUDE_FROM_ALL` upstream, so no Windows build ever had a host tjsc path to
  hand cmake until this phase). Now routed through `toCmakeCachePath()` (`\` → `/`;
  a no-op on POSIX). **The justification was MEASURED rather than assumed, and the obvious
  story turned out false**: on cmake 4.3.3 a backslash `-D` value is *not* eaten as escape
  sequences — it reaches `CMakeCache.txt` byte-for-byte and the recipe quotes it correctly.
  The same probe found the quiet half: a `DEPENDS` naming a path cmake cannot resolve
  yields **no configure error and no build error**, just a rule missing that edge — i.e. a
  rule that silently stops rebuilding when `tjsc` changes. So this is the removal of an
  untested variable from a hard-publisher path, not a fix for a reproduced break, and the
  comments say so. Gated over EVERY occurrence, with both red proofs (a raw `${tjsc}`, and
  no `-D` at all) plus a run-it-don't-grep-it check of the conversion itself.
* **I6 (two emitters, one job, nothing gating the argv).** The injected `COMMAND` and
  `regenBytecodeArrays`' `run(tjsc, [...])` were only gated to read the same
  `bytecodeBundlePairs()` table — which closes divergence in WHICH bundles and nothing about
  HOW. A `-M`/strip/module-flag change landing in one emitter would have netbsd-sparc
  shipping bytecode built with different flags from the other 41 legs, silently. Added an
  argv-equality gate (`test/bytecode-rule.test.cjs`): both argument lists extracted, values
  normalized to placeholders, FLAGS compared exactly. Red-proved both ways (a flag added to
  the imperative side; `-s` dropped from the emitted rule).
* **M8 (the provenance stamp's PRODUCER was ungated, only its consumer).** Deleting the
  `appendFileSync` in `regenBytecodeArrays` left the suite green while netbsd-sparc's bake
  died at minute one. Now gated, together with "the trailer stays hash-free" (the bake's own
  "do not put the hash back"), both red-proved.
* **I2 (two FALSE statements about the shipping Windows build, in the file whose header
  promises honesty).** The e2e skip claimed Windows uses a multi-config VS generator "which
  build-tjs.cjs handles". It does not: `build-tjs.cjs` forces `-G Ninja
  -DCMAKE_C_COMPILER=cl` (single-config) and looks for `<buildDir>/tjsc.exe` with no
  `Release/` handling. Rewritten to the true reason (this harness passes no `-G`, so on
  win32 it would get cmake's *default*, which is multi-config).
* **I5 (the declarative graph stops at `src/bundles/js/**`).** Documented, not fixed — see
  the 4c-3 entry below. Stated plainly in the e2e header: only 2 of 18 bundles bypass
  esbuild, the acceptance edits one of those 2, and on `--build-only` the original defect's
  shape survives for the other 16. Read a pass as "the tjsc DEPENDS edge is real and
  per-file", never as "no `src/js/**` edit can be silently dropped".
* **I7 + I4 (comments the branch made false).** `test/engine-api-floor.test.cjs`'s finding
  string said "regen **fingerprint** trailer"; there is no fingerprint (hash-free provenance
  stamp), and that string is what a reader sees when the gate fires — corrected. The cost
  claim contradicted itself (header "60-90s" vs. backlog "~32s"); re-measured and now
  identical in both places. The e2e header also now records that it never runs in CI and
  names `test/node-shim-timer-unref.test.cjs` as the CI backstop for the same property.
* **One gate went red on this work and was right to**:
  `guard gate: msvc-getopt-fixup-registration` counts `path.join(<x>buildDir, ...tjsc...)`
  occurrences in `build-tjs.cjs` and does not skip comments, so a new comment quoting that
  call shape took it from 2 to 3. The comment was reworded. Recorded because it is the
  ratchet doing its job on a doc-only edit.

**Suite after fix round 2**: 2109 tests / 2073 pass / **0 fail** / 35 skip / 1 todo
(2101/2065/0/35/1 before, + 8 new gate tests: 2 argv-equality, 3 `-D` normalization, 3
provenance-stamp). `UNMIGRATED_BASELINE` (82) unchanged — the new tests land in
`tjs-bytecode-regen.test.cjs`, already counted, and in `bytecode-rule.test.cjs`, already
migrated. **Three consecutive full suites, whole logs retained** (the guard the last flake
produced is the very thing this round changed).

**Left open, explicitly NOT this phase** (per the task brief): the remaining four
`scripts/build-tjs.cjs` cmake-migration call sites, and ccache — that is 4c-3. The two
emitters (the injected COMMAND text and `regenBytecodeArrays`'s loop) still duplicate the
`tjsc` argv shape even though both read `bytecodeBundlePairs()` — task 2's own report
flagged this; unify by having `--regen-only` drive `cmake --target clode_bytecode` against
its own host build dir, not attempted here (touches the sparc CI path end to end). Their
argv shapes are now *gated* equal (`test/bytecode-rule.test.cjs`, fix round 2) so the
duplication cannot silently diverge while it survives.

Unmeasured. Acceptances 2 and 3 were met when written; the cross-leg items it leaves (sparc guest bake, the duplicated
argv shapes) need those legs. test/bytecode-rule.test.cjs guards the argv equality.

### 4c-2b — the esbuild edge cannot be a cmake rule, so `--build-only` proves its premise instead (SHIPPED 2026-09-19)

Phase 4c-2's DEPENDS edge reaches only 2 of 18 bundles (`internal/path`,
`worker-bootstrap`) straight from `src/js/**`; the other 16 pass through esbuild first, and
`--build-only` used to just check those 16 esbuilt files EXIST — presence, not currency. A
guest handed a checkout whose `src/bundles/js/**` was esbuilt at some earlier instant (an
older `--source-only`, or a warm tree re-synced after a patch changed one input) passed
that check and shipped a stale engine with no signal: editing `src/js/stdlib/uuid.js` and
running `--build-only` yielded exit 0 and an unchanged binary — the original defect's exact
shape, for 16 of 18 bundles, on that one path.

It cannot be closed with a cmake rule the way the bytecode edge was: `--build-only` runs on
BSD/Solaris guests that receive a *synced* tree and cannot exec the host-platform esbuild
binary in the checkout's `node_modules` (scripts/build-tjs.cjs, above the buildOnly branch).
So the fix is one edge over from `assertBytecodeRulesPresent` — a path that cannot
regenerate must prove regeneration already happened. Task 1 (phase 4c-2b) had
`esbuildBundles` write `src/bundles/js/.clode-inputs.json`, a per-bundle `{input: sha256}`
manifest built from esbuild's own `--metafile` (never a glob, so an edit to one file cannot
fail an unrelated bundle's check). Task 2 added `assertEsbuildInputsCurrent`, called from
the `--build-only` branch right after the existing presence check: it re-hashes every
recorded input and refuses, naming the file(s), when any hash no longer matches.

**The manifest's own absence is handled the same way `assertBytecodeRulesPresent` handles a
pre-4c-2 tree: REFUSE**, not warn-and-proceed. A tree from before this phase has no
manifest to check currency against, and "no evidence" silently read as "assume it's
current" is exactly the shape that let the original defect ship for years with a clean
exit code. The remedy is the one command the sibling premise already names
(`node scripts/build-tjs.cjs --source-only`).

**Verified against the real shared checkout, not only fixtures**: a `--source-only` run
populated the manifest (16 bundles, `uuid.js` recording 21 real inputs, matching task 1's
measurement); a CoW copy with `src/js/stdlib/uuid.js` edited then made `--build-only`
refuse, naming that file, in under a second (before any cmake work — the check runs ahead
of the async build IIFE); with the check call temporarily commented out, the identical
edited copy completed a full `cmake --build` with exit 0, and neither the esbuilt bundle
nor the linked binary contained the edit — the pre-fix defect, reproduced on demand; and a
copy with the manifest deleted (simulating a pre-4c-2b tree) refused for that reason
specifically, naming the one-command remedy. `test/esbuild-edge.test.cjs` covers the same
four shapes (match, mismatch-names-the-file, mismatch-blames-only-the-changed-bundle,
manifest-absent-refuses) against synthetic fixtures via the house extractFunction pattern,
so the property has both a fast unit-level proof and a real-checkout demonstration.

**Left open, unchanged from before**: the declarative graph still stops at
`src/bundles/js/**` (see 4c-3 below) — this closes the silent-drop defect on
`--build-only`, not the imperative esbuild step itself. Guests still need no esbuild
binary; nothing in `libexec/` changed.

**Fix wave, whole-branch review (2026-09-19).** One Critical: nothing gated the CALL
SITE (`scripts/build-tjs.cjs:3357` at review time). All four task-2 tests extract
`assertEsbuildInputsCurrent` and exercise it in isolation, so deleting the call left the
whole suite green — literally what the reviewer did by hand to demonstrate the defect.
Fixed the same way `test/tjs-bytecode-regen.test.cjs:376` already covers the sibling
(`assertBytecodeRulesPresent`) call site: a new test in `test/esbuild-edge.test.cjs`
asserts the literal call text `\n  assertEsbuildInputsCurrent(tjsDir, expected);`, and
also asserts the ORDERING the code comment above it promises (presence, then currency),
plus that nothing re-esbuilds in between and that the call is not spilled into the
`else { esbuildBundles(...) }` branch. Red proof: commenting out the call line made only
that new test fail (`assertEsbuildInputsCurrent is never called from --build-only`);
every fixture-level test stayed green, confirming the hole the review found. Restored
immediately after.

Also from that review: both `assertEsbuildInputsCurrent` error messages and
`assertBytecodeRulesPresent`'s now say **"on the host that prepared this tree"** in their
FIX line and note a `--build-only` guest (no outbound DNS, cannot clone) cannot run the
named remedy itself — the guest is exactly where these errors fire unattended, and the
un-qualified wording pointed a reader at a command that fails differently (a clone
failure) inside the guest. A vacuous `{"<bundle>": {}}` manifest entry (Minor 8: esbuildBundles
can never emit zero recorded inputs for a bundle) and the "src/js/\*\* input(s) changed"
wording (Minor 9: the recorded set also includes `node_modules/**` and `package.json`,
so it can point at the wrong directory) were also fixed; the latter now reads "recorded
input(s)".

**Minor 7, decided**: the header comment above `assertEsbuildInputsCurrent` claimed the
check proves the bundles "came from the `src/js/**` already on disk" — it only proves the
recorded INPUTS have not moved; the 16 `src/bundles/js/**` outputs are never hashed, so a
truncated or torn-synced bundle whose inputs still match would still pass. **Narrowed the
comment** (said what the check actually proves, and named what it does not) rather than
adding output hashing: the manifest's `{bundle: {input: sha256}}` shape is read directly
by `test/build-tjs-continuation-scope.test.cjs`'s fixture and by three other tests in
`test/esbuild-edge.test.cjs`, and changing it to also carry an output hash touches all of
them for a gap that is already filed (see 4c-3's imperative-esbuild-step note) rather than
live — narrowing was the lower-risk fix for this wave.

**I4, corrected.** The task-2 report characterized the skip-count wobble across its three
consecutive suites as `test/tjs-bytecode-e2e.test.cjs`'s known W2 torn-copy skip "firing
once out of three runs." Diffing the three logs shows it is present in runs **1 and 2**
(36 skip each) and absent only from run 3 (35 skip) — the flake rate for phase 4c-2's real
end-to-end acceptance was **2 of 3 runs (~67%)**, not one-third. Recorded correctly here;
the underlying attribution (W2, not a new intermittent) was already right.

**I5, filed here instead of only in a gitignored ledger** (this repo's rule: open latent
threads live in `BACKLOG.md`, not `.superpowers/sdd/**/progress.md`). Ruling:
`test/guards-population.cjs`'s scanner-shaped classifier matches `.includes(`/
`assert.match` in RAW BYTES, comments included, and does not strip comments the way
`test/strip-comments.cjs` already lets four other test files do
(windows-path-ratchet, build-tjs-continuation-scope, depscan, depscan-legs). Phase 4c-2b
task 1's header prose tripped it (reworded rather than adding a `GUARD_EXCLUSIONS` entry,
correctly — the file judges a self-built fixture's behavior, never build-tjs.cjs's own
bytes, so it genuinely is not a guard and an exclusion would be a small lie); this was the
FOURTH time the same class of false positive was fixed by rewording rather than by making
the classifier comment-aware. `test/esbuild-edge.test.cjs`'s own header (the paragraph
warning the reader not to spell out the classifier's trigger shapes) is the FIFTH
occurrence, written around this same scanner bug. The fix — run the classifier over
`stripComments()`'d source — is not done here; filing it so the next occurrence has
somewhere to point. **Consequence to weigh before doing it**: going comment-aware may
LOWER `UNMIGRATED_BASELINE` (currently 82), and the ratchet's own comment requires a FALL
there to be a deliberate re-cut, not silent drift — so this is a "do it and re-cut the
baseline in the same change," not a drive-by.

Unmeasured. The `--build-only` currency proof shipped; the closing item (lower UNMIGRATED_BASELINE with the re-cut) is
a to-do, not a measurement. test/guards-population.test.cjs reads the baseline (82).

### 4c-3 — the declarative graph stops at `src/bundles/js/**` (the esbuild edge is still imperative)

`fixupTjsCmakeBytecodeRules` gives every one of the 18 bundles a real cmake
`OUTPUT`/`DEPENDS` edge — but the DEPENDS names `src/bundles/js/**`, and only **2 of the
18** (`internal/path`, `worker-bootstrap`) are fed to `tjsc` straight from `src/js/**`.
The other 16 reach `tjsc` only after esbuild turns `src/js/**` into `src/bundles/js/**`,
and **that** edge is still imperative and undeclared: `--source-only` re-runs
`esbuildBundles` unconditionally so it is correct there, but `--build-only` does not
re-esbuild at all. **UPDATE (phase 4c-2b, 2026-09-19): the silent-drop consequence of this
gap is now closed** — `--build-only` re-hashes the manifest phase 4c-2b's task 1 recorded
and refuses when `src/js/stdlib/uuid.js` (or any other esbuilt input) no longer matches, so
the edit no longer produces a clean exit and a stale engine. What remains open here is
narrower: the graph still does not have a cmake `OUTPUT`/`DEPENDS` edge for these 16
bundles, so a tree that CAN run esbuild (the source phase, any dev box) still regenerates
them imperatively rather than through cmake's own dependency resolution.

Not reachable by any CI leg (guests receive a synced tree; they never edit one), so this
is a boundary, not a live defect — but it is the boundary that makes
`test/tjs-bytecode-e2e.test.cjs` a proof of the `tjsc` DEPENDS edge and **not** a proof
that no `src/js/**` edit can be silently dropped: the acceptance edits
`src/js/internal/path.js`, one of the two that bypass esbuild. Both facts are now stated
in that test's header. **The fix is to declare the esbuild edge in cmake too** (each
`src/bundles/js/**` an `OUTPUT` with its `src/js/**` inputs as `DEPENDS`), which is 4c-3
work: it needs a host-runnable esbuild on the build path, which the cmake rule cannot
assume the way it can assume a host `tjsc` it just built.

Unmeasured. The esbuild edge is still imperative per the entry; a build where a src/js/** edit reaches tjsc through
cmake alone would measure it.

## `checkControl` cannot prove a MULTI-DETECTOR guard per-detector (2026-09-13)

**Site:** `test/guard.cjs:96` — `checkControl`'s entire verdict is
`if (r.findings.length > 0) return OK`. Findings are an unlabelled `string[]`, so a control
that trips two detectors is indistinguishable from one that trips one, and a guard whose
scan has several independent checks can lose one of them with its control still green.

**Proven, not argued (2026-09-13):** deleting the filename branch from
`test/no-fuse-gate.test.cjs`'s `scanForFuse` outright left
`guard control: no-fuse-vocabulary can fail` PASSING — the content-control file alone
carried the verdict. The same holds for `test/clode-blobulate.test.cjs`'s
`clode-build-delegates-blobulate`: stubbing its first check to `if (false)` left its
control green too. Both guards' comments claimed the opposite in so many words; the
comments are now corrected to say what a multi-file control actually buys (both branches
exercised, both violation shapes written down as fixtures, a faithful worst-case model) and
what it does not.

**The two shapes this would need** — either is a change to `test/guard.cjs`, not to any
individual gate, which is why no gate's `control()` was worked around to fake it:

1. **Per-detector controls.** `control()` returns a LIST of named cases
   (`[{ name, inputs }]`); `checkControl` runs each and requires every one to produce at
   least one finding, reporting which case came back empty. Simple, no change to what a
   scan returns; costs every multi-case guard one run per case.
2. **A labelled-findings contract.** `scan()` returns findings tagged with the detector
   that produced them (`{ detector, text }`, or a parallel `detectors: Set`), and
   `control()` declares which detectors it expects to trip; `checkControl` compares the
   sets. Stronger (it also catches a control that trips the WRONG detector) and it makes
   findings self-describing everywhere, but it touches every existing guard's scan.

Not urgent: the current contract still catches a wholly blind scan, which is the failure it
was built for. What it cannot catch is a PARTIALLY blind one, and this repo now has several
multi-detector guards (`no-fuse-vocabulary`, `no-retired-spellings`,
`clode-build-delegates-blobulate`), so the gap is worth closing before there are more.

Measured: test/guard.cjs's checkControl still returns OK on `r.findings.length > 0`: a partially blind multi-detector
guard still passes its control (2026-11-18).

## Bundle scanners: FIXED, with three things still open (2026-08-29)

Two of the three failing rows this entry used to describe are retired. That entry, as
written on 2026-08-29, got the mechanism partly wrong and the prescribed fix wholly wrong,
so the corrections are recorded here rather than deleted:

- The escaping is not "doubly-escaped" and is not the same on both artifacts. Measured
  bytes for one registration: `d.command(\\\"add-from-claude-desktop\\\")` in `cli.cjs`
  (three backslashes) and `d.command(\"…\")` in `graph.json` (one).
- `require("fs")` was not escaped-and-missed, it was ABSENT. Zero occurrences in every
  escape form in BOTH artifacts: at 2.1.243 upstream went code-split ESM and stopped
  emitting CJS requires for builtins entirely (`import{constants as d}from"fs"` now).
- So "decode a graph runner, then pattern-match it" would have fixed neither row. Both
  scanners now read `graph.json`'s `sources` — real strings, no escape level to track,
  and (for the shim map) the module boundaries that scoped binding resolution needs.

**Fixed**: `test/guard-subcommands-gate.test.cjs` (also: selects the highest cached VERSION
instead of the newest mtime, learns the 2.1.243 `usage:`/`aliases:` declaration table, and
fails as a BROKEN SCANNER when it finds nothing). It immediately found real drift —
`sandbox` and `kill` are now in `SUBCOMMANDS`.

**Fixed**: `test/shim-surface.test.cjs`'s alias-scanner canary — and behind it, THE WHOLE OF
LAYER 2 WAS BLIND since 2.1.243 (zero bindings resolved for every builtin but
`worker_threads`, so the gap loop `continue`d past all of them and the stale 2.1.218 list
survived only because the golden test asserts layer 1 first and died on `Bun.ant`).

Still open:

1. **RESOLVED 2026-09-04 (4303848), re-measured 2026-11-19: both run in `node-shim-oracle`** (see "This gate ... is
   DARK in CI" below). As first written: **These gates still do not run in CI.** `shim-surface` skips without a provider and
   `guard-subcommands-gate` skips with an empty `~/.cache/clode`; the `test` job has
   neither, so neither has actually run in CI since 2.1.243. This is the worse half of the
   original entry and it is untouched. Give the jobs the inputs that make them run.
2. **Six of the eight newly-visible layer-2 gaps are still unreviewed**: `os.devNull`,
   `fs.fchmod`, `fs.ftruncateSync`, `fs.writev`, `crypto.generateKeyPairSync`,
   `crypto.verify`. Each is a single import site. They are in `golden.json` with a note
   saying they are unreviewed; they need the reachability question the `crypto.*` cluster
   got. **Two are now closed** (2026-08-29): `util.getSystemErrorName` is IMPLEMENTED from
   the engine's own libuv (`uv_err_name` via `tjs.Error`; inverting `os.constants.errno`
   would have been wrong on 18 of 79 names) and differential-locked against host node by
   `test/node-shim-system-error-name.test.cjs`; `zlib.createZstdDecompress` is an
   INTENTIONAL gap — upstream's native `.zst` release downloader — pinned by
   `test/zlib-zstd-stream-gap.test.cjs`, which goes red if the installer neutralizations
   stop applying or if `Bun.isStandaloneExecutable` ever reads true.
   Reachability correction worth keeping: the `getSystemErrorName` call site is the
   dirSync `bun:ffi` anchor (behind bun-shim's throwing `dlopen`), NOT the credentials
   store — it was implemented because nothing feature-detects it, not because it is
   reachable.
3. **`test/node-shim-wall-tripwires.test.cjs` is the third instrument of this family and
   was NOT audited here.** It matches the direct `require("fs").watch(` shape, which
   upstream no longer emits anywhere — so it is green by construction, which is exactly
   the failure mode the other two just had. It is green, so nothing forced the question;
   ask it anyway.

Unmeasured. The three open items (gates dark in CI, a green-by-construction row) need a CI run with a provider staged;
not re-run here.

## `Bun.zstdDecompress` / `Bun.zstdDecompressSync` are new golden-map drift, unreviewed (2026-09-02)

`test/shim-surface.test.cjs`'s golden map went red the day it could run against a real
2.1.251 provider again (observed under a central UPSTREAM_PIN provider pin that was tried and then REVERTED in Task 5 round 3 — see the next section; nothing in the tree sets it today):
`layer1_bun_props_missing` grew two entries this repo has never triaged, `Bun.zstdDecompress`
and `Bun.zstdDecompressSync`, absent from `golden.json` and not implemented anywhere in
`libexec/bun-shim.cjs` (grepped: zero hits).

**Not the same gap as `zlib.createZstdDecompress`** (golden.json's own note, right above this
one in the same `_notes` object) even though both are zstd-shaped and both are new since
upstream started embedding zstd-compressed assets at 2.1.251. That one is the NATIVE release
downloader — a single, doubly-walled, build-time-only import site, INTENTIONALLY absent and
pinned by `test/zlib-zstd-stream-gap.test.cjs`. This one is a RUNTIME function pair for
reading upstream's own embedded text assets, found (2.1.251, `~/.cache/clode/2.1.251/graph.json`
module `/$bunfs/root/chunk-t0k3nmf2.js`, carved via clode's own extractor — the same layout
`clode build` produces):

```js
var u=[40,181,47,253];function s(t){return t.length>=4&&u.every((e,r)=>t[r]===e)}
function Z2t(t,e){return d(t)?t:c(e,t)}
async function RX(t,e){let r=await i(Z2t(t,e));return(s(r)?await Bun.zstdDecompress(r):r).toString("utf8")}
function nt(t,e){let r=Z2t(t,e);try{let n=o(r);return(s(n)?Bun.zstdDecompressSync(n):n).toString("utf8")}
  catch(n){throw Object.assign(Error("embedded text asset is missing or corrupt",{cause:n}),{path:r})}}
export{Z2t,RX,nt};
```

`u` is the zstd magic number (`28 b5 2f fd`); `RX`/`nt` read a file (asset-aware via
`__clodeAsset`/`__quaudeRequire`, clode's own patch layer, falling back to a real
`fs.readFileSync`/`readFile`), sniff the magic, and only call `Bun.zstdDecompress[Sync]`
when the bytes are actually zstd-framed — else pass the buffer through untouched. **Not a
single unreachable import**: 43 OTHER modules in the same bundle reference this chunk
(`chunk-t0k3nmf2` appears in 43 module sources besides its own), so this is upstream's
general-purpose embedded-text-asset reader, not a narrow one-off — the reachability
question here is closer to the `crypto.*` cluster's ("the largest cluster... unarmed across
every corpus that ran" — i.e. genuinely open, not yet answered) than to `Bun.ant`'s (answered
and closed).

**MUST NOT be stubbed or added to golden.json without doing that reachability work first**:
same reasoning as `zlib.createZstdDecompress`'s note — a wrong stub here (return the raw
compressed bytes, or throw) would silently corrupt or crash on any embedded asset that
actually IS zstd-compressed, on whatever code path calls `nt`/`RX`. Whether any code path
clode's tested routes (mock `-p` round-trip, agentic corpus, interactive) actually reaches
a zstd-compressed asset through this reader is unmeasured — the two-layer gap inventory
(`test/shim-surface.test.cjs`'s own header) answers "does upstream reach for this API" here,
not "does OUR tested traffic reach it", the same limit its `_notes` already document for the
`crypto.*`/`v8.*`/`net.createServer` gaps.

**Reproduce**: `~/.local/share/clode/providers/2.1.251/claude` (this box's pinned provider,
`UPSTREAM_PIN`) reproduces it —

```
CLODE_PROVIDER_BIN=~/.local/share/clode/providers/2.1.251/claude \
  node --test test/shim-surface.test.cjs
```

stages that provider, measures the two-layer surface, and diffs against `golden.json`; the
diff names exactly these two new `layer1_bun_props_missing` entries. `CLODE_PROVIDER_BIN`
must be set explicitly by hand — see the next section for why `node test/run.mjs` alone will
not find it, on this box or on CI.

Measured: test/shim-surface.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve passes,
Bun.zstdDecompress and Bun.zstdDecompressSync still in golden.json's deferred list; the bun-shim has neither
(2026-11-18).

Unmeasured. Whether any tested route reaches the reader with zstd bytes (the reachability question) was not driven.

### This gate — and every `stageProviderCli`-dependent test — is DARK in CI, not just locally (2026-09-02)

Restates and sharpens item 1 of this file's "Bundle scanners: FIXED, with three things still
open" entry above ("These gates still do not run in CI... Give the jobs the inputs that make
them run") with the specific mechanism, verified while deciding whether to pin
`CLODE_PROVIDER_BIN` centrally in `test/run.mjs` (Task 5 round 3 — the central pin was tried,
found to wake far more than intended, per the failure map below, and was reverted; this
finding is what carries forward instead).

`.github/workflows/suite.yml` is, by its own header comment, "the ONE place `npm test` is
defined for CI" (called by both `ci.yml` on every push/PR and `release.yml` on every tag).
It installs no Claude provider and sets no `CLODE_PROVIDER_BIN` anywhere in the file (grepped:
zero hits for either string). So `node test/run.mjs` — the actual command `npm test` runs, the
same one a `git push` triggers — never has a provider, on ANY CI leg, ever. Every test gated
on `stageProviderCli`/`resolveProviderBin` (test/oracle-models.cjs) silently skips there,
`shim-surface.test.cjs` included: it is not even matched by `ci.yml`'s own separate
`node-shim-oracle` job's `ls test/node-shim-*.test.cjs` glob (line ~428/661) — the file is
named `shim-surface.test.cjs`, not `node-shim-*`, so it is invisible to that job too. Grepped
`shim-surface` across every workflow file: zero hits, anywhere. This golden map has not run in
CI since the scanner was rebuilt on 2026-08-29 (per this file's "Bundle scanners" entry above),
and structurally cannot, in its current shape, in either workflow.

**Same disease, already paid for once**: `ci.yml:483-487`'s own comment records the identical
failure mode costing a 100%-broken `clode-native` binary under fully-green CI ("clode-native's
acceptances 2+3... skip silently without CLODE_PROVIDER_BIN. No workflow named the file, so
they ran ONLY under `npm test`... The binary that is the entire point of the Q1 split was 100%
broken and nothing said a word."). That specific case got a standing guard (a dedicated step in
`ci.yml` that installs the pinned provider and exports `CLODE_PROVIDER_BIN` before driving
`clode-native.test.cjs` directly). `shim-surface.test.cjs` has never gotten the equivalent — it
has no `ci.yml` step naming it at all, named or globbed.

**Not fixed here** (per the coordinator's instruction: map it, do not fix it) — the fix is
either giving `shim-surface.test.cjs` the same kind of dedicated `ci.yml` step
`clode-native.test.cjs` got, or widening `node-shim-oracle`'s glob/`EXCLUDE` handling to also
catch it, or (the `suite.yml`-level fix that would close the gap for EVERY `stageProviderCli`
test, not just this one) installing a provider and exporting `CLODE_PROVIDER_BIN` in
`suite.yml` itself — which is exactly what a centrally-set `CLODE_PROVIDER_BIN` in
`test/run.mjs` would have done locally too, and is why that approach was tried; see the next
section for why it was reverted rather than merely narrowed.

**Re-measured 2026-11-19 (observability plan Task 5): this entry's CI claim is stale since 4303848.** That commit
(2026-09-04) put `shim-surface.test.cjs` and `guard-subcommands-gate.test.cjs` in `node-shim-oracle`, which has the
engine, the staged provider and a seeded pinned carve, and `suite.yml` has installed the pinned provider since. Both
pass there on every run measured; both still skip in the two suite rows ("no tjs binary", "cache ... holds (nothing
usable)"), which is where they cannot run. What WAS still dark was the accounting: shim-surface was not a registered
guard, and node-shim-oracle held it only inside an anonymous "skipped 2". It is now the guard `shim-surface`
(e7d5400), placed in node-shim-oracle by test/ci-gates.cjs, and ci.yml's gates-ran-in-ci job names it if it ever skips,
fails or goes missing there.

Measured: `gh api .../actions/jobs/135743101794/logs` (node-shim-oracle, CI run 44572930594 on 666fb91) shows the
shim-surface golden-map tests passing; 135732626586 (test / suite ubuntu-latest) shows them `# SKIP no tjs binary`
(2026-11-19)

### The three-cause failure map from actually pinning it (2026-09-02, reverted — read before re-attempting)

Task 5 round 3 tried centrally setting `process.env.CLODE_PROVIDER_BIN` in `test/run.mjs` to
the `UPSTREAM_PIN`-pinned provider (mirroring the file's existing central `CLODE_STATE_ROOT`
and `security`-stub pattern) specifically so this gate would stop being dark. It worked — full
suite went from `1667 pass / 5 fail / 87 skip` to `1697 pass / 19 fail / 43 skip` on this box,
a swing of exactly 13 tests (5 known-baseline `naude-shim-boundary.test.cjs` failures, unchanged,
plus 14 new: this file's own gate, correctly, and 13 more). **Only one of the 14 new failures is
the signal this entry is about** — `not ok 1460`, `shim-surface.test.cjs`, red on exactly
`["Bun.zstdDecompress","Bun.zstdDecompressSync"]`, as documented above. The other 13 are three
unrelated, genuine environment/prerequisite gaps this box has, previously invisible only
because the tests that would reveal them have never run for real locally (they all gate on
`CLODE_PROVIDER_BIN`, which nothing ever set before this attempt). Recorded here as the map for
whoever next tries to close the CI-dark gap above, so the same three surprises don't have to be
re-discovered:

1. **zstd unreachable on a deliberately minimal PATH** — `test/clode-native.test.cjs`
   acceptance 2 (`not ok 357`, "the native builder BUILDS THE PRODUCT... node-free AND
   template-free") and acceptance 4 (`not ok 359`, "BUILDS A NAUDE... node absent from PATH").
   Both construct `env.PATH = '/usr/bin:/bin'` on purpose, to prove the fused builder needs no
   node — but on this box `zstd` lives at neither location (homebrew/pkgsrc prefix instead), and
   2.1.251's embedded assets are zstd-compressed, so extraction fails loud and correctly:
   `clode: no zstd tool found on PATH — install zstd...`. Not a bug in clode or in the test's
   intent; whether it also fails this way on a CI runner depends on where THAT runner's package
   manager puts `zstd` (Debian/Ubuntu `apt` typically lands it in `/usr/bin`, which would make
   this pass in CI while failing here — unverified, not run there).
2. **`build/bundle/naude-entry.bundle.cjs` was never pre-built on this box** —
   `test/quaude-naude-updateguard.test.cjs`'s naude precondition (`not ok 1351`, "naude: `clode
   build --naude` builds it") and its dependent deny-turn acceptance (`not ok 1352`). Fails with
   `build-naude: --bundle not found:.../build/bundle/naude-entry.bundle.cjs — Pre-build it with
   'node scripts/build-clode-main.mjs'` — a real, one-time local prerequisite this box's checkout
   has simply never had run against it, unrelated to the provider pin itself.

   **A separate observation from the same run, corrected after a first wrong read**: this
   test's naude build, running for real for the first time, populates
   `build/clode-<version>-<platform>/` in the checkout before failing — traced (NODE_OPTIONS=
   --require against a small stack-logging `fs` shim) to `scripts/build-naude.mjs:590`'s
   `fs.mkdirSync(OUT, {recursive:true})`, where `OUT = artifactDir(REPO)` — REPO-anchored via
   `import.meta.url`, with no cwd or env override, staged UNCONDITIONALLY before the script even
   checks `--bundle` exists. First read this as the tree-immutability violation and "fixed" it
   by having the test `rmSync` that directory in `after()` — **wrong, and reverted**: `build/
   clode-*` is itself a `TREE_ALLOW` entry in `test/run.mjs` ("the sanctioned copy-back target
   for a FINISHED, shippable artifact" — `scripts/platform-tag.cjs`'s header), so it was never
   the thing tripping the guard, and deleting a directory a developer's OWN prior real build may
   have populated is destructive: a test must not delete a shippable artifact just to make a
   guard quiet, and this one would have on any box with a real `build/clode-*` already present.
   The actual violation in that run was `created ._build` and `created build/._clode-…` —
   macOS AppleDouble xattr sidecar files this repo already knows this NFS-mounted checkout
   generates on its own (see the `git gc`/AppleDouble note elsewhere in this project's working
   notes); nothing under this task's control creates or removes those, and no code change here
   attempts to. The `scripts/build-naude.mjs` staging behavior itself (real, and worth knowing:
   it writes into the checkout regardless of `--out`, by design) is recorded here as prose only —
   no test code was kept to act on it.
3. **Residual `/$bunfs/root/chunk-…` edges reaching the quaude-model under tjs** — 9 tests in
   `test/fidelity/*.test.cjs`: `agentic-mcp-ws.test.cjs` (`not ok 685`),
   `agentic-subagent-diff.test.cjs` (`686`), `agentic-tools.test.cjs` ×5 (`687`-`691`),
   `agentic-workflow-complete.test.cjs` (`692`), `slash-command-diff.test.cjs` (`710`). Directly
   confirmed for `685` only — its stderr names the exact residual edge: `im: cannot resolve
   '/$bunfs/root/chunk-1jh2yzqz.js'` from `libexec/node-shim/loader.cjs:269`, the same class of
   break `libexec/clode-extract.cjs`'s own header describes staging as existing to merge away
   (`test/oracle-models.cjs`'s header: "residual cyclic `import.meta.require(...)` edges"). The
   other 8 were NOT individually re-traced to the same root cause — they share the same file
   family, the same quaude-model-under-tjs mechanism, and the same staged 2.1.251 bundle as
   `685`, which is why they are grouped here, but each fails with a different downstream
   symptom (a tool_result POST never arriving, `--continue` not replaying context, a bare
   non-zero exit) consistent with — but not independently proven to be — the same unresolved
   chunk. Whoever picks this up should re-verify each one's actual stderr before assuming they
   are all one bug.

**Not fixed, per instruction.** Do not stub, patch, or pre-build any of the above to make these
numbers go away — each is either a genuine local-box prerequisite gap (1, 2) or an unresolved,
only-partially-traced upstream-bundle-staging question (3), and none of the three is what
`shim-surface.test.cjs`'s own gate (the one signal this whole entry is actually about) needs
fixed. The central-pin approach itself was reverted (`test/run.mjs` is back to byte-identical
with its pre-Task-5-round-3 state on this point) specifically so touching it again doesn't
silently re-wake all 13 at once; the CI-dark gap above should be closed narrowly (per-file or
per-job), not by flipping this switch back on suite-wide.

No open claim: the record of a reverted experiment (central CLODE_PROVIDER_BIN), kept so it is not re-attempted blind.

## Staging a code-split provider now REQUIRES a tjs engine (2026-08-29)

The residual-cyclic-require merge moved out of `libexec/quaude-fuse.js` into staging
(`libexec/clode-extract.cjs`), so the staged graph both targets consume is merged once. That
is the fix for the graph runner — what naude embeds and every node-shim oracle stages — which
was emitted from the UNMERGED doc and died on the first residual require under both of its
hosts (`node-shim: cannot resolve '/$bunfs/root/chunk-….js'` under tjs,
`ERR_REQUIRE_CYCLE_MODULE` under node). Five CI jobs, one cause.

The merge needs the engine's own report of each module's top-level bindings
(`tjs.engine.moduleMeta`; guessing them from minified text stays refused). Staging therefore
resolves an engine — in-process when clode IS tjs, else `CLODE_TJS`, else the checkout's
`build/tjs/<tag>/tjs` — and REFUSES by name when it finds none. What that leaves:

1. **`naude-cross.yml` has no engine.** It cross-builds a naude on a bare ubuntu runner with
   `node bin/clode build --naude`, so it will now fail with the refusal above instead of
   silently producing a naude that dies on its first turn (which is what it has been shipping
   since 2.1.243 — its only assertion is `--version`, which passed throughout). It is
   `workflow_dispatch`-only, so no push matrix is affected. The fix is to give those jobs a
   tjs artifact, or to teach the naude branch to fetch a host engine the way `clode build`
   fetches a template. Until then a hand-dispatched run is red for a stated reason.
2. **The refusal is the only thing standing between a tjs-less host and a broken target.**
   A user with `bin/clode` under plain node and no engine cannot stage a 2.1.248+ provider at
   all now. That is honest but it is a capability regression, and whether the answer is a
   fetched host engine, a bundled one, or leaving the message as it is has not been decided.
3. **Cold staging costs ~1 minute more.** Measured on darwin-arm64 2.1.251 (1836 modules,
   groups of 99/7/5): ~5s of engine CPU for the metadata pass, ~11s for the merge under node.
   Cached with the rest of the stage and keyed on the merger's file signature, so it is once
   per provider per machine — but every CI job that stages a provider pays it once.

Unmeasured. The staging cost (~5 s engine, ~11 s merge per provider per machine) was not re-timed here.

## netbsd-sparc's in-guest bake: FIXED here, NOT yet confirmed by CI (2026-08-29)

The bake shipped an engine carrying the C half of `txiki-engine-module-meta.patch` and not
the JS half, because it was the one build path in the matrix that did not run
`scripts/build-tjs.cjs` and so never regenerated `src/bundles/c/**`. The fix does not teach
the guest to regenerate; it stops the guest generating anything at all. The runner now runs
`node scripts/build-tjs.cjs --regen-only` over the same patched tree it already builds, using
the SAME `regenBytecodeArrays` every other leg used (a host-native tjsc,
whose canonical-LE output is target-independent by construction), and tars the regenerated
tree. (PHASE 4c-2 NARROWED THIS: every other leg now regenerates through cmake rules instead,
and --regen-only is the one imperative caller left — the guest has no node and its hand-rolled
cmake gets no `CLODE_HOST_TJSC`. The freshness tripwire is gone; the trailer the bake demands
is now a provenance stamp with no hash.) `ci-guest-bake.sh` refuses a tree with no `clode:bytecode-regen` trailer, and its ENGINE
SANITY step is now the shared engine-API floor (`scripts/engine-api-floor.cjs`) instead of a
third hand-written `typeof __tjs_fs_sync` copy — so a missing binding is named in the first
minutes rather than 927 seconds into a fuse.

**Reproduced and fixed locally, end to end, on darwin/arm64** (a `--source-only` tree's
`core.c` has no `moduleMeta` atom; after `--regen-only` it does; a plain guest-style `cmake`
build of the non-regenerated tree yields an engine that fails the floor check with
`MISSING-ENGINE-API: tjs.engine.moduleMeta` and passes the OLD sanity check). **What is NOT
proven: the sparc leg itself.** Nobody has run the 512MB sun4m bake with these changes. Open
questions a CI run answers and nothing here can: whether `tjs run` behaves on the sparc engine
as it does on darwin, whether the extra host-native tjsc build on the runner costs anything
that matters, and whether the leg then gets past the fuse to a green smoke.

**Also still unaccounted for:** the leg's 2026-08-28 reds (upstream 2.1.250) had a 16m33s
smoke and predate BOTH `62cb4e4` (the cyclic-group merge) and `712a0f1` (the moduleMeta
probe), so they were neither of the two causes above. Their console was never captured and
never will be. If sparc goes red again with a shape neither explains, that is where to look.

Unmeasured. "Not yet confirmed by CI": the netbsd-sparc leg's latest run would confirm or refute it; not looked up
here.

## The Windows-path ratchet is blind on ~1335 lines of real code (2026-08-29) — RESOLVED 2026-09-04

`test/windows-path-ratchet.test.cjs`'s `stripComments()` blanked `/* ... */` with a
non-greedy regex over the whole file. build-tjs.cjs, clode-fuse.cjs, the node-shim loader and
others embed C and JS *in string and template literals* that contain `/*` and `*/`, so the
pairing ran away and blanked real code, an unknown number of lines across an unknown number
of files (estimated ~1335 across 14, 2026-08-29 — that estimate was never actually measured).

It surfaced by accident: reordering two `const` declarations in build-tjs.cjs changed the
pairing and revealed two pre-existing `process.env.PATH` sites (the cosmocc bin-dir prepend)
that the scan had never seen. They were allowlisted with a reason at the time; the blindness
itself was not fixed until now.

RESOLVED (phase 5, task 9): `stripComments()` is now a real tokenizer that tracks
string/template-literal/regex-literal state (`libexec/scc-merge.cjs`'s `lexicalCodeMask`
already carries the same regex-vs-division heuristic, reviewed and shipped, for a related
purpose). MEASURED, not estimated: the old regex blanked 24,937 lines across 421 scanned
files in total (almost all of that correct — real comments); comparing every one of those
files against the tokenizer isolates the actual bug at 1,950 lines across 45 files that were
real code, not comment. Re-scanning every RULE against the newly-visible text surfaced exactly
ONE previously-invisible match: `test/run.mjs`'s own `npmCliPath()`, the fourth instance of
the same already-known "POSIX half of a correctly-branched pair" shape as the three existing
`npm-global-layout` ALLOWED entries — reviewed, not a bug, allowlisted the same way. The gate
is migrated onto `test/guard.cjs`'s `defineGuard`, with `floor` set to the measured
lines-examined count (50,892 non-blank lines) so a future regression back to the old regex
reports BROKEN rather than quietly passing. Full commands and output: see
`.superpowers/sdd/2026-09-04-phase5-gates-that-can-fail/task-9-report.md`.

No open claim: RESOLVED 2026-09-04 (a lexical comment mask with a lines-examined floor).

## No CI leg carves a zstd row in a guest any more (2026-08-29)

RESOLVED, and this is the residue. `netbsd-sparc` was red because its guest — our own pinned
`wd0` image — has NO zstd, unzstd or zstdcat anywhere (verified by booting that exact image
under `qemu-system-sparc`: `which zstd` -> not found, sets base/comp/etc/gpufw/misc/modules/
rescue/tests), and no `guest-packages` to add one. From 2.1.251 upstream embeds its assets as
zstd frames, so the in-guest carve threw. `scripts/make-min-provider.cjs` now decompresses
those rows on the runner, and `stage-provider.mjs` minimises for EVERY leg — so as of this
change **no CI leg carves a compressed row inside a guest at all**. What that leaves:

1. **The shipped `zstd`-spawn path (libexec/host-provision.cjs + bun-graph's `zstdViaCli`) has
   no end-to-end coverage.** It is exercised by unit tests (`opts.forceCli` exists precisely to
   pin the two decoders to byte-identical output) but nothing now runs it inside a real guest
   against a real provider. `ZSTD_SOURCE` in `test/tjs-legs.test.cjs` still records where each
   guest's decoder comes from, which keeps the question visible, but those rows are no longer
   load-bearing for any green run. A leg that carves a REAL provider in-guest would restore it.
2. **A real user on a host without zstd still cannot `clode build` from a real provider.** The
   failure is honest and actionable ("Install `zstd` (or point CLODE_ZSTD at it)"), and pkgsrc
   has zstd — but NetBSD base does not, so this is the shape a NetBSD user meets. Whether the
   answer is a bundled decoder, a fetched host applet, or leaving the message as it is has not
   been decided.

Unmeasured. The residue (no zstd in the sparc guest; what a NetBSD user meets) needs the sparc guest image or a NetBSD
base install.

## RELEASE GATE for 0.20260827.1 (user, 2026-08-25) — BOTH must hold

**Re-dated 2026-08-27**: the cut was staged on the 25th and took two more days of
upstream absorption (2.1.246, 2.1.247) plus the Renovate merges. Date versioning
means the tag names the day it ships, not the day it was drafted.

    1. CI is GREEN
    2. ALL Renovate PRs are MERGED

Neither is "mostly". Nine PRs are open as of 2026-08-25:

    #38 wrap-ansi 10.0.1        #37 docker/setup-buildx-action   #36 esbuild 0.28.2
    #35 ws 8.21.3               #34 cross-platform-actions       #33 attest-build-provenance
    #32 debian:bookworm-slim    #31 node.js 26.7.0               #30 node.js 24.19.0

**THE ORDERING MATTERS, and it is not the obvious one.** These interact:

1. Get main green. Renovate PRs cannot merge while the base is red — `automerge: true`
   with no `ignoreTests` means they wait for a green base.
2. **STOP CANCELLING THE PR RUNS.** The user gave standing permission to cancel them
   "until we get to the green end of this problem", and they have been cancelled
   repeatedly today to free runners. That permission EXPIRES at green: the PRs need their
   own green runs to auto-merge, so cancelling past that point actively prevents gate (2).
3. Let them merge. Each merge moves main.
4. **Re-verify green AFTER the merges** — node 24.19.0 / 26.7.0 and esbuild 0.28.2 are
   not cosmetic; they touch the toolchain that builds the engine and the JS bundles. A
   green run from BEFORE the merges does not satisfy gate (1) for the commit being tagged.
5. Only then tag.

**EXPLICITLY NOT IN THIS RELEASE (2026-08-26):** vm.SourceTextModule /
vm.SyntheticModule, and therefore plugins that register tools by running JavaScript. It
needs an engine change (see its own section), it would invalidate the matrix green this
gate is about, and it regresses nothing — 2.1.245 has the same gap. First item next cycle.

So the honest reading is that gate (1) must hold TWICE: once to unblock the merges, and
again on the merged result that actually ships. Tagging a commit whose CI predates the
dependency bumps would satisfy the letter of both gates and the spirit of neither.

No open claim: the release gate for 0.20260827.1, which shipped.

## ★★ CONTINGENCY — what we do if upstream ships `bun build --bytecode` (2026-08-28)

**The risk.** Everything clode does rests on the Bun container holding real JavaScript that
`libexec/extract-claude-js.cjs` can lift out. Bun can instead embed **JSC bytecode**
(`bun build --bytecode`), which skips parse at startup. Cold start and install size are
demonstrably what upstream is tuning right now — the binary went 345 → 197 MB over five
releases while the chunking strategy flip-flopped (test/fixtures/bundle-shapes.tsv) — so this knob is
plausibly one release away, and nobody upstream would think of it as a breaking change.

If it is flipped, extraction does not get harder. **It stops being possible.** There is no JS
to carry, and JSC bytecode is a JavaScriptCore artifact: QuickJS cannot load it, and it is
neither documented nor stable across Bun versions. `test/bundle-shape.test.cjs` is the
tripwire; this entry is what to read when it goes red.

**Options, roughly best to worst.**

1. **Get the JS from npm instead of the binary.** The `@anthropic-ai/claude-code` package is a
   thin wrapper today, but the per-platform payload is still built from JS upstream must
   produce. If any published artifact (a sourcemap, an unminified build, a `--no-bytecode`
   variant for some platform) still carries JS, the extractor's input changes and nothing else
   does. CHECK THIS FIRST — it is the difference between a bad week and a new project.
2. **Ask upstream for a JS-bearing artifact.** Not a technical fix, and not to be dismissed on
   that account: a documented "sources" tarball would make this whole class of breakage go
   away permanently. Worth asking BEFORE the emergency, not during.
3. **Run JSC.** Bytecode is only loadable by the JavaScriptCore version that produced it, so
   this means shipping JSC — which does not build for Tiger PPC, sparc, m68k, or most of the
   fleet. It would save the mainstream legs and kill the interesting ones, which inverts the
   point of the project.
4. **Decompile the bytecode.** JSC bytecode is undocumented, unstable release to release, and
   optimised. A decompiler is a research project with no upper bound, and it would need
   redoing on Bun bumps. Not credible as a plan.
5. **Freeze on the last JS-bearing release.** Directly against
   [[keeping-up-is-the-job]]: a quaude that lags is the failure mode, not the safe option. Only
   defensible as an explicit, dated, written-down stopgap while 1 or 2 is pursued.

**The honest summary: option 1 is the plan and options 3-5 are what "no plan" looks like.**
That is worth knowing NOW, because it means the useful preparation is not engineering — it is
(a) the tripwire, so we learn on day zero, and (b) finding out whether any JS-bearing artifact
exists, which can be answered today, cheaply, while nothing is on fire.

**ARTIFACT SURVEY 2026-08-28 — is there a JS-bearing artifact besides the binary? NO. But the
survey paid for itself twice.** Run because the JSC-bytecode contingency's only credible option
is "get the JS from somewhere else", and that is worth answering while nothing is on fire.

**What upstream publishes.** `@anthropic-ai/claude-code` is a wrapper (`cli-wrapper.cjs`,
`install.cjs`, `bin/claude.exe`, type declarations) whose real payload is a per-platform package
(`@anthropic-ai/claude-code-darwin-arm64` etc.) containing exactly one thing: the binary. No
`cli.js`, no sources. NB this packaging is NOT new — it predates 2.1.238, so it is not one of
the recent structural changes.

**`@anthropic-ai/claude-agent-sdk` (0.3.250 — its trailing number tracks Claude Code's 2.1.250)
ships real unbundled JS**: `sdk.mjs` 1.4MB, `bridge.mjs` 1.4MB, `browser-sdk.js` 1.3MB, and
`extractFromBunfs.js` shipped deliberately verbatim as the `./extract` export. **It is a CLIENT,
not the core**: 55 `spawn` references, and it drives the binary rather than implementing the
agent loop. 1.4MB against the binary's ~32MB of module sources settles it by size alone. So it
does NOT rescue us from bytecode.

**CONCLUSION FOR THE CONTINGENCY: option 1 currently has no answer.** No published artifact
carries the core as JavaScript. That does not make the contingency worse, it makes option 2
(ask upstream for a JS-bearing artifact, BEFORE we need it) the live one, and it is now backed
by a concrete observation: `manifest.json` publishes a source `commit` hash, so the build is
reproducible from a tree they hold.

**Two things worth having ANYWAY, independent of bytecode:**

1. **`manifest.json` is an official integrity source, and it is correct.** It carries
   `version`, `commit`, `buildDate`, and per-platform `{binary, checksum, size}`. VERIFIED: its
   `darwin-arm64` checksum `506d7362a9c625306044879a9d91d8f33bd2eef963681b56be3295db5fe3e34b`
   matches the binary we downloaded, byte for byte.
   **CORRECTION (same day): `clode fetch` ALREADY does this.** `libexec/clode-update.cjs`
   downloads `<releases>/<ver>/manifest.json`, pulls the platform checksum, and calls verifying
   against it mandatory — "upstream's integrity gate", in its own header — provisioning the
   digest tool BEFORE the ~200MB transfer so a toolless host fails instantly. I claimed
   otherwise here by inferring from the survey instead of reading the code. Nothing to build.
2. **`manifest.zst.json` describes a zstd channel: 63.7MB instead of 206MB**, a 3.2x smaller
   download for the same content — and THIS one is a real, unexploited gap: `clode-update.cjs`
   mentions zst exactly zero times. It would pay on slow links and on every CI leg that pulls a
   provider. The cost is a zstd decompressor on the host, which is the host-applet pattern
   again (see `provision('gzip')` in clode-net.cjs for the shape) plus a fallback to the
   plain binary when none is available — so it is additive, not a rewrite.

**Also worth reading properly: `extractFromBunfs.js`.** It is upstream's own supported way to
lift a file out of `$bunfs`, shipped unbundled and Node-importable on purpose. It documents
container behaviour we reverse-engineered, and its existence says upstream treats extracting
from `$bunfs` as a legitimate thing to do — useful context if we ever do ask them for sources.

Unmeasured. A contingency for an upstream change (JSC bytecode) that has not happened; the daily carve-probe would
show it the day it does.

## ★★ P0 — upstream 2.1.248+ CYCLICALLY require()s graph modules; every tjs leg is red (2026-08-28)

**Status: quaude (tjs) BLOCKED. naude (node) is FINE — verified, unpatched.** We released
0.20260827.1 against 2.1.247. CI installs the provider at `latest`, so when 2.1.248 landed
every tjs leg started failing at once, 22 of 38 jobs. npm `latest` is 2.1.250 as of writing.

**The symptom.**
    node-shim: cannot resolve '/$bunfs/root/chunk-wvte6g1r.js' from /quaude

**What actually changed.** 2.1.248 began emitting CJS `require()` of graph modules INSIDE the
graph. Measured on the extracted graphs, same extractor, two versions:

| | 2.1.247 | 2.1.250 |
|---|---|---|
| `require()` of a chunk | **0** | **358** (across 65 modules) |
| dynamic `import()` of a chunk | 1075 | 1095 |
| modules in graph | 1464 | 1814 |
| `@bun-cjs` blocks | 95 / 18 | 665 / 588 |

e.g. `require("/$bunfs/root/chunk-8ry2mchg.js").udsInboxShape`

**Why node survives and tjs does not.** The graph runner's node path installs
`module.registerHooks()`, which intercepts `require` as well as `import`, so a graph
specifier resolves there for free — 2.1.250 runs under node with NO patch (`--version` and
`--help` both fine). The tjs path has no hook: the call sits inside a `@bun-cjs` wrapper whose
`require` is the SHIM's, so it reaches `moduleLoad`, takes the absolute-path branch, and
throws for a module the graph is holding in memory.

**THE CONSTRAINT THAT KILLS THE OBVIOUS FIXES: these requires are CYCLIC.** That is *why*
upstream uses `require` and not `import` — CJS require returns partial exports mid-cycle, and
upstream depends on that.

**Four designs tried and measured, all rejected. Do not re-try these blind:**

1. *One bridge module static-importing every require()d chunk, imported by the entry.*
   Resolves the specifiers and also EAGERLY evaluates 193 chunks upstream loads lazily.
   Measured: node went from `2.1.250 (Claude Code)` exit 0 to **exit 1**, because one of them
   reaches the ws path and exits when `ws` is absent. Eager evaluation is not a neutral way to
   obtain a namespace.
2. *Rewrite the call sites to `__quaudeRequire` / `globalThis.__quaudeRequire` /
   `import.meta.require`.* All three throw inside these chunks under tjs — "not a function",
   "cannot read property '__quaudeRequire' of undefined", "cannot read property 'meta' of
   undefined". The call site is in a CJS wrapper: no `import.meta`, and the bundle's own
   scopes shadow those globals. The `require` in scope is a function PARAMETER from the shim.
3. *Rewrite the call sites to ordinary static imports* (the path the other ~14,800 edges take).
   `planGraph` rejects the graph outright: `import cycle chunk-2yxpncxe -> chunk-ghnc2x4f`.
   This is the experiment that proved the cyclic premise.
4. *Runtime resolver: each require()d module publishes its namespace, shim asks the runner to
   evaluate on demand.* Gets furthest and is where the real wall is. Publishing at the END of
   the body is too late for a cycle; publishing at the TOP (live namespace object, partial
   bindings — the ESM analogue of what CJS gives) gets past resolution and then hits the
   engine itself:
       SyntaxError: circular reference when looking for export
         'AGENT_VIEW_RELAUNCH_ENV_KEY' in module '/$bunfs/root/chunk-rjzfxnpd.js'
   QuickJS will not build a namespace for a module mid-cycle. `tjs.engine` exposes only
   compile/serialize/deserialize/evalBytecode/gc/features/versions — no way to drain pending
   module jobs, and `evalBytecode` on a module whose deps have not run does not run its body
   synchronously. Evaluating the dependency CLOSURE instead is not a smaller hammer: measured
   mean 375 and max 908 modules of 1814, i.e. design 1 wearing a different hat.

**EXPERIMENT 3 (2026-08-28): pre-evaluate the closure. FAILED, and it settles the fork.** The
idea was to evaluate the require()d modules UP FRONT so nothing is evaluated re-entrantly, since
re-entrant evaluation is what SIGSEGVs. Three variants, each measured:

- *Each required module publishes its own namespace* (prepend `import * as self from "<self>"`).
  **93 of 193 modules then failed to evaluate at all**, every one with `circular reference when
  looking for export ...`. A self-import makes export resolution circular. This is the same
  wall probe 1 hit, now quantified: the trick corrupts half the set.
- *Publish from separate one-line modules instead* (`import * as ns from "<spec>"; __CLODE_NS[spec] = ns`),
  which keeps upstream's sources VERBATIM and the export graph acyclic. All 193 publishers
  reported success — **and only 29 namespaces appeared.** `evalBytecode` returned without the
  body having run for 164 of them.
- *Await what evalBytecode returns.* It does return promises (`pending=193 thenable=193`), so
  the deferral is real and visible. **They never settle**: evaluating a publisher triggers
  upstream's own `require()` of another chunk, that require fails, and the failure rejects the
  evaluation. The dependency must be evaluated to answer a require that is needed to evaluate
  the dependency.

**THE ENGINE PROPERTY, stated once so it is not rediscovered a fourth time: module evaluation
here is DEFERRED, and cannot be driven to completion synchronously from inside a require.**
`tjs.engine` exposes compile/serialize/deserialize/evalBytecode/gc/features/versions — nothing
that drains pending module jobs. Every JS-side design founders on this, not on cleverness:
- on-demand evaluation — SIGSEGV (re-entrant `js_evaluate_module`)
- self-published namespaces — circular export resolution, 93/193 dead
- externally-published namespaces — bodies do not run, 29/193 land
- awaiting the evaluation promises — deadlock against upstream's own requires

**VERDICT: the extraction route wins, by elimination and on evidence rather than taste.** Emit
each cyclic require group as ONE module so the cycle never crosses a module boundary; the
engine then never has to answer a require for a module it is mid-way through evaluating. It
costs the verbatim property and a mini-bundler's worth of care (top-level name collisions,
export rewriting, per-module `import.meta`), and those costs are real — but they are ordinary
engineering in our own JS, against an engine change that three experiments say is not small and
lives in the module evaluator every leg depends on.

**Do it narrowly.** Per the shape record, 2.1.250's cyclic shape may not outlive the week —
2.1.243's did not. Merge only the modules that are actually in a cycle WITH a CJS require,
leave the other ~1600 untouched, and keep the merge behind a check so a bundle without cyclic
requires takes exactly the path it takes today.

**PROBE 2 (2026-08-28): can a namespace be built after INSTANTIATE without EVALUATE? YES — and
the engine route still does not close.** This is the probe the previous entry asked for, run.

`JS_EvalFunction`'s module branch does three things at once and consumes its argument:
`js_create_module_function` → `js_link_module` → `js_evaluate_module`. Both linking functions
are static, so separating the ESM phases needs a quickjs.c patch, not just a txiki binding.
Added `JS_InstantiateModule` (create+link, no evaluate, no free) and `JS_EvaluateModuleOnly`
(evaluate an already-linked module, no re-link, no free), exposed as
`tjs.engine.instantiate/evaluateOnly/namespaceOf`.

MEASURED, in order:
- `instantiate()` on a compiled module: **works**.
- `namespaceOf()` after instantiate, module NOT evaluated: **works, returns a real namespace
  object, clean exit 0.** Reading an uninitialised binding throws `x is not initialized` —
  TDZ, which is CORRECT ESM semantics for a cycle. This directly refutes probe 1's reading:
  the earlier crash was calling `namespaceOf` on a NON-instantiated module, not a limit on
  namespaces for unevaluated ones.
- Wired into the graph runner + shim, `require("/$bunfs/root/chunk-*.js")` **stops failing to
  resolve** — the "cannot resolve" error is gone. Upstream then hits
  `TypeError: Cannot convert undefined or null to object` in `Object.entries`, because a
  linked-but-unevaluated namespace hands back uninitialised bindings as undefined.
- So the module must also be EVALUATED on demand. `evalBytecode` there **SIGSEGVs** (its
  module branch re-creates, re-links and FREES a module we still hold — the "refcount should
  be >= 2" comment in quickjs.c is about exactly this). `evaluateOnly`, which avoids all three,
  **also SIGSEGVs**: `js_evaluate_module` is being re-entered while another module is
  mid-evaluation, which is the cyclic case by definition.

**Conclusion. The wall is re-entrant module evaluation, not namespace construction.** Making
that safe is real QuickJS work in the module evaluator — the riskiest part of the engine, and
the part every leg depends on. Two probes have now each shown the engine route to be larger
than it looks from the outside, so treat "it is only a small binding" as a claim already
refuted twice.

**Still-open engine idea, cheaper than fixing re-entrancy:** evaluate the required module's
dependency closure BEFORE the entry runs, so nothing needs evaluating mid-cycle and
`instantiate` + `namespaceOf` alone suffice. Measured closure sizes are mean 375 / max 908 of
1814, so this is eager-ish and has the ws-exit hazard of design 1 — but it is bounded, it is
JS-side, and it needs no evaluator change.

**ENGINE EXPERIMENT RUN 2026-08-28 — `engine.namespaceOf` is NOT the cheap fix.** The reasoning
that motivated it was: `JS_GetModuleNamespace` is a public QuickJS API (`quickjs.h:1191`) that
`qjs.c` itself calls, so exposing it should be a binding onto an existing function — tens of
lines of C — rather than new module semantics. That reasoning was sound and the conclusion was
still wrong. Measured, so nobody re-runs it:

- Added `tjs_namespaceOf` to `src/mod_engine.c` (`JS_ResolveModule` then `JS_GetModuleNamespace`)
  plus the `src/js/core/engine.js` wrapper, as a real patch in `spike/quickjs/patches/`. NB the
  build RESETS the vendor tree and replays the patch list, so editing
  `~/.cache/clode/tjs-vendor/txiki.js` directly is silently discarded — it must be a patch file
  registered in `scripts/build-tjs.cjs`, and `git diff` there needs `a/`+`b/` prefixes or
  `git apply` rejects it.
- Engine rebuilt; `namespaceOf` appears in `Object.keys(tjs.engine)`.
- **After evaluation it works**: `ns after eval: object x=42`.
- **Before evaluation it kills the engine** — no exception, no output, process gone. And even
  the success path exits **134 (SIGABRT)**, so the binding also mismanages a reference.

**Why that matters for the decision.** The whole point was to answer a require for a module that
has NOT run (cyclic, mid-evaluation). A namespace that only exists post-evaluation answers the
easy case we did not have. `JS_ResolveModule` links but does not put the module in a state where
a namespace can be built, so the engine route is NOT a small binding: it needs the instantiate
phase handled properly, cycle semantics thought through, and the refcounting right — in the
module linker, which every leg depends on.

Revised lean: the two options are closer than they looked, and the engine's advantage (small,
general) was mostly imaginary. Before committing to either, the cheap next probe is whether
QuickJS can build a namespace after an explicit INSTANTIATE without evaluate; if it cannot, the
extraction route (emit each cyclic group as one module) becomes the pragmatic answer despite
losing the verbatim property.

**Where that leaves it — the fork is real and needs a decision:**
- **Engine.** Teach the engine to answer a synchronous require of a mid-cycle module (a
  namespace with TDZ bindings rather than a hard error). Matches Bun's semantics; a txiki/
  quickjs patch, and the kind of thing canonical-LE and the atomic shim already precedent.
- **Extraction.** Detect each cyclic require group and emit it as ONE module, so the cycle
  never crosses a module boundary. No engine change; a real change to planning.

**Reproduce (local, ~2 min/iteration, no CI needed):**
    npm i --ignore-scripts @anthropic-ai/claude-code-darwin-arm64@2.1.250   # binary is per-platform now
    node libexec/extract-claude-js.cjs <that>/claude /tmp/run/x.js
    cp -R libexec/bun-shim.cjs libexec/node-shim /tmp/run/
    ./build/tjs/macos-26-arm64/tjs run libexec/node-shim/loader.cjs /tmp/run/x.js --help
`--version` passes on a broken graph — it never reaches these modules. `--help` is the cheap
trigger. NB `build/tjs/tjs` is stale and the shim rightly refuses it; use the per-platform one.

No open claim: the 2.1.248 cyclic-require P0 was absorbed (the SCC merger; UPSTREAM_PIN records 2.1.283 carving,
merging and compiling); kept for the reproduction.

### THE GRAPH IS PER-PLATFORM, AND A DARWIN REPRO IS NOT A LINUX REPRO (2026-08-28)

The merger's first shipped build passed its own smoke against the darwin-arm64 provider and
failed 16 CI legs against the linux-x64 one, **same upstream version**. Bun constant-folds
`process.platform` at build time (see `carve-platform-constant-folding`), so each platform's
binary carves to a DIFFERENT module graph: 2.1.250 is 1777 modules on darwin-arm64 and 1773 on
linux-x64 (2.1.251: 1799 / 1795). Same three SCCs, 7/95/5 — but different collision sets, so a
name that is only a property key on one platform is a colliding top-level binding on the other.

**When a CI leg fails and the local build passes, match the PLATFORM of the provider, not just
the version.** The carve never executes the binary, so a linux provider carves and fuses fine on
a Mac and reproduces the leg exactly. `make-min-provider`'s own "N modules + M text assets" line
is the fingerprint to match against the CI log:

    node -e 'fetch("https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64")...'  # tarball
    node scripts/make-min-provider.cjs <that>/claude /tmp/provider-min-lx
    CLODE_CLAUDE_BIN=/tmp/provider-min-lx CLODE_CACHE=... ./bin/clode build --out /tmp/q

Left open: nothing in CI or the local suite builds against more than one platform's graph, so
this class of divergence is still found by a red leg rather than by us.

Unmeasured. "Nothing builds against more than one platform's graph" was not re-checked against CI.

### (SUPERSEDED by the codeMask memo below) The merge is ~45% slower than Task 3 measured

`propertyNames` adds a second full scan to `codeMask`, which every `maskedReplace` calls: the
95-module group went 14.0s -> 19.5s under node, so expect ~380s -> ~550s under tjs, per leg,
cold. Still inside the 1800s fuse budget on the boxes measured, and unmeasured on the emulated
ones. The three levers are unchanged and are all better than shaving this scan: cache the merge
under `~/.cache/clode` keyed on the provider, do the string work where it is 31x faster, or stop
recomputing `codeMask` from scratch inside every `maskedReplace`.

No open claim: SUPERSEDED by the codeMask memo below.

### CONTEXTUAL KEYWORDS: `of` is not reserved, and neither are the member modifiers (2026-08-28)

Round two of the same class as the property-key bug, one position over. `of` is a CONTEXTUAL
keyword, so a member may legitimately declare a top-level binding named `of` — darwin-arm64
2.1.251 has one doing `import{of}from"<chunk>"` — and when another member of its cyclic group
declares `of` too, the collision rename rewrites the KEYWORD in every for-of header in the merged
module. 2137 of them, and the group stops parsing:

    Error: quaude-fuse: compiling /$bunfs/root/__clode-scc-1.js failed:
      expected 'of' or 'in' in for control expression

`in` cannot do this — it IS reserved — so `of` is the only for-header case. The same hazard sits
one position over in `{ get x(){} }`, `{ async y(){} }`, `class C { static m(){} }` and
`async function f(){}`: all four modify a member/declaration and all four are ordinary
identifiers a member may declare. Fixed positionally (never by excluding the word — a real
binding named `of` still has to rename), and `assertNoRenamedFixedNames` now covers it with a
rule that needs no header parsing: **two identifiers never sit side by side in JS**, except after
`in`/`instanceof`/`of`/`as`/`from`/`extends`.

**Still unguarded, same class, not yet seen in a real graph:** `async x => y` and `async (x) => y`
(genuinely ambiguous with a call to a function named `async`), and `let`/`static` in the handful
of positions where they are not reserved.

Unmeasured. The still-unguarded `async` and `let`/`static` positions have no live instance; a fixture group would
measure them.

### THE PLATFORM CACHE KEY DOES NOT SURVIVE MINIMISATION — d5da54c is a no-op on every CI leg

`providerPlatformOf` reads the container magic, and `scripts/make-min-provider.cjs` emits a
SYNTHETIC container that has none. Measured:

    darwin   REAL darwin-arm64 2.1.250          null   MIN darwin-arm64 2.1.250
    linux    REAL linux-x64 2.1.250             null   MIN linux-x64 2.1.250

Every leg that builds goes through `stage-provider.mjs`, which minimises unconditionally — so the
platform half of the new cache key is `null` for exactly the providers CI builds from, and a
linux carve and a darwin carve of the same version still share a key there. The keychain P0 is
fixed only for un-minimised providers. The fix belongs in `make-min-provider.cjs` (carry the
source container's platform forward, or record it beside the output and have
`providerPlatformOf` read it) — not in the cache key, which is right.

Measured: `grep -n providerPlatformOf scripts/make-min-provider.cjs`: the tool now carries the source container's
platform into the minimised one and exits 1 (SELF-CHECK FAILED) if `providerPlatformOf` reads them differently (lines
213-222). CORRECTED: "d5da54c is a no-op on every CI leg" no longer holds as written; that a CI leg's minimised
provider keys by platform was not driven here (2026-11-18).

### THE MERGE IS NOW FASTER THAN BEFORE ANY OF THIS — the lever was memoising codeMask

`maskedReplace` recomputed `codeMask(src)` from scratch on every call, and `mergeGroup` routes
~20 passes per member through it. Measured on the real 99-module group: **5124 codeMask calls,
1115MB scanned, 3955 of them (77%) handed the same text as the previous call** — a pass whose
regex matches nothing returns an equal string. A one-entry memo took the group from 28.0s to
5.9s under node. For scale, the same group took 14.0s before the property-key work and 19.5s
after it, so the merge is now ~2.5x faster than the code that shipped before any of this.
The remaining levers are unchanged: cache the merge under `~/.cache/clode` keyed on the provider,
and do the string work where it is 31x faster than tjs.

No open claim: a dated measurement (5124 codeMask calls; 28.0 s to 5.9 s); the remaining levers are named, not
claimed.

## IN-FLIGHT HANDOFF (2026-07-31) — what's being juggled

Driver = the at-desk release-readiness plan (`docs/superpowers/plans/2026-07-28-at-desk-release-readiness.md`).

1. **Cosmo APE leg (Task 4b) — CLOSEST TO SHIPPABLE.** ✅ MCP-ws sha-1/endian bug fixed
   (`patches/libwebsockets-cosmo.patch`, wired into build-tjs.cjs); ✅ FULL agentic fidelity suite
   GREEN on the cosmo APE at parity with native (mcp-ws, tools 5/5, node-shim-agentic, workflow,
   subagent-diff) via the now-APE-aware harness; ✅ interactive + tty fixes landed earlier. REMAINING
   before ship: (a) a clean-from-scratch `build-tjs.cjs --target cosmo` + `agentic-mcp-ws` green in CI
   (gold-standard; the committed patch is byte-identical to the verified scratch build); (b) the
   multi-OS CI fan-out (run the SAME `.com` on Linux/mac/Windows/BSD runners); (c) flip the `cosmo`
   leg `publish:true` in `scripts/tjs-legs.mjs` + ship UNSIGNED with a documented Gatekeeper/quarantine
   note (decided: ships as `clode-<ver>-cosmo.com`). See memory `cosmo-libc-additive-leg`.

2. **Tiger / darwin-ppc agentic-turn deadlock — FIX IMPLEMENTED, arm64-PROVEN, ppc pending (2026-07-31).**
   The poll(2) event backend for old Darwin is IN (`fixupLibuvPollBackendOldDarwin`, knob
   `CLODE_TJS_DARWIN_POLL=1` → cmake `CLODE_DARWIN_POLL`, leg field `darwin-poll:true` on
   darwin-ppc + darwin-x86). It swaps `kqueue.c`→`posix-poll.c` + `no-fsevents.c` and drops
   `UV_HAVE_KQUEUE`, which also moves child-exit to SIGCHLD and async wakeups to pipes — so
   sockets, pipes, child exit, DNS/threadpool wakeups and signals ALL leave kqueue in one
   change. TTYs keep the proven select()-thread path. Accepted loss: `uv_fs_event`→ENOSYS
   (the shim's fs.watch is already a non-firing stub, and cosmo ships this way). PHASE 1
   GREEN on arm64: a poll-backend engine passes the full agentic gate (11/11, no skipped
   oracles) + the node-shim suite (166 pass/0 fail). Spec:
   `docs/superpowers/specs/2026-07-31-old-darwin-poll-backend-design.md`.
   **PHASE 2/3 ON REAL TIGER HARDWARE (2026-07-31): the kqueue deadlock is GONE; a SECOND,
   DISTINCT live-API stall remains.** With a hand-cross-built ppc poll engine (Mach-O ppc,
   `uv__kqueue_init` absent) cross-fused into a quaude and run on the Tiger VM against the
   deterministic mock: `-p` turn **exit 0, "Paris", first byte 337ms** (was: parked in
   `kevent` forever, mock received NOTHING); **Bash `outcome=ok`**; **Write actually wrote**
   `NEEDLE-TIGER-WRITE` to disk; Read closed its two-turn loop; the **TUI renders** (welcome
   box, animated spinner, theme picker, syntax-highlighted diff) **and accepts keystrokes**
   (advanced theme -> API-key -> OAuth screens). The bare poll engine also does **real
   HTTPS/TLS**: `fetch(api.anthropic.com/api/hello)` -> 200 in 275ms. So sockets, pipes,
   child-exit, async wakeups, signals, tty input and TLS all work under `poll(2)` on Darwin 8.
   **STILL RED — the fused quaude against the REAL api.anthropic.com stalls** during
   "Starting background startup prefetches", BEFORE any `/api/hello`. Signature: main thread
   parked in `poll`, all 4 threadpool workers idle in `uv_cond_wait`, **zero external
   sockets**, no child processes — i.e. awaiting something that never posts, the same CLASS
   as the original bug at a LATER phase. Reproduced with the real HOME *and* with a clean
   HOME holding only `.credentials.json`, so it is NOT plugin/session state. NOT a
   regression (the original bug hung the live path too, and hung the mock path, which is now
   fixed) — but it is what stands between Tiger and daily-drive fidelity. NEXT: instrument
   the prefetch path (the shim's `CLODE_SHIM_TRACE=1` fetch wrapper is baked into the fused
   loader, no re-fuse needed) to find which await never resolves.
   ALSO PENDING: the `darwin-ppc` CI leg has never built with `darwin-poll:true` — the
   engine proven here is a hand cross-build, so nothing shipped carries the fix yet.

   **THE RESIDUAL STALL IS ISOLATED (2026-07-31, REPEATABLE MATRIX, n=2 per row).** It is NOT
   the event loop, NOT DNS, NOT TLS, NOT the keychain. Harness: `/tmp/matrix.sh` on the Tiger
   VM — each row a fresh HOME, 420s hard limit, records exit code + elapsed + whether
   `API REQUEST` appears (so a fast wrong-reason exit can't pass as a round-trip):
     A mock via IP  (http://10.0.2.2:8790)        PASS x2  40-50s  "Paris"
     B mock via HOSTNAME (10.0.2.2.nip.io:8790)   PASS x2  40-50s  "Paris"   <- DNS exonerated
     C real api.anthropic.com + INVALID key       PASS x2  50s     "Invalid API key" <- TLS exonerated
     F real api + NO key, NO creds file           PASS x2  50s     "Not logged in"
     D real api + creds file, no key              HANG x2  >420s   apiReq=0
     E real api + creds file + invalid key        HANG x2  >420s   apiReq=0
   => **the mere PRESENCE of `~/.claude/.credentials.json` is necessary and sufficient**;
   both key states pass without it, both hang with it, and the hang is BEFORE any API request.
   RULED OUT with evidence: DNS (row B; plus NXDOMAIN/bogus hosts reject in ~343ms on the
   engine); TLS to the real endpoint (row C reaches a real API request); async-DNS UDP sockets
   (idle resolver sockets, not pending queries); `probeInternalNetworkAccess` (it is literally
   `async function vzm(){return null}`); the keychain/GUI-modal theory (the shim's `security`
   probe runs at lines 1-3 of 219, fails over -X to -p, concludes unusable, falls back to its
   file store — no modal, no SecurityAgent, no hung child, and the run continues past it).
   ALSO NOTE the `[timer]` trace is NOT trustworthy for "timers stopped": loader.cjs traces
   setTimeout creation+fire but NOT clearTimeout and NOT interval ticks, so "N scheduled /
   M fired" says nothing about pending timers. The libuv handle dump (new: CLODE_SHIM_HANDLE_DUMP=1
   + SIGUSR2, commit ab4f783) shows ACTIVE timers and 3 active io watchers at the hang.
   NEXT: the shim's `http`/`https` modules have NO tracing, so any request not made through
   `globalThis.fetch` has been invisible (the `[fetch]` trace saw exactly ONE request all run:
   `/api/hello` -> 200). The bundle carries a full token-refresh path (`refresh_token` x32,
   `oauth/token` x9) that only engages when credentials exist. Add a `[http]` trace to the
   shim's http/https modules, re-fuse, and re-run row E — that names the request that never
   settles.
   **DONE, NEGATIVE (2026-07-31, cc2ac10):** with the `[http]` trace live on a re-fused ppc
   quaude, row E still hangs (>450s) and logs **ZERO `[http]` lines** — the bundle never calls
   `http.request`/`https.request` here. One `[fetch]` for the whole run (`/api/hello` -> 200).
   So the hang involves NO http request of any kind, and the (separately notable) discovery that
   `http.request` was never implemented in the shim is NOT this bug. Building that tracer
   required implementing a minimal fetch-backed `http.request` client (cc2ac10, 193 lines in
   http.cjs) — UNREVIEWED and UNRELATED to this bug; decide whether to keep, review, or revert.
   STILL UNEXPLAINED: with a creds file present the process waits, before any API request, with
   no socket, no child, no busy worker, and no http/fetch in flight; the handle dump shows 3
   active timers and 3 active io watchers (one pipe, two UDP resolver sockets). Candidate next
   probes: (a) instrument the fs/crypto surface the credential path touches; (b) check whether
   the two UDP watchers hold a REAL outstanding query at the hang (the bare engine resolves and
   rejects correctly under LIGHT load — that needs re-testing under the fused runtime's load);
   (c) diff row C's debug log (passes, no creds) against row E's (hangs, creds) line by line
   from `attribution header` onward — the first divergent bundle step names the code path.
   **(c) DONE — the divergence is named.** Row C (passes): `attribution header` -> Fast mode x2 ->
   `Remote settings: Retry 1/5 after 541ms` -> `dispatching to firstParty` -> `API REQUEST`.
   Row E (hangs): `attribution header` -> Fast mode x2 -> `Remote settings: Loading promise timed
   out, resolving anyway` -> `Git remote URL: null` -> `No git remote URL found` -> SILENCE. So on
   the credentialed path the remote-settings load TIMES OUT (its timer fires — "resolving anyway"),
   then git-remote detection runs, and its CALLER never continues.
   **HANG RE-VERIFIED ON AN IDLE BOX (2026-07-31):** >420s, apiReq=0, same last line, with `ps`
   confirming ZERO other quaude processes. This matters because the original matrix ran while
   ELEVEN stale quaude processes were alive on the 1-CPU VM (see the process-hygiene note below),
   which could have explained the hangs as starvation. It does not — the hang is real.
   **PROCESS HYGIENE (cost real credibility today):** `pkill -9 -f` silently does nothing on
   Darwin 8, AND naive `for p in $(ps|grep|awk); do kill -9 $p; done` loops were ALSO failing
   silently — 11 orphans from six separate test rounds were still running hours later. ALWAYS
   re-check the survivor count after killing, and treat any timing measurement taken without that
   check as suspect.
   Original diagnosis below (still the WHY):

   **(root cause, unchanged)** The PPC
   quaude boots + authenticates + full startup + (bare) HTTPS/TLS, but an agentic turn deadlocks: **Darwin 8
   kqueue drops socket/pipe/SIGCHLD/async event delivery under the fused runtime's fd load** (ktrace-confirmed).
   Fix = a poll()/select() event-loop backend for old Darwin (NOT per-mechanism `osx_select` patches — see
   the kqueue-usage audit) = the same paleo-POSIX backend roadmapped for cosmo/retro. Needs a PPC engine
   rebuild to test. The VM's DNS was separately broken and is now FIXED. Full detail + audit in memory
   `tiger-ppc-agentic-turn-deadlock`. (Task 3's double-Ctrl-C wedge is a SEPARATE, already-TRIAGED
   node-faithful non-bug.)

3. **Windows fidelity differential (Task 1) — user-gated on an SSH-able Windows box.** Windows `.exe`
   asset naming already FIXED (`f061843`). Remaining: build both targets on Windows, run the
   mock-anthropic differential, triage divergences (shim gaps vs deliberate).

4. **Release-atomic naming ship (Task 4) — PARTIAL.** Done: Windows `.exe` + cosmo `.com` asset names
   (`f061843`, `3898be0`). Pending: CI bash-mirror of `canonical-name.cjs` + tripwire + the no-`v` pin in
   an atomic release commit. See memory `canonical-artifact-names`.

5. **Release cut (Task 5) — endgame, user-driven.** Bump surface = `VERSION` + `package.json` +
   `package-lock.json` ×2 ONLY (date versioning, `date-versioning-next-release`); notes from `CHANGELOG.md`
   via `--notes-file`; watch the full matrix (all tjs legs + win SEA + darwin universal + the cosmo `.com`)
   green. RESOLVED and off the list: NetBSD/arm64 fullscreen crash (doesn't repro on main); Tiger
   double-Ctrl-C wedge (node-faithful).

Unmeasured. A 2026-07-31 handoff; its items have since moved on (several are recorded as RESOLVED in it). Not
re-audited here.

## Cosmo APE fidelity gaps — posix-poll fd-event delivery (2026-07-29)

Full fidelity run of a FRESH cosmo quaude (fused from the committed Phase-E leg) on the dev host
surfaced two real cosmo-only divergences (native tjs passes both). Cosmo's args-driven/`-p` agentic
path is SOLID (8/9 offline agentic rows pass; real-creds `-p` returns a live "PONG"; TLS/spawn/fs/render
all fine) — the gaps are input/socket-event-delivery:

1. **TTY (interactive) stdin reads never fire — ROOT-CAUSED + FIXED (2026-07-29).** ✅ Cosmo quaude
   is now interactively driveable on macOS (trust prompt advances to the main prompt; `ttyread3.js`
   RED→GREEN: keystroke read len=1 b0=65; end-to-end fused quaude.com verified). **REAL fix (tiny):**
   in `deps/libuv/src/unix/tty.c` `uv_tty_init`, SKIP the tty reopen under `__COSMOPOLITAN__` — force
   `r = -1` so libuv's existing "reopen failed → use the original fd" fallback kicks in. Why: cosmo's
   `ttyname_r(0)` returns the generic `/dev/tty` alias, and reopening it yields a fd that `poll()`
   immediately POLLNVALs (busy-spin, 1.8M polls, keystrokes never delivered). The ORIGINAL tty fd
   `poll()`s correctly in raw mode (proven by a standalone cosmo C test: `poll` on raw fd0 → POLLIN;
   `select` does NOT work, so osx_select was the WRONG approach and is abandoned). After the fix,
   strace shows ttyname_r=0, POLLNVAL=0, and the keystroke reads. **The multi-hour red herring:**
   cosmoar's incremental archive NEVER replaced `tty.c.o` inside `libuv.a` — every rebuild compiled a
   fresh object but LINKED the stale archive, so runtime always ran old code (nm on the object said
   "fixed", disasm of the final elf said "still reopens"). FIX FOR THE BUILD LOOP: force-clean
   `deps/libuv/libuv.a` (+ `.aarch64/libuv.a`) before `gmake tjs-cli`, or do a clean build — never
   trust the incremental archive under cosmocc. PRODUCTIZED ✅: reopen-skip landed in
   `patches/libuv-cosmo.patch` (commit b4f7b41, applies clean to pristine); a from-scratch `build-tjs`
   cosmo run (pristine vendor reset → committed patch, NO osx_select cruft) built a working engine and
   the clean engine passes the TTY read (`TTY-READ len=1`, strace ttyname_r=0/POLLNVAL=0). INTERACTIVE FIDELITY VERIFIED ✅
   (2026-07-29, manual PTY differential): F6 render (welcome box + prompt paint clean, no corruption),
   D6 resize (reflows narrower, no stale frame), and **G2 live-creds turn (real API streamed "Paris"
   in the interactive TUI)** all PASS on cosmo — the rows that were blocked by this bug. Driven via the
   /bin/sh trampoline in tmux (the "human differential oracle") because the automated node-pty harness
   can't drive the cosmo APE: node `execve` returns ENOEXEC on the MZ APE (the shell only runs it via
   its ENOEXEC→/bin/sh fallback, and `assimilate -m` does NOT produce a real arm64 Mach-O — it warns and
   leaves an APE). AUTOMATED HARNESS NOW APE-AWARE ✅ (2026-07-29,
   72bdcc5): `test/e2e-pty.cjs` gained `apeCmd()` (detects MZ magic → wraps `/bin/sh -c '"$@"' sh <ape> …`);
   `capture()` applies it centrally and the `version()` checks in interactive-render/-resize/-live-turn use
   it. Cosmo APE subjects now gate automatically: **F6 render 2/2, D6 resize 2/2, G2 live-turn (real creds)
   2/2, I1 update-notify 3/3.** Non-APE subjects unchanged (native-tjs F6 still 2/2). RUN RECIPE: build-based
   rows want `CLODE_TJS=<cosmo APE engine>` (e.g. a from-`build-tjs` cosmo `tjs`) + `CLODE_LIVE_RENDER=1`
   (+`CLODE_LIVE_ONLINE=1` for G2); update-notify wants `CLODE_QUAUDE=<a fused cosmo quaude.com>`. F3
   stale-frames still skips — unrelated env precondition (needs a logged-in `/doctor`), not cosmo-specific.
   (Superseded osx_select notes below.)

   ~~TTY (interactive) stdin reads never fire — ROOT-CAUSED (macOS-host-specific).~~ The interactive
   TUI can't be driven (trust prompt won't advance on any key). Engine-level differential nails it:
   bare cosmo `tjs` reads a **PIPE** stdin fine (`READ len=6`, identical to native) but a **TTY**
   keystroke times out (`setRawMode` succeeds, `uv_read_start` on the tty never fires) — native reads
   it. Cause: libuv's macOS tty workaround `uv__stream_osx_select` (a per-tty `select()` thread feeding
   a socketpair the main loop can watch; `deps/libuv/src/unix/stream.c:145-405`, chosen at
   `tty.c:219`) is ALL `#if defined(__APPLE__)`. macOS's kqueue/poll can't reliably watch tty fds —
   that's WHY the workaround exists (there's even a CLODE Tiger fixup at stream.c:315 forcing select
   for ttys). **Cosmo doesn't define `__APPLE__`**, so it isn't compiled → cosmo reads ttys via generic
   `poll()`, which on a macOS host doesn't deliver tty read events. **macOS-HOST-SPECIFIC**: cosmo on
   Linux/BSD uses poll on ttys (works there), so cosmo interactive likely works off-mac. FIX = port the
   osx_select select()-thread path to `__COSMOPOLITAN__` (force it for ttys, skip the kqueue probe like
   the Tiger fixup). Multi-site `#if __APPLE__ → || __COSMOPOLITAN__` patch + cross-host care; feasible
   via fast incremental rebuild (cosmo build tree persists). RED test: the `ttyread3.js` engine-level
   tty differential (cosmo TIMEOUT vs native READ).
   ROOT CAUSE PROVEN (2026-07-29) via cosmo `--strace`: `ppoll({...,{9,POLLIN,[POLLNVAL]}},...)→1` on
   EVERY poll — **cosmo's poll()/ppoll() returns POLLNVAL for the macOS tty fd** (the classic macOS
   "ttys/char-devices aren't pollable via poll()" limitation — the exact reason libuv uses kqueue+select
   on Apple). So the poll-based io loop never sees the tty readable → keystrokes never delivered. strace
   also shows the tty reopen `openat("/dev/tty",O_RDWR|O_NOCTTY)→9 ENOTTY` and `socketpair`=0, so the
   osx_select select()-thread (the CORRECT fix — select() DOES work on macOS ttys) never engaged.
   TOOLING (reusable, KEY): cosmo APEs support `--strace` (syscalls+returns) and `--ftrace` (function
   calls), symbolized via the `tjs.com.dbg`/`tjs.*.elf` sidecars next to the engine. This is THE way to
   debug the cosmo APE — C `fprintf`/`write(2)`/`open()`-probes all produce NO output (tjs redirects fd2;
   probe writes vanish), so DON'T instrument with prints; use --strace/--ftrace. `__COSMOPOLITAN__` IS a
   predefined macro (`cosmocc -dM -E`), confirmed effective (a `#error` inside the tty.c cosmo `#if`
   fired). Fast incremental rebuild: rm the target .o + `gmake tjs-cli` in the persisted build tree.
   REMAINING FIX WORK: make the osx_select select()-thread actually ENGAGE for the cosmo tty —
   `uv__stream_try_select` isn't wiring up the socketpair/thread (fd 9 is polled directly, POLLNVAL).
   Likely the `/dev/tty` reopen→ENOTTY makes the reopened fd's `isatty` gate fail (my cosmo branch bails
   `if(!isatty(*fd)) return 0`), OR skip the reopen under cosmo. Also verify select() works on the fd
   that poll POLLNVALs (it should on macOS — that's osx_select's premise). WIP osx_select port
   (compiles, doesn't yet engage) lives in the scratchpad cosmo-vendor working copy; repo untouched.

   FIX ATTEMPT 1 (2026-07-29, INCONCLUSIVE — observability wall): ported the osx_select select()-thread
   path to `__COSMOPOLITAN__` (guards in stream.c/tty.c/internal.h + `select` field via
   `UV_STREAM_PRIVATE_PLATFORM_FIELDS` in cosmo.h + kqueue-probe bypass since cosmo's sys/event.h is a
   stub). COMPILES + links (fast incremental: edit `$SP/cosmo-vendor` libuv → `gmake tjs-cli` in
   `$SP/cosmo-out/build`, cosmocc on PATH). Read STILL times out, and I could NOT verify why: stdin is
   `type=tty`/`isTerminal=true`, yet NO C probe fires — not fprintf(stderr), not write(2), not even an
   absolute-path open()+write at a GUARANTEED-hit point (`uv_guess_handle`). JS console.error + tjs
   writeFileSync reach disk; ALL C-level output vanishes on the stripped mac cosmo APE. So EITHER tjs's
   stdin bypasses `uv_tty_init` (osx_select port = wrong layer) OR C observability is broken on the mac
   APE. NEXT: use real tooling (lldb on a debug-symbol cosmo build, or a NON-APE mac cosmo-libuv build) —
   blind file-probes don't work here; a Linux cosmo build won't reproduce (mac-host-only bug). Repo is
   UNTOUCHED (all WIP in the ephemeral scratchpad working copy).
2. **MCP-over-WebSocket client never connects — FIXED (2026-07-30).** ✅ Cosmo `new WebSocket()` now
   connects (WS-OPEN against a local node ws echo server). ROOT CAUSE: libwebsockets' bundled
   `lib/misc/sha-1.c` gates byte-swapping on `BYTE_ORDER`/`LITTLE_ENDIAN`/`BIG_ENDIAN`; cosmo defines
   those as aliases to `__BYTE_ORDER`/`__LITTLE_ENDIAN`/`__BIG_ENDIAN` which it never defines → in `#if`
   arithmetic all read 0, so BOTH `==LITTLE_ENDIAN` and `==BIG_ENDIAN` are true (0==0) → sha-1.c compiles
   an inconsistent LE+BE byte mix → every lws SHA-1 is wrong → the ws client's `Sec-WebSocket-Accept`
   (=`base64(SHA1(key+GUID))`) check fails on every valid 101 (`HS: Accept hash wrong`). HTTPS was fine
   because TLS uses mbedtls SHA, not lws's builtin. FIX: **patches/libwebsockets-cosmo.patch** (new;
   applied `git -C deps/libwebsockets apply` in build-tjs.cjs `applyCosmoPatches`) re-derives the macros
   from the compiler's `__BYTE_ORDER__`/`__ORDER_*_ENDIAN__` builtins, gated on `__COSMOPOLITAN__`
   (behavior-neutral for other legs). Verified: applies clean to pristine lws; scratch rebuild → accept
   hashes match → WS-OPEN. FOLLOW-UP: a full clean `build-tjs.cjs --target cosmo` end-to-end + the
   `agentic-mcp-ws.test.cjs` row green on a fresh cosmo quaude (high-confidence; the productized patch is
   byte-identical to the verified scratch edit).

Cosmo's args-driven/`-p` agentic path is SOLID (8/9 offline rows; real-creds `-p` returns live PONG;
TLS/spawn/fs/render fine) — these gaps bound cosmo to non-interactive/agentic on macOS. Additive
soft-fail leg, so NOT a leg blocker. See memory `cosmo-libc-additive-leg`.

**FULL AGENTIC FIDELITY SUITE GREEN ON COSMO (2026-07-30).** With both fixes (tty + ws) on a clean
rebuilt engine, the entire `node --test` agentic fidelity suite passes on the cosmo APE at parity with
native tjs: agentic-mcp-ws (connect+handshake+tool-call over ws), agentic-tools 5/5 (Write/Grep/
multi-turn/--continue/PreToolUse-hook), node-shim-agentic 2/2 (Bash inline stdout, Edit/FileHandle.chmod),
agentic-workflow-complete 1/1, agentic-subagent-diff 1/1 (Task dispatch identical node-vs-cosmo-quaude).
The harness is now APE-aware end-to-end (node-shim-helper `engineSpawn`/`isApeFile`), so `CLODE_TJS=<cosmo
.com> node --test test/fidelity/agentic-*.test.cjs test/node-shim-agentic.test.cjs` is the standing gate.
No cosmo-specific divergences remain on the agentic surface.

Unmeasured. Cosmo fidelity needs a cosmo quaude (`CLODE_TJS=<cosmo .com>`); not built here.

## TRIAGED — Tiger/PPC double-Ctrl-C "wedge" is FAITHFUL, not a bug (2026-07-29)

Filed here so it is NOT re-chased. On slow-DNS boxes (Tiger/PPC VM), the TUI's double-Ctrl-C
appears to hang but actually exits cleanly (RC=0) after a ~65s teardown. Cause: `tjs.exit`→
`mod_os.c:38 exit()`→ C atexit → libuv `uv__threadpool_cleanup`→`pthread_join` blocks on a pending
`getaddrinfo` worker whose DNS lookup takes ~65s on that box. **Plain Node hangs identically** in a
dev-host differential (dispatch a blocking libuv threadpool op, then `process.exit` → both Node and
quaude wait for the join) — so it's libuv-inherent, shared with real Claude Code. The pending lookup
is bundle-driven (api.anthropic.com warmup + status.claude.com + Datadog, captured from naude). A
`_exit()` speedup was REJECTED (would diverge from Node; violates the fidelity doctrine). Mitigation
for slow-network boxes: `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (drops the status/telemetry
resolves; api.anthropic.com stays). Maintainer decision (2026-07-29): accept faithful + document;
removed from release blockers. Full method + repro in memory `tiger-ctrlc-teardown-threadpool-join`.

No open claim: TRIAGED 2026-07-29 as faithful (plain Node hangs identically); kept so it is not re-chased.

## Arch / artifact-name rationalization — release-atomic remainder (2026-07-27)

The canonical-name refactor SHIPPED (single `scripts/canonical-name.cjs` source of truth;
download name == `--list-targets` tag == fetched engine; pin drops the `v`; the build-leg
bash asset name now comes from the canonical-name CLI). What's LEFT is release-coupled:
- **Shipping the pin-format change is release-atomic** — an old clode's baked pin
  (`v26.6.0-…`) vs a new manifest (`26.6.0-…`) mismatches → obtainEngine refuses. Land it
  WITH a release, not before. See the at-desk release-readiness plan (Task 4).
- CI **engine-upload names** must be the canonical `tjs-<os>-<arch>-<pin>` a fetching clode
  expects (verify on the release pass).
- Optional leg-token rename (plan path B) — internal-token uniformity, bigger blast radius;
  follow-up only.

Unmeasured. Release-coupled items (the pin-format change, the optional leg-token rename); the next release pass would
measure them.

## Spec sweep 2026-08-01 — the threads that had a spec but no backlog entry

Swept `docs/superpowers/` from 145 files to 16 by verifying each cluster against the
tree (windows/SEA/bats/hermetic/universal-binaries/phases and ~25 single workstreams all
shipped; deleted). The survivors are genuinely unfinished. These had NO backlog entry at
all, which is how they went quiet — recorded here so the remaining specs are the only
place work hides, not the last place anyone looks:

- **Target-matched assembly — PAUSED BY DECISION, not forgotten.** `providerFor` by-OS
  shipped; template-by-arch fixed (21127a5). Held per the 2026-07-19 call that cross-build
  waits on trusted daily-drive fidelity plus a durable naude-vs-quaude gate. Un-pause
  condition is the fidelity tier ledger above, so these two are coupled.
  Spec: `2026-07-19-target-matched-assembly-design.md`.
- **Universal cross-build Layer 1 — engine production, deferred half.** Layer 2 (clode
  cross-fuses from prebuilt engines) shipped and now range-fetches its slice. Layer 1 —
  one clang/zig + pinned sysroots replacing the per-target toolchain zoo, plus the target
  descriptor and `build-tjs.cjs --target Y` — is untouched. Depends on build-working-dir
  isolation (already tracked above).
  Spec: `2026-07-25-universal-cross-build-compiler-free-quaude-design.md`.
- **Feature parity #2 image (sharp/libvips) and #3 TypeScript (Bun.Transpiler).** Both
  DRAFT since 2026-07-15, both unimplemented, both sequenced after the runtime-retirement
  decision in the user's original order (SQLite ✓ → image → TypeScript → MCP computer-use).
  Neither is reachable from any current test, so quaude silently lacks them.
  Plans: `2026-07-15-image-sharp-spec.md`, `2026-07-15-typescript-transpiler-spec.md`.
- **Comparative performance fixtures.** A hermetic benchmark harness running the SAME
  bundle under quaude/naude/claude against fixtures, so QuickJS interpreter-tax shows up
  as wall-clock/RSS ratios instead of guesses. Directly serves the Tiger perf work
  ([[tiger-ppc-quaude-perf]]: sys-time is the tractable lever, and we are guessing today).
  Plan: `2026-07-24-comparative-performance-fixtures.md`.

Three more were closed out on 2026-08-02 by checking the tree rather than the spec, and
their plans deleted — recorded here so nobody re-derives them:

- **Retire the host-Node runtime (tjs-primary) — ACHIEVED.** clode ships as tjs binaries
  for 22 OSes and carries no Node ever; the pinned Node is fetched on demand only for a
  naude. Proven and CI-gated by `test/clode-native.test.cjs` "acceptance 4: the native
  builder BUILDS A NAUDE (fetch node + assemble + PONG), node absent from PATH". The
  older "clode-native builds quaude only / `--naude` refuses" note was stale.
- **quaude daily-driver hardening — ABSORBED into RECIPE.** BUG1 (0-byte `~/.claude.json`)
  is row A1, a `→` row citing a live test; BUG4 (in-TUI update unhooked) shipped as
  notify-only; BUG2 and BUG3 are the open probes E4 (`detached` / login opener) and F3
  (stale frames). Nothing was lost by deleting the plan.
- **At-desk release readiness — SPENT.** Tasks 4/4b/5 shipped (canonical naming, the cosmo
  leg, two releases). Task 3 was TRIAGED as node-faithful. Task 2 (NetBSD/arm64 fullscreen)
  is recorded above as not reproducing on main. Task 1 (Windows fidelity differential) is
  the only live remainder and already sits in the IN-FLIGHT HANDOFF.

Unmeasured. A 2026-08-01 sweep of docs/superpowers/; its survivors were not re-swept here.

## Engine-recipe identity — the two deferred halves (2026-08-22)

`scripts/engine-recipe.mjs` (the sha256 of the engine-source set) and
`scripts/templates-drift.mjs` (published-templates-vs-this-tree, its own ci.yml job)
shipped. Two deliberate follow-ups, in this order:

- **Stamp `recipe` into the published manifest — OPEN, and the cheap one.** Today
  `templates-drift.mjs` derives the PUBLISHED recipe by computing it at the release
  TAG (`git show <tag>:<path>`). That is sound — the engines in a release were built
  from that tag's tree by definition — but it is inference, and it needs full history
  in the checkout. Have `scripts/build-templates-manifest.mjs` write
  `recipe: <sha256>` into the manifest; `templates-drift.mjs` ALREADY prefers that
  field when present (`derivedFrom: manifest.recipe`), so this is one line plus a
  test, and it turns an inference into an assertion. It also makes the answer
  available to a `clode` that has no git checkout at all.
- **A recipe marker inside the engine binary — OPEN, and it needs care.** The
  strongest version of this check is a `tjs` that can state the recipe it was built
  from, so `obtainEngine` could refuse a stale engine at fetch time instead of CI
  catching it a push later. The marker must be injected as a build-time `-D`
  (build-tjs.cjs → cmake), NOT written into a patch: the recipe hashes
  `spike/quickjs/patches/*.patch`, so a patch containing the recipe is a fixed-point
  problem. Note also that this would make the pin gate meaningfully strict for the
  first time — an old clode meeting a new pack must still fail *readably*, not
  cryptically.

Also unresolved: the ci.yml job is RED on main until the next release cut, by
design (14 engine-source commits sit between v0.20260801.2 and main, none of which
the tjsPin gate can see). It is actionable red with exactly one remedy — republish
the pack — but it IS ambient red while it lasts, which is the thing
[[silently-gated-tests-hide-p0s]] warns about. If it is still red weeks from now,
that is the signal to cut the release, not to soften the job.

Unmeasured. Whether the published manifest carries `recipe` was not re-checked; the latest templates manifest would
answer it.

## Release follow-ups 2 + 3 — the unbuilt half of the 2026-07-27 spec

Spec `docs/superpowers/specs/2026-07-27-release-followups-design.md` carries five
follow-ups. Audited 2026-08-01 against the tree, not against memory:

- **FU1 one canonical version source — DONE** (`test/version-single-source.test.cjs`
  asserts VERSION == package.json == package-lock ×2 + a matching CHANGELOG section).
- **FU4 naming consistency — DONE** (`scripts/canonical-name.cjs`, b63233b). Remainder
  is the release-atomic pin work in the section above.
- **FU5 one range-fetchable templates blob — DONE** (6bd9088). Two assets
  (`templates-<pin>` + `.json`), Range-fetch a slice or `CLODE_TEMPLATES_BLOB` for
  fully-offline cross-build. Verified 206 through the real GitHub→CDN redirect.
- **FU2 fold the darwin legs into the one matrix — OPEN.** `release.yml` still runs
  `leg (only: notdarwin)` + `darwin-slices (only: darwin)`. The spec's keep/remove split
  stands: KEEP the universal `lipo`, Mach-O ad-hoc signing, and osxcross (real Apple
  constraints); REMOVE the `only:` bifurcation and the bespoke `pack: true` flag. Cousin
  to the `ciOnly` release-vs-ci discrepancy that already bit us.
- **FU3 gate BE correctness on the real netbsd-sparc guest — OPEN.** `be-oracle` is
  still `continue-on-error` against s390x under qemu-**user**, excluding five I/O test
  files, while `netbsd-sparc` already boots a REAL full-system guest and only runs a
  PONG smoke. Blocker named in the spec: the oracle diffs tjs against LIVE host node,
  which qemu-user permits in-process and a full-system guest does not — so it needs a
  goldenized oracle (record expectations from host node, replay in the guest) before the
  gate can move. Doing this retires a known-flaky non-gating signal, which is squarely
  [[ci-job-is-to-tell-the-truth]].

Unmeasured. FU2/FU3 status was audited 2026-08-01; not re-audited here.

## tjs must be BUILT + REQUIRED by the suite, not skipped (2026-07-25)

On netbsd11-arm64, 200 of 240 suite skips are "no tjs binary (CLODE_TJS or
build/tjs/…)". tjs builds on EVERY target platform (the whole cross-build matrix
— a solved problem), so skipping on its absence is the same silent-coverage-loss
anti-pattern as the old node-pty skip (now fixed: node-pty is built + required,
7d1763f). The suite should ensure tjs is built (like the PTY harness) and tests
should REQUIRE it, converting ~200 skips into runs. Wire a build-or-require step into
test/run.mjs (mirror the node-pty harness path) and drop skipUnlessTjs's silent-skip in
favor of a loud requirement. User framing (2026-07-25): "Isn't tjs known to build on every
platform we target?" — yes; don't skip on a buildable artifact's absence. (Unblocked now
that the build-dir isolation lands.)

Unmeasured. A netbsd11-arm64 skip count (200 of 240 for "no tjs binary"); a suite run on the NetBSD VM would
re-measure it.

## NetBSD 64-bit time_t: write-side utimes truncation in the pkgsrc host node (2026-07-25)

`fs.utimesSync(f, new Date('2076-...'))` under the pkgsrc host node writes a mtime
of 1940 — a signed-32-bit time_t wrap (2076 ≈ 2^32 s). Disambiguated: the OS `stat`
(and `ls`) read back the SAME 1940, so libuv WROTE the truncated value; the kernel
stored it faithfully (not a read bug). NetBSD/arm64 has had 64-bit time_t forever;
this is the NetBSD symbol-versioning trap — 64-bit time is exposed via renamed libc
symbols (`__utimes50`/`__stat50`/…), and a binary built without the correct NetBSD libc
headers links the OLD 32-bit `utimes`. So the pkgsrc node 24 (or its bundled libuv) was
compiled to call 32-bit `utimes`, not `__utimes50` — an upstream pkgsrc/node BUILD defect,
not clode code. THE ONE WE OWN: clode's tjs build vendors libuv (spike/quickjs/vendor/
txiki.js/deps/libuv); it MUST compile with NetBSD 64-bit-time_t symbols or quaude will
truncate timestamps the same way. Verify (and patch the tjs build if needed) once the
native tjs build is unblocked. Report the pkgsrc node build bug upstream.

Unmeasured. Needs the NetBSD VM: `fs.utimesSync` with a post-2038 date under the pkgsrc node, and under a NetBSD
quaude.

## Native tjs on NetBSD needs CLODE_TJS_WASM=off (WAMR uses Linux mremap) (2026-07-25)

Building native tjs on netbsd11-arm64 fails in WAMR: `deps/wamr/core/shared/platform/
common/posix/posix_memmap.c` uses Linux-only `mremap(..., MREMAP_MAYMOVE)` (NetBSD has
no such mremap). Same class as the documented MAP_32BIT breakage on s390x/ppc64le/
riscv64. STOPGAP for green: build with `CLODE_TJS_WASM=off` (build-tjs.cjs supports it —
drops WASM/WAMR; "nothing shipped imports it", bun:ffi is a throw-on-use stub). TODO: decide
whether NetBSD (and other non-Linux BSDs) should ship WASM at all; if yes, patch WAMR's
posix_memmap.c with a non-Linux mremap fallback (munmap+mmap or guard the MREMAP path) and
upstream it. For now WASM-off is the shipping posture on platforms where WAMR won't build —
record it in the per-target build config, not as an ad-hoc env flag a human must remember.

Unmeasured. Needs a native tjs build on the NetBSD VM with WASM on.

## canonical-LE: the regexp wall is REAL, MEASURED, and BENIGN — now gated (2026-08-23)

**The question ("can we compare bytecode from LE and BE being identical or not?") is
answerable, the tool already exists, it is wired into NOTHING, and when run it FAILS.**

`spike/quickjs/bc-le-oracle.mjs` serializes a fixed corpus under a given tjs and prints
one sha256 per item. Its own header states the contract: *"On BE hosts the hashes are
EXPECTED to equal the LE baseline after the patch — that is the point."* Nothing in
`.github/` or `scripts/` ever invokes it.

Measured: `grep -rn bc-le-gate .github`: release.yml (line 137) runs scripts/bc-le-gate.mjs over the s390x and x64
musl engines; `grep -c differs test/fixtures/bc-le-baseline.json`: 3. CORRECTED: the LE/BE comparison is no longer
"wired into NOTHING", it gates a release (not a push). A BE engine was not run here (2026-11-18).

### Measurement

Both engines from the SAME release run (30730368429, v0.20260801.2) so build date and
patch stack are identical. BE run under `qemu-s390x-static` 7.2.22 in a
`node:24-bookworm` container on ultimate-hat's docker.

| corpus item | length | LE x86-64 | LE darwin-arm64 | BE s390x |
|---|---|---|---|---|
| `libexec/node-shim/loader.cjs` | 26467 | `d6a7026f…` | `d6a7026f…` | **`2295d1a0…`** |
| `build/bundle/clode-main.bundle.cjs` | 119816 | `3c538d33…` | `3c538d33…` | **`ae428b69…`** |
| `stress(inline)` | 524 | `a37cca5a…` | `a37cca5a…` | `a37cca5a…` ✓ |

Controls, all clean: source bytes byte-identical on both sides; LE deterministic across
runs; BE deterministic across runs; two different LE architectures and two different
build dates agree EXACTLY, which rules out an engine-version confound.

Byte-level: `stress` has zero differing bytes. The two real files first differ at
**offset 1** — a 4-byte value (`b3da1d09` vs `2d7abcfc`; NOT a byte-swap of each other,
so a value computed differently rather than merely stored differently) — then re-sync,
with 2826/26467 (10.7%) and 2034/119816 (1.7%) bytes differing overall.

So canonical-LE holds for the synthetic stress corpus (wide strings, doubles, bigints,
atoms, branchy labels) and FAILS on real CommonJS files. Whatever differs is present in
those and absent from the stress source.

No open claim: a dated measurement (release 30730368429, LE vs BE hashes), resolved by the entry below.

### RESOLVED: it is regexp literals, and the read path is fine

Probed construct by construct on both engines. Ints, doubles, wide strings, typed
arrays and functions-with-control-flow are all BYTE-IDENTICAL LE vs BE. Only a regexp
literal diverges. That is the wall already recorded in [[canonical-le-bytecode]] as
"regexp-literal wall (OP_regexp recompile)" — libregexp's compiled program is stored in
host order.

And the direction that matters is FINE, measured end to end: a regexp compiled and
serialized on LE, then deserialized and EXECUTED on the BE engine, matches correctly
(`REGEX-OK`, with the LE run as control). The header divergence at offset 1 is just
`bc_put_u32(s, 0) // checksum` (quickjs.c:38521) reflecting the differing payload — an
effect, not a cause.

**So my first framing of this entry was too strong.** "canonical-LE is INCOMPLETE" reads
as a defect; the accurate statement is that regexp bytecode is emitted in host order and
re-derived on load, which is a known and benign asymmetry. The 2826 differing bytes in
loader.cjs are regexp programs (note the 35 runs of exactly 42 bytes, and that 709 of 770
runs are non-ASCII).

No open claim: RESOLVED, the divergence is regexp literals and the read path is fine.

### What this does and does not mean

**It is the WRITE side.** Our pipeline serializes bytecode on the BUILD host (LE in
practice) and the target engine READS it. A BE engine reading LE bytecode is the
property quaude actually depends on today, and this measurement does not test it — the
s390x leg's level-2 self-load does, and passes.

It matters for: a quaude BUILT ON a BE host (the level-2.5 path, currently
"NOT achieved" under qemu-user), reproducibility of artifacts across build hosts, and
the plain truth of the canonical-LE claim — which is load-bearing in
[[canonical-le-bytecode]] and was the justification for the sparc/s390x work.

No open claim: what the measurement above does and does not mean; the open consequence is the gate in the next entry.

### Why this is the BE gate we should have

`be-oracle` replays shim tests on a BE engine, has never caught a big-endian bug in 30
runs, and its one endianness assertion is `assert.ok(x === 'LE' || x === 'BE')`. THIS
compares the actual artifact for the actual property, in ~10 seconds, with no provider,
no exclude list, and no libc mismatch. Wiring `bc-le-oracle.mjs` into the s390x leg —
LE baseline committed, BE run in-leg, diff — would be a real gate. It is currently red,
which is the strongest argument for having it.

Measured: `grep -rn bc-le-gate .github`: the gate exists (scripts/bc-le-gate.mjs) and runs in release.yml, not on
push; see the correction in the entry above (2026-11-18).

### Reproduce

    gh run download 30730368429 -n tjs-linux-s390x-musl -D be
    gh run download 30730368429 -n tjs-linux-x64-musl   -D le
    # ship repo skeleton (spike/quickjs/bc-le-oracle.mjs + corpus files) + both engines
    ssh ultimate-hat 'zsh -lc "docker ..."'   # see [[ultimate-hat-build-host]]
    apt-get install -y qemu-user-static
    node spike/quickjs/bc-le-oracle.mjs ./tjs-le     # baseline
    node spike/quickjs/bc-le-oracle.mjs ./tjs-be     # wrapper: qemu-s390x-static ./tjs-s390x "$@"

Next step is to narrow WHICH field diverges — dump hex both sides (a `BC_DUMP` variant
of the oracle) and walk the quickjs writer from offset 1.

No open claim: a reproduction recipe.

## /heapdump is broken on BOTH targets — and the API-surface gate cannot see it (2026-08-23)

Found by INSTRUMENTING and driving real flows, not by reading the bundle — the
method this repo's doctrine demands, and it earned its keep: ten flows driven
(`--version`, `-p`, an agentic Bash turn, a six-tool Bash→Grep→Glob→Read→Edit→Write
chain, TUI boot under a real PTY, a slash command with YAML frontmatter,
`--output-format stream-json`, `/heapdump`), under both the naude and quaude models.

`/heapdump` is a shipped, non-hidden slash command (`supportsNonInteractive:!0`).
It fails on both targets, and WORSE on ours:

- **naude (node):** `Failed to create heap dump: The "data" argument must be of type
  string or an instance of Buffer... Received an instance of HeapSnapshotStream`.
  The bundle does `writeFileSync(e, Bun.generateHeapSnapshot("v8","arraybuffer"), …)`;
  `libexec/bun-shim.cjs:942` returns `v8.getHeapSnapshot()`, a Readable, not an
  ArrayBuffer. CORRECTED (observability Task 2, 2026-11-18): bun-shim now writes the snapshot
  with `v8.writeHeapSnapshot()` and returns an ArrayBuffer for the "arraybuffer" shape, and a
  naude built from b4eb2f5 STILL fails, one step later: `Failed to create heap dump: The "data"
  argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received an
  instance of ArrayBuffer` (node's writeFileSync takes no bare ArrayBuffer; native Bun's does).
  Native 2.1.283 writes the .heapsnapshot and the diagnostics file.
- **quaude (tjs):** fails EARLIER and NAMELESSLY — `Failed to create heap dump: not a
  function` — never reaching `Bun.generateHeapSnapshot` at all. Probed directly: under
  the shim, `v8` exports only `getHeapSnapshot`; `v8.getHeapStatistics` and
  `getHeapSpaceStatistics` are undefined, as are `process.resourceUsage`,
  `process._getActiveHandles` and `_getActiveRequests`. `captureMemoryDiagnostics`
  calls `getHeapStatistics()` on its second line. (Nameless quickjs TypeErrors are a
  known trap — see [[shim-filehandle-chmod-gap]].)

**Why no gate caught it.** `test/node-shim-api-surface-gate.test.cjs` asks whether the
Bun surface is PRESENT. `Bun.generateHeapSnapshot` is present, so the gate calls it
implemented and always will. The defect is in the node APIs underneath, which is the
BEHAVIOURAL axis — `scripts/apicheck.mjs` territory ([[clode-api-surface-gate]]), not
this gate's. Presence gates cannot see wrong answers; that is the whole reason the
behavioural axis exists, and this is a concrete row for it.

**Adjacent findings from the same investigation, not yet acted on:**

1. **`bun:*` interception is require-only.** `libexec/bun-shim.cjs` hooks `Module._load`,
   so nothing it declares in `PROVIDES` survives an `import()`. Measured:
   `require('bun:ffi')` OK / `import('bun:ffi')` REJECTED
   (`ERR_UNSUPPORTED_ESM_URL_SCHEME`), same for `bun:sqlite`. Costs nothing today; one
   upstream `require("bun:ffi")` → `await import("bun:ffi")` and interception silently
   stops working.
2. **`bun:sqlite` is stale in `PROVIDES`** — it no longer appears in 2.1.241 at all.
3. **The gate measures the shim in the WRONG ENVIRONMENT.** `probeShim`
   (`inspect-claude-bundle.cjs:350ff`) spawns `node -e` and calls `require.resolve`
   with no `NODE_PATH` at `deps/claude/node_modules`, so it reports the world as if the
   ext-dep closure did not exist. Consequence: it lists `Bun.semver`, `stringWidth`,
   `stripANSI`, `wrapAnsi` and `YAML` as "stubbed — throws when used" when driving
   proves all five are REACHED AND WORKING on every flow, and lists `ws`/`node-fetch`
   under "MISSING → SILENT TUI HANG risk" when both are in `deps/claude/package.json`.
   A gate that overstates risk on exactly the surfaces that matter trains people to
   discount it.

**Worth banking from the same run:** `Bun.isStandaloneExecutable: false` is
load-bearing, not a cosmetic honesty fix. The bundle gates its `argv0`-based
`Bun.spawn` ripgrep probe on it; because our shim answers false, quaude and naude take
the `child_process` path instead. Anyone "fixing" it to `true` would silently reroute
rg through a Bun API we do not implement.

Measured: `-p /heapdump` with a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned
mock): "Failed to create heap dump: not a function"; with a naude built from b4eb2f5 (darwin-arm64, 2.1.283): the
ArrayBuffer error in the correction above; native 2.1.283 writes ~/Desktop/<id>.heapsnapshot and <id>-diagnostics.json
(2026-11-18).

Measured: under the node-shim on the tjs engine, `v8.getHeapStatistics`, `process.resourceUsage` and
`process._getActiveHandles` are undefined (2026-11-18).

Unmeasured. The adjacent findings (bun:* interception require-only, probeShim's environment) were not re-driven;
`import("bun:ffi")` under quaude would measure the first.

## FIXED 2026-12-07 — Piped-stdin prompts never arrive under quaude (found 2026-11-18, sandbox round 3)

FIXED: the node-shim's non-terminal process.stdin was a Readable that never read fd 0 (no byte, no 'end'), and its
own setEncoding/resume/pause were no-ops that bypassed the base stream. It now reads tjs.stdin once someone asks for
data (a 'data' listener, async iteration, resume()), ends at EOF, and closes after 'end' for a pipe (not for a file),
as node does; a process that never reads stdin is not held by it. The terminal stream also reports readableEnded at
EOF. As a class: every model harness gave the bundle stdin /dev/null (async) or an empty pipe (sync), so a stdin
that delivered nothing was never seen. test/node-shim-stdin-piped.test.cjs holds each way the bundle reads stdin
(getInputPrompt's setEncoding + 'data' + 3 s race; stream-json's async iteration; raw Buffers over 300 KiB) from a
pipe, an empty pipe, /dev/null and a file to host node's answer, and the never-read rows to node's exit;
test/node-shim-roundtrip.test.cjs drives `-p` with a piped prompt and with an argument plus an empty piped stdin
against the mock (test/oracle-models.cjs dispatchAsync takes `input`). Both rows red on the old shim.
Measured: those files, darwin-arm64, the 2.1.337 carve (2026-12-07). Left: DIFF-ISATTY-DEVNULL (a /dev/null fd 0
still takes the terminal stream, which now reads it to the same 'end').

WAS:

`echo 'say hi' | quaude -p` (and the same with options before `-p`) exits with Claude Code's own `no stdin data
received in 3s` where native reads the piped prompt and runs the turn (measured on macOS arm64 with the 2.1.283
carve and a canned mock; native answered, quaude made no request). A prompt given as an argument works, but
CORRECTED (observability Task 2, 2026-11-18): not when stdin is ALSO a pipe. `quaude -p hello` with a piped stdin
still waits out the 3 s timer and prints `Warning: no stdin data received in 3s, proceeding without it` before the
turn (native: no warning, answers at once); a `/dev/null` stdin is spared (a terminal was not tried).
naude reads a piped prompt as native does, so the gap is quaude's own (node-shim or bootstrap). The
sandbox round-3 live rows use `-- <prompt>` for that reason. Not investigated: the likely suspects are the
node-shim's process.stdin readiness for a pipe (the bundle waits for 'readable'/'data' with a 3s timer) and the
bootstrap's stdin handling. A gate should drive a piped prompt end to end once it is fixed.

Measured: `'say hi' | quaude -p` with a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME,
canned mock): exit 1, "no stdin data received in 3s", 0 requests; native: 1 request, answered; a naude built from
b4eb2f5 (darwin-arm64, 2.1.283): 1 request, answered; `quaude -p hello` with a piped stdin: the 3 s warning, then 1
request; with a /dev/null stdin: no warning (2026-11-18).

## FIXED 2026-11-19 — quaude on Windows never reused its private guard directory, nor removed the fresh ones

WAS: libexec/quaude-bootstrap.mjs `privateGuardDir` reused `<tmp>/clode-guard-<uid>` only when lstat showed it ours and
closed to others. On Windows libuv reports uid -1, `st_uid = 0` and a synthesized 0o666 mode, so the check could never
pass: every session given a user `--settings` (always 'merge' delivery there) made a fresh %TEMP%\clode-guard-XXXXXX
that nothing removed, and the seven-day prune only looked inside the directory in use, so the merged copy of the user's
settings was never removed (the guard entry's (c)). naude made a fresh mkdtemp directory per run and removed it.

FIXED (controller ruling, option (a), one implementation everywhere): quaude and naude both use `<clode cache>/guard`
(libexec/update-guard.cjs guardDirPath, resolved as libexec/clode-paths.cjs clodeCacheDir resolves the cache, so it is
under the user's home on every platform). It is made 0700 and reused. The merged settings are content-addressed and
pruned after a week on every use (guardSettingsToPrune). guardDirRefusal judges lstat facts. Everywhere, a symlink or
junction is refused. Where the platform reports an owner (POSIX), the directory must be ours and 0700, and its parent
ours or root's and not writable by every user. A refusal makes quaude and naude refuse to start (fail closed), never
fall back. naude no longer removes the directory at exit, because another session may be using it. A BEHAVIOUR CHANGE
for naude: the merged copy of the user's settings it used to delete when the run ended now stays in that directory
for up to seven days (pruned on the next use after that), as quaude's always has.

Measured: test/update-guard-dir.test.cjs (quaude's block extracted from the bootstrap, on a fake tjs over the real
filesystem: two sessions give one directory; the week-old settings are pruned; a hostile parent and a symlinked guard
are refused, with no fallback; Windows-shaped facts are accepted) and test/naude-entry.test.cjs (the same three rows for
naude), both also under the forced-win32 pass (2026-11-19).

CORRECTED after windows-latest ran it (CI 44572930594): "where the platform reports an owner" was decided by the uid
(uid >= 0), and the Windows-shaped rows synthesized uid -1. Real Windows node reports st_uid 0 and a synthesized
0o40666, and a test passing uid 0 there was refused as "open to other users (mode 666)". Ordinary starts did not
refuse (naude's process.getuid is absent and tjs userInfo gives -1, so both took the Windows path), but only by that
accident. guardDirRefusal now takes the PLATFORM (process.platform in naude; the bootstrap's resolved platform in
quaude): win32 judges only the type; elsewhere an unknown uid is refused rather than waved through. The fixtures use
the real Windows facts, and the hostile-parent rows are POSIX-only by name. Measured: test/update-guard-dir.test.cjs and
test/naude-entry.test.cjs real-Windows-facts rows, on this host and forced-win32 (2026-11-19).

REVIEW of that fix (af7b803), two more. (1) quaude's guard step took its platform from tjsPlatform with no signal, which
is 'linux' on every host, so a real Windows quaude would have refused to start. main() now resolves { platform, sep }
ONCE with hostPlatform (navigator.userAgentData.platform via target-env.cjs's mapPlatform) and hands it to the target
env, the rg check and the guard directory; the separator there was '/' on Windows by the same lie. (2) quaude read its
uid from tjs.system.userInfo, which THROWS for a uid with no passwd entry (docker -u 1234, OpenShift). The uid is now the
owner of a probe directory made in the guard directory (the effective uid); no probe, refused. Measured:
test/update-guard-dir.test.cjs (main's path on a "Windows" userAgent starts; userInfo throws; the guard refuses a
no-signal platform) and test/naude-entry.test.cjs (process.platform flipped, uninjected), plus a real tjs run of the
bootstrap's blocks on darwin (2026-11-19). Unmeasured on a real Windows tjs.

Unmeasured. On real Windows: that the profile ACL keeps `%USERPROFILE%\.cache\clode\guard` private (an icacls row on
windows-latest would measure it), and a real quaude session there reusing one directory. And an OPEN QUESTION, not
yet decided: on Windows clodeCacheDir is `%USERPROFILE%\.cache\clode` (os.homedir), and in a roaming profile
%USERPROFILE% roams (copied to the server at logoff) while `%LOCALAPPDATA%` (AppData\Local) does not. So the guard
directory, with the merged settings copy, and the rest of the clode cache may travel with the profile. Whether
clodeCacheDir should use %LOCALAPPDATA% on Windows is a question for clodeCacheDir itself, not for the guard alone:
one cache resolution everywhere.

## OPEN 2026-11-19 — 38 test files are outside the forced-win32 pass as AUDIT_PENDING (shrink-only debt)

test/forced-win32.cjs leaves out any file whose require-closure spawns. These 38 are platform-sensitive, and their own
test-side code spawns nothing, so they are out only because a production module they require spawns. Since f762894 a
file cannot leave the pass silently: each of these is listed by name in PRODUCTION_SPAWN_EXCLUDED. Each one's reason
is the shared AUDIT_PENDING, recorded on 2026-11-19 and frozen as AUDIT_PENDING_BASELINE, with a ceiling of 38 that
only falls. A new exclusion must state its own reason; test/forced-win32.test.cjs makes a 39th AUDIT_PENDING red.

THE AUDIT THAT CLEARS ONE: read the file's tests and find every spawn they reach through the production module.
- If every one is injected (a spawn, exec or runner seam the test supplies), add
  `// forced-win32: spawn-injected: <which seams>` to the file. It then runs under forcing, and the preload's spawn
  trap makes the declaration binding.
- If some spawn is real, give the file its own specific reason in PRODUCTION_SPAWN_EXCLUDED.

Either way, delete the name from AUDIT_PENDING_BASELINE and lower AUDIT_PENDING_CEILING. Then run
`node test/forced-win32.cjs --run <file>` on a POSIX host; any red it shows is a Windows-only failure in waiting.

Unmeasured. None of the remaining 32 has been audited (2026-11-27: test/clode-hosttools.test.cjs and
test/fidelity/applet-config.test.cjs left the list: their closure no longer spawns, so they run under forcing, with
their three real-Windows-filesystem rows skipped there by name; ceiling 36. Later 2026-11-27: test/clode-net,
clode-rcodesign, clode-templates and templates-blob-pack left it the same way, when unpacking moved in process and
their closure stopped reaching a host tool; ceiling 32):
- test/bench-measure.test.cjs
- test/build-gates/build-runner-gates.test.cjs
- test/build-gates/carve-probe-gates.test.cjs
- test/build-gates/render-build-graph-gates.test.cjs
- test/build-graph-ci.test.cjs
- test/build-graph-render.test.cjs
- test/bunffi.test.cjs
- test/cell-profile-diff.test.cjs
- test/clode-build-args.test.cjs
- test/clode-build-smoke-home.test.cjs
- test/clode-build-spinner.test.cjs
- test/clode-current.test.cjs
- test/clode-manifest-fetch.test.cjs
- test/clode-paths.test.cjs
- test/clode-target-build.test.cjs
- test/clode-watch.test.cjs
- test/env-verdicts.test.cjs
- test/extract-autoupdater.test.cjs
- test/extract-cache-key.test.cjs
- test/graph-require-rewrite.test.cjs
- test/host-provision.test.cjs
- test/native-oracle.test.cjs
- test/node-shim-buffer-lite.test.cjs
- test/paint-probe.test.cjs
- test/platform-tag.test.cjs
- test/provider-platform.test.cjs
- test/rg-stream.test.cjs
- test/sea-sign.test.cjs
- test/text-probe.test.cjs
- test/tls-cacert-pem.test.cjs
- test/ucd.test.cjs
- test/undici.test.cjs

## Untracked-until-now findings from 2026-08-23/24 (three of them)

These lived only in commit messages. Git preserves that; nobody browses it when
deciding what to do next, which is how they went missing from planning. Recorded
here so the next session can see them.

No open claim: an introduction; its three findings are the entries below.

### 1. `net.createServer` is a named throwing stub — UDS peer messaging is off under quaude

**AND SANDBOXED BASH NEVER RUNS UNDER QUAUDE; IT FAILED OPEN UNTIL 8b088ef, AND NOW FAILS CLOSED (measured
2026-10-05, grep-native Task 11 and its fix round 2, macOS arm64 and Linux x64).** With `{"sandbox":{"enabled":true}}`
(user, project or local settings) and three Bash calls each writing a file inside and outside the working directory:
native runs them sandboxed (inside written, outside refused: `Operation not permitted` on macOS, `Read-only file
system` under bwrap on Linux). quaude's sandbox fails to initialize (the debug log says only `Failed to initialize
sandbox: not a function`; the sandbox's network proxies are servers the bundle makes with `createServer`, e.g.
`__.createServer(); y.listen(0,"127.0.0.1")`, the SOCKS server's `t3.createServer(...)`, so this gap is the likely
cause, unconfirmed). Corrected (this entry first said every Bash call then errored): the first call answered
`Sandbox is enabled but failed to initialize: not a function. Sandboxing is disabled for the rest of this session`,
the bundle set sandboxDisabledThisSession, and calls 2 and 3 RAN UNSANDBOXED, writing outside the working
directory. Before grep-native Task 10b on Linux it failed open earlier: the dependency check missed rg, and the
bundle's optional branch runs commands unsandboxed with a warning. FIXED to fail CLOSED (8b088ef, user ruling
2026-10-05; the named divergence is stated at the injection in libexec/quaude-bootstrap.mjs): quaude hands the
bundle sandbox.failIfUnavailable, so with the sandbox enabled every Bash call is refused (`Sandbox is required but
failed to initialize: not a function. Restart to retry.`), and where bubblewrap/socat are missing quaude refuses at
startup (`sandbox required but unavailable ... sandbox.failIfUnavailable is set`; native starts unsandboxed with a
warning there). test/fidelity/agentic-sandbox-fail-closed.test.cjs holds it. Left: (1) real sandbox support
(after the release); (2) "Restart to retry" will not help under quaude; (3) NAUDE does not sandbox either: under
Node the sandbox initializes, but wrapWithSandbox refuses every sandboxed call (`Shell '/bin/bash' not found in
PATH`, measured on macOS): it fails closed by that gap, not open. CORRECTED (observability Task 2, 2026-11-18;
this said "likely cause ... unmeasured"): bun-shim's `Bun.which('/bin/bash')` answers null where native's Bun
answers "/bin/bash" (measured: the shim under node, native through its preload oracle), so the absolute-path
lookup is a real divergence; that it is the whole cause of the refusal is still inferred.

**Round 3 (2026-11-18, grep-native sandbox round 3).** Four corrections, each measured:
- The user's own `--settings` (`X`, `=X`, file or inline JSON) was DISCARDED whole under quaude and naude: the bundle
  keeps the last `--settings`, and the guard's came last. So a sandbox enabled there failed OPEN (all three calls
  ran, writing outside the working directory), and its env, hooks and permissions never applied. FIXED (88aacca) by
  merging quaude's keys into the user's value; that merge had its own fail-open (fix round 1, I-1): a user file that
  parses but fails Claude Code's settings schema (`{"permissions":5}`) is dropped WHOLE by the bundle, silently, as
  native drops it, and quaude's keys went with it: with the sandbox enabled in user settings the optional branch
  then ran calls 2 and 3 UNSANDBOXED, and a model-issued `claude update` was not stopped (measured). FIXED in fix
  round 1: beside a user `--settings`, quaude no longer touches it (it reaches the bundle unchanged, native's
  behaviour, errors and drops included); sandbox.failIfUnavailable rides `--managed-settings` (the policy tier a
  parent process hands in; the bundle keeps only restrictive values from it, this one among them, above every
  --settings) and the update guard a session plugin, `--plugin-dir` (managed settings carry no hooks). Without a
  user `--settings`, quaude's own is inline JSON: nothing on disk. Where it must write (the plugin; the fallback
  below) it writes into a private directory, `<tmp>/clode-guard-<uid>`, 0700, used only when it is a real
  directory owned by the user and closed to others, else a fresh mkdtemp one. FIX ROUND 2 (controller ruling): where
  a managed-policy source may exist (a managed-settings document or drop-in, a macOS managed-preferences profile, a
  cached remote-settings.json; ALWAYS on Windows, whose policy is in the registry, and under WSL, which inherits it),
  quaude merges its keys into the user's `--settings` AND adds the layers, belt and braces; a user's own
  `--managed-settings` object gets failIfUnavailable merged in (the bundle keeps one, the last; Mzo keeps only
  restrictive values from it), one that is not a JSON object is left as native leaves it (ignored) and the merge
  carries the key. LEFT: (a) THE ONE RESIDUAL: a managed-settings document or profile in first-wins mode shuts the
  parent's managed settings out, so with the sandbox enabled AND a schema-invalid user `--settings` file (which the
  bundle drops whole, merge and all), failIfUnavailable reaches the bundle by no layer: calls after the first run
  UNSANDBOXED (the update guard survives, in the plugin). Closing it needs the bundle's schema. (b) Admin policy that
  sets disableSideloadFlags refuses `--plugin-dir` at startup: quaude given a user `--settings` there refuses to start
  where native starts (fails closed; accepted by ruling, in CHANGELOG). (c) The merged file is a copy of the user's
  settings (possibly secrets) in the private directory, removed after seven days (tjs.exit runs no exit handlers).
  (d) The plugin is visible as a session plugin, `clode-update-guard`. (e) CORRECTED in fix round 3: WSL's "policy
  may exist" drives DELIVERY only (merge plus layers). It no longer feeds the sandbox decision, which had made every
  WSL2 quaude without bubblewrap/socat refuse to start where native warns and runs (breaking D2). The sandbox decision
  reads EVIDENCE: a visible policy source (/etc/claude-code managed-settings and drop-ins, a cached
  remote-settings.json, and under WSL the Windows-side `/mnt/c/Program Files/ClaudeCode/managed-settings.json` and
  `managed-settings.d` it inherits), or a user `--managed-settings` that itself sets sandbox.bwrapPath/socatPath (any
  other `--managed-settings` is no longer evidence). Residual: bwrapPath/socatPath set ONLY in the registry
  (HKLM\SOFTWARE\Policies\ClaudeCode, which the bundle reads under WSL through reg.exe) is not seen: quaude does not
  run reg.exe at every start, so there the bundle's own check decides and native's warning prints where native, given
  that path, would sandbox (the residual is open, not closed: calls run unsandboxed).
- The guard took an option's value for a subcommand (`--add-dir config ...`): fixed by the bundle's own option
  table (c13f6b8), gated against the carve (guard-option-table-gate).
- WHERE NATIVE WOULD NOT SANDBOX, quaude now does as native does (USER ruling D2): every quaude built from the linux
  carve (provider platform linux: Linux, and NetBSD, Haiku and the other legs built from it, none of which has
  bubblewrap) where bubblewrap or socat is not on PATH, and WSL1, gets native's `Sandbox disabled ... Commands will run WITHOUT sandboxing` and every call runs
  unsandboxed; before, quaude refused to start there. Measured in a Linux container (node:24.21.0-bookworm,
  x86_64) with the 2.1.283 linux carve: native and the new quaude print the same warning and run; with bubblewrap
  and socat installed every call is refused. LEFT: (a) sandbox.bwrapPath/socatPath, which only managed policy sets:
  quaude cannot read every policy source, so where one might exist (a managed-settings file or directory under
  /etc/claude-code, a cached remote-settings.json, the WSL-inherited Windows-side file, or a `--managed-settings`
  that sets the paths: fix round 3) it keeps failIfUnavailable even with the deps off PATH, refusing to start where
  native, given no such path, would warn and run; the registry-only case is (e) above. (b) WINDOWS, fix round 3:
  native sandboxes there only behind a gate (Eb -> sX: env CLAUDE_CODE_NANKEEN_KESTREL by the bundle's truthy rule,
  or the server gate tengu_nankeen_kestrel, default off). quaude follows it: failIfUnavailable only when the env is
  truthy or the gate is cached on in the bundle's global config (cachedGrowthBookFeatures in `.config.json` or
  `.claude.json`, read read-only); otherwise native's warning, and it runs. Residuals: a gate the server turns on
  for this session before it is cached (or turned off while the cache still says on), CLAUDE_INTERNAL_FC_OVERRIDES,
  and GrowthBook disabled (the bundle may then ignore its cache): quaude reads only the cache. Unit rows only; no
  Windows box measured.
- The refusal now names the gap (USER ruling M1): node-shim's `net.createServer` is an honest THROWING stub,
  `quaude does not support the sandbox yet: net.createServer`, so every refused call reads `Sandbox is required but
  failed to initialize: quaude does not support the sandbox yet: net.createServer. Restart to retry.` The same text
  now appears in the uds-messaging startup log below, which is not about the sandbox. The gap stays TRACKED, though
  it left shim-surface's golden map (the warning below): test/node-shim-net.test.cjs pins the throw and
  test/bun-shim-ant-gap.test.cjs pins that nothing listens.
- An explicit user `sandbox.failIfUnavailable:false` stays OVERRIDDEN (USER ruling D1), from settings files and from
  `--settings` alike; the fail-closed test has a row for each.

Every quaude startup logs `[ERROR] [uds-messaging] Failed to create server: TypeError:
not a function`. That is `net.createServer`: `libexec/node-shim/modules/net.cjs` exports
`isIP, isIPv4, isIPv6, BlockList, Socket, Server, Stream, connect, createConnection` —
no `createServer`. Reproduced under the local engine; byte-identical message. Nameless
TypeError = an ABSENT function, the signature this repo keeps paying for
([[shim-filehandle-chmod-gap]]).

Bundle side (2.1.241): `o = Aos.createServer({allowHalfOpen:!0}, a => {…})`, caught and
logged, then it bails. Full chain a real implementation needs, in order:
`createServer({allowHalfOpen}, listener)` → `server.on('error')` →
`server.listen(<unix socket path>, cb)` → `server.unref()` → per-connection `Socket`
with `.on('close')` → `fs.promises.chmod(sockPath, 0o600)`.

**The walled stub landed anyway, by USER ruling (M1, 2026-11-18), and did what this paragraph
warned:** `layer2Gaps` decides by `prop in shim.surface` (collect.cjs:88), so `net.createServer` left
`test/shim-surface/golden.json`'s missing list (its notes record why). It is still tracked, by
test/node-shim-net.test.cjs (the throw, by name) and test/bun-shim-ant-gap.test.cjs (nothing listens), but the
inventory no longer counts it: the wall-aware inventory (see the /heapdump entry) is what would count it again.

Measured: test/fidelity/agentic-sandbox-fail-closed.test.cjs with CLODE_QUAUDE at a quaude built from b4eb2f5,
darwin-arm64: fail-closed and user --settings rows pass, the D2 row skips by name ("native would sandbox here");
test/node-shim-net.test.cjs and test/bun-shim-ant-gap.test.cjs pass (2026-11-18).

Measured: `--debug` log of a `-p` turn with a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway
HOME, canned mock): `[uds-messaging] Failed to create server: Error: quaude does not support the sandbox yet:
net.createServer` (2026-11-18).

Measured: a naude built from b4eb2f5 (darwin-arm64, 2.1.283), sandbox enabled in user settings, two Bash calls each
writing inside and outside the working directory: both refused `Shell '/bin/bash' not found in PATH`, nothing written
(2026-11-18).

Unmeasured. The Linux (bwrap/socat, D2) rows, WSL and Windows: the linux-x64-pty CI job runs the Linux rows; WSL and
Windows need those hosts.

### 2. Does MCP-over-SSE actually work on Windows? STILL UNKNOWN

Not to be confused with the 2026-08-06 `/[object Object]` SSE entry, which is fixed. The
Windows legs failed at the SSE probe, and d8a4f75 established that was NOT SSE: the
quaude never launched (0.2s elapsed vs the 45s timeout on legs that really run it;
extensionless `--out` + host node, which lacks
`UV_PROCESS_WINDOWS_FILE_PATH_EXACT_NAME`). So that run produced ZERO information about
the transport. With the launch fixed, expect the probe to take ~45s on Windows and say
something genuinely new — possibly another failure. **Nobody has ever seen MCP work or
fail on Windows.**

Unmeasured. Needs a Windows box (or a Windows CI leg's MCP-SSE probe log); nobody has seen it.

### 3. One unexplained test flake

`spawn: numeric fd in stdio redirects child output to a file (Bash-tool pattern)` failed
once in a full suite run, then passed in 2 further full runs and 6 isolated runs of that
file; a clean tree gave 0 in 2 full runs. Two clean runs is too small a sample to call it
pre-existing, and the changes in flight touched templates/fuse/build — nothing
child_process uses. Recorded as SEEN AND UNATTRIBUTED rather than dismissed. If it
recurs, it is load-sensitive (full suite only), which points at the harness rather than
the assertion.

Unmeasured. A one-off flake; repeated full suites would be the only measurement.

## RESOLVED 2026-08-27 — haiku-x64 ships again, via a different provider

**The blocker is gone, and it was never about this leg being flaky.** HaikuPorts deleted
the r1beta5 ports tree while cross-platform-actions shipped only a beta5 image, so no
image-plus-repo combination could work. vmactions/haiku-vm v1.1.5 (2026-08-27) added
r1beta6 and dropped r1beta5 — the first moment both exist. The leg moved backends, kept
its package list unchanged (`cmd:` is pkgman provides-syntax; beta6 has all of them:
gcc 13.3, make 4.4, cmake 4.1, git 2.54, bash 5.3, nodejs20 20.15), and went back to
`publish: true` with `ci: true` and NO soft-fail.

**The watcher is RETIRED (2026-08-31), which is the better answer than the "teach it both
providers" this entry used to propose.** scripts/haiku-image-watch.mjs compared the cpa
catalog against a hardcoded `/r1beta5/i`, so once the leg was pinned to r1beta6 it reported
our OWN adopted image as news and failed upstream-drift every day from 08-28 to 08-31 — a
to-do trigger whose to-do was done, telling us in its failure text to "restore publish:true"
on a leg that already published. Measured on 2026-08-31: cpa haiku-builder v0.2.0 now ships
BOTH `haiku-r1beta5-x86-64.qcow2` and `haiku-r1beta6-x86-64.qcow2`, and vmactions/haiku-vm
lists r1beta5.conf + r1beta6.conf — so both providers agree, and the narrow-provider blind
spot this entry described is moot. scripts/check-guest-versions.mjs already asks the same
question of the same catalog for EVERY VM leg (haiku included — `isVmLeg`, now exported and
asserted in test/check-guest-versions.test.cjs), comparing against the PIN rather than a
literal, which is why it was green on the day the bespoke one was red. One watcher, derived,
not two, one of them hand-maintained.

**Fidelity is 0/6, honestly.** The demotion withdrew haiku's RESULTS.md rows and nothing has
re-driven them on the new backend. The golden ledger says 0, which means "shipping, not yet
measured" rather than a claim we have not earned.

Unmeasured. haiku-x64 ships; its fidelity rows (0/6) need a Haiku guest to re-drive.

## (historical) haiku-x64 — the GUEST IMAGE is a superseded release; upstream is tracking it (2026-08-24)

**CORRECTED 2026-08-24.** An earlier version of this entry said "HaikuPorts deleted
the r1beta5 repo… deliberate, they cannot staff two releases' ports". That framing was
wrong and was passed along without checking. What is actually observable:

| probed URL | result |
|---|---|
| `haikuports/r1beta5/` | `[]` — an EMPTY directory, not a missing one |
| `haikuports/r1beta6/…/repo` | 200, 2,441,965 bytes |
| `haikuports/master/…/repo` | 200, 2,441,965 bytes |
| `haiku/r1beta5/…/repo` (base OS) | 200, alive |

`r1beta6` and `master` both redirect to the SAME CDN object
(`haikuports-repository.cdn.haiku-os.org/master/…`). So this is the ordinary
lifecycle of a live project: **ports follow the current release**. beta6 shipped, its
ports are master's, and the superseded beta5 ports directory was emptied. The base OS
repo for beta5 is still healthy — which is exactly why only "HaikuPorts" fails in our
logs and the `haiku` repo does not.

METHOD NOTE, because it is the reusable part: my first probe returned 0 bytes for BOTH
beta5 and master, which should have said "my URL is wrong", not "beta5 is empty". Follow
redirects (`curl -sL`) — the real content is on a CDN.

**The problem is OURS, not upstream's: our guest image is a superseded release.**
`cross-platform-actions/haiku-builder` has published exactly one asset in every release
to date — `haiku-r1beta5-x86-64.qcow2` (v0.0.1 2025-05-19, v0.0.2 2025-12-12, v0.1.0
2026-04-29).

**Upstream IS tracking the need. Do not file a duplicate:**
- **haiku-builder#2** (open) — "Haiku seems releasing the R1 Beta 6, package manager is
  nuked on R1 Beta 5". Another user hit exactly our failure. Their workaround:
  *"I manually updated repos with the `r1beta6` tag, and I successfully updated my local
  OS to the R1 Beta 6 hrev59866+60."*
- **haiku-builder#3** (open, updated 2026-08-16) — "Add support for Haiku R1/beta6",
  proposing a beta6 image built from the official test build `hrev59866_53`.

**DEMOTED 2026-08-24 (temporary) so the release can go out.** `publish: false` — the
doctrine-sanctioned demotion, not a softened gate. It was a HARD gate blocking the
release that fixes the ★★ cross-fuse DOA. The leg still BUILDS, so we keep the signal;
it just ships no artifact. `test/tjs-legs.test.cjs` now derives the demoted set from the
legs themselves, so re-promoting needs no test edit.

**RESTORE IT when either becomes true** — this is the follow-up work, not a closed item:
- cross-platform-actions publishes a beta6 guest image (**haiku-builder#3**, open), or
- master/beta6 ports install on the beta5 guest.

**Exactly where the last attempt got to**, so nobody restarts from zero. Three walls,
each found by one CI run:
1. `pkgman add-repo -y …` → `Usage: pkgman add-repo <repo-URL>` — there is no `-y`.
2. Without `-y`, add-repo is **INTERACTIVE**: it printed `overwrite? [yes/no] (no) :`
   twenty-one times and defaulted to no, because there is no TTY.
3. So the next attempt must remove the stale entry first (`pkgman drop-repo HaikuPorts`)
   or feed it confirmation, and only then `add-repo` the master URL. Whether the
   packages then RESOLVE against a beta5 system is still the open question —
   haiku-builder#2 suggests yes, but that user also upgraded their OS to beta6.

**Where we are.** `.github/actions/guest/action.yml` now points pkgman at the master
ports repo before installing (81dd641; the `-y` typo that made the first attempt a
no-op is fixed). Whether master/beta6 packages RESOLVE against a beta5 system is the
open question — #2 suggests they do, but that user also upgraded the OS. If they do not,
the honest options are (a) `pkgman full-sync` the guest to beta6 in-leg, which is what #2
effectively did, or (b) demote the leg.

**If it must be demoted: drop `publish`, never soften the gate.** `'soft-fail': true` on
this leg is INERT — both tiers delete soft-fail from publishers ("if we publish it, CI
gates it": scripts/tjs-legs.mjs:860 and :889) — so haiku-x64 is a HARD gate that reddens
main AND blocks releases. Dropping `publish` restores soft-fail and needs matching edits
to the golden lists in `test/tjs-legs.test.cjs` and `test/asset-name-parity.test.cjs`.
Explicitly NOT a retry: 14 consecutive identical failures is not a transient.

**The fidelity half is FIXED** (c5f6143): a dated withdrawal row makes floorCoverage()
derive haiku-x64 0/6 automatically, and two new checks keep a `how: 'ci'` claim honest.

No open claim: historical, superseded by the RESOLVED entry above.

## ★ `spike/quickjs/` is not a spike — separate the components (2026-08-23)

**Noted, not planned.** User: *"spike/quickjs/ smells funny and suggests that QuickJS
should be in our build graph some other way than 'source code in this tree directly'.
And I bet there are several more separable components that should be separated."*

**The smell, concretely.** A directory named `spike/` — the universal signal for
throwaway exploration — is load-bearing production infrastructure. `PINS.md` is the pin
of record, read by `scripts/build-clode-main.mjs`, `scripts/build-templates-manifest.mjs`
and `release.yml`. `patches/` holds 23 engine patches. `atomic-shim.c` is compiled into
every engine. `qemu/` is consumed by two CI actions. Four of the six engine-recipe inputs
(`scripts/engine-recipe.mjs`) live under `spike/`. Nothing about that is exploratory.

**QuickJS itself is already NOT in the tree** — `spike/quickjs/vendor/` is 753M and
gitignored, so what we actually keep is a *pin plus a patch stack*. That is a coherent
thing; it is just not named or shaped like one, and it is the shape the user is asking
about: whether the engine should enter the build graph as a declared, versioned
dependency rather than as directory-shaped convention.

**Candidate seams, in the order the evidence supports them:**

1. **Engine recipe** — `PINS.md` + patch stack + `atomic-shim.c` + `scripts/*.toolchain.cmake`.
   The patch stack is ALREADY SPLIT ACROSS TWO DIRECTORIES: `spike/quickjs/patches/`
   (txiki/quickjs-ng) and repo-root `patches/` (the three cosmo ones). That split has
   already cost real money — the cosmo patches were not in the engine recipe at all, so
   `libtjs-cosmo.patch` rotted for 13 commits with no cache invalidation and no drift
   signal (fixed in a6fc3e8 by widening `FILES`, which is a patch over the smell, not a
   fix for it). One patch directory, or one manifest naming both.
2. **VM / emulation rigs** — `spike/quickjs/qemu/` is test infrastructure used by
   `build-leg` and `guest` actions. Unrelated to engine source.
3. **Genuine spike residue** — `results/`, `boot/`, `syntax/`, `probe.js`,
   `inventory.cjs`, `measure-mem.sh`, `bc-le-oracle.mjs`. Some is live documentation
   (design memos are cited by comments in `libexec/clode-fuse.cjs` and
   `libexec/bun-shim.cjs`) and some is dead. Worth separating "notes we still cite" from
   "notes about a decision already made".
4. **Provenance data** — `tls-cacert-provenance.json` is neither engine source nor spike.

**Why it is worth doing rather than tolerating.** The recipe is the identity of an
engine, and it is now load-bearing in three places (tjs cache key, `templates-drift`, the
manifest `recipe` stamp added in 4f86738). An identity assembled from globs over
directories that mean different things is one rename away from silently covering the
wrong set — the exact failure `test/engine-recipe.test.cjs` exists to catch, and the
exact one that already happened with the cosmo patches.

**Do not start this without a plan.** It touches the engine recipe, so a careless move
changes every engine hash and rebuilds every leg. See [[clode-backlog-plan-first]].

Unmeasured. A direction (separate spike/quickjs/ into components), not a behaviour.

## ★ Move the engine build to cmake — the last hard Node dependency (2026-08-05)

Direction (user, 2026-08-05): "we need to move toward cmake when we move away from node."
Sequenced AFTER the Node-retirement work, but it is the piece that actually completes it.

**The asymmetry.** clode RUNS without Node — that shipped. clode cannot BUILD ITS OWN ENGINE
without Node, because `scripts/build-tjs.cjs` (3,270 lines) is the orchestration. So
"move away from node" is not done while the engine build needs it.

**The motivating evidence — a build that silently discarded a patch.** Patching any txiki JS
source under `src/js/**` had NO EFFECT: cmake compiles `src/bundles/c/**` (pre-compiled
quickjs bytecode arrays txiki git-tracks), and build-tjs.cjs regenerated those only behind an
opt-in `CLODE_TJS_REGEN=1`. A correct `AbortSignal.timeout` patch (+ its C binding) built
clean and changed nothing; the esbuilt `.js` HAD the change while the `.c` that compiled was
pristine upstream, three minutes older. No failure signal anywhere. Full detail in memory
`polyfill-patches-dropped-on-le`.

**Why that argues for cmake specifically.** txiki's own Makefile already declares the rule we
needed — `src/bundles/c/core/polyfills.c: $(TJSC) src/bundles/js/core/polyfills.js`. We bypass
it by driving cmake directly and shipping pre-built `.c`, then re-derive the ordering by hand
in imperative JS, and got it wrong. A declarative OUTPUT/DEPENDS rule regenerates when its
input changes, full stop: no flag, no fingerprint trailer, no staleness tripwire — because
staleness stops being expressible. We are currently building a tripwire to catch a class of
bug a real build graph makes unrepresentable.

**Split the work by what actually fits.**
- NATURAL for cmake: bytecode regen as custom commands with real deps; host-vs-target `tjsc`;
  the source fixups; per-target compile config; the cross-files we already hand it.
- AWKWARD for cmake: cosmocc toolchain provisioning (fetch + sha-pin a 441MB zip); vendor
  reconstruction (pinned clone + 16 patch applications); post-build hermeticity verification
  of the shipped binary; artifact naming/placement. cmake can shell out for these, but that
  just relocates the imperative code.
- So the likely shape is: **cmake owns the build graph; something small owns provisioning and
  verification** — and that something must run WITHOUT Node, i.e. quaude itself or shell.

**Constraints any replacement must keep.** 36 published run-targets including cross-builds,
cosmo APEs, and Tiger PPC; `scripts/tjs-legs.mjs` stays the single source of truth for leg
definitions ([[tjs-legs-manifest]]); the build hermeticity check on the shipped binary; and
the out-of-tree/local-disk build requirement below (this tree is NFS).

Unmeasured. A direction; its measured parts are recorded in the phase-4 entries further down.

## ★ Build-working-dir isolation — no shared-tree tromping (2026-07-25)

Principle (user, 2026-07-25): "cross-build a zillion clodes and quaudes and they
can't be tromping on each other." On a shared NFS tree, EVERY build output AND
every build WORKING dir must be platform-unique (or per-invocation isolated), so
concurrent/cross builds never corrupt each other. Existence-only gates then can't
mistake a foreign-platform artifact for a local one. (DONE: `build/tjs/tjs` output → per-target
`build/tjs/<osToken>-<arch>/tjs`; the cmake build dir → out-of-tree per-target `<outDir>/build`;
and build-tjs is now REENTRANT — ensureCheckout resets the vendored source to a pristine pin
before applyPatches, so a killed/failed build can't poison the next, via
`scripts/tjs-source-reset.cjs` + `test/tjs-source-reset.test.cjs`. That reset also sweeps the
NFS AppleDouble `._*` turds that were making `git clean` exit non-zero mid-sweep.)

STILL OPEN — true CONCURRENT-build isolation of the shared txiki SOURCE:
- Reentrancy (sequential self-heal) is shipped, but the reset-before-patch still mutates the
  ONE shared `spike/quickjs/vendor/txiki.js` checkout, so two builds running AT THE SAME TIME
  on this box still race on it. `applyPatches` is one unconditional, platform-independent patch
  list, so per-target source copies are needed ONLY for concurrent patching, not for the build
  itself. When concurrent local builds are actually exercised, give each build its own source
  via `git worktree`/`git clone --local` at the pin under `<outDir>`, keyed like the build dir.
  (CI legs already each run on a fresh checkout, so CI isn't exposed; this is a local-dev axis.)
- **Build-system rethink goal (user):** take the next step toward FULL CROSS BUILDS — build
  any target from any host. Generalize the host≠target split (CLODE_TJS_OUT/cross-file/
  CLODE_TARGET_*): platform keys become TARGET keys (token/arch injectable; tjsDir/tjsBin
  already accept them), the shared patched source feeds N per-target out-of-tree builds, and
  the tag vocabulary (platform-tag.cjs) is the single axis for output + build dirs across the
  whole matrix. Make the mechanism target-parametric, not just NetBSD-specific.

Sweep needed: audit ALL of build/ and any in-tree scratch (spike/, .matrix/) for un-keyed
working dirs and apply the principle. platform-tag.cjs is the single source of truth for the keys.

AppleDouble `._*` root cause + the mount fix (2026-07-28): the turds are NOT files that need
xattrs — recent macOS (13+) auto-stamps `com.apple.provenance` on every file it writes (git
checkout, build copies, even `touch`), and the tree's NFSv3 mount (`ap-juicer:/export/code/trees`)
has nowhere to store an xattr inline, so each stamped file spawns a `._<file>` sidecar. PROVEN the
copy-tool levers can't stop it: `cp -X` AND `ditto --noextattr --norsrc` STILL made sidecars —
the kernel re-stamps provenance at create time, so it isn't copied, it's re-added (COPYFILE_DISABLE
is likewise futile). The only durable "never happens" fix is STORAGE-side: give the volume native
xattr storage. Plan: keep Mavericks/NetBSD/Linux on **NFSv3** (none of them generate AppleDouble —
provenance is macOS-13+, and non-macOS clients never write `._*`), mount ONLY the recent-macOS box
**NFSv4 with named attributes** — recent macOS is the sole generator, so stopping it there stops the
whole shared tree. CONTINGENT on verifying macOS-over-NFSv4 actually maps xattrs to native named
attributes rather than STILL writing AppleDouble (its NFSv4 support is historically partial): 30-sec
test on a v4 mount — `touch probe.c; ls ._probe.c` (sidecar present = v4 didn't help; absent with
`xattr -l probe.c` showing provenance = native storage, win). Server prereqs: NFSv4 named-attr
export + xattr-capable backing FS. One-time `find <tree> -name '._*' -delete` clears the residue.
User's read (2026-07-28): this NFS friction is probably a nudge to **replace NFS with Syncthing** —
peer-to-peer sync per host, no shared-mount xattr-fallback problem at all (each box has a real local
FS). If Syncthing lands, this whole AppleDouble class evaporates and the reset's `._*` sweep becomes
vestigial. Meanwhile the build is already robust to the turds (the reset sweeps them), so this is an
infra-hygiene task, not a correctness one.

Unmeasured. A principle plus an infra-hygiene task (AppleDouble on NFS); not re-measured.

## ★ ACTIVE FRONTIER — the general-purpose cross-build matrix (2026-07-14)

North star (user, 2026-07-14): a cross-build matrix "as **reproducible, large,
well-tested, and reasonably fast** as we can possibly make it."

- **NEXT: the four quality bars for the WHOLE matrix** (native + cpa/vmactions VM +
  Debian-cross + NetBSD build.sh + darwin cross):
  - *reproducible* — immutable pins everywhere: SHA-pin `netbsd-src` (needs fetch-by-SHA in
    the composite) + a Renovate annotation; digest-pinned images; honest-floor SDKs.
  - *large* — the NetBSD fleet, then the same treatment for other build.sh-class and
    Debian-cross-class targets.
  - *well-tested* — push verify coverage up: qemu-user where it exists, qemu-system (NetBSD
    level-3) as the upgrade, arch gate everywhere, attest.
  - *reasonably fast* — cross-build over in-guest TCG where possible (cross = minutes vs TCG
    = ~hour); cache toolchains (machine+src-rev) + tjs (source-hash); tmpfs for disk-bound loops.

- **RESOLVED 2026-08-27 — netbsd-m68k was the last leg with a bespoke cross-file; now gated.**
  Found by a uniformity audit of all 15 NetBSD legs, prompted by the user asking whether any
  variation besides the recently-squelched one survived. The 12 cross legs agreed on EVERY
  field except two: `atomic-shim` (legitimate, documented at `scripts/tjs-legs.mjs:228` — the
  `__atomic_*_8` link wall, off where the arch has native 64-bit atomics) and `cross-file`,
  where m68k alone still named `scripts/netbsd-m68k.toolchain.cmake`. Comments stripped, that
  file differed from the generic one in exactly one substantive way: it hardcoded
  `set(_triple m68k--netbsdelf)` where the generic file discovers the triple by globbing
  `${_tooldir}/bin/*--netbsd*-gcc` — and that regex's own worked example is `m68k--netbsdelf`.
  It was written to be subsumed and the deletion never landed.
  FIXED: the leg now names `scripts/netbsd.toolchain.cmake` (it could NOT simply drop the
  field — `.github/actions/build-leg/action.yml:62` defaults `cross-file` to the darwin-ppc
  file for back-compat, so an omitted field would have silently cross-built m68k with a darwin
  toolchain). `scripts/netbsd-m68k.toolchain.cmake` deleted; `test/tjs-darwin-poll-fixup.test.cjs`
  repointed at the generic file (it only needs SOME non-darwin cross-file to prove the
  darwin-poll guard trips).
  RATCHET: `test/tjs-legs.test.cjs` now asserts every NetBSD cross leg shares the one generic
  file, so the next bespoke file fails a test instead of surviving until someone hand-audits.
  Proven to fail when violated (it names the offending leg), not merely observed to pass.
  Not a variation, by design: `netbsd-sparc` is not a cross leg at all but the own-qemu TCG
  guest (`guest-platform: qemu-netbsd-sparc`, timeout 3600, no guest-packages) — a third family
  beside the cpa VM legs (amd64, arm64).
- **`cross-file` is a required input wearing an optional's clothes — drop the darwin-ppc default
  (queued 2026-08-27, user: "sounds pretty nutty from over here").** `.github/actions/build-leg/
  action.yml:62` declares `cross-file` with `default: "scripts/darwin-ppc.toolchain.cmake"`, so
  an `exec=cross` leg that forgets the field silently inherits a PowerPC-Darwin toolchain.
  Surfaced while repointing netbsd-m68k: dropping the field there — the obvious way to "use the
  default" — would have cross-built m68k against darwin-ppc's toolchain.
  CORRECTION to that commit message (3d0f53f/710c7c9), which called it "a silent wrong answer,
  not an error": it is NOT silent. The file hardcodes `CMAKE_C_COMPILER powerpc-apple-darwin8-gcc`,
  which is absent on a NetBSD cross leg, so cmake fails its compiler check. The failure is LOUD
  but baffling — a NetBSD leg reporting a missing PowerPC Darwin compiler, three layers from the
  cause. Confusing, not dangerous. The entry is worth doing on clarity grounds, not safety.
  MEASURED blast radius: 17 legs set `cross-file` explicitly, 27 omit it — but the value is only
  read on the `exec=cross` path, and every omitting leg is native/guest/qemu EXCEPT `darwin-ppc`
  itself. So the default serves exactly ONE leg, at the cost of making the input look optional to
  every cross leg written from here on.
  FIX: `default: ""`; `darwin-ppc` names `scripts/darwin-ppc.toolchain.cmake` explicitly like the
  other 17; the `exec=cross` step fails early with a real message ("leg <x> is exec=cross and
  declares no cross-file") when it is empty. Same ratchet shape as the m68k gate above: make the
  invariant fail where the mistake is made, not where it surfaces.


- **16 legs declare a `timeout` in SECONDS into a minutes field, defeating the guard it was added
  to be (found 2026-08-27).** `.github/workflows/tjs-legs.yml:78` is
  `timeout-minutes: ${{ matrix.timeout || 90 }}`, and the comment right above it states the
  intent: size each leg to its MEASURED runtime "rather than relying on this ceiling to notice
  trouble", citing the 2026-08-25 incident where a stuck leg held the run and the oracle/Windows
  jobs had not been created after 68 minutes.
  The declared values do not all speak minutes. 20 (6 VM legs), 120 (solaris, openindiana) and
  300 (8 musl-cross + arm64 VM legs) are plausible minutes. `1800` (linux-riscv64, linux-s390x)
  and `3600` (the 14-leg NetBSD cross fleet) are plainly SECONDS — 30 and 60 minutes, which match
  those legs' real runtimes — authored into a field that reads minutes. As written they mean 30
  and 60 HOURS, i.e. 16 of 44 legs carry a "timeout" LOOSER than the 90-minute default it was
  supposed to tighten. GitHub's 6-hour hosted-runner ceiling catches them first, so the practical
  effect is a hung NetBSD leg burning ~6h and holding every `needs:` job behind it, instead of
  failing at the intended 60m.
  FIX: 3600 -> 60, 1800 -> 30, then a test asserting every declared timeout is within a sane band
  (say 5..360) so a seconds value can never be authored again — the band is the ratchet, the
  renumbering alone would just wait to be redone.
  MEASURE FIRST: 60m may be too tight for the NetBSD cross legs. Observed on run 33106606966
  (2026-08-27) they ran 67-71 min; the release run 33094982145 an hour earlier had them at ~50-55
  min. Take the max over a few runs and add headroom rather than pinning to the seconds-value
  someone happened to write.
  MY ERROR, recorded so the next reader does not repeat it: I read `3600` as seconds and told the
  user three legs were "5 minutes from timing out" during the release build. They had ~59 hours of
  headroom. The instrument (my assumed unit) was wrong, not the legs — check how a field is
  CONSUMED before reasoning about its value.

- **The templates cache key omits the RECIPE, so a recipe bump hard-errors instead of missing
  (found 2026-08-27, from a real user cross-build).** `libexec/clode-templates.cjs:87` files the
  engine at `path.join(cacheDir, entry.engine)` — i.e. `tjs-<target>-<tjsPin>` — and line 92 does
  `if (fs.existsSync(dest)) { verify(fs.readFileSync(dest)); return dest; }`. But the manifest
  carries TWO identities: `tjsPin: 26.6.0-1a230d3` AND `recipe: 8048ccbe7039`. Only the pin is in
  the filename. So when the recipe changes and the pin does not, freshly published bytes collide
  with a cached file of the same name and the cache hit fails `verify()`.
  OBSERVED: `clode build --target windows-amd64 / netbsd-arm64` against v0.20260827.1 died with
  `engine tjs-windows-amd64-26.6.0-1a230d3: sha256 277d0a47… != manifest 9dd94841…`. The cached
  files were from Aug 9 and hashed to exactly the reported `got`; macos-arm64/macos-ppc in the
  same sweep were cached the same day as the release, matched, and built fine. The release was
  self-consistent — this is purely the cache.
  SEVERITY: low for correctness (it fails CLOSED — no wrong engine is ever fused, which is the
  gate working), high for confusion. The user cannot tell a stale cache from a broken release,
  and the message does not say "stale cache, delete it". This is a cache MISS wearing a hard
  error's clothes.
  FIX: put the recipe in the cache path — `cacheDir/<recipe>/<engine>` or
  `tjs-<target>-<tjsPin>-<recipe12>` — so a recipe bump simply misses and re-downloads. Then the
  `verify()` failure means what it should: genuine corruption or a bad publish. Keep the verify.
  WHILE IN THERE: the cache also accumulates dead entries under the pre-rationalization vocabulary
  (`tjs-windows-x64-v26.6.0-…`, `tjs-darwin-arm64-v…`) that nothing will ever read again — see the
  canonical-name work. A prune or a cache-version directory would collect both problems.
  SAME SPECIES as the two entries above it: a name that does not capture what it identifies.

- **PACKAGE-CLOSURE MEASUREMENT — first real numbers (run 33125646280, 2026-08-27).** Run 1
  (33121243887) measured nothing: see the probe-rewrite commit. These are from the fixed probe,
  and every figure below is parsed from the manager's own summary — no leg reports a total it
  did not compute.

  | leg | packages | download | note |
  |---|---|---|---|
  | freebsd-amd64 | 44 | 115 MiB | measured |
  | freebsd-arm64 | 44 | 113 MiB | measured |
  | dragonflybsd-amd64 | 43 | 169 MiB | measured |
  | netbsd-amd64 | 15 | unknown | count only |
  | netbsd-arm64 | 6 | unknown | count only |
  | solaris-amd64 | 3 | unknown | count only |
  | openindiana-amd64 | 1 | unknown | count only |
  | openbsd-amd64/arm64 | - | - | VM never booted (`Permission denied (publickey…)`) — INFRA, not the probe |
  | omnios-amd64 | - | - | manager produced NO output, exit 1 (suspect `sudo -n` refused) |
  | midnightbsd-amd64 | - | - | `mport: illegal option -- n` — mport has no dry-run flag |
  | haiku-x64 | - | - | `Usage: pkgman install <package>` — our `-n -y` flags are wrong |

  **READING IT, CAREFULLY.** The pkg-family BSDs are HEAVY: 43-44 packages and 113-169 MiB of
  download each. If that generalised, a pin store means hosting >100 MiB per leg per bump, which
  argues for a cache or pre-baked images. But it does NOT yet generalise: byte data exists for
  only 3 of 12 legs, all in the SAME package-manager family, so the sample is one manager wide.
  The count-only legs are small in COUNT (1-15) but 15 packages could still be 100 MiB — count
  is not a proxy for size, and treating it as one is how you would talk yourself into the wrong
  architecture. DO NOT decide pin-vs-bake on this table yet.

  **TO FINISH THE MEASUREMENT** (each now has a precise, log-backed cause rather than a guess):
  1. netbsd + IPS byte extraction — the counts parse, the sizes do not. Needs the real summary
     line shape from a guest, not another guess at a regex.
  2. `mport` has no dry-run: measuring midnightbsd needs a different mechanism (index query, or
     a throwaway guest where a real install is acceptable).
  3. haiku: find pkgman's actual dry-run flag — its own usage message is in the log.
  4. omnios: why the manager printed nothing at all; check whether `sudo -n` is permitted there.
  5. openbsd: nothing to fix in the probe — its VM failed to boot. Re-run and see.

Unmeasured. A matrix-wide tracker; each leg's state is its latest CI run, not re-read here.

### Known shipped-artifact bugs

- **`dragonflybsd-amd64` leg red — UPSTREAM VM-IMAGE infra, NOT our code (2026-07-18,
  track-only per user).** The leg fails at guest SETUP, before any tjs build:
  `Error updating repositories!` + `mount_hammer2: cluster_connect(...) failed` — the
  DragonFlyBSD 6.4.2 guest can't update pkg repos / mount its FS. Persistent; the ONLY
  non-green job while everything ours is green. We use `cross-platform-actions/action@v1.3.0`
  (`.github/actions/guest`). Can't route around it: **6.4.2 is the ONLY DragonFlyBSD version
  cpa supports.** vmactions/dragonflybsd-vm has CLOSED prior art that IS our symptom (#12
  "low disk space only on DragonflyBSD", #5 "Installing packages is broken") — a recurring
  DFly-VM-image class problem. The leg is `publish: true` hard-gating with NO `soft-fail`.
  When ready to act: demote to soft-fail (a leg whose guest won't boot ships nothing anyway)
  and/or file a cpa issue. For now: watch upstream.

- **darwin-universal i386/ppc slices are `no-exec` — clode by construction, unverified.**
  The universal artifact lipo's four bare tjs engines (arm64, x64, i386, ppc) then fuses ONE
  canonical-LE trailer spanning all slices, so running the i386 or ppc slice carves the same
  payload and *is* full clode. But i386/ppc are cross-built and never smoked (no such macOS in
  CI), so an arch-specific boot bug would only surface on real hardware. **User will smoke the
  shipped binary on Tiger/PowerPC** — fold the result back here. (CLEANUP, not a bug: the
  builder embeds an all-four-slice fat template but only arm64+x64 are real build hosts —
  embedding arm64+x64 instead of the full fat one trims builder bloat with no capability loss;
  doesn't remove the codesign thin-on-failure fix.)

- **Local builds on the dev mac compile txiki against PKGSRC's `uv.h`, not the vendored one
  (2026-07-31). Latent, currently harmless, sharp.** txiki's FFI lookup sets
  `FFI_INCLUDE_DIR=/opt/pkg/include`, which lands `-I/opt/pkg/include` SECOND in the `tjs`
  target's include path — ahead of every vendored path. pkgsrc also ships libuv, so
  `vm.c` and friends `#include "uv.h"` from pkgsrc while `uv_a` compiles the vendored
  sources against `deps/libuv/include`. Two `uv_loop_t` definitions in one binary. It works
  today ONLY because both are 1.52.x with an identical layout: a pkgsrc libuv bump (or any
  vendored-side field addition) silently corrupts the loop struct with NO compile error.
  FOUND THE HARD WAY: the darwin-poll backend adds 4 fields to `UV_PLATFORM_LOOP_FIELDS`, so
  the local poll build got `uv_loop_t` 1104 (libuv) vs 1072 (txiki) → `poll_fds_used` read a
  pointer → `poll()` EINVAL → SIGABRT before the first JS line. CI and the cross containers
  are UNAFFECTED (no `/opt/pkg` there), and the lean profile the floor legs use
  (`ffi:'off'`) never adds the include. Fix candidates: force the vendored libuv include
  ahead of `FFI_INCLUDE_DIR`, or narrow the ffi include to the specific header. Until then,
  local engine builds that must match CI should pass `CLODE_TJS_FFI=off`. Same family as
  [[dev-box-state-hides-bugs]]: warm/foreign host state hiding — here, *creating* — defects.

- **Try `darwin-x86` WITHOUT the poll backend, sometime.** The old-Darwin poll-backend fix
  (spec `2026-07-31-old-darwin-poll-backend-design`) sets `darwin-poll: true` on BOTH 10.4-floor
  legs — darwin-ppc (where Tiger's kqueue event-drop is ktrace-confirmed) and darwin-x86 (where
  it is ASSUMED by the "on old Darwin, route nothing through kqueue unless we've PROVEN kqueue
  handles it" principle). i386 was never observed failing: there is no Tiger/i386 box, and the
  leg is `no-exec`. So the x86 knob is an unfalsified precaution, and it costs the leg its
  `uv_fs_event` (ENOSYS) plus a divergence from the x64 slice. WHEN a 10.4/10.5 i386 target is
  reachable (a qemu Tiger-x86 guest, or real hardware), build the leg BOTH ways and run the
  agentic differential: if kqueue delivers correctly on Darwin/i386 under the fused runtime's
  fd load, drop `darwin-poll` from that leg and keep it ppc-only. Either result is worth
  knowing — it tells us whether the Darwin 8 defect is kernel-wide or ppc-specific, which is
  direct evidence for the paleo-POSIX floor walk (`panther-floor-next-rung`).

- **~~`http.request`/`https.request` are a WALL in the node-shim (2026-07-31)~~ — CLOSED
  2026-08-22.** Implemented for real over `tjs.connect('tcp'|'tls', ...)`: request/get/
  ClientRequest for both modules, sharing ONE message parser with the server half, and
  characterized differentially against host node (`test/node-shim-http-client.test.cjs`, 22
  plaintext rows + 5 TLS rows, both engines driving the same origin). The 2026-07-31 entry's
  "today's evidence says nothing needs it" was RE-MEASURED before implementing, and was only
  half right:
    - **default Anthropic backend: genuinely latent, confirmed.** A `-p` turn, an interactive
      TUI boot, MCP over HTTP *and* SSE, and a run with `HTTP(S)_PROXY` set reach the client
      ZERO times. axios — the bundle's only heavy `node:http` user under real Node (bootstrap,
      event_logging, mcp-registry, metrics_enabled, datadog) — picks its **XHR** adapter under
      tjs, because txiki defines a global `XMLHttpRequest` and axios prefers
      `['xhr','http','fetch']`. Those requests all complete today (200/202/401 observed).
    - **Bedrock: NOT latent.** `CLAUDE_CODE_USE_BEDROCK=1` with no static credentials drove 10
      `http.request` calls at the EC2 instance metadata service (169.254.169.254) from the AWS
      SDK credential chain; with static credentials it drove an `https.request` at
      `bedrock.<region>.amazonaws.com/inference-profiles` from `@smithy/node-http-handler`.
      Host node, same bundle/env, degrades cleanly to "Could not load credentials from any
      providers"; quaude printed `API Error: <nameless> is not a function` (QuickJS TypeErrors
      carry no symbol name), and on a real EC2 instance role Bedrock could not work at all.
  Deliberately NOT covered, each throwing a named error rather than approximating: `socketPath`,
  `createConnection`, `lookup`, `localAddress`, `family`
  (`ERR_SHIM_HTTP_UNSUPPORTED_OPTION`); TLS options with no `tjs.connect` equivalent — pfx,
  passphrase, secureContext, ciphers, minVersion, maxVersion, checkServerIdentity,
  secureProtocol (`ERR_SHIM_HTTPS_UNSUPPORTED_TLS_OPTION`); non-`chunked` Transfer-Encoding.
  Documented divergences: no connection pooling (always `Connection: close`), `setKeepAlive`/
  `cork`/`uncork` no-ops, `socket.end()` full-closes rather than half-closes.

- **npm `ws` still cannot connect under the shim, and now says so by name (2026-08-22).**
  Implementing `http.request` did NOT unblock `ws`, as had been hoped. Reason, measured:
  `ws/lib/websocket.js` unconditionally sets `opts.createConnection = opts.createConnection ||
  (isSecure ? tlsConnect : netConnect)` before calling `request(opts)` — so `ws` never uses the
  client's own socket; it demands `net.connect`/`tls.connect`, which remain walls. The shim's
  client refuses `createConnection` by name (`ERR_SHIM_HTTP_UNSUPPORTED_OPTION`) instead of
  ignoring it and connecting somewhere the caller did not ask for. Unblocking `ws` therefore
  means implementing a real `net.Socket` (it also reads `socket._writableState.length` for
  `bufferedAmount`), not more HTTP. Not needed today: quaude's WebSocket transport is the
  engine's own header-capable native `WebSocket` (see `libexec/bun-shim.cjs`), and that wiring
  was deliberately left untouched.

- **~~HTTP(S)_PROXY is silently ignored under quaude~~ — HALF WRONG, and the true half is
  FIXED (2026-08-22).** The earlier entry claimed "the engine's `fetch` and `XMLHttpRequest` do
  not consult the proxy environment at all". RE-MEASURED against a local recording proxy, that
  is FALSE: the engine honours `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` for both (txiki's lws
  client vhost — `tjs__parse_proxy_url`/`no_proxy` matching in `src/lws-utils.c`), it tunnels
  even plain http through `CONNECT`, and a *dead* proxy makes the request FAIL rather than fall
  back to direct. A real `-p` turn through a local proxy shows every request arriving there,
  Messages POST included. **The lesson is about the instrument, not the engine:** the original
  measurement was taken with a harness whose mock server lived in the same process as a
  `spawnSync`, so the mock could never accept a connection — everything "went direct" because
  nothing could arrive anywhere. A client-side observation cannot tell "proxied" from "direct";
  only the proxy's own log can.
  The true half: the node-shim's own http/https CLIENT (ours, over `tjs.connect`) ignored the
  proxy environment completely, and ignored a proxy AGENT the caller passed. That is a
  naude-vs-quaude divergence — clode sets `NODE_USE_ENV_PROXY=1` for every target it builds
  (`libexec/target-env.cjs`) and node >= 24 honours the proxy env in its http/https clients
  under that flag — and it was REACHABLE: `CLAUDE_CODE_USE_BEDROCK=1` with a proxy set sent the
  AWS credential chain's IMDS requests (169.254.169.254) straight past the proxy, nothing
  arriving there at all. Now fixed: node's semantics ported (absolute-form request line,
  `proxy-authorization`, `proxy-connection`, global-agent-only, `NODE_USE_ENV_PROXY` strictly
  `"1"`, node's exact `no_proxy` matcher), proved by
  `test/node-shim-http-proxy.test.cjs` against a recording proxy and end-to-end on a fused
  quaude (the IMDS requests now arrive AT the proxy, in absolute form).
  **STILL OPEN, and now loud instead of silent: an https ORIGIN through a proxy.** The CONNECT
  tunnel is trivial; starting TLS on the socket it returns is not — `tjs.connect('tls', ...)`
  always makes its own connection and the engine exposes no adopt-fd/startTls entry point
  (`src/js/core/sockets.js`). So that case throws `ERR_SHIM_HTTPS_PROXY_UNSUPPORTED` rather
  than connecting directly (a direct connection *is* the silent bypass). Closing it means an
  engine patch: either TLS-over-an-existing-socket, or a `proxy:` option on the TLS connect that
  does the CONNECT preamble in C. Same for a socks proxy: node ignores non-http(s) proxy URLs
  and so do we, but we now say so once on stderr instead of bypassing quietly.
  Two smaller residues, both named where they bite: (1) `ALL_PROXY` is honoured here even though
  node ignores it — a DELIBERATE divergence, because the engine honours it for fetch/XHR and a
  client that did not would be the same bypass one env var over; (2) an `https://` PROXY URL
  works, and its certificate is trusted through a caller-supplied `ca` or, in a built quaude,
  `NODE_EXTRA_CA_CERTS` (since 2026-11-20: the bootstrap's applyExtraCaCerts sets the engine's
  bundle for `tjs.connect('tls', ...)` as well as fetch, txiki-ca-bundle-global.patch; neither
  `SSL_CERT_FILE` nor `TJS_CA_BUNDLE` reaches it). An untrusted proxy cert fails visibly; it never
  falls back to a direct connection.

  **Shape of the fix, and two rejected alternatives (2026-08-27; the append knob BUILT 2026-11-20 for a built
  quaude, fetch/XHR/WebSocket and `tjs.connect('tls')` alike).** The knob to build is
  `NODE_EXTRA_CA_CERTS`, which **appends** to the bundled store rather than replacing it —
  that is exactly what node does (it bundles Mozilla's store AND honours the env var), so
  it is the match-upstream answer, and it needs no platform branches. The wall is unchanged:
  it has to reach `tjs.connect('tls', ...)`, so it is the same engine-patch surface as the
  https-through-proxy case above.
  REJECTED — *shell out to `openssl` instead of bundling certs.* The host-applet pattern
  (rg → ugrep/bfs) transfers to work that is batch, stateless, text-in/text-out and one-shot.
  TLS is stateful, binary-framed, and inseparable from the socket the HTTP client owns;
  `s_client` is a debugging tool, not a proxy. The disqualifier is the failure mode, not the
  effort: a wrong `grep` on `PATH` yields visibly wrong search results, while a wrong
  `openssl` on `PATH` yields a SILENT false "verified". Shelling out would move PATH
  resolution inside the trust boundary. Functionality we can honestly translate; trust
  anchors we cannot.
  REJECTED — *read the system trust store instead of bundling.* Correct advice on a normal
  distro (revocations arrive without a rebuild, corporate MITM roots are picked up for free),
  and it inverts on our matrix. Tiger PPC's Keychain roots are from 2005 and cannot validate
  today's TLS; NetBSD needs `mozilla-rootcerts` from pkgsrc and often has none; macOS and
  Windows expose no file at all (Keychain / `CertOpenSystemStore`); FreeBSD, Debian and Alpine
  each put the PEM somewhere different. That is a six-way per-platform branch whose failures
  land precisely on the legs that justify this project — so here **bundling IS the portable
  solution** and system-store is the special-casing the doctrine warns about. The real cost of
  bundling is staleness on revocation, which our rebuild cadence and the `tls-cacert.pem`
  drift test bound. Upstream's `--use-system-ca` is the eventual fidelity endgame; treat it as
  a separate, expensive, per-platform project, well after the append knob exists.

Unmeasured. Per-leg shipped-artifact bugs (dragonfly, haiku, the CA bundle...); each needs its leg or guest.

### Known quaude runtime bugs

- **quaude does not persist config across invocations — CREDS half open (NetBSD/arm64 at
  least).** The 0-byte `~/.claude.json` config-write half was ROOT-CAUSED + FIXED (2026-07-15):
  the node-shim `fs.writeFileSync` didn't support the fd-as-first-arg form, so CC's atomic
  writer (`ED6`: openSync temp → writeFileSync(fd) → fsync → close → rename) wrote to a bogus
  file named "8" and rename-clobbered the config to empty. Fixed + guarded by
  `node-shim-fs.test.cjs`. **STILL OPEN — the credentials half:** native CC stores login in the
  OS keychain (macOS) or a credentials file; under tjs there may be no keychain-equivalent, so
  the token isn't saved. Confirm `~/.claude/.credentials.json` now persists under quaude (it may
  be a co-fix of the fd-writeFileSync bug); if creds use a different path, re-check keychain vs
  file store. Repro platform: NetBSD/arm64.

- **quaude login browser-launcher does not open the browser (macOS/arm64 at least).** The
  "spawn detached/ignore gap" lead was DISPROVEN (2026-07-15): CC's opener
  (`spawn("open",[url],{stdio:"ignore",detached:true})`) LAUNCHES under real tjs, `open`
  PATH-resolves, and returns its exit code — the mechanism works at every testable layer. NOTE
  `spawn` silently DROPS `opts.detached` (never threaded to `tjs.spawn`, child_process.cjs
  ~L189) — harmless for `open` but a latent gap worth closing. NEXT: needs an INTERACTIVE
  real-quaude login (real browser/OAuth) to repro — likely env/onboarding state poisoned by the
  now-fixed 0-byte config, or a timing/exec-option nuance. Re-test on a fresh quaude now that
  config persists. Workaround: the login URL is printed — open it manually.

- **quaude TUI leaves stale frames on screen (daily-driver, 2026-07-15).** Finished commands
  persist after they should clear (a done `/login` still shows; `/doctor` shows "queued" after
  it ran). The repaint isn't ERASING prior lines — either the cursor-up + clear-to-EOL sequence
  isn't emitted/honored under the tjs tty shim, or the Ink diff-render redundantly repaints
  without clearing (cf. M3 render-parity: tjs interactive render ~1.2MB vs node ~8KB/turn).
  Likely a node-shim `tty`/write or ANSI-erase gap. Part of the M3 render-parity frontier.

- CORRECTED (observability Task 2 fix round 1, 2026-11-18): two bullets that stood here are
  closed by entries elsewhere in this file, and were deleted. "quaude's fullscreen renderer
  crashes before it can draw a frame (NetBSD/arm64). FIX BEFORE NEXT RELEASE" was RESOLVED
  2026-07-30: a fresh netbsd-11-arm64 quaude with `CLAUDE_CODE_NO_FLICKER=1` drew the full
  frame, survived a resize and stayed alive in three terminal configurations (the IN-FLIGHT
  HANDOFF and the docs/superpowers sweep record it as not reproducing on main). "quaude TUI
  won't exit on double-Ctrl-C (Tiger/PPC Darwin 8). Likely FIX BEFORE NEXT RELEASE" was TRIAGED
  2026-07-29 as faithful: it exits RC=0 after a ~65 s libuv threadpool join on a pending
  getaddrinfo, and plain Node does the same (the TRIAGED entry). Its secondary note, that the
  printed OAuth URL could not be copied out of the login screen on that box, is not covered by
  either and stays open, unmeasured.

Measured: a `-p` turn with a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock)
persists ~/.claude/.claude.json (73,515 bytes) as native does (both log one first-save "Failed to save config with
lock: ENOENT" first); its mode is wrong, 0644 against native's 0600, which is its own entry at the top of this
file (2026-11-18).

Measured: `grep -n detached libexec/node-shim/modules/child_process.cjs`: no hit; spawn still drops `opts.detached`
(2026-11-18).

Unmeasured. The credentials half (NetBSD), the browser launcher (needs an interactive login), stale frames and the
Tiger OAuth-URL copy were not re-driven; the NetBSD VM, a real login, a PTY capture and the Tiger PPC VM would measure
them. The two bullets this entry deleted were closed by their own entries, not re-run here.

### Platform wishlist (reachable-frontier tracker)

- **vmactions platforms we do NOT run (surveyed 2026-08-27).** vmactions publishes 27 VM
  actions; we already use eleven of them (alpine, dragonflybsd, freebsd, haiku, midnightbsd,
  netbsd, omnios, openbsd, openindiana, solaris, plus debian/ubuntu via runners). Of the
  fourteen we do not run, these are the ones worth wanting, in order. The rest —
  `almalinux`, `rockylinux`, `openeuler` (same glibc and arch as legs we already have),
  `ghostbsd`, `nextbsd`, `opnsense` (FreeBSD userlands over a kernel we already test) — are
  recorded here as DELIBERATELY DECLINED: distro branding is not an axis, and every leg is a
  standing tax. On 2026-08-27 the legs we already run cost three package-repo outages and
  five dragonfly failures in a day.

  - **hardenedbsd — the one that would teach us something.** FreeBSD with aggressive
    exploit mitigations (W^X, PaX-style). quaude JITs nothing, but it DOES materialise and
    exec a template from a mkdtemp, and build-leg already carries a note that cpa's OpenBSD
    image mounts `/tmp` noexec. So this asks a real question — does a target survive a
    genuinely hostile memory/exec policy? — rather than adding a logo. Highest value of the
    fourteen.
  - **reactos — Win32 without Windows.** Our windows-amd64 binary either runs on a
    reimplemented kernel or names exactly which Win32 surface we depend on. Cheap to try, and
    squarely on the "runs where Claude Code does not ship" thesis.
  - **tribblix — a second illumos distro.** Mostly redundant with omnios/openindiana, but we
    have already been bitten by illumos package NAMING (IPS paths, `developer/gcc14` vs
    `gcc`), and a different distro of the same kernel is where that bites again.
  - **hurd — glibc, plausibly buildable.** The only one of the fourteen with an existing
    toehold in this repo: cosmocc's `hurd.c`-class misc funcs are already discussed at the
    Cosmo APE leg. Unknown whether libuv has a usable backend there; that is the first
    question, not the port.

  **Probably unreachable, wanted only as knowledge:** `plan9` (not POSIX — no libc our
  engine could target), `redox` (Rust OS, no C libc surface), `riscos`, `blissos` (Android
  x86). Recorded so nobody re-derives why they are absent.

  **SEQUENCING, which is the point of putting this here rather than acting on it:** none of
  these before the package-pinning work lands. The existing matrix already fails on other
  people's mirrors several times a day; adding legs before fixing that multiplies a known
  tax. `hardenedbsd` first when the time comes.

- **NetBSD hard-arch remainder:**
  - **vax** (32-bit LE) — dropped from the fleet: toolchain builds, but quickjs assumes IEEE
    floats and VAX has **non-IEEE** F/D/G format. Real fix = a soft-float IEEE mode for GCC's
    VAX backend (a GCC-backend project, not a leg tweak). (Expect ia64, or1k, m68000/sun2 as the
    sweep reaches them.)
  - **DEFERRED PROJECT — `build.sh` light sysroot / "sysroot without userland".** Compose a
    lighter DESTDIR from `distrib-dirs` + `make includes` + runtime libs instead of a full
    `distribution`, so no leg builds userland it throws away (and userland bugs like sbmips
    `crash` never fire). Prototype scaffolding EXISTS, dormant, in netbsd-crossbuild
    (`sysroot-mode: light`). METALOG + `includes` work; the open wall is `lib/csu` not building
    `crt0.o` standalone. Worth finishing — it speeds EVERY NetBSD leg, and there's no blessed
    `build.sh sysroot` op, so a working recipe is a plausible upstream feature. Finish csu, then
    converge the other NetBSD legs onto light.
- **Paleo-POSIX host (macOS floor-walk) — HELD until Tiger is solid (user, 2026-07-28).**
  Walk the darwin floor older (Tiger 10.4 proven → Jaguar 10.2; kqueue is the 10.3 cliff) so the
  event loop runs on pre-kqueue systems. KEYSTONE — the same backend later unlocks A/UX, IRIX,
  and old-everything from one mechanism. Decision (user): do NOT reach down to Jaguar until the
  current floor (Tiger) is trustworthy — reaching below a shaky floor multiplies risk. **Scoping
  insight (2026-07-28):** it is NOT "write a select backend from scratch" — our vendored libuv
  already ships `deps/libuv/src/unix/posix-poll.c` (a `poll(2)`-based `uv__io_poll`, used by
  AIX/generic-POSIX). So the real work is: compile libuv against `posix-poll.c` instead of
  `kqueue.c` for the pre-kqueue Darwin target, and determine whether old-Darwin `poll(2)` is
  reliable (it was historically buggy on pipes/ttys — the reason libuv prefers kqueue on Apple);
  if poll can't drive the loop, fall back to `select()` under it. Resume once Tiger is solid.
- **MorphOS** (PowerPC AmigaOS-family) — tier-3, needs a libuv port (non-POSIX Amiga exec API,
  no epoll/kqueue). The hardware is already reachable via NetBSD/macppc (PPC) + NetBSD/m68k, so
  the fleet covers the boxes without porting the OS. Revisit only if a libuv backend appears.

Unmeasured. A wishlist of platforms not yet run.

## Cosmopolitan APE leg — ADDITIVE "one .com everywhere" (spike, 2026-07-28)

One `quaude.com` running native on Linux/macOS/Windows/BSD, x86-64 AND arm64, from one build.
Upside beyond portability: Cosmopolitan gives `fork()`/`exec()` on Windows → agentic-Bash/
child_process could match POSIX fidelity where the win32 SEA can't. ADDITIVE beside the tjs legs,
never a replacement.

Toolchain: cosmocc **4.0.2** (github.com/jart/cosmopolitan), single self-contained zip, produces
fat x86-64+aarch64 APEs. Pin sha256 `85b8c37a406d862e656ad4ec14be9f6ce474c1b436b9615e91a55208aced3f44`
(cosmocc-4.0.2.zip, 441MB). Slots into the existing `CLODE_TJS_CROSS_FILE` seam (a cosmo CMake
toolchain file), a `cosmo` target token, the lean profile (wasm/mimalloc/ffi off).

FEASIBILITY: PROVEN. The two scary unknowns (engine core, errno model) are both resolved; the rest
is a bounded, well-understood port. Spike (this box, arm64 macOS, cosmocc 4.0.2):
- ✓ Step 1: cosmocc builds + a `hello.com` APE runs native.
- ✓ Step 2: **bare QuickJS-ng compiles under cosmocc with ZERO source changes** → a 2.7MB `qjs.com`
  APE that ran and evaluated real JS. The ENGINE CORE is not a blocker.
- ✓ THE CRUX (errno) — CRACKED. libuv maps its error enum to system errno (`UV_E2BIG=(-E2BIG)`),
  but cosmo's errno macros are NOT compile-time constants: they're linker/runtime symbols resolving
  to the HOST OS's native value (probed: `EAGAIN=35` on macOS = the BSD value, would be 11 on Linux)
  — the SAME .com yields different errno per host, so they can't be constant. Enum init → "not an
  integer constant". FIX (proven to clear the blocker): patch libuv's `include/uv/errno.h` guards
  (`#if defined(E2BIG) && !defined(_WIN32)` → also `&& !defined(__COSMOPOLITAN__)`) to force libuv's
  FIXED -40xx codes. FOLLOW-UP for correctness: runtime errno→UV translation (like libuv's Windows
  path), since stored `-errno` (host value) won't equal the fixed UV codes — hot-path retries use raw
  `errno==EAGAIN` (runtime, fine); only public error NAMING needs the translation.
- ✓ Remaining libuv work CHARACTERIZED — a bounded source-portability port, "teach libuv that
  `__COSMOPOLITAN__` is a generic-POSIX + poll platform": (a) cosmo defines `__COSMOPOLITAN__`/
  `__unix__` (not `__linux__`/`__APPLE__`) and ships `poll.h` (no epoll/eventfd; has a kqueue-ish
  sys/event.h) → select `posix-poll.c` + self-pipe wakeup [the SAME backend paleo-POSIX/Jaguar
  needs — one port, two frontiers]; (b) add cosmo to libuv's platform `#ifdef` guards + its
  header dispatch (`uv/unix.h`) so system headers get included; (c) DROP the GNU-branch feature
  macros `_POSIX_C_SOURCE=200112`/`_XOPEN_SOURCE=500` — they HIDE `if_nametoindex` et al. in cosmo's
  headers (cosmo guards them under default/BSD-source); (d) write `cosmo.c` platform file for the
  hurd.c-class misc funcs (exepath/cpu_info/rss/uptime/loadavg). NB cosmocc HARD-enforces
  `-Werror=implicit-function-declaration` (no `-w`/`-Wno-*`/`-std` suppresses it) so every missing
  decl is a real fix. libuv's event-loop hooks are self-contained in `posix-poll.c` already.

PHASE A DONE (2026-07-29) — **libuv's event loop RUNS under Cosmopolitan as an APE** (timer test:
3 ticks, uv_run returned 0). A working libuv-on-Cosmopolitan port, which did not exist publicly.
Clean, upstreamable patch (scratchpad `patches-wip/libuv-cosmo.patch`, 637 lines, 5 files, all
`#ifdef __COSMOPOLITAN__`-guarded → behavior-neutral for other targets, applies clean to pristine
libuv 1.52.2):
- `include/uv/errno.h`: guards force libuv's fixed -40xx codes under `__COSMOPOLITAN__` (like _WIN32).
- `include/uv/unix.h`: dispatch cosmo → new `include/uv/cosmo.h`.
- `include/uv/cosmo.h` (NEW): `#include "uv/posix.h"` (poll(2) loop fields) + declares the interface
  helpers cosmo's libc lacks.
- `src/unix/cosmo.c` (NEW): `if_nametoindex`/`if_indextoname` (documented stubs — no interface scope;
  quaude's global-DNS path never uses them) + `uv_interface_addresses` (empty; no getifaddrs on cosmo).
- `src/unix/udp.c`: add `__COSMOPOLITAN__` to the two existing source-specific-multicast guards
  (SSM absent on cosmo → ENOSYS, like OpenBSD/NetBSD). Source set = generic-POSIX + posix-poll.c
  (drop bsd-ifaddrs.c → cosmo.c); build defines `_GNU_SOURCE _DEFAULT_SOURCE` (NOT the strict
  `_POSIX_C_SOURCE`/`_XOPEN_SOURCE` which hide cosmo's default-source decls); `-std=gnu17` (cosmocc's
  GCC defaults to C23 which hard-errors implicit decls). Errno runtime→UV translation still owed for
  correct error NAMING (not exercised by the timer test).

PHASE B — the tjs.com APE RUNS JavaScript under Cosmopolitan (2026-07-29). ✅ `tjs eval` works
(`COSMO RUNS: 42 | 26.6.0`), ✅ the poll(2) event loop works (setTimeout fires, promises resolve),
✅ a genuine 9.9MB APE. The boot HANG is FIXED — two libuv-cosmo bugs, both committed in
patches/libuv-cosmo.patch: (1) **UV__ERR sign** — libuv guards it with `#if EDOM > 0`, but cosmo's
errno macros are runtime symbols so the preprocessor reads EDOM as 0 and picks the NON-negating
form → every libuv error came back +errno → `uv_fs_open` of a missing file returned +2 (a bogus fd),
and tjs's module loader spun on `pread(2)→EBADF`. Forced the negating form under __COSMOPOLITAN__.
(2) **uv_exepath** — `readlink(/proc/self/exe)` is not portable across cosmo's host OSes; use
Cosmopolitan's `GetProgramExecutableName()`. PHASE C (TLS) — DONE (2026-07-29), zero extra work: HTTPS just works under cosmo. Verified from the
tjs.com APE: `fetch("https://example.com")` → 200; **`fetch("https://api.anthropic.com/v1/messages")`
→ 401** (the real target reached securely — 401 = needs a key); and cert verification is genuinely
ON (`expired.badssl.com` rejected: "server's cert didn't look good, expired"). mbedtls + libwebsockets
build and run correctly under cosmo, CA bundle resolves. So the engine can already do quaude's secure
API traffic. PHASE D (fuse) — MECHANISM PROVEN COMPATIBLE (2026-07-29), and the zipos-vs-trailer design fork is
RESOLVED in favor of the EXISTING trailer fuse (no zipos rework). Confirmed on the cosmo tjs.com APE:
(1) appending a 200KB trailer does NOT break the APE (cosmo's zipos tolerates trailing data — it
scans backward for its EOCD and skips our trailer); (2) `tjs.exePath` resolves; (3) the APE opens +
positional-reads its OWN executable tail (the `tx1k1.js` 12-byte trailer read in
src/js/run-main/index.js works). So fusing quaude = run the EXISTING `libexec/clode-fuse.cjs` with the
cosmo tjs.com as the template (append [bytecode][TPK payload][tx1k1 trailer]); the APE reads it exactly
like the native tjs template. PHASE D DONE — quaude.com does a FULL AGENTIC TURN under Cosmopolitan (2026-07-29). `clode build`
smoke PASSES: "PONG round-trip ok, attest ok". So the fused 49.6MB `quaude.com` APE is a fully
working Claude Code single binary: boots, runs the CLI, TLS to the API, AND completes a full agentic
turn (prompt → API → streaming response → output → sha attest). The last runtime bug was the
agentic-turn SIGABRT (bfb6299): a threadpool worker's futex(FUTEX_WAIT) returned EINTR when SIGCHLD
(a spawned child, e.g. `rg`, exiting) interrupted it, and libuv's uv_cond_wait/timedwait abort() on
any non-zero pthread return (POSIX swallows EINTR; cosmo surfaces it) → spawning any child that exits
aborted quaude. Fixed by retrying on EINTR. THREE genuine latent libuv bugs found+fixed this arc, all
upstreamable: UV__ERR sign (#if EDOM>0), uv_exepath (GetProgramExecutableName), uv_cond_wait EINTR.
SELF-MODIFICATION CHECK (2026-07-29): cosmocc 4.0.2 APEs do NOT auto-assimilate — VERIFIED our
quaude.com is byte-identical (same sha256) before/after a run, APE header + tx1k1 trailer intact. So
the shipped binary stays a pristine portable APE (runs on every host after any run) and the fuse
trailer/attest are stable. (Old APEs self-modified their header on first run; cosmocc 4.x makes
assimilation explicit — `--assimilate` only.)

SPAWN FIDELITY FIX SHIPPED (2026-07-29, 6bf98e5): the child_process/spawn divergence is FIXED. Root
cause was the errno→UV translation gap: the UV__ERR sign fix made libuv return -runtime_errno, but
the enum uses fixed -40xx codes under cosmo, so uv_err_name couldn't name them — a missing-binary
spawn reported `code='Unknown system error -2'` (was even `-78` pre-sign-fix) not `ENOENT`, breaking
the node-shim's e.code checks. Added `uv__translate_sys_errno` (src/unix/cosmo.c, 69 #ifdef-guarded
mappings) routed through UV__ERR under __COSMOPOLITAN__. VERIFIED: tjs.spawn of a missing binary now
throws code=ENOENT; in a real agentic run `rg` now fails GRACEFULLY ("ripgrep not found on PATH…"
instead of "spawn rg Unknown system error -78") and the hook `setEncoding of null` cascade is GONE.
Smoke still passes (PONG + attest). So hooks / rg-search / Bash-tool error handling are correct now.

NEXT — the full FIDELITY RUN (to enumerate remaining diffs): the test/fidelity/ agentic suite
(agentic-tools, agentic-subagent-diff, agentic-workflow-complete) needs (a) a reference binary
CLODE_PROVIDER_BIN (naude or a real claude), and (b) the cosmo engine behind a /bin/sh wrapper (the
APE can't be execve'd directly — same MZ→sh issue clode-fuse already solves) pointed at via the
engine's bootP path. Set that up, run vs the cosmo quaude, triage diffs — likely a few more
node-shim/libuv cosmo gaps (the spawn class is now closed, but streams/tty/fs edges are unaudited).
- PHASE E (wire the leg): build-tjs.cjs cosmo target = apply patches/libuv-cosmo.patch +
  patches/libtjs-cosmo.patch + CLODE_TJS_CROSS_FILE=scripts/cosmo.toolchain.cmake + force lean
  (mimalloc/ffi/wasm/sqlite OFF) + build target `tjs-cli` + chmod +x on cosmoranlib; provision
  cosmocc 4.0.2 (pin sha 85b8c37a…); add a cosmo leg to scripts/tjs-legs.mjs + multi-OS CI (run the
  SAME .com on Linux/mac/Windows/BSD). Do this AFTER fidelity so it codifies the final patch set.
  Fuse APE-spawn (clode-fuse MZ→/bin/sh) already done.

PHASE D FUSE WORKS END-TO-END (2026-07-29): `CLODE_TJS=<cosmo-tjs> clode build` produces a 49.6MB
`quaude.com` APE (cosmo engine + full quaude payload: Claude bundle + node-shim + bytecode) that
BOOTS and runs Claude Code — `--version` → 2.1.218, `--help` prints the full CLI. Fix shipped
(90d59d4, clode-fuse.cjs): the fuse spawns the template engine (to append the payload) and
smoke-tests the result by spawning it; an APE begins with the DOS 'MZ' header so execve rejects it
(ENOEXEC) on non-Windows hosts — detect MZ-magic templates and spawn via /bin/sh (ENOEXEC→script
fallback). REMAINING — RUNTIME: the full mock AGENTIC round-trip SIGABRTs (smoke: "did not complete
the mock round-trip", SIGABRT, empty stdout/stderr) — an abort() in a deeper node-shim path under
cosmo exercised by real agent execution (streaming/tool-use/fs), same CLASS as the boot hang. CLI
paths (--version/--help) and basic -p don't crash. NEXT: reproduce with the mock (startPongMock) +
--debug-to-stderr to find the aborting op, likely another cosmo libc/errno/syscall gap. Then E
(wire the cosmo leg into build-tjs.cjs + tjs-legs.mjs + multi-OS CI). Build-cache note: incremental cmake-on-NFS
under-recompiles (mtime staleness); use `rm -rf build` or Ninja for dev — a non-issue for build-tjs
(builds clean each run). Below: the earlier build-complete characterization.

PHASE B EARLIER — the tjs.com APE BUILDS (2026-07-29). The full txiki tree compiles and LINKS under
Cosmopolitan into a 9.9MB `tjs` Actually Portable Executable that BOOTS (starts running). Every
BUILD-level cosmo gap is solved, all as clean guarded patches: `patches/libuv-cosmo.patch` (libuv
port + 4 misc platform funcs uv_exepath/cpu_info/loadavg/uptime) + `patches/libtjs-cosmo.patch`
(txiki's SIG*-in-static-init fixes) + the cosmo toolchain/compat/prelude + CMAKE_RANLIB=cosmoranlib
(host ranlib can't index cosmo fat archives). Lean profile (mimalloc/ffi/wasm/sqlite OFF); the tjs
CMake target is the STATIC LIB (libtjs_core.a), the executable is `tjs-cli`.
**REMAINING — RUNTIME hang, ROOT CAUSE LOCALIZED (2026-07-29 via cosmo `--strace`):** the tjs.com
APE boots then spins in an infinite loop:
  `openat("tjs:internal/bootstrap", O_RDONLY) → ENOENT`
  `pread(fd=2, 65536, offset) → EBADF`  (repeats forever, offset crawling, position advanced on error)
tjs's module loader fails to resolve the compiled-in builtin `tjs:internal/bootstrap` from the
bytecode registry, falls through to a filesystem/fd load path, and spins on a bad descriptor (fd 2).
NOT missing bundles — `strings tjs | grep internal/bootstrap` = 2, the bundle bytecode C arrays
(src/bundles/c/core/*.c) are compiled in. So it's builtin-module RESOLUTION under cosmo (why the
registry lookup misses → openat), plus a loader bug (the pread-EBADF fallback should fail loud, not
loop). Bisect fact: hang correlates with stdout fd-type (pipe stdout → exits; regular file/\u200b/dev/null/
closed → hang) because the fd table shifts and changes whether the loader lands on fd 2. ROOT CAUSE (2026-07-29, deeper): the hang is `uv_fs_open("tjs:internal/bootstrap")` returning **+2**
(a bogus fd = ENOENT's runtime value) instead of a NEGATIVE error, so `tjs__load_file` (vm.c:917)
accepts fd 2 and spins in the `pread(2)->EBADF` loop. (`tjs:internal/bootstrap` legitimately isn't a
builtin — it's imported by the core bundle and normally load-fails cleanly; the bug is that the
"missing file" error comes back POSITIVE.) Isolated with a standalone `uv_fs_open` probe: returns 2.
PARTIAL FIX SHIPPED (6407bae, in patches/libuv-cosmo.patch): libuv's `UV__ERR(x)` is guarded by
`#if EDOM > 0`, but cosmo's errno macros are runtime symbols so the preprocessor reads EDOM as 0
(VERIFIED) and picks the non-negating `UV__ERR(x)=(x)` → all libuv errors come back +errno. Forced
the negating form under `__COSMOPOLITAN__` in uv/errno.h + uv-common.h. **BUT the probe STILL returns
+2 after that fix** (verified: the fixed macro negates correctly AND fs.c recompiled) — so there is a
SECOND source of the positive result in libuv's fs open path. NEXT: trace libuv `src/unix/fs.c`
`uv__fs_open` / `uv__fs_work` result assignment under cosmo — where does req->result become +2 instead
of -2 (a raw `x = open()` returning the errno? a `result < 0` check that fails under cosmo?). Repro
(fast): the standalone probe `uv_fs_open(NULL,&req,"nope",0,0,NULL)` should be < 0. Then the hang
clears and tjs.com runs. Then Phase C (TLS), D (fuse), E (leg). Below is the earlier characterization:

PHASE B EARLIER (2026-07-29) — the full txiki tree CONFIGURES under the cosmo toolchain and
its CORE COMPILES: quickjs, wurl, txiki's C modules, and the patched libuv all build. Landed:
`scripts/cosmo.toolchain.cmake` (CLODE_COSMOCC, CMAKE_SYSTEM_NAME=Cosmopolitan via
`scripts/cmake/Platform/Cosmopolitan.cmake`, -std=gnu17/_DEFAULT_SOURCE, -isystem cosmo-compat,
force-included prelude, -Wno-error demotions) + `scripts/cosmo-compat/` (sys/syslog.h, net/route.h
aliases cosmo omits; cosmo-prelude.h = u_int, SO_PRIORITY, if_* decls). libuv patch has the CMake
Cosmopolitan source-selection branch. Build via: `--source-only` then apply patches/libuv-cosmo.patch
to deps/libuv, then cmake with the toolchain (-DBUILD_WITH_MIMALLOC/FFI/WASM/SQLITE=OFF, target tjs).
REMAINING for a `tjs.com` (a `patches/txiki-cosmo.patch`): txiki's OWN "constants aren't constant
under cosmo" spots — static arrays indexed by SIG* (src/utils.c `tjs_signal_map`; also signals.c
"modding const structs", mod_os.c, mod_posix-socket.c) must be built at RUNTIME, exactly the class
of the libuv errno fix. Then re-check the libwebsockets tail (SO_PRIORITY handled by the prelude;
watch for more). Then link → run the tjs.com APE.
- Phase C: TLS (mbedtls under cosmo — quaude needs HTTPS to the API; expected easy per getentropy).
- Phase D: zipos-fuse the quaude payload into the APE (/zip/).
- Phase E: wire the cosmo target into build-tjs.cjs + scripts/tjs-legs.mjs; multi-OS CI
  (Linux+Mac+Windows+BSD run the SAME .com); land the libuv-cosmo patch in patches/ once end-to-end.
Design forks for productization: (a) FUSING — APE already uses its tail as a ZIP store (zipos,
`/zip/…`); our quaude trailer-append collides, so embed quaude's payload in the APE zipos instead;
(b) TLS scope for v1 (defer mbedtls, ship lean no-TLS first?); (c) mac Gatekeeper on APE (assimilate
or rcodesign ad-hoc); Windows APE runs unsigned. Spike artifacts live in scratchpad (untracked).

Unmeasured. The cosmo leg needs a cosmo quaude; not built here.

### OPEN — cosmo fidelity has run on 2 of 8 declared run-targets (user, 2026-08-31)

**The user:** "We need to run our cosmo quaude through fidelity on every platform where cosmo can
run. We've only done some of them."

**This is Phase E's unfinished half.** Phase E above already says the goal out loud —
"multi-OS CI (Linux+Mac+Windows+BSD run the SAME .com)". The build half landed; the RUN half did
not, and the gap is exactly measurable because the leg declares its own run-targets.

**The inventory, from `scripts/tjs-legs.mjs:902-940` and `test/fidelity/RESULTS.md`:**

    cosmo-macos-aarch64    tier 0   floor 4/6   B1,B4,C1,G7 (+H1,H3,H4,H7,F6,D6,G2 non-floor)
    cosmo-linux-x86-64     tier 0   floor 1/6   G7 only — the build-pipeline PONG on the ubuntu host
    cosmo-linux-aarch64    tier 0   { tier: 0 } — no date, no note, no row
    cosmo-macos-x86-64     tier 0   { tier: 0 } — "
    cosmo-windows-x86-64   tier 0   { tier: 0 } — "
    cosmo-freebsd-x86-64   tier 0   { tier: 0 } — "
    cosmo-openbsd-x86-64   tier 0   { tier: 0 } — "
    cosmo-netbsd-x86-64    tier 0   { tier: 0 } — "

So the whole "one `.com` everywhere" claim rests on ONE deeply-driven host (an arm64 Mac) plus a
single PONG smoke on the machine that built it. Six run-targets have never executed the binary at
all. The map is HONEST about this — the ledger says it in as many words ("the other seven cosmo
run-targets get nothing from this row", RESULTS.md:175) — but honest-and-empty is still empty,
and cosmo is the one leg whose entire value proposition is the platforms it has not been run on.

**The good news: five of the six already have a rig.** These are not new platforms; they are
platforms this repo already boots for other legs (`scripts/tjs-legs.mjs`):

    cosmo-linux-aarch64    <- linux-arm64-glibc   native arm64 runner (ubuntu-*-arm)
    cosmo-windows-x86-64   <- windows-amd64       windows-latest
    cosmo-freebsd-x86-64   <- freebsd-amd64       vmactions guest
    cosmo-openbsd-x86-64   <- openbsd-amd64       vmactions guest, 7.9
    cosmo-netbsd-x86-64    <- netbsd-amd64        vmactions guest
    cosmo-macos-x86-64     <- NOTHING             no leg in this repo uses an x86-64 macOS runner

So for five of them the marginal ask is "carry the one already-built `.com` into a rig that
already boots, and run the floor rows there" — not "stand up a platform". That is the cheapest
fidelity coverage available anywhere in this repo right now, measured in new infrastructure: zero
for five of six.

**What a run has to actually do, per the ledger's own rule.** The six FLOOR_ROWS, executed on the
run-target's own OS+arch. A build-host PONG earns G7 for the build host and nothing else — that
rule is already written down ("a `.com` smoked on the Linux runner earns the row for
`cosmo-linux-x86-64` and for no other cosmo host", RESULTS.md:42), so the work is per-host by
construction and cannot be short-cut by one green.

**Expect failures, and treat that as the point.** Each of these is a QUESTION this has not
measured, deliberately stated as a question rather than a prediction — no claim about how any of
these platforms behaves belongs here until a run on this machine or a rig says so:

- Does the APE self-extract and exec under each BSD's `/bin/sh` and exec path, in a vmactions
  guest, without an installed APE loader?
- OpenBSD enforces W^X by mount option — does the `.com` run at all in that guest, and does the
  answer depend on where it is written?
- On Windows, does the interactive/TTY path work? The one cosmo TTY bug we HAVE found needed a
  libuv patch (`patches/libuv-cosmo.patch`, the reopen-skip); that fix was found on macOS and has
  never been exercised on the Windows console.
- On macOS x86-64, does Gatekeeper/quarantine block an unsigned `.com` differently than on arm64?
  The leg ships unsigned by design and the release-notes item for that is still open.

A red row from any of these is worth more than the six blanks are now: cosmo's whole claim is
portability, and six unrun targets means the claim is untested precisely where it is boldest.

**Filing note (user asked where this goes):** here, under the Cosmo APE leg, because it is Phase
E's remainder rather than a new initiative. The actual todo list is machine-readable and already
in the tree — every bare `{ tier: 0 }` in that leg's `fidelity` map is one unrun platform, and
`floorCoverage()` derives the tier from RESULTS.md, so a row landing is the only thing that
changes a tier. Nothing else needs to be invented to track this.

Unmeasured. Cosmo fidelity on 6 more run-targets; each needs that OS running the .com.

## Phase 3 — still open (render parity + apicheck v1 + upstream-txiki batch)

M1/M2/agentic Bash under tjs SHIPPED; these remain:
- **M3 (render parity)** — tjs interactive render is byte-heavy (~1.2MB vs node ~8KB/turn,
  redundant full redraws); non-fatal, the last phase-3 milestone. (Overlaps the stale-frames
  runtime bug above.)
- **apicheck v1 → `clode selftest`** — v0 shipped (`scripts/apicheck.mjs`); v1 = the embeddable
  oracle (recording-Proxy coverage %, checked-in golden baselines, a corpus that exercises
  TOOL-USE turns), then wire it into a shipped `clode selftest [--json]`.
- **Upstream-txiki batch** (awaiting go-ahead): the spawn/stream/CLOEXEC patches + the quickjs-ng
  `v`-flag regexp fix + the phase-2 batch + the WIP `txiki-unhandledrejection-no-abort.patch`
  (formalize when patches/ unfreezes). Minor: `process.resourceUsage` still undefined (add when
  a path needs it).

Measured: under the node-shim on the tjs engine `process.resourceUsage` is undefined (2026-11-18).

Unmeasured. M3 render bytes (~1.2 MB vs ~8 KB a turn) and apicheck v1 were not re-measured; a PTY capture of one turn
under each would.

## Endgame — API-surface gate: reference principles (v0 shipped)

`scripts/apicheck.mjs` (v0) runs the seed corpus under node AND tjs and gates on the `[wall]`
miss union + node-vs-tjs divergences (v1/v2 tracked under Phase 3). Load-bearing principles:
- **Oracle principle (for exotic platforms):** where `node` doesn't exist to diff against
  (NetBSD/SPARC), capture canonical/deterministic outputs (exit codes, crypto digests, fixed
  frames) on a reference platform, check them in, and diff the exotic platform against the record
  — this is what catches big-endian divergence.
- **Harness caution (still live):** this env carries `CLAUDE_CODE_BRIDGE_SESSION_ID` (child bundle
  auths via the parent bridge) — strip it to test real subscription auth.

Unmeasured. Principles for the API-surface gate; scripts/apicheck.mjs v0 was not re-run.

## Hermetic test execution — still open (one item)

Curate the live `/doctor` parity allowlist — `e2e-doctor-parity` **test 2 is skipped**. A STRICT
native-vs-clode comparison reds on environment noise, not clode bugs; the goal (user decision) is a
curated allowlist of ignorable areas (Updates, Remote Control, Keychain warnings) that fails on
anything else — the upstream-`/doctor`-format drift signal. Needs: give clode's capture the REAL
render deps (kill wrapping noise), normalize status glyphs in `doctor-parity.cjs parseScreen`,
extend the allowlist, un-skip. Validation needs live captures (Keychain dialogs each cycle) — batch
it. (Related: un-skip `test_tui` #60, TUI-fails-loud-on-missing-ws, once its hermetic per-project
trust-state fixture is rebuilt.)

Unmeasured. e2e-doctor-parity test 2 is live-render gated (CLODE_LIVE_RENDER=1, touches the Keychain); not run here.

## The test suite requires host Node — can't run on clode's own target platforms (2026-07-24)

The suite is `node --test test/*.test.cjs`, orchestrated by `test/run.mjs` off `process.execPath`
(a real node). So the tests can only run where a modern host Node exists — precisely **not** where
clode is aimed. On a target platform (native binary won't run, no modern node) the suite is
unrunnable. Observed on `netbsd11-arm64`: no `node`/`tjs`/`qjs` on the box, `test/.harness` ships
node24 only for darwin/linux/win, so a `bun-shim.cjs` change made for that platform could only be
verified by pushing to CI. Want: run the suite — or a runtime-agnostic subset of the pure-logic
tests (rewriteSnapshot, CLODE_SHADOWS, translators, arg rewriting) — **under tjs/quaude**, so the
shim is validated on the runtimes clode ships to. Blocker: the tests bind to `node:test` + `node:`
builtins; running under tjs needs either a `node:test` shim on the tjs side or a port of the
pure-logic tests to a runtime-neutral harness. Relates to the `tjs-legs.yml` CI leg and the
node-floor squeeze in `LONG-TERM.md`.

Unmeasured. The suite is node:test under test/run.mjs (true by construction); running it on a target platform without
node is the open item.

## Where's `gh auth login` in the bottom status line?

Observed live: the bottom status line doesn't surface the expected `gh auth login` hint. Likely the
same class as the auto-update nudge — status-line content the bundle computes that clode's
environment (or a shim gap) changes. Investigate: reproduce, compare against native, locate where
the bundle builds that status-line item — is the hint suppressed, mis-evaluated (a `gh`/auth probe
behaving differently under the Node host), or rendered and just not where expected?

Unmeasured. Needs a live TUI with gh installed and logged out, against native.

## Store our versions more parallel to how upstream stores binary versions

Upstream keeps versioned binaries at `~/.local/share/claude/versions/<ver>` with a
`~/.local/bin/claude` symlink to the active one. clode's cache (`~/.cache/clode/<KEY>`) keys on the
provider binary — `<ver>` when the path encodes one, else `<basename>-<size+mtime>` — and stores an
`.extractor-sig` so a changed extractor re-extracts. The schemes aren't aligned. Want: make clode's
per-version storage mirror upstream's more directly (a `versions/<ver>` layout with an "active"
pointer), so it's obvious which extracted bundle corresponds to which upstream version, easy to GC
stale ones, natural to diff side by side. Relates to the extractor-fingerprint re-extract and the
cache-key logic in `bin/clode` (`cache_key`).

Unmeasured. A storage-layout direction, not a behaviour.

## Proactively steer the model toward clode's update path (system-prompt nudge) — deferred

Idea, deferred. At launch, have `bin/clode` pass a short `--append-system-prompt` line telling the
model it's running under clode/quaude, that Claude Code here is **managed by clode and updated by
rebuilding** (`clode build`) — not `claude update`/`upgrade`/`npm i -g` — and that the target
surfaces a "newer version available" note (in `/status` + `claude doctor`) when upstream ships one.
The flag feeds the bundle's shared system-prompt builder (`Kn1`). WHY MAYBE-LATER: the
`PreToolUse(Bash)` update-guard (SHIPPED) already denies model-issued update/global-install commands
with a clode-pointing message, and the notify surface tells the human — so the reactive case is
covered and the nudge is lower-value than when first written. Revisit if the model keeps reaching
for upstream update paths despite the guard. Tradeoff: `--append-system-prompt` is last-wins, so a
user's own value would override clode's (the bundle also concatenates a settings `appendSystemPrompt`
inside `Kn1`).

Unmeasured. A deferred idea.

## Windows code-signing / Smart App Control — deferred decision memo (2026-07-04)

**Current call: ship UNSIGNED.** For the unsigned `clode.exe` (and, now, an unsigned win32
`naude.exe`): most Windows users run it today; revisit signing when a real SAC-blocked user reports
it. Who's affected:
- ❌ **Hard-blocked:** Windows 11 with **Smart App Control (SAC) in Enforcement** — checks all
  executables regardless of origin; only signing fixes it, and only once reputation builds (no
  per-file "Run anyway"). SAC auto-enables only on clean/OEM Win11 (never on a 10→11 upgrade).
- ⚠️ **Bypassable warning ("Run anyway"):** Win10 / Win11-without-SAC when the file carries
  Mark-of-the-Web (browser/email download). One click, per file hash.
- ✅ **Runs clean:** Windows 10 (all), Server, any Win11 with SAC Off/Evaluation, AND any Windows
  where the file has no MOTW — fetched via CLI (curl/wget/`gh`/winget/scoop), git, or copied.
  clode's dev audience skews heavily here.
Notes: EV certs no longer bypass SmartScreen; reputation is per (hash+publisher) and ramps over
weeks; CLI installs usually don't set MOTW. Cheapest signing path when worth it: **Azure Trusted
Signing** (~$10/mo, cloud HSM, CI-native, individuals in US/Canada eligible). `scripts/sea-sign.cjs`
is already structured to add a real `signtool sign` on Windows when creds are present — wiring is a
small `release.yml` + `sea-sign.cjs` change behind a secret. **OPEN ITEM:** that Windows `signtool`
wiring, deferred until a user is actually SAC-blocked.

Unmeasured. Needs a Windows 11 box with Smart App Control enforcing.

## node-shim Linux portability (first surfaced by the s390x BE oracle, 2026-07-09)

The s390x-musl leg is the first time the node-shim suite runs against a **Linux** tjs (the pinned
binary is darwin; the qemu guests are NetBSD). The BE oracle proved the engine is big-endian-clean,
but surfaced darwin assumptions the shim bakes in — Linux-portability debt, NOT big-endian bugs:
- **os.constants.signals is a hardcoded darwin table.** The shim returns darwin signal numbers
  (SIGBUS=10) where Linux differs (SIGBUS=7). Fix: per-platform signal tables (linux/darwin/
  netbsd/BSDs) in os.cjs (or constants.cjs). TDD: characterize against host node per-platform.
- **bun:ffi `suffix` hardcodes macOS 'dylib'.** Should be platform-aware (.so Linux/BSD, .dylib
  darwin, .dll Windows) — bun-shim.cjs BUN_BUILTINS['bun:ffi'].suffix. The bunshim test hardcodes
  the macOS extension too; fix both.
- **Audit for other hardcoded darwin assumptions** now that a Linux target exists: library
  extensions, default paths, os.constants.* / signal / errno tables, DYLD_* vs LD_* env handling.
  Sweep libexec/node-shim/** and libexec/bun-shim.cjs.
Not matrix-blocking (the BE oracle scopes these out); about node-shim FIDELITY on Linux, which the
shim-fidelity gate should grow to cover once a Linux tjs is a first-class local build target.

Measured: libexec/node-shim/modules/os.cjs:111 takes `signals` from the engine's constants (EC.signals), and
libexec/bun-shim.cjs:1619 picks the bun:ffi suffix by platform (dll, dylib, so). CORRECTED: the first two bullets are
fixed; the audit bullet stays open (2026-11-18).

Unmeasured. The broader darwin-assumption audit was not done; the shim tests run under a Linux tjs (linux-x64-pty) are
its measure.

## ★ OPEN — MCP over SSE POSTs to `/[object Object]` under quaude (2026-08-06)

**Symptom.** With an `{"type":"sse"}` MCP server, quaude opens the stream fine and
receives the `endpoint` event, then POSTs its JSON-RPC to a path that is a
STRINGIFIED OBJECT. Straight off the server's wire log:

```
<< GET  /sse?_=1786022754527
<< POST /[object%20Object]   {"method":"initialize",...}
```

The upstream binary against the SAME server completes `initialize` -> `tools/list`
-> `tools/call` and returns the needle. So the transport works; ours mis-builds the
POST URL.

`new URL('[object Object]', 'http://h/sse')` resolves to exactly `http://h/[object
Object]`, so the value handed to the URL constructor was already an object — i.e.
the `endpoint` event's `data` is not the string the parser expects.

**ELIMINATED with evidence — do not re-chase:**
- `new URL(rel, base)` with a STRING base and with a URL-OBJECT base: identical to
  node.
- `URL.parse(rel, base)` (the static form): present and identical to node.
- `fetch()` response-body chunks for the SSE stream: byte-identical to node
  (`Uint8Array`, decodes to `event: endpoint\ndata: /messages?sessionId=probe`).
- `TextDecoderStream` / `TransformStream` via `pipeThrough`: yields the same
  STRING chunk as node.
- `EventSource` is undefined in node, engine, and shim alike, so the bundle parses
  the stream itself — this is not a missing-global problem.

**Where to look next:** whatever turns a parsed SSE event into the endpoint value.
Everything BELOW that (stream bytes, decode, URL resolution) is proven equivalent,
so the divergence is in the event-object shape the bundle's own parser builds —
likely a `MessageEvent`/event-record field that is a string under node and an
object under the shim. Instrument the value passed to the URL constructor rather
than re-testing the layers above.

**Severity.** MCP/SSE is unusable under quaude; MCP over stdio (fixed 2383de2) and
over HTTP (fixed fc54ae9) both work now. Bundle references: http 314, stdio 136,
sse 94, ws 24 — so SSE is the last common transport still broken. ws is untested.

Measured: `node scripts/mcp-transport-probe.mjs <quaude> --transport=sse` with a quaude built from b4eb2f5
(darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): PASS, `POST /messages?sessionId=probe` on the wire.
CORRECTED: this entry is FIXED (97f12ea, MessageEvent's init dict), not open; `--transport=ws` with the same quaude:
nothing arrived, INCONCLUSIVE (see the MCP-over-WebSocket entry) (2026-11-18).

## ★★ P0 — bundle 2.1.243 BROKE THE EXTRACTOR; `clode build` fails for anyone on it (2026-08-24)

**Found mid-release, by a release dry run.** Upstream published 2.1.243 while dry run 3
and 4 were minutes apart, and 19 legs failed at once.

    2.1.241: extracts OK (28,255,317 bytes)
    2.1.243: EXTRACTION FAILS
      clode: build: extraction failed: no block named entrypoints/cli.js;
             bundle format may have changed (largest candidate was 665 bytes).
             Refusing to guess.

Both are valid Mach-O arm64 binaries that report their own `--version`. Tested with the
CORRECT platform binary each time, so this is NOT the provider-selection bug below —
the packaging changed. Size went 325,055,632 → 361,529,696 bytes.

**Why this outranks the cross-build DOA.** `clode build` extracts from whatever `claude`
the user has. Anyone on 2.1.243 fails immediately, on every platform, native AND cross.
The DOA affects `--target` users only. This is the [[bundle-bumps-add-node-api-reads]]
pattern again, in its most severe form: upstream can kill quaude with no repo change.

No open claim: the 2.1.243 extractor P0 is RESOLVED (92058a3), recorded in the entries below.

### RESOLVED 2026-08-25 (92058a3) — clode builds from the code-split bundle

    clode: fused /tmp/b245/quaude (60149146 bytes)
    clode: smoke: PONG round-trip ok, attest ok

Verified beyond the smoke on darwin-arm64: `--version` reports 2.1.245, `--help`
renders, a real `-p` turn reaches the login prompt (so settings, workspace trust and
auth all work), and `--quaude-attest` verifies every member.

How, in one line each — none of it rewrites upstream's bytes:

- `libexec/bun-graph.cjs` decodes Bun's module table (`base = trailer - 32 - byteCount`).
- `libexec/bun-graph-plan.cjs` orders the graph topologically and generates one shim per
  bare specifier.
- `transformGraph` applies clode's hooks across the graph, exactly-once ACROSS modules.
- The engine compiles each module AS IT IS (`tjs.engine.compile` already passes
  JS_EVAL_TYPE_MODULE); the loader deserializes all and evaluates only the entry.
- Four engine/shim walls, each found by BUILDING rather than reasoning: import.meta
  resolved by name instead of identity, `import.meta.url` not a `file://` URL, namespace
  imports needing declared exports, and eager shim reads tripping walls on import.
- The PRELUDE (globalThis.Bun + __clodeCheckUpdate) rides as its own member, since a
  graph has no single text to prepend to.

**Still to verify: every platform other than darwin-arm64.** The engine patch has only
been compiled here, and the graph path — 41MB of bytecode, 1459 modules deserialized at
boot — has never run on NetBSD, Windows, Solaris or Haiku. Watch startup cost and memory
on the small legs, and the interaction with canonical-LE on big-endian.

---

**ORIGINAL STOP-SHIP, kept for the reasoning:**

**DO NOT TAG A RELEASE UNTIL WE HANDLE THE FORMAT.** (User, reaffirmed 2026-08-25.)

The ORIGINAL reason written here was "a release built against 2.1.241 would ship a clode
that cannot build from current upstream". **That reason is now factually wrong** and is
corrected rather than deleted, because the decision it supported still stands on better
grounds.

What is actually true (verified 2026-08-25 by `npm view ... dist-tags`):

    stable: 2.1.231     latest: 2.1.241     next: 2.1.245

`latest` is 2.1.241, which carves fine — so stable users are NOT broken today, and
2.1.243 has been withdrawn from both `latest` and the public changelog. I read that as
"the release is unblocked". The user disagreed, and was right:

> "I do not agree. The release is blocked. We know we do not handle this format and it's
> already been out there as latest"

**The reasoning that matters:** 2.1.243 WAS `latest` — that is how it turned 19 CI legs
red in the first place. A dist-tag can flip back the day after we ship, with no warning
and nothing we control. "Not currently latest" is a snapshot, not a property. Shipping a
clode we KNOW cannot build the format upstream has already released once means the next
flip breaks every user who took our release, and it looks like we caused it.

And the change is not reverted, only staged: **2.1.245 on `next` has the same shape**
(1385 bare-ESM modules, 12420 static chunk imports — verified by running the extractor
against it). Users who set `autoUpdatesChannel: next` are broken RIGHT NOW.

So the gate is not "is it latest today" but "can clode build the format upstream ships".

**Reproduce:**

    npm i -g --prefix /tmp/npm243 @anthropic-ai/claude-code@2.1.243
    P=$(npm_config_prefix=/tmp/npm243 node scripts/find-provider.mjs)
    node libexec/extract-claude-js.cjs "$P" /tmp/out.cjs      # fails
    # same with @2.1.241 -> succeeds

Unmeasured. The darwin-arm64 build from the code-split bundle is RESOLVED (92058a3), but this entry's own "Still to
verify: every platform other than darwin-arm64" is open: a quaude from the code-split bundle has not been run on
NetBSD, Windows, Solaris or Haiku here. A build and a mock turn on each (the NetBSD VM first) would measure it.

### DIAGNOSED 2026-08-24 (22f197f) — it is Bun CODE SPLITTING, not compression

**The zstd hypothesis below was WRONG, and I put it there.** Both binaries contain
exactly 25 zstd magic frames (`28 b5 2f fd`), all in the same 62–65MB region, identical
in both — they are Bun's own zstd library constants. The npm platform package ships the
raw uncompressed binary in both versions. The changelog's "75MB instead of 340MB" is the
NATIVE INSTALLER's download channel, not this artifact, which is exactly why the npm
binary GREW (325,055,632 → 361,529,696) instead of shrinking. That size discrepancy was
visible from the start and should have killed the hypothesis before an agent had to.

**What actually changed.** Decoding the Bun standalone module graph in both (trailer
`\n---- Bun! ----\n`; the 32 bytes before it are
`{u64 byte_count, u32 modules_off, u32 modules_len, u32 entry_point_id, …}`; 52-byte
module-table entries — `780/52 = 15` and `72332/52 = 1391`, both exact):

| | 2.1.241 | 2.1.243 |
|---|---|---|
| modules in graph | 15 | **1391** |
| entry_point_id | 0 | **801** |
| entry contents | **28,252,504 B** | **19,949 B** |
| entry first bytes | `// @bun @bytecode @bun-cjs\n(function(exports, require, modul…` | `// @bun @bytecode\n// Claude Code is a Beta product…` |
| bare `// @bun @bytecode` modules | 1 | **1383** |
| `"/$bunfs/root/chunk-*.js"` specifiers | 0 | **110,101** |
| static `from"…"` / dynamic `import("…")` | 0 / 0 | **12,416 / 1,039** |

The entry is now bare ESM with no CJS wrapper — ~20KB of imports that ends
`let{main:gt}=await import("/$bunfs/root/chunk-sypcjjyb.js");…await gt()`. The 28MB CLI
lives in 1383 `chunk-<hash>.js` ESM modules.

**Why `strings` found nothing:** at offset 62,911,598 in 2.1.243 sits Bun's own
format-template string table, which literally contains
`// @bun @bytecode @bun-cjs\n(function(exports, require, module, __filename, __dirname) {`.
Those two stray unnamed ~600-byte blocks are the ENTIRE result of `carveBlocks` on
2.1.243 — they are the "largest candidate was 665 bytes". Real payload names live in a
packed, NUL-free name table
(`…/chunk-1r8fj9eb.js/$bunfs/root/src/entrypoints/cli.js\0`).

**This is not fixable by a carve, and we did not fake one.** There is no single CommonJS
module to extract. Relinking 1391 ESM modules into one `require()`-able file needs scope
analysis, live bindings and dynamic-import handling — a textual approximation is exactly
the wrong answer that `pickEntry`'s refusal exists to prevent. Carving any one block
would boot and then die at the first missing chunk.

**Measured groundwork for the real fix** (measured, not assumed):

- all 1381 carved chunks pass `node --check` as ESM — **0 syntax errors**, so the
  next-NUL boundary is still correct for the new shape
- the static import graph is a **DAG (0 back-edges)**
- **20,070 distinct export names, only 51 collisions** (esbuild renames globally)
- **0 confirmed top-level-await** modules of 1055 conclusively checked (326 inconclusive)

So both "emit the graph as linked ESM files on disk" and "write a real relinker" are
live options. Choosing between them is an architecture decision and belongs to the ★★★
overhaul, not to a hotfix.

**Landed with the diagnosis (22f197f):** `extract-claude-js.cjs` still refuses, but now
names the shape (fires only when BOTH signals are present, so 2.1.241 with zero
specifiers cannot false-positive); output on supported bundles is byte-identical
(2.1.241 → `e87057b7…d123a`, 28,255,317 bytes). Plus
`test/extract-bundle-format.test.cjs` — synthetic fixtures in both shapes and a
real-provider gate, verified passing on 2.1.241 and failing on 2.1.243. NOTE: `npm test`
installs no provider, so that gate SKIPS there; it bites only in CI jobs that set
`CLODE_PROVIDER_BIN`. The durable tripwire is the drift check below.

No open claim: the diagnosis of the P0 above (Bun code splitting), resolved by 92058a3.

### ★ THE WORSE BUG: the daily ratchet was GREEN through all of this (FIXED 22f197f)

`scripts/upstream-drift-check.mjs` reported `OK — all 5 anchors present` against
2.1.243 — a bundle `clode build` cannot touch. Verified by running it. The cause is
structural, not a typo: `inspect-claude-bundle.cjs` scans the WHOLE binary for anchors,
and 2.1.243 still contains all that JS as plain text, just in 1383 uncarvable chunks.
**Every check we had asserted something about the CONTENT of the bundle; none asserted
that clode could still GET the content.** A ratchet that stays green through a P0 is
worse than no ratchet — it certifies the break.

Fixed by asserting the one fact every hook depends on: a CJS block named
`entrypoints/cli.js` exists (`inspect --json` already emitted `bun_cjs_blocks`). Proven
green on 2.1.238 and 2.1.241 (darwin AND musl), red on 2.1.243. The general rule, now
written into that file's header: **prefer checks that fail when the product stops
working over checks that confirm a string is still present somewhere in 340MB.**

No open claim: FIXED 22f197f.

### Also found: `patchUpdateHint` has been silently skipping since at least 2.1.210

`grep -c 'npm i -g @anthropic-ai/claude-code'` = **0** on 2.1.210, 2.1.218, 2.1.241 AND
2.1.243. That anchor is not in the drift-check `ANCHORS` list, so nothing ever noticed.
Unquantified how long it has been dead or what users lose. Add it to `ANCHORS` — after
determining what the current upstream text is, so the re-pin is real and not a deletion.

Measured: `grep -n update_hint_anchor_present scripts/upstream-drift-check.mjs` (line 156): the drift check now has an
update-hint anchor row. CORRECTED: the anchor is no longer missing from the drift check; whether the hint rewrite
applies on 2.1.283 was not driven (2026-11-18).

### The upstream release notes explained it, and nothing pointed us at them

**2.1.243's own changelog pointed at the area**, and I found it only because the user
asked whether we look. Read it as a POINTER, not an explanation — taken literally it
sent me to compression, which was wrong (see the diagnosis above):

> "Improved native install and auto-update download size: the binary is now
> **zstd-compressed** (about 75 MB instead of 340 MB on Linux x64)"
> "Improved memory usage of native builds: **code is now loaded on demand** instead of
> keeping the whole bundle resident"
> "about 2 MB smaller by **storing the bundled skill and prompt text more compactly**"

When 19 legs went red I went straight to byte-diffing two binaries. The answer was in a
public changelog the whole time.

**We are not without machinery — it is aimed at the wrong moment.**
`libexec/clode-update.cjs:159` already "surfaces Anthropic's direction-of-travel signals
(release-note lines + bundle markers)" and, in a source checkout, writes a reviewable
`signals/<ver>.json`. Three problems:

1. **It fires on `clode update`** — a user-facing action — not when a bundle bump breaks
   CI, which is when the question actually gets asked.
2. **Its output is not kept.** There are 9 `signals/*.json` on disk and exactly ONE is
   tracked in git. The evidence is captured and then thrown away, so nobody can look
   back at what upstream said around a break.
3. **Nothing connects "CI broke after a bundle bump" to "read the release notes".** The
   upstream-drift job boot-smokes a leg daily, which detects breakage but says nothing
   about WHY.

**What would have caught it:** the daily upstream-drift job already knows the bundle
version it tested. Having it fetch and diff the upstream changelog between the last-known
and current version — and print the delta on failure — turns "19 legs are red" into "19
legs are red, and upstream says the binary is now zstd-compressed". That is a small
change to a job that already runs.

**Caveat learned the hard way:** the delta is a LEAD, not a diagnosis. The zstd line
above is a true statement about a different artifact that would have sent the next
person down the same wrong path. Print it as context to investigate, never as a cause.

This belongs to the ★★★ overhaul under "what we can DETECT", not just what we can build:
upstream has now broken us twice with no repo change ([[bundle-bumps-add-node-api-reads]]
was the first, `os.constants.errno` in 2.1.238), and both times we found out by accident.

Unmeasured. A process finding (read upstream's release notes); nothing reads them automatically, not re-checked.

### Fixed while finding it (both real, both mine)

1. **Three files still had hand-rolled provider lookups** — `.github/actions/build-leg`
   (x4), `naude-cross.yml` (x4), `upstream-drift.yml` (x1) — despite my claiming "one
   home" when I converted ci.yml. 2.1.243 ships `bin/claude.exe` INSIDE the wrapper, so
   `find … | head -1` yields a WINDOWS binary first and every Linux/macOS leg picked it.
   All nine sites now use `scripts/find-provider.mjs`, which ranks by platform.
2. **The ratchet had a hole**: `test/find-provider.test.cjs` checked only `ci.yml`. It
   now walks all of `.github` — and that widening is what found the two files I missed.
   A ratchet that covers one file is a ratchet with a hole.

No open claim: both fixed (find-provider at all nine sites; test/find-provider.test.cjs walks all of .github).

## RESOLVED — the API-surface gate's "25 items to triage" was the instrument (2026-08-25)

Filed earlier today as real work: with the graph runner in place the gate ran again and
reported 25 `Bun.*` uses with 9 unaccounted, 4 missing external modules, and — the part
that mattered — THREE hooks MISSING/AMBIGUOUS, including a claim that `<target> update`
would install upstream Claude Code over the binary. That is the behaviour this release's
changelog says we fixed.

**None of it was true. All nine hooks had applied.** inspect-claude-bundle scans for
literal code fragments, and a graph runner carries upstream as ONE JSON string where every
`"` is `\"`. It was reading JSON and comparing against JavaScript. The three hooks that
"failed" are exactly the three whose patched markers contain a double quote:

    await globalThis.__clodeCheckUpdate("
    switch("clode-managed-target"){case"npm-local":
    globalThis.__clodeWsUnavailable)return"

The other six passed, and that is what made it convincing: a PARTIAL failure reads as
"some hooks did not apply" rather than "this tool cannot read this file". I nearly went
looking for the product bug it described.

Fixed by decoding the envelope before analysing (`decodeGraphRunner`), so every existing
check sees real code. `inspect --strict` is clean on 2.1.245 and the gate passes. Two
tests pin it, including a refusal for a file that claims the marker and carries no graph —
falling through to scan the envelope is the whole defect.

**The lesson is the one already written down and still not automatic:** check the
measuring device first. [[instruments-lie-check-them-first]]. The tell was available
before any investigation — the extractor reports every hook it fails to apply, and it had
reported nothing.

**SECOND DATA POINT, 2026-08-26: netbsd-amd64 hung the same way.** 54+ minutes with every
other job green, against 19 successes spanning 2.3-5.6 minutes. Same shape as dragonfly
that morning: a leg that installs guest packages from a third-party repo, stalling rather
than failing. Two hangs in one day, both in package-installing legs, is no longer a
coincidence worth waiting on — it is the recurring outage this item exists to remove.

**Timeouts are now measured, not defaulted**, on every fast package-installing leg
(netbsd/freebsd/openbsd/omnios/midnightbsd/dragonfly amd64 = 20 minutes against maxima of
2.8-5.6). That BOUNDS the damage; it does not fix the cause. Pinning is the fix.

**REFRAMED 2026-08-27 — the choice is THREE-WAY, and pre-baking is probably the winner.**
The user: "instead of pinning, maybe there's a facility for pre-baking for images with
packages already installed? If that's better." There is, and it likely is.

`VM_PRE_INSTALL_PKGS` in the vmactions builder confs (e.g.
`vmactions/freebsd-builder/conf/freebsd-16.0.conf`) bakes packages into the image at build
time — today it carries `tree`, `rsync`, `fusefs-sshfs`. Our five tools could sit beside
them.

**Why that beats pinning on the merits:** pinning makes the install RELIABLE; pre-baking
REMOVES it. No dependency closure to size, no per-manager offline-install path across six
package managers, no miss to handle, nothing fetched at build time at all. Every mechanism
the pin store needs exists only because an install still happens.

**Three shapes, with their costs:**

1. **Upstream it** — PR the tools into each builder's conf. Cheapest if accepted, and
   almost certainly declined: those images are general-purpose and `cmake`/`node` are our
   build deps, not theirs.
2. **Fork the builders, publish our own images** — full control, pin by digest, zero
   runtime fetch. But it is eleven image pipelines, hundreds of MB each, and we would own
   the base-OS refresh cadence. NOTE THE TRAP: Haiku moved to vmactions precisely BECAUSE
   cross-platform-actions had no beta6 image. Fork, and we become the party who owes an
   image when Haiku ships beta7.
3. **Bake once into a layer we own** — boot the stock image, install the five packages,
   snapshot, reuse. Pre-baking without forking the builder, and the same artifact shape as
   the templates blob we already ship. Probably the target.

**PHASE 1'S MEASUREMENT STILL DECIDES, and its question is now bigger.** It was "how big a
pin store?"; it is now "is the content small enough that pinning is simpler than baking?".
Small closures favour pinning; large ones favour baking decisively, because image size
stops mattering once the alternative is fetching that same content on every run. Do not
pick before the numbers.

Unmeasured. RESOLVED as an instrument defect; its closing pin-vs-bake question ("do not pick before the numbers") is
open and unmeasured.

## ★★ Our own package pins — stop betting a release on 13 third-party repos (2026-08-25)

**The user, on the dragonfly hang:** "I wonder if it's a package-repo communication
problem. In which case like with Haiku I wonder if we should start having our own tiny
package mirrors with the handful of things we need."

**Confirmed for the earlier failure the same day**, which was not a hang but this:

    Updating Avalon repository catalogue...
    pkg: An error occurred while fetching package: No error
    repository Avalon has no meta file, using default settings
    Unable to update repository Avalon
    Error updating repositories!                          -> exit 3

Same step as the 68-minute hang later that day, so the hang is plausibly the same fetch
failing to RETURN rather than failing to work.

**THE EXPOSURE IS 13 LEGS, and the thing they need is tiny.** 13 of the legs in
scripts/tjs-legs.mjs install guest packages, and the distinct set across all of them is
essentially five things wearing different names per platform:

    cmake (8)  gmake (8)  bash (8)  node (6)  git (5)
    ... plus omnios/IPS spellings: developer/build/cmake, developer/versioning/git,
        developer/build/gnu-make, runtime/nodejs, shell/bash

So every release is 13 independent bets that someone else's repo is up, answering, and
still carrying the version we asked for. The code already knows the last part is false —
`(2026Q1 will eventually be pruned from the mirror)` is a comment in build-leg today.
This is the same class as the Haiku blocker: our build depends on hosting we do not own
and cannot fix. See [[haiku-image-guest-is-superseded]].

**RECOMMENDATION: pin, don't mirror.** Mirroring whole repos means per-platform catalogue
formats, signing, and pruning — a lot of surface for five packages. Instead:

1. **A package PIN store**, one per leg: the exact package files that leg installs, with
   sha256, fetched once and kept in durable storage we control. The templates blob is
   already exactly this shape (one blob + manifest + range fetch, `CLODE_TEMPLATES_BLOB`
   for offline), so it is a pattern this repo has already proven rather than a new idea.
2. **Populate deliberately, never during a release.** A separate job refreshes pins and
   is ALLOWED to fail loudly; a release build installs from pins only. Today the fetch
   and the build are the same step, which is why a repo outage is a release outage.
3. **Fail loudly on a miss**, naming the package and how to repopulate — never a silent
   fall back to the network mid-release, which would restore exactly the flakiness this
   removes.
4. **One mechanism for all 13**, per [[solve-it-portably-not-per-platform]]. The per-leg
   package NAMES already live in tjs-legs.mjs, so the input is a single source already.

**Second prize, if the above is too much for now:** cache the fetched packages by
leg+package-set. Cheaper, and it makes a repeat build immune — but GitHub cache eviction
means a cold release still rides on upstream, so it fixes the common case and not the one
that matters. Worth stating so the choice is deliberate rather than accidental.

**A pin store also buys reproducibility**, not just uptime: today two builds of the same
commit can install different package versions and we would not know. That is a fidelity
question hiding inside an availability question.

Unmeasured. A direction (our own package mirrors); not a behaviour.

## dragonflybsd-amd64 hangs, and its 90-minute default timeout hides it (2026-08-25)

MEASURED across 25 recent runs: a healthy dragonfly leg finishes in **2.8-5.9 minutes**
(n=9 successes) and a genuine failure lands in ~1.4. The leg declares no `timeout` in
scripts/tjs-legs.mjs, so it inherits the 90-minute default in tjs-legs.yml — and one
observed job ran 160 minutes.

It hung THREE TIMES today. On the 2026-08-25 release-gate run it sat at step 4
(`build-leg`) for 68+ minutes with every other leg green, and because the oracle and
Windows jobs are `needs: tjs`, they had not even been CREATED. One flaky VM leg was
holding the whole verdict, and the only way to learn that was to compare elapsed time
against history by hand.

**Two separate to-dos, and the second is the durable one.**

1. Find out WHY it hangs. It hangs before producing log output we can read (GitHub does
   not serve logs for an in-progress job), so the first move is making it say something:
   a heartbeat, or `set -x` in the guest bootstrap, so a hang has a last known position.
   Suspect the same mirror flakiness that failed it earlier today, but that is a guess
   and should be labelled one until measured.
2. Give it a timeout matched to its measured behaviour — 20 minutes is >3x the slowest
   success. A 90-minute ceiling on a 6-minute job does not report a hang, it just delays
   the report by 84 minutes, and everything downstream waits. Check first whether any
   success in the sample was a COLD cache build; if cold builds are legitimately longer,
   the number should cover those, not just the warm case.

Generalises past this leg: **no leg should inherit a default timeout an order of magnitude
larger than its measured runtime.** That is a silent-until-late failure mode across the
matrix, and it is the kind of thing a per-leg `timeout` field derived from observed
duration would fix everywhere at once. Related doctrine:
[[ci-job-is-to-tell-the-truth]] — a check that takes 90 minutes to tell you what it knew
at minute 7 is not telling the truth promptly.

NOT LANDED YET, deliberately: changing CI config now would cancel the in-flight
release-gate run, which is 29/30 green.

Measured: scripts/tjs-legs.mjs's dragonflybsd-amd64 leg declares `timeout: 20` with the 2.8-5.9 minute measurement
beside it. CORRECTED: "NOT LANDED YET" no longer holds, the timeout landed; the hang itself (the package repo) needs
the leg (2026-11-18).

## vm.SourceTextModule / vm.SyntheticModule — JS tool-plugins on quaude (2026-08-26)

**Decision: BUILD IT.** The user, asked whether this should work on quaude or be left to
naude: *"Beats me how to decide that, beyond 'yes I always want to match upstream
behavior'."* Matching upstream is the default; see [[match-upstream-by-default]]. My
question was the mistake — cost is an argument about sequencing, not about scope.

**What upstream does with it.** Exactly one module (`_831.js`) uses these, and it is the
JAVASCRIPT TOOL-PLUGIN SANDBOX: `createContext({__proto__:null}, {codeGeneration:
{strings:false, wasm:false}})`, then `SourceTextModule` / `SyntheticModule` with
`initializeImportMeta`, `importModuleDynamically`, and an explicit `importRefusal` for
anything outside the plugin's own folder. Its strings are `tool.register`,
`tool.describe`, `PermissionRequest`, `permissionMode`, `"resolves outside the plugin's
folder"`.

**Scope, measured, because I first got this wrong out loud:** 81 modules mention plugins;
**2** import `vm`. Commands, agents, hooks, skills and marketplace manifests never touch
it. What is unavailable today is specifically a plugin that REGISTERS TOOLS BY RUNNING
JAVASCRIPT — not plugins.

**Also not new.** 2.1.245 has the identical single use of each. We only saw it when the
oracles came back to life after the code-split extraction was fixed — a standing gap
surfacing the moment its instrument worked again, which is the argument for the oracle.

**MOST OF THE WORK IS ALREADY DONE, which I also got wrong out loud.**
`libexec/node-shim/modules/vm.cjs` provides Script, createContext, isContext,
runInThisContext, runInContext, runInNewContext and compileFunction with REAL per-context
isolation, via the `__tjs_vm` primitive in txiki's `src/mod_vm.c`: each context is a child
JSContext with its own global on the shared heap. The isolation primitive — the part that
would have been genuinely hard, and the part that MUST be real because this is a security
boundary — exists and ships.

**DECIDED 2026-08-26: NOT in 0.20260825.1; first item of the next cycle.** Not a scope
retreat — it is an ENGINE change, and that is the whole sequencing argument. `mod_vm.c` is
ours (added by `txiki-vm-context.patch`), so touching it rebuilds tjs on every leg, cuts
new templates, and moves the engine-RECIPE identity — invalidating a full day of matrix
green. Shipping without it regresses nothing: 2.1.245 has the identical usage, so this gap
predates the release. Writing a new security boundary in C and shipping it the same night
is the one sequencing worth refusing.

**THE CRUX, traced rather than guessed.** `__tjs_vm` exposes create / setGlobal /
getGlobal / run, and `run` evals a SCRIPT (`JS_EVAL_TYPE_GLOBAL`) in the child context.
`tjs.engine.compile` compiles a MODULE but only in the main context. So there is no way to
get a module record into an isolated context today, and that — not the sandbox — is the
missing primitive.

**The design that avoids the hard part.** Node's linker is async; quickjs's module loader
is synchronous, and mapping one onto the other looks like the blocker. It is not, because
WE own `.link()`: run the async linker to completion in JS first, collect every resolved
source, then compile them into the child context in dependency order. quickjs checks its
loaded-module list before calling the loader, so the imports resolve with no loader
callback at all — exactly the trick libexec/bun-graph-plan.cjs already relies on for the
main graph. New C needed: `compileModule(wrapper, source, identifier)` and
`evaluateModule(wrapper, mod)` on the child context, plus reaching the existing
import.meta-by-identity patch into that context for `initializeImportMeta`. Roughly 150
lines, plus the JS layer.

**What is actually missing** is the ESM module-record layer over it:

- `SourceTextModule(source, {context, identifier, initializeImportMeta,
  importModuleDynamically})` — compile in a CHILD context, expose the link/evaluate
  lifecycle and `status`.
- `SyntheticModule(exportNames, evaluateCallback, {context, identifier})`.
- The linking protocol: upstream resolves imports itself and returns module objects, so
  `link(linker)` must call back and accept our records.

**The one thing NOT to do**, stated because it is the tempting shortcut: implement these
over our ordinary module machinery in the MAIN context. It would pass a smoke test and
run plugin code with full host access, no codeGeneration restriction, and no import
refusal — a sandbox that is not one, failing silently. A wall is better than that.

Until it lands the wall is honest: a real use throws `node:vm SourceTextModule not
implemented`. It is no longer reported as an exercised wall on ordinary turns — see the
probe/wall split in libexec/node-shim/loader.cjs.

Measured: under the node-shim on the tjs engine, merely READING `require("vm").SourceTextModule` throws `node-shim:
vm.SourceTextModule not implemented` (node 24 without --experimental-vm-modules answers undefined). CORRECTED: the
wall's text is "node-shim: vm.SourceTextModule not implemented", and a feature probe (`typeof vm.SourceTextModule`)
throws too, not only "a real use" (2026-11-18).

## ANSWERED — Windows 8.3 paths: upstream refuses them, and so do we (2026-08-26)

**Filed hours earlier as an open question — "does real Claude Code refuse a short-path cwd
too, or is our path resolution diverging?" — with a note not to close it on the strength
of a green CI run. It is now answered, by reading the refusal instead of theorising about
it.** The tool_result says, verbatim:

    "Claude requested permissions to write to
     C:\Users\RUNNER~1\AppData\Local\Temp\p3-agentic-*\edit-target.txt, which contains
     a suspicious Windows path pattern that requires manual approval."

**It is upstream's own security heuristic**: Claude Code refuses a Windows path containing
`~` without manual approval, and `RUNNER~1` is an 8.3 short name. quaude reproduced that
refusal faithfully. There is no divergence, nothing to implement, and the containment
theory in the original entry was wrong.

**Two corrections worth keeping**, because both were mine and both cost a CI cycle:

1. I diagnosed "resolved file path vs unresolved cwd" from the shape of the failure
   without reading the whole message — the sentence naming the real cause was there,
   truncated in my own grep.
2. My first fix used `fs.realpathSync`, which does NOT expand 8.3 short names. It failed
   on Windows identically, still reporting `RUNNER~1`. `fs.realpathSync.native` asks the
   OS for the canonical path and returns the long form.

**Kept as a note, not a to-do:** anyone running quaude on Windows from a directory with
`~` in it will hit the same manual-approval prompt — exactly as they would with upstream
Claude Code. That is fidelity, and it is the answer this entry was opened to get.

No open claim: ANSWERED 2026-08-26, upstream refuses 8.3 paths too.

## ENGINE BUG — evalBytecode on a COMPILED module aborts; only a deserialized one is safe (2026-08-25)

Found while building the graph runner. Compile a large ES-module graph in-process and hand
`tjs.engine.evalBytecode()` the freshly COMPILED entry, and the engine dies with SIGABRT
and no diagnostic. Round-trip the same object through `serialize` -> `deserialize` first
and it runs. Reproduced repeatedly on darwin-arm64 with the real 2.1.245 graph (1432
modules); `--version` survives it and `-p` does not, so it is size- or depth-dependent
rather than categorical.

The runner therefore does what the fuse worker does — compile, serialize, deserialize —
and says why at the call site. THAT IS A WORKAROUND, NOT A FIX, and it costs a
serialize/deserialize pass over the whole graph on every start (measured: about 4s for
2.1.245 on this box, versus a quaude's near-instant bytecode load).

Worth chasing because it is an ENGINE defect we are papering over, and because the fact
that a compiled module and a deserialized one are not interchangeable is exactly the kind
of asymmetry that will bite somewhere else. Minimal repro to build first: N trivial ES
modules compiled in dependency order, evaluate the entry, bisect on N.

Related and probably the same asymmetry: a directly-compiled, never-evaluated module gets
NO import.meta at all (not even `url`), while a deserialized one does — see
test/graph-runner.test.cjs, which pins the runner's own workaround for that.

Unmeasured. The large-graph abort needs the real graph through compile + evalBytecode without the round trip; the
small case is measured in the evalBytecode entry below.

## ★★★ NEXT: a clear, clean, well-factored, fully cross build (2026-08-24)
### RESOLVED 2026-08-27 — "if we ship it, CI gates it" is now a property, not a list

The push-CI/tag-release divergence item asked for this and it is done for the CI-coverage
half. `CI_EXEMPT` in test/tjs-legs.test.cjs is EMPTY: every OS with a publishing leg is
exercised on push, with no name allowed through.

Both former entries were removed the same day. **haiku** returned to publish:true on the
vmactions/beta6 backend. **openindiana** gained `ci: true`, which it had never had — it was
release-only, so nothing touched it between tags and an image or package-repo drift would
have surfaced DURING a release. On the day this changed, three third-party package repos
misbehaved, which is exactly how that goes wrong.

Both also had an inert `'soft-fail': true` that both tiers stripped from publishers. Inert
until `publish` came off, at which point it would have silently softened a gate. Removed
from both.

**The lesson is the recurring one:** the test's own comment argued at length that
openindiana "should not be exempt at all" and then exempted it by name. A rule that
argues against its own exemption is a rule enforced by a list. Verified: a publishing leg
with `ci: false` now turns the gate red.

**Still open in the parent item:** the release tier publishes assets the push tier never
builds in other respects (the 11 published-but-not-CI-gated legs counted on 2026-08-25 are
now fewer, but the two matrices are still derived separately). This entry closes the
CI-coverage hole, not the whole divergence.

No open claim: RESOLVED 2026-08-27 for the CI-coverage half; the rest is "Rationalize the push-CI and tag-release
matrices" below.


### The case for explicit dependencies: naude broke and only CI could tell us (2026-08-25)

**The user, on being shown that three oracle jobs went red for a reason found locally
twenty minutes earlier by accident:** "Feels like another reason to need CMake and have
explicit dependencies and build steps that I can understand. No reason this needed to wait
till CI to get discovered."

**What happened.** When upstream went code-split at 2.1.243 the extractor learned the new
shape and now stages `graph.json` (+ `graph.qbc`) instead of a single `cli.cjs`. quaude was
fixed, proven, and green. **naude was not, and nothing noticed** — `clode build --naude`
dies with:

    build-naude: --cli path does not exist: <cache>/claude-391948592-.../cli.cjs

That is the REFERENCE ENGINE of the three-way fidelity recipe. It is also the thing that
makes the two shim layers worth keeping distinct at all.

**Why nothing caught it, which is the actual lesson.** The dependency "naude consumes an
extracted `cli.cjs`" is not stated anywhere. It is:

- an argument assembled at `libexec/clode-fuse.cjs:1080` (`'--cli', cliPath`), and
- validated by a path-existence check inside `scripts/build-naude.mjs` at RUNTIME,
  about two minutes into a build.

So when a producer stopped emitting a file, the consumer could only find out by running.
There is no edge to break, because there is no graph — `grep -l 'graph.json'` returns
`quaude-fuse.js`, `node-shim/loader.cjs`, `clode-extract.cjs` and nothing on the naude
path. In a declared build (CMake or otherwise) the extractor's OUTPUTS and build-naude's
INPUTS are both named, and a producer that stops producing is an error at generate time,
before a single byte is compiled.

**THE BLAST RADIUS IS BIGGER THAN naude, and CI spelled it out.** Five jobs fail on
`62df154`, all from the one missing capability — nothing can produce a single linkable
`cli.cjs` from a code-split graph:

    native-builder-oracle      build-naude: --cli path does not exist
    node-shim-oracle           agentic Bash + Edit round-trips, API-surface gate,
    node-shim-oracle-darwin      "extractor byte-identical tjs vs node"
    windows-amd64-tests        same agentic round-trips
    windows-arm64-tests

So it is not "the reference build is down", it is **the entire oracle apparatus is down**
— the agentic round-trips, the shim parity gate, and the tjs-vs-node extractor
differential all stage a single `cli.cjs` and all now hit the code-split refusal. The
thing we would use to check whether the new build path is FAITHFUL is the thing the new
build path broke, and we shipped the build path anyway because its own smoke was green.
That is worth stating as a property: **a change that disables the oracle must be treated
as unverified, not as verified-by-the-remaining-tests.**

**And there is no local target that builds BOTH products.** clode makes exactly two things
— quaude and naude — and the dev loop builds one of them. I found this only because I
happened to build a naude to check something unrelated. That is not a process.

**Three concrete asks for the overhaul, in order of value:**

1. **Name the artifacts and their edges.** stage(provider) -> {graph.json, graph.qbc,
   bun-shim.cjs, cli.cjs?} -> {quaude, naude}. A consumer's input must be a declared
   output, so a format change breaks the graph instead of a job.
2. **One target that builds every product.** If `clode` ships it, the default local build
   makes it. The oracle is a PRODUCT, not a test fixture.
3. **Failure at the earliest possible stage.** A missing staged input should fail at
   configure/generate, not at minute two of an emulated leg. This is the same shape as
   the provider-staging defect above: how a step fails is part of what the step IS.

**Immediate follow-up, tracked separately, and it is a P0** — `clode build --naude` is
broken for anyone on current upstream. CORRECTION to my first read of this: it is NOT
just wiring. `bun-graph-plan.cjs` plans a graph for the ENGINE (compile each ES module,
preregister, evaluate the entry); it does not emit a single CJS, and nothing else does.
naude's SEA main must be CJS, so the shapes genuinely do not meet.

The aligned fix is `module.registerHooks()` (synchronous resolve/load, present in the
v24+ node naude already requires — build-naude.mjs:478 enforces >= v24): embed graph.json
as a SEA asset, serve upstream's modules from it, `import()` the entry. That preserves
the property the quaude path already holds — UPSTREAM'S BYTES ARE NEVER REWRITTEN
(bun-graph-plan.cjs header) — and keeps both targets running the same text, which is the
only thing that makes the oracle an oracle. The alternative, rewriting ESM into a CJS
registry, is explicitly argued against there: it can mangle a prompt string and fail
silently, and a fidelity oracle that quietly differs from its subject is worse than none.

Unmeasured. An argument for explicit dependencies; its incident is history.


### ★★ Extraction cache key lacked the provider's platform (FIXED 2026-08-28)

**What is PROVEN.** `~/.cache/clode/<version>/` was keyed on the version alone, and reuse
was guarded by the EXTRACTOR's signature. Bun constant-folds `process.platform` at carve
time, so the same version carved from a linux provider and from a darwin provider are
different graphs. Nothing in the key could tell them apart, so extracting one silently
served every later build of the other. Fixed: the key now composes the extractor signature
with the provider's platform, read from the container bytes, and the graph records
`providerPlatform`. Same missing-dimension bug class as the templates cache that served a
sha256 mismatch before the last release.

Graph-level evidence for the mixing, measured in the JSON (valid — graphs are plain text):
`find-generic-password` appears 7× in 2.1.246, 2.1.250 and a fresh extraction of the
installed official DARWIN 2.1.248, but only 2× in the cached 2.1.243 and 2.1.251. 2.1.250
and 2.1.251 are adjacent versions, so a 7→2 swing between them is not plausibly upstream.

**CORRECTION — what I claimed and could not support.** I first wrote that the shipped
2026-08-27 quaude "contains no macOS keychain store", from `strings` finding 0 of three
darwin markers in the binary. **That instrument is invalid.** A fused quaude compiles
modules to BYTECODE, so JS string literals are not present as ASCII. A quaude built from a
known-good darwin graph (7 markers in its graph.json) also scores 0 in the binary — and
authenticates fine. `strings` can measure a graph; it cannot measure a fused target.
Fourth instrument failure in one session: [[instruments-lie-check-them-first]].

**So the Aug-27 failure is NOT root-caused.** What is established: a quaude built
2026-08-28 from the official darwin 2.1.248 on the current tree logs in and completes a
real authenticated turn (`PONG`, real Keychain credential), while the 2026-08-27 2.1.243
binary fails every turn with a 401. The cause of the OLD binary's failure is still open —
a non-darwin carve, a genuine 2.1.243 difference, or something else fixed since. Do not
re-tell the carve story as settled without a darwin 2.1.243 graph to compare against.

**Still worth doing:** a fused target needs a way to answer "which platform was this carved
for?" that does not depend on `strings`. `providerPlatform` now rides in the graph; carry
it into the binary's attest/metadata so the question is answerable after fusing.

Unmeasured. FIXED for the cache key; the follow-up (providerPlatform in the binary's attest) was not checked:
`--clode-attest` output on a built quaude would show it.


### Delete the keychain emulation — upstream already falls back (2026-08-28)

**DONE 2026-09-02.** The premise was re-verified at the version we now actually ship
against, 2.1.251 (not the 2.1.248 this entry originally checked) — a source-level
trace of the staged `~/.cache/clode/2.1.251/graph.json`, not a live driven turn.
Result: the premise holds even more strongly than at 2.1.248. `kn()` (the store
selector) is hardcoded to return the `"plaintext"` store unless a test-only override
throws in production; the OAuth save path (`nOe`/`yqt`) never calls `security` at
all; the API-key keychain-write branch in `unr()` is dead code behind a hardcoded
`let o=!1`; the API-key keychain-remove function `AN()` is an empty stub; and the
doctor's keychain probe is `async function de(){return null}`. The ONLY live
`security` call left anywhere in the 2.1.251 graph is a best-effort, try/catch-wrapped
`find-generic-password` legacy prefetch that never throws on failure. Upstream 2.1.251
does not attempt the real keychain for credential persistence at all in the normal
flow — it goes straight to `~/.claude/.credentials.json`. Deleted the ~300-line block
(`_kcMode` through `_kcMaybe`, all ~55 `_kc*` references) from
`libexec/node-shim/modules/child_process.cjs`, `scripts/kc-mode.cjs`,
`test/kc-mode-suite-default.test.cjs`, `test/node-shim-keychain-async-child.test.cjs`,
`test/node-shim-credentialed-dispatch.test.cjs`, and the emulation-only ~180 lines of
`test/node-shim-child-process.test.cjs`. Centralized the `security`-shadowing PATH
stub (previously duplicated in node-shim-roundtrip-oracle.test.cjs) into
`test/run.mjs`, with a positive-control test
(`test/central-security-stub.test.cjs`) proving a spawned child actually reaches it.
Full report: `.superpowers/sdd/2026-09-02-phase2-name-the-steps/kill-keychain-emulation-report.md`.

**The user:** "Ugh, we still have Keychain emulation? That's caused like five different
problems now." The tally is accurate. Commits touching that block
(`child_process.cjs:206-509`, ~300 lines):

1. `ded7b24` introduced it
2. `714e607` Readable dropped data pushed before a consumer attached — **bug #1**
3. `e928e26` fake `security` calls dropped stderr
4. `1b530eb` emulate mode wrote to its own store, not the shared `.credentials.json`
5. 2026-08-28: `_kcRealSec` bypasses PATH, so a PATH-wrapper instrument reports "zero
   security calls" for a client that is merely being intercepted — hours lost to a
   confident wrong diagnosis

**Its premise is false as of 2.1.248.** `ded7b24`'s written reason was that upstream
"dead-ends" on a headless mac and never persists the token. Tested directly: with a
`security` that always exits 44, official 2.1.248 falls back to
`~/.claude/.credentials.json` and reports the file token's own error. Upstream implements the
store as a named registry — `{name:"keychain", read, readAsync, update, delete}` where
`update()` returns `{success:false, transient}` — i.e. a pluggable store with explicit
failure, and the file store is what it falls back to. We are re-implementing a fallback
upstream ships.

**Sixth latent gap, found while checking:** upstream WRITES via `security -i` on stdin (to
keep the secret out of argv). `_kcSecurityArgs` returns `['-i']`, no subcommand matches, and
the write falls through to the real binary — so in emulate mode reads are faked while writes
are real. Split-brain by construction.

**Recommendation: delete the whole block.** `passthrough` is a no-op by definition;
`emulate` is redundant with upstream's own fallback; `translate` was justified by old-macOS
`security` lacking `-X`/`-U`, but if those flags fail upstream falls back to the file anyway
— and `ded7b24` itself records translate as UNTESTED on real old hardware, so it is an
unverified divergence. Removing it deletes ~300 lines, one divergence, and a whole bug class,
per [[match-upstream-by-default]] and [[solve-it-portably-not-per-platform]]. Confirm the
Tiger persistence story once, then delete.

Unmeasured. DONE 2026-09-02, except "confirm the Tiger persistence story once": needs the Tiger PPC VM.


### ★★★ Make it structurally hard to ship a release without working authentication (user, 2026-08-28)

**The user, on being shown that a shipped quaude cannot authenticate at all:** "it should
be structurally difficult to attempt to ship a release without authentication working."

**What happened.** A quaude built 2026-08-27 fails EVERY turn on macOS with
`401 OAuth access token has been revoked`, because it never reads the platform credential
store — zero `security` calls, silent fallback to a `~/.claude/.credentials.json` that had
been dead for 20 days. Full diagnosis in the session notes; the point HERE is what the
gates did:

- `--version` — green.
- `--help` — green.
- the build's own mock PONG smoke — green.
- 38 CI legs — green on the legs that were green.

**Every one of them passed on a binary that cannot log in.** The product's single most
important capability was completely broken and nothing in the pipeline had an opinion.

**Why the mock PONG can never catch this.** It answers from a canned in-process Messages
mock. It reads no credential, opens no connection, and consults no keychain. It proves the
graph evaluates and the turn loop runs — real value, keep it — but it is structurally
incapable of noticing that auth is broken, because auth is precisely the part it replaces.
This is the [[a change that disables the oracle must be treated as unverified]] shape again:
we substituted the hard part and then read the green as coverage of the whole.

**Two gates, and the cheap one is the important one.**

1. **A real authenticated turn, on the host leg, before a tag.** Standing user
   requirement as of 2026-08-28: prove it by logging in and driving an interactive-TUI turn
   or two with real tokens. This cannot run on every emulated leg — no credentials, no
   network, and we must never put credentials on a runner — so it gates the RELEASE on
   darwin-arm64, not the matrix.

2. **Assert the credential store is ATTEMPTED — needs no credentials at all, so it runs
   everywhere.** The bug was not "the token was wrong"; it was "we never asked". That is
   observable without ever holding a secret: put a logging shim earlier on PATH and assert
   that on darwin the client invokes `security find-generic-password`. It fails closed on a
   binary that silently downgrades to the file store, costs no secret, needs no network, and
   would have caught this exact defect on day one. Same trick generalises per platform as we
   learn each one's store.

   **Validate the harness with a control.** An empty log is equally consistent with "never
   called" and "my wrapper never ran". Wrapping `git` alongside `security` is what made the
   negative trustworthy today (6 git calls, 0 security). A negative assertion with no
   positive control is not evidence — [[instruments-lie-check-them-first]].

   **Gate 2 DONE 2026-09-04:** `test/credential-store-attempted.test.cjs`, wired through
   `test/guard.cjs`'s `defineGuard`/`guardTests` (phase 5, task 13) so the check itself
   carries a mandatory positive control. Real gate: stage a provider's `cli.cjs`, run it
   under real node with `security` AND `git` both shadowed by a private, logging PATH
   stub (`git` also passes through for real), in a scratch git repo, against an
   unroutable `ANTHROPIC_BASE_URL` — no real credentials, no real network, ~5s wall
   clock. Measured: the real artifact issues exactly the two calls this entry names
   (`find-generic-password -a <user> -w -s "Claude Code-credentials"` / `"Claude Code"`)
   during auth/argument resolution, before it ever reaches the network. `examined` is
   deliberately the GIT call count (the positive-control channel), not the security
   count, so a harness that never reached the child reads as BROKEN rather than a false
   OK — the exact "empty log means nothing without a control" property named above. The
   guard's own `control()` reproduces the literal shipped shape (git calls present, zero
   security calls) and is proven, both directions, to make the check go red: with the
   real scan logic the control produces a finding (guard "can fail"); with the
   store-lookup detection itself disabled (`scan` returning no findings unconditionally)
   the SAME control flips `checkControl`'s verdict to `CANNOT_FAIL`, failing the guard's
   own test — i.e. removing the check is what makes this file's tests go red. Darwin-only
   for now, matching everything else in this section; "same trick generalises per
   platform" above is still open, not narrowed.

   **Gate 1 remains open** (a real authenticated turn on the host leg, before a tag) —
   that is credentialed and stays a human release-ritual step per "Release acceptance:
   the checks only a human with credentials can run" below.

**The structural part, which is the actual ask.** Not "add two tests" — tests get skipped,
exempted by name, and quietly stop running (see the openindiana-by-name exemption and the
coverage that turned on and off with machine state). Shipping must be IMPOSSIBLE, not
merely inadvisable, without a recorded authenticated turn against the exact artifact being
tagged. The release job should refuse to publish absent that evidence, the same way it
already refuses on a stale engine. Make the missing proof fail at the earliest stage, not
after the matrix — "how a step fails is part of what the step IS".

**Also worth fixing while here:** the read swallows every failure
(`try{ execFile("security",…) }catch{ i(null) }`), so a shim gap is indistinguishable from
"no credential stored". We cannot patch upstream's swallow, but our own smoke can refuse to
treat a silent fallback as success.

Unmeasured. A direction (structurally hard to ship without auth); the live acceptance needs real credentials, which
this task may not use.


### Which supported platforms actually ship a zstd? (open, 2026-08-30)

We now REQUIRE a host zstd to carve 2.1.251+, and we do not know which of our ~13 supported
platforms provide one out of the box. Verified so far: macOS 26.6.2 ships NONE (absent from
`/usr/bin`, `/usr/local/bin`, and Homebrew's prefix); Haiku needed `cmd:zstd` added to its leg;
the pinned NetBSD/sparc `wd0` image has none at all. Everything else is inference: 19 CI legs
passed with a usable decoder, but GitHub runners and cross-platform-actions guest images are not
stock installs, so that says little about a user's machine. FreeBSD is believed to carry zstd in
base since 12.0 — believed, not checked.

This matters for the README line and the release note, both of which currently imply macOS is
the exception. It may be the rule. Answer it per platform against a BASE install, not a CI
runner, and say so in the docs.

Unmeasured. Per-platform base-install zstd survey; needs each OS's base install.

### Nothing renders a diagram (open, 2026-08-30)

2.1.250's chart/mermaid/highlight assets were REFERENCED AND UNSERVED in every target ever
built, and no smoke caught it because those files are read only when something renders. We fixed
the serving and added `test/graph-unserved-refs.test.cjs`, which asserts the rows are SERVED —
but grep says nothing in `test/fidelity/` or elsewhere renders one. So the property that was
actually broken is still unverified: a row can be present and wrong (truncated, mis-decompressed,
wrong encoding) and every current gate stays green.

The fidelity harness is the right home — it already drives real turns against a real API. A turn
that asks for a mermaid diagram or a syntax-highlighted block, asserting the rendered output,
would close the loop the ratchet only half closes. Note this is also the honest answer to
"have our fidelity tests grown to cover diagrams?": no, they have not.

Unmeasured. No fidelity test renders a diagram; a turn that renders a mermaid/chart asset under quaude vs native would
measure it.

### ★★★ Cross-build everything TWICE, from two very different hosts, and diff (user, 2026-08-30)

**The user:** "Sounds like for *** a good test of the build system would be to cross build
everything twice, from two very different host systems, and look for variations."

**Why this is different from every other gate we have.** Every guard in this repo encodes a
HYPOTHESIS about what might break — an asset that might go unserved, a loader that might move, a
name that might get renamed. They only catch what someone thought of. A two-host differential
encodes no hypothesis at all: it asks whether the output depends on something we claim it does
not. That is the one question our gates structurally cannot ask, and it is the question behind
most of what went wrong on 2026-08-28/29.

**What it would have caught, from this week alone:**
- A darwin target fused from a linux carve. Bun constant-folds `process.platform` at carve time,
  so the graph is per-platform — a fact we learned by shipping a quaude with no macOS credential
  store in it. Two hosts producing different bytes for the SAME target names that instantly.
- The staging merge now runs on the HOST engine while compilation runs on the TARGET's. Its
  output is source text so it SHOULD be host-neutral — flagged as a concern precisely because
  nothing exercises that seam. This is the test that would.
- Host tools leaking into output: we now resolve `zstd`, `tar`, `gzip`, `sha256` from the host,
  each with its own version and quirks. Two hosts means two toolsets; if any of them changes a
  byte of the product, that is a finding.

**Design, and the layering is the whole value.** Do NOT diff only the final binaries. Compare at
each stage — provider carve -> `graph.json` -> merged graph -> bytecode -> fused artifact — and
report the FIRST layer that differs. A binary diff says "something is wrong"; a layered diff says
which step introduced it, which is the difference between a finding and a mystery.

**Expect the first run to fail, and expect that to be the point.** Byte-identical output across
hosts is a strong property we have never claimed, let alone measured. The likely first result is
an inventory of nondeterminism — embedded timestamps, temp-directory names, hash-map iteration
order, absolute paths, tool version strings. That inventory IS the deliverable of round one; the
differential only becomes a gate once the noise is either eliminated or explicitly normalised.

**"Very different" should be chosen for maximum contrast**, not convenience: different OS,
different libc, and ideally different endianness (we have big-endian legs, and canonical-LE
bytecode exists exactly because endianness once bit us). macOS/arm64 versus linux-x64-musl is the
cheap pair; adding a big-endian host is what makes it interesting.

**Relationship to what exists:** this is [[target-matched-assembly]] turned from a rule into a
measurement, and it is the natural gate for the cross-fuse work. It also belongs with
"nothing gates the gates" above — a differential is the one form of gate that cannot be green by
construction, because nothing about it is asserted in advance.

Unmeasured. A direction (build twice on two hosts and diff).

### ★★★ naude and quaude should behave identically, unless there is a written reason (user, 2026-08-30)

**The user:** "I would much prefer, as always, that `naude` and `quaude` behave identically or
nearly so. Unless there's a reason not to."

**First instance, found 2026-08-30: provenance and attestation exist only on quaude.**

| capability | quaude | naude |
|---|---|---|
| `--quaude-attest` — recompute EVERY member hash at runtime, print `all members verified` | yes (`quaude-bootstrap.mjs`, `QUAUDE_FLAGS`), and the build gates on the string (`clode-fuse.cjs:1591`) | **nothing** |
| `providerPlatform` in the artifact — which platform's Claude Code is inside it | yes, `manifest.json` (`clode-fuse.cjs:1452`), readable off the FILE without executing it | **nothing** |
| shared `-p 'say PONG'` smoke against a local mock, `NODE_PATH` deleted | yes | yes (factored out deliberately) |

**Is there a reason?** Partly, and it is worth stating so the fix does not overreach. A quaude is
a tjs engine plus an ARCHIVE OF MEMBERS with a manifest, so "are my members intact?" is a
question it can ask itself. A naude is a Node SEA — one blob — so there is no member archive to
walk. That justifies a DIFFERENT MECHANISM; it does not justify the absence of the capability.
Node SEA supports assets (we already embed `naude-entry.bundle.cjs` via postject), so a naude can
carry a manifest and verify against it.

And for `providerPlatform` there is no structural excuse at all: it is metadata about which
upstream carve went in. Recording it is a one-line-shaped change on a path that already knows the
answer.

**Why this matters more than symmetry for its own sake.** naude's JOB is to be the ORACLE that
quaude is judged against ([[node-only-as-oracle]], [[three-engine-fidelity-recipe]]). Every
divergence between them is a place where the reference and the subject are not comparable — so a
fidelity differential either cannot run, or runs and means less than it appears to. The 2026-08-29
platform-carve bug is the cautionary case: we could not ask a fused binary which platform's bundle
was inside it, drew a confident wrong conclusion from `strings`, and only fixed it for quaude.

**The ask:** treat behavioural parity as the default for the two products, the way
[[match-upstream-by-default]] treats upstream. Any capability present on one and absent on the
other needs a written reason IN THE CODE, next to the divergence — the shared smoke in
`clode-fuse.cjs:526` already models this well, naming what stays out of the shared function and
why. Start by auditing the two surfaces against each other; provenance and attestation are the
two known gaps, and an audit is what says whether they are the only ones.

Measured: three divergences between a naude built from b4eb2f5 (darwin-arm64, 2.1.283) and a quaude built from b4eb2f5
(darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock) today: a piped `-p` prompt (naude answers, quaude does
not), `/heapdump` (different failures), and sandboxed Bash (naude refuses with "Shell '/bin/bash' not found in PATH",
quaude by failIfUnavailable) (2026-11-18).

Unmeasured. The full surface audit this entry asks for was not done.

#### RESOLVED 2026-08-30 — the first instance (attestation + provenance) is closed

`--clode-attest` is now the SAME flag on both products, and the product-named flag it
replaces is DELETED, not aliased (user: "I didn't know it was there and nobody else does
either"). `libexec/clode-attest.cjs` is the one implementation of the argv carve and the
report format; `quaude-bootstrap.mjs` carries the byte-identical inline copy the drift test
enforces, because it is compiled raw to bytecode and cannot require. A naude now bakes a
`manifest.json` + `manifest.sig` SEA asset with the same key set and ORDER as the quaude
archive manifest, `providerPlatform` included, and re-hashes every asset against it.

Both builds run the SAME gate (`attestTarget`) on the binary they just produced, greping ONE
constant imported from the module that prints it. Proved able to fail, on real artifacts, by
flipping one byte: a quaude reports `FAIL bun-shim.cjs` and exits 1; a naude (re-signed
ad-hoc, or macOS kills it before attest can speak) reports `FAIL target-update-check.cjs`
and exits 1.

Two divergences remain, both stated in the output rather than papered over:
- naude prints `note: node_modules rides inside the verified deps.tar member; individual
  packages are not checked`. quaude does per-package SET verification because its node_modules
  ARE members; naude's are one tarball, and opening it would make attest side-effecting.
- naude's manifest has no `idna` — that records which Unicode level the quickjs/wurl URL
  parser was built with, and a Node SEA has no equivalent build-time knob to report.

The general ask above (parity as the DEFAULT, audit the whole surface) is still open.

No open claim: RESOLVED 2026-08-30 (attestation and provenance); the general ask is the entry above.

### ★★ One version, one place to edit it (user, 2026-08-30)

**The user:** "The four-file bump sounds like another one for ***. One place ought to suffice."

**Today it is one fact in four places, bumped by hand every release:** `VERSION`,
`package.json`, and `package-lock.json` TWICE (`.version` and `packages[""].version`).
`test/version-single-source.test.cjs` asserts they agree — and its own header concedes the
point: *"Every release bumps all four BY HAND. Nothing asserted they agree, so three of them
could silently drift."* It chose to ASSERT agreement rather than achieve it, citing that
date-versioning is a human choice rather than something computable from a pin.

That reasoning is sound for why `VERSION` stays committed. It is not a reason for the other
three to be hand-edited.

**The fact that makes this easy: `package.json` is `private: true`.** We never publish to npm —
the release is 40 platform binaries on GitHub. So the npm-side version is metadata no external
consumer reads. It exists to keep npm's own tooling coherent, not to tell anyone anything.

**Two shapes worth weighing, and the choice is not obvious:**
1. **Derive at bump time.** One script takes the new version and writes all four; the human
   edits one thing, the repo stays internally consistent, and the existing test becomes the
   check that the script ran. Cheapest, and it survives npm regenerating the lockfile.
2. **Stop mirroring.** Let `VERSION` be the only truth and leave the npm files inert. Cleaner in
   principle, but npm rewrites `package-lock.json`'s version from `package.json` whenever it
   regenerates, so this trades a manual bump for lockfile churn that will confuse someone later.

I lean to (1) — it is the one that does not fight the tooling — but the decision belongs with
whoever does the work, on evidence about how often the lockfile actually gets regenerated here.

**Related, same shape:** the release also has a "cut under the day it ships" rule, because
date-versioning names the day of the tag rather than the day of the draft. A bump script is the
natural place for that too: it can refuse to write a date that is not today, which is a rule
currently kept by a human remembering it.

Measured: `cat VERSION; grep version package.json package-lock.json`: 0.20260831.1 in VERSION, package.json and twice
in package-lock.json, four places still (2026-11-18).

### The deadlock guard cannot get scratch space on Windows runners (deferred 2026-08-31)

The `bun-graph` deadlock guard decodes a ~4MB frame to ~6MB, and `test / suite (windows-latest)`
has run out of disk mid-decode twice — at `482e9ec`, and again at `9ee9b1a` WITH a `RUNNER_TEMP`
redirect in place, which means the roomy volume is not where I assumed it was. Two blind fixes
from off-box, both wrong:

- job-wide `TMP/TEMP/TMPDIR -> RUNNER_TEMP` (`4c8d94c`): fixed the space, broke `tar` — Git for
  Windows ships GNU tar, which reads `D:\a\_temp\x` as the REMOTE HOST `D`. Reverted.
- redirect scoped to the test file (`460ea61`, `9ee9b1a`): moved the fixture, then the product's
  `os.tmpdir()` staging too — and it STILL ran out.

**Shipped as a loud skip**, not a red: an ENOSPC-shaped child result now skips naming both sizes,
because "the host had no room to run this check" is not "the decoder streams through stdin", and
reporting the second when the first happened is a lie about the product. The skip is deliberately
narrow — a real decoder failure, a hang, and a success all still take the assertion path
(verified by table).

**Why it cannot simply use a smaller fixture:** the hazard only appears past ~2.65MB through the
pipe, so the frame has to be genuinely large. A highly-compressible payload would shrink the
frame and defeat the guard.

**To fix properly**, someone needs to look at an actual Windows runner and answer what none of my
attempts could from here: which volume has room, how much, and where `spawnSync` stdio capture
puts its bytes on win32. Until then this guard is dark on Windows — and a skipped oracle reads
like a clean one, which is the whole reason it says so out loud.

Unmeasured. A Windows-runner disk limit; the windows-latest suite log would show the guard still skipping.

### ★★★ The quaude build is slow and opaque — name the steps, show how done we are (user, 2026-08-31)

**The user:** "Building quaude has gotten very slow. We need explicit steps and a way to know
how done we are so that we can show the user progress."

**What a build shows today.** `clode build` drives a TTY-only phase SPINNER
(`libexec/clode-fuse.cjs:708`, `makePhaseSpinner`) with exactly three labels, set at
`clode-fuse.cjs:1366`, `:1569` and `:1619`/`:1645`:

    ⠹ Extracting bundle… (14.2s)
    ⠹ Fusing… (211.7s)
    ⠹ Smoking… (8.9s)

Its own comment says why it is a label and not a bar: "discrete phases with no known total".
That was true when it was written. It is not true any more — see below. Everything under
`Fusing` is one word for a minutes-long stretch that internally compiles ~1800 modules, merges
cyclic groups, packs assets, and links a template. The spinner is a liveness indicator, not a
progress indicator: it tells you the process has not died, and nothing else.

**The denominator already exists on disk, before the slow part starts.** Measured here on the
staged 2.1.251 graph:

    $ node -e "...JSON.parse(graph.json)..."
    read 43ms parse 144ms moduleCount 1795
    order array 1835   sources obj 1835   assets obj 173   cyclicRequires array 33

So `graph.json` names the work: 1795 modules to compile, 173 assets to pack, 33 cyclic requires
to merge. `quaude-fuse.js` already prints these AFTER the fact — "compiled N modules -> graph.qbc"
(`libexec/quaude-fuse.js:467`), "pre-compiled N modules" (`:147`), "N text assets ->" (`:462`).
The numbers are known up front and reported only in the past tense. A counter is not a research
project; it is moving an existing number earlier.

**And "very slow" is, right now, an unfalsifiable claim — which is the deeper half of the ask.**
No build records per-step time anywhere durable. The spinner's seconds are drawn to a TTY and
erased by `done()`; a piped or CI build renders nothing at all. So "has gotten very slow" cannot
be checked against "was fast on <commit>", and we cannot say WHICH step grew. One cheap
measurement already narrows it: reading and parsing the 46MB `graph.json` costs 187ms total, so
the minutes are not I/O or JSON — they are in bytecode compilation, the merge, and the engine
build. That is a hypothesis, and it stays a hypothesis until each step is timed.

**What this item asks for, then, is three things and they are ordered:**

1. **Explicit steps.** A named, enumerated step list the build declares before it runs — not
   three ad-hoc `spin.phase()` calls scattered across a 1678-line file. Whatever form the
   out-of-tree/CMake work takes, the step list should come from the same place the build graph
   does, so a step cannot be added without appearing in the display.
2. **A denominator per step.** Compile is `n/1795`. Assets are `n/173`. Merge is `n/33` groups.
   Steps with no natural count (fetch a template, sign, smoke) stay labels, and that is fine —
   an honest mixed display beats a fake percentage.
3. **A durable timing record.** Every step's elapsed time written where a piped/CI build keeps
   it, so a regression is a diff and not a feeling. This is what turns the user's report into
   something we can act on, and it is also what makes any future "we made it faster" claim
   checkable.

**Why it belongs to ★★★ and not to a display tweak.** Steps you can show are steps you have
named, and steps you have named are a build graph. **We have one now** (2026-09-21):
`scripts/build-graph.cjs` declares the steps, `scripts/build-runner.cjs` runs them checking each
one's declared inputs and outputs, `./build.sh` is the developer front door, and
[`docs/build.md`](docs/build.md) is generated from the declaration — see it for what building
this repo actually does. That closes ask 1 above, and ask 3 with it: the runner appends every
step's elapsed time and derived `count` to `libexec/build-trace.cjs`'s durable record rather
than to a second timing format. Ask 2 — a per-step NUMERATOR, progress from inside a step — is
still open, and the graph stops at step granularity by design, so it needs progress reported
from within a step rather than a runner that can fake one.

The original reason this belonged to ★★★ still stands and is why the graph was built the way it
was: that is exactly what the naude entry above ("The case for explicit dependencies") found the
hard way, when a producer stopped emitting `cli.cjs` and only a two-minute runtime path check
noticed. A progress bar bolted onto today's imperative script would be a fourth hand-maintained
list of what the build does, going stale the same silent way. Sequence the remaining numerator
WITH the out-of-tree/CMake item, not before it.

Unmeasured. A direction (name the build steps, show progress); the build graph entries above record what landed.

### Default artifact names should carry the Claude bundle version (user, 2026-08-31)

**The user:** "Maybe the default built quaude/naude should have the Claude bundle version in
their filename by default."

**Where the two defaults land today** (no `--out`):

    quaude   ./quaude[.exe]                                   resolveBuildOut, clode-fuse.cjs:772
    naude    build/clode-<CLODE ver>-<osToken>-<arch>/naude   seaBin -> artifactDir, platform-tag.cjs:231

So quaude's default carries NO version of anything, and naude's carries **clode's** version, not
the bundle's. Neither answers the question you actually ask of a built binary sitting in a
directory: which Claude Code is inside it? Build twice across an upstream bump and the second
`./quaude` silently overwrites the first; keep both by hand and you are the one remembering which
is which. The binary itself knows (`--clode-attest` reports `bundleVersion`), but the filename —
the only part visible in `ls`, in a bug report, in a scrollback — does not.

**The one real obstacle, and it is a sequencing one.** The output path is resolved at
`clode-fuse.cjs:1221` (`resolveBuildOut`), and the bundle version only becomes known ~200 lines
later at `:1437`, as `staged.key` from `stageUpstreamCli` — which is also where the manifest gets
its `bundleVersion` (`:1510`) and `--self` gets none at all. So this is not a string edit in the
name formatter: either the default name is decided AFTER staging, or the bundle version is
resolved before it (`resolve.cacheKey`, `:457`, is what computes the key). Whichever way, the
`--self` branch has no upstream bundle and must keep a version-free default.

**Open questions this needs answered before it is built, not while:**
- Does an explicit `--out` still win verbatim? (It must — CI passes the canonical published asset
  name, and `resolveBuildOut`'s contract at `:759` is load-bearing for attest/publish agreement.)
- Does naude's name become `clode-<ver>-<token>-<arch>/naude-<bundle>`, or does the bundle version
  join the DIRECTORY key? The directory is the "if it's in build/clode-*, it's shippable" contract
  (`platform-tag.cjs` file header) — changing its shape is a bigger blast radius than changing a
  basename.
- Should quaude's default also move under `build/` rather than cwd? Adjacent to the ★★★
  out-of-tree item; answer them together rather than twice.

Related: [[Arch / artifact-name rationalization — release-atomic remainder (2026-07-27)]] above,
which is the same "one name, agreed by every consumer" problem on the publish side.

Unmeasured. A naming direction; `clode build` without --out was not run here to see the default name.

### ★★★ Nothing gates the gates — make "a guard that cannot fail" structurally impossible (user, 2026-08-29)

**The user:** "How are you finding these gaps? Is it automated into the build? Or is that another
one for ***?"

**It is not automated. It is people poking at instruments, and that is why it is not repeatable.**
Here is how each defect found on 2026-08-28/29 was ACTUALLY discovered:

| defect | how it was found | automated? |
|---|---|---|
| shipped builder cannot decode zstd (all 21 legs) | CI failed loudly | **yes** |
| a test seeded the real `~/.local/share/clode` | the hermeticity gate | **yes** |
| Windows `accessSync(X_OK)` = EINVAL for every path | CI, but only after an unrelated change routed through `findTool` | partly |
| oracle harness cannot resolve chunks (since 2.1.243) | CI — but invisible for WEEKS because pushes kept cancelling those slow jobs | the signal existed and was being destroyed |
| the pipe-deadlock guard could not fail | a reviewer REVERTED the fix by hand and watched 21/22 rows stay green | no |
| the KAT a header-walking fake could pass | a reviewer BUILT the fake and ran it | no |
| the leg regex matched the library (`zstd`) not the command (`cmd:zstd`) | a reviewer MUTATED the value and watched 41/41 stay green | no |
| layer-2 shim map reported zero gaps for two years | the assert died on `Bun.ant` first; someone checked instead of re-baselining | no |
| SUBCOMMANDS regex matched nothing since 2.1.243 | counting occurrences by hand | no |
| scanner counts OUR generated wrappers and `export{}` facades as upstream references | manual classification of every hit | no |
| `windows-path-ratchet`'s `stripComments()` blanks 1,335 lines across 14 files | unmasked by accident when an agent reordered declarations | no |
| the suite's verdict depends on which `node` runs it (SEA layout changed in node 26) | two agents reported different baselines on identical commits; testing the variable | no |

**Eight of twelve were found by hand, by someone being suspicious.** That is not a process, it is
a mood. It worked because this session happened to have adversarial reviewers with budget; it
will not survive a tired afternoon.

**The unifying defect: we have many gates, and NOTHING GATES THE GATES.** Every hand-found item
above is one shape — a guard that could not fail. It passed for a reason unrelated to the
property it claimed to check: a regex that matched nothing, a fixture below the threshold, a KAT
whose only block was RAW, a scanner counting our own emitted code, a comment stripper that ate
the file.

**The mechanism that makes this structural is MUTATION TESTING, and we already do it by hand.**
Every one of those was caught the same way: BREAK THE THING THE GUARD CLAIMS TO DETECT, ASSERT THE
GUARD GOES RED. Reviewers did it manually and it worked every time it was tried. The ask is to
stop doing that as a favour and make it a property of the build:

1. **A guard must ship with its own red proof.** Not "the test passed" — a recorded mutation that
   makes it fail. If a change cannot make it red, it is not a guard, and CI should say so.
2. **Zero is a failure, not a pass.** Any scanner that can return "found nothing" must treat a
   zero result as broken unless a floor is asserted. Note the one place this ALREADY existed —
   `expected many minified require("fs") aliases, found 0` — is the reason we caught the
   two-year-blind map at all. Generalise that reflex.
3. **A scanner must not count our own emitted code.** Three classes of false positive
   (`__m["X"]` interop wrappers, generated `export{}` facades, recycled minified names) inflated
   an 8-item gap list to roughly 2 real items.
4. **Record the environment with the verdict.** "The suite is green" is a property of the tree
   PLUS the interpreter, and nothing printed which interpreter. Two agents disagreed on identical
   commits for a whole afternoon.
5. **Never let a slow gate's signal be destroyed by a fast one.** `if: ${{ !cancelled() }}` on
   `node-shim-oracle` exists because a haiku failure once skipped it and three windows jobs in one
   stroke. The same lesson applies to the CONTROLLER: pushing for fast leg feedback cancelled the
   slow oracle jobs for many commits, which is exactly how a weeks-old red stayed invisible.


**The concrete population this entry owns.** These are the individual gates found broken or
absent on 2026-08-28/29. They are filed HERE rather than fixed one by one, because fixing each
in isolation is what produced a codebase full of guards nobody re-checked:

1. **RESOLVED 2026-09-04 (4303848): both run in `node-shim-oracle`; since 2026-11-19 test/ci-gates.cjs holds that
   job to them by name.** As first written: **`shim-surface` and `guard-subcommands-gate` do not run in CI at all.** `shim-surface` skips
   without BOTH a tjs binary and `CLODE_PROVIDER_BIN`; `guard-subcommands-gate` skips on an empty
   `~/.cache/clode`. The `test` job has neither, so neither has run in CI since 2.1.243 — they
   were locally red and remotely absent for months. Note this is a PLACEMENT problem, not a
   plumbing one: `node-shim-oracle` already stages a provider and sets `CLODE_TJS`.
   `shim-surface.test.cjs` even anticipates the hazard in its own comment — a skipped run "would
   contribute zero gaps and read exactly like a clean one."
2. **`test/node-shim-wall-tripwires.test.cjs` is unaudited and green by construction.** It matches
   the direct `require("fs").watch(` shape, which upstream has not emitted anywhere since the
   2.1.243 code-split. It is the fourth instrument of the family whose other three were all found
   blind. Nothing forces the question because it is green; ask it anyway.
3. **RESOLVED 2026-09-04 (phase 5, task 9).** `windows-path-ratchet.test.cjs` was blind on an
   estimated ~1,335 lines across 14 files — its `stripComments()` mis-paired `/*`…`*/` across
   template literals and blanked real code. Found by ACCIDENT when an agent reordered
   declarations and unmasked two pre-existing `process.env.PATH` sites it had never seen. Fixed
   with a real tokenizer; the measured (not estimated) size was 1,950 lines across 45 files. See
   the "RESOLVED 2026-09-04" entry above and task-9-report.md.
4. **`native-builder-oracle` should be a REQUIRED gate whose failure says the SHIPPED ARTIFACT is
   broken.** It is the job that would have caught the zstd carve break on day one — "the native
   builder BUILDS THE PRODUCT (node-free, real provider)" — and it sat as one red among
   twenty-two. It is the closest thing we have to a gate on the thing users actually get.
5. **No CI leg builds against more than one platform's graph.** That is why a merger corruption
   that broke linux shipped green on darwin. One extra `clode build` against a second platform's
   graph on the macOS leg closes it.
6. **No CI leg carves a zstd row inside a guest any more**, since `stage-provider.mjs` minimises
   for every leg — so the shipped `zstd`-spawn path has unit coverage only, days after that path
   was the single point of failure for the entire matrix.
7. **The live-TUI acceptance cannot run where it matters most.** It requires native Claude Code as
   a control, so it structurally cannot run on NetBSD, Mavericks, Haiku, illumos or sparc — the
   platforms whose mechanisms differ most. Evidence it matters: the fullscreen renderer works on
   macOS and CRASHES on NetBSD/arm64. A control-free variant (assert the target renders an answer
   absent from the prompt) would run anywhere credentials reach.

8. **Any gate that greps the STAGED CARVE for a quote-bearing string is silently blind.**
   Found 2026-08-29 by insisting a new pin prove itself red: it reported two walls DOWN against
   a bundle whose walls were intact, because since 2.1.243 the staged `cli.cjs` is the GRAPH
   RUNNER — module sources ride as JSON inside a JS string, so a literal like
   `switch("clode-managed-target")` is present only in escaped form. Two gates had already died
   of exactly this (`guard-subcommands-gate`'s `.command("…")` and the fs.watch alias scanner),
   so this is a CLASS, not an incident. Sweep every gate that pattern-matches a staged artifact:
   read `graph.json`, whose `sources` are real strings, or make the pattern escape-blind with a
   self-check pinning BOTH encodings. The pin in `a42bf7e` does the latter and is the worked
   example.

**Why this belongs in *** and not in a test file:** items 1-5 are properties of how the build
reports, not features of any one gate. Bolting them onto individual tests reproduces the problem
one level up — a hand-maintained list of which guards were mutation-checked, which will itself go
stale silently. See also [[instruments-lie-check-them-first]], which states the principle; this
entry is the argument that the principle needs a mechanism.

Unmeasured. A direction; test/guard.cjs and guards-population are the mechanism it asked for (UNMIGRATED_BASELINE 82,
uncontrolled 28).


### ★★★ Out-of-tree builds must be easy AND the default (user, 2026-08-28)

**The user:** "Out of tree builds are to be easy and default."

**Measured, on this box, 2026-08-28.** The checkout lives on NFS
(`ap-juicer:/export/code/trees` -> `/Users/schmonz/Documents/shared-trees`). Same operations,
same machine, NFS vs local disk:

| operation | NFS (repo) | local | penalty |
|---|---|---|---|
| 8 MB write | 441 ms | 4 ms | 110x |
| 8 MB read | 364 ms | 2 ms | 182x |
| **300 file creates** | **39,838 ms** | 40 ms | **~1000x** |
| 300 stats | 1,368 ms | 1 ms | ~1400x |
| 300 reads | 3,071 ms | 7 ms | ~440x |

**133 ms per file create.** Bulk throughput is merely bad; METADATA operations are
catastrophic — and a build is almost entirely metadata operations. Node stats hundreds of
files per `require`, the fuse worker materializes a member tree, tests create fixtures.

**It also poisons the tree itself.** 2,913 AppleDouble `._*` files, and 513 loose git objects
because `git gc` cannot repack on this mount ([[git-gc-fails-appledouble]]) — so git gets
slower over time and never recovers.

**The part that should worry us most: it silently corrupts our PERFORMANCE WORK.** We spent
today's effort on merger timings — 398s baseline, 643s after a fix, 223s after a memo — and
treated them as CPU. Those runs read `libexec/` from NFS. Any number measured here conflates
CPU with a filesystem that is 1000x slower at the operation builds do most. We do not
currently know how much of any of those figures was I/O, which means a "regression" or a
"win" measured on this box can be neither. Same shape as
[[instruments-lie-check-them-first]], one layer lower: the instrument is the FILESYSTEM.

**The ask, and "default" is the load-bearing word.** Not a documented `CLODE_CACHE=/tmp/...`
incantation — the incantation already exists and I used it today for one build, which is
exactly why it is not enough: it protects whoever remembers it, on the runs they remember it
for. A build should place every byte it writes on local disk without being asked, and should
never write into the checkout at all. Then a shared/NFS tree stays a perfectly good place to
KEEP source (which is why it is on NFS — the user shares it across machines), and stops being
the place we BUILD.

Design notes worth carrying:
- The source tree is still READ over NFS even with scratch elsewhere; if that read cost
  matters, the build wants a local materialized copy of its inputs, not just its outputs.
- `git gc` should be made to work (or the `._*` files swept) or the repo degrades on its own.
- Once builds are out of tree by default, `bin/` holding a built binary stops being a
  contradiction — see the stage0 entry above.

Unmeasured. A direction; the NFS-vs-local timing it cites was not re-taken.


### ★★★ clode is a BINARY WE BUILD, and only that — retire bin/clode as a way to run clode (user, 2026-08-28)

**The user:** "I think we confuse ourselves having bin/clode in tree and using it for some
things. Clode needs to be a binary we build and only that."

**Two entry points, and only one of them ships.** `bin/clode` is a `#!/usr/bin/env node`
script in the checkout. Every one of the 40 published assets is a fused tjs binary —
`clode-<ver>-freebsd-14.0-amd64`, `…-linux-riscv64`, `…-cosmo.com`. Users never run
`bin/clode`. But `bin/clode` is what we develop against, what most tests drive, and what the
local build loop exercises. So the artifact we reason about is not the artifact we ship.

**This is not a tidiness complaint — the two paths have DIFFERENT CAPABILITIES, so the dev
path answers capability questions wrong.** Today's proof, start to finish inside one hour:

- 2.1.251 embeds its assets as zstd frames, so carving now needs a zstd decoder.
- Under Node, `zlib.zstdDecompressSync` exists (22.15/24+). The fix looked like a version
  floor, and on the dev path it IS one — a checkout with a new-enough Node carves fine.
- Under tjs there is no zstd AT ALL. So as of 2.1.251 every shipped binary cannot carve a
  current provider — while CI, the local suite, and my own builds stay green.
- I then told the user twice, confidently and wrongly, first that the floor bump was
  user-facing and then that it was dev-only, because "clode" names two different programs
  and I was answering about whichever one I had last run.

A floor bump on the dev path is invisible to users. A missing capability in the shipped
binary is invisible to the dev path. Having both entry points is what let one hour produce
two opposite wrong answers about the same change.

**What this means concretely** (the shape, not the plan):

1. **`bin/clode` RENAMED and MOVED — the name is the bug (user, 2026-08-28).** Demoted to a
   stage-0 whose only job is producing the first binary. Leaving it called `clode` in `bin/`
   guarantees the confusion returns: `bin/` is what says "this is the program you run", and
   the name is what let one hour produce two opposite answers about one change.

   Two names are already spoken for, so do not reach for them: **bootstrap** means quaude's
   RUNTIME bootstrap (`libexec/quaude-bootstrap.mjs`), and `scripts/build-clode-main.mjs`
   already builds a different artifact, so `build-clode` reads as its sibling.

   Suggested: **`scripts/stage0.mjs`** — it cannot be mistaken for the product, collides with
   nothing, and names the property that actually matters: it exists only until a real clode
   binary does. Whatever the final name, it belongs beside the other `build-*`/`make-*` dev
   scripts, and `bin/` should hold the BUILT binary or nothing at all.

2. Tests and the local loop drive the FUSED binary. Anything that cannot is named as an
   exception with a written reason, the way divergences are.
3. `native-builder-oracle` ("the native builder BUILDS THE PRODUCT (node-free, real
   provider)") stops being one red among twenty-two and becomes the gate that decides
   whether we shipped something that works. It is the job that would have caught the zstd
   break; it was failing, and it read as ambient noise.

**This is already the recorded direction, and it has not happened.** [[node-only-as-oracle]]
(2026-08-25) says no Node in DEV either, only for oracular comparison. The gap between that
direction and today is exactly the confusion above, so this entry is evidence for a
direction already chosen rather than a new proposal.

**The tension to design against, honestly.** A fused `--self` costs real wall-clock, and a
dev loop that fuses before every check is a slower loop than the one we have — that is WHY
`bin/clode` keeps getting used. So the ask is not "delete it": it is a fast path to a fused
builder plus a hard rule about what may run the Node entry. Without the fast path, the rule
will be broken the first time someone is in a hurry, which is how we got here.

**Related, and blocked by the same confusion:** a fused clode-native cannot carve a split
provider at all today (`bun-graph.cjs` is not in the builder role's member list), which has
been true since 2.1.243 and was found only by an agent building the real thing.

Unmeasured. A direction (clode is a built binary only); whether bin/clode still exists and is used was not re-audited.


### Write down the doctrine — propose a CLAUDE.md from this project's own history (user, 2026-08-25)

**The user, immediately after being told that "solve it portably" existed in the repo only
as instances:** "Maybe part of *** is to review the history of this project and propose a
CLAUDE.md with doctrine like I assumed we had here."

**The premise is exactly right, and today produced three independent proofs of it.** This
repo HAS doctrine. It is real, it is load-bearing, and it is enforced BY EXAMPLE rather
than stated as a property — so it does not fire when it should:

1. **Solve it portably.** Written twice as instances (`bun-shim.cjs:617` "translates rg to
   portable applets ON PURPOSE"; `gen-node-constants.mjs:101` "THE NAME LISTS ARE STATIC ON
   PURPOSE. DO NOT RE-DERIVE THEM FROM THE RUNNING HOST"), generalised never. Cost: a
   provider-minimising step that ran on three legs through two call sites with opposite
   failure policies, discovered three hours into the slowest job in the matrix.
2. **If we ship it, CI gates it.** Enforced by a test that checked two hardcoded leg names.
   Cost: `linux-s390x-musl` published but never CI-built, and eleven others like it.
3. **Every release OS is exercised.** Enforced by a test that exempts openindiana BY NAME.

Each was found the same way: something broke, and the rule that would have prevented it
turned out to be present in the codebase as a comment on one line of one file.

**What the task actually is.** Not "write a style guide" — mine the history and state the
properties that are already true, with the evidence that made them true. The material is
sitting in ~1,150 commits, in BACKLOG.md, and in the session memory files. Candidates
already evidenced, each with a real incident behind it:

- CI's job is to tell the truth, not to be green. Red is a to-do trigger; ask of every
  check "does GREEN hide an outstanding action?"
- Any CI red is our red. "Pre-existing" and "not mine" are not dispositions.
- One implementation, every platform. A per-platform branch needs a written reason, and
  the reason must be about the platform, not about who noticed the bug there.
- Failure policy is part of the implementation. Two call sites disagreeing about whether
  an error matters is the same defect as two implementations.
- Instruments lie — check the measuring device before the product.
- Every fix lands with the mechanism that would have made it cheap to notice.
- Derive, never declare: dependency lists, constants, module lists come from a source of
  truth, not from a hand-maintained copy.
- Build fresh for fidelity; warm dev-box state hides defects.
- A rule enforced by example WILL rot. State the property, then gate the property.

**Two hazards, both worth stating in the file itself.**

*It must not become a second place where facts live.* The value is in properties that
CANNOT be expressed as a test (judgement, sequencing, what to do when red). Anything that
CAN be gated should be gated, with CLAUDE.md pointing at the gate rather than restating
it — otherwise it drifts, and a drifted CLAUDE.md is worse than none.

*The evidence is the payload.* "Solve it portably" alone reads as a platitude and gets
skipped; "solve it portably — here is the three-hour sparc red that came from not doing
it" is a rule that changes behaviour. Every entry carries its incident.

**Sequenced with the rest of ★★★ deliberately**, because the overhaul is where several of
these rules get their first real gate — writing the doctrine and building the mechanisms
that enforce it should be the same pass, or the file is aspirational on the day it lands.

Unmeasured. A proposal (a CLAUDE.md from this project's history).


### No special cases: one path, applied equally (user, 2026-08-25)

**The user, on learning netbsd-sparc had its own provider-minimising step:** "I didn't
realize sparc was a special case. Whatever we do for sparc should then be applied equally
everywhere else."

**What the special case cost.** `scripts/make-min-provider.cjs` shrinks a provider so the
sun4m guest (512MB, TCG) can build at all. When upstream went code-split it was not
updated with the extractor, and the failure surfaced as a red netbsd-sparc — a PUBLISHING,
hard-gated leg — roughly three hours into the slowest job in the matrix, after twelve
other legs had already gone green. A break in shared code would have shown up in minutes.

**And it is worse than "only sparc uses it": the two call sites disagree.**

    build-leg:689   `... make-min-provider ... 2>/dev/null; then`   failure SWALLOWED
    build-leg:728   bare call                                       failure FATAL

So the identical breakage is invisible at one site and fatal at the other. That is not a
special case, it is two different policies for one script, and nothing said which was
intended.

**Fixed now:** the script handles both bundle shapes, and `test/make-min-provider.test.cjs`
pins the contract for each — same shape in and out, byte-identical entry/graph content,
idempotent, and a loud refusal on a non-provider. It can no longer rot unnoticed
regardless of which legs call it.

**MECHANISM BUILT (2026-08-25): `scripts/stage-provider.mjs`.** One choke point that
resolves the platform-correct provider and minimises it, so every leg that BUILDS gets the
same treatment on every platform. Verified end to end: resolve -> 36MB -> `clode build` ->
PONG + attest. It distinguishes the two failure modes the old code conflated ("no provider
resolved" vs "resolved one and could not minimise it"), and neither is silent.

**The ONE declared exception is about PURPOSE, not platform.** Anything that INSPECTS a
bundle must use the real binary, because the minimiser drops exactly what inspection
reports on — measured: real provider `embedded_assets=16, napi=8`; minimised `0, 0`. So
`upstream-drift-check` and `inspect-claude-bundle` keep calling `find-provider.mjs`
directly. Building from a bundle and asking questions about it are different jobs.

**NOT YET WIRED, deliberately, and this is a sequencing call not a scoping one.** There
are 21 build-path call sites of `find-provider.mjs` across `build-leg`, `ci.yml` and
`naude-cross.yml`. Replacing them is mechanical but touches EVERY leg's provider staging,
and it should land as one change rather than a partial one — a half-applied uniformity
rule is just a new set of special cases. It is queued behind the release, which at time of
writing is one job from a verdict.

**Still open, and it is the user's point:**

1. **Unify the two call sites.** Pick one policy deliberately — either minimising is
   required and its failure is fatal everywhere, or it is an optimisation whose failure
   falls back to the full provider everywhere. Today it is both, by accident.
2. **Decide whether ALL legs should minimise.** The obvious argument is uniformity: one
   path, exercised everywhere, so a break appears on a fast leg in minutes rather than on
   the slowest leg in hours. There is a real counter-argument to weigh, not dismiss — if
   every leg builds from a MINIMISED provider, nothing in CI ever builds from a real
   upstream binary, and that is a fidelity axis we would be dropping. A defensible answer
   might be "minimise everywhere except one named leg that deliberately uses the real
   thing", which is still one policy with one declared exception rather than an accident.
3. **Audit for other single-leg paths.** This one was found by tripping over it. Whatever
   else only one leg does is equally able to rot for three hours before anyone hears.

**The general rule this belongs to:** a code path exercised by exactly one leg is tested
at that leg's cadence, which for the emulated legs means hours per attempt and days per
fix. Sharing the path is not just tidiness; it is the difference between a minutes-long
feedback loop and an hours-long one.

Unmeasured. A principle (one path, applied equally).

### ★★★ Borrow someone else's test corpus for both shims (user, 2026-08-25)

**The user:** "'Bun-on-Node shim with node's own test corpus behind it' sounds awesome."

**The insight is that the valuable asset is the CORPUS, not the shim code.** We implement
each shim member when something notices we need it; correctness per member is then
whatever we happened to think of. Node ships thousands of tests for exactly these APIs,
written by people who cared about the edges.

**PROVEN IN TEN MINUTES, and the result is the argument.** Fetched ONE file —
`nodejs/node test/parallel/test-path-basename.js`, 76 lines — wrote a ~15-line stub for
`require('../common')`, and ran it against our shim on the engine. It found **three
separate bugs in `path.basename`**:

    basename('.js', '.js')         gave '.js'   node: ''      (ext === whole path)
    basename('aaa/bbb', 'bbb')     gave ''      node: 'bbb'   (ext === basename only)
    win32.basename('a', 'a')       gave 'a'     node: ''      (posix fix missed win32)

The middle one is there because MY FIRST FIX WAS WRONG — I stripped whenever the basename
matched, and node's own test caught that too, immediately. All three are now fixed.

**Our own `test/node-shim-path.test.cjs` was GREEN the entire time**, all 10 tests, before
and after. That is the whole case in one sentence: our tests encode what we thought of;
node's encode what is true.

**Why this is different from the "18 members missing" measurement** (see the shim-surface
golden inventory): that counts PRESENCE. Every bug found on 2026-08-25 — deepStrictEqual
approving unequal values, fs discarding a mode it accepted, Buffer.indexOf returning -1,
these three basename cases — was in an API that was PRESENT AND WRONG. A shim judged
complete by member count would ship all of them. **The metric we want is corpus pass rate
per module, not member coverage.**

**The two layers are NOT symmetric, and the plan should say so:**

- **Layer 2 (node-on-txiki): node's own corpus, and it is enormous.** `test/parallel/` is
  MIT-licensed, self-contained per file, and mostly needs only `assert` plus the module
  under test. The single real dependency is `test/common`, and a stub covering
  `mustCall`/`mustNotCall`/`isWindows`/`skip` unlocked the first file outright. Highest
  value, lowest effort, start here.
- **Layer 1 (bun-on-node): the analog is Bun's own tests, and it is a worse fit.** They
  use `bun:test` and assume the Bun runtime, and we implement ~25 Bun members of which
  most of Bun's suite never touches. Likely worth hand-porting the tests for the members
  we DO implement rather than adopting the suite wholesale.

**Constraints:** vendoring test FIXTURES is compatible with zero-dependency and
Node-absent — tests are not shipped, and the corpus is MIT. Pin the corpus to a node
version and record which, so "we pass node 24's path tests" is a dated, checkable claim
rather than a vibe. Expect to find bugs faster than we can fix them; that is a reason to
land it, and a reason to gate on a per-module ratchet (pass count must not fall) rather
than requiring 100% on day one.

**Sequencing:** it needs the engine-test harness from the feasibility spike, so it lands
after that. Same doctrine applies — the `common` stub must supply plumbing ONLY; anything
it supplies that the shim should have is a finding, not a hole to fill.

Unmeasured. A direction (borrow Node's and Bun's test corpora).

### Revisit the shims: named, organized, parallel, maintainable (user, 2026-08-25)

**The user:** "We shim Bun onto Node and Node onto QuickJS-NG/Txiki and both of those are
valuable layers to keep distinct for as long as we want to be able to do oracle testing
against Claude-on-Node ('naude'), which is probably for as long as this project exists."

**The layering, and why the split is load-bearing:**

    quaude   Claude (Bun-built)  ->  bun-shim  ->  node API  ->  node-shim  ->  txiki/quickjs
    naude    Claude (Bun-built)  ->  bun-shim  ->  REAL NODE

`bun-shim` is shared by both products; `node-shim` exists only under quaude. THAT is what
makes naude an oracle: a divergence seen in quaude but not naude is isolated to the
node-on-quickjs layer. Collapsing the two shims would destroy the differential.

**Confirmed, not assumed:** `scripts/build-naude.mjs:227` bakes the bun-shim from the SAME
staged location quaude reads, deliberately ("never one reached back for from the repo").
So the invariant holds today — by construction, but not by assertion.

**The asymmetry, measured 2026-08-25:**

    bun-shim     1 file    1,386 lines     3 test files
    node-shim   39 files   8,636 lines    ~70 test files, wall tripwires,
                                          API-surface gate, fidelity goldens,
                                          test/shim-surface/ with committed goldens

Same KIND of job, organized completely differently. node-shim is one module per node
builtin plus a loader; bun-shim is a single file. node-shim has machinery for declaring
and gating its surface; bun-shim has almost none.

**Their declared surfaces are different shapes, too:**

    bun-shim    const PROVIDES = { bunBuiltins: [...], hostModules: [...] }   structured
                literal, read as TEXT by the dep-closure gate
    node-shim   const KNOWN = ['assert','buffer',...]                          a bare array
                inside loader.cjs

**Why this matters, with today's evidence.** `util/types` was missing from `KNOWN` and we
found out because a 2.1.245 build DIED — not because anything declared a gap. And
`util.types` turned out to be `{ isDate }` alone, so `isProxy` was silently absent. Two
gaps in one builtin, both discovered by a failing build rather than by a surface that
knows what it claims to provide.

**What "parallel" should probably mean (to decide, not presumed):**

1. **One organizing shape.** If per-module files are right for node-shim at 8.6k lines,
   they are right for bun-shim as it grows — and bun-shim is where the least machinery
   is pointed today.
2. **One way to declare a surface**, machine-readable for both, so "what do we claim to
   provide" and "what does the bundle actually use" can be diffed for either layer. The
   node-shim API-surface gate already does this for one side.
3. **One wall convention.** node-shim has named-throwing walls and tripwires; bun-shim's
   equivalents are ad hoc. A wall should look the same in both layers and fire on USE.
4. **The naming is already right and should be preserved deliberately:** both are named
   for what they PROVIDE (bun-shim provides Bun; node-shim provides Node), not for what
   they run on. A future rename could easily flip one and make the pair incoherent.
5. **Assert the oracle invariant** rather than relying on build-naude reading the right
   path: naude must contain bun-shim and must NOT contain node-shim. If that ever stops
   being true, every naude-vs-quaude differential silently stops meaning what we think.

**Related:** the shim tests do not run on the engine (filed separately) — which bites
node-shim hardest, since it is the layer that only exists there.

Unmeasured. A direction (reorganise the shims).

### Revisit the CLI and subcommands (user, 2026-08-25)

**The user:** "let's revisit the clode CLI and subcommands, given how we build quaude by
default and also naude, and how building is mostly all that clode does".

**The surface today, measured:**

    subcommands   build   fetch   watch        (+ --help, --version)
    flags         --out  --naude  --target  --self  --verbose

**The tell is in clode's own help text:**

    clode build --naude --target Y   cross-build a naude for macos/linux/windows ...
                                     anything else: plain --target builds a quaude instead

`--target` means something different depending on whether `--naude` is present, and the
help has to explain the fallthrough. That is what conflated axes look like from outside.

**What is actually being expressed is a small matrix on an ad-hoc flag surface.** There
are THREE products —

    quaude          the default: engine + compiled Claude Code
    naude           --naude: a Node SEA, Node hosts only
    clode itself    --self: the standalone native builder

— crossed with ONE platform axis (`--target`), and the two are not orthogonal today.

**And "building is mostly all clode does" is literally true of the verb list.** `fetch`
obtains the upstream provider (a prerequisite), `watch` runs one update-signal check (a
notification). Neither is a peer of `build`; both exist in service of it.

**Options to weigh, none decided:**

1. `clode build <product> [--target P]` — product as a positional, platform orthogonal.
   Says what it builds, and `--target` finally means one thing.
2. `clode` with no arguments builds a quaude for this machine, since that is the common
   case; everything else is explicit.
3. Keep `build` but make the product a real flag family and orthogonalise `--target`.
4. Fold `fetch` and `watch` into a shape that says they are about the PROVIDER, not the
   build — e.g. `clode provider fetch` / `clode provider check`.

**Two constraints the redesign inherits:**

- **The env-var review is the same conversation.** 51 CLODE_* names are read by shipped
  code and 0 are documented, against 4 flags. If building is what clode does, its inputs
  belong on the command line — so whatever the CLI becomes should absorb the knobs that
  survive that review rather than leaving two parallel input systems.
- **The domain-language item lands here too.** "fuse" appears in user-visible strings;
  whatever the CLI says should already speak the new vocabulary rather than being renamed
  twice.

**Sequencing:** after the release. This is a breaking surface change, and it wants to
happen once, with the vocabulary and the surviving knobs already decided.

Unmeasured. A direction; phase 3 (below) decided the surface.

### Domain language: stop saying "fuse" (user, 2026-08-25)

**The user:** "You keep saying 'fused' like it means something to me because the code
apparently says 'fuse'. I've learned what you mean by it but I want to change the code
language and your language when talking about it."

**The earlier half-measure was wrong, and the user said so plainly.** A prior note had it
as: use build language in specs/docs/messages, leave the fuse symbols in code "until a
deliberate rename", and map between them. When I apologised for letting the code word leak
into conversation, the user rejected the whole framing:

> "No, the code convention absolutely should leak into the conversation. It's the code
> convention that I want to change, not specific rules for how you talk about this
> particular code."

That is right, and it is the same principle as the rest of this overhaul: a translation
layer between the code's vocabulary and the humans' is a fact stored in two places, and
somebody has to maintain the mapping. **There is no conversational half to fix — there is
only the rename.** Until it lands, speaking the code's word when discussing the code is
correct; the mismatch is the bug and should stay visible.

**Scope, measured 2026-08-25:**

    145  files mention "fuse"
      8  files whose NAME says fuse (clode-fuse.cjs, quaude-fuse.js,
         cross-fuse/action.yml, four tests, one Dockerfile)
     ~11  user-visible strings printed to stdout/stderr

    heaviest: libexec/clode-fuse.cjs 86 · build-leg/action.yml 45 · quaude-fuse.js 35

**THE TRAP: "fuse" names TWO different operations, and a find-replace would flatten them.**

1. the WHOLE act of producing a quaude — extract, transform, compile, assemble, smoke.
   That is what `clode build` already calls itself, and what a user means.
2. the SPECIFIC step of appending the member archive to an engine binary. Today that is
   also "fuse" (`quaude-fuse.js` does exactly this and nothing else).

Renaming (1) to "build" while leaving (2) unnamed would lose a distinction the code
genuinely needs. So the rename has to introduce a word, not just remove one.

**Proposed vocabulary — the user picks, this is a starting point:**

| today | proposed | why |
|---|---|---|
| fuse (whole) | **build** | matches the command and the user's mental model |
| fused (adj.) | **built** | "a built quaude", not "a fused quaude" |
| cross-fuse | **cross-build** | same, and `--target` already says it |
| fuse (append step) | **assemble** or **pack** | needs its own word; it is a real, distinct operation |
| `libexec/clode-fuse.cjs` | `clode-build.cjs` | |
| `libexec/quaude-fuse.js` | `quaude-assemble.js` | it appends the archive; that is all it does |

**Why this belongs to ★★★ and not a tidy-up pile:** the overhaul's goal is that one place
answers a question and the answer is legible. A word that has to be LEARNED before the
build makes sense is the same tax as a fact stored in two places — it just gets paid by
the reader instead of the maintainer. And the giveaway that it is genuinely confusing is
that it names two operations at once.

**Sequencing:** after the release, and probably alongside whatever moves
`clode-fuse.cjs`/`quaude-fuse.js` anyway (the second-half language question). Renaming
files twice would be worse than renaming them once, later.

**THE MAP:** <https://claude.ai/code/artifact/d5ecba30-da4f-4f61-a83e-f310bac959af>
— "clode build system — a map before moving", the zeroth deliverable. Measured from the
tree on 2026-08-21: the two-pipeline diagram, which stages are compilation concerns
versus orchestration, the four original arguments for migrating and which of them have
since been closed INSIDE the existing script, and the constraints any plan must respect
(canonical-LE is load-bearing; patch order is enforced; `clode build` must work with Node
absent; vendor off NFS but not reapable; ccache belongs to this work, not before it).
Read it before touching this item — everything below is a delta on it.

**One thing to reconcile, and it is on-topic for this overhaul.** The map says
`CLODE_* knobs: 25 (7 documented)`. Counting on 2026-08-25 gave 116 distinct CLODE_*
names, 51 read by SHIPPED code (libexec + bin), and 0 documented in clode's usage text.
Both numbers are probably honest under different definitions — "knobs a user might set"
versus "environment names the code reads" — but nobody can tell which from either
artifact, and that is the disease: two measurements of the same thing, no single place
that answers it. Whatever the env-var review decides, it should leave ONE count that is
derived rather than asserted.

Unmeasured. The rename largely landed (a vocabulary gate under test/ guards it); what this entry still claims (one
derived count) was not re-checked.

### ★★ Anchors exist TWICE, by hand (2026-08-25)

    libexec/extract-claude-js.cjs      17 anchor definitions
    libexec/inspect-claude-bundle.cjs  18 hand-written MIRRORS

The mirroring is documented in inspect's own comments — "a VERBATIM mirror of
extract-claude-js.cjs's SNAPSHOT_GEN", "in lockstep with extract-claude-js.cjs". Lockstep
maintained by discipline is lockstep that breaks: `snapshotGeneratorPresent` gated on a
SUBSTRING NEAR the anchor rather than the anchor, and reported the site healthy for three
releases while the hook was dead.

One definition, two consumers. Whether that is a shared module or a shared library is the
same question as the second-half language note; the duplication is a defect either way,
and it is the cleanest single example of the duplicated-truth problem ★★★ exists to fix.

Measured: `grep -n -i "mirror" libexec/inspect-claude-bundle.cjs`: seven anchors there still say they mirror
extract-claude-js.cjs (SNAPSHOT_GEN, AUTOUPDATER_SPAWN, NATIVE_AUTOUPDATER, LEGACY_AUTOUPDATER,
MANUAL_UPDATE_DISPATCH, UPDATE_NOTICE_ANCHOR and the update-hint shapes); the Remote Control anchor is now imported,
not mirrored (2026-11-18).

### ★★ The shim tests do not run on the engine (2026-08-25)

**PROVEN, and it paid immediately.** A feasibility spike ran the suite on the engine and
found SIX genuine shim bugs plus two product bugs that node-hosted testing had been
hiding. All eight are now FIXED (see git log for 2026-08-25); the spike's harness is NOT
yet integrated.

    C1  fs dropped the CREATE MODE            writeFileSync/openSync/appendFileSync gave
                                              0644 for {mode:0o755}. The SIBLING of the
                                              cpSync bug found in the field — that fix
                                              covered copyFileSync and never the create
                                              path. promises.writeFile also dropped opts
                                              ENTIRELY (encoding as well as mode).
    C2  deepStrictEqual APPROVED UNEQUAL      Map/Set/Date/RegExp/boxed/typed arrays keep
        VALUES                                contents in internal slots; it walked
                                              ownKeys only, so both sides looked like {}.
                                              assert.deepStrictEqual delegates to it.
    C3  crypto.randomBytes threw above 64KB   WebCrypto caps getRandomValues at 65536;
                                              node has no cap. Now chunked.
    C4  os.networkInterfaces returned an       node keys by interface name. The existing
        ARRAY                                 test asserted `typeof === 'object'`, which
                                              an array satisfies — green, wrong shape.
    C5  util.inspect was JSON.stringify       Errors printed as '{}', and it THREW on
                                              circular objects and BigInt. Since it backs
                                              console.log, an error logged during a
                                              failure vanished exactly when needed.
    C6  buffer-lite搜索 silently wrong         Uint8Array.indexOf coerces a string needle
                                              to NaN, so indexOf('cab') was -1 and
                                              includes() false. concat ignored
                                              totalLength; no toJSON.
    C7  clode-watch spawned process.execPath  Under a fused clode that is the clode
        (PRODUCT bug)                         binary; the spawn failed, was swallowed, and
                                              HIGH update signals became high=0. The
                                              identical trap is documented at
                                              clode-fuse.cjs:294.
    C8  platform-tag emitted an EMPTY FLOOR   os.release() is '' under a node-free clode,
        (PRODUCT bug)                         so non-darwin/linux/win32 produced `netbsd-`
                                              silently. Now walls.

**C5 is a partial fix, deliberately.** util.inspect is not node-exact: no colours, no
depth/breadth options, no getter evaluation, spacing differs. What it now guarantees is
that it NEVER THROWS and never returns '{}' for a value with content. Widen it when a
caller needs more, not speculatively.

Unmeasured. Which shim tests run on the engine today was not counted; a list of test files spawning tjs vs node would.

### ★★ Finish the engine-test migration (2026-08-25)

The spike above proves the approach; the harness is uncommitted in an agent worktree. What
it established, measured:

- **A node:test-shaped harness is enough.** The suite uses `test(name[,opts],fn)`,
  `t.skip()`, `t.diagnostic()` and nothing else — ZERO files use `describe`, `it`,
  `t.plan`, subtests, `mock` or reporters.
- **Full sweep, 199 files unmodified on the engine: 90 pass / 106 fail / 3 hang.** That is
  a FLOOR — the spike's worktree had no `build/` and no `deps/claude/node_modules`.
- Rough shape: ~45-55% run as-is; ~20% need one mechanical change, almost always
  replacing `process.execPath` with an injected node (`CLODE_NODE`) — and many files
  already have that seam; ~10% need loader work (`.mjs` requires,
  `createRequire(import.meta.url)`); ~15-20% should STAY on node as the oracle (PTY,
  SEA/naude legs, fidelity differentials that already drive the engine as a subject).

**THE DESIGN CONSTRAINT TO DECIDE FIRST: it must run in TWO LABELLED CONFIGURATIONS.**
With `NODE_PATH` unset you are testing the clode-native toolchain (`buffer-lite`); pointed
at the ext-dep closure you are testing what quaude ships (feross/buffer). C6 exists ONLY
in the first, and the spike nearly reported it as a general Buffer catastrophe before
checking. A migration that runs one leg will confidently mislead about the other.

**Anti-flattery requirement, non-negotiable:** the harness must supply `test`/`assert`
plumbing and NOTHING else. The spike validated this by sabotaging `path.join` and watching
the shim test go red while a pure-JS control stayed green. Any future harness change
should be checked the same way — a harness that stubs enough to pass reproduces the exact
defect this work removes.

Unmeasured. The engine-test migration's state was not re-audited.

### ★★ s390x ATTEMPTS the cross-fuse onto big-endian and throws the result away

The `linux-s390x-musl` leg's `verify: qemu-user` does a "level-2.5 full fuse
attempted+logged". That is exactly the operation canonical-LE exists to make safe — an
LE host producing bytecode a BE target must load — and its outcome is LOGGED, NOT
ASSERTED. The leg is also `soft-fail: true` and release-tier only, so it never runs on
push.

Making that assertion real would turn the project's largest untested property into a
five-minute signal. Related: the matrix note above (published-but-ungated legs) and the
canonical-LE risk below.

Unmeasured. The s390x leg's level-2.5 attempt needs that leg's log.

### ★★ canonical-LE is knowingly incomplete, and the code-split path multiplies the risk

`test/fixtures/bc-le-baseline.json`, measured with both engines from one release build
(s390x under qemu-user):

    stress(inline)                        identical
    build/bundle/clode-main.bundle.cjs    differs
    libexec/node-shim/loader.cjs          differs      <- "the known regexp wall"

Synthetic corpora match byte-for-byte; REAL files diverge from offset 1, because
libregexp stores compiled regexps in host byte order. Tracked as a ratchet rather than
failing the release, deliberately.

Measured: `grep -c differs test/fixtures/bc-le-baseline.json`: 3 (2026-11-18).

Unmeasured. Whether a BE engine still differs needs ultimate-hat's s390x run.

### MEASURED 2026-08-26 — ROUNDING ERROR, leave it. (was: does the BE regexp mitigation cost real time?)

**ANSWERED. ~0.2% of CPU in every workload measured, and it does not grow with session
length.** The mitigation stays as it is; the optimisation below is recorded as available,
not needed.

**Mechanism, from the patch:** `OP_regexp` calls `js_re_recompile_le()` under `is_be()`,
which does `JS_ToCStringLen2(pattern)` + `lre_compile()` + an alloc, and never writes back
to the cpool — so a literal inside a function recompiles on EVERY evaluation. Its
structural discriminator makes freshly-parsed literals free, which is irrelevant to
quaude: the loader runs `cli.qbc`/`graph.qbc` through `evalBytecode`, so on a BE target
every literal in the bundle is LE-deserialized and recompiles.

**Method.** Instrumented the off-repo vendor quickjs with an `OP_regexp` counter, a
distinct-pattern set, a `CLOCK_MONOTONIC` accumulator, and `CLODE_RE_FORCE=1` to perform
the identical recompile work on this LE box. Instrument validated against the wall clock
before use ([[instruments-lie-check-them-first]]): 100,007 evaluations — instrument
824.5 ms, wall-clock delta 820 ms, agreeing to 0.6%.

**Measured (darwin-arm64, recompile forced):**

    workload                          OP_regexp   distinct   recompile
    --version boot (2.1.218)              2,805         72      2.00 ms
    1 mock agentic Bash turn             12,505        957   15.0-21.1 ms
    15 mock agentic Bash turns           38,588        957   54.5-56.5 ms
    --version boot (2.1.246, 53MB)        3,270         72      2.18 ms
    1 / 15 turns (2.1.246)         18,852/49,601  1,278/1,278  37.6/71.8 ms
    TUI boot + trust (real PTY)          18,432      1,022     22.1 ms
    + 400 keystrokes (~46s)             182,272      1,025    104.3 ms  (~0.21 ms/key)
    TUI idle, 120s                     +216 evals   1,022 (flat)  +0.50 ms

Per-recompile: 0.7-2.0 µs for real bundle patterns. A/B wall-clock on a whole boot is
BELOW THE RESOLUTION OF `time` (2.1.218 off 3.43s / on 3.43s).

**Two findings that matter more than the percentage:**

1. **The cost does not grow with session length.** Distinct patterns are FLAT — 957 at
   turn 1 and 957 at turn 15, 1,278 and 1,278 on 2.1.246, 1,022 -> 1,025 across 400
   keystrokes. Every marginal cost is recompiling a pattern already seen.
2. **The code-split fear did not materialise.** 2.1.218 -> 2.1.246 is 2.5x the bundle
   (20MB -> 53MB) but only 1.17x the boot evaluations and the SAME 72 distinct boot
   patterns. 20,000 lines of tool output added 80 evaluations — there is no
   per-line/per-token literal in the hot path. That was the specific worry when this was
   filed, and it is retired.

**Derived for Tiger PPC** (40x from [[tiger-ppc-quaude-perf]]; percentages carry because
numerator and denominator are the same slow CPU): ~90 ms added to a ~40,000 ms boot,
~95 ms per tool turn, ~8 ms per keystroke, ~0.17 ms per idle second.

**NOT MEASURED, stated plainly:** no BE run — the Tiger guest was down (ssh refused) and
ultimate-hat's docker context timed out, killing the qemu-s390x route. And the corpus was
an extracted 53MB CJS rather than a real `graph.qbc`; the same JS executes, but that was
not confirmed on a built quaude. Cheapest confirmation when a rig returns: `gh run
download` the s390x tjs artifact, run the same instrumented count under
`qemu-s390x-static`, compare `recompile_ns` against an LE control.

**If ever optimised**, the headroom is real and the prize is small: caching by pattern
cuts boot from 3,270 to 72 compiles (-98%) and a 15-turn session from 49,601 to 1,278
(-97%) — about 88 ms at boot and 2.8 s per long session on Tiger.

**Superseded framing kept for the record:** — the fix
is known and cheap if the numbers justify it, and unnecessary if they do not. It sat
un-headed inside this section for a day, which is why it is being given its own heading:
a to-do that `grep '^## '` cannot find is not tracked, it is stored.

**AND THE COST FALLS ON THE WRONG PLATFORMS (user, 2026-08-25): "I would hope that we
wouldn't punish platforms that are already slow."** The mitigation is a runtime
RECOMPILE at every `OP_regexp` — i.e. every time a regex LITERAL is evaluated — and it
fires only when `is_be()`. So little-endian hosts pay nothing and the entire cost lands on
m68k, sgimips, macppc, hppa and sparc: the oldest and/or emulated targets. That is a
performance regression aimed precisely at the machines with the least headroom, and the
code-split bundle multiplies the number of literals involved.

Correctness is not the worry here; the pattern string is endian-neutral, so recompiling
from it is right by construction. **The worry is that BE targets get slow rather than
wrong**, and slowly enough that nobody notices it as a regression.

**The fix is local and cheap if it bites:** cache the recompiled blob keyed by the
pattern (a literal's pattern never changes), or hoist to compile-once-per-module, both
inside the same opcode. Neither touches serialization or canonical-LE. Measure before
building: a BE leg that reports startup and a PONG turn's wall-clock would say whether
this is a real cost or a rounding error.

**Why this got sharper on 2026-08-25:** the sparc leg is CROSS-FUSED from x64, so an LE
host's bytecode must load on a BE target. Until now that meant one CJS blob. It now means
**1,459 ESM modules and 41MB of bytecode**, and those modules are dense with regex
literals — the exact construct behind the known wall, multiplied by three orders of
magnitude. Whether it bites is unknown: the modules may carry regexps that recompile
cleanly on read, which is what canonical-LE was for. Nothing green today can see it.

Unmeasured. The cost is measured (~0.2% CPU); its closing risk ("nothing green today can see it") is unmeasured by
definition: a BE quaude reading code-split bytecode would see it.

### ★ tjs_evalBytecode over-consumes its argument (SIGABRT at teardown)

`src/mod_engine.c:138` (was :148; the call is at :152) does `JSValue obj = argv[0]` and hands it to `JS_EvalFunction`,
which CONSUMES it, while the caller still owns `argv[0]`. Refcount underflow, symbolicated:

    abort <- js_free_value_rt <- free_var_ref <- js_bytecode_function_finalizer
          <- free_gc_object <- JS_RunGC <- JS_FreeRuntime <- TJS_FreeRuntime <- main

Pre-existing, not from the import.meta work — `compile()` + `evalBytecode()` of
`globalThis.__D = 42;` aborts identically on both engines. **quaude is unaffected** (the
deserialize path exits 0), so this is not urgent; but any stock user of
`tjs.engine.compile` + `evalBytecode` crashes at exit, and a test harness that checks exit
codes would see 134 for a run that succeeded.

Measured: `tjs run` of `tjs.engine.evalBytecode(tjs.engine.compile(<globalThis.__D = 42;>))` on the tjs engine the
suite uses (darwin-arm64): prints D= 42, then exits 134 (SIGABRT) (2026-11-18).

### ★★ Rationalize the push-CI and tag-release matrices (user, 2026-08-25)

**The user's reaction on learning `linux-s390x-musl` is released but not in CI:** "I keep
being surprised at the ways our push-to-build and tag-to-release matrices are different.
That needs to get rationalized so it's hard to diverge by mistake."

Measured the same day:

    ci-tier legs        28
    release-tier legs   42
    PUBLISHED legs      35
    PUBLISHED but NOT in the ci tier   11

The eleven we ship without per-push gating:

    linux-s390x-musl        <- BIG-ENDIAN
    linux-x86-musl          <- 32-bit
    linux-armv7-musl        <- 32-bit
    linux-arm64-musl        linux-ppc64le-musl      linux-riscv64-musl
    linux-loongarch64-musl  netbsd-arm64            freebsd-arm64
    openbsd-arm64           openindiana-amd64

**This is why we have no big-endian or 32-bit signal.** Every leg that would exercise
those properties is either unpublished-and-untested or published-and-untested. On
2026-08-25 the entire BE/32-bit answer for the code-split release sat behind the SLOWEST
emulated NetBSD legs, while a 5-minute qemu-user s390x leg existed and simply did not run.

**The invariant already exists — as prose, enforced by example.** `test/tjs-legs.test.cjs`
asserts "if we ship it, CI gates it", but only inside a loop over TWO HARDCODED NAMES:

    for (const name of ['netbsd-m68k', 'netbsd-sparc64']) {
      ...
      assert.strictEqual(l['soft-fail'], undefined,
        `${name} publishes, so CI must gate it (if we ship it, CI gates it)`);

So the rule is stated, believed, and checked for 2 of 35 published legs. That is the same
shape as every instrument failure of 2026-08-25: a check that looks ADJACENT to the
property instead of AT it.

**The cheap fix, and it is a property not a list:** every leg with `publish` must be in
the ci tier and must not be `soft-fail`. Any exception carries a written, dated reason in
the manifest — the same shape as EXPECTED in upstream-drift-check.mjs, where an
undeclared entry is an error rather than a silence.

**The real decision behind it, which is the user's to make:** adding 11 legs to per-push
CI costs runner time (they are qemu-user and VM legs). The honest options are

1. gate them — pay the runner time;
2. stop publishing the ones we will not gate — ship less, honestly;
3. keep publishing with a recorded, dated reason per leg — but then the reason must live
   in the manifest and be asserted, not be an accident of two tiers drifting.

Any of the three is defensible. What is not defensible is the current state, where the
difference between "what we build on push" and "what we ship on tag" is discoverable only
by diffing two tiers by hand.

**Related and already actionable:** s390x's leg does a "level-2.5 full fuse
attempted+logged" — it ATTEMPTS the exact cross-fuse-onto-BE that canonical-LE exists to
make safe, and throws the result away. Making that assertion real, and promoting the leg
to ci, would turn the project's largest untested property into a 5-minute signal. See
also the canonical-LE baseline, which records `differs` for real files (the regexp wall)
while synthetic corpora match.

Unmeasured. The push-CI vs tag-release matrix divergence; test/tjs-legs.test.cjs's CI_EXEMPT is the measure of the
closed half.

### The tests under a CMake/CTest build (design discussion, 2026-08-25 — not decided)

Companion to the "what language is the SECOND half" note below: same decision seen from
the test side. Measured composition:

    199  test files
    112  spawn a real binary (integration)
     87  pure unit tests, no spawn
     14  use node as an ORACLE (compare against node's own behaviour)
     38  `shell: bash` steps across ci.yml + build-leg   <- the Windows problem

**Which MUST stay JavaScript — only two categories, both smaller than they look:**

1. The 14 oracle tests. Node IS the subject; that is the sanctioned Node use under
   [[node-only-as-oracle]].
2. Anything asserting shim behaviour under the engine.

**And (2) exposes something worth fixing regardless of any language decision:** those
tests mostly do NOT run under the engine today. `npm test` is node:test, so the shim is
`require`d into NODE. That exercises the shim's logic and says nothing about its behaviour
on quickjs — which is where it ships. The Haiku "SIGKILLed child reported as exit 0" bug
and the Haiku write deadlock were both found by clode RUNNING ON THE ENGINE, not by these
tests. **Running the existing suite under the engine is worth more than rewriting any of
it in C**, and it is the step that makes correctness observable in the environment that
ships.

**Which could be C:** the byte-level ones — bun-graph decode, archive format and attest,
sha256, tar KAT, canonical-LE bytecode equivalence — plus the anchors-and-splices tests
if the anchors move. The principle that scales: **a test follows its subject.**

**The 112 integration tests are language-agnostic.** They spawn a binary and assert on
output and exit code, which is already the CTest model.

**Shell that must also run on Windows.** This is where CMake earns its place, and it is
not CTest specifically — it is `cmake -E` (portable copy, compare_files, rm, tar, env)
and `cmake -P` script mode. The 38 bash steps become CMake scripts that run identically
on Windows, instead of today's dependence on bash being present on the runner.

**Would CTest run them well? Yes — and four of its properties map onto bugs from
2026-08-25:**

| CTest property | the bug it would have prevented |
|---|---|
| `ENVIRONMENT` per test | an exported `CLODE_CLAUDE_BIN` leaking into a later test run |
| `SKIP_RETURN_CODE` | "60 skipped" being uninformative; skips become reported WITH REASONS |
| `RESOURCE_LOCK` | tests sharing the vendor tree / provider store contaminating each other |
| `FIXTURES_SETUP` / `FIXTURES_REQUIRED` | build one quaude, run N assertions against it, instead of depending on ambient state |

**Honest weakness:** CTest's assertion model is coarse — exit code plus output regex — so
rich per-assertion reporting must come from the test binary. For 87 unit tests with many
assertions each, node:test reports better. The answer is NOT to atomize: register a
node:test file as ONE ctest entry, not one per assertion.

**Incremental path:**

1. **CTest becomes the front door now**, wrapping suites as they are. Zero rewriting, and
   it immediately buys per-test environment, labels, timeouts, resource locks and real
   skip reporting — several of which are direct answers to the coverage-that-turns-on-
   and-off problem recorded above.
2. Run the suite under the ENGINE, not node. Highest-value step, independent of language.
3. Tests migrate by subject as their code does.
4. Replace the 38 bash steps with `cmake -P` at whatever pace suits.

Unmeasured. A design discussion, not decided.

### What language is the SECOND half? (design discussion, 2026-08-25 — not decided)

The build has two halves that get conflated because one command runs both. Building the
ENGINE is a C compile: patch a pinned txiki checkout, fix up portability bugs, regenerate
bytecode, CMake, verify. Building a QUAUDE is not a compile at all — it extracts the
Claude Code bundle, appends it to an engine as a trailer, and smoke-tests the result.
Only the first half is a natural CMake candidate. The second is data handling that
happens to be written in JavaScript.

**The question (user):** greenfield, with CMake in mind, what else might the second half
be? Could it be C? Would that serve cross-quaude and the no-Node-in-dev goal? What are
the payoffs, and how would we move incrementally?

**Measured composition (2026-08-25):**

    extract-claude-js.cjs   1062 lines   68 anchor/regex sites
    clode-fuse.cjs          1587
    bun-graph-plan.cjs       220
    bun-graph.cjs            189
    bundle-carve.cjs          38

    node builtins across the graph/extract path:  node:fs x2, url x2

**FIRST CORRECTION TO THE PREMISE: the second half is already Node-free.** It runs under
our own engine — that is what `clode build --self` producing a builder that works with
Node absent from PATH proves. So a C port would NOT advance "no Node in dev": Node lives
in `scripts/build-tjs.cjs` (the ENGINE half — the CMake candidate) and in the test suite.

**Cross-quaude: neutral.** The cross constraint is that bytecode must be readable by the
target engine, solved by canonical-LE inside the engine. The driver's language does not
touch it.

**Could it be C, by part:**

| part | verdict |
|---|---|
| trailer scan, module-table decode, topo sort, archive assembly, sha256 | yes, comfortably — C's home turf, and `bun-graph.cjs` is already written in that idiom (Uint8Array, integer math) so it could move |
| the 68 anchors and splices | see the CORRECTION below — my "slow edit loop" objection was measured and is false, and dropping it turns this row from the crux AGAINST into an argument FOR |
| bytecode compilation | neither — it is the engine's API wherever it lives (but see below) |

**CORRECTION (user, same day): the "slow edit loop" objection is false — measured.**

I claimed moving the anchors to C meant "the slowest edit loop". The user's counter was
that anchors and splices can be their own `anchors-and-splices.so`, relinked incrementally.
Measured on this box, a realistic stand-in for that component (2000 lines, 68 pattern
sites plus splice helpers):

    cc -O2 -fPIC -shared   full build   0.15s
                           relink after a one-line edit   0.10s

That is faster than Node's own startup. The objection was an assertion I had never
tested — the exact failure mode this session kept finding elsewhere. Withdrawn.

**AND DROPPING IT SURFACES A BETTER ARGUMENT FOR C, which I had not made.** The anchors
exist TWICE today, by hand:

    libexec/extract-claude-js.cjs      17 anchor definitions
    libexec/inspect-claude-bundle.cjs  18 hand-written MIRRORS

The mirroring is documented in that file's own comments ("a VERBATIM mirror of
extract-claude-js.cjs's SNAPSHOT_GEN", "in lockstep with extract-claude-js.cjs"). It is
not hypothetical drift: `snapshotGeneratorPresent` gated on a SUBSTRING NEAR the anchor
instead of the anchor, so it reported the site healthy for three releases while the hook
was dead — one of the four instrument failures of 2026-08-25.

A shared `anchors-and-splices` library, linked by both the extractor and the inspector,
makes that duplication structurally impossible. That is a LINEARITY win of the kind the
★★★ overhaul is actually for — one place answers the question — and it is available
whether the library is C or JS, but C is what makes it natural to link from a CMake
build.

**What genuinely remains as a cost:** the one-time port of 68 anchors across a regex
dialect boundary (JS named groups and backreferences to PCRE), on the most
fidelity-critical strings in the project. Mitigable, and the mitigation is obvious
because we have the bundles: run both implementations over real 2.1.210/.215/.218/.241/
.243/.245 binaries and require identical match sets before switching. That is a
differential test, not a leap.

**ARGUMENTS FOR C THAT SURVIVED SCRUTINY (user's, and stronger than my first answer):**

1. **Legibility/linearity.** A CMake build that compiles almost entirely C is one build
   system, one language, one mental model — no "which half am I in". Plus a payoff I
   missed: a C clode could LINK libquickjs and compile bytecode IN-PROCESS (`qjsc.c` is
   already that program), deleting today's oddest step — spawning the freshly built
   template to act as its own bytecode compiler. BC_VERSION lockstep would then hold BY
   CONSTRUCTION rather than by the writer==runtime convention we maintain by hand, and it
   might simplify the CLODE_TARGET_TEMPLATE dance.
2. **Slow weird machines.** The one hard number is **~30s clode startup on Mavericks**
   (fast hosts are not compile-bound; the floor box is). Essentially all of that is
   parsing/compiling clode's own JS, and a C binary makes it ~0. The work itself — regex
   over 28MB, sha256 over 60MB — would also speed up in an interpreter-vs-native
   comparison.

**THE COUNTERARGUMENT (user's, and the heaviest):** we would stop exercising QuickJS in
clode itself. Verified: `.github/actions/build-leg/action.yml` fuses `clode build --self`
on EVERY leg and then uses that binary to build a quaude. So on ~15 platforms per push,
clode-as-JS-on-the-engine does real work — 360MB read, 68 anchors over 28MB, 1459 module
compiles, archive assembly. That is the shim's fs/spawn/path surface under load, per
platform, and it has caught things a quaude session would not: the shim reporting a
**SIGKILLed child as exit 0** (cost a day on Haiku), `cpSync` **dropping file mode**, the
**Haiku write deadlock**. A C clode loses exactly those.

**Where this lands, not decided:**

- **Split by VOLATILITY rather than wholesale.** C for the hot, stable spine (binary
  read, decode, sha256, archive, bytecode via linked libquickjs); engine JS for the
  anchors and splices, which change every few upstream releases and want a 10-second edit
  loop. Costs some linearity — two languages — but keeps clode running the engine on
  every leg, so the coverage counterargument answers itself.
- **Or full C, paying explicitly** for the lost coverage with a per-leg engine-exercise
  suite. Defensible, but a deliberate replacement for ACCIDENTAL coverage tests what
  someone thought of, and nobody would have thought of the Haiku exit-code bug.

**NEXT STEP, and it is small: profile a Mavericks build.** This repo's own doctrine is to
profile on the slow box before choosing a lever ([[profile-on-slow-box-first]]). We have
the 30s startup number and no breakdown of the rest. If the time is mostly startup, the C
spine buys nearly all of it while the anchors stay cheap to change — and the decision
makes itself.

Unmeasured. A design discussion, not decided.

### ★★ Critically review the environment variables (user, 2026-08-25)

**THE QUESTION TO ANSWER (user, sharper than the original framing):**

> "if we had zero CLODE_* env vars, what would break?"

That inverts the default. "Which can we remove?" assumes keeping and asks for a reason to
delete; this asks each one to justify existing.

**A first pass at answering it, 2026-08-25:**

     51  CLODE_* vars read by SHIPPED code (libexec + bin)
      0  documented in clode's usage/help text
      4  command-line flags in total: --help --naude --verbose --version

The literal answer is **nothing a user could know they were relying on** — all 51 are
undocumented back doors. `--verbose` already exists as BOTH a flag and `CLODE_VERBOSE`,
which is the shape survivors should have: clode is a command that builds, and a command's
inputs are arguments.

**The builder/runner leftover is visible in the list, not merely suspected.** These are
read by the shim INSIDE A BUILT QUAUDE, not by clode:

    CLODE_TTY_FOCUS  CLODE_TTY_MOUSE  CLODE_SHADOWS  CLODE_KC_MODE
    CLODE_RG_UNTRANSLATABLE  CLODE_NO_WATCH  CLODE_WATCH_INTERVAL

Target runtime knobs wearing the builder's prefix. Setting `CLODE_*` to affect a running
quaude is reasonable given the name and wrong given the architecture; whatever survives
probably should not say `CLODE_` at all.

**Groups, so the review is a few decisions rather than 51 arguments:**

| group | examples | plausible answer |
|---|---|---|
| host-tool overrides | `CLODE_BFS` `CLODE_UGREP` `CLODE_RG` `CLODE_SHA256` `CLODE_ZSTD` `CLODE_NPM` `CLODE_NODE` | seven vars (ten until CLODE_TAR/GZIP/UNZIP went, 2026-11-27) for "use this binary" is seven chances to disagree; one flag or a config file |
| paths / state | `CLODE_CACHE` `CLODE_DEPS` `CLODE_STATE_ROOT` `CLODE_PROVIDERS` `CLODE_LIBEXEC` `CLODE_VERSION_DIR` | genuinely useful for isolation; needs ONE story, not six |
| input selection | `CLODE_CLAUDE_BIN` `CLODE_TJS` `CLODE_TARGET_TEMPLATE` `CLODE_MAIN_BUNDLE` `CLODE_TEMPLATES*` | these change WHAT IS BUILT — the dangerous group. Flags, and announced |
| network | `CLODE_RELEASES_URL` `CLODE_CHANGELOG_URL` `CLODE_TEMPLATES_BASEURL` `CLODE_UPDATE_CHANNEL` | mostly test seams pointing at local servers |
| debug | `CLODE_SHIM_DEBUG` `CLODE_SHIM_TRACE` `CLODE_PROBE` `CLODE_RG_DEBUG` `CLODE_HINT` | most defensible; still one name per idea |
| target runtime | the TTY/shadow/watch set above | wrong prefix entirely |

**The user's framing:** "I worry that we have a lot of unneeded env vars left over from
before we discovered the architecture that clode is only a builder, never a runner. And I
worry that the remaining ones are also susceptible to mistaken usage."

Inventory taken 2026-08-25, so the review starts from facts rather than impressions:

    116  distinct CLODE_* variables across libexec, bin, scripts, test, .github
     28  referenced ONLY in tests or CI — no shipped consumer in libexec/, bin/ or scripts/

The 28 with no shipped consumer:

    CLODE_BAKE_EOF CLODE_BUN_SHIM CLODE_CROSS_BUILD CLODE_CROSS_BUILD_TIMEOUT_MS
    CLODE_DARWIN_PROVIDER_BIN CLODE_ENGINE CLODE_ENV_TEST_NUM CLODE_ENV_TEST_X
    CLODE_GUEST_PACKAGES CLODE_GUEST_SCRIPT CLODE_LEAK_CANARY CLODE_NAUDE_SMOKE
    CLODE_OFFLINE CLODE_ORACLE_BINARIES CLODE_QUAUDE CLODE_QUAUDE_EXE
    CLODE_REGEN_URL_GOLDEN CLODE_REGEN_URL_REJECTS CLODE_SCREEN CLODE_SELF
    CLODE_SHIM_WALL_BUNDLE CLODE_SMOKE_EOF CLODE_TARGET CLODE_TARGET_KIND
    CLODE_TJS_STUB_SYNC CLODE_TJSC CLODE_UPDATE_CONSTANTS_GOLDEN CLODE_X

Not all are dead — some are deliberate test fixtures (`CLODE_ENV_TEST_X`, `CLODE_X`), and
`CLODE_SELF` appears only in tests because `test/no-clode-self.test.cjs` is a RATCHET
asserting it stays retired. Each needs judging, not sweeping. But others in that list
(`CLODE_ENGINE`, `CLODE_OFFLINE`, `CLODE_TARGET`, `CLODE_QUAUDE`) read like they once had
shipped consumers, which is exactly the leftover the user suspects.

**Mistaken usage is PROVEN, not hypothetical.** On 2026-08-25 I exported
`CLODE_CLAUDE_BIN` for a build; twenty minutes later it silently redirected `npm test`,
failing `the installed provider still carves to a single entrypoints/cli.js module`
because the override pointed at a code-split 2.1.245. I nearly edited that test before
noticing the contamination was mine. The var wins over the clode-managed provider store
(`libexec/clode-resolve.cjs:101`, first check in `resolveClaudeBin`), is unscoped, is
never echoed, and nothing warns that a test run is using an overridden provider.

**Overlapping names for one concept — at least four ways to say "which provider":**

    CLODE_CLAUDE_BIN  CLODE_PROVIDER_BIN  CLODE_PROVIDERS  CLODE_DARWIN_PROVIDER_BIN

and engine selection is spread across `CLODE_TJS`, `CLODE_TJS_OUT`, `CLODE_TARGET_TEMPLATE`.
Whatever survives the cull should have ONE name per concept.

**Questions the review should answer, per variable:** who reads it; is it a user-facing
knob, a test seam, or build-tool plumbing; does it still make sense now that clode is
only a builder and never a runner; and — for anything that changes WHICH INPUTS a run
uses — should its use be announced rather than silent.

**Candidate mechanisms** (decide during the review, do not presume):

1. A single declared registry, so an undeclared `CLODE_*` read is a failure. Same shape
   as the EXPECTED table in `scripts/upstream-drift-check.mjs`, and it makes the count
   ratchet instead of drift.
2. Anything that redirects an INPUT (provider, engine, deps, cache) announces itself on
   stderr when set. My contaminated test run would have said so in its first line.
3. Tests that must not inherit ambient overrides clear them explicitly, rather than
   trusting the shell they happen to run in.

Related: [[isolate-clode-runs-from-user-deps]] (the existing convention of pointing
CLODE_DEPS/CLODE_CACHE at temp dirs) and [[dev-box-state-hides-bugs]].

Unmeasured. A direction; the env-var population was re-measured 2026-09-13 (an entry below), not here.

### Hooks under the code-split bundle: 9 of 9 apply (RESOLVED 2026-08-25)

**snapshot_bridge is fixed, and the investigation found a worse problem underneath.**
Re-pinned to the GENERATOR, not the memoizing wrapper, on measured evidence: `storageV5`
reaches the snapshot down exactly one path (plugin bin dirs appended to `export PATH=`),
the shadow snippets clode's probe reads come from no-argument helpers, upstream's own
first call passes `undefined`, and `iqo` does not touch the memo that `ozn` sets. So
pre-warming via the generator stays a throwaway — the semantics the hook shipped with
through 2.1.241 — while wrapper-pinning would have planted a storageV5-less shellConfig
in the memo the app uses all session.

**The re-pin alone would not have worked.** Awaiting the bridge does not await the
snapshot: upstream's shell-provider builder starts generation and returns without
awaiting the promise, and has done for as long as that shape has existed. Measured:
`await bridge()` resolved 7ms in having read ZERO findings. So the "eager" step was
DECORATIVE even on versions where the anchor matched. The splice now also awaits a
probe signal (`__clodeAwaitSkewProbe`), bounded so a session that never generates a
snapshot degrades rather than stalls.

**And the gate was lying, again.** `snapshotGeneratorPresent` in inspect gated on the
substring `return{provider:await ` instead of the real anchor, so it reported the site
healthy for three releases while the hook was dead. Same shape as patchUpdateHint. Now
mirrors SNAPSHOT_GEN verbatim.

Verified after integration: the hook applies on 2.1.241 (CJS) and on 2.1.243 and 2.1.245
(split), all 9 hooks apply on both split bundles, and the drift check is green on all
three.

No open claim: RESOLVED 2026-08-25, 9 of 9 hooks apply.

### Original entry, kept for the reasoning: 7 of 9 survive untouched; 1 needed a decision

Ran the REAL patch functions from `libexec/extract-claude-js.cjs` against every module of
the 2.1.245 graph (not coarse signatures — the actual anchors):

    patchDoctorWarnings            exactly once   chunk-svasnyw2.js
    patchAutoupdater               exactly once   chunk-b8dwartr.js
    patchNativeAutoupdater         exactly once   chunk-b8dwartr.js
    patchUpdateNotice              exactly once   chunk-svasnyw2.js
    patchRemoteControlUnavailable  exactly once   chunk-tq5wjes2.js
    patchLegacyAutoupdater         exactly once   chunk-b8dwartr.js
    patchManualUpdate              exactly once   chunk-vwrzap7y.js
    patchUpdateHint                2 modules      (correct — global replace, no
                                                   exactly-once contract by design)
    patchSnapshotBridge            NO MATCH       <-- the one real casualty

**Structurally this is good news:** no anchor spans a module boundary, so per-module
patching works and `transform()` keeps its exactly-once contract by applying each patch
across the graph and requiring one hit total. That was the risk I expected to bite.

**The casualty is ordinary upstream drift, not the split.** The snapshot generator gained
a parameter. 2.1.241 (matches the anchor):

    async function G(){let h=await S();return{provider:await I(h)}}

2.1.245, in `chunk-ctcq7phx.js`:

    async function iqo(e){let t=await sqo();return{provider:await NUn(t,{storageV5:e})}}

`SNAPSHOT_GEN` requires `\(\)` and a single-argument inner call, so it matches neither
2.1.243 nor 2.1.245. Confirmed it still applies on 2.1.241, so this arrived with the
.243 line.

**DO NOT re-pin this blind, which is why it is filed instead of fixed.** Two things make
it a semantics decision, not a regex edit:

1. The generator now takes `storageV5`. `patchSnapshotBridge` exposes the function so
   clode's splice can pre-warm it; calling `iqo()` with no argument passes
   `storageV5: undefined`, which may not be what upstream passes.
2. The caller MEMOIZES: `ozn(e){return jC.shellConfig ??= iqo(e), ...}`. Invoking `iqo`
   ourselves creates a promise upstream never sees, so the pre-warm could populate a
   different snapshot than the one the app then uses — a silent fidelity divergence of
   exactly the kind [[fixes-scoped-to-reduce-fidelity-diffs]] warns about.

Candidate targets are the generator itself or the memoizing wrapper `ozn`. Deciding needs
evidence about what upstream passes for `storageV5` and whether the memo is shared —
observable by instrumenting a real run, not by reading minified code.

**Consequence if left:** the eager-snapshot bridge does not apply on 2.1.243+, so
applet-skew findings appear only after the first shell command instead of at startup.
Degraded, not broken. The drift check already gates this anchor
(`snapshot_generator_present`), so it will go red the day .243+ becomes `latest`.

No open claim: the original entry, kept for its reasoning; resolved by the entry above.

### Rebuilding the code-split bundle: EMBED THE GRAPH (decided 2026-08-25, spike green)

**Decision (user):** "Sounds like time to try embedding the graph as is and see how that
shakes out." Chosen over rewriting ESM into a CJS registry.

**Why, in one line:** the rewrite path can corrupt PROMPTS, and it would do it silently.
The bundle ships skill documentation containing the literal text ``| `import` | Call ...``
and a template literal `defaults import com.apple.Terminal`. A regex that mangles those
does not crash — it quietly changes what Claude is told. Three separate hand-rolled
scanners tripped on exactly those strings while I was building the rewriter; the fourth
would have been the one that stopped tripping and started corrupting.

**Spike result — the reassembled graph RUNS.** Feeding the decoded modules to node's own
ESM machinery (link + evaluate + a dynamic-import callback resolving through the same
registry), with node builtins as real externals:

    linked OK        1382/1382 modules, no missing chunks
    evaluated        entry ran, reached main(), resolved dynamic import()s
    ran on into      vendored execa code, 3 modules deep past the entry

Failures now are ENVIRONMENT, not structure — first `globalThis.process` (my sandbox
passed `globalThis: undefined`), then `S("stream")`, Bun's injected CJS-require helper.
Both are what quaude's shim exists to provide. **Not one byte of upstream source was
modified to get there.**

**What is still unbuilt:**

1. An emitter: one artifact holding every module VERBATIM plus the entry name.
2. A resolver for `/$bunfs/root/*` reading from that table. txiki already has
   `tjs_module_loader` wired via `JS_SetModuleLoaderFunc2` (src/vm.c:497), so the engine
   can load modules — the question is exposing an in-memory registry to it, which likely
   means an engine patch. We already patch the engine, so this is known territory.
3. Where clode's hooks apply. They currently patch one big text; with the graph embedded
   they apply per-module. The anchors are regexes pinned to specific sites, so this
   should be mechanical — but `transform()` and every EXPECTED anchor need re-pointing,
   and the fidelity of that is exactly what the drift check gates.
4. naude (the Node SEA variant) needs node's loader hooks rather than txiki's.

**Retired:** `libexec/esm-relink.cjs` (uncommitted) — the ESM->CJS text rewriter. Kept
nothing but the lesson: do not lex minified JS by hand. If a future change ever needs
this again, use the engine's own parser, never a regex.

No open claim: a decision (embed the graph), implemented.

### Coverage that turns on and off with machine state (root-caused 2026-08-25)

**Concrete instance, fixed:** `test/clode-watch.test.cjs` gated 16 tests on
`existsSync(~/.local/share/clode/node_modules/semver)` — the SHARED USER STORE, outside
the repo. CI populates `deps/claude/node_modules` (`npm ci --prefix deps/claude`) and
never that store, so **all 16 skipped in CI, silently, forever**. On a dev box they ran
only if something had happened to prime the store.

Two of them asserted pre-`1af2027` wording ("Node-impacting" vs "repackaging-impacting")
and had been passing for months BY NOT RUNNING. They failed the instant an unrelated
`clode build` created the store at 01:13 on 2026-08-25 — i.e. the suite's answer changed
because of something no one did to the repo.

Fixed by making the gate mirror the resolution order of the code under test
(`libexec/clode-watch.cjs:54-56` checks the store OR the sibling `deps/claude`), so the
tests now RUN in CI. Verified both ways: 25/25 with the store present, 25/25 with
`XDG_DATA_HOME` pointed at an empty dir.

**The general problem, which is NOT fixed and belongs to this overhaul.** At least eight
test files gate on state outside the repo (`REAL_STORE`, `XDG_DATA_HOME`, `homedir()`):

    clode-deps  clode-paths  clode-watch  e2e-self_update
    guard-subcommands-gate  e2e-ctrlz-tui  inspect  clode-resolve

Nobody knows which of them run in CI, which run on a given dev box, or which have been
quietly passing by not running. `npm test` reporting `60 skipped` is not information —
it is a number that changes with the weather.

What this wants, in rough order of value:

1. **A skip census.** Print WHY each skip fired and WHERE the gate looked, so a skip is
   attributable instead of anonymous. Today a skipped test and a passing test are
   indistinguishable in the summary.
2. **Gates that mirror the code under test**, as the clode-watch fix does — never a
   single hard-coded location when the product checks several.
3. **A CI assertion on the skip COUNT** (or better, the skip SET), so coverage silently
   shrinking is a failure. Same shape as the exact-count rule that keeps
   `test/windows-path-ratchet.test.cjs` honest.
4. Longer term, and the real fix: make the suite hermetic enough that these gates are
   unnecessary — which is the same direction as [[node-only-as-oracle]] and the existing
   hermeticity roadmap.

Related doctrine already in the repo: "a skipped oracle is not a pass"
(.github/workflows/ci.yml), and the ambient-red P0 below. This is the third time in two
days that the SUITE, not the product, was the thing lying.

**User directive, and it gates further feature work:** *"I'm tired of the build being so
baroque as to become opaque. We have to have a clear clean well factored fully cross
build before we go any further"* — **including extracting dependencies to standalone
repos where that makes sense.**

**The evidence that provoked it, from one day:**
- `be-oracle` ran 30 times, never caught the big-endian bug it existed for, and its one
  endianness assertion was `assert.ok(x === 'LE' || x === 'BE')`.
- `templates-drift` was red on every push about a STATE (engine sources moved past the
  last release), so main was never green and "is main green?" stopped being answerable.
- I then moved that check into release.yml, where it would have blocked the very release
  that fixes the staleness — it compares against `releases/latest`.
- `haiku-x64`'s `soft-fail: true` was INERT because it publishes, so a dead upstream
  package repo hard-gated every release.
- The provider lookup could kill its own step silently: `find` under `set -euo pipefail`
  exits before the error message that explains it.
- Five separate Windows walls in one chain, each invisible until the previous fell.
- The MCP probe could not distinguish "transport broken" from "the binary never
  launched", and blamed SSE for a spawn failure.
- `spike/quickjs/` — a directory named for throwaway work — holds PINS.md, 23 engine
  patches, atomic-shim.c and the qemu rigs, and four of six engine-recipe inputs.

The pattern is not that any one of these was indefensible. It is that **gates
multiplied faster than the doctrine for what a green means**, and the headline fidelity
number (`floor 6/6`) excludes G2, the only row that involves a real logged-in user.

**Work this implies** (not a plan — the plan comes first, see [[clode-backlog-plan-first]]):
1. Name what a green MEANS, and delete or fix every gate that cannot deliver it.
2. Separate the engine recipe from spike residue; one patches directory, not two (the
   split already cost 13 commits of undetected cosmo rot).
3. Extract what is genuinely a separate artifact into its own repo — the engine
   (pin + patch stack, since the vendor tree is already not in-tree), the qemu/VM rigs,
   possibly the node-shim. Each has its own release cadence and its own tests.
4. Make the cross-build story ONE mechanism, understandable end to end, rather than
   tiers × legs × fixups × templates × recipes discovered one failure at a time.
5. Fold in the already-tracked: [[spike/quickjs is not a spike]] entry, the wall-aware
   gap inventory, and derived `how: 'ci'` fidelity rows.

**Do this before further feature work.** The 2026-08-24 release ships first because it
fixes a confirmed 40-target cross-build DOA; the overhaul starts after.

Unmeasured. The machine-state coverage class; the instance was fixed. A sweep for tests gated on the shared user store
would measure what is left.

### POSTSCRIPT (user, 2026-08-31) — what if clode were an orchestrator of small Unix programs?

**The user:** "What if clode were not one big program, but an orchestrator of several small Unix
programs, each of which does one job that composes into 'building quaude' (or naude)?"

**WHERE THIS STANDS: NOT DECIDED, and recorded as a question, not a plan (user, 2026-08-31):**
*"Not 100% sure I want this design. It'll probably be really annoying on Windows, like everything
always is. But also it makes clear for me (and agents) what the steps in a build are, and whether
JavaScript is advantageous for these steps."*

So there are two payoffs and one tax, and they should be weighed as such rather than argued into
a foregone conclusion:

- **Payoff 1 — legibility, for humans AND for agents.** This is the stated ★★★ goal ("tired of
  the build being so baroque as to become opaque") applied to the one place it has not been: an
  agent reading this repo today cannot enumerate the build's steps, because they are control flow
  inside a 1678-line function, not things with names. Neither can a person.
- **Payoff 2 — it forces the per-step language question to be asked per step.** Right now "what
  language is this written in" is answered once, for a monolith. Programs with argv contracts let
  the answer differ by step, and make a rewrite of ONE step a contained experiment. This is
  exactly the open question in [[What language is the SECOND half?]] above — that entry could not
  reach a verdict partly because "the second half" is not divided into parts you could decide
  about separately. Decomposition is the precondition for answering it.
- **Tax — Windows, and the worry is well-founded** (see the Windows section below).

**Half of this already exists, which is the strongest argument for the other half.** Two build
steps are ALREADY separate programs, spawned through a declared, injectable seam
(`clode-fuse.cjs:889`, "the one spawn seam every build step goes through"; the naude call takes
its own `opts.spawnRun` override at `:1135` so it is stubbable without stubbing every other
spawn — a seam per program, which is what a program boundary looks like when it is real):

    fuse    spawnRun(template, ['run', libexec/quaude-fuse.js, <7 positional args>])   clode-fuse.cjs:1571
    naude   spawnRun(blobgenNode, [build-naude.mjs, --cli … --bundle … --out …])       clode-fuse.cjs:1136-1148

`quaude-fuse.js` even documents its own argv contract as a usage block (`:7-21`) — signed base,
stage dir, node-shim dir, node_modules dir, bootstrap, extras.json, out. That is a Unix program
with a man page, already. So the proposal is not "restructure clode into a shape it has never
had"; it is "finish a shape it half has, and stop growing the parts that resisted."

**What did not get decomposed, by line count:**

    scripts/build-tjs.cjs        3796
    libexec/clode-fuse.cjs       1678   resolve+stage+extract+close deps+sign+thin+fuse+smoke+attest
    libexec/extract-claude-js.cjs 1593
    libexec/scc-merge.cjs        1428

**Why this is the same answer as the two items above, not a third project.** A step that is a
program has a name, a start, an end, and declared inputs and outputs. That is *precisely* what
the progress item needs (a step list you cannot add to without it appearing) and *precisely* what
the out-of-tree/CMake item needs (a dependency graph where a producer that stops producing is an
error at generate time, not two minutes into a build — the naude/`cli.cjs` lesson above). Three
asks, one mechanism.

**The obvious first extraction is also the slow one.** The cyclic-group merge is already a pure
function of the staged graph, already keyed, already cached to `graph-merged.json` — and it costs
**~380s of a 6:52 build** on a fast arm64 Mac (measured in situ; see the 1800000ms timeout
comment at `clode-fuse.cjs:1585`). A pure keyed transform from one file to another IS a Unix
program; today it is a stretch of `Fusing…` inside a worker nobody can run by hand.

**Three questions this has to answer BEFORE it is built, because each one can invert the design:**

1. **How does a fleet of programs ship as one binary?** clode's entire point is a single artifact
   you can carry to a machine with no Node — see [[clode is a BINARY WE BUILD, and only that]].
   Twelve programs must not mean twelve downloads. The busybox answer (ONE image, dispatch on
   subcommand/argv[0]) keeps single-artifact shipping AND gets separable programs, and quaude's
   member/index layout is already a container for exactly that. Likely right — but decide it, do
   not drift into it.
2. **What is the interchange, given the payloads are huge?** Unix composition suggests pipes;
   ours are a 46MB `graph.json`, a 49MB `cli.cjs`, and a template binary. Those are FILES in a
   work dir, not a shell pipeline — the make/CMake shape, not the `|` shape. Say so explicitly,
   or someone builds a pipeline that spends its life serializing. (Measured, for scale: reading +
   parsing that `graph.json` is 187ms — cheap enough that a file boundary between steps costs
   nothing next to a 380s merge.)
3. **Which engine runs each program?** Not a stylistic choice: anything that emits quickjs
   bytecode MUST run under the same tjs binary that becomes the template — the
   runtime-compiles-for-itself rule (`quaude-fuse.js:1-5`); bytecode from any other build is
   undefined behavior. So the programs are inherently NOT uniform — some node-side, some
   tjs-side — and the boundary falls exactly where the worker boundary already falls. That the
   existing split lands on a real constraint rather than on tidiness is evidence the
   decomposition wants to follow constraints too.

**The failure mode to design against.** Splitting into programs without DECLARING inputs and
outputs just distributes the naude bug: a producer stopped emitting `cli.cjs` and only a runtime
path check, two minutes in, noticed. More programs = more places for that. The value is in the
declaration; the program boundary is what makes the declaration checkable. Do not take the
boundary and skip the declaration.

**THE WINDOWS TAX — what is evidence, what is assumption.** Measured here, today:

    win32/.exe/windows mentions, build path:   build-tjs.cjs 26, clode-fuse.cjs 22,
                                               build-naude.mjs 15, platform-tag.cjs 11
    files carrying a #! shebang:               26   (inert on Windows — every call site must
                                                     name its interpreter, or the multi-call
                                                     binary makes the question moot)

A live Windows entry above says the worry is not superstition: the deadlock guard cannot get
scratch space on Windows runners (deferred 2026-08-31, still dark). A second one, the
Windows-path ratchet being blind on ~1335 lines of real code, was RESOLVED 2026-09-04 (phase 5,
task 9) — see the entry above. Anything that multiplies process boundaries multiplies the
surface the remaining one already fails on.

**But one measurement cuts the other way, and it is the most interesting number here:**

    libexec/quaude-fuse.js — the step that IS already a separate program:   0 win32 branches

The step with a real argv contract is the step with no Windows special-casing at all, because its
interface is "arguments in, file out" and it delegates path handling to the engine it runs under.
That is one data point, not a proof — it also happens to be the step that runs under tjs on every
platform. But it is the opposite of what "programs are annoying on Windows" predicts, and it is
worth knowing which way the effect actually runs before deciding.

**So the deciding measurement is nameable, and we should take it before committing** (this is a
claim about how Windows behaves, so per doctrine it gets measured, not assumed): on a Windows
runner, time N sequential spawns of a multi-call binary against the same N steps called
in-process. If per-spawn cost is trivial next to a 380s merge, the tax is imaginary and the
legibility is free. If it is not, the answer is probably "programs as the DECLARED unit, some of
them dispatched in-process" — which keeps both payoffs and pays the tax only where it is cheap.

**Cheap way in, no rewrite:** the spawn seam exists and is already injectable for tests. Lift one
step behind it (the merge), give it an argv contract like `quaude-fuse.js`'s, and see whether the
step list, the timing record, and the CMake edge all fall out of that one change. If they do, the
rest is the same move applied N times. If they don't, we learned it for the price of one refactor.

Unmeasured. A design postscript (small Unix programs).

## ★★ SHIPPED ENGINE TEMPLATES PREDATE THE uid/gid FIX — cross-fused Linux quaude is DOA (2026-08-09)

**Every `clode build --target linux-*` produces a binary that cannot run on Linux
at all.** It dies before doing any work:

```
Temp directory /tmp/claude-1000 is owned by uid 0, expected 1000.
Refusing to use it — another user may have pre-created it.
```

The directory is genuinely owned by 1000 (`stat(1)` agrees). The bundle is told
0, so its tmpdir-ownership guard refuses and exits.

**Root cause: a STALE published engine, not a code defect.** The shim is already
correct — `libexec/node-shim/modules/fs.cjs` reads `raw.uid` and only falls back
to 0 when the ENGINE omits it, with a comment naming this exact failure. The fix
landed 2026-08-04 in 906af8b ("surface real uid/gid from FSS.stat"). But the
downloaded engine templates are all pinned `26.6.0-1a230d3`, built 2026-07-27 —
BEFORE that commit:

| engine | `__tjs_fs_sync.stat()` keys |
|---|---|
| template `tjs-linux-arm64-26.6.0-1a230d3` | `size, mode, mtimeMs, kind` — **no uid/gid** |
| built from current source on the VM | `size, mode, **uid, gid**, mtimeMs, kind` |

So the shim's fallback fires and reports uid 0. Proven from inside the fused
binary with `CLODE_PROBE`: `statSync uid=0`, `getuid=1000`, `raw engine
uid=undefined`.

**This hits the product's headline feature.** One-host-builds-all-quaudes goes
through `clode build --target`, which DOWNLOADS a template and OVERWRITES
`CLODE_TARGET_TEMPLATE` (clode-fuse.cjs:907) — so even an operator who builds a
correct engine locally and exports that variable is silently ignored. CI-built
release artifacts compile from source and are NOT affected; this is the
user-side cross-fuse path only.

**2026-08-24: I "corrected" this entry to say the released artifacts were affected too.
THAT CORRECTION WAS WRONG. The original scoping — user-side cross-fuse only — is
right.** Recording the mistake because the reasoning that produced it is a trap worth
naming.

I saw that the shipped shim hardcodes `this.uid = 0` (true: `git show
v0.20260801.2:libexec/node-shim/modules/fs.cjs`) and concluded every quaude it builds
must trip the tmpdir guard. I had not read the guard. It begins:

    let t = process.getuid?.();
    if (t === void 0) return;              // no getuid -> guard SKIPPED entirely
    ...
    let i = rV.fstatSync(o);
    if (i.uid !== t) throw Error(`Temp directory ... is owned by uid ${i.uid}, expected ${t}`)

**`process.getuid` did not exist in the released shim at all** — verified across every
file under `libexec/node-shim` at the tag. It arrived 2026-08-04 in d824f48, three days
AFTER v0.20260801.2 (tag 4881ca8, 2026-08-01). With no getuid the guard returns before
ever comparing, so a hardcoded `stat().uid = 0` was harmless. That is why quaude
daily-drove fine on NetBSD on earlier releases.

**The real mechanism, then.** Three commits landed the same day, 2026-08-04:
d824f48 added `process.getuid` (arming the guard), fabe404 corrected the primitive, and
906af8b made `stat()` surface the engine's real uid — its subject line says it exactly:
"closing the getuid/stat mismatch". So on main the window was hours, and it is closed.

What is left is precisely the cross-fuse path: a clode from main HAS getuid, and a
DOWNLOADED template engine omits uid, so the shim falls back to 0, the guard runs, and
it refuses. Native builds compile an engine that supplies uid and are fine. The
original entry had this right.

**Every template is from the same stale build** (all `1a230d3`, dated 2026-07-27),
so assume every cross-fuse target is affected, not just linux-arm64. The guard is
what makes it VISIBLE on Linux; other targets may be silently degraded wherever
stat().uid matters.

**RE-VERIFIED 2026-08-24, from the published artifact itself — this is not a stale
note.** Pulled the `linux-arm64` slice out of the v0.20260801.2 templates blob by its
manifest offset/length (sha256 matches the manifest exactly: 416cf3f7b933…), ran it on
a real Linux/arm64 box:

    published template engine:  keys = size, mode, mtimeMs, kind        <- no uid/gid
    engine from current source: keys = size, mode, uid, gid, mtimeMs, kind

So the defect is live and republishing genuinely fixes it. Timeline confirms the
mechanism: latest release v0.20260801.2 published 2026-08-02; the fix 906af8b landed
2026-08-04, two days later.

**The 2026-08-24 fetch-time recipe check does NOT cover this pack.** obtainEngine
refuses a pack whose recipe differs from the running clode's — but this manifest carries
NO recipe field (it predates the 4f86738 stamp), so the check reads "cannot check" and
declines rather than blocking. That is the correct behaviour for an unknown pack and it
means users on the CURRENT pack still get a silently-DOA binary. The protection begins
with the next published pack.

**Blocked on: haiku-x64.** It is `publish: true`, and both tiers strip `soft-fail` from
publishers, so it is a HARD gate — a release cannot succeed while it fails. See the
haiku-x64 entry: either master/beta6 ports resolve on the beta5 guest, or the leg is
demoted by dropping `publish`.

**Fix:** republish the engine templates from current sources. Then re-drive the
cross-fuse targets. Worth adding a tripwire: a template whose tjs pin predates a
known-required patch should fail the build loudly rather than fuse a binary that
cannot boot.

**Blocked on this:** `linux-arm64-glibc` floor rows. The VM-built engine works, but
`clode build --target` will not use it, so a good Linux quaude cannot currently be
produced from this host without bypassing the template path.

Unmeasured. A 2026-08-09 DOA of cross-built Linux quaudes; whether today's `clode build --target linux-*` boots on
Linux was not driven (the Linux container on ultimate-hat would).

## ★ HANDOFF — operational state at 2026-08-22 (read this first)

Written at the end of a long session, for whoever picks this up. The durable
record is: this file, the commit messages (deliberately long), the memory notes,
and the tests. Anything below is the perishable part that lives nowhere else.

**Unpushed:** `195af60` (proxy fix). `origin/main` is at `0decc98`.

**THE OPEN QUESTION.** CI run **32573776213** (`ci` on `0decc98`) had 20 of 32 jobs
failing while still in progress — legs on linux, windows AND darwin. That is
AFTER the regression fix, so the first thing to establish is which of these it is:

- Is the leg failure the SAME `SIGINFO`-shaped compile error as before
  (`src/signals.c: 'X' undeclared`)? Then the guard fix is incomplete — look for
  another unguarded name, or a group whose names still come from the host.
- Is it a DIFFERENT error? Then the constants fix worked and this is new.
- Is it just slow/cold? `ed0d8ff` made the tjs cache key consume
  `scripts/engine-recipe.mjs`, so the key CHANGED ONCE and every leg rebuilds its
  engine from scratch on the first run after. Expected, and it is not a failure.

Do not guess between those three. Read the logs; `gh api
repos/schmonz/clode/actions/jobs/<id>/logs` and grep for `error:` — `gh run view
--log-failed` is drowned by git-config teardown noise in this repo.

**TWO ATTRIBUTION TRAPS, both live right now:**

1. `upstream-drift` run 32555253017 is RED, and that does NOT mean upstream broke
   us. It ran on `d4f831c7`, which had my constants regression; its `boots` job
   builds the musl leg and died on the same compile error. Re-run it against a
   green commit before believing anything it says. (This is exactly the misread
   that job's own header warns about, and I nearly made it.)
2. `tjs-legs` run 32555844772 (netbsd-arm64) is RED for the same reason — it was
   dispatched to prove the errno fix made that leg green, and it proved nothing.
   Re-dispatch: `gh workflow run tjs-legs.yml --field tier=release --field
   only=netbsd-arm64`.

**`templates-drift` is RED BY DESIGN** until a release is cut (published engines
are 3 weeks stale). Do not "fix" the check. Cutting a release is the remedy, and
the check will then go green as evidence rather than assumption. See the
templates section above — republishing WITHOUT the recipe stamp silently resets
the clock, so land the manifest `recipe` field with or before the republish.

**Renovate:** 8 open PRs are not stuck on Renovate. `automerge: true` with no
`ignoreTests` means they wait for a green base — a red main blocks all of them.
They should drain by themselves once main is green. Note that pushing to main
re-triggers all 8 (their merge commits are invalidated), which looks like CI
noise from a push and is not.

**Still open, with full diagnoses in the commit messages / sections above:**
`close()` while CONNECTING is ignored (pre-existing, may be reachable via the
bundle's connect-timeout path); the template cache dead-ends on a stale entry
with no re-fetch; `net.Socket` over `tjs.connect` is what real npm `ws` needs
(NOT `http.request`, which was already tried); glibc legs will report 55 fs
constants where node reports 57 until `_GNU_SOURCE` reaches the `tjs` target.

**The lesson worth carrying:** four separate times this session the INSTRUMENT was
wrong, not the thing measured — a mock's handshake GUID, a mock that never
answered a close frame, a fidelity test comparing both sides through JSON, and a
proxy mock that could not accept connections because it shared a process with a
`spawnSync`. Assert on what ARRIVED at the far end, always run the reference
implementation against the same mock, and prove a test fails before believing it
passes.

Unmeasured. A 2026-08-22 handoff; not re-audited.

## Four small truths phase 2 found and did not fix (2026-09-02)

Filed here because they were found in phase 2's whole-branch review and recorded only
in that phase's working notes, which are gitignored. A deferral nobody else can read
is a silent loss, so they get a tracked home. Each is small; none blocks anything.

No open claim: an introduction; its four items are the entries below.

### 1. `MERGER_VERSION` is a hand-written literal, not a derived key

`libexec/scc-merge.cjs:63` — `var MERGER_VERSION = '15'` (was `:36`, `'12'`; re-read 2026-11-18).
The cyclic-merge cache is keyed on it, so bumping it by hand is what invalidates the cache when the merger
changes. Two documents describe it as something it is not: the cross-build umbrella's
"keys are DERIVED by the runner from the content of the step's declared inputs. Keys
are never hand-written", and the phase-2 design's "a hash of the merger's own source".

The failure mode is the ordinary one for hand-maintained versions: change the merger,
forget the bump, and every machine with a warm cache silently serves output from the
OLD merger. That is the same shape as the two cache defects the umbrella already
catalogues (a linux carve served to a darwin build; a templates cache serving a sha256
mismatch), which is the argument for deriving it.

Not changed on the spot because it is a real design change: whatever the key becomes,
every existing cache entry is invalidated the day it lands, and the sequencing of that
belongs with the declared-inputs work, not with a test fix. See the umbrella's phase-4
scope correction.

Measured: `grep -n MERGER_VERSION libexec scripts`: still a hand-written literal ('15'), and
scripts/merge-step.mjs:148 still keys its merged-graph cache on it; staging itself is keyed by a file signature that
includes scc-merge.cjs (libexec/clode-extract.cjs extractorSigOf) (2026-11-18).

### 2. `test/naude-assembler-closure.test.cjs` guards CLOSURE, not MEMBERSHIP (CORRECTED 2026-09-04)

`libexec/quaude-fuse.js` carries a list of libexec/scripts members that must be
materialized into a fused builder.

**The description this entry carried was wrong in both directions, and it had already been
copied into the umbrella spec before anyone re-ran it.** It said the test "does not guard
the carried-member list" and that removing any entry leaves it at 1 pass / 0 fail. Measured
2026-09-04 on current main, restoring the tree between runs and verifying it clean after:

| mutation to the `quaude-fuse.js:211` member list | verdict |
|---|---|
| remove `canonical-name.cjs` (required by `platform-tag.cjs`) | **RED** |
| remove `build-scratch.cjs` | **RED** |
| remove `build-naude.mjs` | **RED** |
| remove `merge-step.mjs` (leaf — nothing relatively requires it) | **GREEN — blind** |
| remove `sea-sign.cjs` (leaf) | **GREEN — blind** |

So it walks the list and catches an un-carried SIBLING REQUIRE. What it cannot see is a
dropped LEAF member — and that is the dangerous half, because phase 2 added
`scripts/merge-step.mjs` to exactly that list.

Why it matters here specifically: phase 2 added `scripts/merge-step.mjs` to that list,
and a missing entry does not fail a test — it fails a `--self`-fused build at
`tjs.spawn`, at which point the only signal is a build that dies in the field. This is
the same shape as the `clode-native` P0 recorded at `.github/workflows/ci.yml:487`,
where the tests proving the node-free builder worked were silently skipping and 13 CI
jobs broke at once while CI stayed green.

The fix is a test that mutates the list and asserts the closure check goes red — the
list is derivable from what the worker actually loads, so the stronger fix is to derive
it rather than declare it.

Unmeasured. The mutation table (two leaf members blind) was not re-run against the member list, which now lives in
libexec/quaude-blobulate.js.

### 3. The trace log's `interpreter` field is a constant on the fused path

`libexec/clode-build.cjs:2243` (was clode-fuse.cjs) records `interpreter` on every build-trace line. Under a fused
clode that value comes from the node-shim's `process.version`, which is the hardcoded
string `'v24.0.0'` (`libexec/node-shim/modules/process.cjs:425`, with `process.release`
undefined) — a compatibility facade for a boot-time version gate, not a fact about the
running interpreter.

Live evidence, `~/.local/share/clode/build-trace.jsonl` at 117 runs:

```
 107 "interpreter":"node v26.3.0"
   9 "interpreter":"node v24.20.0"
   1 "interpreter":"node v24.0.0"     <- the fabricated one
```

The fabricated row is indistinguishable in shape from the nine genuine v24.x rows, so a
reader cannot tell which runs came from a fused builder. The phase-2 design singles this
field out as load-bearing rather than padding, precisely because comparing timings across
interpreters is the point of keeping the log. Fix: record the real interpreter identity
on the fused path, or record honestly that it is unknown — never a plausible-looking
constant.

Measured: libexec/node-shim/modules/process.cjs:425 still says `version: 'v24.0.0'`, and libexec/clode-build.cjs:2243
still records `${process.release.name || "node"} ${process.version}` (2026-11-18).

### 4. `quaude-fuse.js`'s merge read-back parses unguarded

`libexec/quaude-blobulate.js:358` (was quaude-fuse.js:339; re-read 2026-11-18, still unguarded)
does `JSON.parse(dec.decode(mergedRaw))` on the merged graph
with no try/catch, so a corrupt file surfaces as an unhandled rejection (exit 1 under tjs)
rather than a named error pointing at the file.

Low severity on purpose: `scripts/merge-step.mjs` writes that file atomically
(`.tmp-<pid>` then rename), so a truncated or out-of-space write leaves the temp behind
and never promotes it — the parent then fails on a MISSING file, which `mustRead` already
reports by name. The unguarded parse is only reachable if something else corrupts a
fully-renamed file. Worth a named error the next time that code is touched.

Measured: libexec/quaude-blobulate.js:358 `JSON.parse(dec.decode(mergedRaw))`, no try/catch around it (2026-11-18).

## 31 unreviewed Bun APIs the shim does not provide (2026-09-02, CLOSED 2026-12-06)

CLOSED: --strict is clean on the 2.1.337 carves of darwin-arm64, linux-x64-musl and win32-x64, and
test/inspect.test.cjs's "strict gate clean" test, skipped as DEFERRED on this entry since 2026-09-02, runs again,
on the pinned provider's carve (it had judged the newest build/<ver>/cli.cjs, a dev-box leftover). Kept as history.

`libexec/inspect-claude-bundle.cjs --strict` exits 1 against any current provider
bundle with 31 unreviewed upstream needs. Reproduce:

```
node libexec/inspect-claude-bundle.cjs \
  "$(node -e 'console.log(require("./test/provider-resolve.cjs").providerBin())')" \
  --shim libexec/bun-shim.cjs --node "$(command -v node)" --strict
```

The list, as of provider 2.1.252:

  Bun.$ (missing)
  Bun.Database (missing)
  Bun.FFI (missing)
  Bun.Glob (missing)
  Bun.Security (missing)
  Bun.cron (missing)
  Bun.dns (missing)
  Bun.enableANSIColors (missing)
  Bun.fetch (missing)
  Bun.fileURLToPath (missing)
  Bun.indexOfLine (missing)
  Bun.inspect (missing)
  Bun.isMainThread (missing)
  Bun.jest (missing)
  Bun.nanoseconds (missing)
  Bun.peek (missing)
  Bun.plugin (missing)
  Bun.readableStreamToArrayBuffer (missing)
  Bun.readableStreamToBlob (missing)
  Bun.readableStreamToBytes (missing)
  Bun.readableStreamToJSON (missing)
  Bun.readableStreamToText (missing)
  Bun.redis (missing)
  Bun.registerMacro (missing)
  Bun.resolve (missing)
  Bun.resolveSync (missing)
  Bun.s3 (missing)
  Bun.sleepSync (missing)
  Bun.sql (missing)
  Bun.udpSocket (missing)
  bun:sqlite (bun: module unhandled)

**Why nobody had seen this.** `test/inspect.test.cjs` hardcoded provider
`2.1.183` — a version that is on no current box and is not what `UPSTREAM_PIN`
names — and gated all three of its e2e tests on it with `{ skip: <boolean> }`, which
node:test renders as a bare `# SKIP` with no reason. So the gate was not skipping; it
was ABSENT, and silently. Fixed 2026-09-02: the file now resolves through
`test/provider-resolve.cjs` (which reads `UPSTREAM_PIN` rather than carrying a second
version string), and every skip states its reason.

**What each of the 31 needs** is the same judgement the `Bun.zstdDecompress` entry
above got, and it is a judgement, not a mechanical fix: does our tested traffic
actually REACH this API? The two-layer inventory answers "does upstream reach for it",
not "do we". Then either stub it in `libexec/bun-shim.cjs`, or add it to the
`ACCEPTED_*` lists with the reasoning written down.

Most look unreachable on our paths at a glance — `Bun.jest`, `Bun.FFI`, `Bun.s3`,
`Bun.sql`, `Bun.redis`, `Bun.Database`, `bun:sqlite` are not things an agentic CLI turn
touches — but "looks unreachable" is exactly the assumption this project keeps getting
burned by, so each gets checked rather than waved through. A wrong stub is worse than a
missing one: it turns a loud failure into a silent wrong answer.

**Deferred deliberately** (user, 2026-09-02), NOT dropped: the test skips with this
entry named in its skip reason, and the cross-build umbrella now cannot close until
every skip in the suite is understood and un-skipped where possible.

Measured: the entry's own command (`inspect-claude-bundle.cjs <carve> --shim libexec/bun-shim.cjs --strict`) on the
darwin-arm64 2.1.283 carve: exit 1, 45 unreviewed needs: 29 Bun.* "missing" (the list above less Bun.sleepSync), 15
Bun.* "unrecognized" (Bun.BunRequest, Bun.ModuleGraph, Bun.canReload, Bun.open, Bun.internal and minifier noise such
as Bun.See), and bun:sqlite. CORRECTED: 31 was the 2.1.252 count; at the pin it is 45 (2026-11-18).

## Every skip is understood, and as many as possible are not skips (2026-09-02)

**A closure condition on the cross-build umbrella** (user, 2026-09-02), recorded here
because the umbrella spec lives under `docs/`, which is gitignored — a condition only
this session can read is not a condition.

The umbrella cannot be closed while the suite contains skips nobody has accounted for.

**Why this is not fussiness.** The suite went green on 2026-09-02 — 1691 pass, 0 fail —
and 84 skips that nobody had inventoried. The first pass over them found five that gave
NO reason at all, because node:test renders `{ skip: <boolean> }` as a bare `# SKIP`.
Fixing only those immediately exposed that `test/inspect.test.cjs` was pinned to
provider `2.1.183`, a version on no current box: three tests had not been skipping, they
had been ABSENT. Un-pinning them surfaced 31 unreviewed Bun APIs the shim does not
provide (filed above).

A green suite with an uninventoried skip list is the same lie as a green suite with
tolerated failures. This project has already paid for that once — a `clode-native` P0
broke 13 CI jobs at once while CI stayed green, because the only tests proving the
node-free builder worked were silently skipping (`.github/workflows/ci.yml:487`).

**The bar, concretely:**

1. Every skip states a reason, as a STRING, naming what it wanted and where it looked.
   Never `{ skip: true }`.
2. Each is classified: **opt-in** (expensive, or spawns a real bundle and touches the
   Keychain), **unavailable** (win32-only on a Mac, offline), or **DARK** — it could
   run here and does not.
3. Every DARK skip is either made to run, or deferred with a written entry someone with
   no context can act on.
4. The count and classification are recorded, so a later rise is visible rather than
   absorbed.

**Inventory: 84 skips -> 33, same day, suite still green.**

Plain `node test/run.mjs`, nothing exported: 1776 tests, 1742 pass, 0 fail, 33
skipped, exit 0. Was 1691 pass / 84 skipped.

What moved, and why it is worth reading rather than just counting:

| was | fix |
|---|---|
| 43 provider-gated | three unrelated causes fixed (zstd unreachable under a deliberately minimal PATH; an unbuilt naude bundle; residual `/$bunfs` chunk edges), then the provider wired into `test/run.mjs` AND `.github/workflows/suite.yml` |
| 4 `no engine: set CLODE_TJS` | `graph-runner.test.cjs` read one env var instead of asking `tjsPath()` like the rest of the suite. The engine was on the box. |
| 1 `set CLODE_TJSC` | same defect in `tjs-bytecode-regen.test.cjs` — the test that checks our MODEL of tjsc against the real tool |
| 3 in `inspect.test.cjs` | pinned to provider 2.1.183, which no box has: absent, not skipping |
| 5 with no reason at all | `{ skip: <boolean> }` renders as a bare `# SKIP`; they say why now |

**One defect, three places.** A gate keyed to an undocumented environment variable is
dark BY DEFAULT, and it reports that darkness in language ("no CLODE_PROVIDER_BIN",
"no engine", "set CLODE_TJSC") that reads like an honest unavailability. Worth
recognising on sight.

**The 33 that remain, all classified, all stating a reason:**

| count | category | verdict |
|---|---|---|
| 18 | opt-in (13 `CLODE_LIVE_RENDER` — spawns a real bundle, touches the Keychain; plus naude-smoke, oracle-binaries, live-roundtrip, cross-build) | legitimate: expensive or intrusive by nature |
| 8 | unavailable here (4 offline, 2 win32-only PATHEXT, 2 need a Windows PE on a real Windows kernel) | legitimate: cannot run on this host |
| 5 | need a built artifact (3 quaude, 1 naude, 1 darwin provider) | **the remaining candidates** — each needs a ~7min build, none is impossible |
| 2 | deferred with BACKLOG entries (the 31 Bun APIs; MCP-over-WebSocket under tjs) | tracked, named in the skip text itself |

**Still to do before the umbrella can close:** the 5 artifact-gated ones. Either build
the artifact in CI (other jobs already build a quaude, so the pieces exist) or write
the entry saying why not. Note the naude one already has the best skip message in the
repo — it probes three locations, names each, and prints the exact build command.

Read skip reasons with the TAP reporter — the default reporter hides them:

```
node --test --test-reporter=tap test/... 2>&1 | grep '# SKIP'
```

Unmeasured. The skip inventory was not re-counted; `node --test --test-reporter=tap ... | grep "# SKIP"` over the
suite would.

## MCP-over-WebSocket: quaude never connects on native (non-cosmo) darwin-arm64 tjs (2026-09-02)

Undarking the 43 provider-gated skips (above) required routing
`test/fidelity/agentic-{mcp-ws,tools,subagent-diff,workflow-complete}.test.cjs` and
`slash-command-diff.test.cjs` through clode's own staging (`libexec/clode-extract.cjs`,
which merges away the residual `/$bunfs/root/chunk-….js` cyclic edges) instead of the raw
extractor. That fix worked cleanly for four of the five: agentic-tools (5/5), 
agentic-workflow-complete (1/1), agentic-subagent-diff (1/1), slash-command-diff (1/1) all
went green. **agentic-mcp-ws.test.cjs did not** — it fails on a DIFFERENT, unrelated
defect this staging fix exposed rather than caused (it was previously unreachable: every
run before 2026-08-29 died on the chunk-resolve error before ever making an API call).

**Symptom.** `mcp.seen` (what the mock MCP-over-ws server observed) is `[]` — the ws
server never receives so much as a TCP connection. The bundle's own agentic loop still
completes: it synthesizes `<tool_use_error>Error: No such tool available:
mcp__mymock__echo_needle</tool_use_error>` and answers the turn, so the CLI exits 0 and
the ONLY visible signal is the assertion on `mcp.seen`.

**Eliminated, with evidence, not assumed:**
  - Not a race with the mock's instant reply: inserted an artificial 3000ms delay before
    the mock ever responds (real Anthropic-latency stand-in) — `mcp.seen` still `[]`.
  - Not a permission/approval gate: added `--dangerously-skip-permissions` — no change.
  - Not the config shape: `{mcpServers:{mymock:{type:"ws",url:...}}}` matches the
    extracted bundle's own transport-selection code verbatim
    (`t.type==="ws"` → `new globalThis.WebSocket(t.url,{protocols:["mcp"],...})`, found by
    grepping the staged `cli.cjs`) — this is the shape upstream 2.1.251 itself expects.
  - Not upstream/config-loading in general: **the identical mcp.json, identical argv,
    identical mock, run under naude (plain node cli.cjs, no shim/engine) instead of
    quaude (tjs+node-shim) gets all four expected MCP events — `initialize`,
    `notifications/initialized`, `tools/list`, `tools/call`** — and the mock tool result
    propagates end-to-end. Upstream's MCP-over-WS client works; node is a clean
    reference.
  - Not a dev-box config leak (this box's own `~/.claude` SessionStart hook, which
    otherwise pollutes the request stream with superpowers-skill text): reproduces
    identically with a fresh `HOME` + `CLAUDE_CONFIG_DIR`.

**Isolates to: quaude's own native-WS delegation** (the shim path this test's header
names: `new WebSocket(url,{protocols:["mcp"]})` → the engine's native WebSocket, per
`libexec/bun-shim.cjs`) on THIS box's tjs engine
(`tjs-macos-arm64-26.6.0-1a230d3`, Mach-O arm64, not cosmo). `--debug mcp` produced zero
MCP-related log lines even though the staged bundle plainly logs `Initializing WebSocket
transport to ${t.url}` on that path — consistent with a SILENT failure at the native
layer, the same shape as the cosmo bug this file already tracks two sections up
("MCP-over-WebSocket client never connects — FIXED (2026-07-30)"): libwebsockets' bundled
SHA-1 miscompiling under cosmo's undefined `BYTE_ORDER`/`LITTLE_ENDIAN`/`BIG_ENDIAN`
macros, breaking `Sec-WebSocket-Accept` and failing the handshake with no JS-visible
error. That fix was `__COSMOPOLITAN__`-gated; RESULTS.md's 2026-07-30 entry describes
NATIVE tjs (not cosmo) passing mcp-ws at parity at provider 2.1.218, so this is either a
regression since then (provider bump 2.1.218→2.1.251, or an engine/shim change) or a
second, non-cosmo instance of the same class of native-layer bug. Not chased further
here — it needs the cosmo fix's own tooling (`--strace`/`--ftrace` against a debug-symbol
tjs, or an engine rebuilt from current `main`) to find the native fault, which is beyond
this task's scope (undarking provider-gated tests, not engine C debugging).

**Disposition:** `test/fidelity/agentic-mcp-ws.test.cjs`'s one test is left skipping,
loudly, naming this entry — not silently reverted to failing, and not weakened to assert
less. Re-run the exact repro above (naude vs quaude, same mcp.json/mock/argv) once a
current-`main` tjs engine or `--strace` access is available.

Measured: test/fidelity/agentic-mcp-ws.test.cjs with its DEFERRED skip removed (a scratch copy), NODE_PATH at
deps/claude/node_modules for the mock server, staged 2.1.283 darwin-arm64 under the suite's tjs: fails, "MCP server
never got initialize ... seen=[]" (2026-11-18).

Measured: `scripts/mcp-transport-probe.mjs --transport=ws` against a quaude built from b4eb2f5 (darwin-arm64, the
2.1.283 carve; throwaway HOME, canned mock): nothing arrived (2026-11-18).

Unmeasured. The naude side of the repro was not re-run here.

## The last 5 skips: what it would take, and why they are not free (2026-09-02)

After 84 -> 33, five skips remain that are neither opt-in-by-nature nor impossible
here. Per the umbrella's closure condition they get an entry rather than a shrug.

**All five need a built artifact**, and that is the whole cost — a `clode build` is
~7 minutes.

| test(s) | needs | notes |
|---|---|---|
| `test/fidelity/update-notify.pty.test.cjs` ×3 | `CLODE_QUAUDE` — a real fused quaude | drives it through a PTY, types `/status`, reads the rendered notice |
| `test/naude-shim-boundary.test.cjs` ×1 | `CLODE_NAUDE_BIN` | the SHIPPED-BYTES half; the other half (markers, assembly contract, five red proofs) DOES run |
| a darwin-carve check ×1 | `CLODE_DARWIN_PROVIDER_BIN` | asserts a darwin-carved quaude takes the macOS `/Library` branch |

**Why not just build one in `npm test`.** That job now installs a provider, so adding
`clode build` is mechanically easy — and it would add ~7 minutes to every CI run, for
five tests. That is a real budget decision, not a detail to slip in; it needs an owner
who cares about CI wall-clock to say yes.

**CORRECTED 2026-09-03.** This entry first said PTY tests "CANNOT run on POSIX CI at
all" because of the Keychain modal. That is wrong, and the user caught it: **Linux has
no Keychain.** The claim was lifted from `.github/workflows/ci.yml`'s
`windows-amd64-tui` comment ("the reason POSIX CI can't run it") and repeated without
checking, which is how an imprecise comment becomes a false plan.

What the gate ACTUALLY says (`test/fidelity/interactive-live-turn.test.cjs` and
siblings) is a blanket opt-in with no platform condition at all:

```js
if (process.env.CLODE_LIVE_RENDER !== '1') { SKIP = 'live-render opt-in only …'; }
```

Its stated rationale is "touches the Keychain, may touch the network". Those are TWO
justifications with different scopes:
- **Keychain** — macOS only. On Linux the bundle takes the on-disk credentials path
  (that is the whole point of deleting the Keychain emulation, 2026-09-02), so there
  is no GUI modal to hang on.
- **network** — platform-independent, and the real remaining reason. Several of these
  tests already drive a mock Anthropic server, so it may not bind for all of them.

**So the opportunity is bigger than this entry first claimed.** It is not just the
three update-notify tests on Windows — it is potentially all 13 `CLODE_LIVE_RENDER`
skips plus these three, on a LINUX runner, which is where CI already runs `npm test`.
Nobody has tested that, so it is a hypothesis with a clear experiment, not a plan:

1. On Linux, build a quaude, set `CLODE_LIVE_RENDER=1`, and run one PTY test with a
   mock provider. `ultimate-hat` has Docker if a local Linux box is wanted.
2. If it renders, the gate should become platform-aware rather than blanket — macOS
   keeps the opt-in for the Keychain, Linux does not need it — and the network-touching
   subset stays opt-in on its own merits.
3. The Windows TUI job remains the right home for anything that genuinely needs a
   non-POSIX kernel, and it still does not `clode build` a quaude despite its header
   comment saying it does.

The cheap win is unchanged and unaffected: `CLODE_NAUDE_BIN` for the naude test, since
`build --naude` already happens elsewhere in CI.

**Recommended order** for whoever picks this up:
1. Build a quaude in `windows-amd64-tui` and set `CLODE_QUAUDE` — three tests, in the
   one place a PTY test can spawn a real bundle.
2. The naude one is cheapest of all: `build --naude` already happens elsewhere in CI;
   point `CLODE_NAUDE_BIN` at it.
3. The darwin-carve one needs a darwin-carved provider on a macOS runner — smallest
   payoff, do it last.

Until then all five state their reason, and the naude one is the model the others
should copy: it probes three locations, names each, and prints the exact build command.

Unmeasured. Five skips and what each would take; not re-counted.

## Two defects found while wiring the Linux PTY CI job (2026-09-03)

Both surfaced by making dark tests run. Neither is caused by that work.

No open claim: an introduction; its two defects are the entries below.

### 1. `clode build --out DIR/name` fails when DIR does not exist (product bug)

Hit for real in a Linux container while reproducing the new CI job's literal command
sequence: `clode build --out /some/new/dir/quaude` fails rather than creating the
parent. The workaround is an explicit `mkdir -p` before the build, which the CI job now
does — but that is a workaround in a caller, not a fix.

**It is an asymmetry, which is the tell.** `scripts/build-naude.mjs:450` does
`fs.mkdirSync(path.dirname(bin), { recursive: true })`, so `clode build --naude --out
DIR/naude` creates its parent happily. The quaude path does not. Same flag, same user
expectation, two behaviours — and the one that works is the less-travelled one.

Fix: create the `--out` parent on the quaude path too, matching build-naude. Small, and
worth a test that runs `--out` into a non-existent directory on BOTH paths, since the
asymmetry is exactly what nobody noticed.

Measured: `clode build --out <scratch>/newdir/sub/quaude` (stage0.mjs, darwin-arm64, 2.1.283) with the parent absent:
exit 1, "blobulate worker failed (exit 1)" ending in a bare "Error: ENOENT: no such file or directory" that names no
path (2026-11-18).

Unmeasured. The naude path was not re-tried.

### 2. `test/e2e-doctor-parity.test.cjs` HARD-FAILS when its precondition is missing

Confirmed by running it: without a logged-in provider profile it does not skip, it
fails. That is why the new `linux-x64-pty` CI job deliberately excludes it — including
it would make the job permanently, meaninglessly red, which is how a job stops being
read.

This is the INVERSE of the silent-skip problem this repo has spent the day removing,
and it is just as damaging: a test that cannot distinguish "the thing I test is broken"
from "I was not given what I need" produces a red that carries no information. The
project's own rule (`any-ci-red-is-our-red`) only works if red means something.

Fix: give it a precondition guard that SKIPS with a reason naming what is missing — the
same shape everything else in the suite now uses — so it can be included in the Linux
PTY job and light up the moment a logged-in profile is available.

`test/fidelity/stale-frames.pty.test.cjs` needs the same profile but already skips
correctly on its own precondition; it is excluded from the job only for lack of the
profile, not for bad behaviour.

Measured: `node --test test/e2e-doctor-parity.test.cjs` without CLODE_LIVE_RENDER on darwin: both tests skip, naming
the live-render opt-in (2026-11-18).

Unmeasured. With the opt-in and no logged-in profile (the case this entry describes) it was not run: it touches the
Keychain.

## RETRACTED: "make-min-provider cannot carve a Windows-built provider" (2026-09-03)

**This entry was wrong and is retracted the same day. Kept, rather than deleted, because
the way it was wrong is the useful part.**

The claim: `scripts/make-min-provider.cjs` cannot carve a windows-built provider, because
it failed with `no entrypoints/cli.js @bun-cjs block in C:\npm\prefix\claude (format
changed?)`. It was filed as a product gap and `test/make-min-provider.test.cjs` was
changed to skip win32 providers.

**The same CI run disproves it, in an earlier step of the same job:**

```
make-min-provider: 1793 modules + 173 text assets (104 zstd rows decompressed)
  -> ...\provider-min: 43859667 bytes (from 217360032)
make-min-provider: self-check ok (1793 modules, entry B:/~BUN/root/cli, platform win32)
```

It minimised a real 217MB win32 provider to 43MB and self-checked it. The script is
fine. What failed was minimising `C:\npm\prefix\claude` — on Windows, `npm i -g`
leaves an EXTENSIONLESS SHELL WRAPPER at `<prefix>/claude` beside the real executable.
The test was feeding the minimiser a shim.

**Two lessons, both cheap to state and both already paid for.**

1. *An error message about a FORMAT invites a conclusion about the FORMAT.* "no
   `entrypoints/cli.js @bun-cjs` block ... (format changed?)" reads as "this binary's
   format is unsupported". The actual condition was "this is not a binary". The script
   could say so: checking for the Bun trailer first and reporting "not a Bun container"
   would have made the real cause unmissable.
2. *The skip I added would have hidden a working path.* Gating on `platform === 'win32'`
   would have stopped exercising win32 minimisation everywhere — including where it
   demonstrably works — to avoid one bad input. **Skip on the actual precondition, never
   on a proxy for it.** The test now gates on `isBunContainer()` (a trailer check, in
   `test/provider-resolve.cjs`), which is the true condition and is platform-neutral.

**Still worth doing**, and the only real to-do left from this: make
`make-min-provider.cjs` check for the Bun trailer up front and fail with "not a Bun
container" rather than a format complaint. Same for any other tool that assumes its
input is a provider because of where it was found.

No open claim: RETRACTED the same day; kept for how it was wrong.

## RESOLVED: two full-suite flakes, two different causes (2026-09-03/04)

Both passed in isolation and failed only under a concurrent full-suite run. They looked
like one problem. They were two, and neither was where the symptom pointed.

No open claim: RESOLVED; the two causes are the entries below.

### 1. `node-shim-child-process.test.cjs:569` — a race in the TEST's own child program

Symptom: `Unexpected end of JSON input`, roughly 1 run in 4.

Two hypotheses were disproven by measurement first: a shared oracle-stage race (the
pre-warm below did not stop it) and file-level concurrency (six parallel runs of the file
alone, all green). Then the test was changed to report WHICH side produced unparseable
output and to print the bytes — and the next occurrence, two runs later, gave it up:

    the node reference run produced unparseable stdout (Unexpected end of JSON input).
      stdout (0 bytes): ""

The NODE side, not tjs. The child program did:

    const c = cp.spawn('/bin/echo', ...);
    await fh.close();
    c.on('exit', () => { console.log(JSON.stringify(...)); });

`/bin/echo` is about as fast as a process gets. Under load the `await` outlasts it, the
child exits, `'exit'` is emitted with nobody listening, and node does not replay it for a
late listener — so the program printed NOTHING and exited 0. Fixed by attaching the
listener before the await, keeping the behaviour under test (the parent still drops its
fd right after spawn).

Verified: **8 cold-cache full runs, 8 green.** It had reproduced on run 2, twice.

**The lesson worth keeping:** a bare `Unexpected end of JSON input` names neither the
side nor the content, so two occurrences taught nothing. One occurrence with "which side,
and the bytes" solved it immediately. When a flake resists, instrument it before guessing
again — the third guess costs more than the diagnostic would have.

No open claim: fixed (the test's own child program).

### 2. `agentic-subagent-diff.test.cjs:70` — a real shared-cache race

Symptom: `clode: graph-meta failed under <scratch>/tjs (exit 1)`.

`libexec/clode-extract.cjs`'s `extractIfNeeded` is not atomic: it mkdirs the shared,
provider-keyed cache dir and `writeFileSync`s straight into it, with no temp-and-rename.
Its cache-hit guard requires a matching signature, so on a COLD cache two concurrently
spawned test files both miss the guard and write the same paths.

`test/run.mjs` now pre-warms that stage once before spawning anything, serialising the
one write while keeping the cache's purpose (one extraction per provider per run). Not
seen again across 11 subsequent cold runs.

**Still open, product-side:** the non-atomic extraction itself. Two concurrent
`clode build`s would race the same way — the suite's half is fixed, the product's is not.
The fix is extract-to-temp-then-rename, and it belongs with phase 4's input-validation
work.

Measured: `awk` over libexec/clode-extract.cjs's extractIfNeeded: mkdirSync then writeFileSync straight into the
shared cache dir, no temp-and-rename; the product-side race is still open (2026-11-18).

**SEEN AND FIXED, 2026-11-21.** Two agents' suites running at once on this box shared the oracle stage cache
(/var/folders/.../clode-oracle-stage/2.1.330, keyed by version, not by checkout). One re-extracted with its own
extractor while the other's sig still stood, and the other's node-shim-staged-graph read a half-written, UNMERGED
graph.json as a cache hit ("14 require(s) of a graph module survived staging"). run.mjs's pre-warm cannot stop that:
it serialises staging within ONE run, not across runs or `clode build`s. 18debc4's piecewise graph write (the
netbsd-sparc OOM fix) made each in-place write take longer, so the window got wider. The fix landed with this note
(clode-extract.cjs, EXTRACT-TO-TEMP-THEN-RENAME): the stale .extractor-sig is removed BEFORE the first byte, graph.json
and cli.cjs are written to process-private temp names in the same directory, checked, renamed into place, and the
sig is written LAST; a throw removes the temps and any partial cli.cjs. Held by test/clode-extract.test.cjs (no write
lands on a real name, none while a sig stands, the sig last, nothing left behind on failure). STILL OPEN, narrower:
two extractors finishing at once can each rename and write their own sig, so the last sig can name the other's
files for an instant; a per-entry lock would close it.

## Release acceptance: the checks only a human with credentials can run (2026-09-04)

**Decision (user, 2026-09-04):** the login-gated tests are not CI tests. They are aimed
at a human, locally, before cutting a release. That resolves them — they were being
counted as "dark" when they were really "unscheduled", and it avoids putting real
credentials in CI to satisfy a bookkeeping number.

This is written down because the ritual it describes previously existed only in the
maintainer's head and in one assistant's memory. A release gate nobody can read is not
a gate.

**Run all of these on a logged-in machine before tagging.** Each states what it proves,
because the point is to be able to tell which one failed and what that means.

Unmeasured. The checks only a human with credentials can run; this task may not use credentials.

### 0. FIRST: items 1 and 2 below are OBSOLETE — retire, do not re-anchor

**Settled 2026-09-04 by capturing the real screen** (native claude 2.1.260, under the
repo's own PTY harness, from a trusted cwd). `/doctor` IN A SESSION is no longer a
fixed-format report. It is an AGENT TURN:

    ❯ /doctor

    ⏺ I'll run the read-only checks first, then present a report before changing anything.

      Running 3 shell commands…
      ⎿  $ cd ~; echo "=== installMethod/autoUpdates/numStartups ==="; jq '{installMethod,
         autoUpdates, numStartups, hasCompletedOnboarding}' ~/.claude.json 2>&1; …

    ✻ Seasoning… (12s · ↓ 666 tokens)

A model runs shell commands and writes prose about what it found. There is no report
frame, no `Enter to close`, no `Installation warnings` section, no stable item list —
and the output is non-deterministic BY DESIGN, because it is generated. It also spends
tokens on every run.

**So `test/e2e-doctor-parity.test.cjs` is not stale-anchored, it is conceptually void.**
It diffs two model-authored turns and asserts they match modulo an allowlist. Two runs
of the SAME binary would not match. No amount of re-anchoring fixes that; the property
it was written to check no longer exists to be checked.

Note the CLI subcommand `claude doctor` IS still structured (`Running:`, `Platform:`,
`Path:`, `Config install method:`, … then `No installation issues found.`) — but its own
last line points at the in-session `/doctor` for the real checkup, and the labels have
drifted from the test's anyway (`Running:` where the test expects `Currently running:`).
If a doctor-parity check is ever wanted again, THAT is the surface to diff, and it is a
different, much simpler test: run two binaries non-interactively, compare stdout.

**Recommended:**
- RETIRE `test/e2e-doctor-parity.test.cjs`. It cannot be made to work.
- KEEP the `stale-frames` PROPERTY — "a finished full-screen command's frame is erased
  on repaint" — but re-express it against a command that still IS a full-screen frame
  with a stable footer. `/doctor` no longer is one, which is why that test waits forever
  for a footer that is never drawn.
- If doctor parity is still wanted: write a small new test over `claude doctor` vs
  `quaude doctor`, structured and deterministic, with none of the PTY machinery.

Cost of finding this: one PTY capture, ~666 tokens, no Keychain modal. Cost of NOT
finding it: two tests carried in the release ritual that could never have passed.

Unmeasured. A ruling (retire items 1 and 2); whether they are retired was not checked.

### 1. Doctor parity vs native — `test/e2e-doctor-parity.test.cjs` (2 tests) — SEE ITEM 0

    CLODE_LIVE_RENDER=1 node --test test/e2e-doctor-parity.test.cjs

Drives a real quaude under a PTY, types `/doctor`, and diffs the rendered report against
NATIVE Claude Code. Needs a native `claude` on PATH AND a logged-in profile, since
`/doctor` reports auth state. Proves: our TUI renders what upstream's does, on the one
screen that summarises everything.

**Known defect, FIXED 2026-09-04 (phase 5, task 13):** it HARD-FAILED rather than
skipping when its preconditions were absent (see "Two defects found while wiring the
Linux PTY CI job") — every environmental precondition above was checked, but neither
"did the native capture actually show the report" nor "did quaude's" was, so a
logged-out profile — or, per item 0's later finding the same day, ANY current native
build, since `/doctor` in a session no longer renders a fixed footer at all — hard-failed
`assert.match(NATIVE, /Enter to close/)` instead of skipping. Same fix shape as
`test/fidelity/stale-frames.pty.test.cjs`'s `REPORT_OK` precondition check, applied one
file over: the first test now skips, naming which side never showed the footer, before
asserting on it. This does NOT re-open item 0's retirement recommendation — the strict
parity test below stays `t.skip`'d WIP regardless, and given `/doctor`'s render shape has
moved on, this first test will now skip UNCONDITIONALLY on any current native build. That
is the honest state of the world, not a new gap: full retirement (item 0) remains the
still-open, separate, larger call.

Unmeasured. Live-render gated (CLODE_LIVE_RENDER=1, Keychain); not run here.

### 2. Stale frames — `test/fidelity/stale-frames.pty.test.cjs` (2 tests)

    CLODE_LIVE_RENDER=1 node --test test/fidelity/stale-frames.pty.test.cjs

RECIPE row F3, a captured rendering bug: open `/doctor`, close it, assert the finished
frame was actually ERASED rather than lingering under the live prompt. Proves: repaint
does not leave ghosts — the kind of thing only a human eye or a PTY capture catches.

Unmeasured. Live-render gated; needs a logged-in profile.

### 3. Live streamed render — `test/fidelity/interactive-live-turn.test.cjs` (2 tests)

    CLODE_LIVE_ONLINE=1 node --test test/fidelity/interactive-live-turn.test.cjs

Real credentials, real tokens, real streaming, both native and quaude. Proves: a live
model response renders in the TUI. This is the standing "live TUI turn is the
acceptance" gate — `--version`, `--help`, and a mock PONG have each certified a broken
build before.

Unmeasured. Needs real credentials (CLODE_LIVE_ONLINE=1).

### 4. Live print round-trip — `test/e2e-print.test.cjs`, `e2e-tools.test.cjs`, `e2e-assets.test.cjs`

    CLODE_LIVE_ONLINE=1 node --test test/e2e-print.test.cjs test/e2e-tools.test.cjs test/e2e-assets.test.cjs

`-p` reaches a real model; the Bash tool round-trips end to end; the embedded-asset shim
raises no consumer errors on a real turn. Proves the non-interactive path, which the
mock cannot fully stand in for.

Unmeasured. Needs real credentials (CLODE_LIVE_ONLINE=1).

### 5. Real naude build+boot — `test/naude-smoke.test.cjs` (2 tests)

    CLODE_NAUDE_SMOKE=1 node --test test/naude-smoke.test.cjs

Builds a REAL Node SEA and boots it. Costs minutes, needs no credentials — so this one
could equally be a nightly CI job; it is here because it is a build-acceptance property
and a release is when you most want it. Measured 2026-09-04 on macOS 26 / node 26.3.0:
2 pass, 0 fail.

**Why not just put credentials in CI.** Tokens in CI spend money on every push, leak
into logs, and turn a rendering regression into an auth outage at 3am. These checks are
cheap for a human at release time and expensive as a robot on every commit. The trade is
deliberate: CI proves the build, a human proves the product.

**MEASURED 2026-09-04 (phase 5, task 13): items 2, 4, and 5 already skip honestly.**
Read (not assumed) before touching anything: item 2
(`test/fidelity/stale-frames.pty.test.cjs`) already gates both its tests on a
`REPORT_OK` precondition check before any assertion — the "Two defects" entry itself
already noted this ("needs the same profile but already skips correctly on its own
precondition"). Item 4's three files (`e2e-print`, `e2e-tools`, `e2e-assets.test.cjs`)
each check `CLODE_LIVE_ONLINE`/`providerSkipReason()` and `t.skip()` before any assertion
that could otherwise reach a real network or a missing provider. Item 5
(`test/naude-smoke.test.cjs`) computes a single `skipReason()` (opt-in flag, Node
version, provider presence) before anything else runs. Only item 1 (above) had the
hard-fail defect; it is now fixed the same way.

**Ambient hazard found while measuring, NOT fixed here, NOT introduced by this task:**
any test that resolves a provider via `test/oracle-models.cjs`'s default
`resolveProviderBin()` (no explicit `CLODE_PROVIDER_BIN`) — including item 3's oracle
machinery and the new item-2-of-the-auth-gate `test/credential-store-attempted.test.cjs`
above — falls through, under a FRESH `CLODE_STATE_ROOT` with no provider cached there, to
`~/.local/bin/claude` on the bare host. On this box that now resolves to native Claude
Code 2.1.261 (auto-updated past `UPSTREAM_PIN`'s 2.1.251), which our extractor cannot
stage into a runnable `cli.cjs` (`clode graph: compiling /$bunfs/root/__clode-scc-2.js
failed: invalid property name` — the same SCC-merge incompatibility "Upstream pinned to
2.1.251" already names for 2.1.257+). Reproduced identically against an UNMODIFIED file,
`test/node-shim-roundtrip-oracle.test.cjs`, under the same bare `CLODE_STATE_ROOT=$(mktemp
-d)` with no other env set — so this is a pre-existing property of this box's drifted
native install, not a defect in either file. `test/run.mjs` already avoids it by resolving
and exporting a PINNED `CLODE_PROVIDER_BIN` once, centrally, before any test file loads
(see its own "A provider and an engine, resolved ONCE for the whole suite" comment) — so
the real suite, run the way it is meant to be run, never hits this. Confirmed: with
`CLODE_PROVIDER_BIN` set to the pinned 2.1.251 store path (matching what `run.mjs` sets),
`test/credential-store-attempted.test.cjs` gives IDENTICAL results with and without a
fresh `CLODE_STATE_ROOT`. Filed here rather than fixed because the real fix (bump the
pin, or teach the extractor/oracle helpers to detect+skip an incompatible carve before
running it) is a separate, larger call this task's brief did not ask for.

Unmeasured. test/naude-smoke.test.cjs (CLODE_NAUDE_SMOKE=1) was not run; a naude built from b4eb2f5 (darwin-arm64,
2.1.283) did build and pass its PONG and attest smoke (2026-11-18), which is not this test.

## P1: a quaude built from a foreign-carved provider LIES about its platform (2026-09-04)

    $ quaude doctor
    Platform: linux-x64          <- on a darwin-arm64 Mac

Found by the new `test/doctor-cli-parity.test.cjs` on its first run, comparing
`claude doctor` against `quaude doctor`. The structure matched; exactly one value did
not, and it was this one.

**Why.** Bun constant-folds `process.platform`/`process.arch` at CARVE time
([[carve-platform-constant-folding]]), so the platform a quaude reports is the platform
of the PROVIDER IT WAS BUILT FROM, not the machine it runs on. This box's pinned
`2.1.251` provider is a **linux** carve — because the store is
`providers/<version>/claude`, keyed by version alone, so a foreign carve sits happily at
the pinned path (see the phase-4 note in the umbrella).

**The part that makes it a P1 rather than a curiosity:** `clode build` assembled a
darwin quaude from a linux-carved provider WITHOUT COMPLAINT. That directly contradicts
[[target-matched-assembly]] — "clode must assemble quaude from TARGET-matching inputs".
The build had everything it needed to refuse: `providerPlatformOf()` exists, and a darwin
carve of 2.1.250 was sitting in the same store.

So anyone building a quaude on this box right now gets one that believes it is on Linux.
What else that mis-belief reaches is unmeasured — `process.platform` gates path handling,
spawn behaviour, and the managed-settings location, so "it prints the wrong OS in doctor"
is the symptom we happened to look at, not the extent.

**Fix, in order:**
1. `clode build` REFUSES a provider whose carve does not match the build target, naming
   both. Cheap, and turns a silent wrong answer into a loud one.
2. Key the provider store by platform (and arch), so a foreign carve cannot occupy the
   pinned path. That is the phase-4 derived-key work.
3. Then re-run `test/doctor-cli-parity.test.cjs` — it asserts the invariant directly.

**How it stayed invisible:** `--version` matches, PONG round-trips, attest passes, the
smoke test is green. Every existing acceptance check is satisfied by a quaude that thinks
it is running on the wrong operating system. The one surface that says otherwise is a
diagnostic nobody was diffing.

**CLOSED 2026-09-20.** Step 1 landed 2026-09-04 (the carve refusal in
`libexec/clode-build.cjs`). Step 2 landed now, as spec §11 acceptance 5: the store is
`providers/<version>/<os>-<arch>/claude`, keyed in `scripts/canonical-name.cjs` vocabulary
through `libexec/clode-paths.cjs` (`providerKey`/`pickProviderEntry`), and the read side
never crosses the OS boundary. Existing version-only entries are re-keyed IN PLACE from
their own container header (`clode-current.rekeyLegacyEntry`, using `providerPlatformOf` +
the new `providerArchOf`) — a rename, so nobody re-downloads 250MB; a container we cannot
identify is left where it is rather than given a guessed key. Run against this box's real
store, the five linux carves at 2.1.207/210/211/215/243 now sit at `linux-amd64/` where a
darwin build cannot reach them. Step 3's invariant is covered continuously by
`test/provider-store-key.test.cjs` (7 tests, all shown red first).

No open claim: CLOSED 2026-09-20; test/provider-store-key.test.cjs holds the invariant.

## WHERE THE CROSS-BUILD UMBRELLA STANDS (2026-09-04) — read this first

The umbrella spec itself lives at `docs/superpowers/specs/2026-09-01-clean-cross-build-umbrella.md`,
which is **gitignored by project convention** (superpowers working docs are not part of the
project). So this section carries the DECISIONS, which are project decisions rather than
planning scratch. Anyone picking this up on a fresh clone starts here.

No open claim: an introduction to the umbrella's decisions.

### Phase order (changed from the original, deliberately)

    1 → 2 → 2.5 → 5 → 5b → 3 → 4 → 6

**PHASE 3 IS NEXT.** Everything to its left is DONE and shipped; the notes below record what
each one delivered and, for 5 and 5b, why they were inserted ahead of 3 at all.

**Phases 1 and 2 are DONE and shipped.** Out-of-tree builds with a tree-immutability gate;
the step-reporting protocol (`libexec/build-report.cjs`, `build-compose.cjs`,
`build-trace.cjs`), mismatch enforcement, and the first real extraction
(`scripts/merge-step.mjs`, the cyclic merge as its own process with an argv contract).

**Phase 2.5 (finish the skips) is DONE.** Skips 84 → 33, every one classified as opt-in,
host-unavailable, or deferred-with-an-entry; both full-suite flakes root-caused and fixed
(8 consecutive cold-cache green runs); a new Linux PTY CI job runs 16 tests that had never
run in CI.

**Phase 5 (gates that can fail) is DONE** (2026-09-05, `ae33a49..76ee5b0`), **and so is phase
5b (the build's own gates), 2026-09-12, `3051c35..36fa968`** — see "Phase 5b CLOSED" below for
what 5b measured but did not control. 5 was moved ahead of 3 for this argument, from what phase
2 cost: nearly every defect found while finishing it was hidden by a guard that could not
fail — an allow-list entry added before the writer it exempted existed; a test whose regex
matched its own header comment; `naude-assembler-closure` blind to a dropped LEAF member (and
its own entry above was wrong in both directions until it was re-measured 2026-09-04, having
already been copied into the umbrella); five skips that could not say why; `apicheck.mjs`
falling past `if (!staged)` on a truthy error object. Phases 3, 4 and 6 all add machinery those same guards would verify, and
phase 6 is a differential whose entire output is a comparison — a wrong instrument there is
worse than no answer.

Phase 5 also owned two things measured in that session: `cancel-in-progress` destroyed SIX CI
runs in one night (the jobs behind a long matrix are the most likely to be cancelled and the
least likely to be re-run deliberately), and the `_doctor`-era discovery that a red which
cannot distinguish "broken" from "not given what I need" carries no information.

**Phase 3** additionally owns the CLI/subcommand rationalisation (folded in 2026-09-03: once
products are first-class in the build target, `--naude` as a flag stops making sense) and, at
its tail, expressing the release ritual as declared steps rather than prose.

**Phase 4** additionally owns: the provider store's key missing platform and arch (one binary
per version, first fetch wins — see the P1 above), the stale/incapable engine check, and
`extractIfNeeded`'s non-atomic write. All three are the same defect — the build does not
check its inputs — and the carve guard shipped 2026-09-04 is the first of them.

**Phase 6** cannot start until phase 4 delivers derived content keys; the umbrella's own
argument is that those keys ARE the layered differential.

Unmeasured. A phase order and its notes ("PHASE 3 IS NEXT" was written 2026-09-04); later entries record phases 3-4
landing.

### Standing conditions

- **Every skip is understood** (invariant 7, user 2026-09-03): the umbrella cannot close
  while the suite holds skips nobody has accounted for. See the inventory entry above.
- **The suite tests the PINNED provider** (`UPSTREAM_PIN`), exactly, or says why it cannot.
- Upstream is pinned at 2.1.251 on purpose; absorbing 2.1.257 is the first test of the
  rejiggered build system, not a fix to rush.

Unmeasured. Standing conditions; "pinned at 2.1.251" is stale (UPSTREAM_PIN names 2.1.283) but was a condition, not a
measurement.

### The Windows spawn number — MEASURED 2026-09-04, phase 2's last open acceptance

`scripts/spawn-cost-probe.mjs` runs on every Windows build leg (reports only, `|| true`,
gates nothing). It spawns ITSELF via `--worker <units>`, so it measures the multi-call-binary
shape a real extracted step would use, not a `cmd /c echo` microbenchmark.

| host | in-process | spawned | ratio | overhead/call |
|---|---|---|---|---|
| windows-amd64 (10.0.26100, 4 cpu, node 24.20) | 339.2 ms/op | 446.2 ms/op | 1.32x | **~107 ms** |
| windows-arm64 (10.0.26200, 4 cpu, node 24.20) | 312.0 ms/op | 431.2 ms/op | 1.38x | **~119 ms** |
| darwin-arm64 (local, 8 cpu, node 26.3) | — | — | — | ~36 ms |

**Windows costs ~3x what the cheap platform costs per spawn**, and the phase-2 spec measured
one compile step at ~118 ms/module. So a process boundary drawn per MODULE would roughly
DOUBLE the Windows build; drawn per PHASE (what `scripts/merge-step.mjs` actually does — one
spawn for the whole merge, seconds of work behind it) it is noise.

**What it decides, and what it does not.** Per the phase-2 design's §2, this decides
PLACEMENT only, never description: a component reports its own steps, so the same protocol
serves in-process and spawned alike, and the boundary is a deployment choice. The ruling it
supports: **extract a step into its own program when the work behind it is measured in
seconds; keep fine-grained steps in-process.** No existing extraction violates that.

Two reasons the figure is a FLOOR, not a ceiling — both push the true cost up, so they cannot
weaken a "spawning is expensive" reading, only a "spawning is cheap" one:

1. The spawned arm pays NODE's startup per call (`process.execPath`). A real dispatch would
   pay the fused clode's boot instead, which is a different number and has NOT been measured
   here.
2. `stdio: 'ignore'`. Real steps carry protocol lines on stdout, so a real spawn also pays
   pipe setup plus the parent's parse. Not modelled.

The harness's positive control was run before any number was trusted: trivial work → 3409.96x
ratio (overhead dominates), heavy work → 1.03x (overhead vanishes). It responds to the thing
it claims to measure, which was the one failure mode that would have made the exercise
worthless.

**Phase 2 is now COMPLETE on all five acceptance criteria.**

No open claim: MEASURED 2026-09-04 (the Windows spawn number); phase 2 complete.

## scc-merge.cjs's lexicalCodeMask has the same check-ordering defect just fixed next door, unproven in the wild (2026-09-04)

**SUPERSEDED — proven live and FIXED 2026-09-12; see "`lexicalCodeMask` phantom-comment
defect: FIXED (phase 5b, task 1, fix round 1, 2026-09-12)" further down this file. Every
"not fixed here, deliberately" / "unproven in the wild" / "treat it as a live risk" below
was accurate when written and is no longer: phase 5b task 1 built the control, the control
fired on the REAL pinned corpus, and the ordering was fixed. Kept, not deleted, because it
is the prediction the fix vindicated.**

Task 9 fixed a CRITICAL in `test/windows-path-ratchet.test.cjs`'s tokenizer (see the
"RESOLVED 2026-09-04" entry above): its `/*` branch checked unconditionally, before the
regex-literal branch, so a genuine regex literal misjudged as division (the inherent
ambiguity after `)`, `]`, or an identifier — ONE example: `fn() /[/*]/.test(x)`, where `)`
makes the heuristic read the next `/` as division, so the SECOND `/` of the char class
`[/*]` reads as a bare `/*` and runs away, deleting every real line after it) destroyed
real code. Verified by execution: `fn() /[/*]/.test(x);\nprocess.env.PATH = 'real site';\n`
stripped to nothing after the first line — the `process.env.PATH` site did not survive.

`libexec/scc-merge.cjs`'s `lexicalCodeMask` (the real SCC-group merger's own lexer, used
to protect string/template/regex/comment bytes from identifier renaming) has the IDENTICAL
ordering: its `//` check is at line 150, its `/*` check at line 154 — both unconditional,
both checked BEFORE the regex-literal branch at line 173 (`if (c === 47 &&
regexAllowed(prevTok))`), and its `/*` scan (line 156: `while (i < n && !(charCodeAt(i)
=== 42 && charCodeAt(i+1) === 47)) i++;`) has no EOF guard either — reaching end-of-source
without a closing `*/` still just clamps `i` to `n` and continues, exactly like
`stripComments()` did before this task's fix. `lexicalCodeMask` is called from inside the
real merger at lines 623, 655, and 714 (`mergeGroup()`'s renaming passes) — this is BUILD
PATH product code, not a test.

If a source module folded into an SCC merge group contains a genuine regex literal shaped
like the one above (a char class or escaped slash immediately after `)`/`]`/an identifier,
with a `*` right after the misjudged `/`), a stray "comment" region gets masked as
non-code. Masked bytes are `mask[i] = 0` ("leave verbatim, do not touch") — so the
practical effect would be a real code span skipping identifier renaming it needed, which
`assertNoRenamedFixedNames()` (scc-merge.cjs) might or might not catch depending on
whether the skipped span happened to contain a colliding name; worst case is a corrupt
merged bundle that is NOT caught until (or unless) something downstream breaks.

**Not fixed here, deliberately.** This review was scoped to `windows-path-ratchet.test.cjs`'s
tokenizer; the merger is real build-path product code, and a change to it needs its own
task, its own regression tests against `test/scc-merge.test.cjs`'s corpus, and its own
review — not a drive-by inside a review of an unrelated test file.

**Unproven in the wild.** `lexicalCodeMask` is not exported from `scc-merge.cjs` (no
`module.exports` entry names it), so it cannot be probed directly the way
`stripComments()` was — proving this fires for real would mean either extracting the
function into a throwaway harness or finding/constructing an actual upstream module whose
minified source happens to contain the trigger shape. Neither was attempted here. This is
structurally IDENTICAL to a defect just confirmed by execution next door, not a fixed
finding — treat it as a live risk in the merger until someone either proves it fires on a
real SCC group or fixes the ordering preemptively.

No open claim: SUPERSEDED, proven live and FIXED 2026-09-12 (the entry further down).

## Three gates have now scanned an UNPINNED provider — the condition needs a mechanism (2026-09-04)

The standing condition says: **the suite tests the PINNED provider, exactly, or says why it
cannot.** Phase 5 found three separate gates violating it, none of which knew:

1. `test/node-shim-wall-tripwires.test.cjs` — with `CLODE_PROVIDER_BIN` unset it fell through to
   an uncapped resolver, scanned a different carve (`examined 1684` rather than 1839), and
   reported a **VIOLATION** — accusing upstream of reaching a wall it never reached. FIXED: it
   now reads the pin via `pinnedVersion()` and SKIPS on a mismatch, naming both versions.
2. `test/guard-subcommands-gate.test.cjs` — selected the **highest cached** version, not the
   pinned one. On this box that meant checking our `SUBCOMMANDS` list against 2.1.252 while
   `UPSTREAM_PIN` said 2.1.251. Worse, CI's new seed populates the pin, so CI and a dev box
   would have reported on different bundles with nothing saying so. FIXED the same way.
3. `test/dep-closure.test.cjs` — its integration test is **still not pin-locked**; it scans
   whatever provider resolution hands it. NOT fixed (phase 5 pinned `CLODE_PROVIDER_BIN` for one
   deterministic comparison rather than redesigning the gate mid-round).

**Why this is an entry and not three fixes.** Each was found by accident, while doing something
else, and each looked fine until someone asked which artifact it actually read. The versions on
a dev box drift constantly — this machine's cache holds 2.1.246/.250/.251/.252/.257 and its
native Claude Code auto-updated 2.1.257 → .261 *during* this session. So "whatever resolution
hands me" is a different bundle on every box and every week, and a gate that does not name its
input is reporting on something nobody can reproduce.

**The mechanism worth building** (phase 4 owns provider-store keying, which is the natural
home): make pin-resolution the only way a test can obtain a provider — a shared helper that
returns the pinned carve or a SKIP with both versions named — so a gate cannot silently scan
something else. Until then, every new gate that reads a carve is a fourth instance waiting to
happen. `test/provider-resolve.cjs`'s `pinnedVersion()` is the existing half; what is missing is
making it the ONLY door.

Unmeasured. Whether provider-resolve's pinned resolver is now the only door was not re-audited.

## Item 6's coverage half waits on phase 4's declared edges (2026-09-04)

Phase 5's item 6 (`test/tjs-legs.test.cjs`'s `'every leg that carves inside a guest VM
accounts for its zstd'`) now has a can-it-fail control: `'zstd-row accounting mechanism: the
"minimised" check fires when the row is ABSENT or WRONG'`, in the same file, proves the
`ZSTD_INFLATE_CALL` pattern the gate depends on actually discriminates — it goes red against
synthetic source with the decompression call removed, and again against a same-function
different-argument near-miss. That is the WHOLE of what phase 5 owns for this item.

**What is deliberately still missing: the coverage half — an actual in-guest carve that
exercises this for real**, the way CI run 33241941716 caught the original haiku-x64/
netbsd-sparc breaks. Today's control proves the SOURCE-TEXT SCAN can fail; it does not run a
guest VM, and this file's own earlier entry ("No CI leg carves a zstd row in a guest any
more", 2026-08-29) already recorded why: since `scripts/make-min-provider.cjs` decompresses
zstd rows on the runner, no CI leg carves a compressed row inside a guest at all, so there is
nowhere left for an in-guest exercise to run against today's shape.

**This is a dependency, not a budget deferral.** The in-guest carve this coverage half needs
rides on `stage-provider.mjs`'s minimisation, which **phase 4's declared-edges work
reworks**. Building an in-guest exercise against today's `stage-provider.mjs` would mean
writing it again the moment phase 4 lands — the one deferral reason this project accepts.
Phase 4 is where this waits: once declared edges reshape minimisation, re-examine whether a
guest-carve exercise belongs beside `ZSTD_SOURCE`'s 'minimised' entries, or whether the
reshaped edges make the question moot a different way.

Unmeasured. Waits on phase 4's declared edges; not re-checked.

## Item 7's coverage half waits on phase 6's control-free comparison (2026-09-04)

Phase 5's item 7 (`test/fidelity/interactive-live-turn.test.cjs`, "the standing 'live TUI
turn is the acceptance' gate") had a real honesty bug: its own header comment already said
"If native cannot complete the turn (logged out, offline, model non-compliant) BOTH tests
skip rather than fail" — but the code only implemented that for the first test
('native renders a live streamed response'). The second test ('quaude renders the live
streamed model response in the TUI') checked only the coarse `SKIP` (no CLODE_LIVE_ONLINE
opt-in / no render gate / no tjs binary / no provider / build failure), so a missing or
logged-out native reference produced a HARD FAILURE on quaude's own login check — a red
indistinguishable from quaude actually breaking Keychain parity (the exact P0 this test was
built to catch; see `quaude-never-reads-keychain.md`). Fixed by adding `NO_REFERENCE_SKIP`,
the strict subset of the existing `NATIVE_SKIP` that means "a reference COULD have been
established but wasn't" (native didn't run, version drift, or it couldn't complete the live
turn) — as distinct from "no native binary exists on this platform at all" (NetBSD, the
BSDs, …), which by design still lets quaude's own turn stand on its own. Only the former now
also skips the quaude test. Preconditions (native on PATH, a logged-in profile) now produce a
SKIP naming the reason; the P0 detection itself — quaude failing to authenticate while a
CONFIRMED-GOOD native reference succeeded — still hard-fails, unchanged.

**What is deliberately still missing: the coverage half — a control-free variant that runs
where there is no native reference at all.** The spec (`docs/superpowers/specs/
2026-09-04-phase5-gates-that-can-fail-design.md`, §3.7 item 7) names this directly: native
Claude Code structurally cannot run on NetBSD, Mavericks, Haiku, illumos or sparc — the
platforms whose mechanisms differ most from macOS/Linux, and exactly where a rendering
regression is likeliest to hide. Today, on those platforms, the quaude test still runs and
is judged on its own merits (renders 42, is logged in, shows no shim-error markers) — but
that is answer-shaped judgement already built into this file, not a general mechanism.

**This is a dependency, not a budget deferral.** Making that judgement rigorous — reliably
asserting the target renders an answer that is provably absent from the prompt, without a
reference host to diff against — is an acceptance-test DESIGN problem, and it lands with
**phase 6**, whose whole business is comparisons that work without a reference host. Phase 5
does not own comparison-design; it owns whether a gate can fail, and the answer for this
gate — now — is yes, honestly.

Unmeasured. Waits on phase 6; interactive-live-turn needs credentials.

## Guard migration is proven per-FILE; the individual claims inside are not (2026-09-05, final whole-branch review of phase 5)

`defineGuard`/`guardTests` (`test/guard.cjs`) and the population sweep that ratchets what has
NOT been migrated onto it (`test/guards-population.cjs`, `UNMIGRATED_BASELINE`) both operate
at the granularity of a FILE: a `*.test.cjs` file counts as "migrated" the moment it contains
one `defineGuard()` call anywhere in it, and `guards-population.cjs`'s sweep then stops
looking at that file's OTHER `test(...)` bodies entirely — they are exempted by the file
having a guard in it, not by having been individually wired through `checkControl`/
`checkGate` themselves.

**The worked example, found while fixing this phase's own review findings:**
`test/release-gate-globs.test.cjs` registers the `release-gate-globs` guard (migrated, one of
the six-then-more this phase counted as done) — and, in the SAME file, ships a second test,
`'the release job gates on the full suite, and both workflows share ONE definition'`
(lines 203-219), asserting FOUR separate `assert.match`/`assert.ok(!...test(...))` regex
checks against `release.yml`/`ci.yml`/`suite.yml` with no `defineGuard`, no `control()`, and
no floor. Every property phase 5 exists to guarantee — "this check has a proven positive
control", "zero is BROKEN, not a pass" — is simply absent for those four assertions. They are
invisible to `guards-population.cjs`'s ratchet not because they are safe, but because the
FILE they live in already contains an unrelated migrated guard.

**So the phase's own headline number overstates what it proved.** "102 → 82 unmigrated"
counts files, and a file this project can point to right now (release-gate-globs.test.cjs)
demonstrates that "migrated" and "every scanner-shaped assertion in this file has a proven
control" are different claims — the sweep can only ever prove the first. This is not
specific to that one file; it is a property of doing migration at file granularity at all,
and it should be read as a caveat on the whole phase's reported progress, not a defect in
one test.

**Not fixed here, deliberately** (documentation, per the final review's own instruction) —
fixing it for real means either (a) migrating every individually-scanner-shaped assertion
onto its own `defineGuard`, one guard per property rather than one per file (a large,
mechanical but not hard follow-up), or (b) teaching `guards-population.cjs`'s classifier to
work at the `test(...)`-body granularity instead of the file granularity, which is a real
redesign of the sweep's own unit of measure. Either is its own task; recorded here so the
gap is legible to whoever reads this phase's numbers next, rather than re-discovered by
someone assuming "migrated file" already meant "every claim in it is proven".

Unmeasured. Per-claim proof inside migrated guards; not re-audited.

## The real build-path gates have no floor, no control, and no verdict vocabulary — phase 5's natural successor (2026-09-05, final whole-branch review of phase 5)

Phase 5 built `defineGuard`/`guardTests` and made it structurally hard to add a NEW
unaccountable guard — but only inside `test/`. `guards-population.cjs`'s migration sweep
walks `test/**/*.test.cjs` exclusively (`discoverTestFiles`, `TEST_DIR = __dirname`), because
that is where `node:test` lives and that is what a `*.test.cjs` file even means. Nothing in
phase 5 reaches the gates that run for real, at build time, inside `clode build` itself:

- `assertNoUnknownBareSpecifiers` (the dep-closure gate, `libexec/clode-fuse.cjs`) — the
  exact mechanism whose escape-blindness shipped a P0 twice before this phase started
  (`upstream-deps-become-our-deps.md`, `dep-closure-derived-not-declared.md`).
- `libexec/scc-merge.cjs` — the cyclic-group merger itself, whose `lexicalCodeMask` has the
  IDENTICAL check-ordering defect just fixed in `windows-path-ratchet.test.cjs`'s tokenizer,
  unproven in the wild (see "scc-merge.cjs's lexicalCodeMask..." above, this same file).
- `libexec/host-provision.cjs` — decides what gets fetched/verified onto a host and how; the
  origin of the "hang writing to disk" P0 traced to a silent pure-JS SHA-256 verify under tjs
  (`clode-fetch-verify-extdep.md`).
- `libexec/target-update-check.cjs` — the gate a stale engine template needs to refuse a
  build with (`stale-engine-template-breaks-builds.md`).

Every one of these is a scanner: it reads an artifact, derives a finding, and reports pass or
fail — the exact shape `defineGuard` exists to discipline. None of them has a recorded
positive control, a floor, or phase 5's OK/VIOLATION/BROKEN/CANNOT_FAIL/SKIP vocabulary; each
reports through its own ad hoc pass/throw, the same "many gates, and nothing gates the gates"
shape the ★★★ entry above named for the TEST suite, one layer under it, sitting exactly where
the shipped harm actually lands — a broken `clode build`, not a red `npm test`. This is the
natural successor to phase 5, not a fix folded into it: `defineGuard`'s registry, its
`checkControl`/`checkGate` verdicts, and a population sweep for it all assume `node:test` as
the harness (`guardTests()` calls `require('node:test').test`), which a build-time gate
running inside `clode build` does not have — bringing these gates under the same discipline
means either giving `defineGuard` a harness-agnostic verdict path (usable from both
`node:test` and a plain build-time assertion) or building its equivalent for the build path
specifically. Sized and scoped like its own phase, not a task inside this one; recorded here
so it is not lost the way the umbrella phase-list (`### Phase order`, above) would otherwise
make it look like phase 5 already covers "gates that can fail" in full.

Unmeasured. Build-path gates without floor or control; phase 5b (next entry) covered four.

### Phase 5b CLOSED — and what it measured but did not control (task 5, 2026-09-12)

Four of the gates named above now have a registered guard under `test/build-gates/`
(`lexical-code-mask`, the `dep-closure-*` family, `host-provision-*`, `target-update-*`), and
two of them found a live defect the moment they were controlled. Task 5 closed the
population so the FIFTH is not found by accident: `test/guards-population.cjs` now carries a
**production-gate sweep** over `libexec/` + `scripts/` alongside the existing test sweep. It
classifies a file as a build gate when it derives a verdict from text AND refuses (throws, or
exits with a non-zero ARGUMENT), derives "which guard controls which gate" from the literal
`require('../../libexec/x.cjs')` in each registered `test/build-gates/` guard, and ratchets on
`UNCONTROLLED_GATE_BASELINE` — plus `GATE_SHAPED_FLOOR`, so a FALL in the uncontrolled count
cannot be reported as progress when the real cause is the classifier going partly blind.

**SPEC ERRATUM, for anyone reading the phase-5b spec.** Its §3 says "Registration puts them
in the population sweep automatically; Task 11 already extended it to walk `libexec/` and
`scripts/`." That conflates two sweeps. Task 11 extended `discoverCliQuoteScanFiles()`, which
feeds ONLY the escape-blind CLI-quote detector; the MIGRATED/`UNMIGRATED_BASELINE` sweep runs
off `discoverTestFiles()` and is scoped to `test/*.test.cjs` by design. Before task 5, a
brand-new un-controlled build gate under `libexec/` was reported by nothing at all.

**MEASURED, not controlled — the standing to-do.** 76 production files in scope, **34
gate-shaped, 4 controlled, 30 uncontrolled** (2026-09-12, after fix round 2). That number is a
floor under "no NEW gate appears unseen", NOT a to-do list of 30 guards to write: the
classifier has no input half (see below), so some of the 30 are false positives that become
`PRODUCTION_GATE_EXCLUSIONS` entries, with a reason, as each is checked by hand. The
biggest-consequence names in the list, for whoever picks this up: `libexec/clode-fuse.cjs`
is already controlled, but `scripts/apicheck.mjs` (the API-surface gate),
`libexec/extract-claude-js.cjs`, `libexec/bun-shim.cjs`, `scripts/build-tjs.cjs`,
`scripts/bundle-shape.mjs`, `scripts/templates-drift.mjs` and `scripts/upstream-drift-check.mjs`
all refuse builds today with no positive control.

**WHAT "4 CONTROLLED" MEANS — the granularity, stated so the successor inherits the right
claim (fix round 2, 2026-09-12).** It means **4 FILES HAVE AT LEAST ONE CONTROLLED GATE**. It
does NOT mean 4 gates are controlled, and it does not mean those files' other refusals are
proven able to fail. The unit of control is a FILE; the unit of a gate is a THROW-SITE.
Measured 2026-09-12 (`grep -c 'throw new Error(' libexec/clode-fuse.cjs libexec/scc-merge.cjs`
plus a per-function attribution): `libexec/clode-fuse.cjs` has **17** throw-sites and
`libexec/scc-merge.cjs` **7**; of those 24, exactly **3** are tripped by a registered guard's
control — `computeDepClosure`'s missing-package throw, `assertClosureMatchesLockfile`'s
version-mismatch throw, and `assertNoUnknownBareSpecifiers`' unknown-specifier throw, all in
`clode-fuse.cjs`. **21 of the 24 remain uncontrolled.** `scc-merge.cjs`'s controlled gate is
`lexicalCodeMask`, which refuses by RETURNING a mask its caller acts on rather than by
throwing, so NONE of its 7 throw-sites has a `defineGuard` control — including
`assertNoRenamedFixedNames`, which that file's own comment calls **"THE RATCHET"** and records
as having caught a shipped merge that renamed 336 property keys. (It is exercised with a real
`assert.throws` by `test/scc-merge.test.cjs:577-583`; it is simply not a control in the phase-5
sense, so `checkControl`'s "can this fail" question is never asked of it. That is the most
consequential single site on the uncontrolled list.)

**Two derivation fixes from round 2, so the numbers above mean what they say.** (1)
"Controlled" was derived from a `require()` literal ALONE, which proves a guard LOADS a module,
not that it CONTROLS it: `test/build-gates/host-provision-gates.test.cjs` requires
`libexec/clode-hosttools.cjs` only to borrow `hosttools.findTool` as a fixture, and that made
it "controlled". It moved no count only because `clode-hosttools.cjs` is not gate-shaped — add
one `throw new Error(` to it (demonstrated) and it becomes gate-shaped AND "controlled" in the
same instant, and the ratchet reports a clean run for a NEW uncontrolled gate. The derivation
is now **named AND itself gate-shaped**, and the controlled set is PINNED to exactly those four
modules by a test, so a fifth one goes red and a human decides which it is. (2)
`GATE_SHAPED_FLOOR` was set to 28 against a measured 34 — a "cushion" that caught the
catastrophe (34 -> 8) and missed the EROSION (34 -> 29, e.g. losing `.matchAll(` from
`PRODUCTION_VERDICT_EXTRA`), which is the shape regressions actually arrive in. It is now the
measured 34, per the phase's own Global Constraint that a floor equals the measured count.

**TWO BLIND SPOTS, stated rather than discovered later.**
1. *No input half, on purpose.* Reusing `readsArtifact()` (READ_CALLS && REPO_ROOTED) was
   tried and measured: it does not see `libexec/scc-merge.cjs` (its artifact is a caller-
   supplied source string) or `libexec/target-update-check.cjs` (its artifact is an HTTP
   response) — two of the four gates phase 5b already controls. A production gate's artifact
   can be a file, a network response, a subprocess's output, or a blob its caller already
   read, and the last is not distinguishable from any pure function by source text. So the
   classifier keys on "derives a verdict AND refuses" and pays the cost in false positives.
2. *A gate whose refusal happens in ANOTHER file is invisible.* `GATE_REFUSES` matches
   `throw new Error(` and a `process.exit`/`process.exitCode` whose argument is not literally
   `0` (or absent). A module that only RETURNS a verdict, with the caller that acts on it in a
   different file, is not followed across that `require()` edge — the same limitation the
   escape-blind detector records for its `ALREADY_FIXED` exemption. **The first cut of this
   entry claimed "nothing in libexec/ or scripts/ has that shape today"; that was a claim, not
   a measurement, and the reviewer found a live counterexample within the file:**
   `scripts/apicheck.mjs` refused with `process.exit(runGate())` — a COMPUTED status — and the
   classifier reported `"pattern-matches but never refuses"`, which was factually wrong about a
   file whose own header calls itself a gate. Fixed by widening to a non-zero exit ARGUMENT
   (cost: exactly 2 files, `apicheck.mjs` + `libexec/naude-entry.cjs`). No SPLIT gate
   (return-here, refuse-there) has been found — but "not found" is where the search stopped,
   not proof of absence.

**Extensions:** the walk covers `.cjs`, `.mjs` AND `.js`. The first cut omitted `.js`, which
put `libexec/quaude-fuse.js` (the fuse worker `libexec/clode-fuse.cjs` spawns) and
`libexec/graph-meta.js` (spawned from `libexec/clode-extract.cjs`) in NO bucket at all — not
gate-shaped, not excluded, not counted. Neither is gate-shaped today, which cost zero gates and
is exactly why the hole was invisible.

**The split point, recorded and deliberately NOT taken:** `test/guards-population.cjs` is now
~870 lines carrying two sweeps. Splitting it today would either duplicate the shared vocabulary
(`PATTERN_MATCHES`, `isMigratedSource`, `REPO`) or invert the dependency, so the reviewer
recommended against it. **Do it when a THIRD sweep arrives**, not before. (Fix round 2 did take
the ONE mechanical part: `stripLineComments` and `discoverFilesByExt` were duplicated verbatim
across this file and two `test/build-gates/` guards, and now live once in
`test/source-scan.cjs` — the `test/throws-as-findings.cjs` precedent. Three copies of an
approximation is three places for it to drift apart silently.)

**Scope skip, not an exclusion:** `libexec/node-shim/` is walked past. It is the TARGET's
Node-API emulation — fused into quaude, run on the end user's machine, never a gate during
`clode build` — and its 8 gate-shaped files are all `throw new Error('ENOENT...')`-style
Node-semantics emulation, one fact about a directory rather than eight about eight files.

Unmeasured. Phase 5b CLOSED; what it measured but did not control is listed, not re-measured.


## "Required gate" does NOT mean branch protection here (user, 2026-09-05)

Phase 5's item 4 asked to make `native-builder-oracle` "a REQUIRED gate whose failure says the
SHIPPED ARTIFACT is broken". Implementing it surfaced that `main` has **no branch protection and
no rulesets** — `gh api .../branches/main/protection` returns 404, `.../rulesets` returns `[]` —
so no CI check on this repo is required, for any job.

**Decision: that is intentional and stays.** The user works push-to-main wherever that is
possible, and branch protection would take that away to buy a property this project does not
need. So "required" in item 4 never meant GitHub-required, and nobody should re-derive that
conclusion from the word.

**What item 4 actually wanted, and now has:** a failure of that job must SAY what it means. It
had been sitting as one anonymous red among twenty-two, which is how the zstd carve break went
unread for a day. It now emits `::error title=SHIPPED ARTIFACT BROKEN::` plus a step-summary
banner — but only when the `build` or `oracle` step itself failed. Any other failure (checkout,
artifact download, a dep install) emits a quieter `::warning:: could not verify the shipped
artifact`, because a banner that cries wolf on an npm timeout trains people to ignore the one
signal the item exists to make loud.

If a future reader wants a check that genuinely cannot be merged past, that is a different
request with a real cost (no more push-to-main) and needs asking, not assuming.

No open claim: a ruling (no branch protection; "required" means the job says so).


## Full local cross builds — the umbrella's postscript (user, 2026-09-05)

**Direction:** full local cross builds are the next big thing AFTER the cross-build umbrella
closes, not a phase inside it. Recorded so it is not smuggled into a phase and not lost.

**Why it matters, in the user's framing:** in the absence of full local cross builds, CI is our
most thorough feedback loop — so it earns real effort on latency, and every second shaved off
it is bought back on every push. That is the standing justification for the CI-ordering work
being done now (the tjs matrix split, and the engine-artifact/smoke split below), which would
otherwise look like polish.

**What we learned today that bears on it:** measured on this box, the suite is NOT
NFS-read-bound — two runs from a local-disk copy landed at 382s and 391s against an 18-run NFS
distribution of min 350 / median 367 / mean 386. NFS metadata cost is real and brutal (300
creates: 44,305ms NFS vs 106ms local, 418x) but the suite reads a small working set repeatedly
and the client caches it. So a local-materialisation path should NOT be built on the suite's
account. `clode build` is a different question — it is create-heavy, which is exactly where the
418x lives — and deserves its own measurement before anyone assumes either way.

Unmeasured. A direction; its cost number (the 418x) is for another operation and `clode build` was not timed.


## SETTLED: cancellation follows the ModernMavericks family rule (2026-09-12)

**Supersedes "REOPENED: never-cancel-on-main may not be the right trade" (user, 2026-09-05).**
The user's direction: this decision should match what `../mavericks-shipyard` prescribes. It
now does, in both halves.

**The family rule, stated by the same maintainer in shipyard's release-concurrency design and
enforced by `scripts/check-family-conventions.sh` check 1b:**

> Push-to-main builds should override each other. Release builds should not. Every release
> build that succeeds should publish.

Its reasoning, which is what makes it transfer rather than just being a setting to copy: a
push run is **build feedback**, and only the newest commit's feedback is worth having; a
publishing run is **work that cannot be recreated by pushing again**, so it must never be
discarded.

**How it lands here, and why the two files get opposite answers.** clode's split is cleaner
than the family's: `ci.yml` cannot publish at all (it runs on push/PR/dispatch), and
`release.yml` publishes only from a `v*` tag or a dispatch. So:

- `ci.yml` — `cancel-in-progress: true`, unconditional. It is the feedback half, on `main` as
  much as on a PR branch. This REPLACES `${{ github.ref != 'refs/heads/main' }}` (2026-09-04).
- `release.yml` — `group: release-${{ pull_request && github.ref || github.run_id }}`,
  `cancel-in-progress: ${{ pull_request }}`: every tag push and every dispatch is alone in its
  group, so it is never queued behind a sibling and therefore never evictable. It previously
  declared NO `concurrency:` at all — which behaves correctly today by default, but states no
  property and survives no edit. The `pull_request` arm is unreachable in this repo and is
  kept verbatim anyway, so the shape stays the family's rather than a local re-derivation.

**Why the 2026-09-04 evidence no longer decides it.** That evidence was real and is not being
denied: `194e237`, a BACKLOG.md-only commit, cancelled the run carrying `06c6c96`, a real test
fix. What changed is both sides of the scale. A cancelled run now loses far less — after the
fast/slow matrix split and the full-smoke decoupling the suite reports at ~1-3 min and the
fast legs at ~6, against a 113-minute time-to-oracle before. And never-cancel turned out to
have a measured cost of its own: consecutive pushes queue behind each other's 22 qemu legs —
run `33970393353` sat `pending` until `33966318977` was cancelled by hand (2026-09-05).

**KNOWN RESIDUAL — recorded, not papered over.** `concurrency` is resolved at RUN level,
before the `changes` gatekeeper can see the diff. So a docs-only push still cancels a code
run, and because it then skips the heavy matrix, the run that replaces it carries LESS signal.
That is the one place the family rule's premise — "the newer run reproduces the feedback" —
is false here, and it is exactly the 2026-09-04 case. Recovery is `gh run rerun <id>`.

**The fix that would remove the residual, and why it is NOT taken.** Workflow-level
`paths-ignore`: a docs-only push then creates no run, so there is nothing to cancel. It is
rejected on this repo's own doctrine, not on the weak objection recorded on 2026-09-05 ("main's
head would have no CI result" — weak, because a docs push does not change the code). The real
objection is the failure mode: `paths-ignore` is a DECLARED path list, and a wrong entry means
a CODE push creates no run at all, silently. `changes` is the derived, fail-open equivalent
(`code=true` on any error, in two independent layers) and defaults to RUNNING the matrix.
Trading a fail-open classifier for a fail-silent list is the wrong direction, and
`dep-closure-derived-not-declared` / `ci-job-is-to-tell-the-truth` both say so.

**What would re-open this:** observing the residual bite — a docs-only push killing a code
run's matrix signal in practice. The answer then is not `paths-ignore` but a derived group
(the classification would have to be available at run level, which today it is not), or
accepting the manual re-run as the cost.

No open claim: SETTLED 2026-09-12 (cancellation follows the family rule).

## `lexicalCodeMask` phantom-comment defect: FIXED (phase 5b, task 1, fix round 1, 2026-09-12)

`libexec/scc-merge.cjs`'s `lexicalCodeMask` — the merger's own lexer, deciding which bytes
are a real, renameable binding vs. a string/template/regex/comment body — had the SAME
defect shape phase 5 fixed in `windows-path-ratchet`'s tokenizer: its `/*` branch was checked
UNCONDITIONALLY, before the regex-literal branch, so a regex literal misjudged as division
(`regexAllowed(prevTok)` false — e.g. immediately after `)`/`]`/most identifiers) whose body
contains `/` immediately followed by `*` opened a phantom block comment that ran to the next
real `*/` or EOF, masking real code as non-code. Three call sites, unchanged by the fix:
`libexec/scc-merge.cjs:663`, `:695`, `:754` (originally `:623`/`:655`/`:714` before this
fix's own comment block shifted every later line down by 40).

**Confirmed LIVE before the fix** (`/opt/pkg/bin/node --test test/build-gates/lexical-code-mask.test.cjs`,
2026-09-12): `lexicalCodeMask('fn() /[/*]/.test(x);\nvar realName = 1;\n')` masked the
`realName` identifier as 0 (non-code), not 1. In the merger this was worse than a blind test:
a colliding name inside the masked region would be renamed with no error, which can emit a
corrupt merged bundle.

**FIXED**: the same EOF-backoff `test/windows-path-ratchet.test.cjs`'s `stripComments()`
applies at its own `/*` branch — when no closing `*/` is found before EOF, back off and treat
the single `/` as ordinary punctuation instead of committing to a comment (every source this
masks is syntactically valid JS, so a genuine unterminated block comment cannot occur —
reaching EOF unclosed is proof the `/*` was inside a misjudged regex literal, not a real
comment). `MERGER_VERSION` bumped `12` -> `13` (a cache entry from before this fix must be
recomputed, on principle — see the comment at that constant for why the corpus-invariance
proof below does not make the bump optional). `test/scc-merge.test.cjs` re-run: 37/37 pass.
`test/quaude-fuse-merge-apply.test.cjs` SKIPS on this box for want of a tjs binary (named
here, not glossed) — that gap is covered by the tjs-engine CI legs this phase's acceptance 6
requires, not by anything run locally for this fix.

**RESIDUAL, not closed by this fix** (same shape as `windows-path-ratchet`'s own admitted
one): if a REAL, unrelated `*/` exists LATER in the same source, the phantom still pairs
with THAT instead of backing off at EOF, and the EOF-backoff alone cannot tell the
difference. `windows-path-ratchet` closes the equivalent gap with a second guard
(`windows-path-ratchet-regex-division-ambiguity`); `lexical-code-mask-phantom-comment`
(below) plays that role here, and is not gated on finding a well-formed regex-literal close
— it flags any `/` lexicalCodeMask reads as ordinary code that is followed by a raw `/*`
before the next real closing `/`/newline/EOF, matching `windows-path-ratchet`'s own
`onAmbiguousSlash` hook (which does the same, for the same false-negative reason).

**The corpus-invariance proof (the load-bearing check for this fix):** `lexicalCodeMask`
was run over every one of the pinned claude-code 2.1.251 carve's 1,839 real module sources
(`~/.cache/clode/2.1.251/graph.json`) TWICE — once against the pre-fix function (recovered
via `git show`), once against the post-fix one — and the resulting `Uint8Array` masks were
compared byte-for-byte. Result: **1,839/1,839 identical, 0 differing.** This is expected
(the earlier "zero of 1,839 trigger this shape" measurement predicted it) and is the actual
evidence, not an assumption, that the fix changes nothing observable about today's real
bundle while closing the defect for any input that does hit the shape (in the corpus or
not). The `lexical-code-mask-phantom-comment` guard
(`test/build-gates/lexical-code-mask.test.cjs`) makes the "0 across 1,839" half of that a
standing, re-checked-every-run measurement, with a control proving it CAN detect the shape
and `floor: 1839` (today's real module count) so a future upstream bump that shrinks the
corpus is itself visible.

**The repro** (`test/build-gates/lexical-code-mask.test.cjs`) is now a plain, green
regression test — not a `todo` marker — and goes red again if the EOF-backoff is ever
removed or narrowed.

No open claim: FIXED 2026-09-12; test/build-gates/lexical-code-mask.test.cjs holds it.

## `lexicalCodeMask`'s EOF-backoff is O(m·n) on a pathological input — filed, deliberately NOT fixed (2026-09-12, final whole-branch review of phase 5b)

`libexec/scc-merge.cjs:163` — the `/*` branch's EOF-backoff (added by phase 5b task 1's fix
round 1, and correct: it is what closes the phantom-comment defect) scans forward to a real
`*/` and, on failing to find one, treats the `/*` as ordinary code and backs off ONE character.
So every `/*`-looking pair AFTER the file's last real `*/` rescans the whole tail: m such
occurrences cost O(m·n).

**Why it is filed and not fixed.** Zero firings on the real corpus — proven, not assumed: the
masks before and after the fix are byte-identical on the pinned carve, so the backoff never
runs today. Against that, this loop is exactly the one the file's own header records as having
been hand-optimised to `charCodeAt` arithmetic because it once took two minutes under `tjs`,
and this fix wave is test-side and documentation only. Changing the REAL MERGER for no
measurable benefit at the end of a phase is the trade the phase's own doctrine refuses.

**The fix when someone wants it**, so it need not be re-derived: memoise the position of the
last real `*/` (a single `lastIndexOf('*/')`, or a one-time scan recording it) and, once `i`
is past that point, skip the forward scan entirely — every subsequent `/*` is known to be
unterminated. That makes the whole pass linear again and does not change a single verdict.
The covering regression test (`test/build-gates/lexical-code-mask.test.cjs`) already goes red
if the backoff is removed or narrowed, so this refactor has its control waiting for it.

Unmeasured. A pathological-input cost, filed and deliberately not fixed; a crafted input timed under node would
measure it.

## The production-gate sweep's walk→classify→map→ratchet path is proven only by a one-off demonstration — the successor's first item (2026-09-12, final whole-branch review of phase 5b)

`test/guards-population.cjs`'s production sweep is tested in pieces: `ratchetUncontrolledGates`
against synthetic counts, `classifyProductionFile` against synthetic source strings,
`modulesNamedByGuard` against a synthetic guard body. What is NOT a standing test is the whole
path end to end — walk the tree, classify each file, map the controls, run the ratchet — on a
tree that actually contains an offender. That was proven ONCE, by hand, during task 5 (the
synthetic-offender demonstration, which is also what found the hoisted-regex blind spot in
`PRODUCTION_VERDICT_EXTRA`), and a demonstration that ran once is not a regression test. The
same hole, in the same words, that phase 5 closed for the guards it migrated.

**What it needs:** parameterise `discoverProductionFiles(root)` and
`sweepProductionGates({ root })` — both hard-code `REPO` today — so a `fs.mkdtemp` fixture can
plant a realistic un-controlled gate (a hoisted-const regex plus a `throw new Error(`) in a
temp `libexec/`, run the sweep against THAT root, and assert the ratchet reports it ABOVE
baseline. No write into the real `libexec/` ever happens, and the demonstration becomes
permanent. Do it before writing the fifth control, not after: it is the mechanism that says
whether the fifth one was counted.

Unmeasured. The sweep path proven only by a one-off; not re-run.


## The daily drift job cannot see the thing that is actually broken (2026-09-12)

**What prompted this (user):** "If we bump the drift pin does that maybe make us forget we are
completely unable to carve recent Claude Code?" The answer was yes, and worse than the question
assumed — so the near half was fixed the same day and the far half is filed here.

**Fixed 2026-09-12, so it is not what this entry is asking for:**
- The Remote Control gate anchor was re-pinned for upstream's 2.1.270 shape, where every reason
  is wrapped by a local `(e)=>({reason:e,orgPolicyDenied:!1})` helper. **The regex was the small
  half; the injected VALUE was the load-bearing half.** The consumers are now
  `(await gate())?.reason ?? null` and `if(C.orgPolicyDenied)…{message:C.reason}`, so the old
  bare-string gate-off would have been truthy with an undefined `.reason` — the notice vanishes
  and Remote Control reads as AVAILABLE. A regex-only re-pin would have turned the job green
  while shipping exactly the silent no-op the anchor exists to prevent. Proven both ways against
  the real 2.1.270 darwin-arm64 bundle and the pinned 2.1.251.
- `upstream-drift.yml`'s `boots` job said "does a quaude built from the newest bundle still
  BOOT?" — but `build-leg` installs `@anthropic-ai/claude-code@$(cat UPSTREAM_PIN)`, so since
  2026-09-01 it has been booting the PIN. The comment was corrected rather than the behaviour,
  for the reason in the next paragraph.
- Every green drift run now prints what it does NOT prove (`scripts/lib/carve-gap-note.mjs`,
  pinned by `test/carve-gap-note.test.cjs`), and `UPSTREAM_PIN` carries the measured evidence
  per version instead of a one-line assertion.

**STILL OPEN — the engine-backed carve probe.** Nothing in CI asks "can `clode build` carve
newer than the pin yet?", and that is the question whose answer decides when the umbrella's
"absorb 2.1.257 as the first test of the rejiggered build system" can begin. It cannot simply
be the `boots` leg pointed at `next`: that leg would be red from birth, which
`upstream-drift-check.mjs`'s own header already rejects as the reason `--strict` is not the
check there.

**The shape it wants, from the Haiku probe in the same workflow** ("Green means 'nothing we
could do about Haiku today', NOT 'Haiku is fine'… Red means an action just became possible"):

- attempt a real carve+merge of `next` using an engine — the `boots` leg already builds one and
  publishes it, so a `needs: boots` job can consume the artifact rather than pay for a second
  engine build;
- assert the KNOWN-BLOCKED state: green when it still fails **at the recorded site for the
  recorded reason** (the SCC merge, QuickJS "invalid property name");
- red on EITHER change — it started working (absorb now) or it fails somewhere new (fresh
  breakage). Distinguish "the build step ran and failed" from "the job never reached the build
  step", or infra flake will read as "still blocked" and the day it starts working will pass
  unnoticed — the same green-that-hides shape this whole entry is about.

**Why it was filed rather than built:** the wiring cannot be proven locally (no engine on the dev
box; `engine=unknown` in every suite stamp here), and shipping an unverifiable CI job that
reports a comforting green is precisely the defect being fixed. It wants a runner to develop
against, which makes it its own piece of work rather than a tail on this one.

Unmeasured. The drift job's blind spot; its latest run was not read.


## PHASE 3 DECIDED — the surface, the vocabulary, and what is out (user, 2026-09-12)

Spec: `docs/superpowers/specs/2026-09-12-phase3-one-entry-point-design.md` (gitignored by
project convention, so the DECISIONS live here). Phase order is now
**1 → 2 → 2.5 → 5 → 5b → 3 → 4 → 6**, and this is phase 3.

No open claim: a decision record (phase 3); its parts are the entries below.

### The surface

    clode build [quaude | naude]          [--target P] [--out PATH]
    clode fetch [claude | node]           [--target P]
    clode read-anthropic-tea-leaves
    clode --version | --help

    node scripts/stage0.mjs bootstrap     [--target P] [--out PATH]   # checkout only

`--target` means ONE thing in every line. `--naude` and `--self` are gone. Two classes, and
every positional is drawn from exactly one: **products** (what clode builds) and
**ingredients** (what clode fetches).

Measured: `node scripts/stage0.mjs --help` renders 18 CLODE_* names, the surface the man-page entry below compares
against (2026-11-18). No other claim in this decision was re-run.

### The vocabulary, and why each word

- **`ingredient`** replaces the invented `provider`. NOT coined here:
  `mavericks-shipyard/INGREDIENTS.md` already means exactly this class — "everything baked
  into what shipyard ships … the things its scripts fetch on a consumer's behalf", one pin
  and one bump story per row. The two repos now share a word instead of each keeping a
  private one. The ingredients are `claude` (what quaude is built from) and `node` (the
  pinned runtime naude additionally embeds).
- **`blobulate`** replaces `fuse`, for BOTH products, and the reason is measured rather than
  aesthetic: **`fuse` is Node SEA's word for a sentinel MARKER, not an operation.**
  `scripts/build-naude.mjs:471` calls
  `postject.inject(bin, 'NODE_SEA_BLOB', blob, { sentinelFuse: 'NODE_SEA_FUSE_fce680…' })`.
  We promoted a flag's name to the name of the whole step, which is why it never explained
  itself to anyone. The two products share no mechanism — postject INJECTS naude's blob,
  quaude's is APPENDED as a canonical-LE trailer — so the general word has to cover both,
  and what they genuinely share is that each produces a payload blob. It also greps clean,
  which no English candidate does. Mechanism words stay true where used: inject/blob on the
  naude path, append/trailer on the quaude path.
- **`read-anthropic-tea-leaves`** replaces `watch` (and beat the vaguer `check`, which the
  user rejected: "way vague"). The command greps a changelog for phrases like "requires the
  native binary" and infers Anthropic's direction of travel — warn-only, never
  authoritative, never downloads the ~240MB binary. `check` implies a yes/no answer from a
  source of truth; this name states the actual epistemic status, and being a sentence among
  terse verbs is a feature: it differs in kind.

File renames: `libexec/clode-fuse.cjs` → `clode-build.cjs` **plus an extracted
`libexec/clode-blobulate.cjs`** (user, 2026-09-12: the orchestrator keeps `build`, and the
step comes out into its own module, so the coined word names a module whose whole job it is
rather than surviving only in prose), `libexec/quaude-fuse.js` → `quaude-blobulate.js` (its
header is the canonical definition of the coined word), `.github/actions/cross-fuse/` →
`cross-blobulate/`, four tests + one Dockerfile follow.

**Where the seam is, measured:** `clode-fuse.cjs` is 2,068 lines doing at least five jobs —
the dep-closure gate family (`:104-584`), target smoke/attest/sign (`:642-875`), argv parsing
(`:901-961`), manifest/engine resolution (`:962-1055`), and `clodeBuild` (`:1056-2060`, ~1,000
lines). Blobulate = `materializeFusedPayload` (`:73`) plus the part of `clodeBuild` that
attaches a payload to an engine image (the quaude worker spawn, the naude postject path).
RECORDED AND NOT SCHEDULED: the dep-closure family is ~480 cohesive lines with four exported
entry points phase 5b just built controls for, so `clode-dep-closure.cjs` would be a clean
module with a tested surface — not needed for this phase, noted so nobody re-derives it.

**What the rename breaks:** 55 files reference `clode-fuse` by name, 41 reference
`quaude-fuse`, and two of those references do not behave like text. (1)
`test/build-gates/dep-closure-gates.test.cjs` requires its production module by a LITERAL
relative path because phase 5b's sweep derives "controlled" from that literal — rename
without updating it and the gate silently becomes UNCONTROLLED, raising
`UNCONTROLLED_GATE_BASELINE` and going red for a reason that reads like a regression. (2)
`quaude-fuse.js` has NO module resolver (its `require` is a loud stub; siblings load via
`loadLibexecCjs`), so its rename and any new sibling must keep that loading contract.

No open claim: the vocabulary decision and its reasons.

### Bootstrap is not a product

`clode-main.cjs` already said so: "`--self` fuses the BUILDER, not a Claude Code target … it
is release bootstrap (CI legs, cross-fuse guests) rather than a user invocation", and it was
dropped from the help for that reason. Every call site is the checkout's Node clode
(`cross-fuse/action.yml:43`, `build-leg:935`, `build-leg:1008`, `release.yml:232`), and full
cross builds are the checkout's clode plus a foreign-arch target engine template — never
clode-builds-clode. So bootstrap is a verb on the CHECKOUT entry point only, the shipped
binary's table does not carry it, and a shipped clode asked to bootstrap refuses with a
reason. If phase 6's differential ever wants a builder built BY a builder, that is the line
to revisit.

No open claim: a decision (bootstrap is not a product).

### Policy

- **Hard break.** Old spellings stop working the day the new ones land; the same commit
  updates every in-repo caller. No aliases, no deprecation period — a translation layer
  between two vocabularies is a fact stored in two places, the argument that killed the
  fuse/build mapping.
- **A removed spelling gets a generic usage message**, not a mapping to the new form. The
  user's reasoning: with a tight enough vocabulary there are not enough choices to merit
  more. Three verbs and four positionals is tight enough.
- **Surface as DATA**: `libexec/cli-surface.cjs` holds one literal; help, dispatch and a
  surface test all read it. Today's 213-line if-chain over `args[0]` with inline flag
  sniffing is how `--target` acquired a second meaning without anyone deciding it should.

No open claim: a policy decision (hard break, one table).

### Env vars

All 51 `CLODE_*` names read by shipped code get a verdict. **Absorbed** when the value
changes WHAT GETS BUILT (target, product, output path, which ingredient); **env-only** when
it changes how the build is OBSERVED or PLUMBED (test seams, CI wiring, cache/state roots);
**dead** when its only caller is a test. Absorbed names land in the table, so there is one
input surface rather than two. The rest ship with their verdict recorded.

No open claim: a decision (every CLODE_* name gets a verdict); the counts are re-measured in the env-var entry below.

### MEASURED 2026-09-12, and it settles the built-binary rule

    cold engine build (scripts/build-tjs.cjs)        60s
    warm self-build, engine cached                   14s  -> 27.7MB builder, smoke passed
    suite WITH an engine present      1955 tests / 1920 pass / 0 fail /  34 skipped
    suite with NO engine              1955 tests / 1577 pass / 0 fail / 377 skipped

The fast path the umbrella demanded already existed and simply was not being used; 14s
amortised across 1955 tests is noise, so the suite can build the product once per run and
exec it, with every exception named. The 343-test swing is its own finding: **a dev box
without an engine hides a fifth of the suite, and nothing said so.**

No open claim: MEASURED 2026-09-12 (60 s cold engine, 14 s warm self-build).

### Scope

IN: the rename (first, no behaviour change), the CLI break, the env classification, the
entry-point move (`bin/clode` → `scripts/stage0.mjs`; `bin/` holds a built binary or
nothing) with tests driving the built product, and one target building both products (the
oracle becomes a product, artifact names carry the bundle version).

OUT, each its own piece: the naude/quaude parity audit, and release as a declared step list
(which wanted to reuse whatever this CLI became, and now can).

No open claim: the phase's scope.


## The unpinned-provider pattern has a MECHANISM now: two resolvers, one pinned (2026-09-13)

Found while triaging a red that a phase-3a implementer reported as "pre-existing and
unrelated". It is unrelated to that task — and it is ours, so it got measured rather than
relayed.

**The measurements, all on this box today:**

    UPSTREAM_PIN                          2.1.251
    ~/.local/share/clode/providers/current (a pointer FILE, not a symlink)   2.1.252
    ~/.local/bin/claude -> versions/2.1.270   the operator's native daily driver

    test/shim-surface.test.cjs, CLODE_PROVIDER_BIN=<pinned 2.1.251>   3/3 PASS
    test/shim-surface.test.cjs, CLODE_PROVIDER_BIN=<2.1.252>          PASS
    test/shim-surface.test.cjs, no override                            FAIL
    test/shim-surface.test.cjs, CLODE_PROVIDER_BIN=~/.local/bin/claude FAIL, identically

So a bare run stages neither the pin nor `current`: it stages **the Claude Code the operator
is running today**, and the confirming experiment above pins that to 2.1.270.

**The mechanism, which the earlier entry ("Three gates have now scanned an UNPINNED provider
— the condition needs a mechanism") said was missing. There are TWO resolvers and only one
is pin-capped:**

- `test/provider-resolve.cjs`'s `providers()` — CORRECT. Its own comment says it: "THE
  PINNED VERSION, EXACTLY. Not 'the newest at or below the pin'." Order is
  `CLODE_PROVIDER_BIN` → `CLODE_CLAUDE_BIN` → `<store>/<pin>/claude`. No `current`, no
  newest-fallback. This is where the interim mitigation was applied.
- `test/oracle-models.cjs:108`'s `resolveProviderBin()` — NOT pin-capped. It takes
  `CLODE_PROVIDER_BIN` if set and otherwise delegates to PRODUCTION's resolver,
  `libexec/clode-resolve.cjs`'s `resolveClaudeBin()`, whose documented order (`:93`) is
  `CLODE_CLAUDE_BIN > CLODE_VERSION_DIR > provider current` plus the native install. It never
  calls `pinnedVersion()`. Every gate that stages through `stageProviderCli()` — shim-surface
  among them — inherits that.

Production resolving "the claude to run" from the operator's machine is CORRECT for
production. Borrowing that resolver for a GATE is what makes the gate answer a question about
the wrong artifact. The fix is one line of intent: `resolveProviderBin` should prefer the pin
exactly, the way `provider-resolve.cjs` already does, and say why it cannot when it cannot.

**Why this keeps costing rounds:** it presents as a code regression. The red says the golden
Bun-surface map drifted, which reads as "our shim is wrong", when the true statement is "you
measured a different bundle than the one this repo pins". Two agents have now reported it as
pre-existing-and-unrelated rather than as a defect, which is accurate about blame and wrong
about ownership.

Unmeasured. The mechanism (two resolvers, one pinned) was not re-audited for a third resolver.

## Unreviewed golden drift at 2.1.270: `Bun.Image`, `Bun.unsafe` (2026-09-13)

A free by-product of the triage above, and the first look at 2.1.270's shim surface:
`layer1_bun_props_missing` gains exactly two entries against the golden map —
**`Bun.Image`** and **`Bun.unsafe`** — reproduced twice (bare run, and explicitly against
`~/.local/bin/claude`).

Same class as the `Bun.zstdDecompress`/`Bun.zstdDecompressSync` pair already filed above, and
the same rule applies: **do not add either to `golden.json` or stub it in `bun-shim.cjs`
without doing the reachability work first.** Nothing here says whether clode's tested traffic
reaches them; it says upstream now references them. `Bun.unsafe` in particular is a namespace
(`Bun.unsafe.arrayBufferToString` and friends upstream), so "one property" may be a family.

Note the pin is deliberately at 2.1.251 and `clode build` cannot carve 2.1.257+ at all, so
this is not a to-do for today — it is inventory for whoever absorbs the newer bundle, taken
while the evidence was free.

Measured: test/shim-surface.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve passes; golden.json
carries Bun.Image with a "REVIEWED 2026-09-26" note, and the bun-shim provides Bun.unsafe (`typeof Bun.unsafe` is
"object" under node). CORRECTED: neither is unreviewed drift any more; Bun.Image is a reviewed, standing divergence
(no image processing under quaude) (2026-11-18).


## The production-gate classifier reads COMMENTS as code shape (2026-09-13)

Found in phase 3a: `libexec/cli-surface.cjs` — a pure data module with no filesystem access and
no verdict of any kind — was classified as a gate-shaped production file and pushed the
uncontrolled count from 30 to 31.

**Why, measured to the line.** `classifyProductionFile()` (`test/guards-population.cjs:646-649`)
runs its regexes over RAW source. The verdict half's only hit in that file is `.includes('` at
line 11 — inside a comment quoting the old dispatch it replaced, `args.slice(1).includes('--naude')`
— and it becomes `false` as soon as full-line `//` comments are stripped. The refuse half is a
real `throw new Error(` at line 121, in `surfaceFor()`'s unknown-kind guard, which is argument
validation rather than a build gate refusing an artifact.

**What was done, and why it is not the fix.** A measured `PRODUCTION_GATE_EXCLUSIONS` entry with
a reason. That IS the sanctioned response — phase 5's tuning rule says false positives are the
safe side, "a false positive costs one migration or one recorded exclusion with a reason", and
the sweep's own failure message offers an exclusion as one of two remedies. Verified load-bearing
rather than cosmetic: removing the entry gives "31 … ABOVE the recorded baseline of 30", restoring
it gives 30, and `UNCONTROLLED_GATE_BASELINE` was never touched.

**Why it still wants fixing.** This is a false-positive GENERATOR whose only outlet erodes the
ratchet one exclusion at a time, and nothing pins the SIZE of `PRODUCTION_GATE_EXCLUSIONS` — the
only assertion on it is that each `because` is non-empty (`test/guards-population.test.cjs:429`).
So the sweep's headline number degrades quietly as exclusions accumulate, each individually
justified. The fix is the comment-stripper the same file already owns for other rules: strip
full-line `//` comments before classifying, then re-measure and drop whichever exclusions stop
being needed.

Same defect class as two others this project has now hit: the phase-5b `no-fuse` gate matching
the word inside its OWN header, and `test/merge-step.test.cjs` (phase 2) asserting against text
that matched inside its own file's header comment. A scanner that cannot tell code from prose
about code will keep finding itself.

Unmeasured. The production-gate classifier reading comments; not re-run against cli-surface.cjs.


## The env-var population is 65, not 51 — and it is not ONE population (measured 2026-09-13)

Phase 3b inherits "51 `CLODE_*` names are read by shipped code, 0 documented, against 4 flags"
from the 2026-08-25 entry, and the phase-3 spec repeats it. **Re-measured before designing
anything on top of it, and both halves of that sentence have moved.**

**What a single-pass index over `libexec/`, `scripts/` and `test/` actually finds** (matching
real environment READS — `env.X`, `process.env.X`, `env['X']` — not every `CLODE_*` token,
which would also sweep in esbuild defines like `__CLODE_BUNDLE_VERSION__`):

    65   names read as env by SHIPPED code      (the "51" is stale by 14)
    29   more read as env only under test/
    55   of the 65 are read by exactly ONE shipped file
    141  distinct CLODE_* tokens overall, if you count build-time defines too

And the "0 documented" half is already false as of phase 3a: nine names are now declared in
`libexec/cli-surface.cjs` and rendered into `--help`.

**The structural finding, which matters more than the count: these are at least four
populations, and one of them is not phase 3b's business at all.**

    20  scripts/build-tjs.cjs      ENGINE-BUILD KNOBS — CLODE_TJS_* plus CLODE_COSMOCC
    11  libexec/clode-build.cjs    build inputs proper
     7  libexec/clode-paths.cjs    store/path plumbing
     4  libexec/clode-watch.cjs    the tea-leaves reader
     4  libexec/clode-update.cjs   ingredient fetch
     3  libexec/bun-shim.cjs       applet resolution
     3  libexec/node-shim/loader.cjs  shim diagnostics

- **Engine-build knobs (~20)** — `CLODE_TJS_STATIC`, `_WASM`, `_FFI`, `_MIMALLOC`,
  `_MACOS_SDK`, `_CROSS_FILE`, `CLODE_COSMOCC`… all read by `scripts/build-tjs.cjs` alone.
  The umbrella gives the engine build to **phase 4** (cmake owns that graph). Absorbing these
  into `clode build`'s flag surface would be actively wrong: `clode build` requires no
  compiler and no cmake, and these names exist for the build that does. They want cmake
  options or a recipe file, not CLI flags.
- **Build inputs proper (~11)** — `CLODE_TARGET_TEMPLATE`, `CLODE_ENGINE_RECIPE`,
  `CLODE_MAIN_BUNDLE`, `CLODE_RELEASE_BASE`, `CLODE_TEMPLATES_*`, `CLODE_ALLOW_FOREIGN_CARVE`.
  These change WHAT GETS BUILT and are the real candidates for the spec's "absorbed" verdict.
- **Store/path plumbing (~7)** — `CLODE_STATE_ROOT`, `CLODE_PROVIDERS`, `CLODE_NODES`,
  `CLODE_CACHE`, `CLODE_DEPS`, `CLODE_LIBEXEC`. These relocate state roots so tests and CI can
  run hermetically; they change how the build is PLUMBED, not what it produces. Env-only by
  the spec's own test, and making them flags would be a regression — a test harness cannot
  pass a flag through three layers of spawn as easily as it can set an environment.
- **Diagnostics (~6)** — `CLODE_SHIM_PROBE`, `_TRACE`, `_DEBUG`, `_HANDLE_DUMP`, `CLODE_PROBE`,
  `CLODE_RG_DEBUG`. Env-only; nobody wants `--shim-handle-dump` in `--help`.

**So phase 3b's env work is smaller than it looks and differently shaped:** roughly eleven
genuine absorption candidates, about twenty names that belong to phase 4's cmake conversation,
and the rest env-only with a written reason. The spec's instruction to "classify all 51" should
become "classify all 65, and route the engine cluster to phase 4 rather than the CLI."

**Method, so the next person can redo it rather than trust it:** one Node pass walking the
three trees, matching the env-read shapes above, inverting the index name→files. Counting raw
`CLODE_*` tokens instead gives 141 and is the wrong number — it includes build-time defines
that are not environment variables at all.

Unmeasured. 65 names measured 2026-09-13; not re-counted (test/env-verdicts.cjs is the inventory).


## THREE PHASE-3B DECISIONS (user, 2026-09-13)

### 1. The ~20 engine-build knobs go to phase 4 as cmake options, NOT to the CLI

`CLODE_TJS_STATIC`, `_WASM`, `_FFI`, `_MIMALLOC`, `_MACOS_SDK`, `_MACOS_MIN`, `_CROSS_FILE`,
`_REGEN`, `_SMOKE`, `CLODE_COSMOCC` and the rest of that cluster are read by
`scripts/build-tjs.cjs` and nothing else. They are options to a COMPILE, and the umbrella's
invariant is that `clode build` requires no compiler and no cmake — so they belong to the
program that does. Absorbing them into `clode build`'s flag surface would put twenty compile
options on a command that cannot compile: the same axis conflation phase 3a spent six tasks
removing, arriving from the other end. Phase 4 moves the engine build to cmake, where they
become typed options with defaults and a cache rather than undocumented env vars.

Consequence: phase 3b's env work is ~11 genuine absorption candidates, not 51 and not 65.

No open claim: a decision (engine-build knobs become cmake options in phase 4).

### 2. "The oracle is a product, not a fixture" is RETIRED — the oracle is an INGREDIENT

The umbrella clause was written before phase 3a's vocabulary existed. **The oracle is
`claude`** — upstream's own behaviour is what we are matching — and phase 3a already made it
first-class as `clode fetch claude`, an ingredient. There is no third product to build.
`test/oracle-models.cjs`'s `stageCli()` stays a test fixture (17 test files consume it), and
the clause is retired with that as its written reason rather than silently ignored.

**The user's correction that settles it, worth keeping verbatim in substance:** naude "is not
more of an oracle than claude itself. Less of one, strictly speaking, since Claude's behavior
is what we're trying to match." naude is the MIDDLE TERM in a three-way differential, not an
authority.

No open claim: a decision (the oracle is an ingredient).

### 3. naude stays on EVERY platform we have it — and my narrowing was wrong

I proposed cutting naude to one platform, arguing the differential's value is per-LAYER (one
platform where both products run is enough to isolate engine-vs-shim) so additional naude
platforms add only packaging coverage. **The user overruled it with a better argument:** given
how much PLATFORM-DEPENDENT behaviour this project keeps finding, naude's carrying cost is in
the noise next to the carrying cost of the build system being rehabilitated.

That is right and my premise was wrong. I assumed divergences are layer-shaped; this
repository's own record says they are platform-shaped — the haiku tjs write deadlock, NetBSD's
64-bit `time_t` utimes truncation, Tiger/PPC's kqueue deadlock, the darwin-x64 floor walk, and
a Windows-only path-separator failure found the same day this was decided. If divergences are
per-platform, then "engine or shim?" is a per-platform question, and only a naude ON that
platform can answer it.

**The mechanism, already confirmed in this file (see the layer diagram above):** `bun-shim` is
shared by both products, `node-shim` exists only under quaude, and `scripts/build-naude.mjs`
bakes the bun-shim from the SAME staged location quaude reads — deliberately, "never one
reached back for from the repo". So the two products differ in exactly one layer by
construction, on every platform that carries both.

**Measured while deciding, and recorded because it cuts the other way:** of 116 `naude`
mentions in this file, most are maintenance (an unbuilt bundle, a broken `--cli` path, and one
entry reading "quaude … fixed, proven, and green. naude was not, and nothing noticed"). The
clearest isolation credited to the differential is the shim `FileHandle.chmod` gap. The
instrument's demonstrated yield is thinner than its architecture promises — which is an
argument for USING it more deliberately, not for having less of it.

No open claim: a decision (naude stays on every platform).


## PHASE 3B SPECCED (2026-09-13)

Spec: `docs/superpowers/specs/2026-09-13-phase3b-env-and-products-design.md` (gitignored by
project convention, so the decisions live here). Phase order:
**1 → 2 → 2.5 → 5 → 5b → 3a → 3b → 4 → 6.**

**Scope, with the measurements that shaped it:**

- **The env absorption pool is EIGHT decisions, not fifty-one.** `libexec/clode-build.cjs`
  reads eleven env names and they are the entire candidate set; three of the eleven
  (`CLODE_TJS`, `CLODE_VERBOSE`, `CLODE_TARGET_TEMPLATE`) are already declared in the table
  from phase 3a. The remaining eight are `CLODE_ENGINE_RECIPE`, `CLODE_MAIN_BUNDLE`,
  `CLODE_RELEASE_BASE`, `CLODE_TEMPLATES_BASEURL`, `CLODE_TEMPLATES_BLOB`,
  `CLODE_TEMPLATES_MANIFEST`, `CLODE_TJS_PIN`, `CLODE_ALLOW_FOREIGN_CARVE`. Every other name
  among the 65 gets a recorded verdict without ceremony.
- **The plumbing cluster is env-only BY NECESSITY.** `clode-paths.cjs`'s seven
  (`CLODE_STATE_ROOT`, `CLODE_CACHE`, `CLODE_DEPS`, `CLODE_PROVIDERS`, `CLODE_NODES`,
  `CLODE_TRACE_LOG`, `CLODE_WATCH_DIR`) relocate state roots so the suite and CI run
  hermetically. A flag cannot replace them: the harness sets them once and they must survive
  three layers of spawn into a worker that parses its own argv. Recorded so nobody "finishes
  the job" later by mistake.
- **The built-binary loop is deliberately naive, and the sequencing reason is the point:** no
  content key, no staleness hash, because phase 4 owns derived keys and hand-rolling a second
  cache key here is exactly the "keys are never hand-written" violation phase 2 already caught
  in `MERGER_VERSION`. One build per run at the measured 14s, with prebuilt injection kept so
  CI and the slowest box need not pay it.
- **"One target builds both products" is largely ALREADY TRUE** — measured, not assumed:
  `clode build` takes the product as a positional (`clode-build.cjs:896`); both share argv,
  staging, the dep-closure gates and reporting; both attach through the same `blobulate()`
  since 3a; they diverge only where the mechanisms genuinely differ (postject injection vs a
  canonical-LE trailer). What remains is ONE item: the local default output name does not
  carry the upstream bundle version, so two builds from different bundles are
  indistinguishable on disk, while PUBLISHED assets already carry it via
  `canonical-name.cjs`'s `assetName`.

**Three inherited claims did not survive re-measurement**, which is the phase's own lesson
recorded for the next one: the env population was 51 and is 65; the "fast path to a built
builder" the umbrella said phase 3 REQUIRED already existed at 14s warm; and one-target-both-
products was mostly done. Only the first is a number — the other two are premises, and
premises are what a plan silently inherits.

**Open, deliberately:** whether the built-binary rule holds in the same form on the slowest
supported box — to be answered with a measurement there, not an opinion.

Unmeasured. Specced; its one open question (the built-binary rule on the slowest box) needs the Tiger PPC VM.

## CLODE_ALLOW_FOREIGN_CARVE CLOSED: env-only, deliberately awkward, no flag (2026-09-13)

Phase 3b task 2 decided the one entry the spec above left open twice. `CLODE_ALLOW_FOREIGN_CARVE`
stays `absorbed` (it genuinely changes whether a build proceeds with a given input, upheld on
review) but is declared on the `build` verb's `env` table in `libexec/cli-surface.cjs:173-187`
as `CLODE_ALLOW_FOREIGN_CARVE=1` — documented so `--help` (the only documentation inside a
shipped binary) does not hide that it exists, but deliberately NOT given a discoverable
`--allow-foreign-carve` flag.

**Why no flag:** it disables the carve-vs-target-platform guard, i.e. the check standing
between a build and the filed P1 above ("a quaude built from a foreign-carved provider LIES
about its platform") until phase 4 keys the provider store by platform+arch. A discoverable
flag would invite reaching for it as "the fix" when a build refuses a mismatched provider,
instead of the actually-correct move (`clode fetch claude` for the right platform, or point
`CLODE_CLAUDE_BIN` at one) — reintroducing, as a documented shortcut, exactly the failure mode
the guard exists to prevent.

**Why not deleted (making the guard unconditional):** no test exercises the escape hatch today,
but the guard's own error message (`libexec/clode-build.cjs:1713-1718`) already tells an
operator to set it "if you are deliberately testing this" — a legitimate, narrow use
(reproducing the P1, or exercising cross-platform build paths without re-fetching a matching
provider each run). Deleting it would also require rewriting that message.

Not declared on `bootstrap`: the guard is gated `!naude && !self`, so a `bootstrap` build never
reaches it (`libexec/clode-build.cjs:1706-1707`).

No open claim: CLOSED 2026-09-13 (env-only, no flag).


## ★ PATTERN: five instruments, one mistake — a loose match where an exact one was meant (2026-09-13)

Not a defect report. A **class**, found five times in two phases, each time in a DIFFERENT
instrument, each time by a reviewer rather than by the instrument itself. Writing it down
because the sixth instance is cheaper to prevent than to find.

    1. `FUSE_WORD_RE` caught only trailing-position compounds, because `\b` is not a camelCase
       boundary — in `fusedBuilder` the needed boundary sits between `d` and `B`, both word
       characters. It missed `materializeFusedPayload`, `fuseSrc`, `scanFuseReportWiring` —
       the very identifiers the task had just renamed. (phase 3a task 2, two fix rounds)
    2. The `no-fuse` gate matched the retired word inside its OWN header comment, so the file
       that forbids the word tripped over explaining itself. (phase 3a task 2)
    3. `classifyProductionFile()` runs its regexes over RAW source, so a COMMENT quoting
       `.includes('--naude')` made a pure data module read as a build gate. Twice: once for
       `cli-surface.cjs`, once for `clode-main.cjs`. (filed above, 2026-09-13)
    4. `guards-population.cjs` compared a POSIX literal against `path.relative()` output,
       which is backslash-separated on Windows — so a recorded exclusion silently stopped
       matching and the ratchet fired correctly for the wrong reason, on Windows only.
       (CI run 34762646884; fixed in `dd9aee5`)
    5. The absorbed-verdict gate used `help.includes(name)`, and `CLODE_TJS` is a substring of
       `CLODE_TJS_PIN` — so deleting BOTH `CLODE_TJS` entries left the gate green. A gate ruled
       in specifically to stop a name's absence going unnoticed could not notice that absence.
       (phase 3b task 2)

Phase 2's `merge-step.test.cjs` — asserting against text that matched inside its own header
comment — is the same class, and predates all of these.

**What they share, and it is not "regexes are hard":** every one is a scanner comparing a
STRING against a CORPUS that contains strings shaped like it. The failure is always the same
shape — the match succeeds somewhere it was not meant to, or fails somewhere it was — and the
symptom is always a green that means nothing.

**The rules that would have caught all five, in the order they are cheap:**

1. **Compare identities, not text.** Collect the set of things you mean (entry names, file
   paths, declared members) and test membership. #5's fix is exactly this and it is three lines.
2. **Exclude the instrument from its own corpus**, or strip comments before classifying. #2 and
   #3 are both "the scanner read its own explanation".
3. **Normalise the axis you did not choose.** Paths are POSIX, case is explicit, separators are
   decided once at the boundary — #4 is what happens when that is left to the OS.
4. **Prove the match FAILS on a near-miss, not just that it succeeds on a hit.** Every one of
   these passed its own positive test. The disproof — delete the thing and watch the gate go
   red — is what found #5, and a control that only proves the positive direction is half a
   control (see the `checkControl` per-detector gap, filed separately).

**Still latent, found while fixing #5 and left alone deliberately:** `test/e2e-man.test.cjs`
lines 38, 42, 46, 50, 70 and 82 are bare/unanchored matches of the same shape. None has a
superstring sibling among today's absorbed names, so there is no live hole — but that is luck,
not design, and the next absorbed name could supply the sibling. A sweep wants doing; it is not
urgent, and it should fix the shape rather than the six lines.

Unmeasured. A pattern across instruments; the e2e-man sweep it asks for (six bare matches) was not done.

## `NATIVE_ONLY` now holds a transient entry in a list that documents itself as structural

`test/doctor-cli-parity.test.cjs:85` (was :55) reads:

```js
const NATIVE_ONLY = ['Organization policy'];
const QUAUDE_ONLY = ['Invoked'];   // quaude names its VFS entry; native has no analogue
```

`QUAUDE_ONLY`'s comment states the contract both lists are under: a label
belongs here when **one side has no analogue at all** — a structural fact about
the two products that stays true across upstream bumps. `Invoked` qualifies:
quaude names its VFS entry and native has nothing to name.

`Organization policy` does not qualify, and phase 3b task 3 proved it doesn't
with the discriminating measurement: the string appears 10x in native 2.1.270
and **zero times in both 2.1.251 and 2.1.252**. So it is not a label quaude
cannot emit — it is a label the PINNED bundle does not contain yet. The entry
is version skew wearing a structural entry's clothes.

**Why that matters, concretely:** the day `UPSTREAM_PIN` advances past the
version that introduced the label, quaude starts emitting it too, the entry
becomes dead, and the gate at `:142` (`!Q.has(k) && !NATIVE_ONLY.includes(k)`)
keeps excusing it forever. If quaude later REGRESSES and stops emitting
`Organization policy` — exactly the divergence this file exists to catch — the
gate stays green. An allowlist entry in a fidelity comparison that outlives its
reason is how a fidelity gate goes quiet without anyone deciding it should.

**The wrong fix** is a new `NATIVE_ONLY` entry per upstream bump. That converts
a structural list into an unbounded skew ledger and guarantees the failure
above, once per label.

**The right fix** is a version-skew gate on the file: the comparison already
knows the pin, so a label present in native and absent from quaude should be
checked against the pinned bundle's own text before it is excused. Present in
the pinned bundle and missing from quaude's output = a real divergence, red.
Absent from the pinned bundle = skew, excused **with the pin recorded**, so the
excuse expires when the pin moves rather than when someone remembers. That
makes the entry self-retiring and keeps `NATIVE_ONLY` meaning what its own
comment says it means.

Filed rather than fixed because it is a change to how the fidelity gate decides,
not to phase 3b's subject. It belongs with whatever next touches
`doctor-cli-parity.test.cjs`, and the measurement above is the evidence a future
implementer needs so they don't have to re-derive it.

**The excuse has expired (2026-09-26):** UPSTREAM_PIN moved to 2.1.283, past 2.1.270, so the
pinned bundle is no longer the reason quaude could lack the label. Not re-driven in the pin move
(the file is live-render gated and spawns the real bundle's `doctor`): re-run it at the pin, and
retire the entry if quaude emits the label.

Measured: `grep -o "Organization policy"` over the pinned 2.1.283 darwin-arm64 graph.json: 6 hits; NATIVE_ONLY at
test/doctor-cli-parity.test.cjs:85 still lists it. The pin has passed the version that introduced the label, the day
this entry predicted; whether `quaude doctor` now emits it was not run (live-render gated) (2026-11-18).

## THE BUILT TARGET DOCUMENTS NO ENV VAR IT READS (found 2026-09-13, phase-3b fix wave)

`CLODE_TTY_MOUSE` and `CLODE_TTY_FOCUS` are **end-user opt-ins** — the only way
to get terminal mouse tracking or focus reporting back in a running quaude,
which suppresses both by default because the event flood starves keystrokes on
slow hardware. `libexec/node-shim/modules/tty.cjs` says so in its own words
("Opt back in per capability: `CLODE_TTY_MOUSE=1` / `CLODE_TTY_FOCUS=1`").

**That sentence is in a source comment.** A user holding a shipped quaude has no
way to reach it: the built target's `--help` is upstream Claude Code's text, and
`clode --help` is the builder's surface, which correctly never mentions these
because no clode verb reads them. They are recorded `env-only` in
`test/env-verdicts.cjs` with that reasoning spelled out — the verdict is right
and the documentation gap is real and separate.

**The shape of the gap, not just the instance:** clode's CLI surface
(`libexec/cli-surface.cjs`) is a real declared table with a gate behind it, and
the built target has no equivalent at all. Every name in the "target runtime"
group further up this file has the same problem. A fix means deciding where a
quaude documents its own knobs — not adding two entries to clode's table, which
would document them in the wrong binary.

Filed rather than fixed: it is a new surface for the built product, which is
larger than an env-inventory fix wave.

Measured: `<quaude> --help` with a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned
mock) names no CLODE_* variable, and libexec/node-shim/modules/tty.cjs:80 still documents CLODE_TTY_MOUSE /
CLODE_TTY_FOCUS only in a comment (2026-11-18).

## `man/clode.1`'s ENVIRONMENT section trails `--help` by 13 names

Phase 3b absorbed 17 `CLODE_*` names into the CLI surface, so
`libexec/cli-surface.cjs` now declares 18 (the 17 plus `CLODE_CACHE`) and all 18
render in `--help`. `man/clode.1`'s ENVIRONMENT section documents 5 of them. CORRECTED (observability
Task 2, 2026-11-18): it documents 11 of the 18, so it trails `--help` by 7 (CLODE_TEMPLATES_MANIFEST,
CLODE_TEMPLATES_BASEURL, CLODE_TEMPLATES_BLOB, CLODE_RELEASE_BASE, CLODE_TJS_PIN, CLODE_ENGINE_RECIPE,
CLODE_ALLOW_FOREIGN_CARVE), not 13; it also documents 5 names the surface does not declare (CLODE_PROVIDERS,
CLODE_RELEASES_URL, CLODE_WATCH_INTERVAL, CLODE_WATCH_DIR, CLODE_LIBEXEC). man/clode.1 is unchanged since bdd89f2.

This is incompleteness, not a lie — every name the man page *does* document is
accurate, and `--help` is the authority inside a shipped binary. But the man
page is the second hand-maintained copy of the surface, and
`test/e2e-man.test.cjs:53-62`'s own comment already says it "lied the moment the
spellings changed". Phase 3b tied exactly one claim between the two copies: the
`build --out` default, ratcheted in both directions by the test at
`test/e2e-man.test.cjs`'s `man's build --out default matches cli-surface.cjs's
rendered default`. Nothing binds the env list.

**The shape of the fix, when someone takes it:** the same derivation the `--out`
ratchet uses. `cli-surface.cjs` already holds every declared name and its doc
sentence as data (`env: [{name, doc}]`), so the ENVIRONMENT section can be
checked against it — or generated from it — rather than transcribed a third
time. A gate that requires every declared `absorbed` name to appear in
`man/clode.1` is the cheap version and would go red today, correctly, thirteen
times.

**Sequencing:** this belongs with the sweep already filed under "five
instruments, one mistake" for `test/e2e-man.test.cjs`'s six remaining
bare/unanchored matches (lines 38, 42, 46, 50, 70, 82). Both are the same file,
both are about the man page's relationship to the surface table, and doing them
together means reading that file's matching rules once instead of twice.

Measured: the CLODE_* names in libexec/cli-surface.cjs (18) against the tokens in man/clode.1's ENVIRONMENT section
(16): 11 shared, 7 missing, 5 extra (the correction above) (2026-11-18).

## Closure condition 7 has no mechanism, and phase 3b moved the number without anything noticing

The umbrella's condition 7 reads: *"Every skip is understood, and as many as
possible are not skips any more … and the count is recorded so a later rise is
visible."* The first half has been honoured. The second half has no
implementation: the count lives in the prose of the inventory entry above (33 at
the time), and nothing in the suite asserts it.

Phase 3b moved it. `test/doctor-cli-parity.test.cjs` went from running by default
to gated behind `CLODE_LIVE_RENDER`, on a measurement worth keeping — a logging
shim ahead of `/usr/bin/security` caught native `claude doctor` making six
Keychain calls, including an interactive `security -i` and a
`delete-generic-password` of its own `Claude Code-doctor-probe` item. It *writes*
to the login keychain. Gating it was right, and the three tests pass 3/3 under the
opt-in, so this is deferral rather than deleted coverage.

The point is not that the rise was wrong. It is that **the rise was invisible**: 31
-> 34 was noticed only because a controller happened to diff two suite summaries by
hand. A phase can gate a whole file for an excellent reason and the umbrella's own
closure condition cannot tell.

This was already proposed and never built. See the earlier entry's item 3: *"A CI
assertion on the skip COUNT (or better, the skip SET), so coverage silently…"* —
and **the set is the right shape, not the count**. A count ratchet says a number
moved; a set ratchet says *which test stopped running*, which is the thing anyone
actually needs in order to act. It also survives the common case of one skip being
fixed while another appears, which a count cannot see at all.

Shape of the fix: `test/run.mjs` already aggregates the TAP summary, so it can
collect skip names too. Record the set as data, assert against it, and require a
change to it to be an edit with a reason — the same both-direction ratchet shape
the `--out` man gate uses. A skip disappearing should be as loud as one appearing:
a test that stopped skipping because it started being ABSENT is exactly the defect
the 84 -> 33 inventory found in `inspect.test.cjs`.

Sequencing: this belongs before the umbrella is closed, since it is one of the
seven conditions. It does not block phase 4.

Unmeasured. Closure condition 7 (every skip understood) has no mechanism; not re-counted.

## ★ Phase 4 designed — the engine build splits four ways (2026-09-14)

Full spec: `docs/superpowers/specs/2026-09-14-phase4-declared-edges-design.md`
(gitignored, so this entry is the durable copy of what was expensive to establish).

The umbrella said "cmake owns the build graph; something small owns provisioning
and verification, and that something must run WITHOUT Node — i.e. quaude itself
or shell." Neither named candidate wins alone. The work splits by CAPABILITY:

| job | owner |
|---|---|
| build graph; bytecode regen as OUTPUT/DEPENDS; host-vs-target tjsc | cmake |
| fetch + verify, archive extract, sha256 | cmake |
| pinned clone + the 16 patch files | git |
| the 52 source fixups; artifact naming | tjs |
| hermeticity verification of the built binary | a tiny C program |

**Three eliminations, each closing a door someone will re-open.**

1. **Shell is dead, on Windows** (user's constraint). Windows shell means Git
   Bash, which means POSIX tools silently reinterpreting Windows paths — and we
   already own that scar: host-provision.cjs's tar KAT documents Git Bash tar
   reading `C:\…\x.tar` as a remote `host:path` and dying "Cannot connect to C:".

2. **One tiny C binary for everything is dead, on TLS.** Provisioning fetches
   (the cosmocc zip is a sha-pinned 441MB). clode-net.cjs:7-9 records that
   dropping curl/wget is an explicit goal and downloads use the engine's built-in
   fetch — a TLS stack. A C provisioner would have to re-solve it: bundle a
   library (not tiny), link three system ones (not one implementation), or shell
   out (see #1). It does not have to. MEASURED on cmake 4.3.3, 2026-09-14:
   `file(DOWNLOAD https://…)` → status 0, `file(SHA256)`, `ARCHIVE_CREATE`/
   `ARCHIVE_EXTRACT` round-trip, `cmake -E sha256sum` agrees. So
   `file(DOWNLOAD … EXPECTED_HASH …)` is fetch-and-verify as ONE primitive and
   the binary needs no network at all.

3. **Converting the 52 fixups to patch files is dead, because it is a
   DOWNGRADE.** They are imperative on purpose: idempotent (`if already applied,
   return`), self-validating with a domain-specific error (`CMakeLists.txt
   changed under the pin — re-derive`), and deliberately position-independent
   (append at EOF, not context-anchored). A `git apply` patch is worse at all
   three and fails with `hunk #1 failed`. The 16 real patches stay patches; the
   52 fixups stay code — and move to tjs, which is what actually retires Node.

**The bring-up cost of moving fixups Node -> tjs is ZERO, and the reason is that
weird platforms never had Node.** Measured over tjs-legs.mjs: 44 legs, 17
cross-file, 21 guest-platform, 17 `verify:'none'`/`no-exec:true`. netbsd-m68k is
`os:'ubuntu-latest'` + cross toolchain, "built-not-run … the arch gate (file(1))
is the proof" — that box never runs anything. Where a weird box DOES execute it
runs the PRODUCT: netbsd-sparc "cross-blobulates the bootstrap builder ON THE X64
RUNNER … then runs clode-on-sparc". So build-tjs.cjs has always run on
ubuntu/macOS/Windows, where we publish clode as hard publishers. The prerequisite
gets SMALLER: one static binary we already ship, not a full Node install.

**The verifier is the biggest coverage win in the phase, not a cleanup.**
`checkHermeticDeps` (build-tjs.cjs:3705) skips on cross-builds ("the host's own
otool/ldd cannot meaningfully inspect a foreign-arch/foreign-OS binary"), on
Windows, and on static links. Cross-building is how most of the fleet is made, so
for ~17 legs the ENTIRE hermeticity proof today is `file(1)` — "yes, that is an
m68k NetBSD ELF". Nothing checks what it links: a gate that cannot fail. But the
dependency list is a TABLE IN THE FILE — ELF `DT_NEEDED`, Mach-O `LC_LOAD_DYLIB`,
the PE import directory — readable regardless of which machine the file targets.
~150 lines per format, no network, no shell, no TLS, built by cmake on the spot
and NEVER SHIPPED (no new release artifact, no version skew). That converts ~17
legs from "right architecture" to "right architecture AND links nothing it
shouldn't", and it is the one gate phase 5 could not reach.

**Recommended split (controller's, not yet ruled on by the user):** 4a = the
build checks its inputs (provider store key × platform × arch, plus the
incapable-engine refusal — both are §7, both independent, and 4a's live bug is a
linux carve sitting at this Mac's pinned provider path RIGHT NOW, so fixing it
first makes every later measurement honest). 4b = the verifier, which proves the
"C built by cmake on every host" pattern on Windows and cross-builds BEFORE 4c
bets 3,799 lines on cmake. 4c = the cmake/tjs migration + ccache.

**Open question, SETTLED (phase 4c1, 2026-09-17):** build-tjs WAS ESM and
imported seven builtins (fs, path, os, crypto, child_process, url, module) —
all seven exist in libexec/node-shim/modules/, but loader.cjs is CommonJS-
oriented and does NOT intercept an ESM entry at all (`loader.cjs:481` guards its
transpile with `!isEntry`). The answer was to convert, not to teach the loader
ESM: `scripts/build-tjs.cjs`.

No open claim: the phase-4 design; its acceptances are recorded as met in the SHIPPED entries.

## ★ Phase 4 SEQUENCED 4b → 4c → 4a, and 4b is planned (user, 2026-09-17)

Plan: `docs/superpowers/plans/2026-09-17-phase4b-hermeticity-verifier.md`
(gitignored, so this entry is the durable copy of the decisions and the
measurements behind them).

**The ruling.** The 2026-09-14 design offered 4a → 4b → 4c and recorded it as
un-ruled. Re-measured first, and **4a's stated urgency had evaporated**: the
design said "a linux carve [is] sitting at this Mac's pinned provider path
RIGHT NOW, so fixing it first makes every later measurement honest." `2.1.251`
is now a correct `Mach-O arm64`. The defect is still real and structural but
sits at five OLDER versions — `2.1.207 .210 .211 .215 .243` are x86-64 Linux
ELF on an arm64 Mac — none of which any measurement runs against. So the
argument for 4a-first no longer holds, and the order is **4b → 4c → 4a**:

- **4b first** because it de-risks 4c. 4c bets 3,799 lines on "cmake builds our
  C correctly on every host including Windows and cross-builds"; 4b tests that
  exact pattern on ~450 lines of self-contained C first.
- **4b is also the only part that ADDS coverage** rather than reshaping what
  exists, and it is the one gate phase 5 could not reach.
- **4a last** because it is now a structural cleanup with no live contamination.

**The gap is 19 legs, not the design's "~17".** Every release leg with a
`cross-file` or a Windows host, minus the 8 `static` ones whose skip is correct
by construction; 15 of the 19 publish. Reproduce with `legsFor('release')`.
Named in `test/depscan-legs.test.cjs`'s `WAS_BLIND` so a regression is legible.

**§12 Q4 SETTLED — fat Mach-O reports PER SLICE.** darwin ships a 4-way
universal (`DARWIN_SLICES`), so a merged list — `otool -L`'s default — lets one
hermetic slice mask a non-hermetic one, which is the same gate-that-cannot-fail
shape the phase exists to remove.

**§12 Q1 SETTLED BY MEASUREMENT — the orchestration converts to CJS.** Probed
against the pinned tjs under `libexec/node-shim/loader.cjs`:

    .mjs ENTRY, `import fs from 'node:fs'`  -> SyntaxError
    same file require()d (non-entry)        -> works, builtins resolve
    non-entry file using import.meta.url    -> SyntaxError: import.meta only
                                               valid in module code

The transpile is guarded `if (!isEntry && esmDetect(src))` at `loader.cjs:481`,
so an entry is ALWAYS evaluated as CJS, and the loader's own header says it is
"NOT a general ESM implementation". Teaching it ESM means entry interception
PLUS an `import.meta` implementation. Conversion is far cheaper: of 20
`import.meta` hits in `build-tjs.cjs` only **2 are executable** (`:73`, `:75`) —
the other 18 are inside the C-fixup string literals and comments that teach
*txiki* about `import.meta` for the product. Both executable ones are
boilerplate that DISAPPEARS in CJS (`createRequire(import.meta.url)` -> built-in
`require`; `fileURLToPath(new URL('..', import.meta.url))` -> `__dirname`). No
top-level await — CORRECTED 2026-09-17, this was WRONG: `await` at `:272` is
inside `provisionCosmocc`, but its ONE caller awaits it at TOP LEVEL inside
`if (cosmoTarget)`, which CJS cannot express. The fix cost four lines, not a
re-indent: everything from the cosmo block to EOF now runs inside an async
arrow whose body is deliberately left at its original column, so the ~550 build-
phase lines keep their blame and the column-0 `function` anchors the source-text
gates slice by still line up. The two
sibling `.mjs` imports are 43 and 106 lines of plain `export function`.
Ripple to fix in the same commit: `test/engine-api-floor.test.cjs:109` pins the
exact import spelling, and `.github/actions/build-leg/action.yml:600,994` run
`node scripts/engine-api-floor.cjs --emit-check`.

**A DEFECT FOUND WHILE PLANNING, and it is the most important thing here.** The
denylist asks `dep === root || dep.startsWith(root + '/')` against
`PKG_MANAGER_ROOTS` — i.e. it assumes every dependency is an ABSOLUTE PATH.
True for Mach-O (`LC_LOAD_DYLIB` records an install path) and **never for ELF**,
where `DT_NEEDED` is a bare SONAME with no prefix in it at all. `ldd` only
appeared to solve this by RESOLVING the SONAME through the build host's own
loader — a fact about that machine, not about the file, and exactly the
coupling being removed. Ported naively, the new gate would have been green on
every ELF leg for the wrong reason: a NEW gate that cannot fail, introduced by
the phase whose purpose is removing one. The fix is to read `DT_RPATH`/
`DT_RUNPATH` (and Mach-O `LC_RPATH`) and deny on the search path, which is a
property of the artifact and true on every machine — a STRONGER check than the
one it replaces. It gets its own task rather than a line in another.

**PROVEN before the plan was written, so the premise is a dated fact.** A ~40-
line prototype ELF reader compiled on arm64 Darwin, run against real
cross-built engines in `~/.cache/clode/templates`:

| input | file(1) | prototype |
|---|---|---|
| `tjs-netbsd-sparc` | ELF 32-bit **MSB** SPARC, dynamic | `elf32be machine=2`, 5 deps: `libpthread.so.1 libkvm.so.6 libm.so.0 libgcc_s.so.1 libc.so.12` |
| `tjs-linux-s390x` | ELF 64-bit **MSB** S/390, static | `elf64be machine=22`, `deps=0` |
| `tjs-linux-arm64` | ELF 64-bit LSB aarch64, static | `elf64le machine=183`, `deps=0` |

`netbsd-sparc` is a published, dynamically-linked leg that links **five
libraries nothing has ever verified** — they turn out to be clean, but nothing
knew that until this ran, which is the point.

**And the tool being replaced fails silently.** On that same SPARC binary,
`otool -L` prints "is not an object file" and **exits 0**. The existing
`try { runOut(...) } catch` cannot see that; only the later `deps.length === 0`
guard catches it, and only by accident of ordering. One more instrument that
reported a non-answer as an answer — the class already filed under "five
instruments, one mistake".

No open claim: a sequencing decision (4b, 4c, 4a); 4b and 4c shipped below.

## ★ Phase 4b SHIPPED — the hermeticity check stops skipping on 19 of 42 legs (2026-09-17)

`tools/depscan/depscan.c` reads the dynamic-dependency table out of a binary REGARDLESS of
which machine that binary targets — ELF `DT_NEEDED`/`DT_RUNPATH`, Mach-O
`LC_LOAD_DYLIB`/`LC_RPATH` per fat slice, the PE import directory. cmake builds it
host-native during the engine build; it is never shipped, so there is no release artifact
and no version skew. `scripts/build-tjs.cjs`'s `checkHermeticDeps` uses it instead of
`otool -L`/`ldd`; `scripts/depscan-verdict.cjs` holds the pure decision logic so
`test/guard.cjs`'s `scan()` can be fed a known-bad input.

**Build-side skips went 3 -> 1.** The survivor is static-by-construction, which is a
property of the ARTIFACT rather than of the host looking at it. The other two — cross-built
and Windows — were never verdicts; they were the absence of one, on 19 of 42 release legs
(15 `publish: true`), whose entire proof was `file(1)` saying "yes, that is an m68k NetBSD
ELF". `test/depscan-legs.test.cjs` ratchets that: 8 static, 19 named formerly-blind.

**Measured on real cross-built engines, from an arm64 Mac** (the point of the whole thing):

| engine | depscan |
|---|---|
| `tjs-netbsd-sparc` — 32-bit **BE** SPARC | 5 deps |
| `tjs-macos-ppc` — 32-bit **BE** PowerPC | 1 dep |
| `tjs-windows-amd64` — PE32+ | 10 DLLs |
| `tjs-linux-s390x` — 64-bit **BE** | static, `deps=0` |
| a cosmo APE built from the cached toolchain | `pe64`, 4 DLLs |

`otool -L` on that SPARC binary prints "is not an object file" **and exits 0** — one more
instrument reporting a non-answer as an answer.

No open claim: SHIPPED 2026-09-17; what it left is the OPEN entry below.

### Four defects found by FUZZING or by running the thing, not by reading it

Each was invisible in review and each is the same class this phase exists to delete —
a gate that reports OK without having checked.

1. **Overflow → reported HERMETIC.** `DT_NEEDED = 0xffffffffffffff00` wraps to a small
   in-bounds offset; depscan printed `dep=` (empty name) and exited 0. An empty name does
   not start with `/`, so the denylist skipped it and the binary read as clean.
2. **A dependency name could FORGE the output protocol.** A name containing a newline
   emitted a fake `deps=1` terminator mid-stream, splitting one real dependency into a
   benign group and pushing the real `/opt/pkg` dep into another.
3. **A static engine read as BROKEN.** `examined` counted DEPENDENCIES, and a static binary
   has zero by construction — the STRONGEST hermeticity result there is. Wiring the guard
   into CI would have reddened all 8 musl legs.
4. **A fat Mach-O whose SECOND slice is corrupt printed slice 0's complete group, then
   exited 4.** That stdout parses CLEAN — one slice, zero findings — so the missing slice's
   `/opt/pkg` dependency vanished. Only the caller's exit-code check stood between that and
   a false hermetic verdict, on darwin, the one published 4-way universal. Found by the
   whole-branch review, which no task-scoped review could have caught: Task 6 examined the
   analogous ELF `run=` case and ruled it safe *because "no `deps=`/`format=` line is
   fabricated"* — which is exactly what the fat loop did. Both facts true; nobody owned both.
   Fixed at the emitter AND at the parser: `parseDepscan` was reading `slices=N` off the
   format line and discarding it; it now requires `slices.length === N`.

No open claim: four defects found and fixed.

### The ELF class is NARROWER than what it replaced, deliberately — write it down

On native ELF legs the old check resolved SONAMEs through the host loader, so it could flag
a dependency that RESOLVED into a package-manager prefix with no RPATH baked in. depscan
cannot: `DT_NEEDED` is a bare SONAME, so all ELF detection now rests on
`DT_RPATH`/`DT_RUNPATH`. That is the right call — host resolution is a fact about the build
host, not the artifact — and it is a large net gain, but it IS a narrowed class on ~10
native legs. It also works today only because cmake bakes the build-tree RPATH by default
and the shipped engine is the build-tree binary; a future `-DCMAKE_SKIP_BUILD_RPATH=ON`
would silently blind the ELF half with no test going red. Recorded in
`hermeticityFindings`' comment.

No open claim: a written-down narrowing (the ELF class), deliberate.

### OPEN — filed, not fixed

- **Cache-hit legs now need a host C compiler.** The new CI oracle step has no `if:`, so a
  `tjs-cache` hit — which previously compiled nothing on the runner — must now cmake-build
  depscan or the leg goes red. Fails loudly, not silently. First-CI-run watch item, along
  with the windows-arm64 generator question (MSVC env exports a cross compiler; the
  `build-depscan-host-native` guard only checks that no cross-FILE is passed, so it cannot
  see an env-supplied one).
- **Static legs still write no CI summary line** — same shape as the failing-leg case fixed
  here, one path over.
- **`WAS_BLIND` is declared, not derived** — deriving it would also catch a future leg
  silently gaining a cross-file.
- **A new source-scan gate in `depscan-legs.test.cjs` has no `control()`**, and evades the
  guards-population ratchet only because it uses `.includes()` rather than a regex. Same
  class as the two files migrated under this phase's own ruling, opposite treatment.
- **Three comment-stripping tokenizers now exist** (`test/strip-comments.cjs`,
  `test/source-scan.cjs`'s `stripLineComments`, and a third copy in
  `test/build-gates/lexical-code-mask.test.cjs` justified by a reason this branch made
  false). No map says which to use when.

Unmeasured. Filed items (cache-hit legs need a host C compiler, ...); a CI run of a tjs-cache-hit leg would measure
the first.

## ★ Phase 4c1 Task 3 SHIPPED — spec §11.1 acceptance met: the engine build runs with Node ABSENT (2026-09-17)

Tasks 1-2 converted the orchestration (`scripts/build-tjs.cjs`) and its three leaves
(`tjs-source-reset.cjs`, `engine-api-floor.cjs`, `build-depscan.cjs`) from ESM to CJS,
because `libexec/node-shim/loader.cjs` cannot host an ESM entry at all (`:481` guards its
transpile with `!isEntry`). Until this task, "it could run without Node" was an argument.
It is now a transcript, gated by `test/build-tjs-no-node.test.cjs`.

**Measured by hand first**, `env -i` with a PATH containing no Node install at all, driving
the ALREADY-BUILT engine at `tjsDir()`'s reported path:

    $ env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$HOME" \
        "$E" run libexec/node-shim/loader.cjs scripts/build-tjs.cjs --source-only
    fixup libuv-hrtime-old-darwin: applied
    ...(31 more fixups)...
    fixup import-meta-require: applied to src/modules.c
    fixup import-meta-deserialize: applied to src/mod_engine.c
    fixup qjs-import-meta-by-identity: applied to deps/quickjs/quickjs.c
    fixup qjsc-msvc-getopt: applied (src/qjsc.c)
    esbuilt 16 plain-JS bundles for the BE regen path
    source tree ready: /Users/schmonz/.cache/clode/tjs-vendor/txiki.js
    $ echo $?
    0

`command -v node` against that same bare PATH returned nothing first — the test asserts
this itself, before asserting anything else, because a run with Node reachable proves
nothing.

**Proven able to fail.** A tiny `.mjs` (`import fs from 'node:fs'`) run the same way through
the same loader produces exactly the SyntaxError that motivated Tasks 1-2:

    SyntaxError: Unexpected identifier 'fs'
        at <anonymous> (<input>:3:10)
        at Function (native)
        at evalModule (libexec/node-shim/loader.cjs:489:18)
        ...
    exit 1

Wired into a throwaway copy of the test (assert `status === 0` against that same probe), it
failed under `node --test` with `1 !== 0` — the gate is not one that can only pass.

**What this does NOT prove.** `build-tjs.cjs` has exactly one surviving top-level `await`
(`const cosmoccBin = await provisionCosmocc()`), reached only `if (cosmoTarget)`. `cosmoTarget`
is false on this leg and every non-cosmo leg, so `--source-only` here never executes that
async continuation under the shim. Only a `CLODE_TJS_TARGET=cosmo` run would exercise it, and
that pulls a 441MB pinned download — out of scope for this gate. The test's header comment
carries this caveat so the proof cannot be misread as covering more than it does.

**Full suite:** 2089 tests / 2053 pass / 0 fail / 35 skip / 1 todo (baseline 2088/2052/0/35
plus this one new passing test; unchanged otherwise — this phase changes no behaviour).

**Scope check against the acceptance list:** `grep -c 'import\.meta' scripts/build-tjs.cjs`
is 18 (all inside C-fixup string literals/comments, none executable); the four orchestration
files (`build-tjs`, `tjs-source-reset`, `engine-api-floor`, `build-depscan`) are all `.cjs`;
`test/depscan-build.cjs` has no ESM bridge left. Linux and Windows legs proving the same
thing is deferred to CI exercising it — this task's proof is darwin-only, by hand and by test,
on this box.

Unmeasured. Acceptance met on darwin by hand; "deferred to CI exercising it" on other legs, not checked here.

## ★ Phase 4c-1 SHIPPED — the engine build runs with Node ABSENT (2026-09-17)

Spec §11 acceptance 1, met on darwin and proven by transcript rather than argument:

    $ env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin   ->  node: NOT FOUND
    $ "$ENGINE" run libexec/node-shim/loader.cjs scripts/build-tjs.cjs --source-only
      fixup qjs-import-meta-by-identity: applied to deps/quickjs/quickjs.c
      esbuilt 16 plain-JS bundles for the BE regen path
      source tree ready: ~/.cache/clode/tjs-vendor/txiki.js          exit 0

The thing that reconstructs the engine now runs ON the engine — a Mach-O arm64 binary this
project built. Four files became CJS (`build-tjs`, `tjs-source-reset`, `engine-api-floor`,
`build-depscan`), because `libexec/node-shim/loader.cjs` hosts CommonJS and CANNOT host an ESM
entry at all (`:481` guards its transpile with `!isEntry`; `import.meta` is a hard SyntaxError
even on the transpiled path). Red proof: that same loader, handed an ESM entry, rejects it with
`SyntaxError: Unexpected identifier 'fs'`.

**The true code delta is 12 lines** — ten imports and two `import.meta` uses. The other 18
`import.meta` mentions are PAYLOAD inside C-fixup string literals that teach txiki about
`import.meta` for the built product; a new guard pins the count at 18, their position after the
fixup banner, and per-fixup counts, so an edit cannot silently drop one.

No open claim: SHIPPED 2026-09-17, proven by transcript on darwin.

### Two defects, and both were gates rather than code

**1. CJS forbids top-level `await`, and there was one nobody had found.** `const cosmoccBin =
await provisionCosmocc()` sits inside a top-level `if (cosmoTarget)` — legal ESM, rejected by
CJS. Everything from there to EOF now runs in `(async () => {…})().catch(…)` with
`process.exitCode = 1`; without that catch a rejected continuation would have exited **0**.
The arrow's body is deliberately NOT indented: indenting would rewrite ~550 untouched lines and
break the source-text gates that slice this file on column-0 `function` anchors (real — e.g.
`test/tjs-darwin-poll-fixup.test.cjs:139`).

**2. Moving that boundary killed `--regen-only`, and CI runs it.** `if (regenOnly)` sat ABOVE
the arrow calling four `function` declarations now inside it; function declarations hoist to the
ARROW's scope. `node scripts/build-tjs.cjs --regen-only` died with `ReferenceError:
buildHostTjsc is not defined`, on the path `.github/actions/build-leg/action.yml:594` runs for
the qemu guest-bake legs.
**2,085 green tests said nothing**, because the test "covering" `--regen-only` asserts on SOURCE
TEXT (`assert.match(buildTjsSrc, /buildHostTjsc\(/)`) — which passes on a file where that call is
a guaranteed ReferenceError. Now there is a test that EXECUTES it and asserts `at buildHostTjsc `
appears as a STACK FRAME, which a mis-scoped name cannot produce, plus a `defineGuard` that fails
if any function declared inside the continuation is named above it.

No open claim: two defects, fixed and guarded.

### Three gate-coverage regressions the branch introduced, found only by the whole-branch pass

None was a behavioural defect. All three were things still TRUE but no longer CHECKED.

- **All four converted files fell out of the zero-npm-dependency gate.**
  `test/clode-self-deps.test.cjs` filtered `scripts/` for `.mjs` only, so the rename made them
  unreachable. `require('semver')` in the 3,871-line file 42 legs depend on would have stayed
  green, and the gate's own anti-vacuity check could not notice because it still walked 72 files.
  Fixed, walk 71 -> 80, **zero violations on its first honest run** — plus a by-NAME assertion,
  because a COUNT check would not have caught this.
- **`'use strict'` landed on 1 of 4.** ESM is implicitly strict, CJS is not, so the other three
  were silently loosened. Per-task review could not see it: the leaves shipped before the ruling
  existed, and the next task's review scoped to `build-tjs`.
- **The flagship acceptance ran only on one laptop.** It hand-rolled engine resolution, so it
  ignored `CLODE_TJS` (set at nine places in `ci.yml`) and looked for `tjs` not `tjs.exe` on
  Windows — telling developers there to build an engine they already had. Now resolves via
  `tjsPath()`, with an explicit win32 skip naming the POSIX probe as the reason.

No open claim: three coverage regressions, fixed.

### OPEN — filed, not fixed

- **The cosmo `await` path is never exercised.** `if (cosmoTarget)` is false on every non-cosmo
  leg, so the async continuation is not on the wire. Only `CLODE_TJS_TARGET=cosmo` reaches it,
  and that needs a 441MB pinned download. Named in the test header and here.
- **Linux and Windows unexercised.** The acceptance can now RUN in CI, but runners have no vendor
  checkout, so it will honestly SKIP. Real matrix coverage needs a leg with both an engine and a
  checkout.
- `scripts/engine-recipe.mjs`'s `FILES` names `build-tjs.cjs` but not the three leaves — an edit
  to `tjs-source-reset.cjs`, which decides what "pristine" means before the patch stack applies,
  moves no recipe hash, so the cache can restore an engine built by a different recipe.
- The shim rewrites the entry's text for `import(` and `\p{}` regex flags; only `import.meta` is
  gated. A future fixup payload containing either would be silently corrupted under tjs and
  correct under Node — a Node-vs-tjs divergence with no gate.
- `docs/dev/windows-dev-setup.md` still names the old file (untracked, but a live how-to for the
  one platform this phase admits is unexercised).

Unmeasured. The cosmo `await` path is never exercised; only CLODE_TJS_TARGET=cosmo reaches it, not built here.

## ★ Phase 4c-2 SHIPPED — bytecode regeneration is a build rule (2026-09-19)

Spec §11 acceptances 2 and 3, both met. **The defect that motivated the whole phase-4 effort is
fixed**: patching txiki JS under `src/js/**` had NO EFFECT, because cmake compiled the committed
`src/bundles/c/**` bytecode arrays and nothing regenerated them. A correct `AbortSignal.timeout`
patch plus its C binding built clean and changed nothing, with no failure signal anywhere.

Measured cause: txiki's **Makefile** declares the `.js -> .c` rule once per bundle; its
**CMakeLists does not** (plain sources; `tjsc` is `EXCLUDE_FROM_ALL`). Upstream regenerates
through make and ships the `.c` pre-built. We drive cmake directly and bypassed the only thing
that would have regenerated them.

Demonstrated per-file:

    no-change rebuild      -> 0 tjsc lines
    touch one src/js/**    -> exactly that bundle, then builtins.c
    src/bundles/c/internal/path.c  bcc0b52a…b76 (pristine, and after a no-op rebuild)
                                -> fc5282e3…5f0 (after editing the .js)   CLODE_TJS_REGEN unset

The staleness tripwire is **deleted**, not disabled: `bundleFingerprint`, `bytecodeIsFresh`,
`assertBytecodeFresh` are gone and nothing compares anything. `fingerprintTrailer` survives as a
hash-free provenance stamp only, because `ci-guest-bake.sh` greps for the marker.

No open claim: SHIPPED 2026-09-19.

### The lesson, which cost two review rounds to learn

**Deleting a check is only safe once the thing that makes it unnecessary is itself GUARANTEED.**
"A declarative graph makes staleness inexpressible" is true — *when the rules are present*. Nothing
verified that premise, so a warm pre-4c-2 vendor tree plus `--build-only` would have shipped
PRISTINE UPSTREAM BYTECODE at exit 0: the original defect restored, on one path, with the very
mechanism that used to catch it having just been removed. Closed by `assertBytecodeRulesPresent`,
demonstrated on the real tree with a before/after.

No open claim: a lesson, closed by assertBytecodeRulesPresent.

### TO DETECT A TORN COPY, THE EVIDENCE MUST COME FROM ONE READ OF ONE FILE

The e2e test CoW-copies the shared vendor checkout. `resetCheckoutToPristine` does
`git checkout -- .` + `git clean -fd` before `applyPatches` re-adds patch-created files, so a copy
landing in that window is half-applied. There are **two** torn states, not one:

- **W1** `CMakeLists.txt` references `src/mod_fs_sync.c` while it is absent.
- **W2** `CMakeLists.txt` is *pristine* — every source it lists exists, so a consistency check
  passes — but carries no rules block. **W2 is wider** (reset through 45 fixups, vs W1 closing at
  the first patch) and used to FAIL with a message blaming a reverted fixup call in a tree where
  nothing was reverted.

The first fix for W2 used a **cross-file** marker and failed run 1 of its own three-suite
verification, on a copy with pristine `CMakeLists.txt` and an already-patched `src/qjsc.c`.
`copyCheckout` is not a snapshot: **two files in one copy can come from two different instants**,
so cross-file evidence is worthless for detecting a tear. The shipped guard is file-local —
`fixupTjsCmakeWinStack` writes its marker into the SAME `CMakeLists.txt` on the very next call
after the bytecode fixup, so it cannot appear without the rules block. One read, one string.

Found only by running three full suites. The wrong fix passed twice.

No open claim: a lesson (one read of one file), fixed.

### Three unverified claims corrected by measurement

- A backslash in a cmake `-D` is NOT eaten as escapes on cmake 4.3.3. The real hazard is a
  `DEPENDS` cmake cannot resolve, which errors nowhere and silently drops the rebuild edge. The
  comments record the measured mechanism, not the assumed one. Paths are still normalised to
  forward slashes (defensive; unproven on Windows).
- The `--regen-only` path forms no `-DCLODE_HOST_TJSC` at all, so "fix it there too" was wrong;
  every occurrence is gated instead.
- The e2e cost figure was wrong four times before becoming a measured band (~32s standalone n=3,
  45-80s in-suite n=11).

No open claim: three claims corrected by measurement at the time.

### OPEN — filed, not fixed

- **The declarative graph stops at `src/bundles/js/**`.** Only 2 of 18 bundles go straight from
  `src/js/**` to tjsc; the other 16 pass through esbuild, and that edge is still imperative.
  `--build-only` does not re-esbuild, so on that path editing `src/js/stdlib/uuid.js` still yields
  exit 0 and an unchanged engine — the original defect's shape, for 16/18 bundles. Not reachable
  by any CI leg (guests receive a synced tree). **The acceptance test edits one of the two bundles
  that BYPASS the gap**, which is stated in its header. Declaring the esbuild edge is 4c-3.
- Two emitters share the bundle-pair table but not the tjsc argv; now gated by an equality check,
  but they remain two emitters.
- Regeneration is mtime-driven now; the content-level backstop is gone. On a 1-second-granularity
  filesystem (HFS+, the exercised darwin-x64 floor host) a `.c` and `.js` written in the same
  second could compare as "not newer". Low probability, but "staleness is inexpressible" holds
  only to the extent mtime comparison is sound.
- The acceptance never runs in CI (no warm vendor checkout on runners). `node-shim-timer-unref`
  is the real CI backstop for the same property; the header names it.
- `test/build-tjs-no-node.test.cjs` shares the copy-from-shared-source exposure but is
  structurally immune (its `--source-only` re-patches the copy unconditionally). Residual: a
  `.git/index.lock` carried into the copy, which fails loudly.

Unmeasured. Filed items (the esbuild edge, the torn-copy residual); not re-run.
