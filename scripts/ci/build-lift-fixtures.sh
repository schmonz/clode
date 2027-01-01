#!/bin/sh
# Linux x64 CI only. Reproduce tools/lift/README.md's measured Linux toolchain
# in a private tree. Only the test reporter's JSON leaves the runner.
set -eu
: "${CLODE_TJS:?set CLODE_TJS to the current CI engine}"
test -x "$CLODE_TJS"
root=$1
mkdir -m 700 "$root" "$root/export"
fetch() {
  repo=$1 pkg=$2 version=$3 digest=$4
  archive="$root/$pkg.tar.gz"
  curl -fsSL --retry 3 -o "$archive" \
    "https://github.com/Mavergreen/$repo/releases/download/$version/$pkg-$version-linux-x86_64.tar.gz"
  echo "$digest  $archive" | sha256sum -c -
  tar -xzf "$archive" -C "$root"
  rm "$archive"
}
fetch remill remill 6.0.1-mavericks.8 fc1c28c20321a47b7b6ff75935a188e50d62174b5e860941eff8c5795320330c
fetch llvm-22 llvm22 22.1.8-mavericks.5 42e8556d3316b411e48a3ceb75c27d398f8f62944984812de7167e4cec51529f
fetch clang-22 clang22 22.1.8-mavericks.52 cee5c7fbe93d65579417e6b297881f6fc6d9f519acda2804f1fe4a01a4c0f60a
fetch clang-22 libcxx22 22.1.8-mavericks.52 d37cc3aeaf2d0b70b27cf4e207a1916c350bce305b8f4549aab7a8ac20a25457

# Keep the translator's compiler flags out of the guest and builder.
(
  prefix=$root/opt/mavergreen
  c=$prefix/clang22/bin
  t=x86_64-unknown-linux-gnu
  lib=$prefix/libcxx22/lib/$t
  export CC=$c/clang CXX=$c/clang++
  export CFLAGS="--no-default-config --target=$t -mcx16 -fPIC"
  export CXXFLAGS="$CFLAGS -nostdinc++ -isystem $prefix/libcxx22/include/$t/c++/v1 -isystem $prefix/libcxx22/include/c++/v1"
  export LDFLAGS="--ld-path=$c/ld.lld -rtlib=libgcc --unwindlib=libgcc -nostdlib++ $lib/libc++.so.1 $lib/libc++abi.so.1 -pthread -Wl,-rpath,$lib -Wl,-rpath,$prefix/llvm22/$t/lib"
  configure_lift() {
    cmake -S tools/lift -DCMAKE_BUILD_TYPE=Release \
      -Dremill_DIR="$prefix/remill/lib/cmake/remill" -DLLVM_DIR="$prefix/llvm22/$t/lib/cmake/llvm" \
      -DBLINK_BUILT="$BLINK_BUILT" -DLIFT_LD="$c/ld.lld" "$@"
  }
  configure_lift -B "$root/build"
  cmake --build "$root/build" -j2
  configure_lift -B "$root/tlb" -DLIFT_TLB_RUNTIME=ON -DLIFT_TLB_CLANG="$c/clang"
  cmake --build "$root/tlb" -j2 --target lift-tool lift-tlb-audit-test
)
node -e "require('./test/lib/blink-harness.cjs').guest('liftguest-static', process.env.LIFT_GUEST)"
node scripts/build/build-clode-main.mjs --private-lift > "$root/bundle-path"
bundle=$(tail -1 "$root/bundle-path")
CLODE_MAIN_BUNDLE="$bundle/clode-main.bundle.cjs" \
  node scripts/stage0.mjs bootstrap --out "$LIFT_PRIVATE_CLODE"
# Use the ordinary entry and the same embedded runtime as the BSD builders.
node scripts/build/build-clode-main.mjs
CLODE_BLINK_BUNDLE="$BLINK_BUILT" CLODE_MAIN_BUNDLE="$PWD/build/bundle/clode-main.bundle.cjs" \
  node scripts/stage0.mjs bootstrap --out "$root/clode-installed"
