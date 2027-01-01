# baude reliability log (plan 2a)

The tracked record of how often upstream Claude Code runs to completion under baude, and why it does not. Each
failure class has a section with its reproducer, its hit rate, what is known about its cause, and (from plan 2a
Task 4 on) its fix and the soak numbers after the fix.

The gate: at least 99 of 100 `claude -p hello` runs reach the expected result on linux-x64, on linux-arm64, on NetBSD
11 arm64, (from plan 2d) on NetBSD 11 amd64 and (from plan 2e) on OpenBSD 8.0 amd64. Expected means no auth, exit 1, and `Not logged in` on stdout or stderr, within 90 s. Any other exit, a
signal, or no exit within 90 s fails the run. `test/runtimes/blink/baude-soak.online.test.cjs` is that gate (it ran on linux-x64,
linux-arm64, NetBSD 11 arm64, NetBSD 11 amd64 and OpenBSD 8.0 amd64). Its todo was removed after Task 4's final serial soak gave 100/100 (fix round 1).

## Status after Task 4 (linux-x64, linux-arm64, NetBSD 11 arm64; NetBSD 11.1 amd64 added by plan 2d)

The gate is met on linux-x64: the final serial soak with patches 0001-0010 gave 100/100 (see "Final soak"). It is also
met on linux-arm64 with 0001-0012: 100/100 (see "linux-arm64"). On NetBSD 11 arm64 (plan 2b), 0001-0019 gave 100/100
with a median of 9 s per run (see "NetBSD 11 arm64"). Plan 2c's re-gate with 0001-0021 gave 100/100 on all three
hosts (see "Plan 2c re-gate"). Plan 2d's re-gate with 0001-0023 gave 100/100 on all four hosts, NetBSD 11.1 amd64
among them for the first time (see "Plan 2d re-gate"). Plan 2e's re-gate with 0001-0028 gave 100/100 on all five hosts, OpenBSD 8.0
amd64 among them for the first time (see "Plan 2e re-gate").

Every gate above ran `claude -p`, which never reads a terminal, so none of them covered typing at the interactive
prompt. That was broken on every host it was tried on (linux-x64, NetBSD 11.1 amd64, NetBSD 11 arm64) until patch
0029 (see "Interactive input: preadv2's flags"). Nor did they cover the Write and Edit tools: on NetBSD 11 arm64 the
Write tool's rename failed with EROFS until patch 0030 (see "Write and Edit: /proc/self/fd/N/ paths (patch 0030)").
Nor did they look at what Claude Code tells the model about its host: until patch 0031 it said Linux everywhere (see
"Which OS the prompt names (patch 0031)").

