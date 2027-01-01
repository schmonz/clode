# Translating register operations

This experimental tool turns a small numeric map and a static x86-64 ELF
guest into an ABI 2 library. It exercises the page-table handoff in Blink.
Keep the resulting library and input guest local. Private map building is available on Linux x64. The installed launcher can use a separately provisioned translator or a
verified local import. The translator itself is not bundled.

## Installed launcher

On Linux and NetBSD amd64 or arm64, the launcher looks under the clode data
directory for a user-owned `lift/` directory with three subdirectories.

- `translator/` holds the matching `translator.manifest` and, for builds, an executable `lift-tool`.
- `stage/` holds tested maps named `VERSION-GUEST_SHA256.map`. Use mode 0700 for background map acquisition.
- `work/` is the private build and receipt cache. Use mode 0700.

Keep the kit private and unwritable by other users. With a matching kit and
map, an ordinary baude launch schedules the newest version in the background.
The launch can proceed under emulation. The launcher accepts an early verified
batch while the full build runs. Without a local tool, a receiver can use a
complete verified import with its matching manifest and map.

Use `CLODE_LIFT=0` to disable translation or `CLODE_LIFT_BACKGROUND=0` to
disable new builds. Full digest checks are the default. The checkout-only
`lift` command remains separate from the installed launcher.

## Build

Use a build of Blink through patch 0069 for packaged guests. Set BLINK_BUILT to its output
directory. The tool reads liftabi.h there, so the build machine and the
target must agree on that header. The measured configuration used the
Mavergreen Remill 6.0.1-mavericks.8 archive and clang22 on macOS x64.
Set REMILL_ROOT to the unpacked archive and use its matching LLVM.

```sh
cmake -S tools/lift -B build/lift -DCMAKE_BUILD_TYPE=Release \
  -Dremill_DIR="$REMILL_ROOT/lib/cmake/remill" \
  -DLLVM_DIR="$REMILL_ROOT/deps/llvm22/lib/cmake/llvm" \
  -DBLINK_BUILT="$BLINK_BUILT" -DLIFT_LD="$(command -v ld.lld)"
cmake --build build/lift -j2
```

Use big-job for the build on shared hosts. Keep translator.manifest beside
lift-tool. The manifest records the source, ABI header, LLVM and compiler versions,
linker, decoder archives and amd64 semantics. The build assumes the
Mavergreen archive layout and a consistent local toolchain.

## Reuse register templates

Append `--cache DIR` to the translation command. Create DIR first with
mode 0700. Keep it private and trusted. Each record holds the checksum
of its key and object followed by the object bytes. The checksum detects
damage and swapped records. Anyone able to rewrite the cache could also
rewrite those checksums.

The key includes the manifest digest, target, backend and exact instruction
form. For immediate MOV and displacement LEA, the emitter leaves a named
constant in read-only library data. The linker binds each occurrence to
its own slot. MOV takes the full 32-bit or 64-bit immediate. Base-register
LEA adds a signed 8-bit or 32-bit displacement at the destination width
and zero-extends a 32-bit result. The continuation uses the incoming PC and instruction
length. Changing the PC or constant can reuse the same object.
RIP-relative LEA uses the signed disp32 and the guest PC immediately
after the instruction. The linker binds the resulting guest address in a
slot of the destination width. The address is a guest integer. The
instruction never dereferences it. The key retains register and width
bits and omits the displacement.
Register copies and packed multiplies use the exact encoding as the key,
including operand width and register numbers. They need no constant slots.

The tool prints hit and build counts on stderr and always rebuilds the
dispatch table, slots and identity from the current inputs. Each completed
record survives a later failure. The translator validates the complete
encoding before a cache lookup. Instruction maps use Remill on a miss.
Function maps also use Remill to find instruction boundaries before lookup.

## Translate and run the fixture

Build the guest on Linux x64 in a temporary directory. From the repository
root, with LIFT_GUEST set to the absolute destination, run

```sh
node -e "require('./test/lib/blink-harness.cjs').guest('liftguest-static', process.env.LIFT_GUEST)"
```

On the translator host set LIFT_GUEST to the same file, LIFT_TOOL to the
absolute path of lift-tool and LIFT_NM to llvm-nm or GNU nm. Use an empty
private directory for LIFT_EXPORT.

```sh
LIFT_EXPORT="$private" node --test --test-name-pattern='translator emits' test/runtimes/blink/lift-tool.test.cjs
```

The test exercises four targets. To translate one map yourself, run
`lift-tool GUEST MAP TARGET NEW_LIBRARY`. TARGET is linux-x64, linux-arm64,
netbsd-x64 or netbsd-arm64. Choose a new path on a filesystem supporting hard links.
The tool refuses to replace a file.

