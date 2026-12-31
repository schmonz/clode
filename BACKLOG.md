# clode — backlog

What is still open, grouped by area, then by when: **Now** (red, blocking or user-visible), **Next**, **Later**.
Done items are deleted, not marked done: git history is the record (`git log -p -- BACKLOG.md`).
Designs live in `docs/superpowers/specs/`, findings in `docs/superpowers/findings/`.

**Building this repo: `./build.sh`, and [`docs/build.md`](docs/build.md) says what that does.**
That page is GENERATED from `scripts/build/build-graph.cjs` — the one declaration of the build — so it
cannot drift from it; it is also where the honest answer to "does this need node?" lives.

**Every entry says whether its claim was measured** (test/ci/backlog-claims-gate.test.cjs): a column-0
`Measured: <what ran> (YYYY-MM-DD)`, `Unmeasured. <what would measure it>`, or `No open claim: <why kept>`.
A new entry goes under its area and priority, not at the top of the file.

## Index

No open claim: this index is generated from the entries below it; each entry carries its own marker.

- [Security](#security) — 4: 4 later
- [Upstream: pin, carve, extract, drift](#upstream-pin-carve-extract-drift) — 4: 2 next, 2 later
- [Engine: tjs, QuickJS-ng, txiki, patches, cosmo](#engine-tjs-quickjs-ng-txiki-patches-cosmo) — 12: 4 next, 8 later
- [node-shim and bun-shim](#node-shim-and-bun-shim) — 17: 5 next, 12 later
- [Tool fidelity: rg, Grep, Glob, Bash](#tool-fidelity-rg-grep-glob-bash) — 4: 1 next, 3 later
- [Terminal UI](#terminal-ui) — 8: 3 next, 5 later
- [Build: clode build, graph, templates, caches](#build-clode-build-graph-templates-caches) — 29: 4 next, 25 later
- [CI, gates and the test harness](#ci-gates-and-the-test-harness) — 40: 1 now, 15 next, 24 later
- [Platforms](#platforms) — 17: 2 next, 15 later
- [Release and distribution](#release-and-distribution) — 8: 4 next, 4 later

## Security

### Later

#### TLS options: what the honour-or-refuse work (2026-11-23) left open

Engine fetch and fallback WebSockets refuse a client identity. Fetch also refuses a custom CA set different from the default. The npm `ws` route supports separate proxy and origin identities (see the proxy entry). The node-shim HTTPS client can still report ECONNRESET when Node reports ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED. Compare verification diagnostics including Node 24's system CA hint and alternative names. Engine fetch errors lack a Node/Bun code.

Unmeasured. Whether the bundle's per-host CA list ever differs from its default (an MCP server over https with a custom CA would show it); an mTLS turn against a real gateway.

#### posixFsAt and windowsFsAt are absent, so quaude's held-directory file operations fail OPEN on macOS and Windows (2026-11-21)

Accepted absent in KNOWN_BUN_ANT (libexec/inspect-claude-bundle.cjs). Native holds the working root (a directory fd with O_NOFOLLOW on macOS, a handle on Windows) and does every lstat/open/mkdir/rename/link/symlink/unlink relative to it, so a component swapped for a symlink or junction between check and use fails ELOOP/ENOTDIR and is refused. Without the member the backend answers `{unavailable:"no_ffi"}`: on Windows and macOS the operation proceeds BY PATH (reported, not refused: fail open), and the `k3` stale-link cleanup is path-based. Linux is unaffected (/proc/self/fd). A local attacker who can race a link into the tree can make a write or delete land outside it. To close: POSIX, an engine module (`__tjs_fs_at`: openat O_NOFOLLOW|O_DIRECTORY, fstatat, mkdirat, renameat, linkat, symlinkat, readlinkat, unlinkat; raw POSIX since libuv has no *at calls; Tiger has none, so those legs keep the fallback by name) behind `Bun.ant.posixFsAt`; Windows, a HANDLE table over NtCreateFile with RootDirectory, SetFileInformationByHandle renames and FileDispositionInfoEx deletes behind `Bun.ant.windowsFsAt`; each with a differential racing a link swap against native.

Unmeasured. No link-swap race has been driven against native or quaude; that differential is the measurement.

#### quaude creates ~/.claude/.claude.json 0600 only when it creates it; no full-turn row asserts it (2026-11-19)

node-shim's `fs.promises.open` used to drop its mode, so the bundle's atomic writer (open O_WRONLY|O_CREAT|O_EXCL 0o600, writeFile, sync, close, rename) left a new config 0644 where native gives 0600; fixed with every other collapsed open flag (libexec/node-shim/modules/fs.cjs openPath, createExclusive), pinned by that exact sequence under tjs. 0600 holds only for a file this quaude creates: an existing 0644 file stays 0644 under native and quaude alike.

Unmeasured. A canned-mock turn of a freshly built quaude asserting 0600 on creation of the config file (and a turn-level check of the other owner-only files, credentials and history).

#### SECURITY: node-shim's exclusive create was not exclusive: closed, what is left (2026-11-19)

createExclusive (libexec/node-shim/modules/fs.cjs) now makes the file in a private 0700 directory and claims the path with symlink(2) then rename, so no creator wins twice and no owner-only file exists at 0644 (test/shim/node-shim-exclusive-create.test.cjs); Windows uses the engine's O_EXCL (txiki-sync-open-excl.patch, refused by name when absent, no environment fallback; row test/shim/node-shim-fs-exclusive-win32.test.cjs). What is still not node's: on a filesystem refusing symlinks (FAT) the create falls back to check-then-open; O_NOFOLLOW without O_CREAT is an lstat before and an identity check after the open (a link swapped between is opened, and truncated with O_TRUNC, before refusal); O_WRONLY without O_TRUNC on an existing file opens 'r+' and needs read permission; the transient `.clode-create-*` directory and claim link are visible to a directory watcher. Each needs the engine's open to take O_* bits and a mode.

Unmeasured. No row exercises the FAT fallback or the O_NOFOLLOW swap.


## Upstream: pin, carve, extract, drift

### Next

#### Upstream 2.1.339 ships no CLI source: the carve has nothing to extract (2026-12-08)

Upstream's 2.1.339 binaries are compiled ahead of time (its CHANGELOG): the table has ~155 rows, `/$bunfs/root/cli` has contentsLength 0 and no bytecode, so extract-claude-js refuses it ("the reference scan found no /$bunfs/root/... specifier"), correctly. The npm package is no fallback (a ~210 KB wrapper over the per-platform native), and the Agent SDK's `claude` is byte-identical to the native. It also ends the `BUN_OPTIONS=--preload` oracle for any native from 2.1.339 on. Decompiling is no route (only the string pool is readable).

DECIDED (user, 2026-12-08): HOLD the pin at 2.1.337 and make fidelity to it very good; drift past 2.1.337 is not a pin-bump trigger. Still open, a strategic question for the user: what clode does when upstream ships no source at all (stay pinned indefinitely, or find another route). The win32 and musl natives were not checked.

Measured: both natives' module tables with libexec/bun-graph.cjs, the binary's markers, and npm's 2.1.337 and 2.1.339 package metadata (2026-12-08).

#### Anchors exist twice, by hand (2026-08-25)

`libexec/extract-claude-js.cjs` defines the anchors and `libexec/inspect-claude-bundle.cjs` keeps hand-written mirrors "in lockstep"; lockstep by discipline already failed once (`snapshotGeneratorPresent` gated on a substring near the anchor and reported a dead hook healthy for three releases). One definition, two consumers, as a shared module. Only the Remote Control anchor is imported so far.

Measured: `grep -n -i "mirror" libexec/inspect-claude-bundle.cjs`: seven anchors there still say they mirror extract-claude-js.cjs (SNAPSHOT_GEN, AUTOUPDATER_SPAWN, NATIVE_AUTOUPDATER, LEGACY_AUTOUPDATER, MANUAL_UPDATE_DISPATCH, UPDATE_NOTICE_ANCHOR and the update-hint shapes); the Remote Control anchor is now imported, not mirrored (2026-11-18).

### Later

#### CONTINGENCY — what we do if upstream ships `bun build --bytecode` (2026-08-28)

Everything clode does rests on the Bun container holding real JavaScript that `libexec/extract-claude-js.cjs` can lift
out. If upstream embeds JSC bytecode instead, extraction stops being possible (QuickJS cannot load JSC bytecode, and it is
undocumented and unstable). `test/build/bundle-shape.test.cjs` and `scripts/probe/bundle-shape.mjs` are the tripwire and point here.

Plan, in order: (1) find any published artifact still carrying JS (survey 2026-08-28: none. `@anthropic-ai/claude-code` is
a wrapper over a per-platform binary only; `@anthropic-ai/claude-agent-sdk` ships unbundled JS but is a client that spawns
the binary); (2) ask upstream for a JS-bearing "sources" artifact BEFORE the emergency (their `manifest.json` publishes a
source `commit`, so a reproducible tree exists); (3) a frozen last-JS release only as an explicit, dated stopgap. Running
JSC kills the old-platform legs; decompiling bytecode is an unbounded research project. Neither is a plan.

Two things worth having regardless: `manifest.zst.json` describes a zstd channel (63.7 MB vs 206 MB) that
`libexec/clode-update.cjs` does not use (it needs a host zstd decoder plus a fallback to the plain binary), and
`extractFromBunfs.js` in the agent SDK is upstream's own supported `$bunfs` extractor and documents container behaviour.

Unmeasured. Nothing has changed upstream; the daily carve probe and the bundle-shape tripwire would show it the day it does.

#### SCC merger: contextual-keyword positions still unguarded (2026-08-28)

The collision rename in `libexec/scc-merge.cjs` is fixed for `of` (for-of headers) and the member modifiers
(`get`/`set`/`async`/`static` before a member, `async function`), and `assertNoRenamedFixedNames` rejects any two
identifiers sitting side by side. Still unguarded, same class, no live instance in a real graph: `async x => y` and
`async (x) => y` (ambiguous with a call to a function named `async`), and `let`/`static` in the few positions where they
are not reserved. A fixture group with a member that declares each name would show whether the rename corrupts them.

Unmeasured. No fixture group exercises these positions.


## Engine: tjs, QuickJS-ng, txiki, patches, cosmo

### Next

#### Extracting the bundle under tjs takes ~200 s on this Mac, against node's seconds (2026-12-08)

Every `clode build` runs libexec/extract-claude-js.cjs under the engine, so ~200 s is what a user waits through on a fast machine before blobulation starts; on Tiger PPC or a TCG guest it is far longer. The test's 300 s bound sits within one loaded box of failing. The time is flat across engine builds (not 7dc9a3e5). Next: profile on the SLOWEST target first (the Tiger PPC VM) and name where the time goes (zstd decode in JS, the module-table walk, string building) before choosing a lever; the zstd-in-engine work may be most of it. Do not raise the bound to hide it.

Measured: test/shim/node-shim-bundle-extract.test.cjs's tjs leg across full suites p72-p88 on the arm64 dev Mac, 186-218 s when quiet, 254-346 s while another build loaded it (2026-12-08).

#### QuickJS keeps captures across quantifier iterations: `/(?:(a)|(b))*/.exec("ab")` keeps group 1 (2026-11-21)

The spec (RepeatMatcher step 4) clears every capture inside a quantified atom at the start of each iteration; native (JavaScriptCore) and node answer `["ab",null,"b"]`, QuickJS-ng `["ab","a","b"]` (likewise `/((a)|b)*/` on `ab`, `/(?:(a)|b)*/`). libregexp.c emits save_reset once before the loop and only when the minimum is 0. Bundle code reading a group from a repeated alternation can see stale text under quaude. test/runtimes/tjs/engine-regexp-captures.test.cjs leaves these shapes out and says why. To close: emit save_reset at the head of each loop iteration (inside the body, before the atom) as an engine patch, with this entry's corpus as its native oracle.

Measured: the same five-pattern probe inside native 2.1.330 (BUN_OPTIONS=--preload), under node 24.21.0, and under tjs built with and without the u16 patch (2026-11-21).

#### canonical-LE is knowingly incomplete (regexp wall)

Synthetic corpora match across engines byte for byte, but real files (`clode-main.bundle.cjs`, `loader.cjs`) differ from offset 1 because libregexp stores compiled regexps in host byte order; tracked as a ratchet (`test/fixtures/bc-le-baseline.json`, `scripts/probe/bc-le-gate.mjs`). The BE mitigation recompiles regexps at load; its cost was measured at ~0.2% CPU (see the ruling below). Open risk: the code-split path is 1.4k modules and ~41MB of bytecode dense in regex literals cross-built from an LE host onto BE targets (sparc, s390x, ppc), and nothing green sees a BE quaude loading it.

Measured: `grep -c differs test/fixtures/bc-le-baseline.json`: 3 (2026-12-13).

#### MCP-over-WebSocket beyond the direct loopback call (2026-12-27)

The 2026-09-02 connection failure recurred on 2.1.283 on 2026-11-18. The server saw no initialize and quaude reported no such tool. The current H5 test stages 2.1.337 and checks the server's initialize and tools/call plus the marker in the matching tool_result.

Measured: test/fidelity/agentic-mcp-ws.test.cjs passed on darwin-arm64 with tjs and a mock model (2026-12-27). A separate staged MCP tool call over WSS through a loopback HTTPS proxy also passed. Only the origin authenticated the client.

Unmeasured. Drive the same staged tool call through an authenticating proxy and on other hosts.

### Later

#### A streamed request body to a server that answers before reading it fails: Windows "read failed", Linux "Network request failed" (2026-12-14)

On Windows only, fetch(new Request(url, { method: 'POST', body: '{}' })) failed "Network request failed: read failed" (ci run 49426923331, windows suite job 152147378202). Darwin and Linux passed. The body had lost its size in fetch's Request re-wrap, so it went out chunked, written after the headers. The test's server answers at the headers and closes the connection. txiki-fetch-request-body-size.patch keeps the size, so that body now goes with a Content-Length, as node sends it. test/shim/node-shim-fetch-input.test.cjs compares the framing with node's on every OS. A body that really is a stream (a caller's own ReadableStream with duplex: 'half') is still written after the headers. The working explanation is that a server which answers and closes early resets the connection under that body, and Windows reports the reset (WSAECONNRESET) where POSIX first returns the answer already received. That is inferred from the measured row, not confirmed.

Measured on Linux (2026-12-15, ubuntu 26.04 container): a POST whose ReadableStream body sends its first chunk 300 ms late, to a raw server that answers at the headers and closes, gets node's 200 and the engine's "Network request failed", every time, on this engine and on txiki.js v26.6.0; darwin gets 200. lws does not read the answer while the request body is still pending (client-http.c, LRS_ISSUE_HTTP_BODY breaks on POLLIN), so the answer waits unread, the late chunk meets the closed socket, and the reset ends the request. While it waits, the loop spins: each poll reports POLLIN that nothing reads (about 840,000 services in those 300 ms; user+sys CPU about equal to the wall time). txiki-evlib-pollerr-reads.patch reads an answer queued on a reset socket once lws is waiting for it; it cannot here, because lws is not. node reads the answer while it still sends the body.

Unmeasured. The Windows rows of test/shim/node-shim-fetch-input.test.cjs on the next CI run (the inherited-size fix); the streamed-body case on a Windows box; what reading the answer during LRS_ISSUE_HTTP_BODY would take in lws without breaking a server that answers early and still reads the body (a duplex stream).

#### quickjs-ng 0.17 made InternalError uncatchable: a string past 1 GB now ends quaude where node throws (2026-12-14)

quickjs-ng db0fe52 (#1814, arrived with txiki.js v26.11.0) marks every InternalError uncatchable. String concatenation past JS_STRING_LEN_MAX throws InternalError "string too long" (quickjs.c:5274, :39913), so `try { s += huge } catch {}` exits the process; node throws a catchable RangeError "Invalid string length". `'x'.repeat()` past the limit is still a catchable RangeError. Our own patches throw InternalError only where continuing is impossible (zlib-sync's compressor/decompressor init, the regexp-bytecode loader in canonical-le); no JS of ours catches them (git grep, 2026-12-14). Corrupt zlib input is a catchable SyntaxError.

Unmeasured. Whether any upstream bundle path builds a string near 1 GB and relies on catching the failure.

#### fetch connection pooling is off: lws's pool keys on the IP we hand it; bring it back keyed on the name (2026-12-14)

txiki.js v26.11.0 pools fetch connections (LCCSCF_PIPELINE). fixupHttpclientAsyncDns resolves the name itself and hands lws the IP, and lws's pool then matched two names on one IP as one endpoint: platform.claude.com rode the open TLS session to api.anthropic.com (both 160.79.104.10) and got 403, its headers sent to the other host. So the engine's fetch does not pool (one connection per request, as through v26.6.0); test/shim/connect-family-pooled.test.cjs "two names for one address" pins it. Native Bun pools. What pooling would need beyond a name-keyed match: a response with no length, not chunked and not HEAD/204/304 ends only at hangup, and lws closes that connection too late to restart requests queued on it. lws-client-no-body-response.patch completes HEAD/204/304 at their headers (RFC 9112 6.3), the case Claude Code's HEAD /api/hello hit; fixupHttpclientAsyncDns re-dials a queued request whose leader never connected (localhost's ::1 refused). test/shim/connect-family-pooled.test.cjs pins both.

Unmeasured. What pooling saves a quaude turn (native pools; quaude dials per request); whether lws main keys its pool on the name, or completes a bodiless no-length response.

#### string-width 9 does not load under tjs: fixed by the engine's v flag; loader's v-to-u downgrade remains (2026-11-26)

quickjs-ng-regexp-v-flag.patch (2026-12-12) made `v` mode work and deps/claude is on string-width 9.0.0. Still to do: retire libexec/node-shim/loader.cjs `fixVFlagPropertyEscapes`, whose premise (the engine mishandles `\p` under `v`) the patch removes, and drive a quaude turn end to end to see emoji kept whole by 2.1.337's two `\p{RGI_Emoji}` `v` regexes (the `<U+xxxx>` escaper).

Measured: string-width 9.0.0 loads under the loader on the engine with engine/patches/quickjs-ng-regexp-v-flag.patch and gave node's widths for 18 probe strings; test/runtimes/tjs/engine-regexp-v-flag.test.cjs holds it to node (2026-12-12).

#### Under heavy CPU load quaude's startup still holds its loop past axios's 5 s timers; naude's does not (2026-11-24)

The env-read cost (txiki-getenv-global.patch) and QuickJS's quadratic module resolution (quickjs-ng-module-name-index.patch) are fixed. What remains is interpreter cost: at 32 competing `yes` processes quaude's longest synchronous post-boot stretch (4.0-5.6 s) can outlast a 5 s wall-clock budget naude's does not (naude 1.3 s), giving `[Bootstrap] fetch failed: timeout of 5000ms exceeded`. Hot spots left: parsing/compiling the carve's 3,574 modules, libc getenv's linear scan (~18% of a post-boot slice), regexp backtracking. The same starvation was seen 2026-12-13 (suite p143: tools-local's interactive turn missed its 240 s bound at load 54-61; test/lib/tool-driver.cjs now names the host's load in that refusal).

Seen again 2026-12-15 on engine-2611 (ci run 49467588157, node-shim-oracle-darwin: the agentic Bash turn took 76 s where it takes 15 s on this Mac, and its --debug log carried the 5 s bootstrap and 10 s fast-mode timeouts against the test's in-process mock). Not the engine bump: txiki.js v26.6.0 logs the same line under a loaded local suite (suite-wtmain, suite-p151), and requests on this Mac cost the same on both engines: 300 sequential local GETs 0.23-0.36 ms each on both; cold HTTPS to api.anthropic.com/api/hello median 69 ms (v26.6.0) vs 84 ms (v26.11.0); four sequential 70 vs 82 ms; six hosts at once 129 vs 140 ms total; the loop held at most 18 vs 17 ms meanwhile (8 runs each).

Unmeasured. Whether the module-resolution fix removes the timeouts at 32 `yes` (6 runs timed out in neither engine, in a different harness); whether native's Datadog flush is attempted on the same turn; how much of the remaining gap the module and getenv hot spots account for after boot. Profile on the slowest target first.

#### BE regexp-recompile mitigation: leave it (measured 2026-08-26)

On a darwin-arm64 build with the recompile forced, `OP_regexp` recompilation cost ~0.2% of CPU in every workload (boot 2 ms, 15 mock turns ~55 ms, 400 keystrokes ~104 ms) and does not grow with session length (distinct patterns flat at 957-1,278). Derived for Tiger PPC: ~90 ms on a ~40 s boot. If ever optimised, cache the recompiled blob by pattern in `OP_regexp`; unneeded now. Not measured: an actual big-endian run or a real graph.qbc.

No open claim: kept so nobody re-chases or "optimises" a 0.2% cost.

#### tjs_evalBytecode over-consumes its argument (SIGABRT at teardown)

`tjs_evalBytecode` (txiki `src/mod_engine.c`) takes `argv[0]` and passes it to `JS_EvalFunction`, which consumes it while the caller still owns it: a refcount underflow aborts at runtime teardown (exit 134 for a run that succeeded). Related symptom: evalBytecode on a freshly COMPILED large module graph aborts, and a never-evaluated compiled module has no import.meta, while a deserialized one is fine. quaude is unaffected (deserialize path); `libexec/extract-claude-js.cjs:1875` carries a serialize/deserialize workaround costing ~4s per start on the 2.1.245 graph. Fix: `JS_DupValue` the argument in a patch under patches/, then drop the workaround; minimal repro is `tjs.engine.evalBytecode(tjs.engine.compile("globalThis.__D = 42;"))`.

Measured: `tjs run` of `tjs.engine.evalBytecode(tjs.engine.compile(<globalThis.__D = 42;>))` on the tjs engine the suite uses (darwin-arm64): prints D= 42, then exits 134 (SIGABRT) (2026-11-18).

#### Phase 4c-1 leftovers: shim rewriting of `import(` and `\p{}` in build-tjs (2026-09-17)

`build-tjs.cjs` now runs on the engine under node-shim. The shim rewrites the entry's text for `import(` and `\p{}` regex flags but only `import.meta` is gated, so a future C-fixup payload string containing either would be silently corrupted under tjs and correct under Node, with no gate noticing. Closing it: a guard that scans `build-tjs.cjs` payload strings for those two shapes.

Measured: `scripts/engine-recipe.cjs` now lists `tjs-source-reset.cjs`, `engine-api-floor.cjs`, `build-depscan.cjs`, `depscan-verdict.cjs`, so the recipe-hash leftover is closed; the `import(`/`\p{}` gap was not re-checked (2026-12-13).


## node-shim and bun-shim

### Next

#### Open from the 2.1.283 pin move: asset decoding, drift blindness, FetchSession, slow turns (2026-09-26)

The four 2.1.283 breakages (asset-reader reword, woff2 invalid rows, `import.meta.dir`, built-in plugin dev-tree branch) are fixed. `process.resourceUsage`, `os.totalmem/freemem` and `zlib.gzipSync` are real in the shim now. What is still open:

- **upstream-drift cannot see a dead hook.** Its carve job prints the staging's hook report without judging it, and inspect has no row for the hook. Either judge the report (a non-benign, non-applied hook is red) or give inspect the row.
- **Asset rows are mis-decoded.** The carve decodes every non-zstd row as UTF-8: the two woff2 rows reach a reader that wants bytes (`.toString('base64')` into an `@font-face` URL), and UTF-16LE text rows (encoding byte at row offset +48; 15-22 per carve, e.g. a SKILL md with 2,303 NULs in 4,606 bytes) are served NUL-interleaved. Fix: decode by the encoding byte, with a named rule whose test literals come from what native Bun hands the bundle (the preload oracle can read it); typing the asset map for bytes.
- **The shim's `path` is not strict**: `path.join(undefined,'x')` returns `/x` where node throws, and a blobulated quaude's modules carry no `import.meta.dir`. Making `path` strict before the modules carry `dir` would turn any other reader into naude's silent hang.
- **tjs TextDecoder** decodes ill-formed UTF-8 unlike WHATWG (F0 9F C3 9F: node U+FFFD U+00DF, tjs U+FFFD U+FFFD), so the shim's Buffer `toString('utf8')` too. Root fix is in the engine.
- **Image processing is unavailable under quaude**: `new Bun.Image(...)` is what is missing; three of six call sites have no catch of their own.
- **A quaude turn is far slower than native's.** A canned-mock `-p` turn took 8.4-8.9 s against native 0.7-1.1 s on macOS; a TUI turn 3.9-4.3 s against 0.5-0.7 s on the Ubuntu arm64 guest. Perf shows the engine on-CPU for 1.18 s of a 2.38 s Enter-to-turn-end window (interpreter loop 22%, RegExp character-class building about 20%, mimalloc 12%); where the other 1.2 s goes is not measured, nor whether it is the event-loop-stall sampler. No gate sees the time, since the resize and scroll steps wait `until` the reply.

**1P event export never sends under quaude or naude: neither runtime has `Bun.FetchSession`.** 2.1.330's exporter posts through it, so batches pile up on disk under both Node-shaped runtimes; native Bun sends. test/lib/debug-log-gate.cjs names this entry and allows the log line. Closing it means providing a FetchSession (or an honest absence upstream tolerates).

Measured: `--debug --debug-to-stderr -p hi` against a canned mock, naude (node 24.21.0) and quaude (tjs from txiki-zlib-sync.patch) on darwin-arm64: both log `1P event logging: N events failed to export (this runtime has no Bun.FetchSession)` (2026-11-23).

#### Bundle scanners: two layer-2 gaps still unreviewed (2026-08-29)

The scanner rewrite is done and its gates run in CI (`node-shim-oracle`). Of the eight layer-2 gaps it made visible, six are
closed or intentional (`getSystemErrorName`, `zlib.createZstdDecompress`, `os.devNull`, `fs.ftruncateSync`/`fchmod`,
`fs.writev`). Two remain in `test/shim-surface/golden.json` with an "unreviewed" note: `crypto.verify` and
`crypto.generateKeyPairSync`, each a single import site. They need the reachability question the rest of the `crypto.*`
cluster got: does any route clode tests reach the call, and if so what is the honest behaviour (implement, or a named wall).

Unmeasured. Reachability of the two crypto call sites was not driven; a run of the agentic corpus with a trace on those
two names would measure it.

#### `Bun.zstdDecompress` / `Bun.zstdDecompressSync` are new golden-map drift, unreviewed (2026-09-02)

Since 2.1.251 upstream embeds its text assets as zstd frames and reads them through a general-purpose reader
(`RX`/`nt` in the chunk `chunk-t0k3nmf2`, referenced by 43 other modules): sniff the zstd magic `28 b5 2f fd`, call
`Bun.zstdDecompress[Sync]` only on a match, else pass the bytes through. `libexec/bun-shim.cjs` implements neither, and
`test/shim-surface/golden.json` lists both under `layer1_bun_props_missing_deferred`.

Do NOT stub them (raw bytes or a throw) or move them into the golden map without first answering whether any route we
test reaches a zstd-framed embedded asset: a wrong stub silently corrupts or crashes on exactly the assets that are
compressed. The honest implementation is the engine's own zstd decoder (the decoder `libexec/bun-graph.cjs` already
uses for carving). The two-layer inventory answers "does upstream reach for it", not "does our traffic".

Measured: test/shim/shim-surface.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve passes, Bun.zstdDecompress and Bun.zstdDecompressSync still in golden.json's deferred list; the bun-shim has neither (2026-11-18).

#### `net.createServer` is a named throwing stub — UDS peer messaging and the sandbox are off under quaude (2026-08-23)

`libexec/node-shim/modules/net.cjs` has no real `createServer`: it throws `quaude does not support the sandbox yet:
net.createServer`, so every quaude startup logs `[uds-messaging] Failed to create server`, and the sandbox cannot start.
A real implementation needs `createServer({allowHalfOpen}, listener)`, `server.on('error')`, `server.listen(<unix path>, cb)`,
`server.unref()`, per-connection `Socket` with `close`, and `fs.promises.chmod(sock, 0o600)`. It left the shim-surface
golden missing list when the throwing stub landed (user ruling M1), so the inventory no longer counts it; the pins are
`test/shim/node-shim-net.test.cjs` and `test/shim/bun-shim-ant-gap.test.cjs`.

Sandbox state, by ruling: with `sandbox.enabled`, quaude fails CLOSED (`sandbox.failIfUnavailable` injected, ruling
2026-10-05; `test/fidelity/agentic-sandbox-fail-closed.test.cjs`), explicit `failIfUnavailable:false` stays overridden (D1),
and where native would not sandbox (linux carve without bubblewrap/socat, WSL1) quaude runs unsandboxed with native's
warning (D2). Still open: (1) real sandbox support; (2) "Restart to retry" cannot help under quaude; (3) naude does not
sandbox either, because `Bun.which('/bin/bash')` answers null in bun-shim where native answers `/bin/bash`; (4) a
schema-invalid user `--settings` under first-wins managed settings lets `failIfUnavailable` reach the bundle by no layer
(calls after the first run unsandboxed), and closing it needs the bundle's schema; (5) a registry-only
`sandbox.bwrapPath/socatPath` on WSL is not seen; (6) the Windows gate (`CLAUDE_CODE_NANKEEN_KESTREL` or the cached
`tengu_nankeen_kestrel`) reads only the cache.

Measured: test/fidelity/agentic-sandbox-fail-closed.test.cjs with CLODE_QUAUDE at a quaude built from b4eb2f5, darwin-arm64: fail-closed and user --settings rows pass, the D2 row skips by name ("native would sandbox here"); test/shim/node-shim-net.test.cjs and test/shim/bun-shim-ant-gap.test.cjs pass (2026-11-18).

#### vm.SourceTextModule / vm.SyntheticModule — JS tool-plugins on quaude (2026-08-26)

Decision (user): build it, matching upstream by default. Upstream's one use (`_831.js`) is the JavaScript tool-plugin sandbox (`createContext` with codeGeneration off, `SourceTextModule`/`SyntheticModule`, an importRefusal for paths outside the plugin folder); plugins that register tools by running JavaScript are the only thing unavailable. Today any use throws `node-shim: vm.SourceTextModule not implemented` (even a `typeof` probe throws). vm.cjs already has real per-context isolation via `__tjs_vm` (`mod_vm.c`, from `txiki-vm-context.patch`) but `run` evals scripts only and `tjs.engine.compile` compiles modules only in the main context. Plan: add `compileModule`/`evaluateModule` on the child context (~150 lines C, rebuilds every engine so it moves the engine recipe), run the async `link()` in JS first and preregister sources in dependency order (the bun-graph-plan trick), and reach the import.meta-by-identity patch from the child context. Do NOT implement it over the main context: that would run plugin code with host access and no import refusal, a sandbox that is not one.

Unmeasured. Reading `require("vm").SourceTextModule` under the tjs engine was last measured 2026-11-18 (throws); not re-run.

### Later

#### The pin bump to 2.1.337 (2026-12-06)

The bump itself is done (UPSTREAM_PIN's 2.1.337 entry; scripts/probe/linux-oracle.sh and scripts/probe/darwin-oracle.sh run CI's oracle file sets locally). Still open from it:
- `zlib.zstdDecompress` (shim-surface layer 2): only `mcp serve`'s zstd-packed POST bodies call it; waits on the in-engine zstd decoder.
- Glob's pruning globs (ufs) through a real Glob turn under quaude: not yet driven.
- Bun.serve / Bun.listen: tls, websocket, unix and a host name are refused by name; a JS tool-plugin's `$.tool.register` end to end stops at vm.SourceTextModule; the sandbox (agent-proxy) and the operator-TLS model gateway are refused by name.
- `[Bootstrap] fetch failed` and `Failed to fetch org fast mode status` (401 from the mock) are a race on every runtime, KNOWN in test/lib/debug-log-gate.cjs until the mocks answer both endpoints as the real API does, which retires it.

Measured: scripts/probe/darwin-oracle.sh, engine of CI run 47742324164: 498 pass, 0 fail, 3 skipped, no DARK (2026-12-07)

#### node constructors the shim lacks entirely: 23 of the 63 node lets an ES5 subclass call (2026-11-25)

The 23 constructors the shim does not provide are listed in test/shim/node-shim-callable.test.cjs's ABSENT list: assert.Assert, child_process.ChildProcess, the crypto classes (Certificate, Cipheriv, Decipheriv, DiffieHellman, DiffieHellmanGroup, ECDH, Hash, Hmac, Sign, Verify), fs.WriteStream, http.OutgoingMessage, https.Server, module and module.Module, sqlite.Session, stream Readable.ReadableState and Writable.WritableState, url.URLPattern, zlib.BrotliCompress and BrotliDecompress. To close: for each, find whether the pinned bundle reaches it (the shim-surface map answers that), and provide it or refuse it by name; a reached absent constructor is a wall.

Measured: test/shim/node-shim-callable.test.cjs, whose fixture run under the shim reports `absent` as exactly those 23 (2026-11-25).

#### 2.1.332 reaches for two node APIs now in the shim (2026-12-27)

The 2026-11-25 audit found the SDK agent glob iterator and Datadog's offline check. Tests now exercise the underlying glob and Resolver APIs. The SDK path is separate from the CLI Glob tool. Actual SDK and offline telemetry turns remain unmeasured.

**Node inventory at bf7170ae.** Count each diverging row key once, including known differences. [Mavericks](test/fidelity/matrix/results/darwin-x64-10.9.jsonl) had 45 and [NetBSD arm64](test/fidelity/matrix/results/netbsd-arm64.jsonl) had 50. The first eight and ranks 1–37 diverged on both. Ranks 38–42 matched on Mavericks and belong to NetBSD investigation. The recorded Node oracles were 24.24.0 and 24.18.0 respectively, despite toolchain identity 26.15.0.

The table describes baseline failures. Use counts are static calls / reads or imports from both reports, with † for counts from a local 2.1.337 graph where the reports give replay cases. They estimate reachability. The Node follow-ups prioritize blocked calls and their likely impact.

| Priority | Row | Use | Failure | Risk | Affected behavior |
| --- | --- | ---: | --- | --- | --- |
| First pass | `node:fs.exists` | 0/4 | Absent | Medium | Boolean callback |
| First pass | `node:fs.fchown` | 0/1 | Absent | Medium | Descriptor ownership |
| First pass | `node:fs.rmSync` | 8/9† | Result | High | Forced recursive removal under a file |
| First pass | `node:fs/promises.glob` | 0/1 | Absent | High | SDK glob iterator |
| First pass | `node:fs.promises` | 0/15† | Keys | High | Extra mkstemp on Mavericks, missing glob on NetBSD |
| First pass | `node:dns.ADDRCONFIG` | 0/1 | Absent | Medium | Address selection |
| First pass | `node:dns/promises.Resolver` | 0/1 | Absent | Medium | Datadog offline check |
| First pass | `node:http.maxHeaderSize` | 0/1 | Absent | Medium | HTTP header overflow |
| 1 | `node:net.createServer` | 2/10† | Unsupported | High | Sandbox and peer messaging |
| 2 | `node:http2.connect` | 2/0 | Unsupported | High | HTTP/2 sessions |
| 3 | `node:zlib.createBrotliDecompress` | 2/2 | Absent | High | Brotli responses |
| 4 | `node:crypto.createSign` | 3/0 | Absent | High | Signing |
| 5 | `node:crypto.createVerify` | 3/0 | Absent | High | Signature checks |
| 6 | `node:crypto.createPrivateKey` | 2/6 | Absent | High | Key import |
| 7 | `node:crypto.pbkdf2` | 2/1 | Absent | High | Async derivation |
| 8 | `node:crypto.pbkdf2Sync` | 2/3 | Absent | High | Sync derivation |
| 9 | `node:process.dlopen` | 1/0 | Absent | High | Native addons |
| 10 | `node:zlib.createZstdDecompress` | 1/3 | Absent | Medium | Updater streams |
| 11 | `node:http2.constants` | 0/2 | Unsupported | Medium | HTTP/2 sessions |
| 12 | `node:process._getActiveHandles` | 1/0 | Absent | Medium | Heap dump diagnostics |
| 13 | `node:process._getActiveRequests` | 1/0 | Absent | Medium | Heap dump diagnostics |
| 14 | `node:process.stdout` | 0/378† | Result | Medium | Pipe class |
| 15 | `node:process.stderr` | 0/436† | Result | Medium | Pipe class |
| 16 | `node:crypto.createPublicKey` | 0/8 | Absent | Medium | Key import |
| 17 | `node:crypto.verify` | 0/5 | Absent | Medium | Signature checks |
| 18 | `node:crypto.sign` | 0/4 | Absent | Medium | Signing |
| 19 | `node:crypto.scryptSync` | 0/1 | Absent | Medium | Background credentials |
| 20 | `node:crypto.scrypt` | 0/1 | Absent | Medium | Background credentials |
| 21 | `node:crypto.createCipheriv` | 0/2 | Absent | Medium | MCP cache writes |
| 22 | `node:crypto.createDecipheriv` | 0/2 | Absent | Medium | MCP cache reads |
| 23 | `node:crypto.generateKeyPairSync` | 0/2 | Absent | Medium | Key generation |
| 24 | `node:crypto.KeyObject` | 0/1 | Absent | Medium | Key handling |
| 25 | `node:worker_threads.workerData` | 0/1 | Unsupported | Medium | Worker startup |
| 26 | `node:process.getgroups` | 0/1 | Absent | Medium | Supplementary groups |
| 27 | `node:inspector.Session` | 0/2 | Unsupported | Medium | Debugger sessions |
| 28 | `node:v8.getHeapStatistics` | 0/1 | Absent | Medium | Heap diagnostics |
| 29 | `node:v8.getHeapSpaceStatistics` | 0/1 | Absent | Medium | Heap diagnostics |
| 30 | `node:perf_hooks.monitorEventLoopDelay` | 0/1 | Absent | Medium | Loop delay telemetry |
| 31 | `node:zlib.zstdDecompress` | 0/1 | Absent | Medium | Async decompression |
| 32 | `node:zlib.inflateRawSync` | 0/3† | Result | Low | Corrupt input message |
| 33 | `node:util.inspect` | 2/7† | Result | Low | Line wrapping |
| 34 | `node:process.threadCpuUsage` | 0/1 | Absent | Low | Per-thread accounting |
| 35 | `node:buffer.constants` | 0/2† | Result | Low | Allocation limits |
| 36 | `node:zlib.constants` | 0/4† | Result | Low | Version and decoder keys |
| 37 | `node:process.env` | 0/1088† | Result | Low | Constructor metadata |
| 38 | `node:fs/promises.lstat` | 8/311† | Result | Medium | Missing result for /proc/self/fd |
| 39 | `node:fs/promises.readdir` | 8/219† | Result | Medium | Missing result for /proc/self/fd |
| 40 | `node:fs.lstatSync` | 19/50† | Result | Medium | Missing result for /proc/self/fd |
| 41 | `node:fs.constants` | 0/219† | Result | Low | Extra UV_FS_O_RANDOM |
| 42 | `node:fs/promises.constants` | 0/5† | Result | Low | Extra UV_FS_O_RANDOM |

Measured: test/shim/node-shim-member-behavior.test.cjs matched Node 26.15.0 and 24.22.3 on darwin-arm64 for the six absent exports in the first pass (2026-12-27). test/shim/node-shim-differential.test.cjs matched the forced recursive removal case and the glob key on Node 26. The promise namespace still differs as listed below. Node 24.18.0 also saw extra mkstemp.

Measured: local fidelity matrix reruns at 870b344a (2026-12-27) moved Mavericks from 290 matches and 53 divergences to 297 and 46, and NetBSD arm64 from 286 and 58 to 293 and 51. Both retained every record and gained seven matches with no new divergences. Only `node:fs.promises` still differs in the first pass. All ranked differences remain on their baseline hosts, along with eight ListAgents cells on each.

The shim performs synchronous I/O for `fs.exists` and `fs.fchown` and defers their callbacks. Make both operations nonblocking.

Unmeasured. Check malformed byte names on a filesystem that accepts them. Follow up on glob extglobs, POSIX classes, nested escapes and version-specific symlink behavior, scoped IPv6 nameservers and the partial HTTP/1 parser. See test/shim/node-shim-fs-glob.test.cjs, test/shim/node-shim-dns-resolver.test.cjs and test/shim/node-shim-http.test.cjs.

#### Options census: what is exempt or left open after "honoured or refused by name" (2026-11-23)

Every option key node or native Bun reads at a shim entry point is honoured or refused by name; the ratchet is test/ci/options-census.test.cjs (tables: libexec/node-shim/internal/options.cjs, BUN_OPTION_TABLES in libexec/bun-shim.cjs). Exempt, neither honoured nor refused: node-shim http has no connection pool (every request is its own connection; agents' keepAlive/maxSockets and fetch `keepalive` are no-ops); fs.watch options (fs.watch is a never-firing stub); node-shim fs's `flush` does not fsync (fsyncSync is real since txiki-sync-fd-ops.patch, `flush` is not wired to it; the bundle writes with `flush: true` at 17 sites). Divergences that are not options: read-and-append opens (`a+`) are paired write-only/read-only descriptors (an `a+` base in mod_fs_sync.c's open would retire the pairing); the engine's fetch has no idle timeout (Bun's default is not reproduced), and its Response has no `redirected`. Limits: the Bun reference was recorded on darwin-arm64 (`windowsHide`, `windowsVerbatimArguments`, `cgroup` are hand-listed); a stream's own options (highWaterMark, ...) are not censused.

The census exemption “WebSocket perMessageDeflate is never offered” describes the engine fallback. npm `ws` can negotiate compression. Keep checking inflated payload limits with test/shim/node-shim-ws-client.test.cjs.

Measured: test/ci/options-census.test.cjs under node 24.21.0, native 2.1.330 (Bun 1.4.4), darwin-arm64 (2026-11-23)

#### fetch and WebSocket `proxy`: what is still not native (2026-11-23)

With npm `ws`, the module and global clients support explicit HTTP and HTTPS proxies for WS and WSS. WSS needs TLS over a connected socket. Set `proxy.tls` for independent proxy trust. Omitting it shares the CA shorthand only. CONNECT carries proxy authorization. Redirects to a different authority drop Authorization, Cookie, origin TLS identity and verification overrides. Test early header flushes with a redirect listener.

Engine fetch and fallback WebSockets refuse HTTPS proxies. Without npm `ws`, or for proxied WSS on an older engine without the TLS session adapter, check named refusals before relying on custom TLS, redirects, abort or payload options. Engine fetch can route unusable redirect proxies to loopback discard and lowercases Headers keys. Compare non-407 fallback diagnostics with native.

Measured: test/shim/ws-module-proxy.test.cjs compares 111 native observations on darwin-arm64 at 2.1.337. Monitor, voice and Chrome use constructor shapes. Ten local runs with test/shim/node-shim-ws-client.test.cjs, test/shim/fetch-proxy.test.cjs and test/shim/node-shim-http-proxy.test.cjs passed 350/350 (2026-12-27).

Unmeasured. Live sessions, a real turn with proxyAuthHelper, multi-address proxy names and Linux and Windows reruns remain open. CI 52165717699 reported “wsaerrno 0” on three Windows WSS proxyDead rows. Check ECONNREFUSED on the new socket route.

#### A name's addresses: what is still open after connecting as native Bun and node do (2026-11-24)

The engine can wait out the libwebsockets timeout on an unresponsive address. Compare native Bun on a blackholed pair and recheck fallback proxy DNS, early close and DNS failure wording. The Node client has family selection and per-attempt timeouts (test/shim/node-shim-connect-multiple.test.cjs). Linux and Windows family rows still need verification, including test/shim/connect-refusal-wording.test.cjs.

Measured: test/shim/connect-family.test.cjs, 18 rows against test/fixtures/connect-family-native.json, darwin-arm64 (2026-11-24).

#### 2.1.330 pin absorbed; what it left open (2026-11-21)

The 39 failures at 2.1.330 are fixed. Still open: (a) `Bun.Archive` (`new Bun.Archive(files,{compress:"gzip"}).bytes()` builds a .tgz) is accepted-absent in libexec/inspect-claude-bundle.cjs: it needs a tar writer (the gzip half exists); (b) without /usr/share/zoneinfo quaude's local time is UTC where native's is not (musl reads TZ through libc; native carries ICU zone data); ci.yml's node-shim-oracle installs tzdata to avoid it, the divergence itself needs an engine-side zone database or reading TZ through the ICU-shaped polyfill.

Measured: `node scripts/ci/netbsd-arm64-evidence.mjs` passed all 193 NetBSD arm64 VM cells (2026-12-27).

Unmeasured. Whether (a) is reached by anything but the hosted-project-folder upload, and whether any bundle path reads a local zone on a zoneinfo-less box.

#### node-shim against node: what the behaviour differential names (2026-11-19)

test/shim/node-shim-differential.test.cjs replays every call the pinned carve makes to fs, fs/promises, os, path, child_process, net, stream, events, buffer, util, tty, process and zlib under host node and under tjs + node-shim and judges every field against node's. What it tolerates is the exact (case, field) pairs of test/shim-differential/known-divergences.json, each under one cause named below (test/shim-differential/freeze.cjs regenerates the list from a measured run, as a reviewed diff). The gate (test/shim/node-shim-differential.test.cjs) requires this heading, every cause in the json, and every UNCOVERED API below in backticks.

The list contains 29 pairs across six causes.
- DIFF-MISSING-MEMBERS covers the differences in `fs.promises` keys (only node exports lchmod, mkdtempDisposable and watch, only the shim exports fdatasync, fstat, fsync and futimes) and the value of `zlib.constants.ZLIB_VERNUM`.
- DIFF-STDIO-CLASS: `process.stdout`/`stderr` are EventEmitters (node's a pipe here is a Socket); `process.env` is a plain object; `process.stdin` from /dev/null is a Readable where node's is an fs.ReadStream. Route: node's getStdout/getStdin, the class following uv_guess_handle's kind.
- DIFF-ZLIB covers the message for a corrupt deflate block (`inflateRawSync("data\n")`). The shim says "invalid compressed data" where node names zlib's error (miniz gives no reason).
- DIFF-NET-SERVER: `net.createServer` throws (the named stub; see "`net.createServer` is a named throwing stub").
- DIFF-UTIL-FORMAT: `util.inspect` is a home-grown approximation (an object node breaks past breakLength prints on one line). Route: port node's lib/internal/util/inspect.js and hold it to host node with a corpus.
- DIFF-BUFFER-ENGINE-LIMITS: `buffer.constants.MAX_LENGTH`/`MAX_STRING_LENGTH` are QuickJS-ng's limits, on purpose.
Also open, not in the json: `readFileSync(p, {encoding:"ascii"})` answers a Buffer; the engine's readdir is raw order where node's is sorted (the differential sorts).

NOT JUDGED (UNCOVERED in test/shim-differential/table.cjs, each with its reason there): `child_process.exec`, `child_process.execFile`, `child_process.execFileSync`, `child_process.execSync`, `child_process.spawn`, `child_process.spawnSync`, `events.once`, `events.setMaxListeners`, `fs.watch`, `fs.watchFile`, `fs.unwatchFile`, `net.connect`, `net.createConnection`, `os.setPriority`, `stream.finished`, `stream.PassThrough`, `stream.pipeline`, `stream.Readable`, `stream.Transform`, `stream.Writable`, `tty.ReadStream`, `util.deprecate`, `util.inherits`, `util.promisify`, `zlib.createBrotliDecompress`, `zlib.createGunzip`, `zlib.createGzip`, `zlib.createInflate`, `zlib.createInflateRaw`, `zlib.createUnzip`, `zlib.createZstdDecompress`.

Measured: test/shim/node-shim-differential.test.cjs judged 2259 calls at 2.1.337 on darwin-arm64 against Node 26.15.0 (2026-12-27). Thirteen cases differed in the 29 listed fields. The earlier linux-x64 musl run judged 2089 calls at 2.1.330 on node:24.22.0-alpine (2026-11-21). The 2026-12-27 matrix reruns at 870b344a both returned nonzero on existing differential failures. NetBSD judged 2,268 planned cases with 18 divergences. Neither host records a cell for Node 24’s `buffer.SlowBuffer`, which Node 26 dropped from the inventory. A fresh Windows run remains pending.

#### /heapdump is broken on BOTH targets, and the presence gate cannot see it (2026-08-23)

`/heapdump` is a shipped slash command. On naude it fails with `The "data" argument must be of type string or an instance
of Buffer, TypedArray, or DataView. Received an instance of ArrayBuffer`: `Bun.generateHeapSnapshot` in
`libexec/bun-shim.cjs` now writes the snapshot and returns an ArrayBuffer, but node's `writeFileSync` takes no bare
ArrayBuffer (native Bun's does). On quaude it fails earlier and nameless, `not a function`: the shim's `v8` has only
`getHeapSnapshot`, and `getHeapStatistics`, `getHeapSpaceStatistics`, `process.resourceUsage` and
`process._getActiveHandles` are undefined, and `captureMemoryDiagnostics` calls `getHeapStatistics()` on its second line.
Native 2.1.283 writes the `.heapsnapshot` and a diagnostics file.

`test/shim/node-shim-api-surface-gate.test.cjs` asks whether `Bun.generateHeapSnapshot` is present, so it calls it implemented.
Wrong answers under a present API belong to the behavioural axis (`scripts/probe/apicheck.mjs`).

Also open from the same investigation: `bun:*` interception is require-only (`import('bun:ffi')` is rejected with
`ERR_UNSUPPORTED_ESM_URL_SCHEME`), and `bun:sqlite` is still listed in `PROVIDES` though 2.1.241+ no longer references it.
Keep `Bun.isStandaloneExecutable: false`: the bundle's argv0 ripgrep probe is gated on it, and `true` would reroute rg
through a Bun API we do not implement.

Measured: `-p /heapdump` with a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): "Failed to create heap dump: not a function"; with a naude built from b4eb2f5 (darwin-arm64, 2.1.283): the ArrayBuffer error above; native 2.1.283 writes ~/Desktop/<id>.heapsnapshot and <id>-diagnostics.json (2026-11-18).

#### node-shim darwin-assumption audit (2026-07-09)

The signal table and the bun:ffi `suffix` were fixed (signals now come from the engine's constants; the suffix is platform-aware). Still open: a sweep of `libexec/node-shim/**` and `libexec/bun-shim.cjs` for other hardcoded darwin assumptions (library extensions, default paths, errno/constants tables, DYLD_* vs LD_* handling) now that Linux tjs legs exist. Closing it is the sweep plus shim tests running under a Linux tjs (linux-x64-pty) as its measure.

Unmeasured. The broader darwin-assumption audit was not done.

#### Borrow Node's and Bun's test corpora for the shims (user, 2026-08-25)

Presence is not correctness: ten minutes with node's own `test-path-basename.js` found three bugs in `path.basename` that our green shim tests missed. Only that one file (`test/lib/shim-path-corpus.cjs`) has been adopted. Wanted: run MIT-licensed node `test/parallel/` files per module under the engine with a stub `common` that supplies plumbing only (anything it supplies that the shim should have is a finding), pin the corpus to a recorded node version, and gate on a per-module pass-count ratchet rather than 100%. Bun's own tests are a worse fit (`bun:test`, mostly unrelated members); hand-port tests for the ~25 members we implement. Needs the engine-test harness (test/engine/run.cjs).

Unmeasured. Per-module pass rate of node's corpus under the shim.

#### Revisit the shims: parallel organization (user, 2026-08-25)

The two-layer split (bun-shim shared by both products, node-shim only under quaude) is what makes naude an oracle; it stays. bun-shim remains one file (`libexec/bun-shim.cjs`) with almost no declared-surface or wall machinery, while node-shim is per-module with tripwires, an API-surface gate and goldens. Open: one organizing shape, one machine-readable surface declaration for both, one wall convention that fires on use, and an assertion of the oracle invariant (naude contains bun-shim and must NOT contain node-shim) instead of relying on build-naude reading the right path. Keep the names (each is named for what it provides).

Unmeasured. Whether the oracle invariant is asserted anywhere; none found.


## Tool fidelity: rg, Grep, Glob, Bash

### Next

#### quaude's rg on Windows: two answers native gives differently, Windows CI to confirm (2026-12-13)

Two fixes await a Windows rg-differential with no findings: rg-entry.cjs implicitPath now reads the stat mode bits (node's Stats answer isFIFO() false for a pipe on Windows, so `rg needle <pipe` under built NAUDE searched ./ where native reads stdin), and readerGoneStatus answers 1 on win32 for `rg ... | head -1` (native ends 1; quaude ended 141). Closes when the next Windows rg-differential holds with no findings.

Measured: both, on Windows CI for ae59ef87's rg-differential, native beside quaude in the same run (2026-12-13).

### Later

#### quaude's rg parses every ugrep record before printing, so a huge answer can hit the Grep tool's 20 s timeout where native ends at maxBuffer (2026-11-19)

The async twin (libexec/rg-native.cjs ugrepMatchesAsync) reads all of ugrep's output, parses EVERY record, and only then prints; the caller's maxBuffer stops the printing, not the parse. `-n -o e` over 200,000 lines is 1.2M records: parse 3.2-4.0 s then 1.8-2.2 s printing alone, 14-16 s plus 7-12 s under 16 CPU hogs, against the Grep tool's 20 s timeout, where native streams and ends in the maxBuffer error within ~100 ms. To close: bound the parse by what can still be printed (stream records into the printer, or stop once the printed answer must exceed maxBuffer; -c, -l and -v print nothing per match). Then the maxBuffer probe's ugrep child ends by a signal (right outcome; the probe counts a signal as a stall only when its own timeout fired): re-check that row.

Measured: test/shim/rg-native.test.cjs's maxBuffer probe, row `-n -o e lines.txt`, with ugrep wrapped to tee its stdout in a scratch copy of rg-native.cjs: all 30.6 MB reached the tjs reader within 0.9 s every run and 4 of 4 loaded runs hit a 20 s timeout before printing (2026-11-19)

#### Bash tool's `rg`: what the grep-native plan left open (2026-10-05)

The Grep and Glob tools and the Bash `rg` answer as native (libexec/rg-entry.cjs, rg-native.cjs, judged by test/fidelity/rg-differential.test.cjs and agentic-grep-glob.test.cjs). Open:
- Startup cost: `rg --version` 112 ms (native 12 ms); of it the loader 28 ms and ~60 ms parsing rg-native.cjs and shim modules from source. On Tiger PPC (bundle boot ~40x slower) this may be seconds per Bash `rg`; profile there before choosing a lever (bytecode for rg-entry.cjs and companions).
- A closed fd 0/1 under tjs: libuv's kqueue/epoll takes the number; rg-entry reads ENXIO/EBADF as end of stdin and searches ./, but the root fix is the engine reopening a closed 0, 1, 2 on /dev/null at startup, as node does.
- Streaming: a streamed file is decided by the JS matcher alone, so a FULL search of a big file is slow (`rg -c needle`, every line a match, 178 MiB: 115 s, native 0.26 s; ~1.6 MB/s; ugrep proposals per window are the lever); walked files are read whole; the built quaude runs the matcher ~3x slower than the same engine under `tjs run` (unexplained); a slow stdin prints a 64 KiB fill at a time.
- A `-U` stdin read error (EAGAIN) is thrown, not printed as rg's `<stdin>` error.
- RIPGREP_CONFIG_PATH is refused by name (RG-CONFIG); reading the config (one argument per line, `#` comments) needs native rows.
- A terminal (native adds headings and colour); dev-mode bundles under `tjs run loader.cjs cli.cjs` where CLAUDE_CODE_EXECPATH is tjs; Windows (RG-ARGV0's leaf rule, `rg.exe`, msys spelling): not driven.
- Some rg unit rows run on dev boxes only (those spawning the native oracle or tjs skip in the minimised-provider, engine-less ubuntu suite); adding rg-entry, rg-walk, rg-files and rg-native to linux-x64-pty's rg step would judge them every push (its musl engine is handled by RG-ERROR-TEXT's libc keying; the combination was not run).
- Every quaude run, and every Bash `rg`, creates `$HOME/.tjs` (txiki's home) where native leaves nothing.

Measured: `(exec -a rg <quaude> --version)` and `rg -c needle` over 13 files, 10 runs each, a quaude built from b4eb2f5 (darwin-arm64, 2.1.283 carve): 90 ms and 121 ms per run, native 8 and 11 ms (2026-11-18).

#### `make-min-provider.cjs` should say "not a Bun container" up front (2026-09-03)

Fed an extensionless Windows npm shell wrapper, the script complains `no entrypoints/cli.js @bun-cjs block ... (format changed?)`, which reads as an unsupported format when the real condition is "this is not a binary". Check for the Bun trailer first and fail with that. `test/lib/provider-resolve.cjs`'s `isBunContainer()` is the existing check to reuse.

Measured: `git grep -n "not a Bun container" scripts/probe/make-min-provider.cjs` finds nothing (2026-12-13).


## Terminal UI

### Next

#### term-colors (c): quaude's bytes carry one extra CR under heavy host load (2026-12-14)

`test/launcher/term-colors.test.cjs` "(c) under tjs: xterm-color gets the colours rewritten, split writes and all" failed twice in full suites on this Mac (p157 and p159, load averages 88 and 129 at the end), and passed alone both times. The one difference: quaude's pty output had `}\r\r\r\r\n` where host node's had `}\r\r\r\n` (the fixture holds `}\r\r\n`, which ONLCR makes three CRs). Eliminated: the SGR-16 rewriter (it holds back escape sequences only, never a lone CR); `writeSyncFdBytes`' short-write loop (its offset accounting is exact); a full kernel output queue (54 KB and 38 KB, on both the 256- and 16-colour paths, through a raw pty whose reader stalled 2 s: byte-identical, no fourth CR, 3 trials). Still open: the WriteStream constructs tjs's async stdout wrapper (`tjsStreamForFd`), which the tty.cjs header says flips fd 1 to O_NONBLOCK, while node writes a TTY blocking; that difference only shows when the writer is descheduled, which the stalled-reader rig does not do.

Unmeasured. The cause: reproduce under CPU load (the stalled reader alone does not), then compare quaude with fd 1 left blocking.

#### Tiger: the trust dialog's selection reads inverted; underlines and dashes (2026-12-06)

User on Tiger after the 16-colour fix: "I thought I was selecting yes trust the folder, but I was selecting no"; "lot of things are underlined or dashed lines". Measured here, quaude and native 2.1.337 under Tiger's environment draw the same dialog ("No, exit" first, cursor on it) and colour the selected row `97` (quaude) / `38;5;153` (native); Hypothesis: Tiger's default profile is black on WHITE, so the selected row is white on white. The dashes are upstream's `╌` rules. No underline code is drawn on either side. Next, in Tiger's Terminal.app: the profile's background, then `printf '\033[97mWHITE\033[0m \033[2mFAINT\033[0m \033]8;;http://x\007LINK\033]8;;\007 \033]11;?\007END\n'` and say how each word looks. If the hypothesis holds, choose between the Light theme by hand or Auto defaulting to light when OSC 11 goes unanswered on a pre-256-colour Terminal.app (a divergence needing a written reason).

Measured: the trust dialog's raw pty bytes, quaude from main against native 2.1.337, under Tiger's TERM and TERM_PROGRAM on darwin-arm64 (2026-12-06); not yet on Tiger's own Terminal.app.

Measured: test/shim/node-shim-tty.test.cjs and test/launcher/term-colors.test.cjs passed on darwin-arm64 including NO_COLOR and explicit environment checks against Node 26.15.0 (2026-12-27). The shim suppresses the FORCE_COLOR conflict warning. Check Windows release thresholds separately.

#### Known quaude runtime bugs (2026-07-15)

Open, none re-driven since 2026-07-15: (1) the credentials half of config persistence (NetBSD/arm64 at least): confirm
`~/.claude/.credentials.json` persists under quaude and that a keychain-less platform falls back to the file store. The
config-write half (`fs.writeFileSync` with an fd) is fixed; a darwin quaude persists `~/.claude/.claude.json`. (2) The login
browser opener does not open a browser on macOS/arm64: the opener's `spawn("open", [url], {detached:true})` mechanism works at
every testable layer and `detached` is now threaded to the engine, so it needs an interactive real OAuth login on a fresh
quaude. The printed URL is a workaround. (3) The July report described stale frames (a finished `/login` stays, `/doctor` shows "queued"
after running): the repaint may not be erasing prior lines under the tjs tty shim, or Ink's diff-render redundantly repaints
(related to M3 render parity, tjs about 1.2 MB versus node about 8 KB per turn). (4) On Tiger the printed OAuth URL cannot be
copied out of the login screen.

Unmeasured. All four need a real interactive login or a PTY capture; the NetBSD VM, a real login and the Tiger PPC VM would
measure them.

### Later

#### CellSegmenter: what is left after phases 1-5 (2026-09-22)

The segmenter, painter, OSC-8 links, text profiles and `Bun.wrapAnsi` are native's (text oracle 0 differences over about 1.18M strings; paint gate 0 of 526 scenarios; sessions identical). Still open:

- **Phase 6.** `reordered` is not false everywhere: the carve sets it from a host-terminal check (`WT_SESSION`, or `TERM_PROGRAM=vscode`), so Windows Terminal and VS Code reach it. Performance under tjs: paint() of a 120-column ASCII line is about 1.9x slower than before phase 5 (22.9 to 43.7 us), 60 CJK clusters 1.5x. Lead: a narrow-cell fast path (21.3 us measured) behind the paint gate. Profile on the slow boxes first; Tiger PPC first-frame timing is still owed (the qemu guest was not running on 2026-09-25). Time the wrapAnsi quadratic case under tjs there too.
- **`Bun.stripANSI` is still npm `strip-ansi`** and nothing judges it. Add a `stripANSI` key to `scripts/lib/text-probe.cjs` and run `node scripts/probe/text-differential.cjs --native <2.1.283> --corpus escapes` (also `links`, `wraps`); a sixth gate only if the count is not 0.
- **Generator and gate holes.** The UCD warm-up fetches unicode.org every CI run (add an `actions/cache` keyed on `hashFiles('scripts/gen/unicode-inputs.json')`, no restore-keys); an empty sha256 pin reads as a cold cache offline, and `fetchVerified` downloads before refusing; no test that a cached file not hashing to its pin is never returned; the generator accepts an empty `nativeVersion()`; the CELL_UNICODE version is not re-measured at generation (probe the three CLUSTER-DATA-16 literals plus a 15.1 discriminator); add one native-literal wrap row with a lone U+D800 at a word start; confirm floor 18 (text-probe-wrap-options) on the Windows carve.
- **Companion sites are hand-listed.** shim-companions' SITES missed `scripts/probe/m3-live-roundtrip.sh`, `spike/quickjs/qemu/stage-m4.sh:31`, `stage-p3.sh:58` and `test/runtimes/node/clode-build-naude.test.cjs:49`; derive them by scanning for whatever stages bun-shim.cjs, and fix or mark the spike scripts dead. Seven build tests pass `--out quaude` without `.exe` on win32 (one shared `quaudeOutName()`).
- **upstream-drift does not run paint-probe-gates and reset-patch-gates against `next`**; one line in its tripwire step. `readCarve` has seven copies in test/build-gates with drifting consumer tests: one shared reader.
- **The naude deps fix (ccc2a04) is partial.** It detects a purge by each package's `package.json` only, so a lazily required file aged out of `$TMPDIR` is still lost; the stale tree is removed before the fresh one is published (naude-sea.cjs: rename-to-stale, publish, then rm); a failed publish while `dir` is not whole throws instead of returning the whole `tmp`; on Windows a failed rmSync is swallowed and the move-aside's EPERM is a new hard failure. Options: a marker listing every file, or the cache out of `os.tmpdir()` (NAUDE_CACHE exists).
- **Test-infrastructure nits**: `scripts/lib/paint-probe.cjs:89` stringifies a whole error when `message` is empty; `scripts/probe/paint-differential.cjs:37` compares outside its try/catch (should exit 2); `test/lib/tui-screen.cjs:129` `--script` silently ignores `--send-hex`/`--then-hex`/`--resize`; three identical stale-cell control builders (one `staleCellSessions()` in `test/lib/frame-diff.cjs`); `test/shim/bun-shim-cell-segmenter.test.cjs`'s PAINT_RULES tests run in no CI leg; re-run the reset red proof with both builds perturbed.
- **Divergences not copied by design**: darwin libicucore's private-use extending quirk (R22), and 17 exotic stringWidth probes under Bun 1.4.1 (R27). tjs's `TextDecoder` drops every U+FEFF (engine fix); the naude smoke runs with the ambient HOME (a cached GrowthBook `.claude.json` can make the bundle exit 0 after `HEAD /api/hello`, the likely root of the load-sensitive smoke flake): give `smokeTarget` a hermetic HOME.
- **Found alongside, never investigated**: `[uds-messaging] Failed to create server: TypeError: not a function` at startup on both legs (a nameless throw); a teardown SIGSEGV after an abrupt stop with work in the libuv threadpool (`TJS_FreeRuntime -> uv_run -> tjs__readfile_after_work_cb -> tjs_new_error`) that turns a clean exit code into a signal.

Unmeasured. Phase 6 (`reordered`, slow-box performance), the stripANSI differential and the Tiger PPC first-frame timing were not run; test/shim/bun-shim-cell-segmenter.test.cjs and the text and paint probe gates measure the shipped phases.

#### RULING — Tiger/PPC double-Ctrl-C "wedge" is faithful, not a bug (2026-07-29)

On slow-DNS boxes the TUI's double Ctrl-C looks hung but exits RC=0 after about 65 s: `tjs.exit` runs C `atexit`, libuv's
threadpool cleanup `pthread_join`s a worker blocked in `getaddrinfo`. Plain Node does the same. A `_exit()` shortcut was
rejected (diverges from Node). Mitigation on slow networks: `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

No open claim: a maintainer decision to stay faithful to Node, kept so the wedge is not re-chased.

#### Phase 3 leftovers — render byte volume, apicheck v1, upstream-txiki batch (2026-07)

Three things remain from the tjs phase-3 plan. (1) Render parity: the interactive tjs render was ~1.2MB a turn against ~8KB under node (redundant full redraws); non-fatal, never re-measured. A PTY capture of one turn on each engine would say whether it still holds. (2) apicheck v1: `scripts/probe/apicheck.mjs` v0 gates on the wall-miss union and node-vs-tjs divergences; v1 (recording-Proxy coverage %, checked-in golden baselines, a corpus that includes tool-use turns, then a shipped `clode selftest [--json]`) is not started. (3) Upstream-txiki batch (spawn/stream/CLOEXEC patches, the unhandledrejection-no-abort patch) awaits the owner's go-ahead.

Unmeasured. Render bytes per turn (~1.2 MB vs ~8 KB) were not re-measured; a PTY capture under each engine would measure them.

#### Where's `gh auth login` in the bottom status line?

Observed live: the bottom status line doesn't surface the expected `gh auth login` hint. Likely the
same class as the auto-update nudge — status-line content the bundle computes that clode's
environment (or a shim gap) changes. Investigate: reproduce, compare against native, locate where
the bundle builds that status-line item — is the hint suppressed, mis-evaluated (a `gh`/auth probe
behaving differently under the Node host), or rendered and just not where expected?

Unmeasured. Needs a live TUI with gh installed and logged out, against native.

#### A built quaude documents no env var it reads (2026-09-13)

`CLODE_TTY_MOUSE` and `CLODE_TTY_FOCUS` are end-user opt-ins (quaude suppresses mouse tracking and focus reporting by default because the event flood starves keystrokes on slow hardware), documented only in a comment in `libexec/node-shim/modules/tty.cjs`. The built target's `--help` is upstream's text and `clode --help` is the builder's surface, so a user holding a quaude cannot discover them. Every target-runtime env var has this gap. Closing it needs a decision on where a quaude documents its own knobs, not entries in clode's table.

Measured: `<quaude> --help` with a quaude built from b4eb2f5 (darwin-arm64, 2.1.283 carve; throwaway HOME, canned mock) names no CLODE_* variable, and libexec/node-shim/modules/tty.cjs:80 still documents the two names only in a comment (2026-11-18).


## Build: clode build, graph, templates, caches

### Next

#### Build process: what is left of the 2026-11-27 review

The review is docs/superpowers/findings/2026-11-27-build-process-review.md (untracked). Done: `builtAt` honours SOURCE_DATE_EPOCH (6b62cc91; libexec/build-time.cjs). Open: (1) repro.yml covers 2 of 44 legs and not `clode-native`; widen it. (2) docs/build.md still says esbuild is the one fetch; the review saw six (prebuilt engine even under `--plan`, txiki clone + submodules, 12 npm tarballs, simde by an unverified movable tag, `npm ci` for esbuild, a silent `npm ci` into ~/.local/share/clode during blobulate); name each and make `--plan` fetch nothing. (3) CI builds through the runner with `--only`, never `./build.sh`, so the front door humans use is untested. Also seen: no up-to-date check (a no-op rebuild takes 19 s, 54 patches reapplied); an untracked patch in engine/patches is applied silently; the engine recipe hash covers all of build-tjs.cjs and platform-tag.cjs, so unrelated edits invalidate all 42 CI engine caches.

Measured: three builds of 25b1727f in scratch clones; the `clode-native` byte diff was only `builtAt` and its sha; cold build 2m20s, no-op rebuild 19s (2026-11-27).

#### Node-free engine build on Windows (2026-12-27)

The cold checkout requirement from 2026-09-20 now has a synchronous installer. scripts/build-tjs.cjs calls scripts/build/provision-bundle-inputs.cjs before the bundle input gate. POSIX uses the shell installer with txiki's pnpm lockfile and SHA-512 checks. Windows uses npm with exact planned versions and verifies the result. The esbuild pin is 0.28.1. The source phase separately checks the c-ares 1.34.9 commit in [engine pins](engine/PINS.md) and exports its sources for guest builds.

The [build graph](docs/build.md) lists remaining Node steps. Windows still runs the engine script with Node. Prove that build under a bootstrap engine with Node absent from PATH and check cold provisioning in the same environment. Keep the split covered by test/runtimes/tjs/build-tjs-boot.test.cjs and the installer by test/build/provision-bundle-inputs.test.cjs and test/build/provision-bundle-inputs-npm.test.cjs.

Unmeasured. A cold Windows build without Node and cross-target builds with the new resolver remain open.

#### naude and quaude should behave identically, unless there is a written reason (user, 2026-08-30)

naude is the oracle quaude is judged against, so every unexplained divergence makes the differential mean less. Closed: `--clode-attest` and manifest `providerPlatform` exist on both. Two stated divergences remain (naude's node_modules ride in one verified tarball; its manifest has no `idna`). Open: audit the two surfaces against each other and either fix each divergence or write the reason next to it in code.

Measured: three divergences between a naude built from b4eb2f5 (darwin-arm64, 2.1.283) and a quaude built from b4eb2f5 (darwin-arm64, the 2.1.283 carve; throwaway HOME, canned mock): a piped `-p` prompt (naude answers, quaude does not), `/heapdump` (different failures), and sandboxed Bash (naude refuses with "Shell '/bin/bash' not found in PATH", quaude by failIfUnavailable) (2026-11-18).

#### `clode build --out DIR/name` fails when DIR does not exist (2026-09-03)

The quaude path does not create the `--out` parent; `scripts/build-naude.mjs` does (`mkdirSync(path.dirname(bin), { recursive: true })`). Same flag, two behaviours. The failure message names no path. Close it by creating the parent on the quaude path and testing `--out` into a missing directory on both products.

Measured: `clode build --out <scratch>/newdir/sub/quaude` (stage0.mjs, darwin-arm64, 2.1.283) with the parent absent: exit 1, "blobulate worker failed (exit 1)" ending in a bare "Error: ENOENT: no such file or directory" that names no path (2026-11-18).

### Later

#### The SCC merger's mask: four latent residuals (2026-09-22)

`libexec/scc-merge.cjs` has no AST; four places have no safe direction and nothing watches them, none with a live instance in the pinned corpus. (1) An escaped BINDING never renames while plain references do (`var \u0075=1;console.log(u)`): a collision strands the declaration; `assertNoRenamedFixedNames` cannot see this direction. (2) A labelled block as the first statement of a block reads as an object, so the member-modifier rule fires inside it (`function f(){lbl:{get in x}}` masks `get` 0): a silent wrong-binding class. (3) The merger's five renameable-position guards read `~/.cache/clode/<pin>/graph.json`, absent on a fresh runner, so they skip in CI; stage the pinned carve on one leg or accept it in writing. (4) A generator member's NAME is unprotected (`async*iterPages(){}`, `class C{*m(){}}`): the obvious rule is wrong (361 `*name(` sites are mostly `function*name(){}` declarations that must rename); the right rule walks the modifier chain back across the star to a member boundary and needs its own measured pass.

Unmeasured. Four latent merger defects with no live instance; scripts/probe/carve-probe.mjs over newer upstream versions, or a targeted fixture per residual, would measure them.

#### The toolchain directory is keyed on the planning interpreter's node major (2026-09-21)

`toolchainDir()` returns `buildPath('toolchain', platformTag())`, and `platformTag()` embeds `process.versions.node`'s major. The node-shim reports a hardcoded `24.0.0-node-shim-m1`, so a graph planned under tjs (./build.sh on a node-free machine) always declares `toolchain/<os>-<arch>-node24`, while `bundle.clode-main` fills the directory for the real node's major (`scripts/build/build-clode-main.mjs` resolves it under real node). They agree only when the host's node is 24 (this box and CI via `.tool-versions`). A tripwire test reads the shim's version from source and goes red on any other host; it is not a fix. Fix, probably the smaller one: drop the node major from `toolchainDir` (it keys native tools and esbuild's ABI), or resolve against the node that will RUN the step. It touches `platform-tag.cjs`, which other things key on, so it is a decision.

Measured: `grep -n 'function toolchainDir' scripts/platform-tag.cjs`: it is still `buildPath('toolchain', platformTag())`, keyed by the planning interpreter's platform tag (2026-11-18).

#### Two latent literals: runsOnForLegs and in-place blobulate write (2026-09-21)

(1) `runsOnForLegs` in scripts/build/build-graph.cjs decides a step's per-leg home with a literal `step.id === 'engine.compile' ? engineHomeForLeg(leg) : step.id === ROOT_ID ? blobulateHomeForLeg(leg) : step.runsOn`; a new step that moves per leg would silently resolve to its native answer and every view would agree. Let a step declare its own per-leg rule (`home: (leg) => ...`). (2) `libexec/quaude-blobulate.js` writes the output with `await tjs.writeFile(out, total, { mode: 0o755 })`, in place; the engine install fixed the same defect at f3b6b16 (stage beside the target, then rename) because writing over a running executable's image truncates it. It bites when a running `clode-native` or quaude blobulates over ITSELF; it wants its own acceptance (a copy of the binary executing while it is rewritten, surviving).

Measured: `grep -n 'writeFile(out' libexec/quaude-blobulate.js` finds line 628, still the in-place write (2026-12-13).

#### Smaller build-graph leftovers (2026-09-21)

None is a correctness bug in what ships. (1) `defaultContext().engine` keys `.exe` off the HOST (`process.platform === 'win32' ? 'tjs.exe' : 'tjs'`) while `out` was re-keyed off the target; correct only because both Windows legs are MSVC-native, but a cross-built Windows engine would be refused by `checkOutputs`; one expression, wants a leg to prove it. (2) `checkInputs` throws before the trace-pushing try/catch, so a step refused on its inputs leaves no `build-trace.jsonl` entry. (3) Nothing sweeps a stale `.tjs.new-<pid>` if a build dies between staged copy and rename. (4) `entryPointGuard`'s `floor: 7` against 8 rules cannot bite. (5) `bundleOutputPaths` derives bundle names by regex out of `scripts/build/build-clode-main.mjs` but not the directory. (6) The `IDIOM` regex in `test/runtimes/tjs/build-tjs-boot.test.cjs` permits a trailing `#` comment no guarded site uses; a bare `node scripts/build-tjs.cjs` in `build-leg/action.yml` is caught only by gate 3 (`test/build/build-graph-ci.test.cjs`), so check its control still fires before narrowing either guard. (7) The mermaid blocks in `docs/build.md` were never rendered. (8) `BACKLOG.md:NNNN` line citations in code comments rot; cite headings. (9) A `pgrep -qf test/run.mjs` wait loop never terminates because the waiting shell's own command line contains the string; wait on a PID.

Measured: `scripts/build/build-graph.cjs:460` still reads `process.platform === 'win32' ? 'tjs.exe' : 'tjs'` for the engine path (2026-12-13).

#### The engine recipe does not hash the recipe (2026-09-21)

`scripts/engine-recipe.cjs` computes what an engine is made of but is not in its own `FILES`, so editing the LOGIC that decides what counts as engine source moves no hash and a cache can restore an engine keyed by the old rule. Same blindness as the cosmo-patches omission that cost 13 commits of red, one level up (the rule, not a source). Adding it is a one-line change with a 42-leg rebuild attached, so it wants a deliberate decision; the self-reference is not circular in practice.

Measured: scripts/engine-recipe.cjs's FILES list names PINS.md, the patches and six scripts, and not engine-recipe.cjs itself (2026-11-18).

#### Seams worth naming, and the node-shim is not extracted (2026-09-21)

Candidate seams, by closeness: `tools/depscan/` (already standalone), `test/guard.cjs` (read/scan/control/floor; 'a gate that cannot demonstrate its own failure is not a gate'), `scripts/canonical-name.cjs`, the Bun carve extraction (`libexec/bun-graph.cjs` + `extract-claude-js.cjs`), the reproducible-C-builds toolkit (`scripts/build/ar-determinism.cjs`, `scripts/build/file-prefix-map.cjs`), and the bootstrap resolver; `scripts/tjs-legs.mjs` stays internal because its value is its measured facts. Four of these are tools for PROVING THINGS ABOUT BUILDS YOU DO NOT CONTROL. Extracting the node-shim (11,767 lines / 32 modules, the smallest candidate) was argued and declined: its specifying corpus is this repo's 106k lines of tests, there is no second consumer, and 'implement all of Node' has no finish line. Revisit when a second consumer appears or the shim's conformance suite stops needing clode's fixtures.

No open claim: kept for the extraction ruling and its trigger.

#### linux-x64-glibc's documented ubuntu-22.04 does not build (2026-09-19)

`mod_spawn_sync.c` trips `-Werror=implicit-function-declaration` on `posix_spawn_file_actions_addchdir_np` for want of `_GNU_SOURCE`, which `scripts/build-tjs.cjs` never defines. Invisible because `ci-os` overrides the leg to ubuntu-26.04, so CI never exercises the `os:` the leg table documents for local dev. Close by defining `_GNU_SOURCE` for that translation unit (or correcting the table to the OS that is exercised).

Measured: `git grep _GNU_SOURCE -- scripts/build-tjs.cjs` finds nothing (2026-12-13).

#### The esbuild edge is still imperative: 16 of 18 bundles have no cmake edge from `src/js/**` (2026-09-19)

The cmake `OUTPUT`/`DEPENDS` rules cover `src/bundles/js/**` to bytecode, but only `internal/path` and `worker-bootstrap` are fed to `tjsc` straight from `src/js/**`; the other 16 pass through `esbuildBundles`, run imperatively by `--source-only`. `--build-only` refuses a stale tree via the recorded inputs manifest (`assertEsbuildInputsCurrent`), so the silent-drop consequence is closed, and no CI leg can reach the gap (guests receive a synced tree). Consequence for reading tests: `test/runtimes/tjs/tjs-bytecode-e2e.test.cjs` proves the `tjsc` DEPENDS edge, not that no `src/js/**` edit can be silently dropped. Closing it means declaring each `src/bundles/js/**` as an `OUTPUT` with its `src/js/**` inputs as `DEPENDS`, which needs a host-runnable esbuild on the build path.

Unmeasured. A build where a `src/js/**` edit reaches tjsc through cmake alone would measure it.

#### Unbuilt feature and tooling specs (2026-08-01)

Four threads have a spec in `docs/superpowers/` and no code. (1) Feature parity: image (`sharp`/libvips,
`docs/superpowers/plans/2026-07-15-image-sharp-spec.md`) and TypeScript (`Bun.Transpiler`, which still throws "not yet
implemented" in `libexec/bun-shim.cjs`; `2026-07-15-typescript-transpiler-spec.md`); neither is reachable from any test, so
quaude silently lacks them. (2) Comparative performance fixtures
(`2026-07-24-comparative-performance-fixtures.md`): a hermetic harness running the same bundle under quaude, naude and
claude so interpreter tax shows up as wall-clock and RSS ratios rather than guesses. (3) Universal cross-build Layer 1
(`specs/2026-07-25-universal-cross-build-compiler-free-quaude-design.md`): one clang/zig plus pinned sysroots replacing the
per-target toolchain zoo. (4) Target-matched assembly is paused by decision until daily-drive fidelity is trusted
(`specs/2026-07-19-target-matched-assembly-design.md`).

Unmeasured. These are unstarted designs; the specs name the first step of each.

#### Engine-recipe identity: no marker inside the engine binary (2026-08-22)

The published templates manifest now carries `recipe` and `libexec/clode-templates.cjs` compares it. What is still missing
is a `tjs` that can state the recipe it was built from, so `obtainEngine` could refuse a stale engine at fetch time rather
than CI catching it a push later. Inject it as a build-time `-D` through `scripts/build-tjs.cjs` and cmake, never in a
patch: the recipe hashes `engine/patches/*.patch`, so a patch containing the recipe is a fixed-point problem. An old
clode meeting a newer pack must still fail readably.

Unmeasured. Nothing reads a recipe from an engine binary today; a `tjs --version`-style probe would be the first
measurement.

#### `spike/quickjs/` is not a spike: separate the components (2026-08-23)

A directory named `spike/` holds load-bearing infrastructure: `PINS.md` (read by `scripts/build/build-clode-main.mjs`,
`scripts/release/build-templates-manifest.mjs` and `release.yml`), the engine patch stack, `atomic-shim.c`, and `qemu/` (used by
two CI actions). The patch stack is split across `engine/patches/` and repo-root `patches/` (the cosmo ones); that
split already let `libtjs-cosmo.patch` rot for 13 commits with no cache invalidation (patched over in a6fc3e8 by widening
the recipe's `FILES`). Candidate seams: one engine-recipe directory (pins, patches, shim, toolchain files), the VM rigs,
genuine spike residue (`results/`, `boot/`, `syntax/`, `probe.js`) split into "notes still cited" and "decisions already
made", and `tls-cacert-provenance.json`. The recipe identity is load-bearing in the tjs cache key, `templates-drift` and the
manifest stamp, so a careless move changes every engine hash and rebuilds every leg. Do not start without a plan.

Unmeasured. Direction only; the recipe-hash impact of a move is not measured.

#### Move the engine build to cmake, so building the engine needs no Node (2026-08-05)

clode runs without Node but still builds its own engine through `scripts/build-tjs.cjs` (about 4,900 lines of imperative
orchestration). The bytecode-regeneration half has moved into cmake rules (a declarative OUTPUT/DEPENDS rule makes staleness
inexpressible, which is what the dropped-patch incident `src/js/**` showed), but provisioning (cosmocc fetch, vendor
reconstruction and patch application), post-build hermeticity verification and artifact naming are still in JS. Shape: cmake
owns the build graph; something small that runs WITHOUT Node (quaude itself, or shell) owns provisioning and verification.
Constraints: 36 published run-targets including cross builds, cosmo and Tiger PPC; `scripts/tjs-legs.mjs` stays the one
source of leg definitions; the shipped-binary hermeticity check stays; out-of-tree local-disk builds (this tree is NFS).

Unmeasured. A direction; how much of build-tjs.cjs is still reachable only through Node has not been counted.

#### Build-working-dir isolation: concurrent builds still share one patched txiki source (2026-07-25)

Principle (user): cross-building many clodes and quaudes must not trample each other. Done: per-target `build/tjs/<token>-<arch>/`
outputs, an out-of-tree per-target cmake dir, and a reentrant `ensureCheckout` that resets the vendored source to the
pristine pin before `applyPatches` (`scripts/build/tjs-source-reset.cjs`; it also sweeps NFS `._*` turds). Still open: the reset
mutates the ONE shared `<tjs-vendor>/txiki.js`, so two builds at the same time on one box race on it. When
concurrent local builds are actually exercised, give each its own `git worktree` or `git clone --local` of the pin under
`<outDir>`, keyed like the build dir; CI is not exposed. Copy from pristine, never reset in place. Also wanted: audit
`build/` and in-tree scratch (`spike/`, `.matrix/`) for un-keyed working dirs, with `scripts/platform-tag.cjs` as the key.

The AppleDouble `._*` turds come from macOS 13+ stamping `com.apple.provenance` on every file written to the NFSv3 mount,
which has no inline xattr storage; copy-tool flags cannot stop it. Durable fixes are storage-side (NFSv4 named attributes
on the recent-macOS box, contingent on testing `touch probe.c; ls ._probe.c` on a v4 mount) or replacing NFS with
Syncthing. The reset already tolerates them, so this is hygiene, not correctness.

Unmeasured. The concurrent-source race and the NFSv4 xattr behaviour have not been exercised.

#### Store our versions more parallel to how upstream stores binary versions

Upstream keeps versioned binaries at `~/.local/share/claude/versions/<ver>` with a
`~/.local/bin/claude` symlink to the active one. clode's cache (`~/.cache/clode/<KEY>`) keys on the
provider binary — `<ver>` when the path encodes one, else `<basename>-<size+mtime>` — and stores an
`.extractor-sig` so a changed extractor re-extracts. The schemes aren't aligned. Want: make clode's
per-version storage mirror upstream's more directly (a `versions/<ver>` layout with an "active"
pointer), so it's obvious which extracted bundle corresponds to which upstream version, easy to GC
stale ones, natural to diff side by side. Relates to the extractor-fingerprint re-extract and the
cache-key logic in `bin/clode` (`cache_key`).

Unmeasured. A storage-layout direction, not a behaviour.

#### Cross-build everything twice, from two very different hosts, and diff (user, 2026-08-30)

A two-host differential encodes no hypothesis: it asks whether the output depends on something we claim it does not. It would have caught a darwin target fused from a linux carve (Bun folds `process.platform` at carve time), a host-engine staging merge that is not host-neutral, and host tools (`zstd`, `tar`, `gzip`, `sha256`) changing bytes. Compare per stage (provider carve, graph.json, merged graph, bytecode, built artifact) and report the first layer that differs; the first run will likely be an inventory of nondeterminism (timestamps, temp names, map order, absolute paths, tool versions), and that inventory is the round-one deliverable before it becomes a gate. Pick hosts for contrast: macOS/arm64 vs linux-x64-musl, ideally plus a big-endian host. Today only the engine objects (repro.yml) and the bc-le serialization have cross-host comparisons.

Unmeasured. Byte-identity of quaude artifacts across hosts has never been measured.

#### Build progress: per-step numerator (user, 2026-08-31)

Done: the build declares its steps (`scripts/build/build-graph.cjs`, run by `scripts/build/build-runner.cjs`, rendered in docs/build.md) and every step's elapsed time lands in `libexec/build-trace.cjs`'s durable record. Open: progress from inside a step. The denominators exist before the slow part starts (graph.json names ~1795 modules to compile, 173 assets, 33 cyclic groups) but are only reported in the past tense by `quaude-blobulate.js`; the TTY spinner still shows three labels. The runner deliberately does not fake a fraction, so steps must report progress themselves. Sequence it with any move of steps into separate programs. Also, `scripts/build/build-graph.cjs` does not name naude, so no single declared target builds both products.

Unmeasured. Which sub-step dominates a slow build; the build-trace record would show it.

#### Out-of-tree builds must be easy AND the default (user, 2026-08-28)

The checkout is on NFS where metadata operations are ~1000x slower than local disk (300 file creates 39.8s vs 40ms), which also poisons the tree (thousands of AppleDouble `._*` files, loose git objects because gc cannot repack) and contaminates every timing taken here as CPU. Ask: a build places every byte it writes on local disk by default, without an incantation like `CLODE_CACHE=/tmp/...`, and never writes into the checkout; a local copy of the inputs if source reads matter. Not shown done in scripts/ or docs/build.md. Related: "build-working-dir isolation".

Unmeasured. The NFS-vs-local timing was not re-taken; and where the default build writes today was not audited.

#### What language is the second half of the build? (2026-08-25)

Findings to keep: the quaude half (extract, graph, assemble, attest) already runs under our own engine with Node absent, so porting it to C would not advance no-Node-in-dev (Node lives in the engine build and the test suite); the driver's language is neutral for cross-building (canonical-LE is in the engine); a C port's real gain is linking libquickjs for in-process bytecode (BC_VERSION lockstep by construction) and ~0 startup on Mavericks (~30s today). The heaviest counterargument: `clode build --self` runs the shim on the engine on ~15 platforms every push and has found bugs nobody would have thought to test (SIGKILL as exit 0, cpSync dropping mode, the Haiku write deadlock). If ever pursued: split by volatility (C spine, engine-JS anchors and splices) and profile a Mavericks build first.

No open claim: kept as the written reasoning behind staying JS; not a todo.

#### What if clode were an orchestrator of small Unix programs? (user, 2026-08-31)

Not decided. Payoffs: legibility of the build's steps for humans and agents, and a per-step language question. Tax: Windows (shebangs inert, more process boundaries). Two build steps are already separate programs through an injectable spawn seam (the blobulate worker and `build-naude.mjs`); the obvious next candidate is the cyclic-group merge (a pure keyed transform, ~380s of a 6:52 build on arm64, cached to `graph-merged.json`). Questions to answer first: how a fleet ships as one binary (busybox-style multi-call), the interchange is files in a work dir not pipes, and each program's engine (anything emitting quickjs bytecode must run under the template tjs). Declared inputs and outputs are the value, not the boundary. Deciding measurement: on a Windows runner, time N spawns of a multi-call binary against the same N steps in-process; cheap way in is lifting the merge behind the existing spawn seam and seeing whether the step list, timing and dependency edge fall out.

Unmeasured. Windows per-spawn cost vs in-process; needs a Windows runner timing.

#### `MERGER_VERSION` is a hand-written literal, not a derived key (2026-09-02)

The cyclic-merge cache is keyed on `MERGER_VERSION` in `libexec/scc-merge.cjs`, bumped by hand. Change the merger and forget the bump, and every warm cache silently serves the old merger's output. Every other cache key in the build is derived from content, so this one is the odd one out. Closing it means deriving the key from the merger's own source, which invalidates every existing cache entry the day it lands.

Measured: `grep -n "MERGER_VERSION =" libexec/scc-merge.cjs` shows `var MERGER_VERSION = '15'` at line 63 (2026-12-13).

#### Build-trace `interpreter` field is a constant on the fused path (2026-09-02)

`libexec/clode-build.cjs` records `interpreter` on every build-trace line from `process.version`. Under a fused clode that comes from the node-shim, which hardcodes a version string, so a fused run is indistinguishable from a genuine node run in `build-trace.jsonl`, and timings across interpreters (the reason the field exists) get compared wrongly. Close it by recording the real engine identity on the fused path, or an honest "unknown".

Measured: `libexec/node-shim/modules/process.cjs:412` still says `version: 'v26.0.0'` and `libexec/clode-build.cjs:2466` still records `${process.release.name || 'node'} ${process.version}` (2026-12-13).

#### Merge read-back `JSON.parse` is unguarded (2026-09-02)

`libexec/quaude-blobulate.js` parses `graph-merged.json` with no try/catch, so a corrupt but fully-renamed file surfaces as an unhandled rejection rather than a named error. Low severity (the file is written atomically and a missing one is already reported by name). Wrap it the next time that code is touched.

Measured: `libexec/quaude-blobulate.js:363` `JSON.parse(dec.decode(mergedRaw))`, no try/catch (2026-12-13).

#### Concurrent extractors can still leave a sig naming the other's files (2026-11-21)

`libexec/clode-extract.cjs` now extracts to temp names and renames into place, sig written last (held by `test/build/clode-extract.test.cjs`). Still open and narrower: two extractors finishing at the same instant can each rename their own files and write their own sig, so the last sig can briefly name the other's files. A per-entry lock would close it.

Unmeasured. The residual window was reasoned from the code, never reproduced; two concurrent `clode build`s against a cold shared cache would exercise it.

#### Spawn cost: extract a build step into its own program only when seconds of work sit behind it (2026-09-04)

Measured by `scripts/probe/spawn-cost-probe.mjs` on Windows CI legs: about 107-119 ms per spawn on windows-amd64/arm64 versus about 36 ms on darwin-arm64, so a process boundary per module would roughly double a Windows build while one per phase (as `scripts/merge-step.mjs`) is noise. The ruling: extract a step when the work behind it is measured in seconds; keep fine-grained steps in-process.

No open claim: a placement rule kept so nobody re-derives it.

#### `lexicalCodeMask` EOF-backoff is O(m*n) on a pathological input (2026-09-12)

In `libexec/scc-merge.cjs` the `/*` branch scans forward to a real `*/` and, failing, backs off one character, so each `/*`-looking pair after the last real `*/` rescans the tail. Zero firings on the real corpus (masks byte-identical before and after), and this loop was once hand-optimised because it took two minutes under tjs. Fix when wanted: compute the position of the last real `*/` once (`lastIndexOf('*/')`) and skip the forward scan past it; `test/build-gates/lexical-code-mask.test.cjs` already goes red if the backoff changes.

Unmeasured. A crafted input timed under node and tjs would measure the cost.


## CI, gates and the test harness

### Now

#### Tests skipped everywhere and missing CI reports (2026-12-27, release-blocking)

CI 47773762552 had 252 of 4524 tests skipped everywhere on 2026-12-07, roughly 200 for a missing engine. The four suites in CI 52165717699 show a different set. [Skip classes](test/skip-classes.cjs) assigns four gaps through **2027-01-31**.

| Gap | Required job and evidence | Prior skips |
| --- | --- | ---: |
| baude-has-no-ci-job | linux-x64-blink runs builds, unpack, upstream with positive interpreter counts and soak | 83 |
| musl-loader-download | linux-x64-blink verifies real Alpine loader fallback | 1 |
| bsd-host-only | netbsd-x64-blink and openbsd-x64-blink run native host tools, OpenBSD also runs real ps/fstat | 2 |
| doctor-screen-gone | linux-x64-pty opens and dismisses the slash menu in a serial PTY | 2 |

The [CI gate](test/ci-gates.cjs) checks reports and outcomes through gates-ran-in-ci, including the skipped-everywhere check. Missing lists leave coverage unobserved. Retire each class after seeing its required passes on the named hosts. Track the twelve borrowed-login skips separately from F3.

Measured: test/ci/gates-ran-in-ci.test.cjs and local report mutations on darwin-arm64 exercised missing, skipped and failed evidence (2026-12-27).

Unmeasured. Actual Linux and BSD job results, guest identities and report uploads await CI.

### Next

#### Four ratchets CI taught on 2026-11-27 and 2026-11-28: what is not yet built

1. A guard that refuses a test env built by FILTERING PATH OUT with no replacement PATH (libuv and libexec/path-lookup.cjs fall back to /usr/bin:/bin, where an ubuntu runner has ugrep; fixed once in 2739c072 by an empty-directory PATH). Not generalised.
2. The midnightbsd leg depends on one mirror: cache the guest's packages keyed by package list and OS version, and say "upstream mirror unreachable" distinctly from a build failure; check the other qemu legs for the same single-mirror dependency.
3. Retry `upload-artifact` once in the producer, and make a consumer with a missing input artifact say "producer <job> did not upload <name>" before any cell or gate verdict (one dropped upload read as seven unrelated reds).
4. A guard that refuses a test spawning `providerBin()` / `CLODE_PROVIDER_BIN` as a program except through one shared "native that runs here at quaude's version" helper (interactive-render-diff and quaude-build each have their own).

Measured: midnightbsd.org timing out for the whole of 2026-11-27 while the leg failed in `mport install`; the ECONNRESET in run 46153156046's musl leg at 14:10:21Z and the seven failed jobs after it (2026-11-28).

#### upstream-drift.yml runs gates that no aggregator judges (2026-11-19)

release.yml is judged (gates-ran-in-release); upstream-drift.yml (daily and on dispatch) runs four `node --test` steps against `next` (text-probe-gates, shadow-writer-gates, rg-probe-gates, regexp-capture-census) under no reporter and uploads no gate list, so a probe gate that skips there is invisible. Same fix shape as release.yml: a manifest and an aggregator job.

Measured: `grep -c gates-ran .github/workflows/upstream-drift.yml` prints 0, and the file holds 4 `node ... --test` lines (2026-11-19)

#### Every-tool coverage: Phase A done; what is left (2026-11-21)

`every-tool-driven` (test/build-gates/tool-coverage-gates.test.cjs) counts tool x mode x engine cells (2166 over darwin-arm64, linux-x64-musl, netbsd-arm64): 363 claimed by a CI job and shown ran (ci.yml run 44892635437 on 7263c8b), 181 netbsd-arm64 DRIVEN-LOCAL from committed VM evidence (test/fidelity/evidence/netbsd-arm64.json via scripts/ci/netbsd-arm64-evidence.mjs; stale is a warning, red only at release), 12 not applicable. Open:
- Phase B (2027-01-15, 24 tools: WebFetch, SendMessage, LSP, ToolSearch, memory tools, TodoWrite, SubagentHandback, PowerShell, AskUserQuestion, Enter/ExitPlanMode, ProposeGoal, Monitor, ...) and Phase C (2027-02-15, 30 claude.ai/remote/MCP tools) exemptions go red on those dates unless driven or re-dated with a reason; the runner/relay tools' quarterly review falls 2026-12-31. The 5 sandbox Bash cells wait on a real `net.createServer` in the shim (also needed for SendMessage and ListAgents' self-address line).
- The NetBSD record's `attempts`/`priorFailures` live only in the working tree, so a checkout or fresh clone resets them unseen; compare against the last COMMITTED record and go red if they shrink at the same engine+quaude. scripts/ci/netbsd-arm64-evidence.mjs keeps no crash evidence in the guest (`ulimit -c unlimited`, `proc.$$.corename`, `gdb -batch -ex 'bt 40'` worked by hand).
- NETBSD-ARM64 INTERMITTENT SIGSEGV (2026-11-21) is fixed (quickjs-ng-job-realm-ref.patch, txiki-vm-context.patch; test/shim/node-shim-vm-job-realm.test.cjs), but unfiled upstream (quickjs-ng master and v0.18.0 lack it; cite Bellard's JSJobEntry.realm), and `import()` inside a vm context loads through txiki's loader where node throws ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING.
- Minor parked: live-checks' CONTROL_CALL regex misses assertFailsOnMissingOutputClaimingNoCell; tui-screen-script's 1500 ms settle window rests on one failure; builtQuaude() honours CLODE_QUAUDE; PHASE_A_CELLS still takes an ignored LOCAL_CELLS argument; the shim's fs.realpath and fs.mkdtemp ignore `encoding`.

Measured: test/build-gates/tool-coverage-gates.test.cjs with CLODE_PROVIDER_BIN at the darwin-arm64 2.1.283 carve: 363 claimed by a CI job, 181 driven-local, 1610 exempted, 12 not applicable, 0 neither (2026-11-21).

#### ccache ALL-MISS is cache-budget eviction, not keying (2026-09-21)

On 2026-09-21 the repository's Actions cache held 7.77 GB of the 10 GB limit, 89% of it four PR-ref entries (solaris VM image 4.8 GB on `refs/pull/52/merge`, cosmocc 815 MB, two haiku images 623 MB). Run-scoped ccache entries (6-8 MB each) are written once, evicted before the next run reads them, and so sit at the tail of the LRU; the keys and restore-keys are fine, so loosening them buys nothing. `scripts/ci/ci-ccache.sh report` now prints `actions/cache/usage` beside the verdict, which makes the cause visible. Still not done: (1) stop caching the VM images per PR ref (a PR-ref cache is unreadable from main), by saving them main-only or not on PR runs; (2) delete a PR's caches when it closes (`gh cache delete` in a `pull_request: closed` job). Until one lands, expect ALL-MISS.

Unmeasured. A CI fact from 2026-09-21; the latest ci-ccache line in a linux-x64-glibc run plus `actions/cache/usage` would re-measure it.

#### Suite flakes: shared vendor-checkout race, and one unexplained ccache mismatch (2026-09-19)

One unnamed full-suite failure (2172 tests, 1 fail, two clean reruns) was lost to piping the suite through `tail`; always capture full TAP to a file. Candidate mechanism: eight test files touch the one shared vendor checkout (`build-tjs-no-node`, `ccache`, `hermetic-guard`, `esbuild-edge`, `tjs-darwin-poll-fixup`, `tjs-bytecode-regen`, `tjs-bytecode-e2e`, `tjs-reproducible-engine`), four drive the real source phase, which RESETS it (`git checkout` + `git clean`, then patches and about 45 fixups), and `node --test` runs files in parallel, so one file's reset lands inside another's read (seen: `deps/wurl` absent, `project(tjs LANGUAGES C CXX)`, `src/mod_fs_sync.c` missing). Not proven to be the same flake. Fix shape: give each resetting test its own copy (as `test/build/ccache.test.cjs` and `test/runtimes/tjs/tjs-bytecode-e2e.test.cjs` do via `copyCheckout`) rather than a lock; a cp walk is not a snapshot, so verify with whole logs over several runs. Separately, once on darwin/arm64 `CLODE_CCACHE_ENGINE_E2E=1` reported ccache serving different bytes than a cache-off compile for `deps/mimalloc/.../options.c.o` (off differed; cold and warm agreed); not reproduced in two reruns; `OBJECTS_EXPECTED_VOLATILE` must stay empty, so do not allowlist it. The cache-off phase runs first over a freshly copied tree and is the suspect.

Unmeasured. Repeated full-suite runs with distinct log files, and `CLODE_CCACHE_ENGINE_E2E=1` on darwin-arm64 (three engine builds, minutes), would name these.

#### The suite skips instead of requiring a tjs binary (2026-07-25)

On netbsd11-arm64, 200 of 240 suite skips were "no tjs binary". tjs builds on every target, so skipping on its absence is
the same silent-coverage-loss anti-pattern the node-pty harness had (now built and required). The tests still carry
`skipUnlessTjs`-style skips (test/e2e/clode-native.test.cjs:110 and others). Wanted: a build-or-require step in `test/run.mjs`
(mirroring the node-pty path) and a loud requirement in place of the silent skip, turning the skips into runs.

Unmeasured. The skip count on a current NetBSD suite run was not re-taken; a run on the NetBSD VM would.

#### Cross-build matrix: two small guards still missing, and the pin-vs-bake question (2026-07-14)

North star (user): the matrix as reproducible, large, well-tested and reasonably fast as possible. NetBSD sources are sha
pinned, the templates cache keys on the recipe, and the m68k leg uses the generic NetBSD cross-file. Still open:

1. `.github/actions/build-leg/action.yml` still declares `cross-file` with `default: scripts/darwin-ppc.toolchain.cmake`, so
   an `exec=cross` leg that forgets the field inherits a PowerPC-Darwin toolchain and fails loudly but baffling. Make it
   `default: ""`, have `darwin-ppc` name its file, and fail the `exec=cross` step early with "leg <x> is exec=cross and
   declares no cross-file".
2. Cross legs declare `timeout` in seconds into `timeout-minutes: ${{ matrix.timeout || 90 }}` in
   `.github/workflows/tjs-legs.yml`: `3600` (the NetBSD cross fleet, others) and `1800` (linux-riscv64, linux-s390x) mean 60
   and 30 hours, so only GitHub's 6 h ceiling catches a hung leg. Renumber (3600 to 60, 1800 to 30, but measure first: NetBSD
   cross legs ran 50-71 min) and add a test that every declared timeout is within a sane band such as 5-360. Only the cpa
   amd64 guests derive theirs from measured history (`guestTimeout`).
3. Package-closure measurement (`.github/workflows/pkg-closure-probe.yml`): the pkg-family BSDs are heavy (freebsd 44 pkgs
   and 115 MiB, dragonfly 43 and 169 MiB); netbsd/IPS byte sizes, mport (no dry run), haiku's pkgman dry-run flag and omnios
   output were unmeasured. Do not decide pin versus bake on counts alone.

Unmeasured. The pkg-closure byte figures per leg, beyond the three pkg-family legs measured on 2026-08-27, were not re-read
from the latest probe run.

#### Our own package pins — stop betting a release on 13 third-party repos (2026-08-25)

Thirteen guest-VM legs install about five packages each (cmake, gmake, bash, node, git, plus omnios IPS spellings) from third-party repos at build time, so every release is thirteen bets that someone else's repo is up and still carries the version asked for. Repo outages have both failed legs (dragonfly "Avalon has no meta file") and hung them for 54-160 minutes (dragonfly, netbsd-amd64); per-leg timeouts now bound the damage but not the cause. Three shapes: a pin store of exact package files with sha256 populated by a separate job that may fail loudly (release builds install from pins only, a miss fails naming the package); a download cache (cheap, but a cold release still rides upstream); or pre-baking packages into an image layer we own (removes the install entirely; do not fork the builders, to avoid owing an image per new OS release). Pinning also buys reproducibility. Phase 1's measurement decides: run `pkg-closure-probe` (workflow_dispatch) and pick pin store vs bake vs cache from the closure sizes; do not choose before the numbers.

Unmeasured. Closure sizes per leg; the pkg-closure-probe workflow would measure them.

#### Nothing gates the gates — a guard that cannot fail (user, 2026-08-29)

Mechanism built: `test/guard.cjs` (`defineGuard`/`guardTests`, mandatory positive control, mutation proof); a baseline of unmigrated guards is tracked (UNMIGRATED_BASELINE 82, uncontrolled 28). Principles still to enforce: a scanner returning zero is broken unless a floor is asserted; a scanner must not count our own emitted code; the verdict records the interpreter; a slow gate's signal must not be destroyed by a fast one's cancellation. Open population from 2026-08-28/29: (a) `test/shim/node-shim-wall-tripwires.test.cjs` matches `require("fs").watch(` shapes upstream stopped emitting at 2.1.243 and is unaudited; (b) `native-builder-oracle` should be a required gate meaning the shipped artifact is broken; (c) no CI leg builds against more than one platform's graph (one extra build on the macOS leg closes it); (d) no leg carves a zstd row in a guest, since stage-provider minimises, so the shipped zstd spawn path has unit coverage only; (e) the live-TUI acceptance needs native Claude as control, so it cannot run on NetBSD/Mavericks/Haiku/illumos/sparc, where a control-free variant (assert an answer absent from the prompt) would; (f) any gate grepping the staged carve for a quote-bearing string is blind to the graph runner's escaped JSON, so sweep for others.

Unmeasured. Items (a)-(f) were not re-audited; guards-population output would show the migration count.

#### Run the suite under the engine, not just node (2026-08-25)

`npm test` is node:test run by node, so shim tests exercise shim logic in node, not behaviour on quickjs where it ships (the Haiku SIGKILL-as-exit-0 and write-deadlock bugs were found only by running ON the engine). `test/engine/run.cjs` and `harness.cjs` exist; the spike swept 199 files: 90 pass / 106 fail / 3 hang as a floor (~45-55% run as-is, ~20% need an injected node via CLODE_NODE, ~10% need loader work, ~15-20% should stay on node as the oracle). Open: finish the migration, run it in two labelled configurations (NODE_PATH unset = clode-native `buffer-lite`; pointed at the ext-dep closure = what quaude ships), and keep the harness to `test`/`assert` plumbing only (sabotage a shim function and watch the test go red). It also unblocks running a runtime-neutral subset on target platforms with no host Node (the netbsd11-arm64 case).

Unmeasured. Which test files run on the engine today; a count of files spawning tjs vs node would measure it.

#### s390x attempts the cross-build onto big-endian and throws the result away

The `linux-s390x-musl` leg's qemu-user level-2.5 (full blobulate + PONG) is "attempted, logged" and the leg is `soft-fail`, `smoke: 'version'`, release-tier only (see build-leg action ~1360-1385). It is exactly the operation canonical-LE exists to make safe, with its outcome discarded. Close it by asserting level-2.5 (or recording a measured bound the leg asserts against) and promoting the leg to the ci tier; this is the same item as the "published but not CI-gated" matrices entry.

Unmeasured. Whether qemu-user can carry the full blobulate; a level-2.5 log from the leg would say.

#### Rationalize the push-CI and tag-release matrices (user, 2026-08-25)

Done: every OS with a publishing leg is exercised on push (`CI_EXEMPT` in test/runtimes/tjs/tjs-legs.test.cjs is empty). Still open per leg: on 2026-08-25, 11 published legs were not in the ci tier (s390x-musl, x86-musl, armv7-musl, arm64-musl, ppc64le-musl, riscv64-musl, loongarch64-musl, netbsd-arm64, freebsd-arm64, openbsd-arm64, openindiana-amd64) and `linux-s390x-musl` still publishes without `ci: true`. The test checks the property by OS, not per leg. Wanted: a property, not a list: every leg with `publish` is in the ci tier and not `soft-fail`, any exception carrying a dated written reason in the manifest and asserted. The real decision is the owner's: pay the runner time (qemu-user and VM legs), stop publishing the ungated ones, or keep them with recorded reasons. This is why there is no per-push big-endian or 32-bit signal.

Unmeasured. The current count of published-but-not-ci legs; deriving it from scripts/tjs-legs.mjs legsFor('ci') vs publish would measure it.

#### Coverage that turns on and off with machine state (2026-08-25)

The instance (clode-watch gated 16 tests on the shared user store and skipped them all in CI) was fixed by making the gate mirror the code's resolution order. The class is open: at least eight test files gate on state outside the repo (`clode-deps`, `clode-paths`, `clode-watch`, `e2e-self_update`, `guard-subcommands-gate`, `e2e-ctrlz-tui`, `inspect`, `clode-resolve`), and `60 skipped` is a number that changes with the weather. Wanted: a skip census (print why each skip fired and where the gate looked), gates that mirror the code under test, a CI assertion on the skip count or set so coverage shrinking is a failure, and long-term a hermetic suite so the gates are unnecessary. No skip census exists in test/ or .github.

Unmeasured. Which of the eight run in CI today; a skip-reason listing from CI would measure it.

#### Two provider resolvers, only one pinned (2026-09-13)

`test/lib/provider-resolve.cjs` resolves the pinned version exactly. `test/lib/oracle-models.cjs`'s `resolveProviderBin()` is not pin-capped: with `CLODE_PROVIDER_BIN` unset it delegates to production's `resolveClaudeBin()`, i.e. whatever claude the operator runs today, so gates that stage through `stageProviderCli()` (e.g. `test/shim/shim-surface.test.cjs`) measure a different bundle on every box. `test/build/dep-closure.test.cjs`'s integration test is also not pin-locked. The symptom reads as a code regression (golden Bun-surface drift), which is why it keeps costing rounds. `test/run.mjs` exports a pinned `CLODE_PROVIDER_BIN` centrally, so only bare per-file runs hit it. Fix: make pin-resolution the only door for a test to obtain a provider, returning the pin or a SKIP naming both versions.

Measured: `git grep -n "pinnedVersion" test/lib/oracle-models.cjs test/build/dep-closure.test.cjs` finds nothing (2026-12-13).

#### `NATIVE_ONLY` holds a transient entry ('Organization policy') (2026-09-13)

`test/launcher/doctor-cli-parity.test.cjs` lists `Organization policy` in `NATIVE_ONLY`, a list defined as labels one side structurally cannot emit. It was only version skew (absent from the then-pinned 2.1.251/.252), and the pin has since passed it, so the entry now excuses a possible quaude regression forever. Fix: check a native-only label against the pinned bundle's text; present there and missing from quaude is a red, absent is skew excused with the pin recorded so the excuse expires. Immediate step: run the file at the pin (live-render gated, Keychain) and delete the entry if quaude emits the label.

Measured: `grep -o "Organization policy"` over the pinned 2.1.283 darwin-arm64 graph.json: 6 hits; NATIVE_ONLY at test/launcher/doctor-cli-parity.test.cjs:85 still lists it; whether `quaude doctor` emits it was not run (2026-11-18).

### Later

#### tools-local's native ListAgents answers without naming its session, in one batch of files (2026-12-07)

`native answers the Task 5 script as T5_NATIVE records` (test/fidelity/tools-local.test.cjs) failed twice under test/run.mjs beside the provider-resolve consumers: native answered ListAgents with the bare "No reachable agents." where the bundle prints the self line only when `de()` has a session name as well as a socket. What nulls the name was not found; it did not reproduce from a clean worktree. Candidate cause: native's socket directory /tmp/cc-socks-<uid> is shared with every Claude session this uid runs and the test's throwaway HOME does not cover it. The script now waits for a UDS listening or failure log and includes diagnostic lines on failure. Check those lines on recurrence. Quaude still has no messaging server and its separate “No reachable agents.” expectation stands.

Measured: two failures in that batch, both attempts, then no repro from a clean worktree (2026-12-07)

#### A fresh worktree on the NFS share arrives with a `._*` AppleDouble sidecar beside every file (2026-11-20)

A new git worktree under `.claude/worktrees/` on this NFS-mounted checkout held 999 `._*` files outside `.git` right after checkout. test/build/file-prefix-map.test.cjs and test/run.mjs's checkout guard then fail (a sidecar counted as a toolchain file; `build/._clode-...` reported as written into the checkout). The test now names AppleDouble sidecars as the cause; the checkout still needs `find . -name '._*' -not -path './.git/*' -delete`, and worktree creation has no sweep. The mount fix would remove the cause.

Measured: test/build/file-prefix-map.test.cjs, failing in a fresh worktree then passing after the sweep, and red by name with a planted `._netbsd.toolchain.cmake` in its scripts/ listing (2026-11-20)

#### Windows process-table claims have not run on a real Windows box (2026-11-19)

A Windows code path judged only off Windows, through fakes; each code comment that says so cites this entry (the backlog gate holds every UNMEASURED code comment to a BACKLOG citation): test/lib/proc-tree.cjs's CIM process table (pid, parent, user + kernel CPU, CreationDate) and the reused-pid filter, as test/lib/file-watchdog-sleeper.cjs and test/lib/tui-screen.cjs use it to kill a tree, and test/lib/cpu-bound-run.cjs to sum CPU.

Unmeasured. A windows-latest run of test/ci/file-watchdog.test.cjs's CONTROL (the sync hang's grandchild gone afterwards) measures it.

#### Ten agentic rows run the developer's own ~/.claude: fixed for suite and build; a quaude run still creates ~/.tjs (2026-10-04)

The suite and `clode build` now run under their own HOME/CLAUDE_CONFIG_DIR (test/lib/suite-home.cjs, test/ci/suite-home-hermetic.test.cjs; c9826cd for the build's PONG smoke). Left open: (a) a quaude RUN (not a build), and every Bash-tool `rg`, creates `$HOME/.tjs` (txiki's own home: localStorage.db) in the user's home where native creates no `.tjs`; (b) suite-home-hermetic is line-based (a `userInfo()` split from its `.homedir`, or a hard-coded real home path, slips through), and a standalone `node --test file` gets the suite home only through the four launch helpers that require suite-home.cjs, so a test spawning the bundle with none of them runs under the real home.

Measured: a `-p` turn of a quaude built from b4eb2f5 (darwin-arm64, 2.1.283 carve; throwaway HOME, canned mock) with TJS_HOME unset creates $HOME/.tjs holding localStorage.db only; native creates no .tjs (2026-11-18).

#### Four tests still let a global install choose their provider (2026-09-25)

Tests that discover a provider through env then `scripts/probe/find-provider.mjs`'s global npm root (not the pin) make the suite depend on what is installed globally. Four remain: `test/build/bun-graph.test.cjs` `providers()` (CJS-decode subjects exist only in the golden-shas store, 2.1.210/215/218; pin-scoped alone it would silently check nothing via `if (!checked) return`, so decide the CJS fixture first), `test/build/extract-bundle-format.test.cjs` `realProvider()` (either its subject is the pin, use `providerBin()`, or it is upstream and belongs to upstream-drift), and `test/build/graph-unserved-refs.test.cjs` and `test/build/make-min-provider.test.cjs` `providers()` (also add `resolveClaudeBin()` and want both CJS and split shapes on purpose). Closing each means pin-scoping through `test/lib/provider-resolve.cjs` or documenting why the ambient discovery is intended.

Measured: `git grep -l find-provider -- test` still lists all four tests (2026-12-13).

#### A gate measuring 'X twice' must assert that X ran twice (2026-09-20)

A gate whose cost is absorbed by shared mutable state (compiler cache, shared vendor checkout, warm `node_modules`, cached engine) needs a POSITIVE assertion that the work happened ('N compilations occurred'), and its control must exercise the observation apparatus, not just the judgment: `repro-double-build` once reported 'same bytes twice' while ccache served phase B from phase A. The work-count floor now exists in `test/lib/repro-double-build.cjs`; 16 expensive-observation test files were counted and the rest have no floor. The harness with a `VACUOUS` verdict (derive the set structurally from a require of `test/lib/engine-build-harness.cjs` plus `defineCapability`) stays shelved: take it only after the floor earns its keep in `ccache`'s gate.

No open claim: a durable rule for writing behavioral gates; the shelved harness is a design option, not a commitment.

#### The build graph's leg classification and CI's exec-mode step are not pinned together (2026-09-21)

`engineHomeForLeg` (scripts/build/build-graph.cjs) and `.github/actions/build-leg/action.yml`'s 'Resolve the exec mode' step classify the same 42 legs for different questions (which machine compiles vs which orchestration mode); they differ for alpine (graph: container, YAML: host, because the container bind-mounts the runner's filesystem). The comment no longer claims they are one rule, but nothing pins them: the YAML enumerates nine guest platforms while the graph treats any non-native, non-alpine, non-qemu guest as a guest, so a tenth guest OS added to `scripts/tjs-legs.mjs` without the YAML case runs `exec=host` in CI while the docs page draws it in a VM. Close with a gate walking all legs and asserting cross->container, qemu->qemu-guest, guest->guest, host->host except alpine, or derive one from the other.

Measured: `grep -rn engineHomeForLeg test/` finds nothing, and test/ci/ccache-ci.test.cjs only reads the exec-mode step's name (2026-12-13).

#### Per-leg reproducibility: 40 legs still unproven (2026-09-20)

The double-build gate (`test/lib/repro-double-build.cjs`, `test/lib/engine-build-harness.cjs`, manifest and ratchet in `test/lib/repro-verdicts.cjs`, weekly `.github/workflows/repro.yml`) ranks legs `unproven < known-not-reproducible < reproducible`; only darwin-arm64 and linux-x64-glibc are proven reproducible, the two Windows legs known-not-reproducible, the rest unproven. A recorded sha256 shows two builds in one run agreed, not a value a future run must re-match (the build path's content is baked in unless prefix-mapped). Next wiring, cheapest first: the three musl publishers (teach the runner to drive `.github/actions/guest`'s build twice; linux-x64-musl is a published artifact); the two Windows legs (natively built, reachable by `workflow_dispatch`, but the harness shells out to `find` and `cp` never exercised on Windows); then the 12 VM guests, 5 qemu-user musl legs, 14 tier-2 cross legs and cosmo (netbsd-mips64eb's double-build is about 4 hours); darwin-x64/x86/ppc are expected to pass and are unmeasured.

Measured: test/lib/repro-verdicts.cjs still sets `REPRODUCIBLE_BASELINE = 2` and `UNPROVEN_BASELINE = 40` (2026-12-13).

#### guards-population's classifier is not comment-aware (2026-09-18)

`test/lib/guards-population.cjs`'s scanner-shaped classifier matches `.includes(` and `assert.match` in raw bytes, comments included, so header prose that quotes those shapes is mis-classified; the same false positive was fixed by rewording five times (including `test/build/esbuild-edge.test.cjs`'s header). Fix: classify over `stripComments()`'d source (`test/lib/strip-comments.cjs`, already used by four tests). Going comment-aware may lower `UNMIGRATED_BASELINE`, and the ratchet requires a fall to be a deliberate re-cut, so do it and re-cut in the same change. Also still duplicated: the `tjsc` argv in the injected cmake COMMAND and `regenBytecodeArrays` (gated equal by `test/runtimes/tjs/bytecode-rule.test.cjs`); unify by having `--regen-only` drive `cmake --target clode_bytecode`, which touches the sparc CI path.

Unmeasured. Making the classifier comment-aware and re-cutting the baseline has not been tried; test/ci/guards-population.test.cjs reads the baseline.

#### `checkControl` cannot prove a MULTI-DETECTOR guard per-detector (2026-09-13)

`checkControl` in `test/guard.cjs` passes a guard's control when `findings.length > 0`, and findings are an unlabelled
`string[]`. A guard with several independent detectors (`no-fuse-vocabulary`, `no-retired-spellings`,
`clode-build-delegates-blobulate`) can therefore lose one detector with its control still green. Proven 2026-09-13: deleting
the filename branch from `scanForFuse` left `guard control: no-fuse-vocabulary can fail` passing. The gap is in
`test/guard.cjs`, not in any one gate, so no gate should work around it.

Two shapes would close it: (1) `control()` returns a list of named cases and `checkControl` requires each to produce a
finding; (2) `scan()` returns findings tagged with their detector and `control()` declares which detectors it expects to
trip (stronger: it also catches the wrong detector tripping, but touches every guard's scan). Not urgent: today's contract
still catches a wholly blind scan. Worth doing before more multi-detector guards appear.

Measured: test/guard.cjs's checkControl returns OK on `r.findings.length > 0` (2026-12-13).

#### OPEN 2026-11-19 — test files outside the forced-win32 pass as AUDIT_PENDING (shrink-only debt)

`test/lib/forced-win32.cjs` leaves out any file whose require-closure spawns. The files listed in `AUDIT_PENDING_BASELINE` are
platform-sensitive and their own code spawns nothing; they are out only because a production module they require spawns.
The ceiling (`AUDIT_PENDING_CEILING`, 31 today, down from 38) only falls, and a new exclusion must state its own reason.

To clear one: read the file's tests and find every spawn reached through the production module. If all are injected seams,
add `// forced-win32: spawn-injected: <seams>` to the file so it runs under forcing (the preload's spawn trap makes the
declaration binding); if some are real, give it its own reason in `PRODUCTION_SPAWN_EXCLUDED`. Either way delete the name
from `AUDIT_PENDING_BASELINE` and lower the ceiling, then run `node test/lib/forced-win32.cjs --run <file>` on a POSIX host;
any red is a Windows-only failure in waiting. The current list is the array in `test/lib/forced-win32.cjs`.

Unmeasured. The remaining files have not been audited one by one.

#### Hermetic test execution — still open (one item)

`e2e-doctor-parity` test 2 is skipped. A strict native-vs-clode /doctor comparison reds on environment noise (Updates, Remote Control, the Keychain-writability warning, the section-title status glyph, wrapping from fake render deps), not on clode bugs. Wanted: a curated allowlist of ignorable areas that fails on anything else, as the upstream /doctor format-drift signal. Needs real render deps in clode's capture, glyph normalization in `doctor-parity.cjs parseScreen`, a wider allowlist, then un-skip. Validation needs live captures (Keychain dialogs per cycle), so batch it. Related: un-skip `test_tui` #60 once its per-project trust-state fixture is rebuilt.

Unmeasured. Test 2 is live-render gated (CLODE_LIVE_RENDER=1, touches the Keychain); not run here.

#### Nothing renders a diagram (open, 2026-08-30)

2.1.250's chart/mermaid/highlight assets were REFERENCED AND UNSERVED in every target ever
built, and no smoke caught it because those files are read only when something renders. We fixed
the serving and added `test/build/graph-unserved-refs.test.cjs`, which asserts the rows are SERVED —
but grep says nothing in `test/fidelity/` or elsewhere renders one. So the property that was
actually broken is still unverified: a row can be present and wrong (truncated, mis-decompressed,
wrong encoding) and every current gate stays green.

The fidelity harness is the right home — it already drives real turns against a real API. A turn
that asks for a mermaid diagram or a syntax-highlighted block, asserting the rendered output,
would close the loop the ratchet only half closes. Note this is also the honest answer to
"have our fidelity tests grown to cover diagrams?": no, they have not.

Unmeasured. No fidelity test renders a diagram; a turn that renders a mermaid/chart asset under quaude vs native would
measure it.

#### The deadlock guard cannot get scratch space on Windows runners (deferred 2026-08-31)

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

#### Write down the doctrine — propose a CLAUDE.md from this project's history (user, 2026-08-25)

The repo has real, load-bearing doctrine enforced by example, so it does not fire when it should (solve it portably, if we ship it CI gates it, every release OS is exercised). No CLAUDE.md is tracked. Task: mine the history and state the properties with the incident that earned each (CI tells the truth, any CI red is ours, one implementation per platform with a written reason for any branch, failure policy is part of the implementation, check the instrument first, every fix lands with its noticing mechanism, derive never declare, build fresh for fidelity, a rule enforced by example rots so gate the property). Two hazards: it must not become a second place facts live (point at the gate, do not restate it), and every rule must carry its incident or it reads as a platitude.

Unmeasured. Whether the owner still wants a repo-level CLAUDE.md or the memory files serve.

#### `naude-assembler-closure` is blind to a dropped LEAF member (2026-09-04)

The list of libexec/scripts members materialized into a fused builder (now in `libexec/quaude-blobulate.js`) is guarded only against an un-carried sibling require. A dropped leaf member (nothing relatively requires it, e.g. `merge-step.mjs`, `sea-sign.cjs`) leaves the test green and fails later as a `--self`-fused build dying at `tjs.spawn`. Closing it: a mutation test that removes each member and asserts the closure check goes red, or better, derive the list from what the worker loads.

Unmeasured. The 2026-09-04 mutation table (two leaf members blind) was not re-run against the list's new home; removing each entry in turn would measure it.

#### Live-turn gate has no control-free variant for platforms with no native reference (2026-09-04)

The [live comparison](test/fidelity/interactive-live-turn.test.cjs) requires macOS, a lendable login and a completed pinned native answer before building quaude. A quota menu on either turn leaves the comparison inconclusive. An empty live recording exits unsuccessfully and preserves prior evidence as historical. A measured failure replaces the prior result. Hosts without native still need an independent rendering check.

Measured: test/e2e/borrowed-login.test.cjs with synthetic credentials and loopback PTYs and test/fidelity/matrix/rigs.test.cjs with temporary records on darwin-arm64 (2026-12-27).

Unmeasured. Real login, quota and fresh live comparison remain pending.

#### Guard migration is proven per-file, not per-claim (2026-09-05)

`test/lib/guards-population.cjs` counts a `*.test.cjs` as migrated once it holds one `defineGuard()` call and then stops looking at its other `test(...)` bodies. Example: `test/ci/release-gate-globs.test.cjs` registers a guard and ships a second test with four scanner-shaped regex assertions that have no control and no floor. So "N files migrated" overstates what is proven. Closing it: one guard per property, or teach the sweep to classify at test-body granularity.

Unmeasured. The per-claim gap was not re-audited; a sweep listing test bodies with `assert.match`/`.test(` in guard-bearing files that lack their own control would measure it.

#### Production build gates: 27 gate-shaped files still have no positive control (2026-09-12)

Phase 5b put registered guards under `test/build-gates/` and a production-gate sweep over `libexec/` and `scripts/` in `test/lib/guards-population.cjs`. Controlled means one file has at least one controlled gate, not that its throw-sites are controlled: `libexec/clode-fuse.cjs` (now clode-build) had 17 throw-sites with 3 tripped by a control, `scc-merge.cjs` had 7 with none, including `assertNoRenamedFixedNames`, the "THE RATCHET" that caught a shipped merge renaming 336 property keys. Biggest uncontrolled names: `scripts/probe/apicheck.mjs`, `libexec/extract-claude-js.cjs`, `libexec/bun-shim.cjs`, `scripts/build-tjs.cjs`, `scripts/probe/bundle-shape.mjs`, `scripts/release/templates-drift.mjs`, `scripts/ci/upstream-drift-check.mjs`. Some of the 27 are false positives that want a reasoned `PRODUCTION_GATE_EXCLUSIONS` entry. Blind spots: no input half, and a gate whose refusal happens in another file is invisible.

Measured: `UNCONTROLLED_GATE_BASELINE = 27` and `GATE_SHAPED_FLOOR = 34` in test/lib/guards-population.cjs (2026-12-13).

#### "Required gate" does not mean branch protection here (user, 2026-09-05)

`main` has no branch protection or rulesets, on purpose: the user works push-to-main and protection would take that away. So "required" for a CI job means its failure must say what it means (`native-builder-oracle` emits `::error title=SHIPPED ARTIFACT BROKEN::` only when its build or oracle step failed, a quieter warning otherwise), not that GitHub blocks the merge. A check that genuinely cannot be merged past is a different request with a real cost and needs asking.

No open claim: a ruling kept so nobody re-derives "required" as GitHub-required.

#### Cancellation follows the ModernMavericks family rule (2026-09-12)

Push-to-main builds override each other; release builds never do. `ci.yml` cancels in progress unconditionally (it cannot publish); `release.yml` puts every tag push and dispatch in its own group so it is never evictable. Known residual: concurrency resolves at run level before the `changes` classifier sees the diff, so a docs-only push can cancel a code run and the replacement carries less signal; recover with `gh run rerun <id>`. Workflow-level `paths-ignore` is rejected on purpose: a wrong entry in a declared list silently suppresses CI on a code push, while `changes` is a derived, fail-open classifier. Re-open only if the residual is observed to bite, and then with a derived group, not `paths-ignore`.

No open claim: a ruling kept for the rejection of `paths-ignore`.

#### The production-gate sweep's end-to-end path has no standing test (2026-09-12)

Pieces of the sweep are tested on synthetic inputs, but walk, classify, map controls, ratchet over a tree that contains an offender was demonstrated once by hand. Needed: parameterise `discoverProductionFiles(root)` and `sweepProductionGates({ root })`, then plant an uncontrolled gate (hoisted-const regex plus `throw new Error(`) in an `fs.mkdtemp` fixture and assert the ratchet reports it above baseline.

Measured: `function sweepProductionGates()` takes no arguments at test/lib/guards-population.cjs:1272 (2026-12-13).

#### PATTERN: five instruments, one mistake - a loose match where an exact one was meant (2026-09-13)

Five scanners (fuse-word regex, no-fuse gate matching its own header, classifier reading comments, POSIX literal vs `path.relative()` on Windows, `help.includes(name)` matching `CLODE_TJS` inside `CLODE_TJS_PIN`) each compared a string against a corpus containing strings shaped like it, and each was green for the wrong reason. Rules that would have caught all five: compare identities not text; exclude the instrument from its own corpus or strip comments; normalise paths to POSIX at the boundary; prove the match fails on a near-miss.

Still open: `test/e2e/e2e-man.test.cjs` has bare unanchored matches (lines 38, 42, 46, 50: `CLODE_CLAUDE_BIN`, `CLODE_CACHE`, `CLODE_LIBEXEC`, `CLODE_NODE`; `CLODE_NODE` is a prefix of other names). No live hole today, but a future superstring name would supply one. Fix the shape, not the lines.

Measured: `grep -n "assert.match(man, /CLODE_" test/e2e/e2e-man.test.cjs` shows four bare matches at lines 38-50 (2026-12-13).

#### Phase 4b follow-ups (2026-09-17)

Filed with the hermeticity verifier (`tools/depscan/depscan.c`, `scripts/build/depscan-verdict.cjs`): (1) cache-hit legs now need a host C compiler for the depscan step, and the windows-arm64 generator question (an env-supplied cross compiler is invisible to the `build-depscan-host-native` guard); (2) static legs write no CI summary line; (3) `WAS_BLIND` in `test/build/depscan-legs.test.cjs` is declared rather than derived, so a leg silently gaining a cross-file is missed; (4) that file's source-scan gate has no `control()`; (5) three comment-stripping tokenizers exist (`test/lib/strip-comments.cjs`, `test/lib/source-scan.cjs`, a copy in `test/build-gates/lexical-code-mask.test.cjs`) with no map of which to use. Also, ELF detection rests only on `DT_RPATH`/`DT_RUNPATH`, so `-DCMAKE_SKIP_BUILD_RPATH=ON` would blind it with no test going red.

Unmeasured. None of the five was re-checked against current CI or code; the first release run after depscan landed would answer (1) and (2).


## Platforms

### Next

#### Tiger, first run from the released asset: three walls before quaude exists (2026-11-26)

Driven on the Intel Tiger VM (10.4.11) from the v0.20261125.1-era universal asset. Open:
1. The universal asset does not start on a 64-bit Intel Mac running 10.4 (or 10.5): the kernel picks the x86_64 slice, linked for 10.6 (`LC_DYLD_INFO_ONLY`), and Tiger's dyld refuses it (`unknown required load command 0x80000022`); the i386 slice is correct (the blob is located by absolute file offset, so `lipo -thin` breaks it). Choose an x86_64 slice with a 10.4 floor link, or keep 10.4/10.5 Intel off x86_64 another way, plus a gate reading every slice's load commands against the asset's stated floor (test/build-gates/macho-floor-gates.test.cjs reads minos only).
2. Fixed in code, not yet re-run on Tiger: sha256 through `tjs:hashing` (no host sha256 tool) and the engine's fork/exec errno (txiki-spawn-sync-fork-errno.patch, so absent codesign reads ENOENT). Needs a darwin-x86 build from them.
3. Code compiled only into no-exec legs (darwin-x86, darwin-ppc) is run by nothing; a scripted Tiger smoke (engine spawn, ENOENT, tjs:hashing, `clode --version`) the VMs can run on demand would close that class.

Measured: each wall above, on the Intel Tiger VM (2026-11-26); the PowerPC Tiger VM and whether a quaude built there keeps a login were not measured.

#### Cosmopolitan APE leg — run coverage on the other hosts (2026-07-28)

The cosmo leg ships (`clode-<ver>-cosmo.com`, unsigned, built on ubuntu; engine/patches/cosmo/libuv-cosmo.patch and engine/patches/cosmo/libtjs-cosmo.patch are the port). What is open is the claim it exists for: one fat `.com` that runs natively on every host. The leg declares eight run-targets in `scripts/tjs-legs.mjs`; only cosmo-macos-aarch64 (floor 4/6, driven by hand) and cosmo-linux-x86-64 (G7, the build host's PONG) have fidelity rows. As of 2026-12-13 `smokeOn` also runs the same `.com` through a full smoke (build a quaude, PONG, MCP transports, rg inventory) on macos-latest and windows-latest every push, but that earns smoke, not the six FLOOR_ROWS, so those tiers stay 0.

Never run anywhere: cosmo-linux-aarch64 (a native arm runner leg already exists), cosmo-macos-x86-64 (no x86 mac runner in the repo), cosmo-freebsd/openbsd/netbsd-x86-64 (vmactions guests already boot for other legs). Open questions, stated as questions: does the APE exec under each BSD's /bin/sh without an APE loader; does OpenBSD's W^X mount option let it run at all; does the interactive TTY path work on the Windows console (the one cosmo TTY bug found, the libuv reopen-skip, was found on macOS only); does Gatekeeper treat the unsigned .com differently on x86-64 macOS. Closing it means a floor-row run per host, recorded in test/fidelity/RESULTS.md, which `floorCoverage()` turns into a tier.

Unmeasured. Floor rows on the six run-targets above; each needs that OS actually executing the .com.

### Later

#### Bun.secrets on Windows: quaude keeps credentials in the plaintext file where native uses Credential Manager (2026-12-08)

Only a win32 carve reaches `Bun.secrets` (2.1.337: 5 get, 5 set, 12 delete; native's `windows-credman` store, chunked under one service name). Upstream feature-detects it and falls back to `~/.claude/.credentials.json`, so quaude on Windows works but a token native put in Credential Manager is invisible to quaude. To close: `Bun.secrets` { get, set, delete } over CredReadW / CredWriteW / CredDeleteW as an engine binding, refused by name elsewhere, recorded as a reviewed win32 carve delta in test/shim-surface/golden.json (`_carve_deltas`).

Measured: scripts/ci/every-carve.mjs 2.1.337 win32-x64, its call sites read in the decoded graph (2026-12-08); not driven in a turn.

#### External commands: which fall back and which are fatal when missing (or too old)

Rule: FALL BACK when a system tool can answer correctly, even slower; FATAL (refused, saying what to install) only when a wrong answer is worse than none; both MISSING and PRESENT BUT TOO OLD count. Done: grep/find shadows fall back to the system command with no ugrep/bfs (libexec/bun-shim.cjs), and a too-old `security` takes upstream's plaintext store (KEYCHAIN_PRELUDE). Open: (a) curl on Tiger (OpenSSL 0.9.7 cannot speak modern TLS: /doctor's update check says `tlsv1 alert protocol version` while quaude's own engine TLS works); (b) jq absent (the model falls back to perl; the table should say so); (c) quaude's `rg` still refuses without ugrep; (d) the one per-command table (use, cost of missing, verdict) and the "check all external tools" subcommand the user asked for (clode, quaude, or both) that reports it from the same source.

Measured: each case, in quaude-2.1.332 on the Intel Tiger VM (2026-11-27).

#### windowsProcessPin is absent: taskkill /T /F by bare PID can kill an unrelated process tree (2026-11-21)

2.1.330+'s Windows killProcessTree pins the target (`Bun.ant.windowsProcessPin(pid)` holds a handle so the PID cannot be recycled) before `taskkill /PID <pid> /T /F`. Under quaude the member is absent (KNOWN_BUN_ANT in libexec/inspect-claude-bundle.cjs), so taskkill runs by bare PID: if the target exits and Windows recycles the PID first, `/T /F` kills an unrelated process and its tree (a narrow window, as in every pre-2.1.330 build). Close with a C primitive (OpenProcess(SYNCHRONIZE|PROCESS_QUERY_LIMITED_INFORMATION) in a handle table, CloseHandle on unpin) behind bun-shim's `Bun.ant.windowsProcessPin` / `windowsProcessUnpin`.

Unmeasured. The race needs a real Windows box that recycles a PID between the pin and the taskkill; read from the win32-x64 carve's killProcessTree only.

#### txiki-sync-fs.patch's Windows branches: what a Windows run must still confirm (2026-11-21)

All per-platform branches in mod_fs_sync.c are gone (test/shim/sync-fs-one-implementation.test.cjs). Open: rows for the CRT-open cases found by ci 48034772902 (a directory opened EACCES where node reads EISDIR, unlink of a directory link or junction, rmdir of a file EINVAL) await the next Windows run. And node-shim's fs.realpathSync/realpath call the engine's realpath (GetFinalPathNameByHandleW: on-disk spelling, 8.3 names expanded) where node's own is a JS lstat/readlink walk that keeps the caller's spelling; on Windows the two may disagree for an 8.3 or differently-cased path. If a Windows run shows it, port node's lib/fs.js realpathSync walk over lstat and readlink; do not guess.

Unmeasured. No Windows run has compared realpathSync over an 8.3 or differently-cased path, a junction, or a positional read racing a second fd user with node's.

#### What the NetBSD spike (2026-09-26) and the grep-native work left open

The three spike bugs and the grep-native plan are closed. Still open, each carried from 2026-09 to 2026-11 measurements:
- FIND_WITHOUT_ONIGURUMA (libexec/bun-shim.cjs; a bfs lacking `-regextype` runs `find` with `-S dfs` alone): it refuses a literal `-regex`, `-iregex` or `-regextype` operand (`find . -name -regex`) as though it were a primary; fails loud (rc 1), never wrong. Telling a primary from an operand needs find's grammar. The real-bfs find-semantics rows (test/launcher/shadow-upstream-flags.test.cjs) skip on the dev Mac (no Oniguruma) and CI (bfs 3.1.2), last passed on NetBSD 2026-09-27; nothing runs them daily.
- rg: speed (`-l e` over this repo 2.5 s vs 35 ms; `\w+` 11.5 s vs 0.66 s; `-U -c` over 130,000 blocks 5.1 s vs 40 ms; a Pike VM at ~1 us/byte; ugrep stalls on some prefilters over a 5 MB line); names that are not UTF-8 refuse the search (needs a bytes readdir/open in the engine); RG-HELD-FD still refuses a held FIFO or device; error text is musl's on the static musl engine (74 of errnos differ) and libuv's under naude; Windows unmeasured (walk joins with `/`, hidden attribute, FormatMessageW text); -j1's grown line buffer not modelled; ENOBUFS in sync ugrepMatches reads as "could not be run", ARGV_BUDGET omits the pattern (Windows 32,767-char line).
- Engine/shim: tjs's TextDecoder drops every U+FEFF in decoded text (shim `readFileSync(p,'utf8')` loses them; `ignoreBOM:true` keeps them); on big-endian hosts `OP_regexp` recompiles LE literals on every evaluation and `js_re_recompile_le`'s native-vs-LE guard tests the wrong quantity (an LE literal of length 65536 is misread as native) (quickjs-ng-canonical-le-bytecode.patch).
- NetBSD: a token on a PIPE fd cannot be read (fstat shows neither FIFO nor socket, no /proc); the carve's hardened `pP` open refuses every file; the TUI's startup `npm config get prefix` dumps node.core; the TUI painted 17-45 s late under load on the Linux guest (cause not found); the carve note says "will report itself as linux" where only the carve's folded branches are.
- Probe: scripts/probe/floor-probe.mjs without `--bundle` reads deps/claude/package.json (version 0.0.0); default it to the staged provider's version; every run-target's B1/B4 rows before 2026-09-26 still need a re-drive (test/fidelity/RESULTS.md carries the dated note); over ssh the probe needs the applets on PATH.

Unmeasured. None of the above was re-driven on 2026-12-13; each is read from the older measurements. Unverified, check before acting: an unhandled rejection with no listener exits 0 under node-shim where node exits 1, and a throw in a raw-timer callback does not reach process.on('uncaughtException').

#### Bun.secrets (Windows Credential Manager): accepted absent, implementation later (2026-09-24)

Only the win32 carve references `Bun.secrets` (credman backend), used only when `CLAUDE_CODE_FORCE_WINDOWS_CREDMAN=1` or the growthbook flag `tengu_windows_credman` is true; otherwise credentials are the plaintext file, as native `claude.exe` does by default. Absent is inert (upstream's probe turns the backend off), reasoning recorded in `libexec/inspect-claude-bundle.cjs` (KNOWN_BUN / ACCEPTED_MISSING_BUN). The one real divergence with the flag on: native's first credman write deletes the plaintext file, so a user who logged in with native reads 'Not logged in' under quaude. Do NOT stub it: a stub whose `get` resolves switches credman on while storing nothing.

To close: advapi32 `CredReadW/CredWriteW/CredDeleteW` (`CRED_TYPE_GENERIC`) as a tjs C primitive patch (ffi is off on the tjs legs; precedent `engine/patches/txiki-sync-spawn.patch`), Windows-only; target naming and blob encoding must match Bun's, proven by a both-ways round trip against native `claude.exe` with FORCE=1 on a Windows runner; a Windows twin of `test/e2e/credential-store-attempted.test.cjs` as the acceptance. Class fix: have the ubuntu suite also carve and inspect the win32 and darwin providers so platform-only surface shows on every leg.

Unmeasured. The win32-carve counts (22 `Bun.secrets` + 2 `Bun?.secrets` in 2.1.251 and 2.1.278) and credman behaviour need a win32 carve and a Windows box.

#### ccache is declined for MSVC until someone proves it (2026-09-19)

The windows-latest image ships ccache (Strawberry Perl), so it may once have been the launcher for MSVC `cl.exe` on a release-publishing leg. It is now declined: `UNTRUSTED_COMPILERS` (`cl`, `clang-cl`) in `scripts/build/ccache-launcher.cjs`, decision logged on every build (`build-tjs: ccache: ...`), guarded by `ccache-declines-untrusted-compiler`. To enable it again: on a real Windows box, a cold build, a warm rebuild and byte-identical objects with a full-coverage ccache stat line, then remove the `cl` entry. Also unwatched: the `build-tjs: ccache:` line on a windows-amd64 CI run (it should say `declined`), and the `compiler=cmake-default` blind spot (a future toolchain file selecting an MSVC-mode compiler from inside the file would not be caught).

Unmeasured. ccache under MSVC needs a Windows box (cold build, warm rebuild, byte-identical objects).

#### Archive determinism: Windows unsolved, NetBSD engine and cross archivers unmeasured (2026-09-19)

`scripts/build/ar-determinism.cjs` probes the archiver cmake will actually use and sets `CMAKE_C_ARCHIVE_CREATE/APPEND/FINISH` (`qcD`/`qD`/`ranlib -D`) with no platform branch; NetBSD's GNU ar 2.42 is built without deterministic archives, and `ranlib` re-stamps what `ar -D` zeroed. Still open: (1) a real NetBSD ENGINE double-build (only the archive grain was proven, on a NetBSD 11 guest); (2) the two Windows legs build with MSVC `lib.exe` (no `-D`), but log `ar-determinism: FLAGS` for mingw's `ar` and then a `WARNING probed ... but cmake chose .../lib.exe`; the `FLAGS` line overstates what happened and the MSVC lever (`link.exe /Brepro`, lib.exe determinism) appears nowhere in the repo; any change to `scripts/build/ar-determinism.cjs` moves the engine recipe hash and rebuilds every leg; (3) the cross legs' archivers were never probed for real (read the first CI log line of each); (4) a toolchain whose `ar` takes `D` but whose `ranlib` does not would need `CMAKE_C_ARCHIVE_FINISH` set to `:`; (5) C only: a future C++ archive needs the CXX triple.

Unmeasured. The NetBSD engine double-build needs the NetBSD guest (slow under qemu); the Windows and cross archiver items need those legs' CI logs.

#### A host without zstd cannot `clode build` from a real provider (2026-08-29)

Since 2.1.251 upstream's embedded assets are zstd frames. CI no longer carves a compressed row inside any guest
(`scripts/probe/make-min-provider.cjs` decompresses on the runner), so the shipped zstd path (`libexec/host-provision.cjs`,
`zstdViaCli` in `libexec/bun-graph.cjs`) has no end-to-end coverage inside a real guest. A real user on NetBSD base (no
zstd; pkgsrc has it) gets an honest "install zstd or set CLODE_ZSTD" refusal. Open decision: a bundled decoder in the
engine, a fetched host applet, or leave the message. A CI leg that carves a real provider in-guest would restore the
coverage.

Unmeasured. A real in-guest carve (the sparc image has no zstd, unzstd or zstdcat) or a NetBSD base install would measure
what a user meets.

#### NetBSD 64-bit time_t: does our vendored libuv write post-2038 mtimes correctly? (2026-07-25)

Under the pkgsrc host node on NetBSD/arm64, `fs.utimesSync(f, new Date('2076-...'))` wrote 1940 (a signed 32-bit wrap),
the kernel stored it faithfully, so libuv called the old 32-bit `utimes` instead of the renamed `__utimes50`. That is a
pkgsrc node build defect, to be reported upstream. The part we own: clode's tjs vendors libuv and must compile against
NetBSD's 64-bit-time symbols or quaude truncates timestamps the same way. Verify with a post-2038 `utimes` round trip on a
NetBSD quaude and patch the tjs build if it fails.

Unmeasured. Needs the NetBSD VM: `fs.utimesSync` with a post-2038 date under a NetBSD quaude.

#### Windows: should the clode cache live under %LOCALAPPDATA% rather than %USERPROFILE%\.cache? (2026-11-19)

The update-guard directory (`<clode cache>/guard`, merged settings copies, possibly secrets) and the rest of the clode
cache resolve through `clodeCacheDir` in `libexec/clode-paths.cjs`, which is `~/.cache/clode` on every platform. On Windows
that is `%USERPROFILE%\.cache\clode`; in a roaming profile `%USERPROFILE%` is copied to the server at logoff while
`%LOCALAPPDATA%` is not, so the cache and the guard directory may travel with the profile. This is a question for
`clodeCacheDir` itself (one cache resolution everywhere), not for the guard alone.

Unmeasured. Whether the profile ACL keeps `%USERPROFILE%\.cache\clode\guard` private, and a real Windows quaude session
reusing one directory; an icacls row on windows-latest would measure the first.

#### Does MCP-over-SSE work on Windows? Unknown (2026-08-24)

The Windows legs once failed at the SSE probe, but d8a4f75 showed that was the quaude never launching (0.2 s elapsed;
extensionless `--out` plus a host node lacking `UV_PROCESS_WINDOWS_FILE_PATH_EXACT_NAME`), so no run has yet said anything
about the transport on Windows.

Unmeasured. Read the latest Windows leg's MCP-SSE probe log (about 45 s when it truly runs), or run it on a Windows box.

#### Known shipped-artifact bugs (2026-07-18)

Still open from this list:

- darwin-universal's i386 and ppc slices are `no-exec` in CI: clode by construction, never smoked on real hardware. The
  universal builder also embeds an all-four-slice fat template although only arm64 and x64 are real build hosts (cleanup,
  not a bug).
- `darwin-x86` carries `darwin-poll: true` (like darwin-ppc) as an unfalsified precaution: Tiger's kqueue event drop was
  ktrace-confirmed on ppc only, no i386 box exists, and the poll backend costs the leg `uv_fs_event`. When a 10.4/10.5 i386
  target is reachable, build it both ways and run the agentic differential; dropping the knob would show whether the Darwin 8
  defect is kernel-wide or ppc-specific.
- `net.connect`, `net.createConnection`, `tls.connect` and HTTP(S) `createConnection` work for client sockets. A custom connector with an omitted or null agent owns the route, including proxy selection. See test/shim/node-shim-net-client.test.cjs. The session adapter supports TLS over connected TCP or TLS sockets (test/shim/node-shim-tls-options.test.cjs). Older engines lack that adapter.
- The Node HTTP client accepts `lookup` and `family`. It still refuses `socketPath`, `localAddress`, unsupported TLS options and non-chunked Transfer-Encoding. It has no pool. A proxied HTTPS origin through its built-in proxy path still throws `ERR_SHIM_HTTPS_PROXY_UNSUPPORTED` (test/shim/node-shim-http-proxy.test.cjs). The built-in client still needs to use the engine’s TLS adapter on the CONNECT tunnel, as the WebSocket client does. SOCKS environment URLs are ignored with a warning.
- HardenedBSD, ReactOS, Tribblix and Hurd are the only vmactions platforms worth wanting (hardenedbsd first: a hostile
  exec/memory policy against our extract-and-exec of a template); none before the package-pinning work lands.

Unmeasured. HardenedBSD's behaviour and the i386 poll-versus-kqueue difference were never run; no such guest exists in CI.

#### Platform wishlist: NetBSD hard-arch tier and held frontiers (2026-08-27)

NetBSD hard-arch tier (cited by `scripts/tjs-legs.mjs:865`): **vax** (32-bit LE) was dropped because quickjs assumes IEEE
floats and VAX has non-IEEE F/D/G; the real fix is a soft-float IEEE mode in GCC's VAX backend (see
`docs/superpowers/specs/2026-07-24-ieee-double-on-vax-seed.md`). Deferred project: a `build.sh` "light sysroot" (DESTDIR from
`distrib-dirs` plus `make includes` plus runtime libs instead of a full `distribution`) so no leg builds userland it throws
away; dormant scaffolding exists as `sysroot-mode: light` in the netbsd-crossbuild action, METALOG and `includes` work, and
the open wall is `lib/csu` not building `crt0.o` standalone.

Paleo-POSIX host (macOS floor walk below Tiger 10.4 toward Jaguar 10.2) is held by user decision until Tiger is solid; the
libuv `posix-poll.c` backend now exists for old Darwin (`darwin-poll`), so the first step is whether poll(2) alone drives the
loop on pre-kqueue systems. MorphOS needs a libuv port (non-POSIX Amiga exec API) and is only revisited if a backend
appears; the hardware is covered by NetBSD macppc and m68k. Declined deliberately: almalinux, rockylinux, openeuler,
ghostbsd, nextbsd, opnsense (distro branding is not an axis; each leg is a standing tax). Unreachable, recorded as knowledge:
plan9, redox, riscos, blissos.

Unmeasured. A wishlist; none of these targets has been built or probed.

#### Which supported platforms actually ship a zstd? (open, 2026-08-30)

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


## Release and distribution

### Next

#### The shipped macOS arm64 floor was 14.0, not the 11.0 it is labelled (2026-11-20)

v0.20260831.1's arm64 slice and the bootstrap template engine `macos-11.0-arm64` (scripts/build/bootstrap-engine.manifest.json, templates-26.6.0-1a230d3, sha256 b8b05b31...) carry `LC_BUILD_VERSION minos 14.0`, so a macOS 11-13 arm64 Mac's dyld refuses them. The leg is fixed (a0a2d4e `'macos-min': '11.0'`; 95016d8 gates minos via scripts/lib/macho-floor.cjs and test/runtimes/tjs/tjs-legs.test.cjs). Open: re-pin the bootstrap manifest to an engine measured at minos 11.0 (it limits only which Macs can BUILD), and measure a published release's arm64 slice at 11.0 (v0.20261125.1 is the newest tag; not measured here).

Measured: HTTP range reads of the fat header and the arm64 slice's load commands, and otool -l of the downloaded release asset, captured into test/fixtures/macho-floor/ and refused by test/build-gates/macho-floor-gates.test.cjs (2026-11-20).

#### Make it structurally hard to ship a release without working authentication (user, 2026-08-28)

A quaude shipped that 401'd every turn on macOS because it never read the platform credential store; --version, --help, the mock PONG smoke and 38 legs were all green (the mock replaces the credential path, so it cannot see this). Done: `test/e2e/credential-store-attempted.test.cjs` asserts, with a positive control, that the client invokes `security find-generic-password` (darwin only; per-platform generalisation not done). Open: Gate 1. Shipping must be impossible without a recorded authenticated turn (real login, interactive-TUI turn with real tokens) against the exact artifact being tagged; the release job should refuse to publish absent that evidence, as it already refuses on a stale engine. It cannot run on emulated legs (no credentials may ever sit on a runner), so it gates the release on darwin-arm64, tied to the "Release acceptance" entry. Also: upstream's credential read swallows every failure, so our own smoke must not treat a silent fallback as success.

Unmeasured. Whether release.yml can verify an evidence record; needs a design for where the record lives and who signs it.

#### One version, one place to edit it (user, 2026-08-30)

The version is one fact in four places (`VERSION`, `package.json`, `package-lock.json` twice), bumped by hand each release; `test/build/version-single-source.test.cjs` asserts agreement rather than achieving it. package.json is `private: true`, so the npm-side version is metadata only. Preferred shape: one bump script that takes the new version, writes all four, and refuses a date that is not today (the "cut under the day it ships" rule is currently human memory); the existing test then checks the script ran. The alternative (stop mirroring, leave npm files inert) fights npm rewriting the lockfile. Decide on evidence of how often the lockfile regenerates here.

Measured: `cat VERSION; grep version package.json package-lock.json`: the version appears in VERSION, package.json and twice in package-lock.json, four places (2026-12-13).

#### Release acceptance with credentials and the naude build smoke (2026-12-27)

Decision (user, 2026-09-04): login-gated tests are not CI tests; a human runs them locally on a logged-in machine before tagging. CI proves the build, a human proves the product. Run:

    CLODE_LIVE_RENDER=1 CLODE_LIVE_ONLINE=1 node --test test/fidelity/interactive-live-turn.test.cjs
    CLODE_LIVE_ONLINE=1 node --test test/e2e/e2e-print.test.cjs test/e2e/e2e-tools.test.cjs test/e2e/e2e-assets.test.cjs
    CLODE_NAUDE_SMOKE=1 node --test test/runtimes/node/naude-smoke.test.cjs

Check the live TUI, print and tool turns, then the separate naude SEA build and boot. Check skips before accepting a result.

F3 uses a mock session. It checks opening, filtering and erasing slash-menu rows in both clients. Interactive `/doctor` became a model turn and the old parity test is gone. Use [CLI doctor parity](test/launcher/doctor-cli-parity.test.cjs) for the noninteractive check.

Measured: test/fidelity/stale-frames.pty.test.cjs and test/fidelity/interactive-session-diff.test.cjs passed 17/17 in serial PTYs on darwin-arm64 at 2.1.337 (2026-12-27).

Unmeasured. The historical login and doctor repaint symptoms, Linux F3 execution and release checks above remain open.

### Later

#### Release follow-up: fold the darwin legs into the one matrix (2026-07-27)

`.github/workflows/release.yml` still runs `leg (only: notdarwin)` plus a separate `darwin-slices` job so the
`darwin-universal` lipo can depend on the four slices. The spec (`docs/superpowers/specs/2026-07-27-release-followups-design.md`,
FU2) keeps the real Apple constraints (universal `lipo`, Mach-O ad-hoc signing, osxcross) and removes the `only:`
bifurcation and the bespoke `pack: true` flag. It is a cousin of the `ciOnly` release-versus-ci discrepancy that already
bit once. The release.yml comment at the split says what reverting it takes.

Unmeasured. Whether the folded matrix keeps the release gate's `needs:` edges intact was not tried.

#### Proactively steer the model toward clode's update path (system-prompt nudge) — deferred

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

#### Windows code-signing / Smart App Control — ship unsigned for now (2026-07-04)

Decision: ship `clode.exe` and the win32 `naude.exe` unsigned; revisit when a real SAC-blocked user reports it. Only Windows 11 with Smart App Control in Enforcement hard-blocks (SAC auto-enables only on clean/OEM Win11); Win10 and Win11-without-SAC get a bypassable Mark-of-the-Web warning, and CLI-fetched files (curl/gh/winget/scoop) carry no MOTW. Cheapest path when worth it: Azure Trusted Signing (~$10/mo, CI-native). Open item: the `signtool sign` wiring in `scripts/sea-sign.cjs` (today it only does `signtool remove /s`) plus a secret-gated step in release.yml.

Unmeasured. Needs a Windows 11 box with Smart App Control enforcing.

#### `man/clode.1` ENVIRONMENT trails the CLI surface by 7 names (2026-09-13)

`libexec/cli-surface.cjs` declares 18 `CLODE_*` names, all rendered in `--help`; the man page lacks `CLODE_TEMPLATES_MANIFEST`, `CLODE_TEMPLATES_BASEURL`, `CLODE_TEMPLATES_BLOB`, `CLODE_RELEASE_BASE`, `CLODE_TJS_PIN`, `CLODE_ENGINE_RECIPE`, `CLODE_ALLOW_FOREIGN_CARVE`, and documents 5 names the surface does not declare. Only the `build --out` default is tied between the two copies. Fix: derive or check the ENVIRONMENT section from the `env: [{name, doc}]` data in `cli-surface.cjs` (a gate requiring every declared absorbed name in the man page would go red 7 times today), together with the e2e-man bare-match sweep in the PATTERN entry.

Measured: `grep -c` of each of the 7 names above in man/clode.1 finds 0 (2026-12-13).
