#!/bin/sh
# Exercise a dedicated TLB builder with a functions-v1 guest fixture.
set -eu
umask 077
tool=${1:?usage: test-tlb-builder.sh TOOL GUEST MAP}
guest=${2:?}
map=${3:?}
work=$(mktemp -d "${TMPDIR:-/tmp}/lift-builder.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/cache" "$work/early"
for target in linux-x64 netbsd-arm64; do
  set -- "$guest" "$map" "$target"
  out=$work/$target.so
  PATH= "$tool" "$@" "$work/early" --cache "$work/cache" --batch 1 --max-functions 1
  for lib in "$work/early/"*.so; do
    "$tool" "$@" "$lib" --verify-prefix 1
    if "$tool" "$@" "$lib" --verify; then exit 1; fi
    rm "$lib"
  done
  PATH= "$tool" "$@" "$out" --memory tlb --cache "$work/cache" --jobs 2
  "$tool" "$@" "$out" --verify --memory tlb
  "$tool" "$@" "$out" --verify
  if "$tool" "$@" "$out" --verify-prefix 1; then exit 1; fi
  if "$tool" "$@" "$work/wrong.so" --memory registers; then exit 1; fi
  if "$tool" "$@" "$work/wrong.so" --memory tlb --tlb-obj "$guest"; then exit 1; fi
  test ! -e "$work/wrong.so"
done