The first line of MAP is the lowercase SHA-256 of the guest. For an
instruction map each subsequent
line holds two nonzero decimal PCs separated by a single space. The first
points to the instruction, the second to the next byte after it. End each
line with LF. Sort the ranges in increasing order without overlap. Each
range must cover one complete supported instruction in executable code.

Remill checks decoding and length. The emitter constructs LLVM IR for
B8 through BF immediate MOV to a 32-bit or 64-bit register (optional REX),
LEA with a single base and displacement (no SIB), RIP-relative LEA into a 32-bit or
64-bit register, register MOV of either width (89 or 8B), and legacy register PMULLD, PMIN and PMAX
(signed byte, signed dword, unsigned word and unsigned dword). The per-instruction IR audit
checks fixed Machine offsets and operand widths and rejects helper calls. It checks
attention and returns to Blink at the next PC. Guest loads, stores, branches
and returns stay in Blink. Supplying one as a single instruction map entry is an error.

### Function maps

Put `functions-v1` on the second line after the digest. Each following
line holds the start PC and exclusive end PC of a function in decimal
and an optional positive execution count, separated by single spaces.
Use the same increasing, disjoint, file-backed executable ranges as for
instruction maps. Remill walks forward within each range. An unsupported
operation stays in Blink. An undecodable instruction ends the scan for
that function. The report counts both cases separately and skips functions
with no eligible operations. An empty translation fails.

The translator combines up to 32 consecutive audited register operations
under one attention check. A gap starts a new entry. A jump to an interior
instruction remains in Blink until dispatch reaches another entry. One
object covers each eligible function. Its key includes skipped bytes,
relative operation offsets, forms and entry boundaries. Immediate fields
with separate slots are zeroed for hashing. The linker binds every
occurrence independently even on a hit.

Current limits include a 3 MiB map, 65,536 input ranges, 4,096 eligible
instructions per function, and 8,388,608 total eligible instructions.
A static sample is recorded in docs/baude-reliability.md. The full hot map still needs a scaling check.

On the target, set LIFT_BUNDLE to the private directory for that target
containing guest, library.so, partial.so, map, weighted.map, hot.so,
weighted.so, pair.map, pair.so, registers.map, registers.so, functions.map,
functions.so, checkpoint.so, group.map, group.so, relative, relative.map,
relative.so, narrow, narrow.map, narrow.so, immediate, immediate.map, immediate.so,
rebound, rebound.map, rebound.so and
translator.manifest. Use absolute paths and a target-native BLINK_BUILT.

```sh
node --test --test-name-pattern='generated blocks run' test/runtimes/blink/lift-tool.test.cjs
```

The harness supplies three SHA-256 digests as BLINK_LIFT_EXPECTED, in
guest, map and manifest order separated by colons. Blink also hashes the
ELF it actually loads. BLINK_LIFT_TRACE=1 logs completed blocks as pairs
of guest PCs. The test checks both paths through the protected increment,
including the exact blocks used, and requires plain execution when any
identity differs. These consistency checks assume trusted local artifacts.

## Publish a partial translation

Use a dedicated, private output directory and a separate private cache.
For example, these commands stop after one new object and then resume.

```sh
mkdir -m 700 snapshots objects
lift-tool guest map linux-x64 snapshots --cache objects --batch 1 --max-new 1
lift-tool guest map linux-x64 snapshots --cache objects --batch 1
```

Batch mode takes an exclusive, nonblocking writer lock on the directory.
It publishes the first N eligible units, doubles the publication threshold after
each snapshot, and publishes any remaining completed units on a normal
stop. A unit is one instruction in an instruction map or one eligible
function in a function map. An optional third field on a map line
is a positive decimal 32-bit execution count. Omitted counts default to 1.
The queue takes the highest counts first and breaks ties in PC order. Each snapshot has its own table
and ranges, with the full map identity. Missing entries stay in Blink.
The filename includes a digest of the guest, map, translator and target,
followed by the five-digit unit count. Each publication atomically replaces
that count's file. Readers with an open file retain the previous contents.
Check the pending count on stderr. Exit zero can mean a requested partial
build. An interrupted invocation can leave private temporary files.

## Check the linked library

The cache and snapshot path include the full target name. Verification
checks the ELF machine. It cannot distinguish two operating systems on
the same architecture.

Every publication checks the architecture, mapped size, descriptor identities,
relative relocations, ranges and lookup of every completed entry against
its linked symbol. The same consistency check for a complete, unstripped
output is available separately.

```sh
lift-tool guest map linux-x64 library.so --verify
```

