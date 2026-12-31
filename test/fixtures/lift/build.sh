#!/bin/sh
# Build only our static Linux x64 fixture guests in a fresh directory.
set -eu
out=${1:?output directory}
src=$(dirname "$0")
mkdir -m 700 "$out"
for n in hard vec litmus; do
  case $n in
    litmus) set -- -O2 -fno-stack-protector ;;
    *) set -- -O1 -fno-omit-frame-pointer ;;
  esac
  "${CXX:-c++}" "$@" -static -no-pie -fcf-protection=none -Wl,--build-id -pthread \
    -o "$out/$n" "$src/$n.cc"
done
