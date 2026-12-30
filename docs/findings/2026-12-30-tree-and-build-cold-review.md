# Tree and build review · 2026-12-30

**December 28 baseline.** Main `bf7170ae` had 1,397 tracked files. The measured fidelity tree `b5dbc018` was 32 commits ahead with 1,404. Main CI run 52165717699 failed (Windows suite, Darwin oracle, Mac smoke and gate reporting, with Mac engine cancelled). The December 30 addendum updates the path counts and integration status. Results below cover seeded macOS 27.3 arm64 only. Other targets, universal assets and releases remain unmeasured.

## Decisions in priority order

1. **Complete the builder and protect the output.** A clean builder passed version and help, then failed building naude outside the checkout. The bundler installs postject in scratch. `libexec/quaude-blobulate.js` looks in the checkout and allows omission. `scripts/build-naude.mjs` failed loading the materialized module and left a 120,008,256-byte Mach-O at the requested path. That file was excluded. Reassembly after installing pinned postject 1.0.0-alpha.6 in the checkout succeeded. Require package.json, dist/cli.js and dist/api.js from the verified toolchain across host and guest handoffs. Validate early and publish only a completed file via same-directory rename. The workaround costs **4,844,726 installed bytes** and **1,395,951 gzip bytes**.
2. **Separate interpreter, compile output, prebuilt input and target template.** After removing generated outputs, the full graph rebuilt the engine yet embedded the re-signed interpreter override (5,862,352 bytes) instead of the fresh engine (5,896,496). Explicit template selection worked on assembly alone using a native stand-in. Check the embedded digest, including on cache hits.
3. **Stabilize SEA inputs before caching.** With fixed epoch and basename, quaude repeated exactly. Naude changed six bytes in the SEA main filename from a random directory suffix and 32 signature bytes. Stage0 embedded a checkout path and included an additional 8,576-byte npm lock in the tar. Quaude routes also differed in template signing and manifest identity. Compare routes separately. Test relative entry naming with a controlled working directory and preserve loading, notices and signing.
4. **Measure validated reuse next.** Two fresh output trees took 154.71 and 171.23 seconds. The warm build took 26.969 seconds and repeated every step. Require real input, toolchain and output checks before skipping. No time savings demonstrated.
5. **Keep standalone payloads.** No smaller equivalent deployment was demonstrated. Shared build inputs can remove duplicate provisioning work. A mandatory shared install cache would compromise independence. Study source maps, notices, diagnostics and template reconstruction separately before proposing byte changes.
6. **Keep runtime paths stable.** Add matching indexes in engine, blink and node that point to canonical pins, licenses, patches, builds and tests. Keep both provider pins at root. A nested layout would move 130 files and involve 84 direct and 192 broadly matched external referrers. Names alone change engine, naude and driver identities. Moving four more SEA inputs also changes quaude. Indexes need no moves.
7. **Separate QuickJS from classic.** Of 76 QuickJS files, 41 are rig files, nine are externally cited results and 26 are archive candidates. Moving names alone leaves identities intact. One comment rewrite in the tjs builder changed the recipe from `0b820c366469` to `b740ce73c4a8`. Coordinate hashed edits with necessary recordings. Separately correct the bytecode oracle root and require the tracked loader so a missing corpus cannot pass.

## Reproduction and accounting

Use two private tracked exports of `b5dbc018`, Node 26.15.0, npm 11.21.3, AppleClang 21, CMake Release, four jobs, ccache, default flags, private stores and copied seeded txiki 5133e8a4, QuickJS 7b5f588e and c-ares bc91829c. Use a private bootstrap equal to the compiled tjs and `SOURCE_DATE_EPOCH=1798442484`. Preserve and check provider basename `provider`, size 412399232 and mtime 1798170847 for the 2.1.337 fallback key. Use embedded Node 24.18.0. Acquisition archives were not revalidated.

Run `./build.sh`, repeat warm, then use the fresh engine as CLODE_TJS for `./build.sh --only clode.blobulate --needs assume` before and after `npm ci --prefix deps/clode --no-audit --no-fund`. Outside the checkout, unset engine overrides and run `"$BUILDER" build naude --out "$OUT/naude"` and `"$BUILDER" build quaude --out "$OUT/quaude"` with both provider overrides pointing to the copy. Compare `node scripts/stage0.mjs build naude --out "$OUT/naude"` and its quaude equivalent in the second export. Use mock-only loopback, deny credential access and give each version smoke a separate empty directory, PATH and home without overrides. Successful builds passed PONG and attestation. Versions were 0.20261125.1 and 2.1.337.

| Native route | Installed bytes | gzip -n -9 proxy | SHA-256 |
|---|---:|---:|---|
| Incomplete builder | 25162969 | 8391532 | 496423d1b2f5bae70236ec863a4fcc5e98153e2c6564b6ec65acff61af139cdd |
| Provisioned builder | 30007695 | 9787483 | ba0bd7112bb4868fae5f3ad58583b62bf9e96a3226394bda72df274455117499 |
| quaude | 121840445 | 48857357 | e605d99b9b2f2539a081c66b7192a78d481d1aecbea31a8709e2e91a76efe8bd |
| naude | 226321296 | 65219751 | 1bbf3f180655d76f9ecb00e0140bae837d8f0903461ef5b657372400741bccfa |

