<!-- GENERATED FILE — do not edit. Written by `node scripts/gen/render-build-graph.cjs --write` from the
     build graph declared in scripts/build/build-graph.cjs. test/build/build-graph-render.test.cjs fails when
     this file is not byte-for-byte what the renderer emits today. -->

# Building clode

`./build.sh` turns a clean clone into a working `clode-native` — the builder this repo ships.
The steps and diagrams below come from `scripts/build/build-graph.cjs`.

On Windows the same run produces `clode-native.exe`.

## Native build from a clean clone

On macOS, install the Xcode Command Line Tools (Git, C/C++ compiler, make and SDK),
CMake and the Node version in `.tool-versions` with npm. Keep a POSIX shell, curl,
tar, gzip and SHA-256 and SHA-512 tools such as shasum on PATH.
Run these commands from the repository root.

```sh
./build.sh
./clode-native --version
```

This produces a single native builder. Building the builder requires neither a Claude
Code provider nor a separate Node distribution for naude.

### What a cold build downloads

1. Even for `--help` and `--plan`, the launcher resolves and probes a host interpreter.
   Set `CLODE_TJS` to a trusted executable or let it check `CLODE_TJS_OUT`, then
   the default engine path if Node is available. Next it looks for a
   cached slice under `bootstrap/<tag>/<target>` in the clode cache. It can request a
   byte range from the pinned GitHub release and check SHA-256 against
   `scripts/build/bootstrap-engine.manifest.json`. Only resolver status 3 (no slice)
   falls back to Node. Digest and API floor failures can stop the build.
   Windows GitHub Actions uses Git Bash and selects Node before resolution
   because the pinned Windows engine lacks exclusive file creation for the scratch probe.
   A full native run uses the newly compiled engine for assembly.
2. Git clones txiki.js with its submodules and a separate c-ares checkout under
   `txiki.js/.git/clode-vendor`. Keep Git metadata when seeding these trees.
   The source step checks the commits against `engine/PINS.md`, resets the vendor
   trees and applies patches. Use a dedicated writable directory for each concurrent build.
3. On POSIX, txiki.js bundle generation uses SHA-512 checked npm and JSR tarballs
   from the pnpm lockfile, including a platform esbuild from npm. The cache holds
   them under `bundle-inputs/`. Set `CLODE_ESBUILD` to supply the pinned executable.
   Windows uses Git’s shell and npm. Keep this esbuild pin separate from clode’s.
4. For WASM builds using SIMDe, CMake uses sources from a GitHub archive cached as
   `simde/simde-<commit>.tar.gz`. Seed the compressed bytes matching the SHA-256
   in `engine/PINS.md`. Replace a corrupt archive before retrying.
5. npm provisions clode’s build tools from `deps/clode` and the runtime packages
   from `deps/claude` if needed. Keep npm available even with warm stores.

For an offline rebuild, seed all applicable inputs above, including the host engine,
and reuse the same toolchain and dependency stores. `CLODE_OFFLINE=1` guards
bundle inputs and SIMDe. Bootstrap, Git and npm can still use the network.
Set `npm_config_offline=true` for npm and enforce isolation separately.

### Where the build writes

The cache defaults to `${XDG_CACHE_HOME:-$HOME/.cache}/clode` and data to
`${XDG_DATA_HOME:-$HOME/.local/share}/clode`. `CLODE_STATE_ROOT` places these
under `cache/clode` and `share/clode` respectively. Specific overrides take priority.

| Override | Purpose and default |
| --- | --- |
| `CLODE_CACHE` | Cache root for downloads and extracted bundles |
| `CLODE_TJS_VENDOR` | Disposable sources under `${XDG_CACHE_HOME:-$HOME/.cache}/clode/tjs-vendor`, independent of the cache and state overrides |
| `CLODE_BUILD_SCRATCH` | Executable scratch space under `scratch/` in the cache, with temporary directory fallback. Holds `toolchain/<platform-tag>` and per-checkout `graph-<hash>/receipt.json` |
| `CLODE_TJS_BUILD` | CMake root under `clode-tjs-build/` in scratch |
| `CLODE_TJS_OUT` | Engine output directory under `tjs/<os-token>-<arch>/` in scratch |
| `CLODE_DEPS` | Runtime dependency store at the data root |
| `CLODE_TRACE_LOG` | Best-effort append to `build-trace.jsonl` in the data directory, including partial timings on failure. Plans skip this write |