This command expects all eligible units in the map. To check a partial
snapshot instead, replace `--verify` with `--verify-prefix N`, where N
is the positive count of eligible units from the snapshot filename. During a partial build the
translator checks only the scheduled subset while retaining the full map
digest. Use trusted local outputs. The checks do not authenticate code
or establish that the translated instructions are correct.

## Memory budget

`--memory-mib N` sets a working budget for one translator and its linker.
The initial default is 2048 MiB. The translator emits one object at a time
and requests one linker thread. Success reports elapsed milliseconds,
the guest and translator hashes, the target and both peak resident sizes.

Admission uses the translator's peak resident size and headroom for the
next stage. The link estimate reserves 64 MiB plus four times the object
bytes. The tool checks the observed child peak after linking and the total
again before publishing. The estimates are provisional. A single operation
can exceed the budget before the next check. A refusal identifies the stage,
guest PC where applicable, estimated requirement and limit. Retry with
more memory to reuse any completed records.

## Measuring fixture coverage

Use a fresh private directory. Run the Linux x64 builds and long tests
through big-job on shared machines. From the checkout, set FIX to the
absolute path of test/fixtures/lift, BLINK to the test Blink executable
and OUT to an unused path.

```sh
sh "$FIX/build.sh" "$OUT"
cd "$OUT"
sh "$FIX/baseline.sh"
mkdir seen
for n in hard vec litmus; do
  nm -S "$n" >"$n.nm"
  objdump -dw "$n" >"$n.dis"
  set --
  if test "$n" = litmus; then set -- 100; fi
  BLINK_LIFT_SEEN="$OUT/seen/$n" "$BLINK" -m -j "./$n" "$@" >"$n.recorded"
done
node "$FIX/maps.cjs" seen
```

The optional seen directory measures distinct instruction addresses
reached in plain Blink. Only functions named L_* are counted. Use
the same guest, disassembly and symbol table throughout. To exercise the
libraries, copy the three guests, maps and native outputs to a fresh
directory for each target. From each directory on the translator host run

```sh
mkdir -m 700 cache
for n in hard vec litmus; do
  "$LIFT_TOOL" "$n" "$n.map" "$TARGET" "$n.so" --cache cache
done
cp "$(dirname "$LIFT_TOOL")/translator.manifest" .
```

For a function-map run, copy each NAME.functions to NAME.map and copy
NAME.runs alongside it before translation. The runs file is a separate
test oracle computed from the disassembly. The translator only receives
the function map.

On the corresponding target run `BLINK=/path/to/blink node "$FIX/generated.cjs"`
from that directory. It compares both modes to the native outputs and
checks completed entry PCs on short traced runs. The trace covers vec,
the mp case of litmus, and part a of hard. It omits long loops to bound
log size. Memory operations including locked XADD remain in Blink.

## Checking the register IR audit

Build the optional `lift-audit-test` target through the same build queue
and run it from the build directory. It constructs small LLVM functions
independently of guest decoding. It checks both attention branch layouts,
operand reads before the store, fixed offsets, and data flow to the result.
A zero exit means both valid examples passed and all malformed examples
were refused for the expected reasons. This structural check does not
establish the arithmetic semantics. The native fixture comparisons cover
those separately.


## Measuring dispatch overhead

With the same LIFT_BUNDLE and BLINK_BUILT as the execution test, run
`node test/fixtures/lift/handoff.cjs` after the trace assertions pass.
It rotates three configurations over 15 samples of 100,000 calls each.
The single-instruction and grouped maps cover the same eight instructions.
The report includes startup and plain guest instructions. The labels
`-m` and `-m -j` are arguments. Patch 0060 disables the JIT on library
acceptance even when the caller omitted `-j`.

## Testing large dispatch tables

A functions-v1 snapshot covers the entire mapped span of each included
function for invalidation. A change to an instruction handled by Blink
inside that span also retires the library. Adjacent spans merge. Gaps
between spans stay uncovered. Dispatch still requires an exact entry PC.
The tool accepts up to 65,536 map rows and 4,096 eligible instructions
per function. Stage memory checks are estimates.

1. On Linux x64, run `gcc -nostdlib -static -Wl,--build-id -o scale test/fixtures/lift/scale.S`
   and `nm scale > scale.nm` in a scratch checkout.
2. Put both files in a fresh private directory on the translator host.
   From there run `LIFT_TOOL=/absolute/path/to/lift-tool node /path/to/test/fixtures/lift/scale.cjs`.
3. Put scale, scale.map, scale.so and translator.manifest in a private
   Linux x64 directory. Run `BLINK=/absolute/path/to/blink node /path/to/test/fixtures/lift/scale-run.cjs`
   there. The test checks every traced PC before timing five runs per mode.
