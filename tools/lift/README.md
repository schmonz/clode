# Translating two register operations

This experimental tool turns a small numeric map and a static x86-64 ELF
guest into an ABI 2 library. It exercises the page-table handoff in Blink.
Keep the resulting library and input guest local. Automatic map building,
packaging and release integration remain outstanding.

## Build

Use a build of Blink through patch 0066. Set BLINK_BUILT to its output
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

## Reuse exact blocks

Append `--cache DIR` to the translation command. Create DIR first with
mode 0700. Keep it private and trusted. Each record holds the checksum
of its key and object followed by the object bytes. The checksum detects
damage and swapped records. Anyone able to rewrite the cache could also
rewrite those checksums.

The key includes the manifest digest, target, backend, PC and exact bytes.
The tool prints hit and build counts on stderr and always rebuilds the
dispatch table and identity from the current inputs. A new map can reuse
unchanged code. Moving an instruction or changing its immediate currently
requires a fresh object. Each completed record survives a later failure.

## Translate and run the fixture

Build the guest on Linux x64 in a temporary directory. From the repository
root, with LIFT_GUEST set to the absolute destination, run

```sh
node -e "require('./test/blink-harness.cjs').guest('liftguest-static', process.env.LIFT_GUEST)"
```

On the translator host set LIFT_GUEST to the same file, LIFT_TOOL to the
absolute path of lift-tool and LIFT_NM to llvm-nm or GNU nm. Use an empty
private directory for LIFT_EXPORT.

```sh
LIFT_EXPORT="$private" node --test --test-name-pattern='translator emits' test/lift-tool.test.cjs
```

The test exercises both targets. To translate one map yourself, run
`lift-tool GUEST MAP TARGET NEW_LIBRARY`. TARGET is linux-x64 or
netbsd-arm64. Choose a new path on a filesystem supporting hard links.
The tool refuses to replace a file.

The first line of MAP is the lowercase SHA-256 of the guest. Each subsequent
line holds two nonzero decimal PCs separated by a single space. The first
points to the instruction, the second to the next byte after it. End each
line with LF. Sort the ranges in increasing order without overlap. Each
range must cover one complete supported instruction in executable code.

Remill checks decoding and length. The emitter constructs LLVM IR for
unprefixed `mov eax, imm32` and `lea eax, [rax+disp8]` only. It checks
attention and returns to Blink at the next PC. Guest loads, stores, branches
and returns stay in Blink. Supplying one as a block is an error.

On the target, set LIFT_BUNDLE to the private directory for that target
containing guest, library.so, map and translator.manifest. Use absolute
paths and a target-native BLINK_BUILT.

```sh
node --test --test-name-pattern='generated blocks run' test/lift-tool.test.cjs
```

The harness supplies three SHA-256 digests as BLINK_LIFT_EXPECTED, in
guest, map and manifest order separated by colons. Blink also hashes the
ELF it actually loads. BLINK_LIFT_TRACE=1 logs completed blocks as pairs
of guest PCs. The test checks both paths through the protected increment,
including the exact blocks used, and requires plain execution when any
identity differs. These consistency checks assume trusted local artifacts.