`CLODE_TJS_LOCAL_ROOT` supplies alternate parents for `clode-tjs-vendor` and
`clode-tjs-build` when their individual overrides are unset. The checkout holds
`build/bundle/` and the builder. Use `--out` to change the builder path.
For a handoff, copy the complete bundle directory including postject and
`bundle-inputs.json` alongside matching sources. `CLODE_MAIN_BUNDLE` selects an
explicit bundle. Legacy overrides without a receipt rely on timestamps.

Full native POSIX runs can report `reused=true` after checking inputs and outputs.
Partial runs, Windows and cross toolchains bypass this optimization. Final assembly
reuse also needs a matching build epoch from `SOURCE_DATE_EPOCH` or Git.
Each engine cache miss on this path creates another `graph-*` CMake directory.
These accumulate without automatic pruning. Reclaim space by removing obsolete
build directories when builds are idle.

### Products and cross builds

To build a product, supply a compatible upstream Claude Code binary via
`CLODE_CLAUDE_BIN` or use `./clode-native fetch claude` to populate the
`providers/` data store (`CLODE_PROVIDERS`). Then run `./clode-native build quaude`
or `./clode-native build naude`. The builder includes the native quaude template.
Naude downloads and verifies Node from nodejs.org against `deps/clode/node-pin.json`.
Use `./clode-native fetch node` to seed `nodes/` under the data root (`CLODE_NODES`).
A naude cross-build needs both the host Node for blob generation and the target
Node for embedding. Seed the latter with `fetch node --target <target>`.
Signing macOS output off Mac can also require a pinned rcodesign download.

An explicit `--target` on the build script needs Node to read fleet metadata even when
planning under tjs. It selects step placement and output naming. The runner
executes locally. Arrange the actual environment and tools separately, including
a host bytecode compiler, target SDK and cross compiler with a CMake toolchain
file (`CLODE_TJS_CROSS_FILE`) where appropriate. For cross assembly via
`--only clode.blobulate --needs assume`, supply a runnable host `CLODE_TJS`
and the foreign engine as `CLODE_TARGET_TEMPLATE`. For product builds,
`build quaude --target` uses a published engine template or `CLODE_TARGET_TEMPLATE`.

The macOS release uses osxcross for Intel and a PowerPC cross toolchain with
legacy SDKs. The `darwin-universal` job in `.github/workflows/release.yml` uses
`lipo` to combine arm64, x86_64, i386 and ppc engines, then appends one shared
builder payload. A native run alone cannot reproduce that four-slice asset.

## What still needs node

2 of the 5 declared steps invoke `node` directly.

| step | shells out to |
| --- | --- |
| `bundle.clode-main` | `node scripts/build/build-clode-main.mjs` |
| `clode.blobulate` | `node scripts/stage0.mjs` |

These entry points use ES modules, which the engine’s CommonJS loader cannot parse.
`scripts/stage0.mjs` uses `import.meta`, a syntax error in CommonJS.
Native planning can run under tjs. Full builds can also use Node to check
cached inputs and outputs before the steps run.

On Windows the engine phase needs Node as well. `scripts/build/build-tjs-boot.sh` is
POSIX sh, so the engine steps fall back to `node scripts/build-tjs.cjs` there.

It needs `npm` too, and on a cold machine the network. `scripts/build/build-clode-main.mjs`
uses npm to install or repair esbuild and postject in `toolchain`.

`npm test` runs the `node:test` suite, which the shim does not provide.

```sh
./build.sh   # builds clode-native — node and npm still required, see above
npm test     # requires node: the suite is node:test, which the shim does not provide
```

## The steps

| step | phase | runs on | needs |
| --- | --- | --- | --- |
| `engine.source` | engine | host | — |
| `engine.bytecode` | engine | host | `engine.source` |
| `engine.compile` | engine | host | `engine.bytecode` |
| `bundle.clode-main` | bundle | host | — |
| `clode.blobulate` | blobulate | host | `engine.compile`, `bundle.clode-main` |

