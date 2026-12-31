quickjs-ng v0.17.0-33-g7b5f588 7b5f588e0f9b643e2996f291bfc861abeaceddc2 2026-10-30
# QuickJS-ng: txiki.js v26.11.0's deps/quickjs submodule (v0.17.0 plus 33 commits); moves with txiki, not on its own
txiki.js v26.11.0 5133e8a48d57d0634705915537247c8abcc4d6de 2026-11-01
# patches/txiki-tls-transport.patch adds __tjs_tls_session to this pin. It shares
# mod_tls.c's mbedTLS client configuration, verification and trust. The caller
# owns the byte stream, feeds at most 64 KiB and drains after each operation.
# txiki.js build: git clone --recurse-submodules --depth 1 --branch v26.11.0; then
#   cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j$(getconf _NPROCESSORS_ONLN)
# caveat: on AppleDouble-writing mounts, delete `._*` sidecars first (find . -name '._*' -delete)
#   or wamr's source globs pick up `._foo.c` files and the build fails.
c-ares v1.34.9 bc91829cce983a35ec01f5dbc05465858a3df469 2026-12-27
# c-ares: https://github.com/c-ares/c-ares.git, Node 26.15.0's resolver version.
# Source phase checks the tag's commit, exports it under txiki.js/deps/c-ares
# (including LICENSE.md) for offline guests. Static C library, configured by
# the target CMake toolchain on Windows and Unix. libuv owns socket readiness
# and timers, so no c-ares worker thread or system c-ares package is required.
anita 2.18 gson.org-tarball 2026-07-06
# anita: PyPI "anita" is an unrelated proof-assistant; install http://www.gson.org/netbsd/anita/download/anita-2.18.tar.gz
netbsd 10.1 cdn 2026-07-06
# netbsd: https://cdn.netbsd.org/pub/NetBSD/NetBSD-10.1/amd64/ ; guest PKG_PATH redirects to .../NetBSD/x86_64/10.0_2026Q1/All
netbsd-evbarm-aarch64 10.1 cdn 2026-07-06
# evbarm-aarch64: pre-installed image binary/gzimg/arm64.img.gz + netbsd-GENERIC64 kernel, HVF accel;
#   guest PKG_PATH .../NetBSD/aarch64/10.1/All redirects to .../aarch64/10.0_2026Q1/All
simde v0.8.2 71fd833d9666141edcd1d3c109a80e228303d8d7 2026-12-30 72b2c14a487560b7eb203795f2c2fead5c7499662e639944cca2a9bb19f09029
# SIMDe is header-only. The final field is SHA-256 of the unmodified archive
# from https://codeload.github.com/simd-everywhere/simde/tar.gz/<commit>.
# For offline WASM builds seed $CLODE_CACHE/simde/simde-<commit>.tar.gz.
# The QEMU bake verifies the same bytes independently in ci/guest/ci-guest-bake.sh.
netbsd-mac68k 10.1 cdn 2026-07-06
# mac68k: North-Star BE32 rung; anita has ZERO mac68k support -> manual qemu-system-m68k
#   -M q800 (max RAM 1024 MiB) bring-up. Install kernel netbsd-INSTALL.gz (embedded sysinst
#   ramdisk) at installation/instkernel/; work kernel netbsd-GENERIC.gz at binary/kernel/;
#   sets base+comp+etc+text at binary/sets/. sysinst driver never written — rung blocked at qemu boot (no NetBSD-capable q800 -kernel path); see results/gate3-netbsd-mac68k.md
#   No m68k pkgsrc binary packages assumed; build with base comp.tgz gcc + quickjs-ng cmake.
# quickjs-ng-canonical-le-bytecode.patch (2026-07-11, the ppc walk's Phase B and
#   cross-build prerequisite 1): serialized bytecode is canonically LITTLE-ENDIAN.
#   The pinned ng format was host-endian (bc_get/put_* = host memcpy, no endian bit
#   in BC_VERSION; the JS_WRITE_OBJ_BSWAP "handled transparently" comment was a stub
#   left from ng deleting Bellard's swap machinery). The patch: BE writers swap
#   scalars (bc_put_u16/u32/u64, which also covers float64/bigint/wide-string paths)
#   and walk the opcode stream LE-ward after atom conversion; BE readers mirror
#   (swap operands to host BEFORE the existing atom-fixup walk — the walk already
#   decoded every op via short_opcode_info, so the swap rides it); wide strings
#   swapped on read; multi-byte-element typed arrays fail LOUDLY on BE (raw buffer
#   payloads are not endian-portable; compiled module bytecode never contains them).
#   bswap is an involution: ONE bc_bswap_op_operands helper serves both directions.
#   LE hosts are provably byte-identical (spike/quickjs/bc-le-oracle.mjs: 6-item
#   corpus incl. real clode-main bundles, sha-identical before/after; 583-test
#   suite green). v2 (bc_csum): the checksum hashes u32 WORDS and its header field
#   was raw host-order put_u32 — both now LE (else "checksum error" at first bundle
#   load on BE; s390x run 29170436816). v4 (THE REGEXP WALL): compiled regexp
#   literals are libregexp's OWN bytecode, stored as an opaque cpool STRING and
#   handed to the interpreter's OP_regexp verbatim — never touched by the JS-bytecode
#   swap, so LE-compiled lre bytecode read garbage on BE and abort()'d in
#   lre_exec_backtrack (unknown opcode) via any string.replace(/re/,..). Fix
#   js_re_recompile_le(): on BE, recompile from the pattern at the TWO cross-endian
#   entry points (OP_regexp + JS_ReadRegExp); `new RegExp` keeps fresh-native
#   bytecode. Must mask LRE_FLAG_NAMED_GROUPS (bit 7) from the header flags before
#   recompiling — it is a COMPUTED output bit lre_compile re-derives, and feeding it
#   back as input corrupts the compile. Debug saga: gdbstub-on-real-s390x named it
#   (local force-BE bench CANNOT reproduce a BE-only abort — LP64 LE hardware — and
#   silently served stale objects; soft-fail masked the inner failure for 2 rounds).
#   BE PROOF (run 29179165193, 2026-07-12): the s390x leg BOOTS shipped LE arrays,
#   BUILDS a builder, regexps exec — all with regen disabled. RETIRES: the BE-regen
#   path in build-tjs.cjs (sparc wall #4) and the native-regen prerequisite for BE
#   cross-builds (unblocks darwin-ppc Phase B). Order-independent of cpool-align.
#   Upstream candidate #1.
# quickjs-ng patch stage MAINLINED 2026-07-11 (canonical-LE plan Task 1):
#   build-tjs.cjs now applies quickjs-ng-*.patch to deps/quickjs in the source
#   phase — previously these were guest-campaign patches applied by hand in the
#   sparc/M4 scripts while the mainline submodule stayed pristine. cpool-align
#   is pure alignment padding, js_exepath-netbsd is NetBSD-only code: behavior-
#   neutral for every published leg (arm64 build + full suite green at wiring).
quickjs-ng-js_exepath-netbsd patch 2026-07-06
# patch: patches/quickjs-ng-js_exepath-netbsd.patch adds a NetBSD js_exepath() (sysctl
#   KERN_PROC_PATHNAME) to cutils.h. Without it a `qjs -c` standalone silently falls back to
#   the REPL on any BSD and busy-spins on EOF stdin (root cause: results/gate3-netbsd-aarch64.md).
#   Applied to the guest's extracted quickjs-ng source (patch -p1) before cmake; upstream fix
#   candidate. Enables the run-from-bytecode memory measurement the North Star turns on.
# txiki-sync-fs.patch: adds __tjs_fs_sync global (sync POSIX fs for CJS interop), 2026-07-07
# txiki-sync-spawn.patch: adds __tjs_spawn_sync global (sync posix_spawn + poll()-drain
#   for CJS spawnSync interop), 2026-07-07. Main-thread blocking by design (like sync-fs);
#   does NOT touch the JS stack size or run on a worker, so the worker C-stack caveat does
#   NOT apply. cwd via posix_spawn_file_actions_addchdir_np (macOS 10.15+/glibc 2.29+),
#   guarded #if __APPLE__||__GLIBC__; on a build without it, requesting cwd throws EINVAL.
#   NOTE: addchdir_np is DEPRECATED on macOS 26 (superseded by the POSIX addchdir) and the
#   build is -Werror, so the call is wrapped in a local -Wdeprecated-declarations pragma
#   push/ignore/pop (clang+gcc) rather than forking the name per OS version — still
#   functional on 26. NetBSD (M4) MUST re-check addchdir_np availability before the guest
#   build; if absent, add a fallback there. Characterized by
#   test/shim/node-shim-child-process.test.cjs (sync rows).
#   UPDATE 2026-07-08: patch now also closes a native fd-inheritance LEAK. The
#   original posix_spawn() passed attrp=NULL (no POSIX_SPAWN_CLOEXEC_DEFAULT) and
#   created its stdio pipes without O_CLOEXEC, so EVERY non-cloexec parent fd
#   leaked into each sync child — notably libwebsockets' in-flight outbound
#   TCP/TLS socket for a live fetch(). When a burst of __tjs_spawn_sync children
#   (keychain `security`, git, `ps aux|grep`) overlapped the fetch connect/TLS
#   window, the inherited-then-closed socket corrupted the connection ("closed
#   before established", rapid retries, never connects) — the M3b "Wall #1" fd-race
#   and the TUI's hung `fetch HEAD api.anthropic.com`. FIX: set
#   POSIX_SPAWN_CLOEXEC_DEFAULT on Apple (mirrors libuv's uv_spawn, whose async
#   path never leaked precisely because it sets this flag) + create the pipes
#   O_CLOEXEC (portable pipe()+fcntl; the dup2 file_actions clear cloexec on the
#   child's 0/1/2 copies so stdio still works). PROVEN empirically: a sync child
#   probing /dev/fd saw the fetch socket (fds 8,9) BEFORE the patch and only its
#   own stdio AFTER; an async child never saw them either way. On non-Apple the
#   flag is absent — the O_CLOEXEC pipes + already-cloexec runtime fds carry it.
#   UPDATE 2026-07-11 (v2, darwin floor walk): old-darwin compat block at the top of
#   mod_spawn_sync.c — clock_gettime emulated via Mach absolute time (SDK/floor < 10.12),
#   O_CLOEXEC 0-fallback (< 10.7; safe: the one flagged open is the child's /dev/null
#   stdin, dup2'd and closed around the single spawn on the single JS thread), and
#   addchdir_np feature-gated on SDK+floor >= 10.15 (TJS__SPAWN_SYNC_HAS_ADDCHDIR) with a
#   parent-side chdir dance fallback (same single-thread argument). Also lands the
#   long-queued -Werror fix: posix_spawnattr_t attr decl scoped INTO the #ifdef
#   POSIX_SPAWN_CLOEXEC_DEFAULT block (the -Wno-error=unused-variable demotion no longer
#   fires for this file). Modern SDK/floor builds are guard-identical (no behavior change).
#   UPDATE 2026-07-11 (v3, Tiger walk): the spawn-model axis — posix_spawn itself is
#   10.5+; below it (TJS__SPAWN_SYNC_HAS_POSIX_SPAWN undefined) a fork/exec sibling
#   replaces the whole posix_spawn plumbing: same pipes, same poll-drain, child dup2s
#   the wanted ends onto 0/1/2 + chdir(cwd) + execve (posix_spawn does no PATH search,
#   so execve keeps exact parity). spawn.h include gated on the same macro.
# Tiger walk fixups (2026-07-11, spec 2026-07-11-darwin-x86-tiger-walk): the pre-10.5
#   era, enumerated on the same Rosetta bench (build-only — nothing local execs i386).
#   New fixup family in scripts/build-tjs.cjs: libuv unsetenv-returns-void (10.4),
#   _SC_NPROCESSORS_ONLN→sysctl HW_AVAILCPU, st_birthtimespec→ctime (<10.5), darwin
#   sendfile→EINVAL-emul (<10.5), pthread_set/getname_np no-ops (<10.6), TIOCPTYGNAME→
#   ptsname fallback (<10.5), close$NOCANCEL$UNIX2003→plain close (the $NOCANCEL/
#   $UNIX2003 libSystem variants are 10.5 inventions — verified zero such symbols in
#   the 10.4u stub), and THE BIG ONE: UV__HAVE_POSIX_SPAWN gates libuv's entire
#   posix_spawn machinery so pre-10.5 compiles the fork/exec path alone (the same
#   shape serves every no-spawn paleo-POSIX target: A/UX, IRIX). Plus strict-POSIX
#   header-era fixes: mbedtls + lws requested _POSIX_C_SOURCE, and Tiger headers hide
#   gmtime_r / all DT_* dirent constants under `#ifndef _POSIX_C_SOURCE` (the
#   _DARWIN_C_SOURCE escape hatch only arrived with 10.5's UNIX03 work) — both now
#   skip the request on Apple, where the headers expose everything by default. txiki
#   mod_posix-socket libproc (10.5+) → portable getsockopt branch. The 10.4u SDK
#   repack (sha-pinned in build-leg) SHIPS its startup objects — crt1.o is fat
#   ppc/i386/ppc64/x86_64, no Csu graft needed (only the 10.6 repack was stripped) —
#   and the same fat crt serves the future ppc walk. All guards axis-predicated;
#   all upstream candidates (libuv fork, lws, mbedtls, txiki).
# darwin floor walk fixups (2026-07-11, spec 2026-07-11-darwin-x64-floor-walk): the
#   darwin-x64 release leg builds against a pinned MacOSX10.6.sdk (phracker repack,
#   sha-pinned in build-leg/action.yml, crt1.10.6.o grafted from Apple Csu-85 — the
#   repacks strip startup objects; probe 1 = run 29165326041). Ten fixup functions in
#   scripts/build-tjs.cjs (grep 'OldDarwin\|CxxOnlyForAda') guard the post-10.6 API era:
#   tjs cmake CXX-only-for-ada (pre-libc++ SDK has no lib'c++'; probe 2 = run
#   29165510612), libuv hrtime/clock_gettime/fs-times/scandir/strnlen/spawn-cloexec/
#   udp-ssm/kqueue-except/msg_x, lws scandir, mbedtls ms-time, quickjs-ng hrtime. Every
#   guard keys on MAC_OS_X_VERSION_MAX_ALLOWED (SDK age) and/or MIN_REQUIRED (floor) —
#   modern legs compile byte-identical code. All upstream candidates (libuv fork, lws,
#   mbedtls, quickjs-ng, txiki). Proven locally 2026-07-11: full x86_64 10.6-floor tjs
#   (wasm/mimalloc/ffi off), LC_VERSION_MIN_MACOSX 10.6, no LC_BUILD_VERSION, smoke
#   green under Rosetta on the arm64 dev box.
#   UPDATE 2026-12-27: txiki.js v26.11.0 broke all three old-darwin legs from 2026-12-15 on,
#   with no per-push job to say so. Three more fixups: libuv open-cloexec (418f0720 removed
#   its FD_CLOEXEC fallbacks; restored, never O_CLOEXEC=0) and rss (071d26c8 asks TASK_VM_INFO;
#   TASK_BASIC_INFO below 10.11), txiki mod_tls.c static_assert. test/runtimes/tjs/old-darwin-engine-fixups.test.cjs
#   runs them on the upstream text. x64 and i386 engines run on Mavericks 10.9.5; ppc built, not run.
# txiki-no-origin-header.patch: httpclient.c tjs_httpclient_connect() no longer sets
#   cci.origin (was = uri->host), 2026-07-07. libwebsockets turned that into a real
#   `Origin:` header on EVERY fetch(), which CORS-guarded APIs reject (api.anthropic.com
#   -> 401 "CORS requests are not allowed for this Organization"); host node sends no
#   Origin. Not suppressible from JS (lws adds it beneath the fetch/Headers surface).
#   Only the generic HTTP client path; WebSocket handshakes use a different path and
#   still send Origin. Verified: httpbin.org/headers shows no Origin after the patch.
#   Upstream candidate.
# txiki-default-stack-size.patch: raises TJS__DEFAULT_STACK_SIZE from txiki's stock 1MB
#   release default to 4MB, 2026-07-07. The real extracted Claude Code bundle (cli.cjs,
#   ~22MB minified) recurses deeper at startup than 1MB admits and overflows before the
#   CJS entry finishes evaluating — the SOLE wall on the M2 `--version` boot. 4MB clears
#   it with headroom (measured recursion depth 1034 -> 4155) and stays well under the 8MB
#   main-thread C stack on macOS/Linux. Characterized by test/shim/node-shim-stack.test.cjs.
#   CAVEAT (worker threads): this 4MB JS stack ceiling applies to whichever thread runs
#   the engine, but libuv worker threads default to only a ~512KB C stack on macOS — a
#   4MB JS limit there could SEGFAULT (native stack overrun) rather than throw a catchable
#   RangeError like the main thread does. Safe today because --version is main-thread-only
#   (8MB C stack) and worker_threads is not shimmed. Whoever bumps this stack size again
#   (or adds worker_threads support) in M3+ MUST re-check the worker C-stack size first.
# upstream: js_exepath + repl-eof-spin (quickjs-ng), sync-fs (txiki) — prepared 2026-07-07, awaiting user go-ahead to post
# before-posting: DONE 2026-07-07 — txiki-sync-fs.patch is submission-ready (header de-jargoned; C hardened: read errno-capture around js_free, write resolves pos before JS_GetArrayBuffer to avoid detach-dangling)
# txiki-netbsd-portability.patch: two NetBSD compile walls found by the M4
#   in-guest build 2026-07-07, one upstream-PR candidate: (a) mod_dns.c used
#   AI_V4MAPPED, an RFC 3493 flag NetBSD never implemented -> shimmed to 0 when
#   undefined (OR becomes a no-op); (b) mod_posix-socket.c's non-Apple branch
#   getsockopt()s SO_DOMAIN/SO_PROTOCOL (Linux/FreeBSD extensions, absent on
#   NetBSD) -> #ifdef-guarded like the file's own constants table; (c) mod_ffi.c's
#   LIBC_NAME/LIBM_NAME OS switch had no NetBSD branch (#error 'unknown os') ->
#   added sonames libc.so.12/libm.so.0 (unversioned .so symlinks are comp.tgz-only).
#   Full-tree sweeps: no other unguarded socket/dns consts vs NetBSD 10 headers,
#   and mod_ffi.c:1260 was the only OS-switch #error in src/. The other M4 build walls
#   need no patch: ada needs pkgsrc gcc12 (base g++ 10.5 lacks C++20 constexpr
#   string); mimalloc 3.2.7 is broken on NetBSD upstream (its #if __NetBSD__
#   options-table entry names the pre-rename mi_option_eager_commit_delay) ->
#   guest builds -DBUILD_WITH_MIMALLOC=OFF; txiki src #pragma region (clang/MSVC
#   -ism) trips gcc -Wunknown-pragmas -> guest strips -Werror (upstream candidate).
# txiki-spawn-fail-uaf.patch: mod_process.c tjs_spawn() fixed a heap-use-after-free
#   on the spawn LAUNCH-FAILURE path (2026-07-08, ASAN-confirmed; upstream candidate).
#   On uv_spawn() error (e.g. child_process ENOENT) it did tjs__free(p) synchronously,
#   but libuv deliberately leaves the uv__handle_init'd process handle owned by the
#   loop even on exec failure (the "expects initialized streams, even if the exec
#   failed" note in uv_spawn) — so a later uv_run/uv__run_closing_handles WRITEs into
#   the freed handle. Manifested as a nondeterministic teardown SIGSEGV/SIGBUS (exit
#   139/138) after correct output, layout-sensitive (the "codegen fragility" the
#   phase-2 notes chased). Fix: release the handle via the async uv_close path the
#   exit/finalizer paths already use (p->finalized=true; maybe_close(p)) instead of
#   the direct free; the pre-uv_spawn goto-fail cases keep the direct free (handle
#   never handed to the loop). Root cause found with an ASAN tjs build
#   (-DBUILD_WITH_ASAN=ON -DBUILD_WITH_MIMALLOC=OFF). Locked by the
#   node-shim-child-process.test.cjs "ENOENT surfaces as an async error event" row.
# BUILD CAVEATS re-confirmed 2026-07-08 (bit the rebuild): (1) the ~42k AppleDouble
#   ._* sidecars on this NFS mount must be deleted before building (poison CMake/wamr
#   globs). (2) sync-fs/sync-spawn have overlapping context in vm.c/private.h/
#   CMakeLists — strict `git apply` (build-tjs.cjs) fails to re-apply/sequence them on
#   an already-patched tree; GNU `patch -p1 --forward` (fuzzy) applies all 6 cleanly
#   from pristine. (3) the linker-adhoc signature can be invalidated by copying the
#   binary off the build dir on this mount (exec dies "Terminated due to code signing
#   error", SIGKILL/137, even though `codesign -v` passes) — re-sign after copy:
#   `codesign -s - --force build/tjs/tjs`.
# txiki-stream-write-sync-number.patch: mod_streams.c tjs_stream_write() returned
#   JS_TRUE (a boolean) when uv_try_write completed the write synchronously, but the
#   JS writable sinks (core/process.js ProcessWritableStream, core/direct-sockets/
#   udp.js) treat a NUMBER as "write done, don't wait" and anything else as "async —
#   await the onwrite callback". A boolean is not a number, so small synchronous
#   writes waited forever for an onwrite that never fires. Symptom (2026-07-08):
#   Claude Code's Bash tool feeds short commands to a PERSISTENT shell via the
#   shell's stdin; every such write hung → the interactive tool call never returned.
#   Data was physically delivered (uv_try_write succeeded) but the write-ack didn't.
#   Fix: return JS_NewInt32(ctx, r) (the byte count) on the sync-complete path. Also
#   fixes udp.js's identical latent hang. Upstream-txiki candidate. Locked by
#   node-shim-child-process.test.cjs "persistent shell via child.stdin" row.
# txiki-spawn-inherit-fd.patch: mod_process.c tjs_spawn() now accepts a NUMBER for
#   stdin/stdout/stderr and inherits (dups) that fd into the child (UV_INHERIT_FD),
#   in addition to the existing pipe-stream / 'inherit' / 'ignore' cases (2026-07-08).
#   Symptom: under tjs EVERY Claude Code Bash tool call failed with "Error calling
#   tool (Bash): not a function". Root cause chain: the Bash tool (rPe) opens a
#   per-command log file via fs.promises.open() and passes the FileHandle's fd as
#   child stdio ["pipe", fd, fd] so the subprocess writes stdout/stderr into the file
#   (the tool reads the file back for the result — getStdout()); it then closes its
#   OWN fd right after spawn, relying on the child having inherited its own dup. tjs
#   spawn only understood pipe/'inherit'/'ignore' — a numeric fd fell through to the
#   default (parent std fds), so the child's output never reached the log file (and,
#   before the fs shim gained promises.open + O_* constants, the open() itself threw
#   the "not a function"). A JS-only pipe->file bridge is impossible here: the parent
#   fd is already closed by the time output flows, so the child MUST truly inherit the
#   fd. Fix is the node/libuv-faithful one. Paired with node-shim fs.cjs (O_* consts +
#   promises.open -> FileHandle{fd,close,...}) and child_process.cjs (numeric-fd stdio
#   passthrough). Locked by node-shim-fs.test.cjs "fs.promises.open + O_* constants"
#   and the live tjs Bash tool repro (echo ZQ returns ZQ). Upstream-txiki candidate.
quickjs-ng-cpool-align patch 2026-07-09
# patch: patches/quickjs-ng-cpool-align.patch rounds JSFunctionBytecode's cpool_offset
#   up to 8 in js_create_function AND JS_ReadFunctionTag. sizeof(JSFunctionBytecode)
#   is 4-mod-8 on 32-bit ABIs, so the trailing NAN-boxed JSValue cpool array is
#   permanently misaligned; strict-alignment targets (sparc32 ldd) SIGBUS in the
#   bytecode writer (gdb: quickjs.c:38005, ldd [%g1] with %g1 4-aligned; O2+O0 both
#   fault; empty-cpool inputs pass). Latent UB on every 32-bit platform, loud only on
#   strict alignment. In-memory layout only — zero effect on the serialized format.
#   Root-caused + validated on NetBSD/sparc 10.1 (results/phase3-sparc-engine-verdict.md);
#   darwin control unchanged. UPSTREAM CANDIDATE (strongest in batch).
txiki-wurl-url patch 2026-07-09
# patch: patches/txiki-wurl-url.patch — the ada-ectomy. Adds deps/wurl (~4.1k lines
#   plain C11) implementing the ada_c subset src/url.c consumes, behind CMake option
#   TJS_USE_ADA (default ON; OFF selects wurl). Characterized against the frozen WPT
#   golden (1,317 cases): untagged 100% byte-exact; 112 nonAsciiHost-tagged = 79 exact
#   + 34 LOUD accepted-rejects, zero value divergences. IDNA at L1' (punycode +
#   oracle-generated allow-bitmap; bitmap can't be more permissive than golden by
#   construction); L2 full UTS-46 is the done bar (seams marked L2 TODO). Binary
#   -542KB and NO libc++ — with TJS_USE_ADA=OFF, tjs needs only a C compiler (kills
#   the gcc12/C++20 requirement that blocked sparc S2 on base gcc 10.5).
#   DEFAULT since 2026-07-09: build-tjs.cjs (and guest-p3.sh) pass -DTJS_USE_ADA=OFF;
#   pinned build/tjs/tjs is a wurl build (5,427,008 bytes, links only libSystem +
#   libffi). ada remains selectable per-build via -DTJS_USE_ADA=ON (patch default
#   stays ON upstream-facing). The prior ada binary is kept at
#   build/tjs/tjs.ada-backup for one release cycle. Flip oracles (house rule) all
#   green 2026-07-09: full node-shim suite (525 pass/0 fail) under bundle 2.1.204;
#   url L1' grade (34 pinned accepted-rejects, fixture
#   test/fixtures/url/accepted-rejects.json, both drift directions loud);
#   quaude build+PONG+attest, build --self, clode-native acceptance 4/4;
#   NetBSD/aarch64 guest scorecard re-run (see results/).
gnu-make 4.4.1 ftp.gnu.org-source 2026-07-09
# sparc rung toolchain (NO pkgsrc binaries exist for 32-bit sparc): built from
#   source IN-GUEST and baked into wd0.img via persist boots (backup first:
#   wd0.img.pristine-10.1). CAVEAT: plain ./configure installs it as
#   /usr/local/bin/make — pass --program-prefix=g or symlink gmake (bake run 1
#   hit this; run 2 fixed it).
cmake 3.28.6 cmake.org-source 2026-07-09
# sparc rung: bootstrap needs only C++11 (README.rst) so base g++ 10.5 works;
#   satisfies every cmake_minimum_required in the txiki tree (max 3.18 =
#   mimalloc, built OFF anyway); pre-4.x avoids compat removals while staying
#   policy-close to the pkgsrc cmake 4.2.3 that proved the tree on aarch64.
#   Built -O1 (cmake runtime speed irrelevant; cuts g++ TCG time + RAM).