4. Repeat in a new directory with LIFT_SPLIT_RANGES=1 at step 2.
   This keeps the same executed PCs and varies the number of ranges
   from 1 to 8,193. Each gap covers padding or a return handled by Blink.

A function with more than 4,096 eligible instructions stays entirely
in Blink and increments both skipped and oversized. Unsupported counts
include instructions scanned before a function was omitted. The global
instruction limit applies to retained functions. A map with no eligible
functions still fails.

For the optional boundary check, put only the scale guest in a new private
directory and run `LIFT_TOOL=/absolute/path/to/lift-tool node /path/to/test/fixtures/lift/limits.cjs`
from there. It decodes two large inputs and compiles just one small unit.

## Selecting reached functions

Use completed patch 0061 recordings from a fresh private run of the
exact manifest-checked guest. LSN1 identifies a build by its GNU build
ID and executable bounds. It does not contain the full SHA-256.
The trusted manifest digest must come from the caller.

```sh
node tools/lift/map.cjs GUEST SHA256 CANDIDATES RECORDING... > new.map
```

Check the exit status before using new.map. Each candidate line is a
kind (rt, aot, stub or re), lowercase hexadecimal start address without
a prefix, and positive decimal byte length separated by single spaces.
Provide sorted, disjoint ranges inside file-backed executable segments.
The output contains the digest, functions-v1 header and numeric rows.
Weight is the number of distinct instruction addresses visited, so
repeating a recording cannot raise a weight. Unknown PCs, incomplete
recordings and invalid ranges stop the command before output. This
format is for register translations. It supplies no poll or null-check
metadata for generated guest memory access.

Generate the candidate list in a private directory before running map.cjs.
Use the lift-runtime executable built alongside lift-tool.

```sh
umask 077
node tools/lift/candidates.cjs GUEST SHA256 build/lift/lift-runtime > CANDIDATES
```

Check for exit 0. This scanner supports the measured v6 image layout
only. It reads compressed function starts, shared code, stub addresses
and regexp entries. Runtime boundaries are estimates from XED instruction
lengths, padding and direct calls. A candidate describes a range to
inspect. The translator still checks each instruction independently.
Run the map tests with LIFT_RUNTIME set to the helper path to include
the native scan.

To make a local map from the version and logged-out prompt workloads
on a machine with a working baude build, run in a private directory
through the shared job queue. Use absolute paths.

```sh
node "$REPO/tools/lift/record.cjs" "$BLINK_BUILT" "$GUEST" "$SHA256" "$VERSION" "$CANDIDATES" > new.map
```

Pass the original linux-x64-musl file and its independently checked
manifest digest. Candidate generation can run on a different host.
The recorder packages the verified bytes, uses page tables and an
empty home for each command, and removes temporary files on return.
Check exit 0 before using the output. These two workloads cover startup
without a login. No automatic update or publication uses this map.

For an optional local comparison while two checked guests are available,
supply their original candidates and workload maps in release order.

```sh
node tools/lift/carry.cjs OLD SHA_OLD RANGES_OLD MAP_OLD NEW SHA_NEW RANGES_NEW MAP_NEW > combined.map
```

Every current row keeps its measured weight and has priority for
inclusion. Remaining space goes to previous rows with the largest
reach counts, provided the complete range has the same bytes and kind
and appears exactly once in each candidate list. Such rows receive
weight 1. At translation time they tie with one-hit observed functions
and lower addresses go first. These hints never supply code or bound
addresses to a later translation. Changed bytes require a fresh
observation even if normalized object reuse would be possible.

## Building on Linux x64

The measured Linux build used the Shipyard Linux archives for Remill
6.0.1-mavericks.8, llvm22 22.1.8-mavericks.5 and libcxx22
22.1.8-mavericks.52 under a private prefix, plus clang22 22.1.8.
Use absolute paths for PREFIX and BLINK_BUILT. Keep the toolchain in
place while using the build. Run the build through big-job on shared
machines. The following commands assume a prefix without spaces.