How many units of work a step covers (patches applied, bundles emitted) is printed by the
build as it runs (`build-graph: step=<id> ... count=<n>`), not written here: a number on
this page would go stale with every new patch.

`runs on` above is the NATIVE answer — where each step runs when you build for the
machine you are sitting at. `engine.compile` and `clode.blobulate` move when the
target is not this machine; the fleet view below is where they move to.

## What runs, and in what order

The runner visits steps serially in the order above. The arrows show dependencies.
Both the engine and the bundles must be ready for `clode.blobulate`.

```mermaid
flowchart LR
  subgraph ph_engine["engine"]
    s0["engine.source<br/>runs on host"]
    s1["engine.bytecode<br/>runs on host"]
    s2["engine.compile<br/>runs on host"]
  end
  subgraph ph_bundle["bundle"]
    s3["bundle.clode-main<br/>runs on host"]
  end
  subgraph ph_blobulate["blobulate"]
    s4["clode.blobulate<br/>runs on host"]
  end
  s0 --> s1
  s1 --> s2
  s2 --> s4
  s3 --> s4
```

## What each step consumes and produces

The same graph projected onto `inputs` and `outputs` instead of `needs`. Rounded nodes
are artifacts on disk. `engine-checkout` is the patched txiki.js tree and `engine` is the
engine binary this build produces — both live outside the repo, at paths that differ per
machine, so they are named rather than spelled. Groups of files are named by their
directory.

Two artifact nodes that share a path prefix are the same tree at different depths — a
step can consume a subtree of another step's output — and the ordering between the steps
that touch them is in the view above, not here.

The runner treats these as assertions, not as documentation: a declared input that is
missing stops the step before it runs, and a declared output that did not appear fails
the run.

A dashed edge shows what a step provisions and then reads, here `bundle.clode-main` (`toolchain`).
The runner does not assert those — they are absent on a clean machine by construction,
and the step fills them. They are drawn because an input nothing declares is an input
nothing can notice going missing.

```mermaid
flowchart LR
  s0[["engine.source"]]
  a0("ci/guest/ci-guest-bake.sh")
  a1("ci/osxcross-darwin/Dockerfile")
  a2("engine/{PINS.md,atomic-shim.c,patch-order.cjs}")
  a3("engine/cosmo/libuv/include/uv/cosmo.h")
  a4("engine/cosmo/libuv/src/unix/cosmo.c")
  a5("engine/patches/cosmo/{libtjs-cosmo.patch,libuv-cosmo.patch,libwebsockets-cosmo.patch}")
  a6("engine/patches/*.patch")
  a7("libexec/version-compare.cjs")
  a8("scripts/*")
  a9("scripts/build/*")
  a10("engine-checkout")
  s1[["engine.bytecode"]]
  a11("engine-checkout/src/js")
  a12("engine-checkout/src/bundles/c")
  s2[["engine.compile"]]
  a13("engine")
  s3[["bundle.clode-main"]]
  a14("libexec/*")
  a15("libexec/node-shim/internal/*.cjs")
  a16("libexec/node-shim/loader.cjs")
  a17("libexec/node-shim/modules/*.cjs")
  a18("deps/clode/*.json")
  a19("{VERSION,UPSTREAM_PIN}")
  a20("scripts/lib/evidence-inputs.cjs")
  a21("tools/lift/*.cjs")
  a22("toolchain")
  a23("build/bundle/{clode-main.bundle.cjs,naude-entry.bundle.cjs,bundle-inputs.json}")
  a24("build/bundle/postject/package.json")
  a25("build/bundle/postject/dist/{cli.js,api.js}")
  s4[["clode.blobulate"]]
  a26("{engine,VERSION,UPSTREAM_PIN}")
  a27("clode-native")
  a0 --> s0
  a1 --> s0
  a2 --> s0
  a3 --> s0
  a4 --> s0
  a5 --> s0
  a6 --> s0
  a7 --> s0
  a8 --> s0
  a9 --> s0
  s0 --> a10
  a11 --> s1
  s1 --> a12
  a12 --> s2
  a0 --> s2
  a1 --> s2
  a2 --> s2
  a3 --> s2
  a4 --> s2
  a5 --> s2
  a6 --> s2
  a7 --> s2
  a8 --> s2
  a9 --> s2
  s2 --> a13
  a14 --> s3
  a15 --> s3
  a16 --> s3
  a17 --> s3
  a18 --> s3
  a19 --> s3
  a2 --> s3
  a8 --> s3
  a9 --> s3
  a20 --> s3
  a0 --> s3
  a1 --> s3
  a3 --> s3
  a4 --> s3
  a5 --> s3
  a6 --> s3
  a21 --> s3
  s3 -.->|"provisions, then reads"| a22
  s3 --> a23
  s3 --> a24
  s3 --> a25
  a26 --> s4
  a23 --> s4
  a24 --> s4
  a25 --> s4
  a14 --> s4
  a15 --> s4
  a16 --> s4
  a17 --> s4
  a18 --> s4
  a2 --> s4
  a8 --> s4
  a9 --> s4
  a20 --> s4
  a0 --> s4
  a1 --> s4
  a3 --> s4
  a4 --> s4
  a5 --> s4
  a6 --> s4
  a21 --> s4
  s4 --> a27
```

