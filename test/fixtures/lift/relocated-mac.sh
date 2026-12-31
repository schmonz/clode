#!/bin/sh
# Check a private Intel Mac translator against a generated test bundle.
set -eu
root=$(cd "$1" && pwd -P)
guest=$(cd "$2" && pwd -P)
test -x "$root/lift-tool"
test -x "$root/lift-runtime"
test -x "$root/clang22/bin/ld.lld"
test -f "$root/translator.manifest"
test -f "$root/share/remill/22/semantics/amd64.bc"
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$d"
DYLD_PRINT_LIBRARIES=1 "$root/clang22/bin/ld.lld" --version 2>linker
for f in llvm22/lib/libLLVM.dylib libcxx22/lib/libc++.1.dylib libcxx22/lib/libc++abi.1.dylib; do
  grep -F -e "$root/clang22/bin/../../$f" -e "$root/$f" linker
done
ln -s "$root/lift-tool" tool
printf '\001\000\000\000\001\000\000\000\001\000\000\000\303' >input
DYLD_PRINT_LIBRARIES=1 "$root/lift-runtime" <input >output 2>runtime
grep -x 'rt 1 1' output
if grep '^dyld: loaded: ' runtime | grep -vE '^dyld: loaded: (/usr/lib/|/System/|.*/lift-runtime$)'; then
  echo 'unexpected runtime dependency' >&2
  exit 1
fi
for target in linux-x64 linux-arm64 netbsd-x64 netbsd-arm64; do
  set -- "$guest/guest" "$guest/functions.map" "$target" "$target.so"
  ./tool "$@"
  DYLD_PRINT_LIBRARIES=1 ./tool "$@" --verify 2>loaded || { cat loaded; exit 1; }
  grep -F "$root/llvm22/lib/libLLVM.dylib" loaded
  grep -F "$root/libcxx22/lib/libc++.1.dylib" loaded
  grep -F "$root/libcxx22/lib/libc++abi.1.dylib" loaded
done

# Use a separate copy for refusal tests. Never edit the given install.
mkdir bad
cp -R "$root/." bad/
refuse() {
  file=$1
  expected=$2
  mv "bad/$file" saved
  printf 'wrong\n' >"bad/$file"
  if bad/lift-tool "$guest/guest" "$guest/functions.map" linux-x64 refused.so 2>error; then
    echo "unexpected acceptance with different $file" >&2
    exit 1
  fi
  grep -F "$expected" error
  test ! -e refused.so
  mv saved "bad/$file"
}
refuse translator.manifest 'installed translator manifest mismatch'
refuse clang22/bin/ld.lld 'installed linker mismatch'
refuse share/remill/22/semantics/amd64.bc 'installed semantics mismatch'