Verify indexed tjs trailer members and Mach-O SEA assets by digest. Count disjoint outer ranges once, with nested files as breakdowns only. The accounting fixture yielded 30 stored and 10 repeated bytes, zero repeated within either product when copies were split.

| Physical ranges in bytes | Provisioned builder | quaude | naude |
|---|---:|---:|---:|
| Signed engine or opaque non-SEA | 5862400 | 5862400 | 120229484 |
| Pristine template | 5896496 | 0 | 0 |
| Entry bundles, scripts and postject | 5491218 | 0 | 73273 |
| Shim and support including SEA signatures | 2193797 | 1790058 | 723160 |
| Graph, assets or runner | 0 | 103629777 | 94549378 |
| Dependencies including tar framing where present | 10348936 | 10348936 | 10742784 |
| Manifest and framing | 214848 | 209274 | 3217 |

Across all three, 469 shared whole-file digests account for 11,063,231 bytes per deployment after expanding the tar. Each has 8,736 repeated dependency bytes including 3,351 license bytes. Source maps occupy 6,228,605 bytes per product. The builder's engine and template share a nested 5,845,432-byte region. These measures overlap. All 4,297 quaude bytecode slices are distinct. Separately, extraction cache files total 183,937,627 bytes, naude's smoke cache 105,621,988 and build toolchain scratch 26,380,740.

**Decoder boundary.** Node 26 and 24 provide zstd. Tjs uses a verified host command while miniz handles deflate. The Bun shim lacks zstdDecompressSync and the Node shim lacks all eight zstd methods. The known frame produced 100 expected bytes. The project sequence check refused concatenation. Raw Node 26 and host zstd returned 200 bytes and raw Node 24 returned 100. All project paths rejected 16-byte truncation. Empty PATH blocked only tjs. Node 24 accepted a missing final checksum byte that Node 26 and host zstd rejected. Check bounded views separately and assert the loaded buffer implementation on replay. The zlib stream gap suite passed 7/7. Leave a pinned decoder to separate design covering licenses, offline builds, size, bounded streaming, platform tests, old engines and evidence.

## November review revisited

| Item | Status and evidence |
|---|---|
| 1 · CI | Open. Engine slices use the graph. Native, guest, cross and universal assembly still bypass it. Blink has separate Linux variants and BSD guest checks. |
| 2 · Documentation | Changed. Rendering matches, yet the runner is serial and even planning can resolve a bootstrap. Include txiki, submodules, separate c-ares, lockfile tarballs, simde, npm, stores and optional cross tools. |
| 3 · Time | Changed. Explicit epochs work and malformed input fails. Default still reads the clock. Fixed-epoch builders matched across paths. |
| 4 · Reuse | Open. All five steps repeated. |
| 5 · Inputs | Changed. Unexpected txiki patches fail ordering, QuickJS and lws extras enter it. All three altered recipe identity in fixtures. |
| 6 · Entry points | Changed. Vendor storage improved. Temporary scratch, newest-mtime bundle selection, incomplete freshness checks and stale help remain. |
| 7 · Pins and assets | Open. Txiki esbuild 0.28.1 and builder 0.28.2 have different consumers. Pin simde v0.8.2 by verified commit. Universal assembly combines four slices. |

## December 30, 2026 addendum

**Integration and CI.** Local merge `06f38047` combines `2480ab5a` and `b5dbc018`. Its 1,451-file tree `f826f20a` matches the tested preview. The last reviewed main CI run, 52165717699, failed at `bf7170ae`. Coverage on the merged revision remains outstanding.

**Local verification.** On macOS arm64 the full suite reported 5,774 tests, 5,516 passed, 258 skipped, zero failed and zero cancelled. Relative to the earlier baseline, 41 additional skips required Linux or BSD and six lacked inputs. Those six passed in a separate matrix run with all 69 tests passing and no skips. The forced Windows prefilter passed 562 tests across 49 files. Native Windows coverage remains outstanding. One `MaxListenersExceededWarning` reported 11 process exit listeners. The earlier baseline showed the same warning.

**Build inputs.** Relative to the December 28 measurements, 56 paths changed. Blink gained patches 0036–0061, including lift support. The other changes cover its build script, reliability notes and 28 test or fixture paths. Keep PIE enabled and translated libraries out of release assets. Node 26.15.0 and provider 2.1.337 remain pinned. The engine recipe, quaude, naude and driver identities matched the measured tree, including the captured input paths and digests. The rebuilt tjs digest matched as well. Product sizes, timings and smoke results above remain December 28 measurements. No additional savings were measured.

**Layout.** Nesting the runtimes now means 156 moves, 86 direct and 194 broadly matched external referrers. Retain the current homes. The 76 QuickJS and 79 script moves are unchanged. Twelve script paths affect the engine identity, one affects naude and three affect drivers. The test proposal now covers 600 moves including two new Blink tests and their shared harness. Of these moves, 24 affect driver inputs. Keep the 18 new nested Blink fixtures in place. Compare the 574 discovered test files, 49 forced Windows files and 127 shim selections by identity along with actual lane reports and skip reasons before any move.

**Coordination.** Restrict the shared blobulator edit to postject handling. Coordinate the build action with provisioning work. Protect classic sources, local scratch and shared test helpers. Keep moves separate pending owner agreement and evidence checks.