| class | cause (measured) | status |
|---|---|---|
| segv-raise-setjmp | Blink's madvise(MADV_DONTNEED) did nothing, so purged guest memory kept stale bytes | FIXED by patch 0007 |
| bun-panic-connecting-socket | the same as segv-raise-setjmp | FIXED by patch 0007 (the same patch) |
| hang-no-output | Blink's JIT reserved movsd's 8-byte store as 16 read-only bytes; across a page the store was lost | FIXED by patch 0008 |
| hang-after-output | not separated from 0007's cause; it disappeared with 0007 (see its section) | 0 in the 448 soak runs since 0007 |
| sigill-jit, and a Blink assertion | Blink's JIT ran retired code: 0009 (threads still inside a retired block) and 0010 (a path installed across a retirement) each close a way to; which one these hit is UNVERIFIED | 0 in the 224 JIT runs since 0009 (4 in the 100 before) |
| segv-residual (new) | FinishJit() installed a path outside the lock that retires JIT blocks (amplified A/B 7/48 vs 0/48) | FIXED by patch 0010 |
| interactive-input-exit | Blink read preadv2's flags from pos_h and refused them with EINVAL; Claude Code's REPL then exits at the first key typed (Bun's per-errno handling inferred, UNVERIFIED) | FIXED by patch 0029 (first revision: linux-x64 2/2, NetBSD 11.1 amd64 3/3, NetBSD 11 arm64 3/3; the current revision not run interactively, UNVERIFIED) |
| write-tool-erofs | Blink passed the guest's "/proc/self/fd/N/REST" paths to the host unchanged; NetBSD's /proc does not follow fd/N, and renameat answered EROFS (ktrace, report-mocknb-arm64.txt) | FIXED by patch 0030 (NetBSD 11 arm64, after fix round 1: fixture 45 'want' lines (44-45 cases) to 0, -m and linear, Write/Read/Edit ok, rc 0 in 31 s; report-nb30b-arm64.txt); fix round 2 not run off Linux, UNVERIFIED |
| wrong-os-in-prompt | Blink's uname release was "4.5.0-blink-1.1.0" alone, so Claude Code's system prompt read "OS Version: Linux 4.5.0-blink-1.1.0" while its Bash tool runs on the host (mock-API capture); in a stand-in A/B on NetBSD 11 arm64, 21/36 commands worked as is, 35/36 with the host named | FIXED by patch 0031: NetBSD 11 arm64 at its first revision, 165fafa2 (the fixture and Claude Code's main and subagent env blocks name "NetBSD 11.0_RC2 aarch64"; report-un-nb-arm64.txt), and at 762680d9 every gate host names itself (see "Patch 0031 re-gate"); whether real sessions pick better commands, UNVERIFIED |

Task 4's experiments ran in a fresh scratch dir, `baude-dev:/home/tester/t4`, with its own Blink work tree (the pin
plus 0001-0006, then each fix). Where runs went concurrently the lane count is given. The container was restarted
once during Task 4 (to clear zombies); after that every run went under `tini`.

## Plan 2c re-gate (Task 10)

All three hosts, 2026-12-21, tree 774a19f7, Blink built by `scripts/build-blink.sh` with 0001-0021 (21 applying,
rc 0), Claude Code 2.1.353, no login. The soak is `BLINK_BUILT=<build> BAUDE_SOAK_N=100 node --test
test/runtimes/blink/baude-soak.online.test.cjs` as it is (JIT on, `-t 90 -e 1 -m 'Not logged in'`, the 48-layout PAD sweep, the
Task 5 harness: /proc/uptime seconds, per-run orphan sweep). Pad indices are not comparable with plan 2b (the
marker moved the env layout; see "The soak harness"); no run failed, so none needs comparing. The soak's TSV was
hard-linked out of the test's temp dir while it ran, for the mean and the per-run rows. Evidence:
`baude-arm64-drop/netbsd/report-t2c10-x64.txt` (linux-x64, `baude-dev`, 6 vCPU, under tini) and
`report-t2c10-NetBSD.txt`, `report-t2c10-Linux.txt` (relay t2c10, script `t2c10a/t2c10.sh`; the two VMs ran one
after the other on the same M1, NetBSD first).

| host | plan 2b (0001-0019) | plan 2c (0001-0021) | soak wall, 2c (2b) |
|---|---|---|---|
| NetBSD 11 arm64 | 100/100, min 8 median 9 max 14, mean 8.90 | 100/100, min 8 median 9 max 12, mean 8.95 | 918 s (917) |
| Ubuntu 24 arm64 (nproc 1) | 100/100, min 8 median 9 max 14, mean 9.25 | 100/100, min 8 median 9 max 14, mean 9.02 | 969 s (999) |
| linux-x64 `baude-dev` | 100/100, min -4 median 16 max 38, mean 16.29 | 100/100, min 17 median 20 max 23, mean 20.21 | 2051 s (not recorded) |

Every soak printed `soak: N=100 ok=100 crash=0 hang=0 wrong=0`. The bar is ok >= 99 on each host and a NetBSD median
of at most 22.5 s, no worse than plan 2b's 9 s by more than noise: 9 s against 9 s, means 8.95 against 8.90. Ubuntu's
14 s maximum was run 1 (it fills the shared cache); the rest took 8-10 s.

**linux-x64, 16 s -> 20 s.** That is not plan 2c's Blink. Right after the soak, an interleaved A/B (ab7.cjs from relay
t2c7a, N=10 per build, shared cache per build, the same container and node) ran plan 2b's own Blink, built from
d5f48ea5 (19 applying), against this one: medians 18.90 s (17.6-19.6) and 18.40 s (17.8-19.7), plan 2c's faster in 7
of 10 rounds. Task 7 measured 0001-0020 at 18.29 s in the same container earlier the same day. So plan 2b's Blink is as
slow there now: the container (or the Mac under it) is slower than at plan 2b's soak, cause UNVERIFIED (its load was
recorded at neither time). The soak's 20 s against ab7's 18.4 s (whole seconds from /proc/uptime around the runner
script, against node's clock around baude alone) is not separated either: UNVERIFIED.

The rest of the re-gate, the same build on each host:
- Test files, `BLINK_BUILT=<build> BLINK_BUILT_QUARTER=<quarter-JIT build>`, 0 fail everywhere:
  - blink-build: 28/28 on linux-x64 and Ubuntu; NetBSD 26 pass, 2 skipped (no oversized-frame warning from its gcc
    for 0001 to prove; no vm.max_map_count for 0003).
  - baude-unpack: 22 pass, 2 skipped (root only) on linux-x64 and Ubuntu; NetBSD 21 pass, 3 skipped (also no strace).
  - baude-guest 10/10 and baude-soak 10/10 on all three.
- The guests were built fresh: on linux-x64 and Ubuntu by the test (the cross compiler on Ubuntu), and for NetBSD on
  linux-x64 from 774a19f7 with `node test/lib/build-guests.cjs` (drop dir `guests-t2c10`), so they include mugrun's
  mprotect-fail mode (patch 0021's retry).
- mugrun's `mprotect-fail` under `-m`, the case the test asserts, gave "mprotect -1 13, private page write ok" for
  both orders on all three hosts. Natively on linux-x64 it is "write SIGSEGV" for both (Linux stops at the shared page,
  first in the range; Blink's -m sets every page's guest protection). Under `-j` (linear memory, information only):
  SIGSEGV for both on Ubuntu and on linux-x64 (report-t2c10-x64, addendum), as native; "write ok" on NetBSD, where Blink has no linear memory
  (`-j` runs the -m path there, an inference from that, not traced).
- Build warnings: 0 on NetBSD; 2 on Ubuntu and on linux-x64: `blink/getcpu.c:23: "_GNU_SOURCE" redefined` and
  `blink/open.c:163:1: the frame size of 16400 bytes is larger than 16384 bytes`. The second is the warning patch 0001
  keeps a warning (its test checks it); the first is a redefinition to the same feature macro. Both were there at
  plan 2c Task 1 (relay t2c1: "warnings 2 on Ubuntu"); neither is new.
- The fresh suite (`sh docs/superpowers/fresh-suite.sh <rev>` in `baude-dev`) gave 0 failures at 774a19f7.
- Afterwards, on each VM: no process left carrying `BAUDE_SOAK_RUN`, none of the run's, none in state T, no core
  files, no upstream bytes, no new /tmp/cc-daemon-<uid> dir, and no panic (NetBSD dmesg; Ubuntu `journalctl -k`, its
  dmesg being root-only).

## Plan 2d re-gate (Task 6)

Four hosts, 2026-12-21/22, tree 01f3a901, Blink built on each host by `scripts/build-blink.sh` with 0001-0023 (23
applying, rc 0), Claude Code 2.1.353, no login, the soak as in plan 2c (`BLINK_BUILT=<build> BAUDE_SOAK_N=100 node
--test test/runtimes/blink/baude-soak.online.test.cjs`, TSV hard-linked out while it ran). Why every host: patch 0023 (staged JIT
paths made live by a flush, with backoff) is shared code every host compiles, and 0018 and 0022 were amended. Evidence
in `baude-arm64-drop/netbsd/`: `report-t2d6-nb-amd64.txt` (temporary Fusion VM t2d6, NetBSD 11.1 amd64 GENERIC, 4
vCPU, 6 GiB, PaX MPROTECT on, local FFS; that file is RECONSTRUCTED from the output read live over ssh, because the
run's own file was lost when the VM was deleted; it says what is missing), `report-t2d6-linux-x64.txt` (`baude-dev`,
6 vCPU), `report-t2d6-NetBSD.txt` and `report-t2d6-Linux.txt` (relay t2d6a, script `t2d6a/t2d6.sh`, which also ran on
the amd64 VM; the arm64 VMs ran one after the other on the same M1, NetBSD first). The amd64 VM and the linux-x64
soak ran one after the other on the same Mac, not at once.

| host | plan 2c (0001-0021) | plan 2d (0001-0023) | soak wall, 2d (2c) |
|---|---|---|---|
| NetBSD 11.1 amd64 (new) | not run | 100/100, min 23 median 26 max 38, mean 26.29 | 2670 s |
| NetBSD 11 arm64 | 100/100, min 8 median 9 max 12, mean 8.95 | 100/100, min 8 median 9 max 14, mean 9.04 | 927 s (918) |
| Ubuntu 24 arm64 | 100/100, min 8 median 9 max 14, mean 9.02 | 100/100, min 8 median 9 max 12, mean 8.92 | 968 s (969) |
| linux-x64 `baude-dev` | 100/100, min 17 median 20 max 23, mean 20.21 | 100/100, min 16 median 17 max 20, mean 17.07 | 1723 s (2051) |

Every soak printed `soak: N=100 ok=100 crash=0 hang=0 wrong=0`. NetBSD arm64's median is 9 s against plan 2c's 9 s
(means 9.04 against 8.95; its 14 s maximum is run 1, which fills the shared cache): no regression. linux-x64 moved
20 s -> 17 s; plan 2c already found that container's speed moves between days (see "Plan 2c re-gate"), so the move is
not credited to 0023 (cause UNVERIFIED; linux-x64 has rwx JIT memory, where 0023 never flushes, below).
NetBSD amd64: 81 of 100 runs took 23-26 s; runs 34-43 took 33-38 s (run 44 30 s), with runs on both sides at
25-26 s and none failing. What slowed that stretch is not measured (UNVERIFIED; the VM shares the Mac with the `container-tools` VM).

**Patch 0023 in a real `claude -p hello`.** `t2d6a/zclaude.cjs` blobulates a baude like the soak, runs it once to
unpack, then runs the unpacked claude under the same Blink with baude's own argv (`-m -L <log> -C / <claude> -p
hello`), three times with `-Z` and once without. Each `-Z` run printed two stat blocks (both are listed). -Z adds a
counting call to every JIT'd instruction, so its code is bigger and fills JIT pages sooner: these counts describe -Z
runs, and a plain run's own counts are not measurable (UNVERIFIED).

| host | jit_staged_flushes | jit_staged_flushes_idle | jit_blocks_retired | -Z seconds | plain |
|---|---|---|---|---|---|
| NetBSD 11.1 amd64 | 27+28, 24+26, 27+27 | 0 | 2197+2307, 2087+2307, 2086+2304 | 25.35, 25.47, 25.23 | 23.41 |
| NetBSD 11 arm64 | 22+25, 25+28, 23+27 | 0 | 2965+3403, 2965+3404, 2965+3295 | 11.21, 10.67, 10.36 | 10.03 |
| linux-x64 (rwx JIT) | 0 (no line) | 0 | 2083+2303, 2085+2304, 2080+2299 | 18.76, 19.41, 18.67 | 16.94 |

So on the two no-rwx hosts 0023 flushes about 25 times per stat block in a 10-25 s run, every flush makes something
live (0 idle: the backoff never engaged), and on amd64 the retired-block count is within about 0-5% of linux-x64's,
where 0023 does nothing, though consistently a little higher (2086-2197 + 2304-2307 against 2080-2085 + 2299-2304;
the largest gap, run 1's first block, is 5.5%). That is no sign of churn (about 25 flushes against about 2100
retirements per block), so 65536 and the 2^28 cap stay as they are. This is a -Z judgment only: a plain amd64 run
takes 23.4 s against linux-x64's 16.9 s with the cause unmeasured, so a cost of 0023 in plain runs is not excluded
(UNVERIFIED). NetBSD arm64 retires more blocks (2965 + 3295-3404); its count before 0023 was never taken,
so whether 0023 adds any there is UNVERIFIED; its soak median did not move.

**Where NetBSD amd64's slower self-spawn comes from (one measurement, not a cause).** Plan 2d Task 5 measured the
idle-daemon self-spawn at 15.9-19.5 s on amd64 against 7.9-9.1 s on arm64 (about 2x). This soak puts a plain `claude
-p hello` at a 26 s median on amd64 against 9 s on NetBSD arm64 (about 2.9x). So the self-spawn is not slower than
everything else on that host; the whole of Claude Code under Blink is, and the arm64 hosts are an M1 while amd64 runs
on an older Intel Mac (the same Mac's linux-x64 container: 17 s). Why amd64 NetBSD is 26 s where linux-x64 on the
same Mac is 17 s is not measured (UNVERIFIED).

The rest of the re-gate, the same build on each host:
- Test files with `BLINK_BUILT=<build> BLINK_BUILT_QUARTER=<quarter-JIT build>`, 0 fail everywhere:
  - blink-build: NetBSD arm64 34 pass, 3 skipped (no oversized-frame warning for 0001, no vm.max_map_count for 0003,
    "host tools run natively (NetBSD x64)"); Ubuntu arm64 36 pass, 1 skipped (that last one); NetBSD amd64 36 pass,
    1 skipped (0003; its gcc does warn, so 0001's test ran). Bench: 10.9x on both arm64 hosts (231 vs 2511 ms; 230 vs
    2521 ms), 31.2x on amd64 (244 vs 7627 ms).
  - baude-unpack: NetBSD (both) 21 pass, 3 skipped (root only twice, no strace); Ubuntu 22 pass, 2 skipped.
  - baude-guest 12/12 and baude-soak 10/10 on the three VMs.
- Guests: NetBSD (both) ran `guests-t2d6`, 35 files built on linux-x64 from 01f3a901 with `node test/lib/build-guests.cjs`,
  so the NetBSD arm64 runs include netbsdnote-align8-static, apenote-static and freebsdnote-static; Ubuntu built its
  own with the cross compiler (35).
- Build warnings: 0 on NetBSD arm64, 1 on NetBSD amd64 (0001's open.c frame), the usual 2 on Ubuntu and linux-x64.
- linux-x64's test files with 0001-0023 at this tree are Task 4's (0 fail); the relay script's dry run in `baude-dev`
  (N=2) repeated them: 0 fail, bench 32.2x.
- Afterwards, on each host: no process of the run left, none in state T, no core files, no upstream bytes, no
  /tmp/cc-daemon-<uid> dir made by the run (NetBSD arm64 still has two from Dec 21 04:05-04:06, older than the run,
  left), no panic. The amd64 VM was deleted (`vmrun list`: container-tools only).

## The shipped clode on NetBSD (plan 2d Task 7)

Every NetBSD number above ran clode from a source checkout under pkgsrc node (the dev path). Users run the shipped
clode: one file, clode blobulated onto the tjs engine, no node. Task 7 built that file the way the netbsd-amd64 and
netbsd-arm64 release legs do (`.github/actions/build-leg`) and ran it with node off PATH (amd64: removed). Script:
`baude-arm64-drop/netbsd/t2d7/t2d7.sh`; tree: `git archive` of cdd54c6d.

**Build (the leg's steps, on the host itself).** `./build.sh --only engine.source` (the leg runs this on its Linux
runner), `npm ci --prefix deps/claude`, `./build.sh --only engine.compile --needs assume` under the bootstrap engine
with WASM, mimalloc and FFI off (the leg's settings), `node scripts/build/build-clode-main.mjs` (the leg's runner step), then
`CLODE_TJS=<engine> node scripts/stage0.mjs bootstrap --out ./<asset>`, whose own smoke runs `--version` and `--help`.
How this differs from a release: the host is NetBSD 11.1 where the legs build on 10.1, and the source and bundle steps
ran on the NetBSD host instead of the Linux runner (the bundle is JavaScript; docs/build.md: the source and bytecode
steps run on the runner for every leg).

**Two bugs, found by building it, fixed in cdd54c6d** (`libexec/clode-main.cjs` selfRunShape; both general, neither
NetBSD's):
- The blobulated clode could not start. node-shim's loader presents `process.argv` as `[exe,
  /quaude/clode-main.bundle.cjs, ARGS]`, and that entry is an archive member with no realpath, so its path became
  clode's first argument: `stage0.mjs bootstrap` failed its own smoke with "clode: unknown command
  '/quaude/clode-main.bundle.cjs'" (NetBSD amd64, tree 0f2ad8cd). Measured on NetBSD amd64 and on linux-x64, where
  `test/e2e/clode-native.test.cjs` (with an engine built from this tree in `baude-dev`) went 0/4 before and 4/4 after
  (the whole file: 5 pass, 3 skipped for no provider; `report-t2d7-linux-x64.txt`). General by its code path (no
  platform branch), so every blobulated clode built from f97265ce (clode as the `claude` launcher) on has it; f97265ce
  is on no remote-tracking branch and is not in the latest tag v0.20261125.1 (`git tag --contains` lists nothing),
  so no release shipped it. That test file, the only one that blobulates a clode, skips without a from-tree tjs
  engine, so the suite and CI still do not run it (BACKLOG).
- Run through a `claude` symlink (what `clode install` makes), the shipped clode did not launch Claude Code:
  `claude --version` printed clode's version and `claude -p hi` "clode: unknown command '-p'". The shim's
  `process.argv0` is always `tjs`; the engine's raw `tjs.args[0]` holds `claude` (measured with a CLODE_PROBE
  script). The name now comes from there.
- Not fixed: the front door, a bare `./build.sh` on NetBSD, fails in engine.source under the bootstrap engine:
  "platform-tag: os.release() is empty on netbsd ... the artifact would be named `netbsd-`". The legs set
  `CLODE_TJS_VENDOR` and `CLODE_TJS_OUT` and never reach that default; with them set, the step ran.

**Run (node absent).** On amd64, nodejs was removed after the build (`pkg_delete nodejs`, rc 0; `command -v node`
empty, `pkg_info` lists none, `/usr/pkg/bin/node` gone). Every step runs the shipped file with
`CLODE_FORCE_ROUTE=baude` and Blink 0001-0023 built into clode's data dir (`scripts/build-blink.sh`: sh, no node):
`clode update` with the channel pinned to 2.1.353 (clode itself fetches upstream's linux-x64-musl build, checks its
sha256 and blobulates the baude), then `clode run respawn --all` twice in a fresh HOME with an empty `~/.claude`,
each followed by `clode run daemon status`; one `clode run -p hello`; one `claude -p hello` through the link
`clode install` made; and an N=20 soak of `clode run -p hello` through `scripts/probe/baude-soak.sh` (sh; `-t 90 -e 1 -m
'Not logged in'`, the 48 PAD layouts of `test/runtimes/blink/baude-soak.online.test.cjs`, one HOME and cache for the 20 runs).

| host | shipped clode | update | respawn --all (dev path, Task 5) | `run -p` / `claude -p` | N=20 soak (dev path N=100, Task 6) |
|---|---|---|---|---|---|
| NetBSD 11.1 amd64 (VM t2d7, 4 vCPU) | 28456613 bytes, sha256 eedef2c2...e18ec4 | rc 0, 70 s | rc 0 in 17 s and 16 s, daemon up (19.5 s, 15.9 s) | rc 1 "Not logged in" in 29 s / 28 s | 20/20, min 24 median 24 max 28, mean 24.45 (100/100, 23/26/38, mean 26.29) |
| NetBSD 11 arm64 (relay t2d7) | 28406261 bytes, sha256 ae571d45...1115ca | rc 0, 119 s | rc 0 in 9 s and 9 s, daemon up (7.9-9.1 s, plan 2b/2c) | rc 1 "Not logged in" in 12 s / 11 s | 20/20, min 9 median 9 max 11, mean 9.35 (100/100, 8/9/14, mean 9.04) |

- The node-absence proof is amd64's: node was deleted there. arm64 corroborates it only: nodejs 24.18.0 stays
  installed at /opt/pkg/bin/node (NetBSD 11.0_RC2, pkgsrc under /opt/pkg), and the run kept it off PATH (a PATH of
  links to /opt/pkg/bin without node; `command -v node` empty, no executable node in any PATH dir). A process there
  could still reach it by absolute path: t2d7.sh does not unset CLODE_NODE or CLODE_NODES, and the update step's
  processes were not sampled; the sampled chains (respawn's daemon, `-p`) hold no node. Two
  build differences: the resolver names that host `netbsd-evbarm`, finds no slice by that name (exit 3) and ran
  engine.source and engine.compile under node, where the leg passes CLODE_BOOTSTRAP_HOST_TARGET=netbsd-arm64 and uses
  the bootstrap engine; and the asset name says `netbsd11.0_RC2` because t2d7.sh names it from `uname -r` (a release
  names it from the leg's floor, `netbsd10.1`; the name labels the build directory and nothing reads it at run time).
- The process chain (`/proc/<pid>/exe`, amd64, both runs alike): `timeout` -> `<S>/clode run respawn --all` (exe the
  shipped clode) -> `<data>/clode/baude/2.1.353 respawn --all` (exe the baude) -> `<S>/clode
  <cache>/.../claude daemon run ...` (exe the shipped clode, in wrapper mode) -> `<data>/clode/baude/2.1.353 daemon
  run ...` (exe the baude). In Task 5's dev-path chain `node .../scripts/stage0.mjs` (exe /usr/pkg/bin/node) stood
  where the shipped clode now is. No process in these chains, nor in the `-p` chain (clode -> baude), is node. The
  wrapper clode stays the daemon's parent, re-parented to init once respawn exits. On arm64 respawn exited at 9 s,
  before the first sample, so its own half of the chain was not seen; the samples show the wrapper clode (exe the
  shipped clode, parent init) over `<data>/clode/baude/2.1.353 daemon run` (exe the baude), and the `-p` chain
  `timeout` -> clode -> baude, as on amd64; no node.
- `daemon status`: rc 0, `version: 2.1.353`, `launcher: <S>/clode`, `control.sock: reachable`; daemon.log as in
  Task 5 ("binary identity unresolvable ... upgrade polling disabled", "control socket bound").
- Seconds: on amd64 the soak's median is 24 s against the dev path's 26 s (Task 6, N=100); its first run took 28 s
  (whether because it unpacks is UNVERIFIED: no unpack timing, and on arm64 run 4 ties run 1). On arm64, 9 s against 9 s. Different N and a different day: the shipped clode is not slower
  on either host, and whether it is faster on amd64 is UNVERIFIED.
- Afterwards: no process of the run left, none in state T, no core, no panic line; the run's two
  `/tmp/cc-daemon-1000/<hash>` dirs removed (the dir was absent before); baude-inputs, the baude, clode's per-version
  notes and the unpack caches removed; the VM deleted (`vmrun list`: container-tools only). The same on arm64,
  where `/tmp/cc-daemon-1000` keeps only its two older dirs, and ~/scratch-baude/t2d7 keeps the clode file, Blink and
  logs. Evidence: `report-t2d7-nb-amd64.txt`, `report-t2d7-nb-arm64.txt` (t2d7.sh v3, cksum 2664789271; amd64 ran
  v1, cksum 1292920142. v3 adds the pkgsrc-prefix detection (v1 hardcoded /usr/pkg, right on amd64), a node-absence
  check of every PATH dir with an ABORT if node is reachable and a line saying whether node is installed at the
  prefix (v1 checked `command -v node`, pkg_info and /usr/pkg/bin/node only), and cleanup changes.

## The shipped clode on OpenBSD 8.0 amd64 (plan 2e Task 6)

MEASURED 2026-12-22 on a temporary Fusion VM (t2e6: OpenBSD 8.0 GENERIC.MP#84, 4 vCPU, 6 GiB, local FFS `/home`
mounted `nodev, nosuid`, no wxallowed; node v24.24.0 for the build, then removed). Tree: `git archive` of db3c05e5.
Script: `baude-arm64-drop/openbsd/t2e6/t2e6.sh` (plan 2d's t2d7.sh, ported: no /proc, so the chains show `ps -o
comm=`; packages under /usr/local; `sha256 -q`). Evidence: `report-t2e6-ob-amd64.txt` and `t2e6/`.

**The leg's path does not build on 8.0 (not fixed).** An openbsd-amd64 release leg exists (scripts/tjs-legs.mjs:
guest OpenBSD 7.9, packages cmake gmake node git bash, WASM/mimalloc/FFI off; `.github/actions/build-leg`,
exec=guest). Run on 8.0 with the leg's settings (CLODE_TJS_VENDOR/OUT in the tree, CLODE_CACHE,
CLODE_BOOTSTRAP_HOST_TARGET=openbsd-amd64), `./build.sh --only engine.source` and `--only engine.compile --needs
assume` both stopped within 1 s: the bootstrap pack's openbsd-amd64 engine (tag openbsd-7.9-amd64, pack
v0.20260831.1) is built on 7.9, and ld.so on 8.0 will not load it: "ld.so: tjs: can't load library 'libc.so.103.0'"
(8.0 has libc.so.104.0). The resolver refuses (exit 1), by design without a node fallback. Its message says the engine
"could not run HEAD's node-shim loader to generate the engine API floor check"; the ld.so line under it is the cause.
`node scripts/build/build-runner.cjs` (the leg's Windows spelling) goes through the same resolver and stops the same way, and
so does a bare `./build.sh` (the front door, no env). The released `clode-0.20261125.1-openbsd-7.9-amd64` (sha256
39ad5f43a90025d05e9a46908f007afede8b413b54dfaae159ef36ce614c7d5d, `t2e6/released-7.9-on-8.0.txt`) prints the same
ld.so line on 8.0 and is killed (rc 137): until a leg builds on 8.0, no released clode runs there. scripts/tjs-legs.mjs
already says why OpenBSD publishes its newest release and not a floor: its comment above the openbsd-amd64 leg (`grep
-n -A6 'EXEMPT from publish-oldest' scripts/tjs-legs.mjs`, lines 433-439 at Task 7) reads "ld.so refuses on libc.so
major mismatch and majors bump nearly every release, in BOTH directions (probe evidence: the 7.9-built tjs died on 7.6
with "can't load library libc.so")". That 7.6 probe is the comment's, not re-run here (UNVERIFIED by this plan); the
other direction, a 7.9-built engine and clode refused on 8.0, is this section's measurement.

**How it was built.** The two engine steps ran as `node scripts/build-tjs.cjs --source-only` (130 s) and
`--build-only` (193 s): the graph steps' own build-tjs.cjs arguments, which is what scripts/build/build-tjs-boot.sh execs when
the resolver reports no slice (engine=node). The rest as the leg: `npm ci --prefix deps/claude`, `node
scripts/build/build-clode-main.mjs`, the leg's bare-engine spawn probe (`tjs-spawn-exit: {"exit_status":0,...}`), then
`CLODE_ASSET_NAME=clode-0.20261125.1-openbsd-8.0-amd64 CLODE_TJS=<engine> node scripts/stage0.mjs bootstrap`, whose
smoke (`--version`, `--help`) passed. The name is scripts/canonical-name.cjs's with floor `uname -r` (8.0; the leg's
floor is 7.9). Engine 7292768 bytes, sha256 51b8c2ac...095edd0e; shipped clode 27859933 bytes, sha256
d1fa9cdc...52af662d. Blink 0001-0028 into clode's data dir by scripts/build-blink.sh (rc 0, 40 s).

**Run (node absent).** `pkg_delete node` (rc 0); then `command -v node` empty, `pkg_info` lists no node,
/usr/local/bin/node gone, no executable node in any PATH dir nor under /bin, /sbin, /usr or /home. The steps as on
NetBSD (CLODE_FORCE_ROUTE=baude, fresh HOMEs with an empty `~/.claude`, no credentials), plus `claude --version`
through the link:

| host | update | respawn --all (dev path, Task 5) | `run -p` / `claude -p` (dev path, Task 4c) | `claude --version` via link | N=20 soak |
|---|---|---|---|---|---|
| OpenBSD 8.0 amd64 (VM t2e6, 4 vCPU) | rc 0, 67 s | rc 0 in 23 s and 23 s, daemon up (22.9 s, 22.4 s) | rc 1 "Not logged in" in 36 s / 32 s, each with a fresh unpack cache (38.2 s with the unpack, 29.3 s after) | rc 0 "2.1.353 (Claude Code)", 8 s | 20/20, min 29 median 29.5 max 37, mean 30.50 |

- The chain (`ps`, comm; both runs alike): `timeout` -> `<S>/clode run respawn --all` (comm clode) ->
  `<data>/clode/baude/2.1.353 respawn --all` (comm 2.1.353) -> `<S>/clode <cache>/.../claude daemon run ...` (comm
  clode: the shipped clode in wrapper mode) -> `<data>/clode/baude/2.1.353 daemon run ...` (comm 2.1.353). In Task 5's
  dev path `node .../scripts/stage0.mjs` stood where the shipped clode is. The `-p` chain: `timeout` -> clode ->
  baude. No node in any sampled chain. The update step's processes were sampled in fix wave W2 (VM tw2ob, the shipped
  clode built from 240aaf0b as above, node removed by `pkg_delete node`; `tw2/ob-amd64/ob/report-update.txt`): `clode
  update` rc 0 in 63 s, and in each of 113 samples, every 0.5 s, the run's processes were one, comm `clode`, and
  no process on the system had comm `node`. (NetBSD 11.1 amd64, node installed and kept off PATH, the same: rc 0 in 73
  s, one process in each of 127 samples, none named `node`; its comm was not read, since NetBSD's `ps -e` puts the
  environment in that column.)
- `daemon status`: rc 0, `version: 2.1.353`, `launcher: <S>/clode`, `control.sock: reachable`; daemon.log as in Task 5
  ("own process start-time probe failed twice — writing a procStart-less lock", "control socket bound").
- Seconds: the soak's first run took 37 s (fresh unpack cache), the others 29-36 s; the dev path's `claude -p` after
  unpacking took 29.3 s. Different N and a different day: the shipped clode is not slower than the dev path here;
  faster is UNVERIFIED. OpenBSD is slower than NetBSD 11.1 amd64's shipped-clode soak (median 24 s), as on the dev path.
- Afterwards: no process of the run left, none in state T, no core, 0 panic or uvm_fault lines in dmesg; both
  `/tmp/cc-daemon-1000/<hash>` dirs removed (the dir was absent before); baude-inputs, the baude, clode's per-version
  notes and the unpack caches removed; the VM deleted (`vmrun list`: container-tools only).

## Plan 2e re-gate (Task 7)

Five hosts, 2026-12-22, Blink built on each by `scripts/build-blink.sh` with 0001-0028 (28 applying, rc 0), plus a
quarter-JIT build (BLINK_JIT_MEMORY_SIZE=8126464) and a 4 GB one (4294967296) for BLINK_BUILT_QUARTER and
BLINK_BUILT_HUGEJIT. Claude Code 2.1.353, no login. The soak as in plan 2d (`BLINK_BUILT=<build> BAUDE_SOAK_N=100 node
--test test/runtimes/blink/baude-soak.online.test.cjs`, TSV hard-linked out while it ran). It runs the blobulated baude, and baude
runs Blink as `-m` (0005 builds that argv), so the soak used the memory mode baude ships with. Why every host: 0025 (the
JIT's memory an anonymous mapping next to Blink's image), 0028 (readlink of /proc/self/fd/N) and 0005's amendment are
code every host compiles. 0024 (eventfd emulation), 0026 (--no-execute-only) and 0027 (the MADV_DONTNEED probe) are
configure-selected; their answers on each host are below. Trees: `git archive` of 976a1c97 on the arm64 hosts, and
d6d539bd (976a1c97 plus a /sbin program in the host-tools test, below) on the amd64 VMs. Evidence in
`baude-arm64-drop/openbsd/`: `report-t2e7-nb-arm64.txt` and `report-t2e7-ubuntu-arm64.txt` (relay
`t2e7-relay/t2e7-{nb,ubuntu}-arm64.sh` + `t2e7-common.sh`, the VMs one after the other on the same M1, NetBSD first;
logs in `t2e7/{nb,ubuntu}-arm64/`), `t2e7/ob-amd64/` and `t2e7/nb-amd64/` (temporary Fusion VMs t2e7ob, OpenBSD 8.0
GENERIC.MP#84, and t2e7nb, NetBSD 11.1 GENERIC, 4 vCPU and 6 GiB each, local FFS; script `t2e7/local/t2e7-local.sh`,
phases prep, soak, zc and final), `report-t2e7-linux-x64.txt` (`baude-dev`, 6 vCPU: both soaks, then, at fix round 1, the q and h builds, the
configure lines, `nm`, the 0025 placement and the five test files against the soak's b build, with the commands) and
`t2e7/local/`. The two amd64
VMs' soaks ran one after the other, NetBSD first. linux-x64's first soak ran while both VMs were up (installing,
building, testing, then idle); its second ran with no other VM up.

| host | plan 2d (0001-0023) | plan 2e (0001-0028) | soak wall, 2e |
|---|---|---|---|
| OpenBSD 8.0 amd64 (new) | not run | 100/100, min 28 median 29 max 38, mean 29.35 | 2960 s |
| NetBSD 11.1 amd64 | 100/100, min 23 median 26 max 38, mean 26.29 | 100/100, min 23 median 25 max 31, mean 25.11 | 2558 s |
| NetBSD 11 arm64 | 100/100, min 8 median 9 max 14, mean 9.04 | 100/100, min 8 median 9 max 14, mean 9.19 | 942 s |
| Ubuntu 24 arm64 | 100/100, min 8 median 9 max 12, mean 8.92 | 100/100, min 8 median 9 max 19, mean 9.03 | 979 s |
| linux-x64 `baude-dev`, run 1 (Mac shared with both VMs) | 100/100, min 16 median 17 max 20, mean 17.07 | 100/100, min 19 median 20 max 25, mean 20.66 | 2107 s |
| linux-x64 `baude-dev`, run 2 (alone) | (the same) | 100/100, min 17 median 18 max 21, mean 17.86 | 1808 s |

Every soak printed `soak: N=100 ok=100 crash=0 hang=0 wrong=0`. Medians against plan 2d: NetBSD amd64 25 s (26), both
arm64 hosts 9 s (9). Each host's maximum but linux-x64 run 1's is its run 1, which fills the shared unpack cache (OpenBSD 38 s,
NetBSD amd64 31 s, NetBSD arm64 14 s, Ubuntu 19 s); the rest of Ubuntu's took 8-11 s. OpenBSD has no plan 2d number;
its 29 s median is in line with Task 4c's single dev-path `claude -p` (29.3 s after the unpack) and Task 6's shipped-clode N=20
soak (median 29.5 s).

**linux-x64: 20 s in run 1 is the shared Mac, not 0001-0028.** Run 1 (10:33-11:08 EST) took 19-25 s while both VMs were up:
installing, building and running their test files until about 10:51, idle after (its runs 51-100, from about then,
still took 19-23 s: 21 at 19 s, 17 at 20, 9 at 21, 2 at 22, 1 at 23; `t2e7/local/linux-x64-soak.tsv`). An interleaved A/B afterwards (`t2e7/local/ab.cjs`: one upstream
fetch, two baudes from it, each unpacked once, then 10 alternating rounds; Fusion running container-tools only) gave
plan 2d's Blink (0001-0023, `/home/tester/t2d6-b`) a median of 17.24 s (16.94-17.85) and this Blink 17.37 s
(17.12-17.72), 0.8% apart, each faster in 5 of 10 rounds (`t2e7/local/linux-x64-ab.txt`). Run 2, the same soak with
no other VM up, took 17-21 s, median 18 against plan 2d's 17 (mean 17.86 against 17.07; its 21 s maximum is run 1):
smaller than the 3-4 s this container has moved between days before (16 -> 20 s at plan 2c, 20 -> 17 s at plan 2d;
see those sections), and the A/B finds no difference between the two Blinks.

**-Z JIT counters, a real `claude -p hello` on OpenBSD 8.0 amd64** (`zclaude.cjs` as in plan 2d: unpack once, then
the unpacked claude under the same Blink with baude's argv, three times with `-Z`, once without; `t2e7/ob-amd64/zc.txt`):

| host | jit_staged_flushes | jit_staged_flushes_idle | jit_blocks_retired | -Z seconds | plain |
|---|---|---|---|---|---|
| OpenBSD 8.0 amd64 (0001-0028) | 29+29, 30, 27+28 | 0 | 2437+2548, 2548, 2325+2547 | 33.06, 33.25, 33.36 | 28.39 |
| NetBSD 11.1 amd64 (plan 2d, 0001-0023) | 27+28, 24+26, 27+27 | 0 | 2197+2307, 2087+2307, 2086+2304 | 25.35, 25.47, 25.23 | 23.41 |

No `jit_memory_refused` line in any run (PrintStats prints only nonzero counters): the JIT had its memory throughout.
OpenBSD flushes about as often as NetBSD amd64 did in plan 2d (0 idle) and retires about 10% more blocks per stat
block (2325-2548 against 2086-2307);
whether that is OpenBSD's own cost or 0025-0028's is not separated (UNVERIFIED: plan 2d has no OpenBSD row, and
NetBSD amd64's counters were not re-taken with 0001-0028).

**0025: where the JIT's memory went** (blink.log's "jit memory:" line, `blink -Z -L <log> -m minsd-static plain`, 3
runs per host, `jit_memory_refused` 0 each time):

| host | placement (3 runs) | reach | 4 GB JIT build | bench N=2e7 (5 alternating runs, medians) |
|---|---|---|---|---|
| OpenBSD 8.0 amd64 | below the image, 3/3 | 2047 MB | refused: "jit: no memory for JIT code within 2047 MB of blink's own code (ERANGE); running without the JIT, as under -j", `jit_memory_refused` 1, guest right | 319 vs 12042 ms, 37.7x |
| NetBSD 11.1 amd64 | below 3/3; in 30 more runs 25 below, 5 above (`t2e7/nb-amd64/placement-30.txt`, counts only); again in W2, raw lines kept: 27 below, 3 above, every run right (`tw2/nb-amd64/nb/placement-30-raw.txt`) | 2047 MB | the same, 2047 MB | 248 vs 8153 ms, 32.8x |
| NetBSD 11 arm64 | below 3/3 | 127 MB | the same, "within 127 MB" (arm64 BL reach) | 237 vs 2523 ms, 10.7x |
| Ubuntu 24 arm64 | below 3/3 | 127 MB | the same, "within 127 MB" | 235 vs 2510 ms, 10.7x |
| linux-x64 (`baude-dev`, fix round 1) | below 3/3 | 2047 MB | the same, 2047 MB | 387 vs 11768 ms, 30.4x (the blink-build test's own bench, 1 run, while the controller's fresh suite ran in the same container); W2 ran test/runtimes/blink/blink-build.test.cjs alone (TAP): its "bench is at least 5x faster ..." test printed "bench N=2e7: JIT 231 ms, -j 8053 ms, 34.9x" (`tw2/linux-x64-blink-build-tap.txt`) |

NetBSD amd64's "above" placement (5 of 30 runs in Task 7's sample, `t2e7/nb-amd64/placement-30.txt`; 3 of 30 in W2's,
`tw2/nb-amd64/nb/placement-30-raw.txt`; 8 of 60 together) puts the arena 64 MB above the image, where the brk heap
would grow (Task 4b). The soak's runs did not log their placement, so how many of the 100 got "above" is not known
(UNVERIFIED); at 5 in 30 some almost surely did, and all 100 passed. Fix wave W2 stressed it (NetBSD 11.1 amd64 VM
tw2nb, Blink 0001-0028; `tw2/nb-amd64/nb/report-nb-brk.txt`): a guest that grows its break 300 MB, 1 MB per
sbrk(), and checks every page (`tw2/src/brkgrow.c`) ran right in 38 of 38 runs, 3 of them with the arena above (no
knob places it: 0025's hints are compile-time, so the runs were repeated until 3 landed above). The guest's break
is Blink's guest memory (0x110001022000 up), not the host heap: in the first "above" run's /proc/<pid>/maps nothing
is mapped between the end of Blink's .bss (0x7ee000) and the arena (0x47f0000), and ktrace of a run shows Blink making
no break(2) call (1761 mmap). Nor did a real `claude -p hello` under the baude (2.1.353): 158964 syscalls, 0 break
(`tw2/nb-amd64/nb/nb-baude-break.txt`). So the 64 MB is room for a host brk heap these workloads do not grow; a
workload whose host malloc does use brk past 64 MB remains UNVERIFIED.

**The configure-selected patches on each host** (`configure.log`, make.log, `nm blink`):

| host | 0024: eventfd() | `nm blink \| grep -c EventfdEmu` (of all symbols) | 0026: -Wl,--no-execute-only | code PT_LOAD | 0027: DONTNEED keeps private writes |
|---|---|---|---|---|---|
| OpenBSD 8.0 amd64 | no | 12 (of 4292): the emulation, as intended | yes (make.log has it) | R E | yes (0018's path) |
| NetBSD 11.1 amd64 | yes | 0 (of 2732) | no | R E | yes |
| NetBSD 11 arm64 | yes | 0 (of 2645) | no | R E | yes |
| Ubuntu 24 arm64 | yes | 0 (of 2643) | no | R E | no |
| linux-x64 (`baude-dev`, fix round 1) | yes | 0 (of 2720) | no | R E | no |

So 0024 compiles to nothing and 0026 changes no link line on both arm64 hosts (measured now; they were UNVERIFIED
there), and 0027's probe takes 0018's path on NetBSD arm64 as on NetBSD amd64 and OpenBSD, and Linux's own discard on
Ubuntu, which is what each host's madvise does (Task 4c measured the probe natively on the amd64 hosts; on the arm64
hosts only the configure answer was recorded).

**0026, a deliberate security trade-off on OpenBSD.** OpenBSD 8.0's cc links amd64 programs execute-only. 0026 links
Blink's own program with `-Wl,--no-execute-only` there (configure probes the flag; GNU ld elsewhere does not know it),
so Blink's code pages are readable as well as executable, because its JIT copies micro-op function bodies out of them.
That turns off OpenBSD's execute-only protection for Blink's own code only: the system, libc and every other program
keep it, and the user changes nothing (no sysctl, no wxallowed mount, no login class). The alternative, a JIT that
calls the micro-ops instead of copying them, keeps execute-only but was not built, and its cost is UNVERIFIED.

**Test files, 0 fail on every host** (tests / pass / fail / skipped, with BLINK_BUILT, BLINK_BUILT_QUARTER and
BLINK_BUILT_HUGEJIT; BAUDE_GUESTS on the BSDs from `t2e7-relay/guests.tgz`, 37 guests built at 976a1c97 on linux-x64;
Ubuntu's tests compiled their own):

| file | OpenBSD 8.0 amd64 | NetBSD 11.1 amd64 | NetBSD 11 arm64 | Ubuntu 24 arm64 | linux-x64 (`baude-dev`, fix round 1) |
|---|---|---|---|---|---|
| blink-build | 42/41/0/1 | 42/41/0/1 | 42/39/0/3 | 42/41/0/1 | 42/41/0/1 |
| baude-unpack | 31/28/0/3 | 31/25/0/6 | 31/25/0/6 | 31/25/0/6 | 31/25/0/6 |
| baude-guest | 15/15/0/0 | 15/15/0/0 | 15/15/0/0 | 15/15/0/0 | 15/15/0/0 |
| baude-soak | 10/10/0/0 | 10/10/0/0 | 10/10/0/0 | 10/10/0/0 | 10/10/0/0 |
| clode-launch | 39/34/0/5 | 39/34/0/5 | 39/34/0/5 | 39/38/0/1 | 39/38/0/1 |

- Skips: blink-build: 0003 (no vm.max_map_count) on the BSDs, also 0001 (this gcc reports no oversized frame) on
  NetBSD arm64, and the x64-BSD host-tools test on the arm64 hosts and Linux. baude-unpack: the root-only cache-owner
  test everywhere; where /proc/self/exe opens (NetBSD, Linux) the five argv0 tests that need a chroot without /proc;
  on OpenBSD the plan-1 in-use test and proc-preferred (no /proc). clode-launch: the four real-/proc prune tests
  (Linux only) and the OpenBSD-only fstat test on the other hosts; on OpenBSD, the /proc-scan test.
- baude-unpack's move-aside tests ("an unpack dir that lost a part is moved aside and unpacked again", "a running
  session's unpack dir set aside by another run ... leaves it running") pass on all five hosts.
- The prune's view (clode-launch.cjs runningProcs, asked live by each run): /proc/<pid>/exe on NetBSD 11.1 amd64 and
  NetBSD 11 arm64 (procfs mounted on both, `procfs on /proc type procfs`) and on Ubuntu; ps plus fstat text rows on
  OpenBSD. Each scan saw its own node.
- The host-tools test (0022; review focus 4) now also runs a /sbin program, `/sbin/sysctl -n kern.ostype`, which must
  print the host's name and be left to the host ("ELF is ... executable"): passed on OpenBSD 8.0 amd64 and NetBSD
  11.1 amd64 (commit d6d539bd).
- Build warnings: OpenBSD 3 (its linker's strcpy/stpcpy/sprintf notes), NetBSD amd64 1 (0001's frame), NetBSD arm64 0,
  Ubuntu and linux-x64 2, as in plan 2d.

**Memory refusals on OpenBSD (review focus 5).** OpenBSD's default datasize here was 1572864 KB. Run under smaller
datasize limits (`(ulimit -d KB; ./b/blink -Z -L out/r2-KB.log -m guests/minsd-static plain)`, by hand over ssh; the
exact command heads `t2e7/local/ob-ulimit-d.txt`), Blink placed its 31 MB JIT arena (blink.log's "jit memory:" line)
and ran right at 4096, 8192 and 65536 KB with no `jit_memory_refused` line on -Z's stderr, which Blink prints only
when nonzero, so 0: datasize did not limit that mapping, so it
does not reach 0025's "the host refused memory for JIT code" branch, which stays UNVERIFIED on OpenBSD (Task 4b's
Linux RLIMIT_DATA bisect is its only evidence). At 1024 KB Blink stopped at once with "baude: out of memory" and rc 1,
a message, not a bare SIGSEGV (node itself could not start there: "ksh: node: Cannot allocate memory"). A W^X refusal
was not provoked: Blink's JIT maps read-write and then read-execute (0025), which OpenBSD allows without wxallowed;
what a W^X refusal looks like is UNVERIFIED.

**Afterwards**, on each host: no process of the run left, none in state T, no core, no upstream bytes, no panic
(NetBSD and OpenBSD dmesg, 0 panic or uvm_fault lines; Ubuntu's dmesg is root-only), no /tmp/cc-daemon-<uid> dir made
by a run (NetBSD arm64 kept the two it had before, `0e39d91c` and `7b76e6a7`). The arm64 relay removed its scratch
dirs. Both amd64 VMs were deleted after their evidence was copied off and cksum-checked (17 and 26 files); `vmrun
list` shows container-tools only.

### Post-plan fix wave re-gate (58c07bb2)

The fixes after 24accd50 changed Blink objects: jit.o on every host (0025's ReserveJitMemory() asserts it runs once)
and eventfd_emu.o where the emulation is built (0024: a read or write holds the eventfd it found; SOCK_CLOEXEC). So
the gate above ran again at 58c07bb2 on all five hosts, the same way (soak; the four Blink/baude test files plus
test/launcher/clode-launch.test.cjs), with a fourth Blink build, `BLINK_EVENTFD_EMULATED=1`, passed as BLINK_BUILT_EVENTFD_EMU
for 0024's new forced-emulation test. 2026-12-22/23. Evidence in `baude-arm64-drop/openbsd/` (cksums):
`report-trg-ob-amd64.txt` (689503344 14229), `report-trg-nb-amd64.txt` (3621259890 9432), `report-trg-nb-arm64.txt`
(2992054768 13857), `report-trg-ubuntu-arm64.txt` (847205711 12866), `report-trg-linux-x64.txt` (1258153309 8440),
logs in `trg/`. The arm64 relay is `trg-relay/` (Task 7's, with the new tree and guests); the amd64 VMs ran
`trg/local/trg-local.sh`. The local soaks ran one at a time, linux-x64's with Fusion running container-tools only.

| host | Task 7 (976a1c97) | 58c07bb2 | soak wall |
|---|---|---|---|
| OpenBSD 8.0 amd64 | 100/100, min 28 median 29 max 38, mean 29.35 | 100/100, min 28 median 29 max 35, mean 29.30 | 2957 s |
| NetBSD 11.1 amd64 | 100/100, min 23 median 25 max 31, mean 25.11 | 100/100, min 23 median 24 max 29, mean 23.96 | 2438 s |
| NetBSD 11 arm64 | 100/100, min 8 median 9 max 14, mean 9.19 | 100/100, min 8 median 9 max 12, mean 9.27 | 947 s |
| Ubuntu 24 arm64 | 100/100, min 8 median 9 max 19, mean 9.03 | 100/100, min 8 median 9 max 11, mean 8.88 | 965 s |
| linux-x64 `baude-dev` (alone) | run 2: 100/100, min 17 median 18 max 21, mean 17.86 | 100/100, min 18 median 19 max 26, mean 19.90 | 2025 s |

Every soak printed `soak: N=100 ok=100 crash=0 hang=0 wrong=0`. **linux-x64, 18 s -> 19 s, is the container.** An
interleaved A/B right after its soak (`t2e7/local/ab.cjs`, 10 rounds, the same container and hour) gave Task 7's
Blink (`/home/tester/t2e7/b`) a median of 19.19 s and 58c07bb2's (`/home/tester/trg/b`) 19.11 s; Task 7's own A/B
had that same Task 7 build at 17.37 s. So the container was about 1.8 s slower on this day, and the two Blinks are
the same speed; the cause of the slowdown is not measured (UNVERIFIED).

Test files (tests / pass / fail / skipped), 0 fail everywhere:

| file | OpenBSD 8.0 amd64 | NetBSD 11.1 amd64 | NetBSD 11 arm64 | Ubuntu 24 arm64 | linux-x64 |
|---|---|---|---|---|---|
| blink-build | 43/41/0/2 | 43/42/0/1 | 43/40/0/3 | 43/42/0/1 | 43/42/0/1 |
| baude-unpack | 31/28/0/3 | 31/25/0/6 | 31/25/0/6 | 31/25/0/6 | 31/25/0/6 |
| baude-guest | 15/15/0/0 | 15/15/0/0 | 15/15/0/0 | 15/15/0/0 | 15/15/0/0 |
| baude-soak | 10/10/0/0 | 10/10/0/0 | 10/10/0/0 | 10/10/0/0 | 10/10/0/0 |
| clode-launch | 45/38/0/7 | 45/39/0/6 | 45/39/0/6 | 45/44/0/1 | 45/44/0/1 |

- 0024's forced-emulation test ("a build with the eventfd emulation forced on passes the eventfd and epoll fixtures")
  passed on NetBSD 11.1 amd64, NetBSD 11 arm64, Ubuntu and linux-x64; on OpenBSD it skips ("configure found no
  eventfd() here: the default build is the emulation"), which is OpenBSD's extra blink-build skip. `nm blink | grep
  -c EventfdEmu`: 0 in the default build and 12 in the forced one on the four hosts with eventfd() (2732 symbols on
  NetBSD amd64, 2720 on linux-x64); 12 in both on OpenBSD.
- The configure answers (0024, 0026, 0027) are Task 7's on every host.
- 0025: the JIT's memory below Blink's image 3/3 on OpenBSD, both arm64 hosts and linux-x64; on NetBSD amd64 2 below
  and 1 above, then 25 below and 5 above in 30 more runs (`trg/nb-amd64/placement-30.txt`). The 4 GB build was
  refused with "jit: no memory for JIT code within 2047 MB (127 MB on arm64) of blink's own code (ERANGE); running
  without the JIT, as under -j" and `jit_memory_refused` 1 on every host.
- Bench (bench.cjs, 5 alternating runs, medians): OpenBSD 262 vs 10030 ms, 38.3x; NetBSD amd64 242 vs 7974 ms,
  32.9x; NetBSD arm64 240 vs 2531 ms, 10.6x; Ubuntu 237 vs 2550 ms, 10.7x; linux-x64 the blink-build test's own
  bench, 228 vs 7415 ms, 32.5x (both VMs busy then).
- The prune's view as in Task 7: ps plus fstat on OpenBSD, /proc/<pid>/exe elsewhere.
- -Z for a real `claude -p hello` on OpenBSD 8.0 amd64 (`trg/ob-amd64/zc.txt`): jit_staged_flushes 27+27, 27+30,
  29+30 (Task 7: 29+29, 30, 27+28); jit_staged_flushes_idle 0; jit_blocks_retired 2437+2658, 2325+2546, 2328+2550
  (Task 7: 2437+2548, 2548, 2325+2547); -Z seconds 35.91, 35.82, 33.54 (Task 7: 33.06-33.36); plain 29.22 (28.39);
  no `jit_memory_refused` line.
- Afterwards, as in Task 7: no process of a run left, none in state T, no core, no upstream bytes, no panic, no
  /tmp/cc-daemon-<uid> dir made by a run; both amd64 VMs deleted after their evidence was copied off and
  cksum-checked (19 files each); `vmrun list`: container-tools only.

## Final soak (Task 4)

All soaks ran serially (one run at a time) as `soak.sh` (`scripts/probe/baude-soak.sh -n 100 -t 90 -e 1 -m
'Not logged in'` over the 48-layout PAD sweep of Task 3), with a baude blobulated in scratch from Claude Code 2.1.353
and the Blink that `scripts/build-blink.sh` built from this tree's patches. The upstream bytes stayed in scratch and
were deleted after. Nothing else of Task 4's ran in the container during p9full, njfull or p11ful; for p8full that
was not recorded, so experiment runs may have overlapped it.

| soak | patches | window (UTC) | result |
|---|---|---|---|
| `soaks/p8full` | 0001-0008 | 14:25:37-14:54:16 | `soak: N=100 ok=95 crash=5 hang=0 wrong=0`: 3 sigill-jit, 1 Blink assertion, 1 segv-residual |
| `soaks/p9full` | 0001-0009 | 15:25:09-15:52:26 | `soak: N=100 ok=96 crash=4 hang=0 wrong=0`: 4 segv-residual |
| `soaks/njfull` | 0001-0009, 0007's fix, JIT off (scratch) | 16:31:50-17:34:19 | `soak: N=100 ok=100 crash=0 hang=0 wrong=0` |
| `soaks/p11ful` (final) | 0001-0010, 0007's fix | 18:08:37-18:36:03 | `soak: N=100 ok=100 crash=0 hang=0 wrong=0` |

Time per run (soak.tsv, median of all 100): 16 s with the JIT (p11ful; two entries read -4 and -2 s because the
container's clock was stepped back mid-run), 37 s with it off (njfull, 21-58 s). baude runs with the JIT; nothing
here changes that.

Of the classes Task 3 found, segv-raise-setjmp, bun-panic-connecting-socket and both hangs had 0 in the 400 serial
soak runs from p8full on; sigill-jit had 3 in p8full and 0 since.

## The soak harness: per-run seconds and orphans (plan 2c Task 5)

`scripts/probe/baude-soak.sh` changed in two ways (commit 913f0cfc and its follow-up). How runs are classified as
ok/crash/hang/wrong is unchanged.

- **Seconds.** Per-run seconds are now the difference of two /proc/uptime readings, rounded to whole seconds. They
  used to be the difference of two `date +%s` readings. /proc/uptime does not move with a wall-clock step such as
  the -4 s entry in the plan-2b x64 re-soak (per kernel source: Linux's boottime clock, NetBSD procfs's uptime; not
  measured with a real clock step: UNVERIFIED). That entry's own cause stays UNVERIFIED. /proc/uptime was measured
  advancing on every soak host (relay t2c5, drop dir report-t2c5-*.txt) across `sleep 2`:
  - Ubuntu arm64: `114750.55` then `114752.60`.
  - NetBSD 11 arm64 (procfs): `40403.78` then `40406.00`.
  - linux-x64 `baude-dev`: `7346.54` then `7347.55` across `sleep 1`.

  Three soak runs of `sleep 2` gave 2 2 2 on both relay hosts. Where /proc/uptime is unreadable (macOS, not a soak
  host) the script falls back to `date` and records a negative difference as 0. A test steps a stub `date` an hour
  per call and checks the step never shows as a negative or hour-long run. The online gate now prints
  `seconds: n= min= median= max=` beside its `soak:` line.
- **Orphans.** Each run's command gets `BAUDE_SOAK_RUN=<work dir name>-<run, 6 digits>` in its environment. The marker
  is unique per run and has the same length for every run, so every run's environment moves by the same bytes. It
  does move them relative to plan 2b (about 40 bytes more), so which PAD values hit the layout-decided hang
  (hang-no-output) may differ from plan 2b's record: do not compare pad indices across that change. After every run,
  ok and crash included, every process still carrying the marker is STOPped and re-read until the set is stable, then
  KILLed; a pid STOPped on an earlier read but absent from the final set (it exited, and its pid may have been
  reused) is sent CONT, so no unrelated process is left stopped. kill_tree (the hang path) does the same. No process
  groups are used.
  - The environments are read through /proc/<pid>/environ, chosen at startup by a probe. Relay t2c5 measured this
    method on both relay hosts. NetBSD's `ps -e` also shows the environment there and is the fallback. macOS gets
    no sweep.
  - Relay t2c5, both hosts: a command that double-forks a sleeper and exits 0, or dies by SEGV, left 2 sleepers per 2
    runs with the old script and none with the new one.
  - `test/runtimes/blink/baude-soak.test.cjs` passed 10 of 10 on linux-x64, Ubuntu arm64 and NetBSD, including that processes
    outside the run survive.
  - A short real soak, N=5, gave `ok=5` on all three hosts.
  - Known gap: a descendant that drops or rewrites `BAUDE_SOAK_RUN` in its environment escapes the sweep. So do
    processes whose environment the soak's user cannot read.

## Setup for every measurement below (linux-x64, Task 3, 2026-12-20)

- Host: container `baude-dev` (Ubuntu 24.04, x86-64, 6 CPUs, 16 GB), user `tester`. Docker's engine VM is
  boot2docker on a Mac. Its clock is adjusted now and then, so a wall time can be off by a few seconds; one run was
  logged at -3 s.
- Blink: the pin (a46517e) plus patches 0001-0006, built with `sh scripts/build-blink.sh $R/blink-out` (`R` is a scratch
  dir, here `/home/tester/rel`).
- Upstream: 2.1.353 `linux-x64-musl`, fetched by `fetchClaude` (test/lib/baude-online.cjs) and checked against the release
  manifest's sha256. It was blobulated with `blobulateBaude` into `$R/baude`, which has payload sha256
  `def729b72b24f20260aebfcd74fada5a1dbcfc6fd85c22970dd9966617c6d7d0`. The upstream bytes, the baude file and every
  unpack cache were deleted afterwards.
- No login, a fresh `HOME` and `XDG_CACHE_HOME` per soak, `ulimit -c 0`. In every soak the unpacked claude is at
  `$XDG_CACHE_HOME/clode/baude/<sha>/claude`, and the guest sees that path as its argv[0].
- `baude-soak.sh` wraps every run in a small sh script that saves the run's output and blink.log. The class of a run is
  read from that saved output.
- Experiments sometimes ran concurrently, in 2 to 4 lanes, each with its own HOME and cache. The concurrency is named
  wherever it applies. Concurrency is not what triggers any of the classes below: the serial soaks hit every class. (3 rounds of 2
  simultaneous runs also gave 5 ok and 1 hang.)

## The earlier measurements (overlay spike, 2026-12-20)

These come from the spike, before plan 2a. The spike spec is gitignored, so this is their tracked copy. `claude -p
hello`, no auth:

| variant | runs | ok (rc=1, ~16-17 s) | crash (SIGSEGV 139 / abort 134, ~4-5 s) | hang (killed at 45-90 s) |
|---|---|---|---|---|
| unpatched overlay (`blink-orig -C root:`) | 24 | 12 | 9 | 3 |
| Spike A (`blink-A -C root:`) | 25 | 11 | 10 | 4 |
| Spike B (`blink-orig -C /`, PT_INTERP edited) | 13 | 8 | 3 | 2 |

Other spike findings:
- `doctor` under `-j` gave 10/10 SIGSEGV.
- Blink's `-s` (syscall logging) crashes the guest at startup.
- Task 2's `baude-state-on-host` test, in 7 runs, gave 2 pass, 2 SIGSEGV after `Not logged in`, 1 hang past 90 s,
  and 2 failures whose cause was not captured.

## Baseline: N=100 (Task 3)

```
soak: N=100 ok=61 crash=20 hang=19 wrong=0
```

It ran from 2026-12-20T11:30:21Z to 12:19:07Z. The ok runs averaged 17.9 s, and every crash came at 5-6 s, except the
SIGILL at 10 s.

Command: `sh scripts/probe/baude-soak.sh -n 100 -t 90 -e 1 -m 'Not logged in' -o soak.tsv -- runpad.sh -p hello`.
`runpad.sh` runs `$R/baude -p hello` in `$D/proj` with exactly this environment:

```
env -i HOME=$D/home XDG_CACHE_HOME=$D/cache PATH=/usr/bin:/bin USER=tester TERM=xterm PAD=<k zeros> $R/baude -p hello
```

`D` is `/home/tester/rel/base`, and k = (run-1) mod 48, so the 100 runs sweep 48 stack layouts. This sweep is
deliberate. See the hang-no-output class: whether a run hangs at startup is decided by the exact bytes of its
environment and paths. A soak in one fixed environment measures only the one layout that environment gives. The first
two attempts at this baseline, both with a fixed environment, showed this. HOME, XDG_CACHE_HOME and D were set without
PAD:
- without USER and TERM: 7 of 7 runs hung, and I stopped it;
- with USER, LOGNAME and TERM: 5 of 5 hung in one attempt, and 2 of 2 in a rerun with the same environment.

All of those hangs were the no-output kind.

The baseline ran alone for its first ~45 runs. After that 1 or 2 experiment lanes ran beside it.

Classes in the baseline, read from each run's output (pad = k):

| class | runs | pads |
|---|---|---|
| ok | 61 | |
| segv-raise-setjmp | 9 | 4, 19, 5, 6, 27, 30, 32, 34, 41 |
| bun-panic-connecting-socket | 10 | 8, 24, 32, 33, 38, 1, 24, 28, 0, 2 |
| sigill-jit (new) | 1 | 31 |
| hang-after-output | 18 | 6, 10, 14, 17, 20, 23, 29, 35, 40, 45, 3, 18, 25, 26, 34, 46, 47, 1 |
| hang-no-output | 1 | 29 |

The SIGSEGV faulting addresses were 0x421 (3 runs), 0x616C632F6374653F, 0x11BE5F8, 0xC10, 0x2F726F736976729D, 0x39
and 0x11BFD98.

Layout is not the only trigger. The same pad can end differently: pad 29 hung after its output in run 30 and before any
output in run 78, and pad 24 gave a panic twice.

## Class: segv-raise-setjmp

**What it looks like.** The guest dies of SIGSEGV 4-6 s in, with JIT on. Blink logs `terminating due to SIGSEGV
(rip=0x45400005dc89 code=0 faultaddr=…) while blink was running a system call`, and the guest backtrace is musl
`_setjmp+0x76` ← `raise+0x3d`. That raise is **not the fault**. It is Bun's crash handler re-raising after it has
reported the real fault. Bun prints that fault first on stderr:

```
panic: Segmentation fault at address 0xC10
Registers: ... r13=0xc00 ... rip=0x82d8ce9
Code at rip: 49 8b 45 10 48 85 c0 74 ee 4c 89 ef 31 f6 ff d0
```

**The faulting guest instructions** (objdump of upstream's claude; the rip is in Bun's report), measured over 10
`doctor` crashes under JIT:
- `0x82d8ce9 mov 0x10(%r13),%rax` inside the loop `r13 = r13->next (+0x8); rax = r13->cb (+0x10); if rax: call
  rax(r13, 0)`. It walks a linked list of nodes with callbacks. 2 of the 10 crashed here, at faultaddr 0xc10 and
  0x616c632f6374653f.
- `0x82c0e1c mov %rsi,0x38(%rdx)` inside `rsi->next(+0x40) = ctx->head(+0x28); rsi->prev(+0x38) = 0; ctx->head->prev =
  rsi`. That is a doubly linked list insert at a head. 6 of the 10 crashed here, at faultaddr 0x2f726f736976729d (2),
  0x4842762f586d519e (2) and 0x421 (2).
- `0x82c169c decl 0x110(%rax)`, after `rax = *(rbx->+0x8)`. 2 of the 10 crashed here, both at faultaddr 0x5e300000111.

Several faulting addresses are ASCII:
- 0x616C632F6374653F is `?etc/cla`, the start of `/etc/claude-code`;
- 0x2F726F736976729D is `?rvisor/`;
- 0x74656C6500000039, measured in the HTTPS_PROXY variant below, is `9\0\0\0elet`.

So list pointers are being read out of memory that now holds strings: freed and reused, or never initialized.

**Reproducers and hit rates.**
- `doctor` with JIT, Blink run directly on an unpacked claude, in a pty: **10/20 SIGSEGV**, each at 4-5 s. The other 10
  were ok (rc 0) at 8-10 s. 1 other lane ran beside it.
  ```
  env -i HOME=$H PATH=/usr/bin:/bin TERM=xterm USER=tester \
    script -qec "$R/blink-out/blink -m -L $H/../blink.log -C / $C/claude doctor" /dev/null </dev/null
  ```
  `C` is an unpack dir (`$XDG_CACHE_HOME/clode/baude/<sha>`) made by one earlier baude run; `H` is any empty HOME.
- `doctor` with `-j` (no JIT), same command plus `-j`: **13/20 SIGSEGV**, all at faultaddr 0xc10 and rip 0x82d8ce9, at
  14-16 s. 1 run was the panic below, and 6 were ok at 21-40 s. In this mode the crash repeats exactly: the same rip,
  faultaddr, guest stack and thread FS (0x200014e53b30), and Blink's OPS counter is within 1.5% (109.4M-110.9M).
  `-p hello -j` crashes the same way at the same rip.
- `-p hello` (the baseline): 9/100.

**It is not the JIT and not the overlay:**
- it happens with `-j`;
- it happens with `-C /` (no overlay), which is all of these runs.

**It needs network activity.** (Superseded: the madvise cause measured later, patch 0007, explains these crashes.) With `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` added, `-p hello` gave 10/10 ok, then
19/20 ok and 1 SIGSEGV. The class of that one was not captured: the scratch runner reused its output file. That makes
29 ok of 30, at 13-14 s instead of 17. With `HTTPS_PROXY=http://127.0.0.1:9` (a closed port, so connects are refused)
it still crashed: 10 runs gave 4 SIGSEGV, 2 hang and 4 ok. The SIGSEGV faultaddrs were 0xC10, 0x74656C6500000039,
0x421 and 0x6E696D64612D9C. These control runs ran concurrently in 2 lanes.

**Host strace of a crash** (`strace -f -e trace=socket,connect,close,…,epoll_*,eventfd2`, `-p hello` at JIT, 2 of 3
runs crashed). In the 0xc10 run:
- The faulting thread is a second Bun event loop: its own epoll (fd 7) and eventfd (fd 8, the only fd registered on
  it).
- No socket was ever added to that epoll before the crash.
- The getaddrinfo thread (musl: UDP `connect` to port 65535 for address sorting, then a UDP DNS socket) finished about
  80 ms before.

So the crash comes after DNS resolution hands its result back to the event loop, and before any TCP socket exists.
Under a full `strace -f`, `doctor -j` ran to rc 0 (1 run), so tracing perturbs the timing.

**Suspected cause (UNVERIFIED).** Corruption of Bun's usockets lists, on the path where a resolved DNS result passes
from the resolver thread to the HTTP thread's event loop. Under Linux the same binary does not crash, so a Blink
emulation difference in that cross-thread hand-off is the suspect: the atomics or futex behaviour. Facts so far:
- Blink answers `futex(FUTEX_WAIT_BITSET)` (op 9) with EINVAL: syscall.c:809-819 at the pin plus patches 0001-0006, "will be supported soon".
  Every completed run logs 1700-6700 `unsupported futex op 0x9` lines in about 20 ms at exit.
- The crash runs logged none of those lines before dying. So op 9 is not shown to be involved in this class.

**Cause (Task 4, measured): madvise(MADV_DONTNEED) was a no-op.** Blink a46517e's `SysMadvise` answers
MADV_DONTNEED with 0 and changes nothing. On Linux the next read of a private anonymous page after MADV_DONTNEED sees
zeros, and a private file page sees the file again; a shared page keeps its bytes. Under Blink the guest kept reading
its old bytes, which fits the ASCII fault addresses: strings where zeroed list pointers were expected. Evidence, all
with `doctor -j` (the command above):
- Unpatched vs. a build that zeroes on MADV_DONTNEED, 2 lanes each, 4 lanes concurrent: **11/20 crashed** (9 SIGSEGV,
  2 kind=invalid panics) vs. **0/16**.
- One binary that logs every MADV_DONTNEED, with zeroing switched by an env var (the only difference), 2 lanes:
  zeroing off **9/12 crashed** (8 SIGSEGV, 1 panic), zeroing on **0/12**. A crashing run logged 64 MADV_DONTNEED
  calls (64 KiB to 320 KiB ranges in the guest heap, a few single pages); most covered pages holding nonzero bytes.
- A guest fixture (`test/runtimes/blink/blink-build.test.cjs` "patch 0007") reads 0xab after DONTNEED on an anonymous private page
  (want 0) and 'X' on a private file page (want the file's 'F'), under -m and in linear mode. Native Linux: all ok.

Which guest allocator relies on the zeros was not identified (UNVERIFIED: mimalloc or JSC's libpas, both in Bun).

**Fix: patch 0007 (`blink/patches/0007-madvise-dontneed.patch`).** Under -m, a touched private anonymous page is
zeroed, and a file or shared page goes to the host's madvise(), whose host mapping carries the guest's flags.
Untouched pages are left alone. In linear mode the guest's own linear pages go to the host madvise(). Only pages the
guest's page table maps are touched; a hole makes the call fail with ENOMEM, as on Linux. Executable pages lose their
JIT paths. (Fix round 1: the first version handed linear mode's whole range to the host madvise() unchecked, so a
guest could discard Blink's own memory, and skipped the JIT reset there; see the patch header and the "page table"
fixture.)

**After:** 0/16 and 0/12 above, and 0 crashes of this class in the 48-layout soak (`soaks/p7a`, 1 to 3 experiment
lanes beside it): `soak: N=48 ok=42 crash=0 hang=6 wrong=0`, all 6 hangs hang-no-output. Then 0 in the serial
soak with 0007 and 0008 (`soaks/p8full`, N=100). For the final serial soak, see "Final soak".

## Class: bun-panic-connecting-socket

**What it looks like.** It aborts at 4-6 s, rc 134 (SIGABRT):

```
panic: us_connecting_socket_t with kind=invalid
oh no: Bun has crashed. This indicates a bug in Bun, not your code.
Aborted
```

The Bun crash report URL is the same every time:
`https://bun.report/1.5.0/ua16a65ecbkggggwBugogigDA0eNorLY5Pzs/LS00uycxLjy/OT85OLYkvUSjPLMlQyM7MS7HNzCtLzMlMAQBMog/x`.
The spike saw it on x86-64, and on aarch64 Blink under qemu.

**Reproducers and hit rates.**
- `-p hello` (the baseline): 10/100.
- `-p hello` at one fixed layout (`D=/home/tester/rel/pad/l0`, PAD of 36 zeros, the `runpad.sh` environment without
  USER and TERM), 20 runs, 2 lanes concurrent: rc 134 in 1/20. The others were 13 ok, 2 rc 139 and 4 hang. Per-run
  output was not kept in that soak, so its classes are by rc only.
- `doctor -j` (command above): 1/20.
- `-p hello -j` at PAD 15 (Blink run directly): 1/6.

There is no reproducer above about 10% yet. Use the baseline's 10/100, or `doctor -j` together with the segv class.

**Suspected cause (Task 3, UNVERIFIED).** The same as segv-raise-setjmp. A `us_connecting_socket_t` is the socket Bun
holds while DNS resolves. The two classes come from the same command, at the same 4-6 s point, and both need network
activity (see the controls above), in the same DNS → connect hand-off. Bun's own assert catches the corrupted
structure first here, and a pointer dereference catches it first in the segv class.

**Cause (Task 4, measured): the same as segv-raise-setjmp, the no-op MADV_DONTNEED.** In both `doctor -j` A/Bs of that
section, this panic happened only without zeroing (2 of the 11 crashes, and 1 of the 9), never with it (0/16,
0/12). **Fix: patch 0007**, one patch for both classes.

## Class: hang

Two kinds, told apart by whether `Not logged in` was printed.

### hang-no-output (startup, decided by stack layout, JIT only)

**What it looks like.**
- Nothing is printed, and `~/.claude.json` is never written.
- Only 2 host threads exist: the main thread at 100% CPU and one guest thread in `FUTEX_WAIT` (guest uaddr 0x97b6814).
- blink.log stops about 3 s in, after `missing syscall 0x144` and two `unsupported prctl op 0xf`.
- Host strace shows the main thread reading `/proc/self/statm` about every 70 ms. The other thread's futex wait shows up
  as Blink's 50 ms `pthread_cond_timedwait` polls.
- gdb shows Blink's main machine executing JIT code (`g_code`). 8 samples of `g_machine->ip` were all in guest code
  (7 in the 0x3b3fe7xxxxxx region, 1 at 0x8f2ea46 in claude's text), with `sp` 0x4fffffffde80-df90, which is shallow.
  So the guest is spinning in a loop near the top of the stack, never in a syscall.

**It is deterministic, and decided by the environment's bytes.** The PAD sweep below used
`D=/home/tester/rel/pad/l<n>` (23 bytes, the same for every lane), env exactly `HOME=$D/home XDG_CACHE_HOME=$D/cache
PATH=/usr/bin:/bin PAD=<k zeros>`, and `-t 30`, in 3 lanes concurrently. Results by PAD length k:
- k = 11…26: 16/16 hang. A window exactly 16 wide, which looks like one 16-byte alignment class of the initial stack.
- outside it (k = 0…10, 27…47), 32 runs: 14 ok, 9 crash, 9 hang. Those 9 are spread out (k = 0, 7, 9, 28, 31, 34, 37,
  45, 46) and did not repeat when rerun (below). `-t 30` may have cut off a slow ok run.
- Rerun with `-t 60`:
  - k=15: 3/3 hang; k=20: 3/3 hang;
  - k=27: ok, abort, ok; k=32: hang, ok, abort; k=0: abort, ok; k=7: ok, hang; k=9: ok, ok.
- **20-run hit rate, k=15, `-t 45`: 20/20 hang.** 1 other lane ran beside it.
- The earlier fixed-environment runs agree: a variable's value never mattered, only the total length.
  - In `/home/tester/rel/t1`/`t2`, a 4-byte extra (`X=1`) hung 3/3, `USER=tester` alone 5/5, `TERM=xterm` alone 5/5,
    and `USER=tester TERM=xterm` together 3/3 ok.
  - `/home/tester/rel/base` with USER, LOGNAME and TERM hung 7/7 and 2/2 across launches. `/home/tester/rel/t7`, two
    bytes shorter, gave 2 ok and 1 abort.

**Reproducer:**

```
D=/home/tester/rel/pad/l0; mkdir -p $D/home $D/cache $D/proj; cd $D/proj
env -i HOME=$D/home XDG_CACHE_HOME=$D/cache PATH=/usr/bin:/bin PAD=000000000000000 \
  timeout -s KILL 45 $R/baude -p hello </dev/null      # 20/20: killed at 45 s, no output
```

The window moves with the length of `D` and with the payload sha's length, which is fixed. On another path, sweep k
from 0 to 47 and look for the 16 consecutive hangs.

**JIT on only.** The same layout, Blink run directly on the same unpacked claude (`blink -m -L … -C / $C/claude -p
hello`), with `-t 60`:
- with JIT: 2/2 hang;
- with `-j`: 0/6 hang (3 ok, 1 panic, 2 SIGSEGV at 0xc10), at 14-39 s.

**Suspected cause (Task 3, UNVERIFIED).** A Blink JIT bug whose effect depends on guest stack addresses. One
possibility is a JIT path that miscompiles or mis-caches code reading stack-relative data, so the guest never sees a
loop's exit condition.

**Cause (Task 4, measured): the JIT lost movsd stores near the end of a page.** Reproducer: Blink run directly on an
unpacked claude in `D=/home/tester/t4/pad/l00` (23 bytes, like Task 3's `pad/l0`), PAD of 15 zeros, `-t 60`. With
patch 0007 it still hung on every run (13 runs across the experiments below); with `-j` it did not.

How it was found:
1. Where the main thread sits. Guest frame pointers, walked with gdb, show a stable 27-frame stack. Its inner frames
   run in Bun's AOT machine code, a file mapping of claude (offset 0x889c000, 159 MB), read r-x at a random address.
   The only other thread waits on its own wake flag (a watchdog). Disabling the JIT inside the hung process with gdb
   did not end the loop, so the bad state was already in guest memory.
2. When it goes wrong. A Blink build switches the JIT on and off at chosen main-thread syscall counts, one run each:
   JIT only before syscall 829, ok. From 829 on, hang (3/3). From 300 on, hang. Only from 1100 on, ok. Only in
   [829,1100], ok. So it is JIT-made state from about syscall 829 on.
3. Which instruction. A Blink build keeps a chosen opcode range out of JIT paths (those ops are interpreted), one run
   per range at the hang layout:
   - [0,0x400) ok; nothing excluded, hang;
   - [0,0x200) ok, then [0x100,0x200) ok, [0x100,0x180) ok, [0x100,0x140) ok, [0x110,0x120) ok;
   - in the same steps the other half hung: [0x200,0x400), [0,0x100), [0x180,0x200), [0x140,0x180), [0x120,0x140)
     and [0x100,0x110);
   - [0x110,0x118) once SIGSEGV, then ok on a rerun; [0x118,0x120) hang; [0x110,0x114) ok; [0x114,0x118) hang;
   - finally [0x111,0x112) ok 3/3, [0x110,0x111) hang, [0x112,0x114) hang.

   0x111 is `0F 11`, i.e. movups/movupd/movss/movsd *to* memory.
4. Why. Blink's interpreter stores movsd's 8 bytes through `GetModrmRegisterXmmPointerWrite8`. The JIT version
   (`ssemov.c` MovsdWpsVps, "hot") gets its pointer with the Jitter operand `z4P`. Without a linear mapping (-m,
   baude's mode), 'P' calls `ReserveAddress(m, v, 16, writable=false)`. When the 16 bytes cross into the next page
   (the target is in a page's last 15 bytes), ReserveAddress returns its stash marked not writable, and
   `CommitStash` never copies the stash back, so **the store is lost**. Only data at those page offsets is hit,
   which is why the stack layout decided it. 'P' had the same over-size or read-only reservation for addsd/mulsd/...
   from memory (8 bytes read as 16), their ss forms (4 as 16), comisd (8 as 16), the MMX forms of the SSE integer
   ops (8 as 16) and cmpxchg (a store, reserved read-only). For the reads, the harm is a spurious SIGSEGV when the
   operand ends a page and the next page is unmapped.

A guest fixture (`test/runtimes/blink/blink-build.test.cjs` "patch 0008") does a movsd store to the last 8 bytes of a page, then
an addsd from it, 20000 times. Without 0008, under -m: `lost=19999`, every store after the first; with the next page
unmapped, SIGSEGV (rc 139). The interpreter and linear mode were right.

**Fix: patch 0008 (`blink/patches/0008-jit-xmm-memory-operand.patch`).** A new Jitter operand 'n' gives the memory
operand's real size, and 'W' is 'P' reserving for a write. movsd and cmpxchg use W. The sd forms, comisd and MMX use
an 8-byte size, and the ss forms 4.

**After:** at the hang layout 3/3 ok (16 s each). The fixture: `lost=0`, rc 0, with the next page mapped and unmapped.
In the serial soak with 0007 and 0008 (`soaks/p8full`, N=100): 0 hangs. For the final serial soak, see "Final soak".

### hang-after-output (exit, random)

**What it looks like.**
- `Not logged in · Please run /login` is printed, then the process never exits. The harness kills it at 90 s.
- blink.log ends with the exit-time burst of `unsupported futex op 0x9` lines, which every completed run also shows.
- A gdb dump of one such hang at 86 s (baseline run 36, pad 35) shows 10 host threads:
  - the main machine at 100% CPU in guest code (in `ReserveAddress` called from JIT code);
  - 7 in guest `FUTEX_WAIT` at 3 guest addresses: 0x95c725c (4 threads), 0x95c5f44 (2), and 0x97b6814 (1), which is
    the address the startup hang's second thread waits on;
  - 1 in `epoll_pwait2` with a 4000 ms timeout;
  - 1 in `poll` with an infinite timeout (Blink's nanosleep loop).

**Hit rates.**
- `-p hello` (the baseline): 18/100.
- `-p hello` at the fixed non-window layout above (PAD 36 in pad/l0): 4 rc 137 at 90 s in 20 runs. The runner did not
  keep their output, so the split between the two hang kinds is not known there; PAD 36 is outside the no-output
  window.

There is no cheaper reproducer yet.

**Suspected cause (UNVERIFIED).** The exit path. Two observations:
- Blink answers `FUTEX_WAIT_BITSET` with EINVAL (syscall.c:809-819). Every exit logs thousands of retries of it in about
  20 ms, so some exit-time waiter spins on it instead of sleeping.
- The main thread then stays in guest code at 100% CPU, as in the startup hang.

The next measurement for Task 4: build Blink with FUTEX_WAIT_BITSET implemented (the same as FUTEX_WAIT, with an
absolute deadline on the requested clock), then re-soak, to see whether this class and the futex burst go away.

**Task 4.** This class did not appear once patch 0007 was in:
- the 48-layout soak with 0007 only (`soaks/p7a`): 0 hang-after-output in 48 (the baseline had 18 in 100);
- the serial soak with 0007 and 0008 (`soaks/p8full`, N=100): 0 hangs of any kind in 100.

FUTEX_WAIT_BITSET was not implemented. With 0007 alone the class was gone, so there was no failure left to measure a
futex change against. The exit-time burst of `unsupported futex op 0x9` lines still appeared then; patch 0019 (plan 2b
Task 5) implements the op, and the burst is gone (see "NetBSD 11 arm64"). The class is put down to
the same stale-memory corruption as segv-raise-setjmp, since a guest whose lists hold stale bytes can loop. That link
is UNVERIFIED; what is measured is the before and after.

## Class: segv-residual (new in Task 4)

Guest SIGSEGVs that remain with 0007 and 0008 in, at any point of the run, on the main thread or a worker. Bun
prints its panic and re-raises, so blink.log shows the same `_setjmp`/`raise` frames as segv-raise-setjmp, but the
faulting code and addresses differ from run to run, and `doctor -j` (that class's reproducer) does not hit them.

**What it looks like.**
- `soaks/p8full` (0007 and 0008, N=100): run 28 (pad 27) printed `Not logged in`, then `panic(main thread):
  Segmentation fault at address 0x1`, rip `code+0x112b0e` (AOT code), `Code at rip: 05 e9 29 fe ff ff 4c 8b 45 08 4d
  3b 85 e8 33 00`, 16 s, rc 139. Task 2 saw 2 of these ("SIGSEGV after Not logged in"). (An earlier draft of this
  section said 3 in that soak's first 63 runs; the other two were SIGILLs, counted under sigill-jit below.)
- `soaks/p9full` (0007, 0008 and 0009, N=100), all rc 139, all before any output:
  - run 8 (pad 7), 9.5 s: `panic(main thread): Segmentation fault at address 0x4`, `Code at rip: 48 8b 95 38 ff ff
    ff 48 8b 8d 08 ff ff ff 48 01`;
  - run 28 (pad 27), 5.8 s, and run 77 (pad 28), 7 s: main thread, at addresses 0xE7FB8018 and 0x592, both at the
    same code, `Code at rip: 89 72 60 eb 00 41 c7 40 18 00 00 00 00 4d 89 50` (`mov %esi,0x60(%rdx)` with a garbage
    rdx);
  - run 67 (pad 18), 5 s: a worker, `panic: Segmentation fault at address 0xFFFFFFFFFFFFFF89`, `Code at rip: 74 23 40
    f6 c7 01 75 11 f0 83 4c 24 c0 00 48 8b`.
- Replaying those 4 pads 6 times each with 0009 (`soaks/rep9aa`, serial, same directory name length so the same
  layouts): 22 ok, 2 SIGSEGV: pad 28 run 2 after `Not logged in` (worker, address 0xFFFFFFFFFFFFFF8B), pad 7 run 1 at
  4 s (main thread, address 0xA3A470F). Pads 27 and 18: 6/6 ok. So these do not follow the layout.

**Hit rate:** 1/100 in `soaks/p8full`, 4/100 in `soaks/p9full`, 2/24 in the replay. The rise from p8full to p9full
is not put down to 0009: 0009 never had to hold a block back in p9full (no "ran out of jit memory" in any
blink.log), so the only change there was a store and a fence per JIT entry. Over all classes the two soaks are close
(5 and 4 failures in 100); per class the counts are too small to tell apart.

**Cause, before fix round 1: not found.** The fault addresses (0x1, 0x4, 0x592, -0x77, -0x75, 0xA3A470F, 0xE7FB8018) are
garbage pointers, like the stale memory of segv-raise-setjmp, but 0007 covers the madvise paths that class used.
With the JIT off: 48/48 ok (`blink -m -j` on the unpacked claude, one run per PAD length 0-47, 3 lanes
concurrently, 38-43 s each, `res/jj`). That leans toward the JIT but does not show it: at 4/100, 0 in 48 happens by
chance about 1 time in 7 (0.96^48 = 0.14).

**Fix round 1: the serial soak with the JIT off.** `soaks/njfull`: the same soak as p9full (same harness, PAD sweep,
`-t 90`, a 6-letter soak dir so the layouts match), with a baude whose Blink is 0001-0009 plus the 0007 fix and
`FLAG_nojit` defaulting to true (scratch only; Blink has no environment switch for `-j`). 16:31:50-17:34:19Z, alone:
`soak: N=100 ok=100 crash=0 hang=0 wrong=0`. At 4/100, 0 in 100 happens by chance about 1 time in 60
(0.96^100 = 0.017), so segv-residual needs the JIT (measured to that level). Time per run (soak.tsv, all runs):
median 37 s (21-58) with the JIT off, 17 s with it on (p9full, 1-36). Baude does not use `-j`; that trade is the
user's call.

**Cause (fix round 1, measured): FinishJit() installs a path outside the lock that retires JIT blocks.**
- Amplifier: the same Blink with `kJitMemorySize` cut to 8126464 (31 blocks instead of 124, so it retires about 4
  times as often), one `-p hello` per PAD length 0-47, 3 lanes concurrently (`res/sm`): 7/48 failed, 6 SIGSEGV
  (addresses 0x1, 0xA, 0xC, 0xF, 0x7B73E290, one cut off) and 1 SIGILL. The normal size in the same harness
  (`res/nm`): 3/48. So the failures follow JIT block churn.
- Reading jit.c with that in mind: FinishJit() checks `jb->pagegen` (bumped by ForceJitBlocksToRetire() and by page
  resets, both under jit->lock), then installs the hook, writes the jumps other paths wait on, and files its own
  pending jumps, without holding jit->lock across them. A retirement in between installs the path after all hooks
  were cleared, with direct jumps into blocks just retired. Threads that enter it are new, so 0009 doesn't hold
  those blocks back, and the waiting jumps get written into retired blocks that are being reused.
- That window is hit all the time: a build that logs a pagegen change during it (small JIT, `res/sml`) logged it in
  48/48 runs, 5-25 times each, including the 4 that failed. A crash also needs a retired block to be reused before
  the thread leaves; which jump a crashing thread took is UNVERIFIED.
- No guest fixture: 4 and 8 threads running chained generated code over an exhausted JIT passed with and without the
  fix, at both JIT sizes.

**Fix: patch 0010 (`blink/patches/0010-jit-finish-under-lock.patch`).** FinishJit() holds jit->lock from the pagegen
check until the hook, the waiting jumps and its own pending jumps are in place. A retirement now comes either before
(FinishJit abandons the path) or after (the path's block is retired with the rest).

**After:** the amplifier with 0010 (`res/smb`, small JIT, 3 lanes): 0/48 (7/48 without), median 26 s both ways. For
the final serial soak, see "Final soak".


## Class: sigill-jit (new), and a Blink assertion

**What it looks like.** In 1 of the 100 baseline runs (run 32, pad 31), SIGILL at 10 s, rc 132:

```
panic(main thread): Illegal instruction at address 0x55B5F44EC075
Code at rip: ff 48 89 c1 49
terminating due to SIGILL (rip=0x45400005dc89 code=0 faultaddr=0x55b5f44ec075) while blink was running a system call
```

0x55b5f44ec075 is a host address (the Blink process's PIE range, which holds Blink's static JIT area `g_code`), not
a guest one. The guest unwind stops at 0x241af3fc7ffb, `[UNWIND FAILED]`, in a JIT-like region. So a host SIGILL
raised while running code Blink's JIT emitted was handed to the guest as the guest's own. The guest rip
0x45400005dc89 is the same in every case below; it is m->ip, which JIT code doesn't keep current, so it is only the
last place the interpreter saw.

In `soaks/p8full` (0007 and 0008, N=100) this class came back 3 times, together with 1 Blink assertion:
- run 52 (pad 3): after `Not logged in`, `panic(main thread): Illegal instruction at address 0x5612DA589D7F`, rc 132;
- run 61 (pad 12), 6 s in, and run 78 (pad 29), 16 s in: SIGILL on worker threads 262148 and 262155, the same guest
  rip 0x45400005dc89, rc 132;
- run 83 (pad 34), 12 s in: `blink/memory.c:484 assertion failed: n <= 4096` (ReserveAddress handed a nonsense size
  from JIT code), rc 134.

**Hit rate:** 1/100 in the baseline; 4/100 (3 SIGILL, 1 assertion) in `soaks/p8full`, once the other classes were
gone.

**Cause (measured).** Blink's JIT runs out of blocks under Claude Code and recycles them while threads still run
their code:
- `ForceJitBlocksToRetire()` (jit.c) runs when StartJit() is down to `kJitRetireQueue` (12) free blocks of 124. It
  clears every hook and puts every block nobody is writing to on the free list, to be handed out again within about
  a second.
- Threads don't go back through the hooks while in JIT code: paths jump straight into each other (Connect, splicing,
  `LookupJitPath`), and a jump already written stays. `ClearJitJumps()` only drops pending fixups. A thread that
  entered JIT code before the retirement keeps running in retired blocks, and new paths are written over them.
- Measured with a Blink that logs each retirement (LOGF instead of JIT_LOGF): 3/3 `-p hello` runs logged `retiring
  jit blocks to avoid oom (freecount=12)` 14-17 times each, about once a second.
- Guest fixture (`test/runtimes/blink/blink-build.test.cjs` "patch 0009"): one thread spins in a JIT'd loop while the main thread
  calls 8192 generated functions 4 times, exhausting the JIT repeatedly. Under -m with 0001-0008: SIGSEGV (rc 139)
  in the spinner, 4/4, e.g. `terminating due to SIGSEGV (rip=0x401a9f code=1 faultaddr=0x6f3cfe)` at `add
  $1,%rdx`. With 0009: `calls=ok spinner=ok`, 4/4.
- Not measured: a direct catch of a Claude run reusing a busy block. A build with 0009's bookkeeping that logs, but
  doesn't prevent, a busy reuse ran 48 serial `-p hello` runs (one per pad, `res/det1`): 48 ok, 0 busy reuses logged.
  At the 4% rate above that is no surprise, but it means the link from this bug to the Claude failures rests on the
  before and after numbers, not on a caught instance (UNVERIFIED).

**Fix: patch 0009 (`blink/patches/0009-jit-retire-busy-blocks.patch`).** Quiescent-state reclamation. A thread
entering JIT code publishes an epoch (`m->jitepoch`, the retirement generation plus one) and looks its hook up again;
it clears the epoch when it leaves (or Blink() does, after a longjmp). A retirement tags its blocks with a new
generation, published only after the hooks are cleared. A retired block is handed out again only when no thread
entered before its generation is still inside; threads still inside get `m->attention`, so they leave at the next path
start. Until then StartJit() gets no block and the code is interpreted. Syscalls are never inside a JIT path
(`kOpPrecious`), so a thread blocked in the kernel never holds a block back.

**After:** the fixture passes (above). In the serial soak with 0009 (`soaks/p9full`, N=100): 0 SIGILL and 0 Blink
assertions (p8full: 3 and 1), and 0 in the 24-run replay (`soaks/rep9aa`). Whether 0009 is why is UNVERIFIED (see
the last bullet of the cause); if the rate were still 4/100, 0 in 124 would happen by chance about 1 time in 160
(0.96^124 = 0.0063).

**Note (fix round 1).** The commit that added 0009 (9d64b4e8) is titled "... so sigill-jit no longer happens under
baude". That overclaims. What is measured is that sigill-jit and the assertion were absent in the 124 runs after
0009; that 0009 is the reason is UNVERIFIED (see the last bullet of the cause). History is left as it is.
Fix round 1 found a second way for a thread to run retired JIT code, in FinishJit() (patch 0010, see segv-residual).
It produces the same kinds of failure (SIGILL included: 1 of the 7 in its amplifier), so sigill-jit may well have
been that one rather than 0009's; UNVERIFIED either way.

Not fixed, not baude's mode: in linear mode (no `-m`), the fixture runs out of the 60 s timeout once the JIT is
exhausted, with and without 0009 (with 64 functions, no exhaustion, it passes in 1 s; with `-j` in 2 s). Cause
UNVERIFIED.

## Other OSes' amd64 programs under a guest's exec (plan 2d Task 3, patch 0022)

When the guest execs a program, Blink emulates it unless `IsSupportedExecutable` says it can't, and then runs it on
the host. Blink a46517e refuses FreeBSD programs only when they are OSABI 9 and ET_DYN, OpenBSD ones on
PT_OPENBSD_RANDOMIZE, and Haiku ones; patch 0022 adds a table of other OSes' ABI notes (NetBSD from Task 2). MEASURED
2026-12-21 in `baude-dev` (linux-x64), report-t2d3-linux-x64.txt. The base sets came from download.freebsd.org and
cdn.openbsd.org, sha256 as published (OpenBSD's signify signature not checked), and were deleted after. Every 64-bit
ELF under bin, sbin, rescue, usr/bin, usr/sbin, libexec and usr/libexec was scanned. A sample went to Blink as the
target of `exec-static`, `-m` and `-m -j`, with every native execve made to fail (strace inject), so nothing ran
on the host.

| set | ELF files | OSABI, e_type | notes, PT_OPENBSD_RANDOMIZE | Blink 0001-0021 | 0001-0022 now |
|---|---|---|---|---|---|
| FreeBSD 15.2 | 925 dynamic PIE | 9, DYN | FreeBSD types 1, 4, 2; no | refused, "ELF is FreeBSD executable" (own check) | same |
| FreeBSD 15.2 | 1, /libexec/ld-elf.so.1 | 9, DYN | FreeBSD type 1; no | refused (own check) | same |
| FreeBSD 15.2 | 150 static: /rescue/* (one crunched program) and /usr/sbin/nologin | 9, EXEC | FreeBSD types 1, 4, 2; no | **emulated as Linux**: /rescue/sh and nologin "terminating due to SIGSEGV", rc 139 | refused by the FreeBSD row (owner "FreeBSD", type 1) |
| OpenBSD 7.9 (8.0) | 506 (515) dynamic PIE | 12, DYN | OpenBSD 1, GNU 5; yes | refused, "ELF is OpenBSD executable" (own check) | same (reasoned from check order, not run; UNVERIFIED) |
| OpenBSD 7.9 (8.0) | 112 (112) static PIE (/bin, /sbin, ...) and ld.so | 12, DYN | OpenBSD 1; yes | refused (own check; ld.so ships 0444, measured on a 0555 copy) | same (reasoned from check order, not run; UNVERIFIED) |
| OpenBSD 7.9 (8.0) | 10 (10) non-PIE (clang, ld.lld, ...) | 12, EXEC | OpenBSD 1, GNU 5; yes | refused (own check) | same (reasoned from check order, not run; UNVERIFIED) |

- Gap found and closed: FreeBSD's static programs. 0022 has a FreeBSD row. Fixture freebsdnote-static, OSABI 0 and 9.
- No OpenBSD row: every program in base has PT_OPENBSD_RANDOMIZE. An OpenBSD program without it, from ports or
  built some other way, is UNVERIFIED.
- Cosmopolitan: measured with readelf on two files of its own tooling from cosmo.zip (scanned, not run): the APE
  loader ape-x86_64.elf (OSABI 9, ET_EXEC) carries OpenBSD, NetBSD, FreeBSD, then APE notes; assimilate-x86_64.elf
  (OSABI 0, ET_EXEC) carries APE, OpenBSD and NetBSD notes, no FreeBSD one. UNVERIFIED: that other Cosmopolitan
  programs carry the same notes, that they run on Linux and on each of those OSes, and that on other hosts Blink is
  what runs them. Task 2's 0022 refused apenote-static, our fixture with the loader's notes, as "ELF is NetBSD
  executable". 0022 now leaves any ELF with the APE note to Blink's own checks, and it is
  emulated. Blink's verdict on the real Cosmopolitan files is UNVERIFIED.
- Not measured: other FreeBSD or OpenBSD releases, DragonFly BSD, illumos/Solaris, and third-party programs
  (UNVERIFIED). The amended 0022's FreeBSD-noted, Cosmopolitan and truncated-note tests passed in Task 6 on NetBSD 11 arm64
  (report-t2d6-NetBSD.txt lines 79-83), Ubuntu 24 arm64 (report-t2d6-Linux.txt lines 68-72) and NetBSD 11.1 amd64
  (report-t2d6-nb-amd64.txt lines 92-96).

## NetBSD 11.1 amd64: the Blink/baude test files (plan 2d Task 4, patches 0018 amended and 0023)

MEASURED 2026-12-21 on a temporary Fusion VM (t2d4: 4 vCPU, 6 GiB, node v26.12.1, PaX MPROTECT on, global), Blink
built there by scripts/build-blink.sh, guests built in baude-dev (35, BAUDE_GUESTS), raw output in
report-t2d4-nb-amd64.txt. The four files (blink-build, baude-unpack, baude-guest, baude-soak), with the quarter-JIT
build: 0001-0022 83 tests, 77 pass, 2 fail, 4 skipped; 0001-0023 with 0018 amended 0 fail.

- **dntrunc (0018).** madvise returned EINVAL under Blink where the host returns 0. NetBSD amd64 answers 0018's
  read() from its pipe into a page past the file's end with EINVAL, not EFAULT (trprobe.c, native). 0018 now takes
  either as "no backing, nothing to discard". `#ifdef __NetBSD__`, as 0018 was.
- **The JIT bench (0014).** 0.8x: the JIT was on and working, but the loop's path stayed staged. On a host without
  rwx JIT memory a finished path goes live only when its page fills, and nothing filled it, so the loop was
  interpreted to the end (a counting build: 10,000,000 runs through the staging hook). Not a PaX refusal: no mprotect
  failed (CommitJit_() asserts on that, and every run exited 0), and with -Z (bigger JIT code) the same build
  ran it in 0.31 s. Patch 0023 calls Blink's FlushJit() after 65536 runs of staged hooks on such a host: 30.6x.
  A flush that makes nothing live (a hook that is staged for good, or one another thread is still building) doubles
  that thread's limit, up to 2^28 runs; one that does puts it back (review fix; a measurement-only build whose
  flushes do nothing made 11 attempts on bench instead of 3051).
  Its code is compiled on every host (runtime-gated to hosts without rwx), so Task 6 re-soaks every gate host. This is likely what the plan 2c note on 0009's slow recompute
  loop saw on arm64 (below); UNVERIFIED there.
- **Skips, each with its reason.** "needs root" twice (cache dir another user owns; without /proc): both pass when
  run as root on the VM, after the chroot test learned NetBSD's ldd (a "<path>:" first line, no interpreter listed),
  and on linux-x64 as root. "strace is not installed": NetBSD has no strace (ktrace is not wired into that test), the
  same on NetBSD arm64, not an amd64 gap. "no /proc/sys/vm/max_map_count": a Linux knob (patch 0003), absent on
  NetBSD.

## baude finds its own file without /proc (plan 2e Task 2, patch 0005 amended)

Until plan 2e a baude found its trailer only through `/proc/self/exe`: on NetBSD that meant procfs had to be mounted
(nbvm.sh mounts it `-o linux` for this reason), and without it every run refused with "cannot open /proc/self/exe (is
procfs mounted?)"; on any OS but Linux and NetBSD, patch 0005 stopped the build with an `#error`. Patch 0005 now keeps
`/proc/self/exe` first and, where it does not open, finds the file from argv[0] on every OS: absolute as is, with a `/`
against the start directory, a bare name searched on PATH as execvp searches it (empty and relative entries included;
with PATH unset, confstr's `_CS_PATH`). MEASURED side by side with the libc's own execvp in fix wave W1
(`baude-arm64-drop/openbsd/tw1/pathprobe.sh`, which builds 0005's search function as it is, against glibc 2.39 on
linux-x64 and OpenBSD 8.0 amd64's libc; `tw1/pathprobe-*.txt`): the same file, or none, for empty entries (leading,
inner, trailing, PATH=""), relative entries, a missing dir, and a non-executable file or a directory of that name
earlier on PATH; with PATH unset execvp tries confstr's list in its order on both. NetBSD's libc: UNVERIFIED. The file
found must be this program (its program header table is the running image's), else baude exits 127 saying so; found,
this program, and without a trailer, it is plain Blink. So procfs is no longer required on NetBSD for a baude to find
its own file. Other things still want it there: without procfs clode's prune falls back to ps (a baude started by hand
by bare name, ./path or symlink is unseen, above), and no soak ran on NetBSD without procfs. The rule, and its one limit
(the check compares segment layout only, so a copy of the same Blink build, or any file laid out alike, cannot be told
apart without /proc), are at the top of `blink/baude.c` in the patch.

MEASURED 2026-12-22, raw output in `baude-arm64-drop/openbsd/report-t2e2-{linux-x64,nb-amd64,ob-amd64}.txt`; the
tests are test/runtimes/blink/baude-unpack.test.cjs `argv0-relative`, `argv0-path-search`, `argv0-symlink`,
`argv0-wrong-file-refuses`, the limit, `proc-preferred-when-present`, and the start-directory ordering check:

| host | without /proc, how | before (HEAD 0005) | after |
|---|---|---|---|
| linux-x64 (baude-dev) | chroot holding no /proc, as root | 5 argv0 tests fail ("cannot open /proc/self/exe") | 7/7 pass |
| NetBSD 11.1 amd64 | procfs unmounted | 5 argv0 tests fail (the same refusal) | 6 pass, proc-preferred skipped |
| OpenBSD 8.0 amd64 | no procfs | the build stops at the `#error` | 6 pass, proc-preferred skipped |

Re-measured at the final tree (fix wave W2, 240aaf0b: 0001-0028, Blink from `scripts/build-blink.sh`; NetBSD 11.1
amd64 VM tw2nb, `report-tw2-nb-amd64.txt`), so the NetBSD "after" postdates every later edit to the patch and the test
file: procfs unmounted (`umount /proc` as root, then `/sbin/mount | grep -c procfs` 0), the seven tests 6 pass, 0 fail,
`proc-preferred-when-present` skipped ("/proc/self/exe does not open on this host"); procfs mounted again, 2 pass
(`proc-preferred-when-present` and the ordering check), the five argv0 tests skipped as non-root, 0 fail.

`proc-preferred-when-present` passes on linux-x64 and on NetBSD with procfs mounted. The four Blink/baude test files
with the amended patch: linux-x64 0 failures (as tester and, for baude-unpack, as root); NetBSD 11.1 amd64 with procfs
0 failures; NetBSD 11.1 amd64 without procfs 1 failure, "a plan-1 unpack dir a running session uses", which reads
/proc/<pid>/maps itself (as BaudeInUse reads /proc: plan 2e wall W8, not this change). On OpenBSD the remaining
failures are plan 2e Task 1's walls W1, W4, W5, W6, W7 and W8, the same set Task 1 measured with its scratch argv[0] open.
This is code every host compiles, so plan 2e Task 7 re-soaks every gate host.

## OpenBSD 8.0 amd64: the Blink/baude test files to 0 failures (plan 2e Task 4c, patches 0027, 0028, 0005 amended)

MEASURED 2026-12-22 on temporary Fusion VMs (OpenBSD 8.0 amd64: 4 vCPU, node v24.24.0, cc "OpenBSD clang version
22.1.6"; NetBSD 11.1 amd64 with procfs mounted `-o linux`) and on linux-x64 (baude-dev), Blink built on each host by
scripts/build-blink.sh, guests built in baude-dev (BAUDE_GUESTS). Raw output in
`baude-arm64-drop/openbsd/report-t2e4c-{ob-amd64,nb-amd64,linux-x64}.txt` and `t2e4c/`.

- **W6, madvise (patch 0027).** OpenBSD's MADV_DONTNEED keeps a written private file page, as NetBSD's does, so the
  0007 test and 0018's fork, split and many-mappings tests failed ("file-private: byte 0 is 0x58, want 0x46"). 0018's
  path was chosen by `__NetBSD__`; 0027 chooses it by a configure probe of the behaviour (write a private file page,
  MADV_DONTNEED, see whether the write survives and MADV_FREE drops it), which also turns linear memory off there.
  The probe natively: linux-x64 exits 1 (discarded), NetBSD 11.1 amd64 and OpenBSD 8.0 amd64 exit 0, macOS 8 (keeps
  the write, and MADV_FREE does not drop it either: not 0018's case). On linux-x64 and NetBSD amd64 every object is
  what it was (objcmp: memorymalloc.o identical).
- **W7, patch 0001's test.** builtin.h's frame pragma is gcc's alone, so a clang build has no frame diagnostic at all.
  The test now reads the compiler from the build's compile lines and, for clang, asserts no frame diagnostic and a
  built blink. Nothing is skipped.
- **W8, BaudeInUse: not a bug (patch 0005's amendment is a comment saying so).** BaudeInUse tells a running baude by
  /proc/<pid>/exe, so on OpenBSD it finds none, and the in-use test, which rewrites a running session's dir into plan
  1's layout, had that dir moved aside. But the check is asked only of plan 1's layout, and a plan-1 baude found its
  payload only through /proc/self/exe (on OpenBSD plan 1 did not build), so no plan-1 dir can be in use where /proc is
  missing: the test made a state that cannot occur, and now skips there saying so. Except for a cache shared over NFS
  between hosts (UNVERIFIED, not run): a plan-1 baude on Linux can be using a plan-1 dir that a baude on an OpenBSD or
  NetBSD host sharing it moves aside, neither host seeing the other's processes. A lock tried first (held by every
  current baude) was dropped in review: it guarded only that impossible state. The current layout's own move-asides
  (incomplete, or a marker naming another path) ask nothing: MEASURED on linux-x64 (with 0001-0026 and with 0001-0028)
  and on OpenBSD 8.0 amd64, a session paused in its dir while another run set the dir aside ran on, and, once that run
  had finished, a new run by its path said hello with nothing to repair (the new baude-unpack test "a running session's
  unpack dir set aside ..."). That session re-opens nothing. While the other run unpacks, the final path does not exist
  (an unpack is renamed into place, never half-built), so a session that re-opens or re-execs by path in that window
  fails: UNVERIFIED, and the same on every host since the move-asides were added. The same dir reached by two real names
  (a bind mount; realpath() keeps both) takes the same path; that mount was not measured (the container may not mount):
  UNVERIFIED.
- **W12, /proc/self/fd/N (patch 0028).** Claude Code realpath()s its cwd by readlink("/proc/self/fd/N"); OpenBSD has
  no /proc, and NetBSD's procfs links fd/N only for a directory (EINVAL for a file). 0028 answers the guest's own
  fd/N from the path Blink recorded at the open, only after the host said ENOENT, ENOTDIR or EINVAL. procfd.c: on
  OpenBSD with 0001-0026 every case failed, with 0028 all ok; on NetBSD the file cases failed with EINVAL until 0028
  took EINVAL too; linux-x64 all ok either way. Then `claude -p hello` (2.1.353, fresh HOME, no login) under baude on
  OpenBSD: rc 1 "Not logged in · Please run /login", 38.2 s with the unpack and 29.3 s after, no further wall
  (blink.log's distinct notable lines: unsupported prctl ops 0x53564d41, 0x42, 0x41 and 0xf; missing syscalls 0x14c,
  0x144, 0x126 and 0x1b2; "unsupported msg flags 0x80"; "socket level 6 optname 4 not supported yet"; "missing ioctl
  0xffffffff80045430"; none of them stopped the run).
- **The fsync test on the BSDs.** It traced with strace only; it now uses ktrace -i -t cn and kdump on NetBSD and
  OpenBSD (OpenBSD's kdump wraps long NAMI lines; the parse joins them). It passes on both.
- **fetch-musl-loader's hasher.** OpenBSD has no sha256sum or shasum: sha256_of() takes `sha256 -q`, and its answer
  for /etc/passwd matches `sha256 -q`'s.

The four files with 0001-0028 (tests / pass / fail / skipped). OpenBSD and linux-x64 with the final series (fix
round 1: 0005's lock dropped, the move-aside test added); NetBSD with the series before that round (the lock in, 30
baude-unpack tests), the new move-aside test unmeasured there (UNVERIFIED until Task 7):

| file | OpenBSD 8.0 amd64 | NetBSD 11.1 amd64 | linux-x64 |
|---|---|---|---|
| blink-build | 42 / 41 / 0 / 1 | 42 / 41 / 0 / 1 | 42 / 41 / 0 / 1 |
| baude-unpack | 31 / 28 / 0 / 3 | 30 / 24 / 0 / 6 | 31 / 25 / 0 / 6 |
| baude-guest | 15 / 15 / 0 / 0 | 15 / 15 / 0 / 0 | 15 / 15 / 0 / 0 |
| baude-soak | 10 / 10 / 0 / 0 | 10 / 10 / 0 / 0 | 10 / 10 / 0 / 0 |

Skips, each with its reason: "no /proc/sys/vm/max_map_count" (a Linux knob, patch 0003) on both BSDs; "NetBSD x64
and OpenBSD x64 only" (host tools) on Linux; on OpenBSD, which has no /proc, "/proc/self/exe does not open on this
host" (proc-preferred) and the plan-1 in-use test (no plan-1 baude can run there: W8 above); "needs root" for the
cache dir another user owns (it passed as root on OpenBSD, 1/1) and, where /proc opens, for the five argv0 tests that
need a chroot without it (linux-x64 as root: 31/31). With 0001-0026 on OpenBSD the 0007, 0018 (three) and 0028 tests
failed; the move-aside test passes with 0001-0026 too, on linux-x64 and OpenBSD (it records behaviour W8 relies on,
not a fix).

Tiers: 0027 is configure-selected and leaves the linux-x64 and NetBSD amd64 objects as they were, so it needs the
new-host tier (OpenBSD amd64); on NetBSD 11 arm64 and Ubuntu arm64 its configure answer was measured by plan 2e
Task 7 (yes and no, as on NetBSD amd64 and Linux; see "Plan 2e re-gate"), their objects were not compared (UNVERIFIED). 0028 is code every host compiles (overlays.o and syscall.o differ on linux-x64), so Task 7
re-soaks every gate host. 0005's amendment is a comment (objcmp on linux-x64: baude.o identical).

## Interactive input: preadv2's flags (patch 0029)

**Bug.** On x86-64 Linux, preadv2 and pwritev2 take six arguments, (fd, iov, iovcnt, pos_l, pos_h, flags); a 64-bit
kernel takes the offset from pos_l and ignores pos_h. Blink registered both with five and read the flags from pos_h.
Claude Code's call at the current position had pos_h -1: blink.log said "preadv2 flags not supported yet:
0xffffffff", which is pos_h = -1 >> 32 for offset -1, and Blink refused it with EINVAL. Which code in the caller
(Bun's binary) splits the offset that way is UNVERIFIED. At an explicit offset below 4 GiB pos_h is 0, so real flags
there were dropped and the call went ahead. Flags Blink did see it refused with EINVAL, where Linux answers flags it
cannot honor for a file with EOPNOTSUPP. Natively, Claude Code calls preadv2(fd, iov, 1, -1, RWF_NOWAIT) once on its
terminal, Linux answers EOPNOTSUPP, and typing works; under Blink the call got EINVAL and the REPL exited within
seconds of the first key typed at its prompt. That Bun falls back to plain reads on EOPNOTSUPP and drops the
terminal's input on EINVAL is inferred from those two observations, not read in Bun: UNVERIFIED. No gate caught it:
every soak and re-gate here runs `claude -p`, which never reads a terminal.

**Fix.** Patch 0029 registers both calls with six arguments, passes pos_l as the offset and drops pos_h, and looks
at the flags as Linux 5.15 answers them (measured below), after the fd, the iovec and the offset: a bad fd with flags
answers EBADF, an offset below -1 EINVAL, an offset on a pipe ESPIPE (decided by the host's lseek; a BSD host that lets a tty seek would answer a tty at an explicit offset by its flags instead: UNVERIFIED). preadv2: RWF_HIPRI, RWF_DSYNC and RWF_SYNC are
no-ops; RWF_NOWAIT goes ahead on a regular file as a plain read (which may block), EOPNOTSUPP on anything else.
pwritev2: RWF_HIPRI is a no-op; RWF_DSYNC and RWF_SYNC go ahead and then fdatasync or fsync a regular file or block
device; RWF_NOWAIT answers EOPNOTSUPP (as Linux 5.15 does for a regular file on ext4, overlayfs and tmpfs). Any other
flag answers EOPNOTSUPP. Limits: RWF_APPEND answers EOPNOTSUPP where Linux 5.15 writes; and RWF_NOWAIT reading a
regular file, which Linux 5.15 does on ext4 but answers EOPNOTSUPP on overlayfs and tmpfs, Blink does on any
filesystem. Against 0028, for calls with flags at an explicit offset below 4 GiB, which 0028 ran with the flags
dropped: reads with RWF_HIPRI, RWF_DSYNC, RWF_SYNC, or RWF_NOWAIT on a regular file, and writes with RWF_HIPRI,
RWF_DSYNC or RWF_SYNC still go ahead (a write's DSYNC and SYNC now sync); RWF_NOWAIT on a non-regular read or on any
write, RWF_APPEND and unknown bits now answer EOPNOTSUPP.

**Measured**, 2026-12-22 (US Eastern evening). Claude Code 2.1.353, a seeded HOME with a made-up API key, driven
through a pty by `ptytime.c` (baude-arm64 drop, `netbsd/tint/`); these are the coordinator's runs:

- Native claude on linux-x64 under host strace: `preadv2(7, [...], 1, -1, RWF_NOWAIT) = -1 EOPNOTSUPP` on the reopened
  `/dev/pts/0`, once; typing then echoes.
- With Blink 0001-0028: blink.log "preadv2 flags not supported yet: 0xffffffff", the key never read, the REPL
  unmounts and exits. NetBSD 11 arm64: 3/3 (`report-tint-nb-arm64.txt` in the drop, `netbsd/`: "EOF from the
  command" at 34.1-34.4 s, rc 1). linux-x64 and NetBSD 11.1 amd64: every run tried (counts not recorded here).
- With the first revision of 0029 (every nonzero flag EOPNOTSUPP, looked at before the fd): typed text echoes, /help
  opens and Esc returns to the prompt. linux-x64 (baude-dev): 2/2. NetBSD 11.1 amd64 VM: 3/3 (tint report). NetBSD 11
  arm64: 3/3 (`report-tint-nb-arm64.txt`), prompt at 13.5-14.4 s, keystroke echo 1.4-2.0 s after it was sent, the
  /help screen 1.2-1.4 s after Enter, Esc back 1.1-1.6 s.
- The current revision was not run interactively: UNVERIFIED. For Claude Code's call (RWF_NOWAIT on a tty) every
  revision answers EOPNOTSUPP.

Measured on linux-x64 (baude-dev, Linux 5.15.112), the current revision:

- `test/fixtures/blink/preadv2.c` (raw syscalls, 15 cases): natively all ok on ext4 (a docker volume on the VM's
  `/dev/sda1`), all but file-nowait on overlayfs (EOPNOTSUPP). Under Blink, -m and linear alike: 0001-0028, 8 fail
  (EINVAL for pipe-pos_h-minus-1, pipe-hipri, pipe-nowait, pwritev2-pipe, file-offset-pos_h-1 and bad-fd;
  unknown-flag reads 5 bytes, the flags it read being pos_h, 0; file-write-nowait writes). 0029's first revision, 7
  (EOPNOTSUPP); its second, 4 (pipe-offset-espipe, file-read-dsync, file-read-sync EOPNOTSUPP, file-write-nowait
  writes). The current revision: all ok; strace of Blink shows `fdatasync(3) = 0` after the RWF_DSYNC write.
- Raw probes, natively and under the current revision: on overlayfs Blink's answers equal Linux's for every flag
  tried on a file, a pipe and /dev/null, except RWF_APPEND (Linux writes, Blink EOPNOTSUPP) and RWF_NOWAIT reading a
  regular file (Linux EOPNOTSUPP there, data on ext4; Blink data). The patch header lists the cases.
- `node --test test/runtimes/blink/blink-build.test.cjs`, BLINK_BUILT at 0001-0028: 44 tests, 1 fail (patch 0029's), 5 skipped. At
  0001-0029 (BLINK_BUILT_QUARTER, _HUGEJIT and _EVENTFD_EMU at 0029 builds too), with
  `test/runtimes/blink/build-blink-script.test.cjs`: 66 tests, 65 pass, 0 fail, 1 skipped (patch 0022's, NetBSD and OpenBSD only).
- objcmp.sh, 0001-0028 against 0001-0029: of 164 objects only syscall.o differs.

Tiers: 0029 is code every host compiles (syscall.o) and changes only preadv2 and pwritev2, so every gate host
re-ran its test files and an N=100 soak.

### Patch 0029 re-gate (886f54e7, 2026-12-23)

Blink 0001-0029 built on each host; the five Blink/baude test files (blink-build, baude-unpack, baude-guest,
baude-soak, clode-launch) ran with 0 failures everywhere, patch 0029's test passing; then the `claude -p` soak, N=100,
the blobulated baude under `-m`. Evidence: baude-arm64-drop/pv2-regate/report-prg-<host>.txt and prg/<host>/.

| host | soak | seconds min / median / max | 58c07bb2 median | Mac load |
|---|---|---|---|---|
| NetBSD 11 arm64 | 100/100 | 8 / 9 / 14 | 9 | n/a |
| Ubuntu 24 arm64 | 100/100 | 8 / 9 / 20 | 9 | n/a |
| linux-x64 (baude-dev) | 100/100 | 20 / 32 / 35 | 19 | 12-16 |
| NetBSD 11.1 amd64 (Fusion VM) | 100/100 | 31 / 40 / 58 | 24 | 12-16 |
| OpenBSD 8.0 amd64 (Fusion VM) | 100/100 | 34 / 52 / 63 | 29 | 12-16 |

The arm64 hosts were unloaded and their medians did not move. The three Mac-hosted rows ran while an unrelated build
held the Mac's load average at 12-16, so their seconds are not a regression measurement. Ubuntu's 20 s run coincided
with a system snap refresh (inferred, UNVERIFIED). Fresh suite at 886f54e7 (baude-dev): 5028 tests, 4020 pass,
0 fail, 1008 skipped. Interactive typing with the current revision is still unmeasured: UNVERIFIED.

## Write and Edit: /proc/self/fd/N/ paths (patch 0030)

**Bug.** On Linux, /proc/self/fd/N is a link to whatever fd N is open on, and the kernel follows it in the middle of a
path. Claude Code 2.1.353's Write tool names its temp file and its rename's source through such a path. Under baude on
NetBSD 11 arm64 it failed with "EROFS: read-only file system, rename '<dir>/w1.txt.tmp.10955.88a4d2ea6a9e' ->
'<dir>/w1.txt'" (the coordinator's mock-API run, no login: `mocknb.sh` in the baude-arm64 drop, `netbsd/rn/`). ktrace
of the Blink process (`report-mocknb-arm64.txt`) shows `renameat(0xffffff9c, ...)` with NAMI
`"/proc/self/fd/11/w1.txt.tmp.10955.88a4d2ea6a9e"`, `RET renameat -1 errno 30 Read-only file system`, then unlinkat of
the same path and of `"/proc/self/fd/13/b4kkpfqzb.output"`, errno 30 too; every renameat in the run that succeeded
carried an absolute path. Which guest code builds the /proc path (Bun's or musl's) is UNVERIFIED. Write works under
baude on linux-x64, whose kernel follows the link.

**Fix.** Patch 0030 (overlays.c) takes a guest path "/proc/self/fd/N/REST" (also /proc/thread-self/fd/,
/proc/<its pid>/fd/ and /dev/fd/) as REST under dirfd N, at the points every path-taking call goes through in the
default build (open, the one-path calls, rename and link's two paths, chdir), on every host. A guest fd is the host
fd of the same number; the pid is the guest's (m->system->pid, as 0028 takes it). Bare "/proc/self/fd/N" and
"/proc/self/fd/N/" are left alone except by chdir(), which answers them as fchdir(N), as Linux does. An N that is not
an open fd, or is spelled with a leading zero or more than 9 digits, answers ENOENT as Linux does, and so does a
rewritten call that fails EBADF (for rename and link, only when a dirfd the rewrite chose is no longer open, since
the other path's own dirfd may be the bad one); another process's pid is left alone. A file opened through such a
path is recorded under fd N's recorded path joined with REST, so 0028's readlink names it (the /proc text only where
N has no record). Off Linux, unlink() of a directory looks through the overlays to answer EISDIR. Fix round 1 (after
review) added the spellings, the bare chdir, the record, the EBADF answer and the unlink look; fix round 2 made the
EBADF answer reach rename and link and leave the other path's EBADF alone. Limits (in the patch header): statfs(),
execve() of a host program, the loader's open of a program and AF_UNIX paths do not go through overlays.c, nor does
anything in an --enable-vfs build; chdir() through such a path needs read permission where the host has neither
O_PATH nor O_SEARCH; /proc/self/task/TID/fd/ is not recognised.

**Measured** 2026-12-23 (US Eastern) on linux-x64 (baude-dev, Linux 5.15.112):

- `test/fixtures/blink/procfddir.c` (raw syscalls, 77 cases, each "<case>: <rc> <errno>", carrying Linux's answer;
  50 as first committed, 25 added in fix round 1, 2 in fix round 2): natively all 77 as wanted. Under Blink, -m and
  linear alike, on the host's root: 0001-0029, 0030 as first committed and 0030 after fix round 1 all 75 of that
  time, and 0001-0029, fix round 1 and 0030 now all 77, output byte-identical to native (Linux's /proc follows fd/N);
  strace of Blink shows 0001-0029 passing `renameat(AT_FDCWD, "/proc/self/fd/3/x", AT_FDCWD, "/proc/self/fd/3/y")`
  and 0001-0030 `renameat(3, "x", 3, "y")`. In a Blink restricted root (BLINK_OVERLAYS=ROOT, no /proc under it), of
  75: 0001-0029, 62 not as wanted (ENOENT; first given as 61, a miscount); 0030 as first committed, 14 (fix round 1's
  cases); fix round 1, none. Of 77: 0001-0029, 63; fix round 1 and 0030 now, none.
- Fix round 2's cases (`bad-dirfd-renameat`, `bad-dirfd-linkat`: the other path relative to a dirfd that is not open,
  EBADF) pass with fix round 1 too; they tell this patch from a build that answers every EBADF of a rewritten rename
  or link ENOENT, which got both ENOENT (host root, -m and linear). The EBADF race (N closed between the check and the
  call) is not exercised.
- `node --test test/runtimes/blink/blink-build.test.cjs`, BLINK_BUILT at 0001-0029 and at 0030 as first committed: 45 tests, 43
  pass, 1 fail (patch 0030's), 1 skipped. At 0001-0030 (BLINK_BUILT_QUARTER, _HUGEJIT and _EVENTFD_EMU at 0030 builds
  too), with `test/runtimes/blink/build-blink-script.test.cjs`: 67 tests, 66 pass, 0 fail, 1 skipped (patch 0022's, NetBSD and
  OpenBSD only); the same after fix round 2, all four builds at it.
- objcmp.sh, 0001-0029 against 0001-0030: of 164 objects open.o, overlays.o and syscall.o differ (syscall.o in
  line-number immediates only, its hunk being compiled off Linux). Fix round 1 against fix round 2: overlays.o only.

NetBSD 11 arm64, the coordinator's run (`report-nb30-arm64.txt` in the drop's `netbsd/rn/`, cksum 471075450 9811),
with 0030 as first committed built there (30 patches applied, 0 warnings): the fixture's first 50 cases on the host's
root, -m and linear alike, 0001-0029 rc 1 with 31 not as wanted (first "rename: -1 30", "renameat: -1 30",
"renameat2: -1 30", EROFS), 0001-0030 rc 0 with none. Claude Code 2.1.353 under baude with it against a mock API:
Write, Read, Edit and a Write into a new nested directory succeeded, rc 0 in 35 s.

NetBSD 11 arm64 again, with 0030 after fix round 1 (`report-nb30b-arm64.txt`, same directory, cksum 2263741146 9828;
the coordinator's run of `nb30b.sh`, whose tree's 30 patches are byte-identical to fix round 1's commit e7969f5e):
"build ok; applying=30; warnings=0" (line 2). The fixture's 75 cases (`procfddir-static`, cksum 233885473 794272) on
the host's root: 0001-0029 "rc=1 fails=45" in -m and linear alike (lines 4, 18; the script counts "want" lines, one
per case not as wanted and a second for a readlink-recorded naming the wrong file), first again "rename: -1 30",
"renameat: -1 30", "renameat2: -1 30", then y-is-there, stat ENOENT and stat-size 0 (lines 5-16, all the script
prints); 0001-0030 "rc=0 fails=0" in both (lines 32, 34), so unlink-dir (EISDIR), readlink-recorded and the bare
chdirs are as wanted there. Claude Code 2.1.353 directly under that Blink (-m -C /, the prototype shell prefix)
against a mock API, the wide steps: "rc=0 seconds=31" (line 39); Write, Read, Edit and a nested Write succeeded (lines
43-49), and the only tool result with is_error=true is the last step's Read of a file that does not exist, which the
steps ask for (line 68). Not covered there: whether unlink-dir failed under 0001-0029 (beyond the six lines shown),
which chdir branch NetBSD compiles, and fix round 2 (its code and its 2 cases), UNVERIFIED off Linux. Fix round 2's
fixture build is `procfddir-r2-static DIR` in the same drop directory (`procfddir-static` there is the 75-case build,
`procfd-static` the 50-case one).

Tiers: 0030 is code every host compiles (open.o, overlays.o; syscall.o's hunk off Linux) and changes only paths that
begin with one of its /proc/self/fd/N/ spellings, bare chdir to one, and unlink's EISDIR look.

**NetBSD 11 arm64 at the final 0030 (tree of 868f385e, 2026-12-23).** `nb30c.sh` in the same drop directory
(report-nb30c-arm64.txt, cksum `1731476942 10037`):
- the build applied 30 patches with 0 warnings;
- the 77-case `procfddir-r2-static` gave "fails=46" under 0001-0029 (`-m` and default) and "fails=0" under 0030;
- Claude Code 2.1.353 under that Blink (-m -C /), with the shell prefix clode writes (cksum `1156040754 3016`), ran
  the wide mock-API steps plus a grep/find/rg Bash step: "rc=0 seconds=36". That step's result was
  `2:gamma grep-rc=0 ./a.txt find-rc=0 rg-rc=127 grep is /usr/bin/grep find is /usr/bin/find rg not found`; rg is
  not installed there, so 127 is the host's own answer, not the exec-format error.

### Patch 0030 re-gate (868f385e, 2026-12-23)

Blink 0001-0030 built on each host (4 builds, rc=0, applying=30); the five Blink/baude test files ran with 0 failures
everywhere (blink-build 45 tests, patch 0030's test passing); then the `claude -p` soak, N=100, the blobulated baude
under `-m`. Evidence: baude-arm64-drop/pfd-regate/report-pfd-<host>.txt and pfd/<host>/.

| host | soak | seconds min / median / max | 0029 re-gate median | Mac load |
|---|---|---|---|---|
| NetBSD 11 arm64 | 100/100 | 8 / 9 / 14 | 9 | n/a |
| Ubuntu 24 arm64 | 100/100 | 8 / 9 / 13 | 9 | n/a |
| linux-x64 (baude-dev) | 100/100 | 18 / 19 / 23 | 32 | 3.2-5.6 |
| NetBSD 11.1 amd64 (Fusion VM) | 100/100 | 23 / 25 / 30 | 40 | 3.2-5.6 |
| OpenBSD 8.0 amd64 (Fusion VM) | 100/100 | 27 / 28 / 34 | 52 | 3.2-5.6 |

The Mac-hosted medians are back at the 58c07bb2 baselines (19 / 24 / 29), which confirms that the 0029 re-gate's
higher seconds came from the Mac's load, not a regression. Ubuntu's mean was 9.63 s against 8.88-9.19 s in earlier
re-gates, with runs 15-29 mostly 10-11 s; no background activity was found, and no cause is claimed. The user's
interactive session was running on the NetBSD arm64 VM throughout its soak (load 1.4-2.4). Fresh suite at bb3b268e
(baude-dev): 5058 tests, 4048 pass, 0 fail, 1010 skipped.

## Which OS the prompt names (patch 0031)

**Bug.** Claude Code 2.1.353 builds its system prompt's environment block from uname. Blink answered sysname "Linux",
machine "x86_64" and release "4.5.0-blink-1.1.0", so under baude on every host the block read "Platform: linux",
"Shell: bash", "OS Version: Linux 4.5.0-blink-1.1.0" (a mock-API capture in baude-dev, the first request dumped), and
a subagent's the same, while the Bash tool runs on the host. A stand-in A/B test (stand-in subagents given each block,
not Claude Code with a login; 3 runs x 12 shell tasks per variant, every answer run on NetBSD 11 arm64;
`baude-arm64-drop/netbsd/ab/report-ab-nb-arm64.txt`, cksum `1029617370 4331`): the block as it was, 21/36 commands
worked; the only change being "OS Version: Linux 4.5.0-blink-1.1.0 on NetBSD 11.0 aarch64", 35/36; a native NetBSD
block, for reference, 33/36. The stand-in's text was close to, not exactly, what ships: "11.0" where the host says
"11.0_RC2", and "Shell: bash" where Claude Code there says "Shell: zsh".

**Fix.** Patch 0031 (a new blink/uname.c) makes the release "4.5.0-blink-1.1.0 on <host sysname> <host release>
<host arch>", from the host's uname(3), computed at the first guest uname() and kept (no lock: the first caller to
claim the slot keeps its copy). The leading part is never cut, so a Linux version parser sees 4.5.0 as before; the
host part goes in whole fields to fit 64 characters, a field that does not fit being left out with its separator,
never a partial word or a trailing space; an empty field is left out with its separator, and with all three empty
the release is the old one. If the host's uname() fails the release is the old one. The arch is sysctl
hw.machine_arch where the host's headers define HW_MACHINE_ARCH and it answers (NetBSD: aarch64 rather than the port,
evbarm), else uname's machine (illumos would give its platform class, i86pc; UNVERIFIED). sysname, machine and
version are unchanged. Blink's default build has no /proc/version or /proc/sys/kernel/osrelease of its own: a guest
reads the host's, as before (on Linux they name the host's kernel, measured).

**Measured** 2026-12-23 (US Eastern) on linux-x64 (baude-dev, Linux 5.15.112-boot2docker):

- `test/fixtures/blink/unamerel.c` (static, raw uname): under 0001-0030, -m and linear, "4.5.0-blink-1.1.0"; under
  0001-0031 "4.5.0-blink-1.1.0 on Linux 5.15.112-boot2docker x86_64" (54 bytes); sysname Linux, machine x86_64 under
  both.
- `test/fixtures/blink/unameshim.c`, a host uname() LD_PRELOADed into Blink (Linux hosts only): host releases of 30,
  35, 37 and 38 characters give all three fields (64 bytes), the release without the arch, the release filling 64,
  and no host release at all ("4.5.0-blink-1.1.0 on Linux"); an empty release gives "... on Linux x86_64", all three
  empty and a failing uname() "4.5.0-blink-1.1.0". 0031 as first committed (cut byte by byte) failed the 35 case with
  a trailing " x"; fix round 1 the empty-release case (two spaces); fix round 2 passes all seven.
- Claude Code 2.1.353 directly under Blink (-m -C /) against a mock API: 0001-0030 "OS Version: Linux
  4.5.0-blink-1.1.0"; 0001-0031, as first committed and after fix round 1, "OS Version: Linux 4.5.0-blink-1.1.0 on
  Linux 5.15.112-boot2docker x86_64", in the main request and a subagent's alike. Whether the model then picks better
  commands in real sessions is UNVERIFIED (the A/B above used stand-ins).
- `test/runtimes/blink/blink-build.test.cjs` "patch 0031" fails at 0001-0030 ('no " on " in "4.5.0-blink-1.1.0"') and passes at
  0001-0031; it checks that the part before " on " is the old release exactly (Blink's version from `blink -v`), and
  prints the release it saw (a diagnostic) so each host's log records it. objcmp.sh, 0001-0030 against 0001-0031: of
  165 objects syscall.o differs and uname.o is new; 0031 as first committed against fix round 1: syscall.o and
  uname.o; fix round 1 against fix round 2: uname.o.
- `node --test test/runtimes/blink/blink-build.test.cjs test/runtimes/blink/build-blink-script.test.cjs`, BLINK_BUILT, _QUARTER, _HUGEJIT and
  _EVENTFD_EMU all at 0031: as first committed 68 tests, 67 pass, 0 fail, 1 skipped (patch 0022's, NetBSD and OpenBSD
  only); after fix round 1 and again after fix round 2, 69 tests, 68 pass, 0 fail, 1 skipped. Fresh suite (a clone of the first commit,
  deps/claude/node_modules copied in): 5059 tests, 4045 pass, 3 fail, 1011 skipped. The 3: test/shim/rg-spawn.test.cjs's
  async-rg test (passed when rerun alone) and test/ci/file-watchdog.test.cjs's two survivor checks, which fail the same
  way at da078bce in the same container (its pid 1 is `sleep infinity`, not tini, and does not reap; defunct
  processes from two days before are visible).
- macOS 13.4 x86_64: HW_MACHINE_ARCH is defined and sysctl answers -1, so uname's machine is taken; uname.c as first
  committed, built there against stub Blink headers, gave "4.5.0-blink-1.1.0 on Darwin 13.4.0 x86_64". A real macOS
  Blink build is UNVERIFIED (this Mac's clang 6 cannot build Blink).

NetBSD 11 arm64, the coordinator's run of `un.sh` (`baude-arm64-drop/netbsd/un/report-un-nb-arm64.txt`, cksum
`3893251164 1897`; 0031 as first committed, tree31.tgz of 165fafa2): uname -m "evbarm", uname -p and sysctl
hw.machine_arch "aarch64", uname -r "11.0_RC2"; "checking for sysctl()... yes", so the HW_MACHINE_ARCH branch is
compiled and taken; 31 patches applied, 0 warnings in make.log. The fixture, -m and linear alike: tint's Blink
"4.5.0-blink-1.1.0" (17), 0001-0031 "4.5.0-blink-1.1.0 on NetBSD 11.0_RC2 aarch64" (44). Claude Code 2.1.353 under
each, one Agent step: main and subagent "OS Version: Linux 4.5.0-blink-1.1.0" under the old Blink, "OS Version: Linux
4.5.0-blink-1.1.0 on NetBSD 11.0_RC2 aarch64" under the new; "Platform: linux", "Shell: zsh"; rc 0 in 12 and 11 s,
stderr empty. The fix rounds' fixture output there is in the re-gate below; their Claude Code capture was not rerun,
UNVERIFIED.

Tiers: 0031 is built by every gate host at the re-gate below (uname.o, syscall.o). The sysctl call is compiled only
where configure found sysctl() and the headers define HW_MACHINE_ARCH. It changes one field of one syscall's answer.

### Patch 0031 re-gate (762680d9, 2026-12-24)

Blink 0001-0031 built on each host (4 builds, rc=0, applying=31); the five Blink/baude test files ran with 0 failures
everywhere (blink-build 47 tests; the LD_PRELOAD fitting test runs on Linux hosts only); then the `claude -p` soak,
N=100, the blobulated baude under `-m`. The "patch 0031" test's diagnostics give each host's release (the same under
`-m` and linear). Evidence: baude-arm64-drop/unm-regate/report-unm-<host>.txt and unm/<host>/.

| host | soak | seconds min / median / max | 0030 re-gate median | release Blink reports |
|---|---|---|---|---|
| NetBSD 11 arm64 | 100/100 | 8 / 9 / 13 | 9 | 4.5.0-blink-1.1.0 on NetBSD 11.0_RC2 aarch64 |
| Ubuntu 24 arm64 | 100/100 | 8 / 9 / 12 | 9 | 4.5.0-blink-1.1.0 on Linux 6.8.0-155-generic aarch64 |
| linux-x64 (baude-dev) | 100/100 | 18 / 20 / 24 | 19 | 4.5.0-blink-1.1.0 on Linux 5.15.112-boot2docker x86_64 |
| NetBSD 11.1 amd64 (Fusion VM) | 100/100 | 25 / 26 / 33 | 25 | 4.5.0-blink-1.1.0 on NetBSD 11.1 x86_64 |
| OpenBSD 8.0 amd64 (Fusion VM) | 100/100 | 28 / 30 / 37 | 28 | 4.5.0-blink-1.1.0 on OpenBSD 8.0 amd64 |

OpenBSD names its arch "amd64" (no hw.machine_arch; uname's machine), the others "x86_64" or "aarch64". The Mac's load
was 4.5-7.1 against 3.2-5.6 at the 0030 re-gate, which fits the Mac-hosted medians' 1-2 s rise. The user's interactive
session was up on the NetBSD arm64 VM throughout its soak (load 1.4-2.2). FreeBSD and illumos: not run, UNVERIFIED.
Fresh suite at 762680d9 (baude-dev): 5060 tests, 4048 pass, 0 fail, 1012 skipped.

## Signals, hangs and the pkill guard (patches 0032-0035)

What was wrong, each measured in its patch's header:
- **0032:** a signal handler Blink runs inside an interrupted call kept the call's host mask, so a handler that waits for
  a signal never woke. That was the hang seen on linux-x64: a finished command whose spinner never stops.
- **0033:** such a handler ended at the first rt_sigreturn of any handler, not at its own.
- **0034:** its frame saved the call's temporary mask, not the one from before the call.
- **0035:** a second SA_ONSTACK handler was placed over the running one's frame, not below it.

The guard is separate, in baude's shell prefix: `pkill` and `pgrep` from a Bash tool command are refused when the pattern
matches the session itself.

### Re-gate (92a3bc77, 2026-12-25 and 26)

Blink 0001-0035 on each host: test files, the `claude -p` soak with N=100, and an interactive session driven through the
mock API five times (pk-session3: guard refusals, and no hang). Evidence: baude-arm64-drop/pkg-regate-0035/.

| host | test files pass / fail / skip | soak | seconds min / median / max | sessions |
|---|---|---|---|---|
| NetBSD 11 arm64 | 274 / 1 / 17 | 100/100 | 9 / 31 / 79 | 5/5 |
| Ubuntu 24 arm64 | 274 / 3 / 9 | 100/100 | 8 / 11 / 35 | 5/5 |
| linux-x64 | 253 / 0 / 9 | 100/100 | 23 / 57 / 76 | 5/5 |
| NetBSD 11.1 amd64 | 268 / 1 / 15 | 100/100 | 27 / 35 / 44 | 5/5 |
| OpenBSD 8.0 amd64, 90 s limit | 253 / 17 / 14 | 98/100 | 42 / 52 / 91 | 5/5 |
| OpenBSD 8.0 amd64, 300 s limit | 252 / 18 / 14 | 100/100 | 41 / 53 / 72 | 5/5 |

- **Failures:** NetBSD's was test/launcher/clode-launcher.test.cjs without the baude opt-in, fixed since. Ubuntu's three are the
  busybox `sh` cases, which main now skips for such a busybox (f72d89ab). OpenBSD's 17 were known before (backlog). The 18th is patch 0014's quarter-size JIT
  test, which reached its time limit.
- **OpenBSD's two lost runs** were killed at 90 s after printing their output. None was lost at 300 s. A slow host is
  likely, not proven.
- **Slower than the 0031 re-gate** on every host. Not the patches where it was checked: builds with and without them, run
  alternately, took the same time on NetBSD arm64 (last four rounds 10/9, 25/24, 18/15, 11/10 s) and on NetBSD amd64 (58/58, 61/59 s after
  the first round). The hosts' other load is the likely reason.

### By hand (NetBSD 11 arm64, 2026-12-26)

The user ran an interactive session with a real login on this build: the host named in the prompt, Write and Edit, host
grep and find, an ordinary pkill, a refused one, five Bash calls in a row, Esc during a `sleep 60`, and some real work. All
passed. The first start took over a minute with the Mac at a load of about 125; the second, on a quiet Mac, was much faster
(not timed).

### Blink patches 0041-0058 re-gate (5a5b497f, 2026-12-28)

The full suite on pet reported 4068 pass, 0 fail, 1030 skip. The five-host kit is
`baude-arm64-drop/pkg-regate-0056/`; its final report and per-host logs are
`report-0056-<host>.txt` and `sig/<host>/`. The kit applied 53 Blink patches.

| host | test files pass / fail / skip | soak | seconds min / median / max | pk-session3 |
|---|---:|---:|---:|---:|
| linux-x64 | 266 / 0 / 9 | 100/100 | 14 / 18 / 21 | 5/5 |
| NetBSD 11.1 amd64 | 281 / 0 / 16 | 100/100 | 21 / 24 / 27 | 5/5 |
| OpenBSD 8.0 amd64 | 282 / 0 / 15 | 100/100 | 27 / 31.5 / 35 | 5/5 |
| NetBSD 11 arm64 | 287 / 0 / 18 | 100/100 | 8 / 9 / 14 | 5/5 |
| Ubuntu 24 arm64 | 287 / 0 / 12 | 100/100 | 8 / 9 / 11 | 5/5 |

All five reports ended with `SIG-EXIT=0`, no leftover gate processes, and removed
scratch directories. The earlier 7c0fc9e9 gate had one NetBSD amd64 failure in
the multithreaded `posix_spawn` fixture and 16 OpenBSD shell-prefix test failures.
Patch 0058 closes a source-level page-lock race that could explain the former;
the cause of that single failure remains UNVERIFIED. The OpenBSD test stand-ins
now use `/usr/bin/printf`, since the restricted PATH left its shell unable to
find `printf`. The final gate passed both tests.

Patch 0057's shared-memory futex limitation remains. A wake from another process
can be missed when the shared word has not changed, and its return count can be
zero. The patch header records the measured affected programs and timing. The
five-host gate does not establish compatibility with every such program.

## Not a failure class, but noted

- Blink's log in every run also has:
  - `missing syscall` 0x14c (statx), 0x144 (membarrier), 0x126 (inotify_init1), 0x1b2 (pidfd_open) and 0x136;
  - `unsupported prctl` ops 0x53564d41, 0x41, 0x42 and 0xf;
  - `mprotect(0…0x3000) interval has unmapped pages`.

  None of these is tied to a class yet.
- Host `strace -f` slows the guest enough to change outcomes: `doctor -j` under a full trace ran to rc 0.
- Tools installed for this: `gdb` (apt, `gdb 15.1-1ubuntu1~24.04.1`) in `baude-dev`, as root. Blink's symbols are in
  baude itself, so `gdb /path/to/baude <pid>` with `p/x g_machine->ip` reads the guest rip.
- Known issue, not fixed: without `-m` (linear memory) on linux-x64, a guest's execve() of a static x86-64 guest kills
  the re-exec'd Blink with SIGSEGV. MEASURED 2026-12-21 in baude-dev with 0001-0021 (plan 2d Task 2; 0001-0022 the
  same): `blink exec-static hello-x64-static` printed "Segmentation fault (core dumped)", rc 139, after the log's
  "LoadProgram" and its three PT_LOAD lines; `blink -m exec-static hello-x64-static` printed hello, rc 0. Without `-m`,
  exec-static of /bin/echo gave "error while loading shared libraries: libc.so.6: cannot map zero-fill pages", rc 127.
  Cause UNVERIFIED. At the time of this measurement, baude always ran `blink -m`, so Claude Code did not take this
  path; patch 0022's tests ran only `-m` and `-m -j`. Patch 0036 later fixed the direct-memory exec fixture on
  linux-x64. A real Claude Code run with direct memory remains UNVERIFIED.

## baude memory choice (lifted plan 1, Task 3)

Patch 0040 lets a baude choose direct memory after Blink initializes its host address layout. It uses the page table
when requested, when direct memory is unavailable or the host page is not 4096 bytes, when the address-space trial
fails, or when the host has not been proven. The trial maps and unmaps 37 GB of reserved address space, 5 GB of
private writable address space, and one page at the translated guest address. The default proven hosts are Linux
x86-64 and NetBSD aarch64; `BAUDE_MEMORY=direct` overrides the proven-host check after the trial, and
`BAUDE_MEMORY=table` selects the page table. Plain Blink keeps its prior option behavior: on pet Linux x64,
`BAUDE_MEMORY=nonsense b0040r/blink /tmp/baude-lift-hello-static` printed `hello` and exited 0.

Measured 2026-12-28 on pet Linux x64 with `BLINK_BUILT=b0040r node --test --test-name-pattern='^baude:'
test/runtimes/blink/baude-unpack.test.cjs`: all five memory-choice tests passed. Under `ulimit -v 20000000`, the log said
`memory: page table (mmap 37 GB: Cannot allocate memory)` and the hello guest exited 0. The combined
`baude-unpack.test.cjs` and `blink-build.test.cjs` run via big-job reported 91 passes, 0 failures, 12 skips. The
The NetBSD 11 arm64 targeted check (report results-task3-nb-arm64.XT9WAO/report.txt, cksum 2293062247 2244) built
Blink with GNU Make 4.4.1, then ran
`BLINK_BUILT=b BAUDE_GUESTS=guest node --test --test-name-pattern='^baude:' test/runtimes/blink/baude-unpack.test.cjs`:
4 pass, 0 fail, 1 Linux-only skip. Manual blobulated hello runs logged direct by default and when requested, page
table when requested, and page table under a 20000000 KiB soft virtual-memory limit; each exited 0. Invalid
`BAUDE_MEMORY` refused with rc 1. A scratch build that timed only the successful
`DirectMemoryWorks` call with `clock_gettime` over 50 baude starts (`python3
/home/schmonz/lift-green/bench/trial50.py`, script and scratch patch in lift1-task3) reported min 0.011 ms,
median 0.012 ms, max 0.045 ms on pet Linux x64. A separate
`XDG_CACHE_HOME=/home/schmonz/lift-green/bench/cache BAUDE_MEMORY=direct strace -T -e trace=mmap,munmap -o
/home/schmonz/lift-green/bench/strace.log /home/schmonz/lift-green/bench/baude` run showed the three trial mmaps and their unmaps; the
large mappings were 37 GB and 5 GB, and the fixed page was at the translated guest address.

## linux-arm64 (plan 2a Task 5)

Measured on a native aarch64 host (Ubuntu 24.04.5 arm64 VM, qemu hvf on Apple M1, kernel 6.8.0-155, 4 KiB pages,
gcc 13.3.0) by the arm64 agent, 2026-12-20, with Claude Code 2.1.353 linux-x64-musl blobulated by
`test/lib/baude-online.cjs`. The numbers below are copied from that agent's EVIDENCE.txt and EVIDENCE-0012.txt; this
tree did not re-run them on arm64.

**The N=3 probe (patches 0001-0010): 0/3.** Every run died with a deterministic SIGSEGV at startup, at guest rip
0x8596909 (`minsd -0x76c8269(%rip),%xmm0`), fault address 0xECEB5E (the correct effective address plus 0x4b6). Under
`-j` (interpreter) the same runs were ok in 34-44 s. Two separate bugs in upstream Blink at the pin a46517e, found one
behind the other, both in `blink/uop.c`, both only on a non-x86 host. Neither is in our patches.

| patch | cause | fix | fixture |
|---|---|---|---|
| 0011 | `GetMicroOpLengthImpl` inlines a micro-op's host code up to its first RET. On aarch64 `GetInstructionLength` accepts B.cond, CBZ, CBNZ, TBZ and TBNZ as relocatable without checking where they go. GCC 13 compiles `OpPsdMind1` (minsd) as `fcmpe d0,d1; b.gt +0x20; str; ret; fmov d0,d1; str; ret`, so the copied `b.gt` jumps 0x20 bytes into whatever the JIT emitted after it | a micro-op is not relocatable if any conditional branch target lies outside [0, n] (n = copied length); it is called instead | `test/fixtures/blink/minsd.c` |
| 0012 | the portable (`!X86_INTRINSICS`) fast ALU micro-ops compute FastAdd{8,16,32}'s carry as `z < y` and FastAdc's as `(t < x) \| (z < y)`, where z is the truncated sum but y is the u64 immediate, sign-extended; for a negative immediate CF is always 1. Claude's countdown `mov $2,%r15d; 1: ... add $0xffffffff,%r15d; jb 1b` (41 83 c7 ff) therefore never ended: 100% CPU, no syscalls | compare against y truncated to the operand width: `z < (u32)y`, `(u16)y`, `(u8)y` | `test/fixtures/blink/addcf.c` |

How each was reproduced (on linux-arm64, `blink` the built Blink):

- 0011: `x86_64-linux-gnu-gcc -O1 -static -o minsd minsd.c && blink -m -C / $PWD/minsd plain`
  (variants `plain`, `aftercas`, `addsd`; 200000 iterations, every value checked).
  - 0001-0010: `plain` and `aftercas` SIGSEGV (code=2) at K+0x10, rc 139; with 0001-0006, K+0x4a8. `addsd` (a
    straight-line micro-op): 0 of 200000 wrong in every build. `-j`: 0 wrong.
  - 0001-0011: all three variants 0 of 200000 wrong, rc 0, with and without `-m`.
  - claude: 0001-0010 JIT 3/3 SIGSEGV, rc 139; with 0011 0/3 crashed, but all 3 then spun until killed (the 0012 bug).
- 0012: `x86_64-linux-gnu-gcc -O1 -static -o addcf addcf.c && blink [-j] -m -C / $PWD/addcf`.
  - 0001-0006 and 0001-0011, JIT: loop32 100000/100000 wrong (1000 trips, the fixture's cap, instead of 3), add32
    7142, add32b 28571, add16 14285, add8 21428, adc32 7142 wrong. `-j`: 0 wrong everywhere.
  - 0001-0012, JIT and `-j`: 0 wrong in every variant, rc 0; the 0011 fixture still 0 wrong.
  - Spin location: `sudo gdb -batch -p <blink pid> -ex "p/x g_machine->ip"`, 6 samples, all in guest
    0x8d81412..0x8d814de or 0x90c7c3f (the loop's call site).

**With 0001-0012, `claude -p hello` on linux-arm64: 3/3 ok in 10-12 s** (rc 1, `Not logged in`; command
`blink -m -L log -C / claude -p hello`, fresh HOME, 120 s kill); the interpreter (`-j`) takes 34-44 s. Without 0012
(0001-0011): 3/3 killed at 120 s with no output.

Build: 0001-0012 rc 0, 25 s, the same 2 warnings as 0001-0010. Both patches change only code compiled when the host is
not x86-64 (0011: inside `#if defined(__aarch64__)`; 0012: the `!X86_INTRINSICS` branch). Their fixtures are in
`test/runtimes/blink/blink-build.test.cjs`. On x64 they pass with the patches (34 tests, above) and also against a 0001-0010 Blink
(measured 2026-12-20 in baude-dev under tini: `sh scripts/build-blink.sh <out>` from a copy of blink/ without 0011 and
0012, then `BLINK_BUILT=<out> node --test test/runtimes/blink/blink-build.test.cjs`: 13 tests, 13 pass, 0 fail; both new tests ✔).
So their failing-before evidence is the arm64 runs above.

### arm64 N=100 gate (patches 0001-0012)

Host: Ubuntu 24.04.5 aarch64 VM, kernel 6.8.0-155-generic, 4096-byte pages, 1 vCPU, node v26.15.0. Blink 0001-0012
built by `scripts/build-blink.sh`. Command, run from the worktree: `BLINK_BUILT=<blink12> BAUDE_SOAK_N=100
TMPDIR=<scratch> node --test test/runtimes/blink/baude-soak.online.test.cjs`. Before it, an N=3 probe gave 3/3 ok.

Result: 1762 s wall, `N=100 ok=100 crash=0 hang=0 wrong=0`. Seconds per run: min 10, median 15, max 41, mean 16.97.
The gate (at least 99 of 100) is met on linux-arm64. Together with Task 4's 100/100 on linux-x64, it is met on both
hosts. As on x64, the gate test prints only pass or fail, not the ok count; the 100 above is from its summary line.

| host | patches | result |
|---|---|---|
| linux-x64 | 0001-0010 (Task 4, `soaks/p11ful`) | 100/100 |
| linux-x64 | 0001-0012 (Task 5 re-soak) | passed (ok >= 99); exact count not recorded |
| linux-arm64 | 0001-0010 (N=3 probe) | 0/3 |
| linux-arm64 | 0001-0012 | 100/100 |

### arm64 regression tests

`node --test test/runtimes/blink/blink-build.test.cjs test/runtimes/blink/baude-unpack.test.cjs test/runtimes/blink/baude-guest.test.cjs` on arm64:

- with 0001-0012: 40 tests, 38 pass, 0 fail, 2 skipped (both need root).
- with 0001-0010: 36 pass, 2 fail, 2 skipped. Exactly the 0011 and 0012 tests fail:
  - 0011: `-m minsd-x64-static plain: exited null (signal SIGSEGV) ... minsd 0x7f8f7(%rip),%xmm0`
  - 0012: `addcf-x64-static: exited 1 ... loop32: 100000 of 100000 wrong ... add32: 7142 of 100000 wrong`

So the two new tests pin their bugs on arm64. On x64 they cannot fail, because the 0011 path is aarch64-only and the 0012 path is `!X86_INTRINSICS` (any non-x86 host). The
renameat2 strace test passed on its first arm64 run.

### Self-spawn on native aarch64 (plan step 4)

Setup: `CLAUDE_CODE_PROCESS_WRAPPER=<a #!/bin/sh wrapper that logs "$0 $*" and uname -m, then exec "$@">`, running
`<baude> respawn --all` with a fresh HOME and XDG_CACHE_HOME and a 120 s kill.

- Result: rc 1 after 10 s. Output: `Couldn't restart - background service is unavailable (launcher <wrap.sh> ran but
  Claude Code never started - <wrap.sh>: 3: exec: <cache>/clode/baude/<sha>/claude: Exec format error)`.
- wrap.log: `<wrap.sh> <cache>/clode/baude/<sha>/claude daemon run --origin transient --spawned-by {...} aarch64`.
- Blink log: `blink/loader.c:306 /usr/bin/systemctl: can't emulate: ELF is not AMD64` and `/bin/sh: can't emulate: ELF
  is not AMD64`.
- No daemon came up.

The spike's prediction, "Expected: the wrapper runs natively", held (uname -m printed aarch64), but the daemon did not
come up. Reading: upstream hands the wrapper the cached x86-64 payload path, and the wrapper runs natively, so on a
non-x64 host the payload cannot be exec'd directly. Two design notes, for plans 2b and 3:

1. clode's wrapper mode is designed to do this routing already: `wrapperTarget` (libexec/clode-launcher.cjs) maps
   `<cache>/clode/baude/<sha>/claude` back to the baude holding that sha, whatever the host arch. The measurement above
   used a raw logging wrapper, not clode, so it shows only that upstream hands the wrapper the cached payload path.
   Self-spawn through clode as `CLAUDE_CODE_PROCESS_WRAPPER` was UNVERIFIED on both arches (arm64 with 0001-0012, x64)
   here; since measured, see "Self-spawn through clode (plan 2c Task 8)".
2. Guest spawns of host tools hit Blink's "can't emulate". What happens after that is UNVERIFIED.

## x64 re-soak with 0001-0012 (Task 5)

On linux-x64 (`baude-dev`, under `tini`), Blink built by `scripts/build-blink.sh` with 0001-0012 applies and builds
cleanly. `BLINK_BUILT=<that build> node --test test/runtimes/blink/blink-build.test.cjs test/runtimes/blink/baude-unpack.test.cjs`: 34 tests, 32
pass, 0 fail, 2 skipped (both need root); the 0011 and 0012 fixtures pass, as expected on an x64 host (the bugs are
aarch64-host-only). Then `BAUDE_SOAK_N=100 node --test test/runtimes/blink/baude-soak.online.test.cjs` (serial, 2026-12-20,
20:11-20:40 UTC, 1766 s) passed, i.e. ok >= 99 of 100 under the gate's assertion. The test does not print the count
(Task 4's 100/100 came from `scripts/probe/baude-soak.sh` directly), so the exact ok number is not recorded here.


### x64 re-soak with 0001-0019 (plan 2b Task 6)

`baude-dev` under tini, Blink built by `scripts/build-blink.sh` (19 patches applying, rc 0), then `BLINK_BUILT=<build>
BAUDE_SOAK_N=100 node --test test/runtimes/blink/baude-soak.online.test.cjs` (serial, 2026-12-21): `soak: N=100 ok=100 crash=0 hang=0
wrong=0`. Seconds per run (soak TSV): min -4, median 16, max 38, mean 16.29. A negative duration can only come from a
wall-clock step, the same kind of artifact as plan 2a's measured one ("Final soak"), but this run logged no step, so the
cause is UNVERIFIED. (Seconds then came from `date +%s`; since plan 2c Task 5 they come from /proc/uptime, which per
kernel source a wall-clock step does not move (not measured with a real step: UNVERIFIED); see "The soak harness".) The
mean includes that negative entry. The per-run figures were not kept (the temp dir was deleted), so the mean and median
without it are not available: the median is one of 100 ranks and can move by at most one rank step. Plan 2a's x64 median
was 16 s: the same. Upstream bytes were in a temp dir and are deleted; no core files.

### arm64 re-soak with 0001-0019 (plan 2b Task 6)

Same Ubuntu 24.04.5 aarch64 VM as above (kernel 6.8.0-155-generic), relayed, build 0001-0019 (19 applying, rc 0),
same command: `soak: N=100 ok=100 crash=0 hang=0 wrong=0`, 999 s wall. Seconds per run: min 8, median 9, max 14, mean
9.25. Plan 2a's arm64 median was 15 s (min 10, max 41, mean 16.97), and Task 5's NetBSD median is 9 s. No cores, nothing
over 20 MiB left behind.

The drop from 15 s to 9 s on arm64 is not explained by the evidence here, so its cause is UNVERIFIED. Plan 2c Task 7
measured it (see "The arm64 15 s -> 9 s question" below): plan 2a's own build runs in 9.86 s there now. 0019
(FUTEX_WAIT_BITSET) is a candidate, but it applies on x64 too and x64 did not move (16 s to 16 s), and Task 5's NetBSD
A/B of 0001-0018 against 0001-0019 gave medians 8.7 s and 8.6 s, i.e. no 0019 effect there. Other changes between the
two runs (0013-0018, the VM's load, the node build) were not separated.

## NetBSD 11 arm64 (plan 2b Task 5)

Measured 2026-12-21 on the NetBSD 11.0_RC2 evbarm (aarch64) VM on the same Apple M1 as the Ubuntu arm64 gate above,
by the arm64 agent through relay t5, with this tree at f6dec500 (patch 0019's code; f3fc0f62 changed only its header
and commit message). Node v24.18.0 from /opt/pkg/bin. Everything ran from local FFS under `~/scratch-baude/t5`; the
worktree was read over NFS, read-only. The verbatim output is `baude-arm64-drop/netbsd/report-t5.txt`, and the scripts
(probe.cjs, ab.cjs, selfspawn.cjs, maps.cjs) are beside it in `t5/`. Claude Code 2.1.353 linux-x64-musl, payload
sha256 `def729b7...d7d0`, in a fresh HOME per run (no login); the upstream bytes stayed under the relay's TMPDIR and
were deleted after. Cleanup check: no core files, nothing over 20 MiB, no blink.log in the worktree, no process left.

### The gate: 100/100, median 9 s

`TMPDIR=$T/tmp BLINK_BUILT=<0001-0019> BAUDE_SOAK_N=100 node --test test/runtimes/blink/baude-soak.online.test.cjs`, the test as it
is (JIT on, `-t 90 -e 1 -m 'Not logged in'`, the 48-layout PAD sweep):

- `soak: N=100 ok=100 crash=0 hang=0 wrong=0`, test pass, 917 s wall.
- Seconds per run, from the soak's TSV (hard-linked out of the test's temp dir while it ran, so it outlived the
  test's cleanup): min 8, median 9, max 14, mean 8.90. The bar is a median of 22.5 s or less (1.5 x Ubuntu arm64's
  15 s), so it is met; no profiling step was needed.
- The soak's blink.log (3285 lines over the 100 runs) holds only the I-level messages listed below; nothing new.

| host | patches | result | median |
|---|---|---|---|
| linux-arm64 | 0001-0012 (plan 2a) | 100/100 | 15 s |
| NetBSD 11 arm64 | 0001-0019 | 100/100 | 9 s |

A 3-run probe before the soak (probe.cjs, 0001-0019): 3 of 3 rc 1 "Not logged in", in 11.5, 12.9 and 12.4 s. Those
times include each run's unpack into a fresh cache; the soak shares one cache, so only its first run unpacks.

### Walls behind epoll

None blocked the gate. Task 4's three runs (0001-0018) already reached "Not logged in" in 11-12 s. The one candidate,
"unsupported futex op 0x9" at the end of every blink.log, turned out not to be NetBSD's:

- Blink answers FUTEX_WAIT_BITSET with EINVAL on every host (see hang-after-output above for the burst on linux-x64).
  It does break correctness: an x86-64 node v26 under Blink aborts on it, "[futex_waiter.cc : 81] RAW: Futex
  operation failed with error -22" (linux-x64, 3 of 3). Patch 0019 implements the op; its header has the evidence.
- On NetBSD, 0019 changes nothing measurable in `claude -p hello`: an interleaved A/B (ab.cjs, 3 rounds, unpack
  excluded) gave a median of 8.7 s with 0001-0018 and 8.6 s with 0001-0019. The futex lines are gone (0 in 3 runs).

### Remaining blink.log messages: recorded, not fixed

Every NetBSD run logs the same I-level set (probe, 3 of 3 runs; soak, every run). None is tied to a failure:

- `unsupported prctl op` 0xf (about 11 per run), 0x41, 0x42, 0x53564d41;
- `missing syscall` 0x126 (inotify_init1, 3 per run), 0x144 (membarrier, 2), 0x14c (statx), 0x1b2 (pidfd_open);
- `missing ioctl` (one per run);
- `socket level 6 optname 3 not supported yet` (IPPROTO_TCP, Linux's TCP_CORK; one per run). It is not in the
  linux-x64 list; why the Linux build does not log it is UNVERIFIED;
- `mprotect(0..0x3000, 0x1000) interval has unmapped pages` (4 per run), as on Linux;
- `blink believes ... is an x86_64-linux executable` (the claude and the musl loader, at startup);
- `jit micro-operation at address ... has branches or static memory references` (about 1 per run).

The daemon run below also logs `socket level 1 optname 17 not supported yet` (SO_PEERCRED's number on x86-64 Linux,
UNVERIFIED as to which call makes it) several times. The spike's prlimit(RLIMIT_NOFILE) EPERM, /proc/sys ENOENT and
ioctl TCGETS lines did not appear by those names in these logs.

### Where the time goes (a pointer, not a fix)

One probe run under `ktrace -i -t c` (12.1 s, a 92 MB trace, syscall records only) made 565913 host syscalls:
**munmap 353973 (63%) and mprotect 190229 (34%)**, 96% of the total between them. Next: __clock_gettime50 7844,
mmap 3987, ___lwp_park60 2807, _lwp_unpark 1382. Which Blink paths make the munmap and mprotect calls was measured
later (plan 2c Task 4, below): Blink's own page management and its JIT. The run is already well under the bar.

The open costs Task 4 left for this soak:
- 0018's per-call pipe (private file pages under MADV_DONTNEED): pipe2 is not among the 45 most frequent calls, so
  at most 11 calls in the run; negligible here.
- 0016's 50 ms kevent slices: __kevent100 was called 200 times in 12.1 s; negligible.
- Host map-entry growth from 0018's mprotect splits: maps.cjs sampled `/proc/<pid>/maps` every 500 ms (local FFS
  only; the earlier vm.proc.map panic needed NFS vnodes, and none was mapped). It got only 5 samples, all 62 entries,
  at 0.5-2.6 s of a 12.2 s run (rc 1 "Not logged in"). After that procfs's maps and map could no longer be read; the
  script swallowed the error, so the cause is not recorded. 62 is therefore the startup count only; the peak was
  not measured then (it is estimated below, plan 2c Task 4). (The same script on linux-x64 read every sample, peaking at
  395.) No panic.

**Plan 2c follow-up (Task 4, relays t2c4a-t2c4d, NetBSD 11 arm64).**
- Why procfs gave out: NetBSD's procfs_domap() (procfs_map.c 1.47, the same on netbsd-11 and trunk) builds the whole
  text in a kernel buffer of at most 256 KiB and fails with ENOMEM past it. mapcap.c (natively, `/proc/self/map`):
  readable up to 4883 entries (253890 bytes, 52.0 bytes a line), ENOMEM (errno 12) from about 5080 on. procfs is
  mounted and readable; the map had simply grown past the limit. Only `/proc/<pid>/map` (NetBSD's format) is safe to
  read with NFS mounted (from procfs source; UNVERIFIED with an NFS-backed mapping, since every relay mapped only
  local FFS files): in procfs_domap() the vnode work (vn_lock, VOP_GETATTR, vnode_to_path) is only for the
  Linux-format `maps`. Never `maps`, `pmap` or `vm.proc.map`.
- In `claude -p hello`, `/proc/<pid>/map` passes that limit at 2.5-3.3 s in every run, with and without 0018
  (t2c4a: 0001-0020 peaks 1502-1830 while readable; without 0018, 1610), so 0018 is not what grows the map. At the last
  readable sample most entries are one page, `r-x rwx COW` (1158-1388 of them). Sampling kern.pool's "vmmpepl" (the
  map-entry pool) failed as a whole-run counter: its pr_nout only rose once (+152261 in one run) and stayed flat while
  procfs rose by 826-1766 (t2c4b).
- The whole-run measure is therefore an ESTIMATE (t2c4c, t2c4d): a measurement-only counting build logs every host
  mmap, munmap, mprotect and madvise(MADV_RANDOM) Blink makes (address, length, call site, and a CLOCK_MONOTONIC time
  every 16 calls), and a replay keeps the map at page granularity (mmap makes an entry, munmap removes pages, mprotect
  and madvise clip at their ends, nothing merges). It leaves out mappings Blink does not make (libc, stacks, malloc)
  and any kernel merge. Against `/proc/<pid>/map` sampled every 2 ms, 6-9 samples per run while procfs answers: about
  30-80 entries low below ~1500 (procfs shows ~63 before Blink's first logged call), up to ~9% high near 1600-1950
  (375/294 and 1680/1826 the extremes), and once
  5352 against 4281 (+25%). So it is good for the shape and the size class, not for the exact count.
- The estimated peak of `claude -p hello`'s main Blink process is about 49.6k entries, reached within the first
  second and held until exit (8.0k-8.3k at the end). It does not depend on 0018: 49634 and 49615 with 0018 as
  committed, 49615 and 49610 with 0018 before its split-entry fix (5e33720f), 49619 and 49615 with no 0018 (t2c4d, two
  runs each; times 12.6-13.5 s for all three). 0018's first split-entry fix (a08531b8, one host mmap per private file
  page) raised it to 126407 (t2c4c), which is why the committed version maps per page only writable mappings.
- Where the ~49.6k come from (t2c4d, at the peak, the same in all six runs within 25 entries): 41003 are pieces of
  guest mappings of 1 MiB or more (memorymalloc.c AllocateBig(), one host mmap each under patch 0003; 128 mappings in
  all are cut, into ~48.9k entries), cut page by
  page by ProtectVirtual()'s one-page-at-a-time mprotect() of mug pages (40993 cuts); about 7850 are the JIT's code
  mappings (jit.c:1456), cut by its own mprotect() (jit.c:1693, about 7730 cuts). 49.1k of the entries are one page.
  The one-page munmap churn (memorymalloc.c:747, ~352k calls) makes holes but few entries at the peak. Reducing these
  entries, and the munmap/mprotect churn behind them, belongs to plan 2c Task 7 (Blink's page management and JIT), not
  to 0018. No failure from their number was seen in these runs.
- Who makes the churn (t2c4b, a measurement-only build counting Blink's host Mmap/Munmap/Mprotect by call site, one
  run, 0018 at a08531b8): munmap memorymalloc.c:747 (FreePage(), one mug page at a time) 346936, all one page; mmap
  memorymalloc.c:142 (AllocateBig()) 236202, 235751 of one page (that build's 0018 mapped every private file page
  apart); mprotect jit.c:1693 (the JIT making its pages executable) 147627, 146671 of one page; mprotect
  memorymalloc.c:1402 (ProtectVirtual(), one mug page at a time) 41030, all one page; mmap jit.c:1456 2342. ktrace of
  the same build: 810226 calls, munmap 353975, mmap 239298, mprotect 193080, one madvise(MADV_FREE), no pipe2. So the
  one-page munmap and most mprotect churn is Blink's own page management and its JIT (plan 2c Task 7), and 0018's
  DONTNEED path ran once in the whole run.
- 0018's own effect on the map: a read-only private file page it handles is split off (+1 or +2 entries per page);
  for its split-entry fix's entries and cost see the 0018 patch header.

### Self-spawn on NetBSD (plan step 4)

selfspawn.cjs runs `<baude> respawn --all` (0001-0019 unless stated) in a fresh HOME, with
CLAUDE_CODE_PROCESS_WRAPPER set to a `#!/bin/sh` shim that logs `$0 $*` and `uname -m`. In raw mode the shim then
does `exec "$@"`, as in plan 2a's arm64 step. In clode mode it runs clode's checkout entry
`/home/schmonz/trees/clode-baude-nb/scripts/stage0.mjs "$@"` (node from /opt/pkg/bin, read over NFS) and logs clode's
stderr and exit status. For clode mode the same baude file is placed at `$XDG_DATA_HOME/clode/baude/2.1.353`, so that
wrapperTarget maps the cache path back to it, and CLODE_FORCE_ROUTE=baude is set (R13). In every mode, upstream
handed the shim the same argv as on Linux:
`<d>/wrap.sh <d>/cache/clode/baude/<sha>/claude daemon run --origin transient --spawned-by {"label":"claude",...}`.
The shim ran natively: blink.log has `/bin/sh: can't emulate: ELF is not AMD64`, and `uname -m` printed `evbarm`
(NetBSD's machine name for this port, not `aarch64`).

| mode | ~/.claude | result |
|---|---|---|
| raw | absent | rc 1 in 5.5 s: "launcher `<d>/wrap.sh` ran but Claude Code never started — exec: Cannot execute ELF binary <d>/cache/.../claude" (ENOEXEC, as on arm64 Linux). No daemon. |
| clode | absent | rc 1 in 9.3 s: "... never started (nothing on stderr within 45s)". wrap.log: `clode exited 71`; clode's stderr: `daemon crashed: ENOENT: no such file or directory, open '<d>/home/.claude/daemon.lock'`. No daemon. |
| clode | created first (PRECLAUDE=1) | rc 0 in 8.6 s: "Starting background service…", "no running sessions to restart". **The daemon came up.** |
| clode, 0001-0018 | created first | rc 0 in 9.1 s, the daemon came up. |

What "came up" means, from `<baude> daemon status` right after: rc 0, `version: 2.1.353`, its own pid,
`launcher: /home/schmonz/trees/clode-baude-nb/scripts/stage0.mjs`, `control.sock: reachable`. Its daemon.log reads
"daemon start ... version=2.1.353", "auth: no token found", "binary identity unresolvable at <d>/cache/.../claude;
upgrade polling disabled", "control socket bound". Five seconds later, ps showed the daemon as the baude in
`<d>/data/clode/baude`. The shim (`/bin/sh <d>/wrap.sh`, reparented to init) was still running; it waits for clode. The
script pkilled both (and the node under clode, three processes in all). The leftover check could not see clode's node:
its `ps` listing truncated the argv, so "none was left" holds only for the baude and the shim.

- PRECLAUDE: the script creates `$HOME/.claude` (empty) before the run, nothing else. No credentials were copied or
  read.
- The ENOENT case is the daemon itself: it is the daemon's own "daemon crashed" line, which clode passed on, and
  clode's exit status was 71, the status stage0.mjs gave as the shim saw it. It opens `~/.claude/daemon.lock` without
  creating `~/.claude`. Natively on linux-x64 with a raw wrapper (the payload runs natively there), the same fresh HOME
  gave the same "ENOENT ... daemon.lock". So this is upstream's behavior in a HOME where Claude has never run, not
  baude's or clode's. Whether a real user's HOME has `~/.claude`, and whether every first run creates it before a
  self-spawn, is UNVERIFIED.
- 0019 is not what makes the NetBSD daemon come up: 0001-0018 came up too. On NetBSD clode's node is native, so the
  abseil abort that 0019 fixes is not met there.
- So on NetBSD arm64, clode's wrapper mode routes upstream's self-spawn back through baude, and the background
  service starts. Only `respawn --all` with no sessions was measured, not a session the daemon launches.
- linux-x64, for contrast (baude-dev, not a gate host): the guest's exec of the host's x86-64 `/bin/sh` and `node` is
  itself emulated by Blink, so clode's node runs under Blink. With 0001-0018 it aborted on the futex op. With
  0001-0019 it did not finish within 120 s, and no daemon came up. Plan 2c Task 8 found the cause and ruled linux-x64
  out as a production baude route; see the next section.

### Self-spawn through clode (plan 2c Task 8)

Same script as above, extended (baude-arm64-drop/netbsd/t2c8a/selfspawn.cjs: per process, its exe, its mapped files,
how many times the exe file is mapped, and CPU time; KILL_S sets the kill). Blink 0001-0021, `respawn --all`, fresh
HOME with an empty `~/.claude` created first (PRECLAUDE=1; no credentials copied or read), 2026-12-21.

**Ubuntu 24 arm64** (relay t2c8a, report-t2c8a-Linux.txt; 1 vCPU, node v26.15.0; build rc 0, 21 patches applying):

| mode | result |
|---|---|
| raw | rc 1 in 5.2 s: "launcher `<d>/wrap.sh` ran but Claude Code never started — `<d>/wrap.sh`: 4: exec: `<d>/cache/.../claude`…" (ENOEXEC, as in plan 2a). wrap.log `uname -m`: aarch64. No daemon. |
| clode | rc 0 in 7.9 s: "Starting background service…", "no running sessions to restart". **The daemon came up.** |

- `daemon status` after the clode run: rc 0, `version: 2.1.353`, `launcher: /home/schmonz/trees/clode-baude-nb/
  scripts/stage0.mjs`, `control.sock: reachable`. daemon.log: "daemon start ... version=2.1.353", "auth: no token
  found", "workers=0", "control socket bound".
- The process chain 5 s later, read from /proc: `/bin/sh <d>/wrap.sh` (exe /usr/bin/dash) -> `node .../stage0.mjs`
  (exe the host's node) -> `<d>/data/clode/baude/2.1.353 daemon run ...` (exe the baude; the file mapped 2 times, its
  host image). So the shim and clode ran natively and the daemon is one Blink running the cached claude, as on NetBSD.
  blink.log has `/bin/sh: can't emulate: ELF is not AMD64` and the same for `/usr/bin/systemctl`.
- `daemon status` also warned: "the running background service launches sessions via `.../scripts/stage0.mjs`, but
  this claude resolves `<d>/wrap.sh`". That is the test's doing: the respawning claude had the logging shim as its
  wrapper, while clode launched the daemon with CLAUDE_CODE_PROCESS_WRAPPER set to clode itself (launchEnv in
  libexec/clode-launch.cjs sets it on every launch). When clode is the wrapper on both sides, as after `clode install`,
  the two are the same path, so the warning should not appear; that end-to-end case is UNVERIFIED.
- So on both arm64 hosts measured, Linux and NetBSD, clode's wrapper mode brings the daemon up when `~/.claude` exists.
  Only an idle daemon was measured (`respawn --all` with no sessions); a session the daemon launches is UNVERIFIED.
- blink.log in the daemon has `socket level 1 optname 17 not supported yet` (4 times) and `unsupported prctl op 0xf`
  (once per new thread). Level 1 is SOL_SOCKET and optname 17 is SO_PEERCRED in Linux's asm-generic/socket.h; prctl
  0xf is PR_SET_NAME (linux/prctl.h). So the daemon asks for its control socket's peer credentials and Blink does not
  answer, and its thread names are not set. The daemon still bound its control socket and answered `daemon status`.
  What upstream does without the peer credentials (a check it skips, or a client it would refuse) is UNVERIFIED; the
  thread names are cosmetic (UNVERIFIED that nothing reads them back). The same lines appear on linux-x64.

**linux-x64** (baude-dev, 6 CPUs, node v26.15.0; evidence: baude-arm64-drop/netbsd/report-t2c8-x64-rawclode.txt,
report-t2c8-x64-clode300.txt, and report-t2c8-x64-extra.txt for the CPU count, the node timings and the second raw
run):

| mode | kill | result |
|---|---|---|
| raw | 200 s / 120 s | rc 0 in 15.0 s (rawclode.txt; again in extra.txt: 13.7 s): "no running sessions to restart"; daemon.log "control socket bound". The daemon came up. |
| clode | 200 s | rc 1 in 54.0 s: "never started (nothing on stderr within 45s)". No daemon.log. |
| clode | 300 s | killed at 300.1 s, output only "Starting background service…". No daemon.log; clode's stderr empty. |

- Root cause, from the process table. Every process has the baude as its exe (Blink execs in-process). In the clode
  runs the chain is respawn -> a process mapping /usr/bin/dash (the shim) -> one mapping the host's node (clode: 9 s
  of CPU by 60 s, then idle) -> one mapping the cached claude. That last one, the daemon, is in state R; in the 300 s
  run (clode300.txt) it used 0:02 of CPU by 15 s, 0:47 by 60 s and 4:55 by 300 s. In the 200 s run (rawclode.txt, the
  15 s snapshot and again 5 s after the exit) it has the baude file mapped 187 times; respawn, the shim and clode each
  have it mapped twice (the host image). The extra mappings are the outer Blink loading the guest's own
  ELF, i.e. the guest is the baude, which is Blink: **the daemon runs as Blink under Blink.**
- Why only on x86-64 Linux: Blink's execve emulates any file its loader accepts, and loader.c IsSupportedExecutable
  turns away only non-AMD64, 32-bit, FreeBSD, OpenBSD and Haiku ELF. On an x86-64 Linux host every host program is
  an AMD64 Linux ELF, so the shim's dash, clode's node and then the baude that clode's wrapper mode spawns are all
  emulated. On arm64 they are not AMD64, so Blink hands them to the kernel (the `can't emulate` lines above) and
  the baude runs natively.
- The raw wrapper works on x64 because the shim execs the cached claude, and one Blink runs it: one level.
- Node under Blink is slow but not the failure (extra.txt, two runs each): `blink -m node -e 0` took 1.72 and 1.83 s
  (natively 0.04 s), `blink -m node scripts/stage0.mjs --version` 2.72 and 2.90 s (natively 0.05 and 0.06 s).
- RULING: linux-x64 baude is not a production route. Upstream builds for linux-x64 and runs natively there, and
  routeMachineCode sends linux-x64 to 'upstream' (test/runtimes/blink/machine-code-policy.test.cjs); baude reaches it only through
  CLODE_FORCE_ROUTE=baude, a test hook. Even with self-spawn fixed, every program Claude runs there (its shell, git,
  clode's node) would run emulated. A fix was possible (clode's wrapper, when itself running under Blink, could run
  the cached claude rather than the baude, giving one level as the raw wrapper does) but is not built, because no
  production host needs it. The refusal, the man page and `clode run --help` say this.
- Not measured: x86-64 hosts that ARE production baude routes. OpenBSD ELF is turned away by the check above, so
  OpenBSD host programs should run natively, as on arm64 (Task 3 measured the refusal of a sample of OpenBSD 7.9 and
  8.0 ELF, in the section "Other OSes' amd64 programs under a guest's exec"; that they then run natively is UNVERIFIED). Task 3 measured the opposite
  for FreeBSD: its 150 static ET_EXEC programs (/rescue/* and others) passed that check and were emulated, so 0022 has a
  FreeBSD row for them (same section); NetBSD amd64 and other x86-64 hosts whose ELF the
  check accepts would have Blink try to emulate the host's own programs as Linux ones, a bigger problem than
  self-spawn. That part was code reading only, UNVERIFIED. (NetBSD amd64 since measured, with patch 0022 making its host
  programs run natively: see the next section.)

### Self-spawn through clode on NetBSD 11.1 amd64 (plan 2d Task 5)

MEASURED 2026-12-21 on a temporary Fusion VM (t2d5: 4 vCPU, 6 GiB, node v26.12.1, PaX MPROTECT on, global; local
FFS), tree e295c179, Blink 0001-0023 built there by scripts/build-blink.sh (rc 0, 23 applying). Script and harness:
baude-arm64-drop/netbsd/t2d5/t2d5.sh and selfspawn.cjs (plan 2c's, plus: the shims log `uname -sm` and
`readlink /proc/$$/exe`, and on NetBSD each process's exe is read from procfs). `respawn --all`, fresh HOME with an
empty `~/.claude` created first (PRECLAUDE=1; no credentials copied or read), 120 s kill. Two runs; raw output in
report-t2d5-nb-amd64.txt.

| mode | run 1 | run 2 |
|---|---|---|
| raw | rc 1 in 11.2 s | rc 1 in 10.4 s |
| clode | rc 0 in 19.5 s, daemon up | rc 0 in 15.9 s, daemon up |

- raw: "launcher `<d>/wrap.sh` ran but Claude Code never started — exec: Cannot execute ELF binary
  `<d>/cache/.../claude`", the same words as NetBSD 11 arm64 (ENOEXEC). wrap.log: `NetBSD amd64`, `shell exe /bin/sh`,
  and blink.log has `/bin/sh: can't emulate: ELF is NetBSD executable`: patch 0022 sent the wrapper's shell to the
  host, which then cannot exec the Linux payload. modstat listed no compat_linux module before or after, so the kernel
  did not load one for it.
- clode: "Starting background service…", "no running sessions to restart"; `daemon status` rc 0, `version:
  2.1.353`, `launcher: .../scripts/stage0.mjs`, `control.sock: reachable`; daemon.log "daemon start ...
  version=2.1.353", "auth: no token found", "workers=0", "binary identity unresolvable at <d>/cache/.../claude;
  upgrade polling disabled" (as on NetBSD 11 arm64, plan 2b), "control socket bound". clode's stderr was empty.
- The process chain at 15 s in run 2 (`ps -axww` plus `/proc/<pid>/exe`): `<baude> respawn --all` (exe the baude)
  -> `/bin/sh <d>/wrap.sh ...` (exe /bin/sh) -> `node .../scripts/stage0.mjs <d>/cache/.../claude daemon run ...`
  (exe /usr/pkg/bin/node) -> `<baude> daemon run ...` (exe the baude). So the shim and clode ran natively and the
  daemon is one Blink running the cached claude, as on both arm64 hosts; not Blink under Blink, as on linux-x64.
- The respawning claude under Blink took 10.4 s of CPU by 15 s, and the run took 15.9-19.5 s against 7.9-9.1 s on
  the arm64 hosts. Where the extra time goes is not measured; plan 2d Task 6 found a plain `claude -p` 2.9x slower
  there than on NetBSD arm64 (see "Plan 2d re-gate"), so it is not peculiar to self-spawn.
- blink.log in the daemon has `unsupported prctl op 0xf` (PR_SET_NAME) once per thread, as on arm64.
- Only an idle daemon was measured, as on arm64; a session the daemon launches is UNVERIFIED. The `daemon status`
  warning about `stage0.mjs` vs `<d>/wrap.sh` appears here too, for the reason given above (the test's shim).
- Teardown: each run removed its own temp dir and the `/tmp/cc-daemon-1000/<hash>` dir its `daemon status` named;
  t2d5.sh removed the downloaded claude and the blobulated baude; no process of the run left, none in state T, no
  core, 0 panic lines in dmesg; the VM was deleted (`vmrun list`: container-tools only).

### Self-spawn through clode on OpenBSD 8.0 amd64 (plan 2e Task 5)

MEASURED 2026-12-22 on a temporary Fusion VM (t2e5: OpenBSD 8.0 GENERIC.MP#84, 4 vCPU, 6 GiB, node v24.24.0; local
FFS), tree 64659d8a, Blink 0001-0028 built there by scripts/build-blink.sh (rc 0 in 45 s, 28 applying). Script and
harness: baude-arm64-drop/openbsd/t2e5/t2e5.sh and selfspawn.cjs (plan 2d's, except: no /proc here, so the shims log
the shell's kernel name, `ps -o comm=`, and so does the process list). `respawn --all`, fresh HOME with an empty
`~/.claude` created first (no credentials copied or read), 120 s kill. Two runs; raw output in report-t2e5-ob-amd64.txt.
The tree's routeMachineCode, asked with node's own process.platform/arch there (`openbsd-x64`), gives baude,
linux-x64-musl, and baudeRefusal refuses without CLODE_FORCE_ROUTE=baude.

| mode | run 1 | run 2 |
|---|---|---|
| raw | rc 1 in 14.5 s | rc 1 in 13.9 s |
| clode | rc 0 in 22.9 s, daemon up | rc 0 in 22.4 s, daemon up |

- raw: "launcher `<d>/wrap.sh` ran but Claude Code never started — `<d>/cache/.../claude[1]: syntax error: NUL byte
  unexpected`". The wrapper's shell ran natively (wrap.log: `OpenBSD amd64`, `shell comm sh`; blink.log: `/bin/sh:
  can't emulate: ELF is OpenBSD executable`, patch 0022), could not exec the Linux payload, and then read it as a
  shell script. Other words than NetBSD's ENOEXEC message, the same outcome.
- clode: "Starting background service…", "no running sessions to restart"; `daemon status` rc 0, `version: 2.1.353`,
  `launcher: .../scripts/stage0.mjs`, `control.sock: reachable`; clode's stderr empty. daemon.log (525 bytes, whole):
  "daemon start ... version=2.1.353", "own process start-time probe failed twice — writing a procStart-less lock;
  kill paths will refuse to signal this daemon", "auth: no token found", "workers=0", "control socket bound". The
  start-time line is new against NetBSD amd64 (whose daemon.status.json had a supervisorProcStart, and whose
  daemon.log had "binary identity unresolvable" instead, absent here). That there is no /proc on OpenBSD for
  upstream to read its start time from is the likely reason (UNVERIFIED). What it costs is the next bullet.
- A daemon already up, then `daemon stop` (fix round 1, measured on two fresh VMs, t2e5r OpenBSD 8.0 amd64 and
  t2e5rnb NetBSD 11.1 amd64 as the control, from the same tree, Blink 0001-0028; daemon.cjs and daemon-any.cjs in
  t2e5/fr1, raw output fr1-ob-report.txt, any-ob-report.txt and the -nb- pair):
  - A second `respawn --all` with the daemon up: rc 0, "no running sessions to restart", the same daemon pid
    still running and no new one (OpenBSD 8.8 s and 7.9 s, NetBSD 7.4 s and 6.4 s). It is reused, not replaced.
  - Plain `daemon stop`: rc 1 on both hosts and the daemon kept running, as upstream will not stop a transient
    (on-demand) daemon without `--any`. The words differ: NetBSD "a daemon is running (pid=..., origin=transient).
    Run `claude daemon stop --any`", OpenBSD "pid=... is holding the daemon lock and could not be verified as the
    daemon. Run `claude daemon stop --any`", the procStart-less lock showing.
  - `daemon stop --any`: rc 0 "stopped" on both hosts. daemon.log: "shutdown requested via control socket",
    "shutting down (cause=shutdown_op ...)"; no daemon process afterwards, `daemon status` rc 1 "not running", and a
    second `--any` rc 0 "no daemon running". It asks the daemon over its control socket, so the refusal to signal did
    not get in the way there. A daemon whose control socket does not answer, the path that would need a signal, is
    not measured.
  - In the plain-stop run the OpenBSD daemon then idle-exited 50 s after starting ("idle 50s with no clients —
    exiting"), so the second plain `daemon stop` said "no daemon running", rc 0; NetBSD's second plain stop came
    before its idle exit and refused again. A third `respawn --all` then started a new daemon on both (OpenBSD
    17.4 s and 15.1 s, NetBSD 15.5 s and 13.6 s).
  - Nothing for clode to fix here: clode passes these commands through, and both hosts behave alike apart from the
    words.
- The process chain at 15 s (`ps -axww`, `ps -o comm=`), both runs: `<baude> respawn --all` (comm 2.1.353) ->
  `/bin/sh <d>/wrap.sh ...` (comm sh) -> `node .../scripts/stage0.mjs <d>/cache/.../claude daemon run ...` (comm
  node) -> `<baude> daemon run ...` (comm 2.1.353). The shim and clode ran natively and the daemon is one Blink
  running the cached claude, as on NetBSD amd64 and both arm64 hosts.
- 22.4-22.9 s against NetBSD amd64's 15.9-19.5 s on the same Mac; where the time goes is not measured.
- blink.log in the daemon has `unsupported prctl op 0xf` once per thread, `unsupported msg flags 0x80` and `socket
  level 6 optname 4 not supported yet`, lines plan 2e Task 4c lists for `claude -p` too.
- Only an idle daemon was measured; a session the daemon launches is UNVERIFIED.
- The harness, not clode: node's `fs.rmSync(dir, { recursive: true })` failed with ENOTEMPTY on the daemon's
  `/tmp/cc-daemon-1000/<hash>` dir, which held only `control.sock`, so selfspawn.cjs stopped before its last cleanup
  (both clode runs, after every measurement above); `rm -rf` removed both dirs, and t2e5.sh removed the temp tree.

**Which running baudes the prune sees (clode-launch.cjs runningProcs).** Off Linux the prune asked only `ps`, matching
a command line against the baude's path. Blink patch 0005 now runs a baude by bare name on PATH, by ./relative path
and through a symlink, whose command lines are not that path. probe.cjs ran `-p hello` five ways and asked
runningProcs every 2 s, with the tree at 64659d8a (before) and with this task's change (after). The final change was
measured on a fresh OpenBSD 8.0 VM, t2e5f (script t2e5f.sh; Blink 0001-0028 rebuilt there, rc 0 in 41 s); an
intermediate version gave the same table on t2e5 (t2e5c.sh), the first one did not (t2e5b.sh, below):

| started as | ps command line | seen before | seen after |
|---|---|---|---|
| `clode run -p hello` (CLODE_FORCE_ROUTE=baude; clode blobulated the baude) | `<d>/data/clode/baude/2.1.353 -p hello` | yes | yes |
| absolute path | the same | yes | yes |
| bare name, its dir first on PATH | `2.1.353 -p hello` | no | yes |
| `./2.1.353` from its dir | `./2.1.353 -p hello` | no | yes |
| a symlink in another dir | `<d>/lbin/claude-link -p hello (2.1.353)` | no | yes |

- Every run printed "Not logged in" (rc 1, 29 s; clode's 42 s includes blobulating). The daemon above, launched by
  clode's wrapper mode, was seen before the change too. So clode's own launches were never missed; a baude started by
  hand another way was, and a clode launch's prune could then have removed it and its unpacked payload.
- The change, on OpenBSD: plain `fstat`'s `text` rows (the inode of the file each process runs) count too. There
  `fstat <baude>` showed the running baude's text row, its inode the one `ls -i` gives, but `fstat -u USER` lists
  no text rows: the first version used it, and the real-host test caught that (t2e5b).
- Fix round 1, every host where `/proc/<pid>/exe` opens (Linux; NetBSD with procfs mounted, as the VMs here have it):
  the prune reads each process's `/proc/<pid>/exe` and counts a file as running when its dev and inode match one.
  The inode, not the link text: on NetBSD 11.1 that readlink gives an unnormalized path (`/home/schmonz/fp/./2.1.340`
  for a `./2.1.340` launch). NetBSD has no fstat text rows to use instead: `fstat`, `fstat -u` and `fstat -p` list
  none there, and node v26.12.1 aborted (SIGABRT, core) on `spawnSync('/usr/bin/fstat')` with its output on a pipe,
  where `/bin/echo` ran fine and `fstat > file` through a shell did too (nb-fstat-abort.txt; the cause is not
  measured). So fstat is asked on OpenBSD only.
- Each view must see this process, or the prune stops (fails closed), as the ps scan already did: a /proc scan that
  did not read this pid throws "the /proc scan did not see this process (not even itself)", and an fstat that
  succeeds with no text row for this pid throws "fstat listed no text row for this process ... (not even itself)".
- Still ps only, so a by-hand relative launch is still unseen: NetBSD without procfs, FreeBSD (its fstat and procfs
  are UNVERIFIED), and macOS (no /proc, no fstat).
- A running baude whose file is deleted or moved by hand (final-review fixes): the prune keeps the `<sha256>/` it runs
  from by reading the trailer through `/proc/<pid>/exe` of every process, whatever the link text says (it used to key
  on Linux's " (deleted)" suffix, so a baude moved out of the baude dir lost its payload: the new real-/proc test
  failed before the change and passes after). Covered on Linux only. MEASURED on NetBSD 11.1 amd64 with procfs
  (`baude-arm64-drop/openbsd/report-tfix-nb-deleted-exe.txt`): the link of a deleted or moved executable keeps the old
  path and no longer opens (ENOENT), so there the payload is not known and can be pruned under the running session;
  OpenBSD (fstat gives an inode, nothing opens a file by inode) and the ps hosts are not covered either. Cost on
  Linux, measured in `baude-dev` with 613 processes (300 of them sleeps of this uid), 20 scans each: median 11.4-12.7
  ms before, 20.8-22.0 ms after.
- NetBSD 11.1 amd64 (fix round 1, t2e5rnb), probe.cjs's bare-name row: runningProcs saw the running baude at every
  2 s sample after the change, at none before. Its other rows had no sample: probe.cjs finds the baude by `ps -o
  comm=` equal to the version, which matched only there on NetBSD (why is not measured). The test below covers
  ./name, bare name and symlink there.
- Found on the way, NetBSD: clode ran `ps -axww -o pid=,command=`, which NetBSD 11.1 reads as one column, pid, headed
  `,command=`. With no command lines every scan failed ("ps listed no processes (not even itself)"), so on NetBSD
  every prune that had something to judge stopped, removing nothing, with that message. The existing real-ps test
  failed there at 64659d8a (nb-head-clode-launch.log). Now `-o pid= -o command=`, which NetBSD, OpenBSD 8.0, macOS
  13 and the Linux container all print as `<pid> <command line>`.
- Tests (test/launcher/clode-launch.test.cjs): injected fstat rows; the other platforms not asking fstat; a failing fstat
  failing the prune closed; and on OpenBSD the real ps and fstat seeing a copy of sleep started as ./name and by bare
  name. On OpenBSD they were RED with 64659d8a's libexec and GREEN with the change; the whole file passes on NetBSD
  11.1 amd64 (31 pass, 5 skipped), where it failed 1 at 64659d8a.
- Fix round 1 tests: an fstat with no text row for this process failing the prune closed; a /proc scan that skips
  this process failing it closed (where /proc/<pid>/exe opens); and, with the real scan, an old blobulated baude
  started as `./2.1.340`, as `2.1.340` on PATH and through a symlink keeping its file and its unpacked payload
  through a prune, then both removed once it exits (run where /proc/<pid>/exe opens or on OpenBSD, skipped
  elsewhere as a known gap). With e5eb153b's libexec against with the fix: NetBSD 11.1 amd64 3 fail then 0 (39
  tests, 34 pass, 5 skipped), the ./name prune test among them; OpenBSD 8.0 amd64 1 fail then 0 (34 pass, 5
  skipped); linux-x64 2 fail then 0 (38 pass, 1 skipped).
- Under the SHIPPED clode (fix wave W2, tjs, built from 240aaf0b on each VM as above, node not on PATH;
  `tw2/{ob,nb}-amd64/*/report-prune.txt`, script `tw2/tw2.sh prune`): baude-inputs held 2.1.353 (fetched by `clode
  update`) and three copies of /bin/sleep as 2.1.300, 2.1.301 and 2.1.302; 2.1.300 ran, started as `./2.1.300 600`
  from its dir, so ps alone could not see it; the unpack cache held an orphan `<sha256>/` no baude names. Then
  `clode run -p hello` ("Not logged in", rc 1). On OpenBSD 8.0 amd64 (the fstat view: ktrace shows /bin/ps and
  /usr/bin/fstat exec'd, and fstat's text row for 2.1.300 holds the inode `ls -i` gives) and on NetBSD 11.1 amd64 with
  procfs (the /proc view: ktrace shows /proc/<pid>/exe looked up for the processes, 2.1.300's link text
  `<S>/data/clode/baude-inputs/./2.1.300`, matched by dev and inode; spawns there are not execve calls, so whether a
  ps ran is not read from that trace), 2.1.301 and the orphan were removed and 2.1.300 (running), 2.1.302 and 2.1.353
  (the newest two) kept. With 2.1.300 stopped, a second run removed it.
- Fix wave W2: ps is run as /bin/ps, as fstat is /usr/bin/fstat (both the base system's, where every measured host
  keeps them); fstat's text rows are read from the right, so a mount point with a space is no longer missed (plain
  `fstat` on OpenBSD 8.0 lists USER, cut to 8, CMD, not cut, PID, FD, MOUNT, INUM, MODE, R/W, SZ, no NAME; a process
  on a mount_mfs at "/mnt/a b" was listed with that mount point, `tw2/ob-fstat-layout.txt`); and a trailer read that
  fails after its open in the /proc scan (EIO) still stops the prune, now naming the pid and the file.

## Performance: host syscall churn, and patch 0009's slow test runs (plan 2c Task 7)

Measured 2026-12-21. linux-x64 in baude-dev; NetBSD 11.0_RC2 arm64 (4 vCPUs, node v24.18.0) and Ubuntu 24 arm64
(1 vCPU, node v26.15.0) were relayed: t2c7b (report-t2c7b-NetBSD.txt) and t2c7a (report-t2c7a-Linux.txt). The
scripts and tools are in the netbsd/t2c7a and netbsd/t2c7b evidence dirs:
- ab7.cjs: interleaved A/B.
- run7.cjs: single runs, under ktrace or a counting build.
- an7.cjs: attributes each host call to the guest call before it.
- count4.diff: t2c4d's count3.diff plus records of the guest's mmap, munmap and mprotect calls.
- jitretire-t.c: patch 0009's guest plus phase timings.

Every `claude -p hello` ran in a fresh HOME with no login. The upstream bytes were deleted after each relay.

### Which guest calls make the one-page munmap/mprotect churn

The counting build ran one `claude -p hello` on linux-x64 under `blink -m`. That is the same mug-page code NetBSD
always uses, since NetBSD has no linear memory. Host calls by Blink site, attributed to the guest call that made them:

| host site | guest cause | one-page calls (0001-0020) |
|---|---|---|
| munmap, FreePage() via RemoveVirtual() | whole-address-space free at exit (FreeHostPages) | 116516 |
| (same) | whole-address-space free at the child's exec (blink.c Exec) | 118090 |
| (same) | the exec'd child's own exit | 74164 |
| (same) | one MAP_FIXED file mmap over a 160 MiB file mapping | 40616 |
| mprotect, ProtectVirtual() | 6 guest mprotect(PROT_READ), 160 MiB of file mappings | 41005 |
| mprotect, jit.c CommitJit_() | the JIT sealing each full page rx (NetBSD only: PaX MPROTECT, patch 0014) | ~144k on NetBSD; 0 on Linux (rwx JIT memory) |

The guest's own munmap and mprotect calls are few (12 munmaps, 29 mprotects in the main process). Blink turned each
page of them into one host call. Patch 0021 now makes one host call per run of adjacent host pages, and does a run
again page by page if its call fails, so a failure is as narrow as before; its header has the design and
evidence. It keeps 0018's rule for writable private pages on NetBSD: one mprotect each, then KeepMugApart().

### Before and after 0021

| host | measure | 0001-0020 | 0001-0021 |
|---|---|---|---|
| NetBSD | syscalls in one ktrace'd run | 581402 (munmap 353966, mprotect 197064) | 168079 (munmap 962, mprotect 143883) |
| NetBSD | estimated host map entries at the peak (t4sim2) | ~49.6k (t2c4d) | 8707, 7849 of them the JIT's |
| NetBSD | `claude -p hello`, interleaved, N=12 each, median (min-max) | 9.24 s (8.8-10.4) | 8.85 s (8.5-9.8) |
| linux-x64 | the same, N=10 each | 18.29 s (17.7-20.3) | 17.66 s (17.2-18.2) |
| all three | mugrun churn 64: host munmap / mprotect | ~16570 / ~16400-16491 | 188-192 / 48-139 |

0021 wins most rounds: on NetBSD 8 of 12 rounds faster, 1 tie, 3 slower; on linux-x64 9 of 10 faster, 1 tie. The
saving is about 0.4-0.6 s per run, inside each build's spread, so it is a small gain, not a new speed class.

Correctness after 0021:
- mugrun.c (file and shared mappings through mprotect, MAP_FIXED, munmap and fork) is ok on all three hosts, under
  0001-0020 and 0001-0021.
- Four test files ran with 0021 on all three hosts: blink-build (including the quarter-JIT tests), baude-unpack,
  baude-guest and baude-soak. 0 failed. 0018's dnfork, dnmany, dntrunc, dnstop and dnsplit tests are among them, on
  NetBSD.

### Not reduced: the JIT's page seals on NetBSD

With 0021 the remaining churn is the JIT's: about 144k one-page mprotect(rx) calls, 86% of NetBSD's syscalls, and
about 7.8k of its 8.7k estimated map entries. Each call seals one full page of JIT code rx under PaX MPROTECT (patch
0014), and that seal is what makes the paths staged in the page go live. A run of adjacent seals could be one call
(an7.cjs: 144142 calls would be about 9.4k) only by holding back full pages, which delays code going live. Its effect
on wall time is unmeasured, and it would change when JIT code starts running, so it is not done here.

Removing the seals altogether would need a double-mapped JIT: a writable view and an executable view of the same
memory (NetBSD's mremap(MAP_REMAPDUP)). Blink's JIT writes and runs code at one address, so this is a design change
to its addressing. It is noted as a candidate, not built, and there is no evidence yet that it would pay.

### Patch 0009's test sometimes taking 8-12 s on NetBSD

jitretire-t.c is jitretire.c (0009's guest) with timings on stderr. It reports four things:
- setup: writing 8 MiB of guest code.
- main: running it 4 times while a spinner thread counts n.
- the spinner's n, and its rate per ms.
- recompute: the spinner replaying its n iterations in a second loop, and that rate.

Results:
- **NetBSD, 8 runs as the test runs (b21 -m):** setup 2.33-2.77 s, main 1.01-1.19 s, recompute 394-492 ms at about
  172k iterations/ms. One run's recompute took 1974 ms at 38.7k/ms, 4.5 times slower, which made that run about 6 s
  against 3-5 s.
- **NetBSD with -Z (3 runs):** 10-13 paths were still staged at exit (jit_hooks_staged), against about 32.9k
  installed.
- **NetBSD, the test itself in the same relay:** 3789 ms.
- **Ubuntu arm64 (4 runs):** recompute 386-440 ms, no outlier.
- **linux-x64:** recompute 429-762 ms, no outlier.

On a host without rwx JIT memory, a path goes live only when the page holding it is sealed full (CommitJit_()).
Blink never calls FlushJit(). So a loop compiled late, like the recompute loop with little code compiled after it,
can wait in the interpreter until something fills its page. That matches the one slow recompute and the paths left
staged at exit. It does not prove they are the cause: which path was staged in the slow run was not recorded, so
the cause is UNVERIFIED. The 8-12 s totals seen before did not recur in 12 timed runs (11 here plus the test). One
outlier added about 1.5 s. The test passed every time, as before. No change made. (Plan 2d Task 4: the same
mechanism kept bench interpreted on NetBSD amd64, and patch 0023 now calls FlushJit() for hot staged paths; whether
it removes this outlier on arm64 is UNVERIFIED.)

### The arm64 15 s -> 9 s question

The A/B ran on the same Ubuntu 24 arm64 VM as plan 2a and 2b (relay t2c7a2, report-t2c7a2-Linux.txt): nproc 1, node
v26.15.0, Claude Code 2.1.353. ab7b.cjs interleaved four builds, N=10 each, all four in every round, order
alternating. One baude file existed at a time (re-blobulated, untimed, before each run). One claude cache was shared
by every build after an untimed warm-up; baude keys that cache on loader + claude, which is the same for every build,
and the run saw 1 payload sha and 1 cache dir. Every run was ok:

| build | median | min | max |
|---|---|---|---|
| 0001-0012 (plan 2a's gate build) | 9.86 s | 8.8 | 10.6 |
| 0001-0019 (plan 2b's re-soak build) | 9.19 s | 8.7 | 10.3 |
| 0001-0020 | 9.04 s | 8.7 | 10.2 |
| 0001-0021 | 8.58 s | 8.2 | 9.6 |

So plan 2a's 15 s median does not reproduce with plan 2a's own Blink: most of the 15 s -> 9 s drop is not Blink's.
Blink's part, by round (each round runs all four builds back to back):
- 0001-0021 against 0001-0012: about 1.3 s in the medians; 0001-0021 is faster in 9 of 10 rounds (slower in round 6).
- 0021 alone (0001-0021 against 0001-0020): about 0.5 s; faster in 8 of 10 rounds, 1 tie (round 8), 1 slower (round
  2), the same direction as on NetBSD.
- 0013-0019 (0001-0019 against 0001-0012): about 0.7 s in the medians, but 0001-0019 is faster in only 6 of 10 rounds,
  and the two ranges overlap (8.7-10.3 s against 8.8-10.6 s). At N=10 that share is inside the spread, so it is
  UNVERIFIED (not bisected).

What the record says about the rest:
- The vCPU count was 1 for plan 2a's gate (recorded above) and is 1 now. The 9 s re-soak's count was not recorded
  (same VM).
- Node was v26.15.0 in both soaks and now.
- The upstream pin was 2.1.353 in both: UPSTREAM_PIN_BAUDE is unchanged since e152c7d5, before either.
- Both soaks shared one cache across their runs, through the same test.
- Timing: whole seconds from `date +%s` in both (scripts/probe/baude-soak.sh before Task 5).
- The harness changed between the two soaks, in bc0de66d: no more `set -m`, and a hung command's tree is killed
  through ps alone. That touches only the timeout and kill path, not how a run is timed.

Nothing recorded explains plan 2a's slower runs: min 10, max 41, mean 16.97. The VM's or the M1 host's load during
that soak was not recorded, so the cause of the rest of the drop is UNVERIFIED.

## templates-drift round-trip failure (plan 2b, resolved in plan 2c)

The "round trip: a stamped manifest satisfies templates-drift" test in
test/build/build-templates-manifest.test.cjs failed in the baude-dev container, never
on the Mac. Measured: in the container (rsync'd tree, no `origin` remote),
`node --test test/build/build-templates-manifest.test.cjs` failed that one test with
"cannot determine the GitHub repo (no GITHUB_REPOSITORY, no github origin
remote)". Cause: `check()` in scripts/release/templates-drift.mjs resolved the repo slug
eagerly, though a local `--manifest` with a stamped recipe fetches nothing. Fixed
by resolving it lazily (a report label only on that path); regression test in
test/build/templates-drift.test.cjs. After the fix both files pass (31/31) on the Mac
and in the container.

## Lifted code, plan 1 (2026-12-29)

**Translated release is blocked.** Keep the PIE baude build. The plan 1
translated-library run is a measurement, not a release candidate: its direct
memory can collide with Blink's own host address space. The ordinary build
without a library remains the gate target. Translation needs a collision-safe
memory path before release; a startup mapping probe cannot prove that later
mappings will fit.

On pet's linux-x64 container, `pet-lib-soak.sh` ran
`scripts/probe/baude-soak.sh -n 100 -t 90 -e 1 -m 'Not logged in'` with the translated
library. Its `run.AvS9x9/soak.out` says `N=100 ok=99 crash=1 hang=0 wrong=0`;
row 53 of `soak.tsv` is `crash 250`, and `logs/53.log` records an `mmap()`
crisis: the requested guest fixed mapping overlapped Blink's image or system
memory. `file` and `readelf -h` identified this baude as ELF DYN PIE. A
scratch ET_EXEC build linked at `0x23000000` passed 100/100 with the library
accepted (`low-image-soak/run.NI6XKh`), but gives up PIE address
randomization and does not establish that other host mappings cannot collide.
It is not shipped. Evidence lives under pet `~/lift-green/plan1/`; the source
script is `baude-arm64-drop/remill-spike/step5c-netbsd-lifted/round2/src/plan1/pet-lib-soak.sh`.

The ordinary no-library gate at `d7ed6a35` uses `lift1-gate/relay` and the
host scripts `sig-*.sh`: four Blink builds, Node test files, direct fixture
checks for skipped host cases, 100 `claude -p hello` runs, five session guard
runs, and checks for leftover processes and scratch. Its NetBSD 11.1 amd64
report is `baude-arm64-drop/lift1-gate/report-lift1-nb-amd64.txt` (cksum
`3856000529 27660`, Mac and VM matched). This host cannot place the direct
guest map reliably, so plain Blink chooses page tables; the report contains
one `memory: page table (not possible on this host)` line. The 14 translation
subtests requiring direct memory skipped, while loader refusal and recording
checks ran.

| host | test pass / fail / skip | fixtures | soak | session guard | leftovers |
|---|---:|---:|---:|---:|---|
| Linux x64 | 315 / 0 / 32 | 16 / 16 | 100 / 100, 8 / 11 / 13 s | 5 / 5 | none |
| NetBSD 11.1 amd64 | 312 / 0 / 34 | 24 / 24 | 100 / 100, 22 / 26 / 31 s min / median / max | 5 / 5 | none |
| NetBSD 11 arm64 | 334 / 0 / 20 | 20 / 20 | 100 / 100, 6 / 7 / 14 s | 5 / 5 | none |
| OpenBSD 8.0 amd64 | 328 / 0 / 18 | 20 / 20 | 100 / 100, 29 / 35 / 39 s | 5 / 5 | none |
| Ubuntu 24 arm64 | 336 / 0 / 35 | 16 / 16 | 100 / 100, 8 / 9 / 19 s | 5 / 5 | none |

The full suite on the same code commit, run by `mac/suite-pet.sh d7ed6a35`
through `big-job` in a fresh pet container, exited 0: 4,473 pass, 0 fail,
1,146 skipped. Its log is `baude-arm64-drop/lift1-gate/suite/suite-d7ed6a35.log`.

The NetBSD arm64 row is from the M1 relay's ordinary gate on `d7ed6a35`,
`baude-arm64-drop/lift1-gate/report-lift1-nb-arm64.txt` (cksum
`2933149113 26105`, matched on Mac and VM). It had exactly one `memory:
direct` line, `GATE-EXIT=0`, `SIG-EXIT=0`, and no scratch left after the run.

The Ubuntu arm64 row is from the shared ordinary gate report at
`baude-arm64-drop/lift1-gate/report-lift1-ubuntu-arm64.txt` (local cksum
`785172059 26766`). It has one page-table memory line, `GATE-EXIT=0`,
`SIG-EXIT=0`, and records scratch removal and 27 copied logs. On December 30
the relay ran `cksum report-lift1-ubuntu-arm64.txt` on the Mac and VM.
Both returned `785172059 26766`.

The OpenBSD amd64 row is from
`baude-arm64-drop/lift1-gate/report-lift1-ob-amd64.txt` (cksum
`3556968076 25145`, matched on Mac and VM with 27 logs). It chose page
tables, exited the gate with `GATE-EXIT=0` and `SIG-EXIT=0`, and left no
process or scratch. The temporary VM was removed after the verified pull.

The final-commit Linux x64 row is from
`baude-arm64-drop/lift1-gate/report-lift1-linux-x64.txt` (cksum
`3834028994 29716`, matched on Mac and pet with 27 logs). It had exactly
one `memory: direct` line and `GATE-EXIT=0`, `SIG-EXIT=0`. Its fresh test
container was removed after the verified pull.

The separate direct-memory trial on NetBSD amd64 at `6fcf71bf` failed before
its soak: `BAUDE_MEMORY=direct` exited 250 with `mmap() crisis` while its
fixed guest map could not be placed (report `report-direct-nb-amd64.txt`,
cksum `1307918973 3320`). On `d7ed6a35`, the ordinary gate also tested
an explicit direct request with a small guest. From `lift1-gate/`,
`grep 'BAUDE_MEMORY=direct' sig/{nb-amd64,ubuntu-arm64}/t-baude-unpack.log`
shows the NetBSD test skipped with `memory: page table (not possible on this host)`.
The test checks exit 0 and `hello` before skipping, so the fallback worked.
The Ubuntu test passed with direct memory. That single guest does not
establish that the full workload can run 100 times in direct memory.
Both ordinary gates reported page tables as the default. Neither host joins
the proven-direct list.

On Ubuntu arm64, the separate December 30 trial at `d7ed6a35` used
`sh src/direct-memory/run-ubuntu-arm64.sh` from the gate kit. In
`report-direct-ubuntu-arm64.txt` (`cksum` gave `2074703771 1282`),
`grep -E 'VERDICT|soak direct|seconds:|STEP8-EXIT'` shows **331 passed,
1 failed, 39 skipped** and **100/100** direct launches without a library
(5/5/6 seconds minimum/median/maximum). The trial exited 1. The test
for the default inherited `BAUDE_MEMORY=direct` and expected a page table.
The relay's saved assertion at `test/runtimes/blink/baude-unpack.test.cjs:219` showed
`memory: direct`. The ordinary gate above exercised the actual default.
The trial script reported scratch removal.

Plan scratch cleanup: after the ordinary gates,
`find ~/lift-green/plan1 -type f -name '*.so'` on pet found none. The seven
translated libraries made there (`hard`, `vec`, `litmus`, both Claude targets,
and the arm64 `hard` and `litmus`) were removed by explicit path. A search
under the shared `baude-arm64-drop` tree found no copies of those Claude or
arm64 fixture libraries. On December 30 the relay also checked
`~/scratch-baude` on the M1 VMs. Neither ordinary scratch directory
remained. The relay found no translated library there on either guest.

## Page-table experiment under PIE (2026-12-30)

At `659e0f3e` a handwritten kind 3 library handles register operations.
It returns to Blink at a guest memory instruction. The packaged launcher
can select page tables before loading the guest. The ordinary host defaults
are unchanged. **The translated release remains blocked.** This trial
doesn't exercise generated libraries or the full translated workload.

On Linux x64, `readelf -h /tmp/b3/blink` reported DYN and
`readelf -d /tmp/b3/blink` reported NOW PIE. With `BLINK_BUILT=/tmp/b3`,
`node --test test/runtimes/blink/blink-lift.test.cjs test/runtimes/blink/baude-unpack.test.cjs` passed
84 tests with zero failures or skips. See `baude-arm64-drop/table-trial-1230/final.log`.

- The guest mapped the 32 GiB interval from Plan 1 run 53 and returned
  `mapped: 1042`. A separate test chose a page from the running process's
  maps. Guest address `0x5cafe8ad0000` plus the direct offset would land
  at `0x5eafe8ad0000`, inside Blink's executable mapping. With page tables
  the guest wrote that page and returned `mapped: 1042`.
- A protected increment faulted once, retried in Blink, updated the word
  once and resumed translated execution. This also exposed a parity flag
  error in plain Blink. Patch 0064 preserves parity across signal delivery
  and return. The test compares arithmetic flags only.

For the timing check, append the trial kit's `measure.cjs` to a scratch
copy of `test/runtimes/blink/blink-lift.test.cjs` called `test/measure.cjs`. With the
same build, `node --test --test-name-pattern=^measure test/measure.cjs`
reported 100/100 successful code changes, including 50 with `-j`.
Each logged one drop and printed `loop=1042 after=42` (see `measure.log`).
Across 15 alternating pairs of 100,000 tiny calls under `-m`, median wall
time including startup was 36.17 ms plain and 113.30 ms with the library.
The library adds a marker and disables the JIT. These timings include
both effects and cannot predict Claude Code throughput.

On Ubuntu arm64 the relay built all 64 patches. `readelf -h b/blink`
showed AArch64 DYN and `readelf -d b/blink` showed NOW PIE. With this build
and the prebuilt guests, `BAUDE_MEMORY=direct node --test --test-name-pattern=default test/runtimes/blink/baude-unpack.test.cjs`
passed 1/1. The test now clears the inherited override for the child.
This targeted check leaves the original Step 8 result unchanged.

With the override unset, the same lift and unpack files passed 77 tests
with zero failures and seven skips. Six needed root or a different /proc
setup. The live PIE overlap test requires Linux x64. The fixed interval
from run 53, fault and resume, and concurrent code change all passed.
The same measurement command reported 100/100 successful retirements
including 50 with `-j`. Median time for 100,000 calls was 8.99 ms plain
and 22.86 ms with the library. The relay removed its scratch. See
`table-trial-1230/results-ubuntu-arm64.BMS89I/report.txt` (cksum
`728170700 3258`) and the three TAP logs alongside it.

## First generated page-table blocks (2026-12-30)

The user accepted native M1 translation timing to start Plan 2. Timing
inside an M1 VM is still outstanding. On the M1 Mac, `sh measure.sh` from
`table-trial-1230/timing-mac.tgz` ran the earlier Remill .8 prototype
with one worker. For hard, vec and litmus it translated 19, 90 and 38
functions respectively to two targets in 3.97, 0.45 and 1.00 seconds.
The first run used 0.31 CPU seconds. Each fixture ran once. Comparing
`grep 'result[.]' intel-time.log` with the same command on
`timing-mac-results.HKj0Ay/measure.log` showed matching checksums and sizes
for all six objects and three maps. These timings cover the prototype only.

The new [standalone tool](../tools/lift/README.md) accepts just two register
instruction forms. Blink handles every guest memory operation. On Linux
x64, running the static fixture with `prefix` and `access` natively gave
`faults=1 word=1 result=42` for each. Its SHA-256 was
`60e39e0ebe36c2e4f814a0162ca270e3198ffc60811af78bcfc296e86ae262b5`.
The map requests the instructions at 0x401a3b and 0x401a46.

On the Intel Mac the translator test in `test/runtimes/blink/lift-tool.test.cjs` passed.
It refused an unsupported target, invalid maps, a truncated guest, an
overlapping load segment and a guest load instruction. Running
`lift-tool guest map TARGET repeat.so` for each target and comparing with
`cmp library.so repeat.so` found no differences. For both libraries,
`llvm-readelf -r` listed three relative relocations and
`llvm-readelf --dyn-syms` showed only the null symbol and the 160-byte
lift_lib descriptor. The library checksums were `1869519917 2480` for
Linux x64 and `2922719589 2608` for NetBSD arm64.

On Linux x64 the generated block test passed under `-m` and `-m -j`.
The trace required prefix → access and resume → return when starting
at the prefix, and only resume → return when starting at the load.
Both paths matched native output. A changed guest with the same build ID,
a different map identity and a different translator identity each ran
plainly with no translated calls. See the tool README for the commands.

The Linux x64 run with `BLINK_BUILT=/tmp/tr1` and the linux-x64
`LIFT_BUNDLE` used `node --test test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/blink-lift.test.cjs test/runtimes/blink/baude-unpack.test.cjs test/runtimes/blink/blink-build.test.cjs`.
It passed 149 tests with zero failures and eight skips. The skips covered
translation on the build host (run separately), the core limit, a BSD-only
test and five cases requiring alternate Blink builds. The saved log is
`baude-arm64-drop/lift2a-1230/plan2a.tests` (cksum `3758890005 14491`).

On NetBSD 11 arm64, the relay applied 66/66 patches from `6be782c6`
in 10 seconds and verified the same guest SHA-256 as on Linux x64.
With the NetBSD bundle generated on the Intel Mac,
`node --test --test-reporter=tap --test-name-pattern='generated blocks run' test/runtimes/blink/lift-tool.test.cjs`
reported one pass, zero failures, zero skips in 188 ms. The relay removed
its scratch. The manifest in `lift2a-1230/results-netbsd-arm64.n3LwMk`
matched, including `report.txt` (cksum `1937890912 2037`).

This checks execution of the library on arm64. Translation inside the VM,
incremental reuse, ordering for generated memory accesses and the translated
Claude Code gates remain outstanding. Keep PIE and the release block.

## Plan 2b register template reuse on December 30, 2026

On the Intel Mac, the translator case of `node --test test/runtimes/blink/lift-tool.test.cjs`
passed for Linux x64 and NetBSD arm64 output. See the tool README for
the build and export commands. The guest SHA-256 from `shasum -a 256 guest`
was `e67297546c8a580b8357c7201f512c246f2c9c4e246ff53d221785370ab00e70`.
The second guest changed the MOV immediate from 7 to 1007 and the LEA
displacement from 35 to −128. Both cached objects were reused. The test
compared each warm library byte for byte with a fresh build.

For each target, I ran five pairs using a fresh private cache per pair.

```sh
/usr/bin/time -p lift-tool guest map "$target" cold.so --cache "$cache"
/usr/bin/time -p lift-tool rebound rebound.map "$target" warm.so --cache "$cache"
cmp warm.so rebound.so
```

| Output | Median cold seconds | Median warm seconds | Objects reused on each warm build |
| --- | ---: | ---: | ---: |
| Linux x64 | 0.23 | 0.08 | 2/2 |
| NetBSD arm64 | 0.24 | 0.08 | 2/2 |

All ten comparisons matched. Logs are under `baude-arm64-drop/lift2b-1230`
in `linux-x64.log` and `netbsd-arm64.log`. These measurements include
process startup and linking. Reuse across real Bun versions remains unmeasured
with this tool.

On Linux x64, the generated execution case of `node --test test/runtimes/blink/lift-tool.test.cjs`
with `BLINK_BUILT=/tmp/tr1` and the linux-x64 bundle reproduced native results
42 and 879 under both `-m` and `-m -j`. The `bindings` guest case returned
`pair=ffffff800000007e`. Both modes traced four completed entries for two
MOVs and two LEAs at different PCs with different constants. The host-side
test also required a changed slot to fail verification.

Before coalescing adjacent ranges, the Linux x64 run of
`node --test test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/blink-lift.test.cjs test/runtimes/blink/baude-unpack.test.cjs test/runtimes/blink/blink-build.test.cjs`
with the same Blink and the updated fixture passed 149 tests, failed zero
and skipped eight in 136 seconds. The log is `lift2b-1230/plan2b.tests`
(cksum `3647308730 14473`). After coalescing, the translator case checked
two exact ranges for the four entries and the Linux execution case again
passed in both modes.

The budget cases in `node --test test/runtimes/blink/lift-tool.test.cjs` passed for both
targets on the Intel Mac. A 1 MiB request stopped at startup. A warm-cache
run with its measured translator peak rounded up to MiB plus 32 MiB
stopped at the link check and preserved the previous complete snapshot.
The default is a provisional 2048 MiB working budget. It cannot prevent a
transient peak during one operation. On this Mac a Python child set
`resource.setrlimit(resource.RLIMIT_AS, (512 << 20, hard))` and
`mmap.mmap(-1, 1 << 30)` still succeeded.

For a separate interruption test, `python3 interrupt15.py` in the Intel
Mac scratch directory ran the translator in a child with RLIMIT_FSIZE
set to 256 bytes and core dumps disabled. SIGXFSZ stopped the child
during its first cache write. Only a temporary 256-byte record remained.
The next run reported `hits=0 built=2 pending=0`, 45,220 KiB translator
peak and 21,848 KiB linker peak. Its library matched a clean build.

### Plan 2c register coverage, 2026-12-30

On pet Linux x64, `sh test/fixtures/lift/build.sh /tmp/fx68` built the
three static guests. In that directory, running baseline.sh from the
same source directory with BLINK=/tmp/tr68b/blink (68 patches) matched
native stdout for hard (12 lines) and vec (94 lines) under both `-m`
and `-m -j`. All 38 litmus cases ran without forbidden outcomes in
each mode. Before the register extension, `lift-tool hard hard.map
linux-x64 red.so` refused the first entry with "unsupported register
instruction".

`node test/fixtures/lift/maps.cjs` on the guest files with nm -S and
objdump -dw output selected the following distinct PCs inside L_* functions.
The additional argument fx68/run1/seen read recordings made with
BLINK_LIFT_SEEN and `blink -m -j` (litmus argument 100). Supplying a
library during recording logged "lift: not used: recording instructions"
for vec. The recording counts describe plain execution only.

| guest | functions | static PCs | reached | unreached | mapped | mapped and reached | reached outside map |
|---|---:|---:|---:|---:|---:|---:|---:|
| hard | 19 | 545 | 530 | 15 | 85 | 82 | 448 |
| vec | 94 | 607 | 607 | 0 | 1 | 1 | 606 |
| litmus | 38 | 3045 | 3017 | 28 | 232 | 232 | 2785 |

The Intel Mac ran `lift-tool GUEST MAP TARGET OUTPUT --cache DIR` in
hard, vec, litmus order with one initially empty cache. The manifest
digest began 8f507347360698df. Times include linking.

| target | hard ms | vec ms | litmus ms | objects built per guest | hits per guest |
|---|---:|---:|---:|---|---|
| linux-x64 | 2819 | 393 | 7059 | 38, 1, 24 | 47, 0, 208 |
| netbsd-arm64 | 3101 | 400 | 6782 | 38, 1, 24 | 47, 0, 208 |

On Linux x64, `BLINK=/tmp/tr68b/blink node /tmp/trial2/test/fixtures/lift/generated.cjs`
passed all three guests in both page-table modes. Separate shortened
BLINK_LIFT_TRACE runs showed completed translations at 10 distinct
PCs for hard a, 1 for vec (PMULLD at 4018a9), and 6 for litmus 0 mp.
The plain recordings reached memory XADD at 402ff8 in hard and 40438b
and 4043d3 in litmus. All three remained outside the maps. The hard
output included "xadd ok" and "0 broken". Generated memory ordering
and production performance remain unverified.

With BLINK_BUILT=/tmp/tr68b and LIFT_BUNDLE=/tmp/out18/linux-x64,
`node --test test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/blink-lift.test.cjs test/runtimes/blink/baude-unpack.test.cjs test/runtimes/blink/blink-build.test.cjs`
passed 151, failed zero and skipped eight in 138 seconds (plan2c.tests
cksum 2022756823 14681). The register test checked eight completed entries
in order for each mode. The host-side translator test passed separately
for both targets with the same guest and checked cache separation and reuse.

For the next vec map, `node test/fixtures/lift/maps.cjs fx68/run1/seen`
found nine mapped and reached PCs, including all eight packed integer
min/max encodings 0F 38 38 through 0F 38 3F. Before adding those forms,
`lift-tool vec vec.map linux-x64 before-minmax.so` reported "unsupported
register instruction". The same translation with a fresh cache shared
with hard built nine objects in 651 ms on the Intel Mac for linux-x64
and 702 ms for netbsd-arm64 (manifest prefix e07c2b56378efb0c).
On pet the generated.cjs run matched all 94 native vec lines under both
page-table modes and traced all nine mapped PCs in the interpreter run.
The min/max samples use XMM9 as source and XMM1 as destination.

The Intel Mac's `cmake --build p2 -j2 --target lift-audit-test` and
`p2/lift-audit-test` first exposed an accepted constant in place of
a source load, then an accepted immediate read before the attention
check. After the fixes, two valid cases passed and seven invalid cases
were refused for the expected reasons. The translator and Linux execution
cases of `node --test test/runtimes/blink/lift-tool.test.cjs` passed separately.
A Python byte comparison of all three libraries on both targets replaced
the one occurrence of each build's SHA-256 manifest digest with the same
32 bytes. All six pairs were identical for e07c2b56378efb0c and
6fd4905a50e2432e. This checks the effect of the audit changes on output.

### Plan 2d function translation, 2026-12-30

The first `node --test test/runtimes/blink/lift-tool.test.cjs` with a functions-v1 map
failed with "expected a positive decimal integer" on the previous tool.
After adding function support, the test's 33 consecutive register moves
and truncated tail produced two entries, 33 instructions and one undecoded
tail. A 64 MiB test failed at compile admission after decoding. With the
new decoder budget check it stopped before decoding. Both targets passed
that test, the moved-function bindings, cache and restart checks, and
verification with the requested checkpoint count. The first snapshot
held both register stretches around the memory access. Its trace on Linux
x64 matched the complete library for that function.

On the Intel Mac, `lift-tool GUEST GUEST.functions TARGET OUTPUT --cache DIR`
with manifest prefix 631d4c6278f8d381 produced the following results.
Each target used hard, vec and litmus in that order. Each warm run
reported zero builds. The corresponding `--verify` and `cmp` checks
exited zero for all six libraries.

| guest | eligible / listed functions | entries / instructions translated | Linux x64 cold / warm ms | NetBSD arm64 cold / warm ms |
|---|---:|---:|---:|---:|
| hard | 18 / 19 | 80 / 92 | 1434 / 1021 | 1125 / 954 |
| vec | 9 / 94 | 9 / 9 | 841 / 632 | 791 / 688 |
| litmus | 38 / 38 | 221 / 246 | 1976 / 1697 | 2074 / 1585 |

On pet with BLINK=/tmp/tr68b/blink, `node /tmp/trial2/test/fixtures/lift/generated.cjs`
passed all three function maps with both `-m` and `-m -j`.
The short traces reached 10, 9 and 5 distinct entries respectively.
In both cases Blink disables its JIT when accepting a library (patch
0060, LiftLoad). Only ordinary Blink without a library uses its JIT
for the default run.

With BLINK_BUILT=/tmp/tr68b and LIFT_BUNDLE=/tmp/out30/linux-x64,
`node test/fixtures/lift/handoff.cjs` ran the same eight register
operations 100,000 times per invocation. The preceding trace test
confirmed eight entries with registers.so and one with group.so.
Medians in milliseconds over 15 rotating samples, including startup,
were as follows (handoff30.log cksum 2780826957 1162).

| Blink arguments | plain | eight entries | one entry |
|---|---:|---:|---:|
| -m | 33.58 | 172.68 | 150.90 |
| -m -j | 203.03 | 211.43 | 183.40 |

Another fixture was running during the measurement. Grouping reduced
elapsed time in this sample. Plain Blink with JIT was still much faster.
This small guest does not predict Claude Code prompt latency.

### Function coverage at 65,537 entries (December 30)

On NetBSD arm64 the earlier Plan 2b generated fixture passed once with
66 patches. The relay recorded one passing test and no skips in
results-netbsd-arm64.sihCux/test.tap (cksum 4166366893 294).
On Linux x64 at 9c4976ba, with BLINK_BUILT=/tmp/tr68b and
LIFT_BUNDLE=/tmp/out30/linux-x64, `node --test test/runtimes/blink/lift-tool.test.cjs
test/runtimes/blink/blink-lift.test.cjs test/runtimes/blink/baude-unpack.test.cjs test/runtimes/blink/blink-build.test.cjs`
gave 151 passes, no failures and eight skips (plan2d.tests, 438284184 14685).

With the scale.S guest, `node test/fixtures/lift/scale.cjs` first hit
`too many invalidation ranges` at 65,537 entries. Covering whole
functions reduced the 257 contiguous functions to one range. The Intel
Mac translator reported 255 hits and two builds in 2,478 ms cold and
257 hits in 2,132 ms warm. Peak translator / linker KiB were
176640 / 92384 cold and 167292 / 91996 warm. Both libraries had the
same SHA-256 and size (11,152,248 bytes). The guest repeats two
templates, so these times say little about compiling unique functions.

On pet, `BLINK=/tmp/tr68b/blink node /tmp/trial2/test/fixtures/lift/scale-run.cjs`
checked 65,537 entry and return PCs in order in each mode. Five separate
untraced runs gave median elapsed times of 20.62 ms with `-m` and
21.50 ms with `-m -j`. These include process startup, library admission
and execution. Isolated admission cost remains unmeasured.

For d27840ca the same Linux test command with /tmp/out34/linux-x64
gave 151 passes, no failures and eight skips (plan2e.tests, 1785074180 14681).

### RIP-relative address slots (December 30)

The two-function fixture first reported `eligible=0 skipped=2`. After
adding RIP-relative LEA, the generation half of `node --test test/runtimes/blink/lift-tool.test.cjs`
on the Intel Mac passed for linux-x64 and netbsd-arm64. Two locations
used one compiled object. On pet with BLINK_BUILT=/tmp/tr68b and
LIFT_BUNDLE=/tmp/out38/linux-x64 the execution half passed against
native Linux in both page-table modes. The test checks both displacement
extremes, the extended destination and the two traced entries. The
verifier refused wrong slot data, width and an extra slot.
NetBSD execution of this change remains UNVERIFIED.

### Static function sample (December 30)

On the Intel Mac, the SHA-256 of linux-x64-musl 2.1.353 matched its
release manifest. The step 6 study's `python3 -I mkfuncs.py guest /dev/null all`
reported format 6 and 322,955 AOT functions. Select zero-based rows
floor(i × 322955 / 50000) for i from 0 through 49999 among AOT rows,
plus the largest, then sort by PC. The resulting 50,001 functions
spanned 23,957,902 bytes. This is a size sample with no execution counts.

At b55b9020, `lift-tool guest sample.map linux-x64 pieces --cache objects
--batch 5 --max-new 5 --memory-mib 1536` stopped at PC 328389564, the
769,190-byte function. After whole-function fallback the same command
in fresh directories reported 44,304 eligible functions, 5,697 skipped
including one oversized, 369,975 entries, 486,683 eligible instructions
and 5,975 undecoded tails. One worker built five objects in 21,647 ms
including decoding. Peak KiB were 390784 for the translator and 22148
for the linker. The separate `--verify-prefix 5` check passed. The other
44,299 functions were pending. No upstream code ran in this measurement.

With the scale guest, `node test/fixtures/lift/limits.cjs` retained
8,388,608 eligible instructions, skipped one oversized function and
published one unit. The next case with one more eligible instruction
stopped before publication. Linux x64 execution tests and both targets'
generation tests passed with `node --test test/runtimes/blink/lift-tool.test.cjs`.

### First packaged ABI 2 workloads (December 30, Linux x64)

On pet, `BLINK_BUILT=/tmp/tr68b` and the online baudeFile helper
produced 2.1.353. Each invocation used a fresh home, page tables and
no login. With BLINK_LIFT_SEEN, `baude --version` returned 0 and
`baude -p hello` returned 1 with “Not logged in”. The LSN1 bitmap bounds
and GNU build ID matched the original executable. The step 6 study's
`relfn rt guest` ranges covered all 258,942 and 832,912 distinct PCs
respectively. The AOT list alone covered neither workload. Its last
regular expression range extended 1,154,496 bytes beyond the executable
segment. Neither map used that range. A production map maker must
validate executable bounds independently.

On the Intel Mac, select ranges containing recorded PCs and weight by
distinct PCs reached. Run `lift-tool guest MAP linux-x64 DIR --cache
objects --batch 64 --memory-mib 1536` then `--verify` on the last file.
The version run resumed after 16 initial builds. The prompt run used
the same cache. Both verified, one worker, translator 899929e0.

| Workload | Eligible / listed | Oversized | Undecoded tails | Hits / built | Elapsed ms | Peak translator / linker KiB |
|---|---:|---:|---:|---:|---:|---:|
| Version | 2869 / 2952 | 2 | 2 | 26 / 2843 | 47098 | 448444 / 69768 |
| Logged-out prompt | 8362 / 8497 | 2 | 8 | 2883 / 5479 | 117658 | 580500 / 163040 |

The prompt build logged a Remill VMOVQ decoder diagnostic about
amd64_avx. The translator leaves undecoded tails in Blink.

With 68 patches the version command printed the right result but logged
`guest identity mismatch`. The unpacker changes PT_INTERP. Patch 0069
checks that precise edit against the original payload before hashing.
`BLINK_BUILT=/tmp/tr69 node --test --test-name-pattern=packaged
test/runtimes/blink/blink-lift.test.cjs` passed both layouts, including cached runs,
alternate loader paths and changes outside the edit.

With 69 patches both commands logged library acceptance and returned
the expected statuses and output. The private test harness hashed the
guest portion of the baude payload, map and translator manifest separately.
It checked the library digest before each comparison. One fresh unpack
per mode gave these wall times, including startup.

| Workload | Plain page tables | ABI 2 page tables |
|---|---:|---:|
| Version | 2.107 s | 3.859 s |
| Logged-out prompt | 12.891 s | 52.114 s |

The broader test suite overlapped the end of the prompt run. No trace
was enabled. Library acceptance alone cannot establish execution counts.
The library disables Blink's JIT and leaves all guest memory operations
to Blink. The interactive prompt target and translated release remain open.

At 1e59b201, `BLINK_BUILT=/tmp/tr69 LIFT_BUNDLE=/tmp/out41/linux-x64
node --test test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/blink-lift.test.cjs
test/runtimes/blink/baude-unpack.test.cjs test/runtimes/blink/blink-build.test.cjs` gave 153 passes,
zero failures and eight skips (plan2h.tests, cksum 3837026786 14864).

### Keeping Blink's JIT in an experimental build

On pet the private mixed1 build kept JIT available only for ABI 2
register libraries on request. It treated flags as live during JIT path
construction with a library. It retained the existing path completion
before translated entry and continued to honor `-j`. The build was
temporary. The shipped behavior is unchanged.

With BLINK_LIFT_MIXED=1, BLINK_BUILT=/tmp/mixed1 and
LIFT_BUNDLE=/tmp/out41/linux-x64, `node --test test/runtimes/blink/lift-tool.test.cjs
test/runtimes/blink/blink-lift.test.cjs` reported 55 passes, no failures and one skip.
With the group library, tracing on and its three expected digests,
`blink -m -Z ./guest registers-bench` logged 100,000 translations,
1,080 paths and sum 429496773700000. `node test/fixtures/lift/handoff.cjs`
reported the following 15-sample medians in ms.

| Mode | Plain | Eight entries | One entry |
|---|---:|---:|---:|
| -m | 40.75 | 83.90 | 58.52 |
| -m -j | 193.50 | 203.40 | 178.86 |

After the suite finished, one comparison per command with fresh homes
and the same private libraries returned the expected output and status.
Each library run logged acceptance with no retirement message.

| Command | Plain | With JIT and library | With library alone |
|---|---:|---:|---:|
| baude --version | 2.228 s | 3.456 s | 4.171 s |
| baude -p hello (logged out) | 12.615 s | 18.638 s | 44.367 s |

Keeping the JIT helped in this sample. Neither variant beat plain
Blink. The three-second interactive prompt goal remains unverified.

### Combining recordings

On the Intel Mac, `node tools/lift/map.cjs GUEST SHA256 rt RECORDING...`
with each of the two 2.1.353 LSN1 files matched the separate study maps
byte for byte (`cmp` exit 0). Both orders of the two inputs produced
the same 197,672 bytes. The 8,524 numeric rows covered 834,882 distinct
instruction addresses. `node --test test/runtimes/blink/lift-map.test.cjs` passed five
tests including the zero-memory-size segment regression.

### Generating candidates from the pinned guest

On the Intel Mac, `node tools/lift/candidates.cjs GUEST SHA256 LIFT_RUNTIME`
produced 430,966 ranges for 2.1.353. A row comparison with the step 6
`relfn rt` and `mkfuncs.py` output found identical kinds and starts.
The scanner kept operand bytes ending in 0xcc in 72 runtime ranges.
The last regexp stopped at the executable segment boundary after 3,728
bytes. The study had included another 1,154,496 bytes beyond that boundary.

Running map.cjs again and comparing the three numeric columns showed
the same starts and weights. One end in the version map and five in
the logged-out prompt map increased by one byte each. Both orders still
produced identical combined maps with 8,524 rows and 834,882 reached PCs.
`LIFT_RUNTIME=build/lift/lift-runtime node --test test/runtimes/blink/lift-map.test.cjs`
with the helper from the private build passed all seven tests.

### Additional page-table targets

On the Intel Mac, `LIFT_TOOL=... LIFT_GUEST=... LIFT_NM=... LIFT_EXPORT=... node --test test/runtimes/blink/lift-tool.test.cjs`
first failed with unsupported target for linux-arm64. After adding the
two triples the generator test passed in 54 seconds for linux-arm64,
netbsd-x64, linux-x64 and netbsd-arm64, including wrong-machine refusal
and warm-cache comparisons. On Linux x64, `BLINK_BUILT=/tmp/tr69 LIFT_BUNDLE=... node --test test/runtimes/blink/lift-tool.test.cjs`
passed the execution test with both x64 bundles. Each invocation skipped
the other role. Native NetBSD x64 and both arm64 runs of these bundles
remain UNVERIFIED. No default memory choice changed.

The first 2j Linux x64 run of `BLINK=/tmp/tr69/blink node "$FIX/generated.cjs"`
failed on the litmus trace at 401cc6. The disassembly showed a RIP-relative
LEA ending at 401ccd and the Blink log recorded that same pair. The
fixture's expected list predated RIP-relative LEA support. Regenerating
with `node "$FIX/maps.cjs"` included three such instructions in hard and
237 in litmus. All three function input maps compared identical with
`cmp`. With the same libraries, all three guests passed in both modes.
Short traces completed 9/9 vec, 10/373 litmus and 10/82 hard entries.

### Local startup map

On pet Linux x64, `node tools/lift/record.cjs /tmp/tr69 GUEST SHA256 2.1.353 CANDIDATES`
with the pinned manifest digest and Intel Mac candidates returned 0.
The first run produced 8,518 functions covering 834,216 distinct PCs.
After requiring a populated main-process bitmap per workload the next
run produced 8,522 functions covering 834,164 distinct PCs (197,628
bytes). These were fresh recordings. The earlier 8,524 functions came
from replaying two saved recordings. Both private run directories
contained only the supplied inputs and output after return and were
then removed. The map tests passed 8/8 with LIFT_RUNTIME set.

### MOV immediate slots

The Intel Mac generator test in `node --test test/runtimes/blink/lift-tool.test.cjs`
initially reported no eligible register operations for the new two-row
map. With translator 1b884493 all four targets passed. Changing only
the destination rebuilt one function, while changing the two values
reused both and produced bytes identical to a fresh translation.
The Linux x64 execution test matched the native XOR result in both
modes. `lift-audit-test` accepted the two valid cases and refused seven
mutations. With the same translator, `node "$FIX/maps.cjs"` and the
translator both counted 109, 9 and 489 eligible instructions for hard,
vec and litmus. `BLINK=/tmp/tr69/blink node "$FIX/generated.cjs"` on
pet passed all three in both modes. Short traces completed 10/86,
9/9 and 10/374 entries respectively. ARM execution remains UNVERIFIED.

### Comparing two releases locally

On the Intel Mac, `node tools/lift/candidates.cjs` yielded 430,966 and
434,521 ranges for the manifest-checked 2.1.353 and 2.1.354 guests.
For a static sample take the first 10,000 old ranges and the first new
range with unit weights. `/usr/bin/time -l node tools/lift/carry.cjs`
with those inputs produced 9,816 rows in 9.25 s, maximum resident set
size 1,006,211,072 bytes. This sample says nothing about hot-set reuse.
`lift-tool GUEST MAP linux-x64 DIR --cache CACHE --batch 8 --max-new 8`
reported 9,812 eligible functions, four skipped, 37 undecoded tails,
eight built and 9,804 pending. Remill logged AVX decoder diagnostics.
The private checkpoint and inputs were removed. With LIFT_RUNTIME set,
`node --test test/runtimes/blink/lift-map.test.cjs` passed 10/10, including the full
65,536-row limit.

### Linux translator host

On pet Linux x64, Shipyard's `fetch_product_tar.sh` printed OK for
Remill 6.0.1-mavericks.8, llvm22 22.1.8-mavericks.5 and libcxx22
22.1.8-mavericks.52. Using the Linux commands in tools/lift/README.md
with `liftabi.h` from the 69-patch build, `file build/lift-tool` showed
an ELF 64-bit LSB PIE x86-64 executable. `ldd build/lift-tool` resolved
libLLVM.so.22.1, libc++.so.1 and libc++abi.so.1 under that temporary
prefix. `readelf -d build/lift-tool` showed absolute RUNPATH entries.
This build requires its original toolchain paths.

With LIFT_RUNTIME, LIFT_TOOL, LIFT_NM, LIFT_GUEST and LIFT_EXPORT set,
`node --test test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/lift-map.test.cjs` passed
11 tests, skipped target execution and failed none in 37.4 s. Running
`node --test test/runtimes/blink/lift-tool.test.cjs` with BLINK_BUILT and LIFT_BUNDLE
set to the Linux x64 output passed the generated execution test and
skipped generation. The updated `node --test test/runtimes/blink/lift-map.test.cjs`
with LIFT_RUNTIME passed 11/11 on both Linux and the Intel Mac.

### Linux startup map and budget recovery

On pet Linux x64, `node tools/lift/candidates.cjs` from the Linux
build produced 430,966 ranges for 2.1.353. `node tools/lift/record.cjs`
produced 8,821 functions covering 862,747 PCs (204,558 bytes).
`lift-tool guest reached.map linux-x64 ready --cache objects --batch 64 --memory-mib 1536`
reported 8,679 eligible functions, 142 skipped, two oversized and three
undecoded tails, with a VMOVQ decoder diagnostic. After 148.713 s it
stopped at the final table budget check (1,573,907 KiB estimated against
1,572,864 allowed). The last snapshot contained 8,192 functions.

`--verify-prefix 8192` succeeded. Repeating without the memory override
used the default 2,048 MiB limit and printed `hits=8679 built=0 pending=0`
in 27.059 s. The last snapshot passed `--verify`. These measurements
include concurrent checks against the earlier 64-function snapshot.

With the same Linux build, `node tools/lift/check.cjs BLINK_BUILT GUEST SHA256 2.1.353 MAP MANIFEST LIBRARY`
refused a modified map with “version translated selection mismatch”.
With the correct map and the 8,679-function snapshot, both comparisons
passed, including identical stdout and stderr and exactly one library
selection per translated invocation.

| Command | Plain table | Library with table |
|---|---:|---:|
| --version | 1.880 s | 4.852 s |
| -p hello, logged out | 12.577 s | 49.342 s |

This is one pair per command. Library selection does not measure entry
coverage. The translated release remains blocked.

### Private Linux map producer

On pet Linux x64, `node tools/lift/prepare.cjs blink-built build sample/guest SHA256 2.1.353 >sample/numeric.map`
exited 0 after recording, translating, verifying and comparing startup.
The translator reported 8,820 functions, 8,677 eligible, 143 skipped,
three undecoded tails, two oversized and a VMOVQ diagnostic. It built
8,677 with zero pending in 135.582 s. `wc -lc sample/numeric.map`
reported 8,822 lines and 204,529 bytes. Only the guest and map remained
in sample. Both were removed and `rmdir sample` succeeded.

### Checkout export

On the Intel Mac, `node scripts/stage0.mjs lift --for linux-amd64` with
the generated guest fixture and functions.map (weight 1 added to rows
without counts) exported an ELF x86-64 library. Using the same work
directory and a second output printed `hits=4 built=0 pending=0`.
`cmp` exited 0. The focused CLI, main and local tests passed 34/34.
The bundle test failed on OS X 10.9 during esbuild installation with
`dyld: Symbol not found: _clock_gettime`. Running
`node --test test/{build/build-clode-main,launcher/cli-surface,launcher/clode-main,runtimes/blink/lift-local}.test.cjs`
in the Linux x64 build container passed 38/38.

### Local selection

With the same fixture, calling `finish`, `choose` and then `finish` with
a builder that throws if called returned a matching selection and the
same bytes as the export. The test used a synthetic version label.
On Linux x64, `node --test test/{build/build-clode-main,launcher/cli-surface,launcher/clode-main,runtimes/blink/lift-local,runtimes/blink/lift-switch,launcher/clode-launcher,launcher/clode-launch}.test.cjs`
passed 143 with one skip. The four-version test checks retention of the
working and pending versions, explicit latest and disabled operation.
Copying a receipt directory to another target's key failed selection.

### Background preparation

On the Intel Mac, calling `schedule` twice with one Linux amd64 fixture
and a fresh workspace returned true then false. The worker log showed
`big-job: starting clode: translate 2.1.353` and `pending=0`. After
`choose` returned the completed copy, its bytes matched the foreground
export. A third request returned false. The same seven Linux test files
passed 144 with one skip, including a simulated pre-start scheduler exit
75 followed by a successful requeue.

### Private map delivery

On the Intel Mac, `mirror` followed by two `schedule` calls with a fresh
local stage and file URL produced one job. The copy returned by `choose`
matched the foreground export byte for byte. HTTPS tests used injected
responses. Live HTTPS delivery is UNVERIFIED. On Linux x64,
`node --test test/{build/build-clode-main,launcher/cli-surface,launcher/clode-main,runtimes/blink/lift-local,runtimes/blink/lift-switch,runtimes/blink/lift-deliver,runtimes/blink/lift-stage,runtimes/blink/lift-prepare,launcher/clode-launcher,launcher/clode-launch}.test.cjs`
passed 148 with one skip. This includes a duplicate request during the
handoff from fetching a map to compiling it.

### Checkout update guard

The same ten Linux test files passed 151 with one skip after adding
the update checks. Offline fixtures covered absent maps, changed
digests, disabled translation, a manual latest request and repair of a
sole input. Before the repair fix, `node --test --test-name-pattern='checkout baude' test/launcher/clode-launcher.test.cjs`
reported “map unavailable” on the repair case. Afterward it passed 3/3.

### Packaged checkout and first batch

On pet Linux x64 with BLINK_BUILT and LIFT_CHECKOUT_BUILD set,
`node --test test/runtimes/blink/lift-checkout.test.cjs` passed using a locally built
musl fixture with a synthetic version and AOT marker. The first pass
reported `hits=0 built=64 pending=2` and passed `--verify-prefix 64`.
The second reported `hits=64 built=2 pending=0`. Both checkout launches
printed 42 and logged the expected translated PC pair. Plain and
disabled runs logged no translated PC. With an equal-size replacement
the previous launcher printed 42 instead of 43. The checkout now
compares the combined loader and guest SHA-256 before reuse and printed
43 without a translated PC. This extra read also applies to an opted-in
workspace with translation disabled.

With the warm-cache limit test, `node --test test/runtimes/blink/lift-tool.test.cjs`
first failed with “invalid translation options”. After adding the limit
the generator passed on the Intel Mac and Linux x64 for four targets.
The separate Linux x64 execution case passed on the Mac-generated bundle.

The Linux x64 container suite at 08cc927f passed with 4,495 passing,
zero failing and 1,164 skipped (`npm test`). The forced Windows pass
covered 572 tests in 54 files.

### Private Linux x64 install

On pet, `cmake --install relocation --prefix "$PWD/install2"` followed
by `du -sh install2` gave 276M. `tar czf install2.tgz install2` and
`wc -c install2.tgz` gave 89,254,607 bytes. In a container without the
build prefix, `sh test/fixtures/lift/relocated.sh "$D" /tmp/out49/linux-x64`
resolved LLVM and both C++ libraries under the new directory, printed
`rt 1 1`, translated four eligible functions and verified the library.
`node --test test/runtimes/blink/lift-checkout.test.cjs` with this install and a
69-patch Blink passed 1/1. Removing or replacing each of ld.lld,
translator.manifest and amd64.bc separately made lift-tool refuse
translation. No output file appeared in any of those six cases.

With LIFT_RUNTIME, LIFT_NM, LIFT_TOOL and LIFT_GUEST set on pet,
`node --test test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/lift-map.test.cjs` first
failed the 64 MiB admission case at startup, requiring 156,464 KiB.
After streaming the linker hash in 64 KiB chunks it reached the expected
decode refusal. The two files passed 12, failed zero and skipped the
execution-only case. The Mac generator and separate Linux x64 execution
of its output both passed with `node --test test/runtimes/blink/lift-tool.test.cjs`.

### Private channel watcher

On the Intel Mac, `node --test test/runtimes/blink/lift-{stage,deliver,prepare}.test.cjs`
passed seven checks including a missing manifest between two synthetic
releases, scheduler refusal, recovery and shutdown. With a file-based
channel and a staged synthetic 1.0.1 map, `node tools/lift/watch.cjs
"$BIG_JOB" "$BLINK_BUILT" "$BUILD" "$STAGE" "$MIRROR" latest` ran
one job. The mirror held the map and checksum, cmp returned zero and
the watcher exited zero after TERM. No service was left running.

With a synthetic installed guest, a file-based release manifest and
an injected producer, the new local map test first failed to schedule.
After wiring the worker, `node --test test/{runtimes/blink/lift-deliver,runtimes/blink/lift-stage,runtimes/blink/lift-prepare,runtimes/blink/lift-switch,launcher/cli-surface,ci/env-verdicts}.test.cjs`
passed 29/29. Cases included a changed guest, bad checksum, malformed
map and explicit mirror precedence. A complete background recording of
a real installed guest through this option remains UNVERIFIED.

### Automatic checkout upgrade

On pet with BLINK_BUILT and LIFT_CHECKOUT_BUILD set to the 69-patch
Blink and relocated install, `node --test test/runtimes/blink/lift-checkout.test.cjs`
passed 1/1. The original synthetic replacement lacked executable mode,
so validVersions ignored it and no job log appeared. With both fixtures
executable, the first launch selected the completed 2.1.353 and printed
42. A detached worker fetched the 2.1.354 map from a private file mirror
and logged pending=0. The next launch printed 43. Both launches traced
the expected translated PC pair. The second left the job log unchanged
and no pending marker. The fixtures used synthetic version numbers.

### Receiving a private export

With the relocated Linux x64 install as LIFT_CHECKOUT_BUILD,
`node --test test/runtimes/blink/lift-checkout.test.cjs` passed in the test container.
The checkout lift command exported the 2.1.354 fixture for linux-amd64.
A second workspace with only the matching translator.manifest in its
build directory first ran without translation. After
`node tools/lift/accept.cjs VERSION GUEST LIBRARY TRANSFER_SHA256`
and removal of the transfer file, it returned 43 with the expected
translated PC pair. This used two directories on one host. Transfer
between different machines remains UNVERIFIED.

### Translated soak selection checks

The Linux container `npm test` at 001be924 reported 4,498 passes,
one failure and 1,164 skips. The guard population test counted
lift-stage.test.cjs, which reads only synthetic fixture results.
Recording that exclusion left the baseline unchanged. At e9f04d11
the suite passed 4,500 tests with zero failures and 1,164 skips.
The separate forced Windows prefilter passed 577 tests across 54 files.

On pet, with LIFT_SOAK_LIBRARY and LIFT_SOAK_EXPECTED set,
`node --test test/runtimes/blink/baude-soak.online.test.cjs` at e9f04d11 logged
one page-table choice and two acceptances in the second prompt
(`grep ' lift: ' runs/0000000002.log`, IDs 701047 and 705087).
Both named the same library. The log records Machine.tid (blink/log.c)
and Exec calls LiftLoad for both initial and subsequent images
(patch 0061). The IDs alone do not establish which child ran.

Replaying the two entries failed the old single-line assertion.
`node --test test/runtimes/blink/lift-{map,prepare}.test.cjs` passed 12 with one skip
after checking every selection for the exact path and a distinct ID.
A missing selection, retirement, refusal, wrong path, duplicate ID
or refusal joined to another log entry still fails.

### Private builder on Linux x64

In the Linux test container, `sh scripts/build/bootstrap-engine.sh` resolved
v0.20260831.1. Its shim lacked the UID needed by the private workspace
check. After `sh build.sh --only engine.compile`, the new engine and
Node produced identical exports using the same relocated tool. Keep
the ownership check. The current engine is required for this experiment.

`node scripts/build/build-clode-main.mjs --private-lift` produced a separate
bundle. Running its lift command under Node and under
`tjs run libexec/node-shim/loader.cjs` with separate work directories
reported one hit, three builds and zero pending in each. With CLODE_TJS
and CLODE_MAIN_BUNDLE pointing to that engine and bundle,
`node scripts/stage0.mjs bootstrap --out "$D/clode"` produced a
30,983,044-byte native builder. Its version and help checks passed.
`clode lift --for linux-amd64` on the five-function guest with unit
weights and the Node export both gave SHA-256
`d38a8b7a6859af32eb32911b5f6e02c4eddc4af16c26a32413a0540457fa82da`.
Repeating the native command printed `output exists` and exited nonzero.
`cmp` still passed. This measured explicit export only.

### Private standalone selection

With the Linux builder in LIFT_PRIVATE_CLODE, the relocated build in
LIFT_CHECKOUT_BUILD and the 69-patch Blink in BLINK_BUILT,
`node --test test/runtimes/blink/lift-checkout.test.cjs` initially saw direct memory
and zero trace entries from the standalone launch. With selection wired
in, it passed once, then passed again with update checks. The expanded
test took 28.07 seconds. It required a traced entry for the 64-function
prefix, the 66-function snapshot and the accepted transfer, and none
for disabled or mismatched inputs. A local file mirror supplied the
new version's map. Without it the native update stopped before download.
The checkout alone started background work in this run.

For the launch boundary, a local script used `spawn('/bin/sh', ...)`
with detached true, stdin ignored, stdout and stderr open on the same
log and child.unref(). The child wrote a marker after `sleep 3`.
Under Node the script returned within the same clock second before
the marker. Under `tjs run libexec/node-shim/loader.cjs` the marker
was present at return and elapsed whole seconds were four. Both logs
contained the expected start and finish messages.

### Library startup on the Intel Mac

On OS X 10.9 `patch -p1 -F0` rejected the first two hunks of patch
0068 in the pinned archive (cksum 4278388822 3109237). Balancing the
context let all 69 patches apply with no rejects. `cmp` against the
old patch applied by git matched, as did the new patch applied by git
(deps.c cksum 224243317 15978). The resulting C code did not change.

In a scratch build with Mavergreen clang 22, `./configure` with
CFLAGS=-O2 and `gmake -j2 o//blink/blink` produced Mach-O x86_64 PIE.
The system compiler had failed on clockid_t. For each of LiftOpen,
LiftIdentify and LiftLoad the timing build recorded GetMonotonic at
entry and the elapsed nanoseconds before normal return. `python3 admit.py`
ran `blink -m` with the generated guest (registers-bench) and scale
fixture separately, one warmup then 15 runs per library. Each run
required acceptance, no retirement, three measurements and exit 0.
Each column gives its own median in ms. The guests differ.

| Library bytes | Entries | Open and validate | Identify guest | Enable | Whole process |
|---:|---:|---:|---:|---:|---:|
| 2,512 | 1 | 0.328 | 5.895 | 0.016 | 123.496 |
| 11,152,248 | 65,537 | 14.621 | 1.480 | 0.011 | 33.386 |

With this Blink and the Linux x64 fixture, `node --test test/runtimes/blink/lift-tool.test.cjs`
passed the execution case and skipped generation. `node test/fixtures/lift/handoff.cjs`
gave medians of 31.38, 160.49 and 134.12 ms with -m for plain Blink,
eight entries and one entry. With -m -j they were 142.78, 158.54
and 137.64 ms. Grouping helped here. Ordinary JIT execution was fastest.
These times exclude map creation and translation.

### Native background preparation

Repeating the detached child measurement with
`/bin/sh -c '"$@" </dev/null &' clode-lift` and the command passed
as separate arguments returned before the marker under both runtimes
(0 and 1 elapsed whole seconds). Both logs contained start and finish.
An executable missing after the shell starts can still leave a stale
marker. The recovery procedure is in tools/lift/README.md.

With the Linux x64 standalone builder, `node --test test/runtimes/blink/lift-checkout.test.cjs`
initially failed the pending-job assertion. It passed with the separate
supervisor, and passed again in 27.93 seconds with a scheduler-ready check.
The test scheduler signaled admission and waited for the parent test to
allow translation. The launcher returned the old result before that
permission. The next native launch ran the newly translated fixture.
`node --test test/runtimes/blink/lift-switch.test.cjs test/launcher/cli-surface.test.cjs`
passed 16 tests on the Intel Mac. No public bundle changed.

### Movable Linux x64 builder

In the Linux container, `node tools/lift/install-private.cjs` with the
private executable, relocated CMake prefix and a new directory followed
by `mv` into a name containing a space yielded 306M (`du -sh`).
Through a symlink outside that directory, `clode lift --for linux-amd64`
without --build matched the explicit Node export (`cmp` exit 0).
With LIFT_ADJACENT=1 and LIFT_PRIVATE_CLODE set to the symlink,
`node --test test/runtimes/blink/lift-checkout.test.cjs` passed 1/1 in 25.59 seconds.
The fixture omitted CLODE_LIFT_BUILD on the native launches and updates
except for the separate manifest-only receiver.

After review, the same test passed again in 35.25 seconds with explicit
byte and transfer-digest comparisons for three native exports. It used
the adjacent directory, an absolute environment setting and an explicit
flag over a relative environment setting. The relative environment
setting alone fails. `node --test test/runtimes/blink/lift-local.test.cjs test/launcher/cli-surface.test.cjs`
passed 18/18 on the Intel Mac.

### Limiting repeated dispatch on the Intel Mac

In a scratch build I kept the JIT for register translations, forced
condition flags live and limited each thread to four attempts per hash
bucket. With `node test/fixtures/lift/handoff.cjs` the medians of 15
samples of 100,000 calls in table mode were 32.132 ms plain, 44.527 ms
for individual entries and 43.973 ms grouped. With BLINK_LIFT_TRACE=1,
`blink -m ./guest registers-bench` gave 32 individual or 4 grouped
events. Adding -j gave 800,000 or 100,000 respectively. All four
sums were 429496773700000. The generated execution test passed.

I discarded the changes. Even grouped dispatch was about 37% slower
than plain. The cap explains the small trace counts and can penalize
unrelated entries sharing a bucket across programs. Keeping all flags
live also limits JIT optimization. This experiment cannot separate the
costs or measure how often JIT paths would skip dispatch on their own.

### Local startup map in the installed Linux x64 worker

With LIFT_CHECKOUT_BUILD, BLINK_BUILT and LIFT_PRIVATE_CLODE set,
`node --test --test-name-pattern='local startup' test/runtimes/blink/lift-checkout.test.cjs`
first failed with `unknown command '/quaude/candidates.cjs'`. The installed
worker now calls the same three functions internally. With a synthetic
musl guest, a local manifest and an explicit translator directory, the
worker test passed in 8.53 seconds. It generated one reached range and
a complete selectable library. The test invokes the private worker
directly. Memory use with a full upstream guest in this engine remains
UNVERIFIED.

With `tjs run libexec/node-shim/loader.cjs probe.cjs`, spawnSync of
`/bin/sh -c 'echo $$'` returned pid 78129 matching stdout. With a
250 ms timeout, SIGKILL and an 8192-byte maximum, both `exec sleep 2`
and `head -c 20000 /dev/zero` returned ETIMEDOUT and a null status,
with 0 and 8192 bytes captured respectively. Both outcomes fail the
workload check. On the Intel Mac the six lift stage, map, deliver,
prepare, switch and local test files passed 27 with one skip, including
a delayed comparison failure before cleanup.

### Translating the newest installed input

On Linux x64, with LIFT_CHECKOUT_BUILD, BLINK_BUILT, LIFT_PRIVATE_CLODE
and LIFT_ADJACENT=1, `node --test test/runtimes/blink/lift-checkout.test.cjs` passed
2/2 (46.37 and 6.52 seconds). In the relocated private builder,
`clode lift` returned the completed host library for the newer guest
and the same transfer digest as the explicit export. With
`--for netbsd-arm64` it produced an AArch64 file and the expected
target-specific digest. A damaged newest receipt gave status 1 with
empty stdout and no transfer digest. Execution of this cross-built
file on NetBSD is UNVERIFIED. The Intel Mac ran the cli-surface,
lift-switch and lift-local test files with 22 passing.

### Dispatch checks with separated code ranges (0070)

On the Intel Mac, `LIFT_SPLIT_RANGES=1 LIFT_TOOL=... node scale.cjs`
produced 8,193 ranges for the same 65,537 entries as the one-range
fixture. Warm translation reused all 8,193 objects and gave identical
bytes. `BLINK=... node scale-run.cjs` traced every expected PC and
continuation in both table modes for both layouts. The first five-run
whole-process median with -m and 8,193 ranges went from 373.76 ms to
39.63 ms. A later run with the patch took 142.40 ms.

For a separate measurement I timed LiftOpen with GetMonotonic in two
scratch builds and alternated `blink -m ./scale` eleven times per build.
The fragmented median went from 564.38 to 143.38 ms. With one range
the medians were 111.90 and 161.88 ms with wide, overlapping ranges
(84–205 and 85–211 ms). These are noisy wall times. The algorithm
checks the ordering once and searches disjoint ranges in logarithmic
time per occupied entry. It retains a linear scan for unordered,
empty or overlapping ranges. The test measures library startup only
in this second comparison. It gives no upstream prompt timing.

On Linux x64, `node --test --test-name-pattern='lift: accept' test/runtimes/blink/blink-lift.test.cjs`
passed 31/31 with BLINK_BUILT set to each build. An earlier nested test
spanned distant sections and both builds logged acceptance then
`lift: dropped: code changed`. The revised nested fixture spans the
first three entries and leaves the third covered by the first range alone.

With patch 0070, BLINK_BUILT and LIFT_BUNDLE set, `node --test --test-concurrency=1 test/runtimes/blink/blink-lift.test.cjs test/runtimes/blink/lift-tool.test.cjs`
passed 62 with one generation skip. The generated execution test ran.

### Reusing earlier hints during private delivery

On Linux x64 with BLINK_BUILT and LIFT_CHECKOUT_BUILD set,
`node --test --test-name-pattern='private delivery validates' test/runtimes/blink/lift-checkout.test.cjs`
passed in 7.92 seconds. Two synthetic file releases exercised the
producer. Only the first visited the cold function. Its weight was
2 in the first map and 1 in the second. Both translations reported
two eligible functions and both verified. The private mirror held
four files, the two numeric maps and their checksums.

On the Intel Mac with LIFT_RUNTIME set, the lift-map, lift-stage,
lift-deliver and lift-prepare Node tests passed 21/21. They include
a failed final comparison, conflicting earlier maps, a changed
manifest and a wrong earlier payload. Temporary prior inputs were
absent before compilation. Live delivery across upstream releases
remains UNVERIFIED.

### Relocating the Intel Mac translator

The first CMake configure warned that LIFT_DARWIN_PREFIX was unused
and the install had no output. On the Intel Mac with LLVM 22.1.8 and
Remill .8, after the change `cmake --install` created a 314M directory
(measured by `du -sh`). After moving it to a path containing a space,
`sh test/fixtures/lift/relocated-mac.sh "$INSTALL" "$BUNDLE"` passed.
The script ran the translator via a symlink. DYLD_PRINT_LIBRARIES=1
on verification and on the separate linker --version each showed the
moved LLVM, libc++ and libc++abi files. The runtime scanner printed
`rt 1 1`. All four targets verified with four eligible functions and
five entries. Separate changes to a copy of the manifest, linker and
semantics each produced the corresponding mismatch and no output.
Execution on Apple Silicon is UNVERIFIED.

### Dispatch while recording JIT paths

On the Intel Mac two scratch versions kept the JIT for identified
libraries and preserved all flags as in the previous dispatch trial.
Both removed the per-thread cap. One allowed dispatch during path
recording, the other returned to Blink whenever IsMakingPath was true.
With BLINK_BUILT and LIFT_BUNDLE set, `node test/fixtures/lift/handoff.cjs`
reported these whole-process medians in ms over 15 alternating rounds.

| dispatch | mode | plain | individual | grouped |
| --- | --- | ---: | ---: | ---: |
| uncapped | -m | 56.055 | 117.705 | 83.557 |
| between paths | -m | 46.523 | 62.660 | 66.192 |
| uncapped | -m -j | 211.075 | 233.490 | 189.117 |
| between paths | -m -j | 169.858 | 199.282 | 182.967 |

In separate BLINK_LIFT_TRACE=1 runs of `blink -m guest registers-bench`
both gave sum 429496773700000 with each library. Uncapped advanced the
guest PC 800,000 times with individual entries and 100,000 with grouped
entries. Between paths gave zero trace events for either. Neither
experiment demonstrated a gain with the JIT on. The uncapped grouped
case with the JIT off was faster than its plain control in 10 of 15
rounds. Other builds were active and timings include startup. Neither
change went into the patch set.

### Movable private builders on two hosts

With the installed translators preceding the extended LEA test,
`node --test test/runtimes/blink/lift-local.test.cjs` initially failed to find
ld.lld in the Mac layout. It passed 6/6 after the installer change.
I ran `node scripts/build/build-clode-main.mjs --private-lift` and
`node scripts/stage0.mjs bootstrap --out "$DEST"` with the private
bundle and checkout-built engine on Linux x64 and Intel OS X 10.9.

On 10.9, `node scripts/build-tjs.cjs` first failed in esbuild
with missing _clock_gettime. I used the binaries from
`go install github.com/evanw/esbuild/cmd/esbuild@v0.28.1` for
CLODE_ESBUILD and the same command at v0.28.2 for ESBUILD_BINARY_PATH.
The system ffi.h lacked declarations including ffi_closure_free.
With CLODE_TJS_FFI=off and Clang 22 the engine built, printed
tjs-shim-ok and passed the dependency check.

After `node tools/lift/install-private.cjs` and a move into a path
containing a space, du -sh showed 338M on Mac and 306M on Linux.
On both, `sh test/fixtures/lift/relocated-builder.sh "$INSTALL" "$BUNDLE"`
exported all four targets through a symlink with the adjacent tools.
Each transfer digest printed and each lift-tool --verify reported
4 eligible functions and 5 entries. On Linux, cmp also found identical
Node and native linux-amd64 outputs and `node --test test/runtimes/blink/lift-checkout.test.cjs`
passed 3/3 with the adjacent install and Blink through 0070.
This is cross-target export only on the Mac. The test does not
measure guest performance or validate a public package.

### Register offsets in LEA

Before the change, with LIFT_GUEST, LIFT_NM and LIFT_TOOL set on the
Intel Mac, `node --test test/runtimes/blink/lift-tool.test.cjs` reported eligible=0,
unsupported=2 on the two new offset functions. Review found that XOR
could mask an error in the byte displacement. The final guest adds
the results and includes a third offset, INT32_MIN on a 64-bit base.

The same command passed generation for Linux and NetBSD on x64 and
arm64. The three changed offsets reused all three objects. A fresh
compile produced identical bytes. Both the incomplete and complete
SIB examples were refused. On Linux x64 with BLINK_BUILT through 0070
and LIFT_BUNDLE set, the execution case passed. Native execution and
both table modes printed pair=ffffffffffffff81. Each library run
traced all three entries. Each host skipped the other host's test.
The lift-audit-test executable accepted two controls and refused all
seven mutations.

On the Intel Mac `node "$FIX/maps.cjs"` and all four target builds
of `lift-tool GUEST GUEST.functions TARGET OUTPUT --cache CACHE`
agreed on 129, 9 and 566 selected instructions for hard, vec and
litmus. Adjacent instructions shared entries. On Linux x64 with
BLINK set to the build through 0070, `node "$FIX/generated.cjs"`
passed all three guests under -m and -m -j, with 14/100, 9/9 and
10/370 distinct entries completed in the separate short traces.
The arithmetic forms access registers only. Actual memory operations
remain with Blink. ARM execution of this revision is UNVERIFIED.

### Linux x64 translated startup soak, December 30

**Failed.** On pet at e9f04d11, 95/100 logged-out prompts passed.
The gate requires 99. Five reached the 120-second limit. There were
no crashes or wrong outputs. The minimum, median and maximum elapsed
times including timeouts were 64, 90 and 120 seconds.

For 2.1.353, the manifest and sha256sum agreed. The candidate and
record commands above gave a startup map of 8,824 functions.
`lift-tool guest reached.map linux-x64 library.so` built 8,682
functions, all partial, with 213,586 entries and 298,593 translated
instructions. It reported 142 skipped functions, three undecoded
tails and two oversized functions. The build took 258,477 ms and
`--verify` passed.

With a temporary home, pinned local release directory, BLINK_BUILT,
LIFT_SOAK_LIBRARY and LIFT_SOAK_EXPECTED set, I ran
`BAUDE_SOAK_LIMIT=120 BAUDE_SOAK_N=100 node --test test/runtimes/blink/baude-soak.online.test.cjs`.
The original TAP reported run 2 selection mismatch and the aggregate
above (cksum 721654122 813). Replaying checkSelection from 3c58e948
on all 100 saved logs in soak.tsv order passed. There were 91 additional
acceptance events. That verifies selection only. The five timeouts
still fail the gate. The source and translation scratch was removed.

The timeout rows in soak.tsv (cksum 3951307514 1139) were 9–13.
Inspecting runs/N.pad and checking runs/N.out for `Not logged in`
showed no such message on 9–11 and the expected text on 12–13.
The same pad lengths 8–12 finished in 103, 113, 93, 90 and 99 seconds
on 57–61. This does not establish a cause or demonstrate an interactive
prompt within three seconds. A full rerun on the newer translator is
outstanding. Keep PIE and the translated release hold.

### Private builder integration after 3c58e948

On Linux x64 the rebuilt, relocated translator passed the generation
case with LIFT_TOOL, LIFT_GUEST and LIFT_NM set. Running
`node --test --test-concurrency=1 test/runtimes/blink/lift-tool.test.cjs test/runtimes/blink/lift-map.test.cjs`
reported 12 passes and one execution skip. With BLINK_BUILT
and LIFT_BUNDLE set in a separate container the execution case passed
and the generation case skipped.

After `node tools/lift/install-private.cjs`, moving the installation
and invoking it through a symlink, `cmp node.so tjs.so` exited zero for
the linux-amd64 fixture. Both SHA-256 digests were
`4df97230bfd5a36f9f2989dee0ac0f342889dec9e565a7b037af005b405268e9`.
`sh test/fixtures/lift/relocated-builder.sh` passed for all four targets.
With LIFT_CHECKOUT_BUILD, BLINK_BUILT, LIFT_PRIVATE_CLODE and LIFT_ADJACENT
set, `node --test test/runtimes/blink/lift-checkout.test.cjs` passed all three cases,
including the two-release comparison and installed worker.

The Linux suite for 3c58e948 had five failures. Two tests lacked
the private build setting, two behavioral test files matched the
scanner heuristic, one child lacked an isolated home and the build
diagram needed regeneration. With CLODE_LIFT_WORK, CLODE_LIFT_STAGE
and CLODE_LIFT_BUILD set to the checkout and CLODE_LIFT=0,
`node --test test/launcher/cli-surface.test.cjs` also reproduced a status
of 1 instead of 2 for the missing guest. With the two private CLI
cases isolated, all 14 passed under those settings on the Intel Mac.

On 8596fb53, `npm test` as tester in a fresh Linux x64 container
passed 4,509 with zero failures and 1,166 skips. The forced-win32
prefilter also passed 578 tests across 54 files. This run used Node
26.15.0 and the suite log had cksum 2448037312 1504990. Online
workloads and actual Windows execution require separate checks.

### Linux x64 startup with the JIT and register translations

One paired measurement per build on pet, from 8596fb53, using PIE,
page tables and the same private library. Both temporary builds
logged the first advance of the guest PC in LiftRun and the first
return from a rechecked JIT hook in CallJitPath. The trial allowed
the JIT with an identified library and kept condition flags live
while a library was active. The control kept the usual JIT policy.
Both passed the generated execution case of
`node --test --test-name-pattern='generated blocks run' test/runtimes/blink/lift-tool.test.cjs`.

After fetchClaude checked the 2.1.353 guest against the manifest,
`node tools/lift/candidates.cjs` and `node tools/lift/record.cjs` with
the control produced a map with 8,833 functions. The relocated
`lift-tool guest reached.map linux-x64 library.so` took 242,192 ms
on one worker and built 8,691 partial functions with 249,092 entries
and 359,593 translated instructions. It reported 142 skipped, three
undecoded tails and three oversized functions. Remill logged that
VMOVQ_XMMdq_GPR64q required amd64_avx. The subsequent `--verify` passed.

With the two first-event checks added to a temporary copy of
`node tools/lift/check.cjs BUILD GUEST SHA256 VERSION MAP MANIFEST LIBRARY`,
each translated run logged an advance. The four plain runs and the
two translated trial runs logged a JIT return. The translated control
runs logged none. Output and selection checks passed.

| build | version plain ms | version translated ms | logged-out prompt plain ms | logged-out prompt translated ms |
| --- | ---: | ---: | ---: | ---: |
| trial | 3507 | 5342 | 19092 | 26000 |
| control | 2109 | 5662 | 18936 | 68129 |

The trial ran first. Both translated prompts were slower than their
plain counterparts. This comparison cannot isolate flag handling
from JIT effects, establish reliability or measure an interactive
login. The scratch builds and private inputs were removed. The
measurement log had cksum 1214574401 3437. No JIT change landed.

### December 30 generated fixtures through patch 0070

With the 3c58e948 tree and matching bundles, each new VM built all
70 patches. With BLINK_BUILT and LIFT_BUNDLE set, each passed
`node --test --test-name-pattern='generated blocks run around the protected increment' test/runtimes/blink/lift-tool.test.cjs`
with one pass and no skips. Using the native Linux x64 oracle,
`BLINK=... node test/fixtures/lift/generated.cjs` then produced the
results below. The Linux x64 row comes from the register offsets run
above. The counts are distinct completed entries in separate short
traces. Passing a full comparison requires both -m and -m -j. The
first invocation omits -j but patch 0060 disables JIT upon acceptance.

| host | vec | litmus | hard | report cksum and bytes |
| --- | --- | --- | --- | --- |
| Linux x64 | 9/9 | 10/370 | 14/100 | See register offsets |
| NetBSD 11.0_RC2 arm64 | 9/9 | 10/370 | 14/100 | 2214098519 1852 |
| NetBSD 11.1 x64 | 9/9 | 10/370 | 14/100 | 902196160 986 |
| Ubuntu arm64 | 9/9 | 10/370 | timed out | 2836592034 2882 |

The NetBSD arm64 run took 89 seconds. The NetBSD x64 log ended
with NETBSD-X64-DONE and VM-CLEAN. Ubuntu stopped after 668 seconds.
Its first `blink -m ./hard` exceeded 360 seconds (ETIMEDOUT).
The log showed acceptance and then `missing syscall 0x1b3`, also
present in the passing litmus log. The timeout prevented the -j
and short trace runs of hard. No retries. All guest scratch was
removed. The VM results do not establish behavior on bare hardware.

On pet, `timeout -k 2 30 taskset -c CPUS ./hard` on the very same
guest (cksum 1664823673 1011696) ran natively in 0.50 s with two
allowed CPUs and matched hard.native, including the XADD result.
With one CPU it exited 124 in 30.02 s after printing the expected
locked result and before printing the ordering result. This suggests
a scheduling cost in the two-thread test. The Ubuntu run's last
completed phase is unknown. The harness now prints the tail of both
child streams on spawn errors. The deadline and oracle are unchanged.

## Installed builder, January 1, 2027

On NetBSD 11.0_RC2 arm64 with PIE, PaX mprotect and ASLR enabled, the
relay built commit 647deb4 using the native engine from dd80855 and
Blink a46517e with patches 0001–0077. The command was
`CLODE_TJS=... CLODE_BLINK_BUNDLE=... node scripts/stage0.mjs bootstrap --out ...`.
`node scripts/ci/check-blink-bundle.cjs BUILDER BLINK_DIR` compared the
embedded runtime and both licenses to the original kit and passed.

With only the resulting binary in a distribution directory, a fresh
private home, no credentials, no channel or routing options and an
unrelated working directory, `clode install` took 1 s. The first
`claude --version` fetched 2.1.358 and printed `2.1.358 (Claude Code)`
in 83 s. The next run printed the same version in 1 s. A logged-out
`claude -p hello` printed the login request and exited 1 in 7 s.
In a subsequent quiet run of 100 installed `claude -p hello` prompts
with a 120 s timeout each, all 100 exited 1, printed exactly
`Not logged in · Please run /login` plus a newline and had empty stderr.
Median elapsed time was 6.963 s, p95 7.310 s and maximum 8.110 s.
This measures ordinary emulation through the login check.

On Linux x64, which normally runs upstream directly, a local run of
the same install sequence with `CLODE_FORCE_ROUTE=baude` and the
streaming payload changes in 1300680 fetched 2.1.358 in 53.14 s,
repeated in 3.50 s and reached the logged-out response in 8.41 s.
In a separate local Messages API test, `claude -p 'Read fixture.txt'
--allowedTools Read --max-turns 3` returned the fixture contents in
the Read tool result and printed PONG on both that install and the
647deb4 launcher code with a privately translated 2.1.353. The latter
used a separately provided tool, numeric map and prefilled object cache.
The Blink log showed library selection and advancing translated PCs.
These probes used a mock key and made no authenticated service request.