```sh
C=/usr/local/mavergreen/clang22/bin
T=x86_64-unknown-linux-gnu
export CC=$C/clang CXX=$C/clang++
export CFLAGS="--no-default-config --target=$T -mcx16 -fPIC"
export CXXFLAGS="$CFLAGS -nostdinc++ -isystem $PREFIX/libcxx22/include/$T/c++/v1 -isystem $PREFIX/libcxx22/include/c++/v1"
export LDFLAGS="--ld-path=$C/ld.lld -rtlib=libgcc --unwindlib=libgcc -nostdlib++ $PREFIX/libcxx22/lib/$T/libc++.so.1 $PREFIX/libcxx22/lib/$T/libc++abi.so.1 -pthread -Wl,-rpath,$PREFIX/libcxx22/lib/$T -Wl,-rpath,$PREFIX/llvm22/$T/lib"
cmake -S tools/lift -B build -DCMAKE_BUILD_TYPE=Release \
  -Dremill_DIR="$PREFIX/remill/lib/cmake/remill" \
  -DLLVM_DIR="$PREFIX/llvm22/$T/lib/cmake/llvm" \
  -DBLINK_BUILT="$BLINK_BUILT" -DLIFT_LD="$C/ld.lld"
cmake --build build -j3
ldd build/lift-tool
```

Check that libLLVM, libc++ and libc++abi all come from the same private
prefix. The executable still uses configured paths for ld.lld and the
Remill semantics.

## Comparing startup

After verifying the output with lift-tool, use only a trusted library
you just built locally. Use the original guest, its release manifest
digest and version, the numeric map, and the matching translator.manifest.

```sh
node tools/lift/check.cjs "$BLINK_BUILT" "$GUEST" "$SHA256" "$VERSION" "$MAP" "$BUILD/translator.manifest" "$LIBRARY"
```

The command compares the version and logged-out prompt in fresh homes,
with explicit page tables in both modes. It checks exit status, stdout,
stderr and log messages for memory and library selection. It prints
elapsed milliseconds after both comparisons pass. Selection alone cannot
show how many translated blocks ran. The fixture trace tests check PCs.

## Private release check

On Linux x64 with the matching private build, run the entire sequence
against a local immutable copy and a digest taken from its manifest.

```sh
node tools/lift/prepare.cjs "$BLINK_BUILT" "$BUILD" "$GUEST" "$SHA256" "$VERSION" >candidate.map
```

Use the output only on exit 0. This scans, records, translates, verifies
and runs both startup comparisons. It removes the temporary build on
success or error. A successful comparison checks correctness only.

Run one check for a new version or a changed checksum with

```sh
node tools/lift/stage.cjs "$BLINK_BUILT" "$BUILD" "$PRIVATE_STAGE" latest
```

Use a dedicated private directory outside TMPDIR. The job downloads the
manifest and checks for a numeric map keyed by version and guest SHA-256.
On a miss it checks the guest digest, runs prepare and atomically adds a
map. Earlier entries stay intact. This local check neither publishes
maps nor changes which version users run.

## Export one experimental library from a source checkout

Use trusted, immutable guest, map and translator inputs and a dedicated
private work directory. Choose a new file in a directory you control.

```sh
node scripts/stage0.mjs lift --for netbsd-arm64 --guest "$GUEST" \
  --map "$MAP" --build "$BUILD" --work "$WORK" --out "$LIBRARY"
```

Targets are linux-amd64, linux-arm64, netbsd-amd64 and netbsd-arm64.
Omit `--for` to target this machine if supported. Reuse the work directory
to resume. The command exports a copy after full verification and refuses
to replace an existing file. Keep generated objects and libraries private.
The installed launcher and its defaults remain unchanged.

### Selecting a complete local translation

For checkout launches on a supported baude host, set three absolute
paths. Use a private working directory on storage you control.

| Variable | Directory |
|---|---|
| CLODE_LIFT_WORK | private object cache, snapshots and verified copies |
| CLODE_LIFT_BUILD | matching native translator build |
| CLODE_LIFT_STAGE | trusted local stage with version and digest maps |

The checkout looks for a completed copy for the newest installed input,
then tries older installed versions. It checks the guest, map, translator,
target and library digest. With no usable copy it runs the newest input
ordinarily. Set CLODE_LIFT_LATEST=1 to consider only the newest version.
CLODE_LIFT=0 disables translation. Explicit BLINK_LIFT or BAUDE_MEMORY
settings take precedence. The experiment retains the working and pending inputs while enabled.

By default the launcher hashes the guest, library and packaged inputs on
each selection. On trusted private storage with reliable inode and change
timestamps, set `CLODE_LIFT_TRUST_STAT=1` to reuse verified digests. Only
use this if you control all writers and the clocks and metadata are reliable
for the workspace, launcher inputs and unpacked guest. A stale timestamp or
forged record could cause the wrong code to run.

The launcher records digests under `CLODE_LIFT_WORK` and checks device,
inode, size, modification time and change time. It rehashes inputs with
missing metadata, whole-second change timestamps or changes within the
last two seconds. It still checks the receipt, map and manifest on each
selection. Building, exporting and accepting transfers always use full
digests.

