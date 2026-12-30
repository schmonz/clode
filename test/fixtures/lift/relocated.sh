#!/bin/sh
# Check a private Linux x64 install with the lift-tool fixture bundle.
set -eu
root=$(cd "$1" && pwd)
guest=$(cd "$2" && pwd)
test -x "$root/lift-tool"
test -x "$root/lift-runtime"
test -x "$root/ld.lld"
test -f "$root/translator.manifest"
test -f "$root/share/remill/22/semantics/amd64.bc"
for f in lift-tool lift-runtime; do
  readelf -d "$root/$f" | grep -F '[$ORIGIN/lib]'
  ldd "$root/$f" | grep -F "$root/lib/libc++.so.1"
  ldd "$root/$f" | grep -F "$root/lib/libc++abi.so.1"
done
printf '\001\000\000\000\001\000\000\000\001\000\000\000\303' | "$root/lift-runtime" | grep -x 'rt 1 1'
ldd "$root/lift-tool" | grep -F "$root/lib/libLLVM.so.22.1"
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$d"
"$root/lift-tool" "$guest/guest" "$guest/functions.map" linux-x64 test.so
"$root/lift-tool" "$guest/guest" "$guest/functions.map" linux-x64 test.so --verify
echo 'verified installed library'