## Where each step runs, across the 42 release legs

One graph, parameterized by target — never one graph per leg. `runs on` is the field
that moves: the source and bytecode steps always run on the runner (bytecode is
canonical little-endian and therefore target-independent, which is how a 512MB sun4m
guest can compile a tree it did not generate), while the compile and the blobulate move
into cross-toolchain containers, VM guests and qemu.

Counted in LEGS, never in names. These 42 legs publish only 40 distinct asset names — canonical-name.cjs
drops the libc qualifier, so 2 of those names (linux-s390x, linux-riscv64) are shared by two legs each.
A fleet counted in names would be 2 legs short and would look exactly as plausible.

```mermaid
flowchart LR
  s0[["engine.source"]]
  s1[["engine.bytecode"]]
  s2[["engine.compile"]]
  s3[["bundle.clode-main"]]
  s4[["clode.blobulate"]]
  m0{{"host"}}
  m1{{"container"}}
  m2{{"guest"}}
  m3{{"qemu-guest"}}
  s0 -->|"42 legs"| m0
  s1 -->|"42 legs"| m0
  s2 -->|"4 legs"| m0
  s2 -->|"25 legs"| m1
  s2 -->|"12 legs"| m2
  s2 -->|"1 leg"| m3
  s3 -->|"42 legs"| m0
  s4 -->|"30 legs"| m0
  s4 -->|"12 legs"| m2
```

## Running part of it

The same graph, narrowed. A selection that matches no step is refused rather than
reported as a successful build of nothing.

```text
usage: build-runner.cjs [--plan] [--only <step-id>] [--needs build|assume]
                        [--target <name>] [--runs-on <where>] [--reproducible] [--out PATH]

  Runs the build declared by scripts/build/build-graph.cjs, checking each step's declared
  inputs before it runs and its declared outputs after.

  build.sh resolves and probes the host engine first, even for --help or --plan.
  On a cache miss it may fetch the pinned release slice. Set CLODE_TJS to use a local engine.
  --plan            print the selected steps without running them
  --out PATH        builder destination, relative to the repo or absolute (.exe for Windows)
  --reproducible    require SOURCE_DATE_EPOCH or the source commit time for the builder
                    (without either, ordinary Git-free builds use the current time)
  --only <step-id>  the step to run
  --needs <who>     who satisfies that step's `needs`: build|assume
                      build   (default) this run builds them first
                      assume  another machine already did and synced the outputs
                              here; run the named step ALONE. Its declared inputs
                              are still checked, and a missing one still refuses.
                              Requires --only.
  --target <name>   a leg token or canonical target name (requires Node for the fleet manifest)
                    Default is this host
  --runs-on <where> only the steps that run on host|container|guest|qemu-guest
  --help            this text
```

## Changing the build

Edit `scripts/build/build-graph.cjs`, then regenerate this page:

```sh
node scripts/gen/render-build-graph.cjs --write
```

Nothing here is written by hand. Every node, edge and number above is read out of the
graph, and the graph's `inputs`, `outputs` and `count` are functions that compose other
single sources of truth rather than lists anyone maintains. That is the only arrangement
under which a page about a build stays true to it.