This option also gives Blink a private `guest.id` beside the selected
library. Early and complete copies use separate files. Blink trusts its
cached guest digest and previous interpreter checks on a metadata match,
including on filesystems with coarse timestamps. An explicit
`BLINK_LIFT_ID_CACHE` overrides that path. An empty value disables Blink's
cache. Set `CLODE_LIFT_VERIFY=1` to bypass both caches.

Set CLODE_LIFT_BACKGROUND=1 to prepare the newest installed input on a
user launch when a matching staged map exists. On a shared build host,
set CLODE_LIFT_SCHEDULER to the absolute path of big-job before enabling
background translation. The job requests two CPUs and 30 minutes.
Without that setting it starts directly. The current launch uses the
previous selection. A subsequent launch can use the finished copy.

Look under CLODE_LIFT_WORK for the matching `.log`. The `.pending` file
prevents duplicate requests. A scheduler refusal or normal worker failure
allows another attempt on the next launch. If the supervisor and worker
both die abruptly, or the private shell cannot start the supervisor,
confirm neither is queued or running before moving a
stale marker aside. If the receipt check fails, move the reported damaged
directory aside to allow rebuilding. Keep the stage, toolchain and
workspace private and immutable during use.

### Private map delivery

On the Linux x64 producer, run one watcher cycle with

```sh
node tools/lift/deliver.cjs "$BLINK_BUILT" "$BUILD" "$PRIVATE_STAGE" "$PRIVATE_MIRROR" latest
```

Use separate, dedicated private directories. Only the tested numeric
map and its SHA-256 file go into the mirror. The checksum goes last.
On a checkout with background translation enabled, set CLODE_LIFT_MAPS
to a trusted file URL for the mirror or a trusted HTTPS directory URL
without credentials, query, fragment or redirects. Use only directories
and servers you control. The checksum comes from the same source and
checks consistency. Trust in the map depends on that source.

When the local stage lacks a map, the worker checks the downloaded data
against the guest digest and numeric format before translation. The
launcher does no network work for this lookup. A missing map leaves the
previous selection in place. No public mirror or schedule is configured.

On this checkout route an update checks the staged map or configured
mirror before downloading a new guest when another supported input is
installed. First use and repair of the sole input still work without
one. CLODE_LIFT_LATEST=1 explicitly requests the newest version even
without a tested map. Leave it set for that launch to use the newest
input before its translation is ready. Expect slower startup while
running without translation on hosts where translation helps.

### Using an early batch

When a map contains more than 64 ranges the background worker first
requests `--batch 64 --max-functions 64`. That limit counts completed
functions including cache hits. The existing `--max-new` limit counts
only cache misses. Choose one limit per invocation.

The worker verifies the first result with `--verify-prefix` and resumes
with the same object cache. On a fresh installation a later launch can
use that prefix while the full job runs. A completed older release takes
precedence during an upgrade. Only full verification permits export.

### Private TLB builder

Configure a separate translator build with `-DLIFT_TLB_RUNTIME=ON` and
the usual `BLINK_BUILT` setting. CMake uses Clang to compile the two
freestanding helpers for x86-64 and baseline Armv8-A. Set
`-DLIFT_TLB_CLANG=/absolute/path/to/clang` to select the compiler.
The build needs LLVM ObjCopy support. The translator embeds both objects
and strips verified libraries through LLVM in process. The manifest
records the memory mode, object digests and compile flags. Keep this
manifest with its matching executable.

Point `CLODE_LIFT_BUILD` at the new directory. The same early batch and
background selection rules apply. Full builds use two workers, reuse
the function cache and link once. The dedicated tool defaults to a
4096 MiB budget and TLB verification, including for `--verify-prefix`.
It rejects register mode and external `--tlb-obj` inputs. Ordinary
translator builds retain their existing behavior.

To check a dedicated builder, run
`sh tools/lift/test-tlb-builder.sh BUILD/lift-tool GUEST MAP` with a
local functions-v1 fixture containing at least two functions. The check
builds Linux x64 and NetBSD arm64 libraries with an empty tool search path,
then verifies that the one-function prefix and full library are distinct.
Only use trusted local guests, maps and build directories. Keep the
generated libraries and cache private.

### Private Linux x64 install

For a relocatable trial, use a fresh build directory and the Linux
toolchain above. Omit both explicit rpath flags from LDFLAGS, ending it
with `-pthread`. Add `-DLIFT_LINUX_PREFIX="$PREFIX"` to the configure
command. After building, use an empty, private destination.

```sh
umask 077
cmake --install build --prefix "$DEST"
sh test/fixtures/lift/relocated.sh "$DEST" "$LIFT_EXPORT/linux-x64"
```

