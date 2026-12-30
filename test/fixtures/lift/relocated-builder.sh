#!/bin/sh
# Verify a moved private clode installation using a generated test guest.
set -eu
root=$(cd "$1" && pwd -P)
guest=$(cd "$2" && pwd -P)
unset CLODE_LIFT_BUILD CLODE_LIFT_WORK
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$d"
ln -s "$root/clode" moved
awk 'NF==2 {$3=1} {print}' "$guest/functions.map" >functions.map
for target in linux-amd64 netbsd-amd64 linux-arm64 netbsd-arm64; do
  out="$d/$target.so"
  ./moved lift --for "$target" --guest "$guest/guest" --map "$d/functions.map" \
    --work "$d/work" --out "$out" >result 2>err || { cat err >&2; exit 1; }
  grep -xF "$out" result
  grep -xE 'transfer-sha256=[0-9a-f]{64}' err
  native=$(echo "$target" | sed 's/-amd64$/-x64/')
  "$root/translator/lift-tool" "$guest/guest" "$d/functions.map" "$native" "$out" --verify
done