Use the installed directory as BUILD. The fixture directory comes from
test/runtimes/blink/lift-tool.test.cjs. The binaries use $ORIGIN/lib. Keep the install
trusted and immutable. The manifest includes the three runtime library
hashes for cache identity. The dynamic loader loads those libraries
before main. The translator checks the manifest, linker and semantics
at startup via /proc/self/exe. It needs a readable procfs. The private
install is separate from the shipped clode builder.

### Continuous private map checks

Run a single foreground watcher per channel on a Linux x64 producer.
Start it outside any existing big-job slot. Set BIG_JOB to the absolute
scheduler path. Use the same private directories as one-shot delivery.

```sh
node tools/lift/watch.cjs "$BIG_JOB" "$BLINK_BUILT" "$BUILD" "$PRIVATE_STAGE" "$PRIVATE_MIRROR" latest
```

Each cycle queues one delivery, waits for completion and releases the
slot before sleeping for 15 minutes. A failed job, including scheduler
exit 75, writes a timestamped warning to stderr and retries on the next
cycle. Monitor stderr for failures. The alternative channel is stable.
Sending TERM to the watcher PID stops future cycles. The current job
will finish, including a queued job that has yet to start. Start no
second watcher until the first one exits. No service is installed.

### Building a missing map locally

For a Linux x64 checkout with background translation enabled, set
CLODE_LIFT_LOCAL_BLINK to the absolute directory of a matching Blink
build including its musl loader. Leave CLODE_LIFT_MAPS unset. A
configured mirror always takes precedence, including on download errors.

The worker uses a private copy of the installed guest after checking
its checksum against the release manifest. This requires access to
that manifest. It records both workloads, translates and checks them,
discards the temporary translation and stages the numeric map. The
normal incremental translation follows. Configure CLODE_LIFT_SCHEDULER
on shared machines. This option only covers installed inputs. Updates
can still wait for a missing map while an older input is available.

### Timing a translated checkout launch

Use a complete, trusted local translation of the pinned baude guest.
Set `CLODE_LIFT_WORK`, `CLODE_LIFT_BUILD` and `CLODE_LIFT_STAGE` as for
selection. For the trusted storage experiment, also set
`CLODE_LIFT_TRUST_STAT=1` under the conditions above. In a quiet slot run
`node tools/lift/bench-launch.cjs BLINK_BUILT GUEST 7`.

The benchmark prechecks the installed translation, creates a temporary
logged-out home, primes the checkout launcher once and times seven
`claude -p hello` invocations. It checks automatic page table selection,
the library path and progress on the first accepting thread. It reports
wall time and Blink's identity cache decision per invocation. The median
excludes the priming run and includes every subsequent run, including
cache misses. These times cover startup to the logged-out response.

### Translated soak

To test a trusted library generated locally for the exact baude pin,
verify it with lift-tool first. Use a private, disposable test area.
Set LIFT_SOAK_LIBRARY to its absolute path and LIFT_SOAK_EXPECTED to
the three lowercase SHA-256 digests of the guest, numeric map and
translator manifest, separated by colons. Run
`node --test test/runtimes/blink/baude-soak.online.test.cjs` via big-job with the
matching BLINK_BUILT. Each run checks the page-table selection and
requires at least one acceptance, all for the same library with distinct
logged IDs. Any refusal or retirement fails the check. With patch 0074, the soak sets
`BLINK_LIFT_TRACE=first` to log the first translated return per host thread
that changes the guest PC. Each run must show that progress on the first
thread that logged acceptance. This checks execution without logging every block.
Patch 0075 also reports startup timings and the guest identity cache decision
(`id_cache=off`, `miss`, or `hit`) in first-progress mode.
Use `BLINK_LIFT_TRACE=1` for the full instruction fixture traces.
Unset both variables for the ordinary test.

### Receiving your own export

Only use an export from your own trusted translator. Anyone who can
replace both the library and the digest can supply executable code.

1. Run the checkout lift command above with the receiving target.
   Read the 64 hex digits after `transfer-sha256=` directly from the
   successful build's stderr. Keep that value separate from the file
   transfer. It binds the target, guest, numeric map, translator
   manifest and library bytes. It is distinct from the file checksum.
2. Copy the one library privately. On the receiver set CLODE_LIFT_WORK,
   CLODE_LIFT_STAGE and CLODE_LIFT_BUILD as above. The installed guest
   and staged map must match the build. The build directory needs only
   the trusted, matching translator.manifest for this step. Leave
   CLODE_LIFT_BACKGROUND unset on machines without a local translator.
3. Use the independently recorded value for TRANSFER_SHA256 and run
   the following command in the receiving checkout.

```sh
node tools/lift/accept.cjs "$VERSION" "$GUEST" "$LIBRARY" "$TRANSFER_SHA256"
```

This checks a private copy before making it available to the launcher.
An existing completed translation with different bytes is left intact
and the command reports a mismatch. Keep the trusted inputs immutable.

### Private Linux x64 and Intel Mac builders

With a current checkout-built host engine in CLODE_TJS, run the
following in a private build job. Set DEST to a fresh absolute path.

```sh
node scripts/build/build-clode-main.mjs --private-lift >"$DEST.bundle-path"
bundle=$(tail -1 "$DEST.bundle-path")
CLODE_MAIN_BUNDLE="$bundle/clode-main.bundle.cjs" \
  node scripts/stage0.mjs bootstrap --out "$DEST"
"$DEST" --help
```

Run the checkout export command with `"$DEST"` in place of
`node scripts/stage0.mjs`. Keep the matching translator install for
`--build`. Set CLODE_LIFT_WORK, CLODE_LIFT_STAGE
and CLODE_LIFT_BUILD as for checkout selection to enable prepared
libraries. This also gates upgrades on a matching map. The Linux test
uses a local file mirror. HTTPS under this engine is UNVERIFIED.
Set CLODE_LIFT_BACKGROUND=1 for native Linux x64 background
preparation. The same scheduler instructions and marker recovery above
apply. Keep the builder at a stable absolute path until work finishes.
Use a local file mirror or staged numeric maps. With no mirror, set CLODE_LIFT_LOCAL_BLINK to
an absolute Linux x64 Blink build directory to generate missing maps
in the worker. This has passed with a synthetic guest and a local
manifest. Full guest validation in the native worker is UNVERIFIED. Remove the temporary bundle after bootstrap.

For a movable Linux x64 or Intel Mac install, use a trusted private builder
and the matching CMake installation. Choose a new directory under a
private parent. Never publish this experimental install.

```sh
node tools/lift/install-private.cjs "$DEST" "$CMAKE_INSTALL" "$NEW_DIRECTORY"
"$NEW_DIRECTORY/clode" --help
```

Move the directory as a unit while idle. The native executable uses its
adjacent translator by default. Omit --build for export and leave
CLODE_LIFT_BUILD unset for launch and update. Explicit overrides remain
available. Only the named native programs, runtime libraries, manifest
and Remill semantics go into the directory. Store guests, generated
libraries and caches separately.

On the Intel Mac always specify a supported target with --for. The Mac
builds libraries for other hosts and cannot run a translation locally.
To check a private install through a symlink on either builder, run
`sh test/fixtures/lift/relocated-builder.sh "$NEW_DIRECTORY" "$BUNDLE"`
with the generated test guest and functions.map.

With CLODE_LIFT_WORK and CLODE_LIFT_STAGE set to absolute private
directories and a tested map staged for the newest installed baude
input, the private builder can select the files for you.

```sh
# On a supported execution host only
"$NEW_DIRECTORY/clode" lift
# On either builder
"$NEW_DIRECTORY/clode" lift --for netbsd-arm64
```

Each prints the completed library path on stdout and the transfer
digest on stderr. Copy the library if needed and keep the cache in
place. Use the independent transfer check above on the receiving host.
This command requires a matching map for the newest installed input,
even when the launcher still uses an older translation. To choose
files explicitly, supply --guest, --map, --work and --out together.

### Optional scheduling hints during private delivery

On a stage miss, deliver.cjs (including the foreground watcher) also
looks for the highest earlier version in the private stage. With one
map for that version it requests the previous manifest and temporarily
downloads that guest again if the digest agrees. Budget space for both
guests during comparison. The job scans the previous input without
executing it, carries unique matches as described above and removes
the earlier input and candidate list before compiling. A previous
download, scan or matching failure gives a warning and leaves the
fresh measurements in place. Conflicting maps for the earlier version
also skip hints. Current recording, verification and startup comparisons
remain mandatory before adding a new map. The local installed worker
and standalone stage.cjs use fresh measurements alone on a miss.

### Intel Mac translator install

For a movable private install on an Intel Mac, add
`-DLIFT_DARWIN_PREFIX=/usr/local/mavergreen` to the CMake configure
above. Use the matching LLVM 22, clang22/bin/ld.lld and the Remill
Mac archive with its deps/libcxx22 directory. Build, then run
`cmake --install "$BUILD" --prefix "$NEW_DIRECTORY"`. Keep all
subdirectories together. Test after moving with
`sh test/fixtures/lift/relocated-mac.sh "$NEW_DIRECTORY" "$BUNDLE"`,
where BUNDLE contains guest and functions.map. In this configuration
run the installed tool, since it checks its adjacent files on startup.
