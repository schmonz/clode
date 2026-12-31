#!/bin/sh
# Build the pinned, patched Blink and extract the pinned musl loader.
#   sh scripts/build-blink.sh OUTDIR
# Produces OUTDIR/blink, OUTDIR/liftabi.h, OUTDIR/LICENSE.blink, OUTDIR/musl/lib/ld-musl-x86_64.so.1, OUTDIR/musl/LICENSE.musl, and
# OUTDIR/make.log (the build's log: test/runtimes/blink/blink-build.test.cjs reads it for what patch 0001 lets through), and
# OUTDIR/configure.log (what configure found: the tests read which way patch 0027's probe went).
# Env: BLINK_SRC  an existing Blink checkout to use instead of fetching (it is copied, never modified;
#                 if it is a git checkout its HEAD must still equal the pinned commit).
#      BLINK_PIN  another PIN file (tests).
#      BLINK_JIT_MEMORY_SIZE  tests only: the JIT's size in bytes (patch 0014). 8126464, a quarter of the default
#                 32505856, makes Blink retire its JIT blocks about 4 times as often. Never set for a build that ships.
#      BLINK_EVENTFD_EMULATED  tests only: 1 builds patch 0024's eventfd emulation even where the host has eventfd(),
#                 so the emulation can be tested on Linux. Never set for a build that ships.
#      BLINK_DONTNEED_KEEPS  tests only: 1 builds patch 0037's path for hosts whose DONTNEED keeps writes.
#                 Never set for a build that ships.
# The build happens in a temp dir, never in the repo. Every mismatch (commit, apk sha256, a patch that
# does not apply) is fatal. Patches in blink/patches/*.patch apply in name order, so a new one extends the series.
set -eu

HERE=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:?usage: build-blink.sh OUTDIR}
PIN=${BLINK_PIN:-$HERE/blink/PIN}
export BLINK_PIN=$PIN

die() { echo "build-blink: $*" >&2; exit 1; }

# Blink's Makefile is GNU make's: BSD make (NetBSD's `make`) stops at its first `ifneq`. Use `make` if it is GNU Make,
# else `gmake`; with neither, fail now, before the fetches and the build.
pick_gnu_make() {
  for m in make gmake; do
    case $("$m" --version 2>/dev/null) in *"GNU Make"*) echo "$m"; return 0 ;; esac
  done
  return 1
}
GMAKE=$(pick_gnu_make) || die "GNU make is needed, and neither make nor gmake is GNU Make"

# Blink's Makefile passes $(TARGET_ARCH) to every compile, and the default MODE leaves it empty. The test knobs below
# are defines in it.
TARGET_DEFS=
if [ -n "${BLINK_JIT_MEMORY_SIZE:-}" ]; then
  # A test knob (patch 0014): it changes the shipped JIT. Only a positive decimal multiple of kJitBlockSize (262144)
  # with no leading zero and at most 12 digits is taken: "0" turns the JIT off, "010" is octal in C, a non-multiple
  # wastes the tail.
  case $BLINK_JIT_MEMORY_SIZE in
    # More than 12 digits (1 TB and up) is refused before any arithmetic: shell integers are 64-bit and wrap, so
    # 2^63 and 2^64, which are multiples of 262144, would otherwise pass as a negative number and as 0.
    ''|0*|*[!0-9]*|?????????????*) bad_jit_size=1 ;;
    *) bad_jit_size=$((BLINK_JIT_MEMORY_SIZE % 262144)) ;;
  esac
  [ "$bad_jit_size" = 0 ] || die "BLINK_JIT_MEMORY_SIZE must be a positive multiple of 262144 bytes, in decimal" \
    "with no leading zero and at most 12 digits, not $BLINK_JIT_MEMORY_SIZE"
  echo "build-blink: TEST BUILD: JIT memory $BLINK_JIT_MEMORY_SIZE bytes" >&2
  TARGET_DEFS="-DBLINK_JIT_MEMORY_SIZE=$BLINK_JIT_MEMORY_SIZE"
fi
case ${BLINK_EVENTFD_EMULATED:-} in
  '') ;;
  1)
    echo "build-blink: TEST BUILD: eventfd emulated (patch 0024)" >&2
    TARGET_DEFS="${TARGET_DEFS:+$TARGET_DEFS }-DBLINK_EVENTFD_EMULATED"
    ;;
  *) die "BLINK_EVENTFD_EMULATED must be 1 or unset, not $BLINK_EVENTFD_EMULATED" ;;
esac
case ${BLINK_DONTNEED_KEEPS:-} in
  '') ;;
  1)
    echo "build-blink: TEST BUILD: DONTNEED keeps writes (patch 0037)" >&2
    TARGET_DEFS="${TARGET_DEFS:+$TARGET_DEFS }-DHAVE_DONTNEED_KEEPS_WRITES"
    ;;
  *) die "BLINK_DONTNEED_KEEPS must be 1 or unset, not $BLINK_DONTNEED_KEEPS" ;;
esac

# PIN lines are "name field field ..."; comment lines start with #.
BLINK_COMMIT=$(awk '$1=="blink"{print $3}' "$PIN")
[ -n "$BLINK_COMMIT" ] || die "incomplete $PIN"

mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/build-blink.XXXXXX")
# The EXIT trap cleans up; the signal traps only exit, with the shell's 128+signum, which runs it. (A trap that
# cleaned without exiting would let the build carry on after a Ctrl-C.)
trap 'rm -rf "$WORK"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# 0. The musl loader first: a few MB, and its sources can go stale (see fetch-musl-loader.sh), so a failure there
#    shows before the long build rather than after it.
sh "$HERE/scripts/build/fetch-musl-loader.sh" "$WORK/ld-musl-x86_64.so.1"

# 1. Source at the pinned commit.
SRC=$WORK/blink-src
if [ -n "${BLINK_SRC:-}" ]; then
  [ -d "$BLINK_SRC" ] || die "BLINK_SRC=$BLINK_SRC is not a directory"
  if [ -e "$BLINK_SRC/.git" ]; then
    GOT=$(git -C "$BLINK_SRC" rev-parse HEAD)
    [ "$GOT" = "$BLINK_COMMIT" ] || die "BLINK_SRC is at $GOT, pin is $BLINK_COMMIT"
  fi
  cp -R "$BLINK_SRC" "$SRC"
  rm -rf "$SRC/.git" "$SRC/o"
else
  mkdir "$SRC"
  git -C "$SRC" init -q
  git -C "$SRC" fetch -q --depth 1 https://github.com/jart/blink.git "$BLINK_COMMIT" || die "fetch of $BLINK_COMMIT failed"
  git -C "$SRC" checkout -q FETCH_HEAD
  GOT=$(git -C "$SRC" rev-parse HEAD)
  [ "$GOT" = "$BLINK_COMMIT" ] || die "fetched $GOT, pin is $BLINK_COMMIT"
  rm -rf "$SRC/.git"
fi

# 2. Patches, in name order.
for p in "$HERE"/blink/patches/*.patch; do
  echo "build-blink: applying $(basename "$p")"
  (cd "$SRC" && patch -p1 -F0 -s < "$p") || die "patch $(basename "$p") does not apply"
done

# 3. Build.
JOBS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
(cd "$SRC" && ./configure >"$WORK/configure.log" 2>&1 \
  && "$GMAKE" -j"$JOBS" ${TARGET_DEFS:+"TARGET_ARCH=$TARGET_DEFS"} o//blink/blink >"$WORK/make.log" 2>&1) \
  || { tail -n 30 "$WORK/configure.log" "$WORK/make.log" >&2 || true; die "blink build failed"; }
[ -x "$SRC/o//blink/blink" ] || die "blink build produced no o//blink/blink"

# 4. Install, licenses beside what they cover.
mkdir -p "$OUT/musl/lib"
cp "$SRC/o//blink/blink" "$OUT/blink"
cp "$SRC/blink/liftabi.h" "$OUT/liftabi.h"
cp "$HERE/blink/LICENSE.blink" "$OUT/LICENSE.blink"
cp "$WORK/ld-musl-x86_64.so.1" "$OUT/musl/lib/ld-musl-x86_64.so.1"
cp "$WORK/make.log" "$OUT/make.log"
cp "$WORK/configure.log" "$OUT/configure.log"
# A test build can be told apart afterwards.
if [ -n "${BLINK_JIT_MEMORY_SIZE:-}" ]; then echo "$BLINK_JIT_MEMORY_SIZE" > "$OUT/jit-memory-size"; fi
if [ -n "${BLINK_EVENTFD_EMULATED:-}" ]; then echo 1 > "$OUT/eventfd-emulated"; fi
if [ -n "${BLINK_DONTNEED_KEEPS:-}" ]; then echo 1 > "$OUT/dontneed-keeps"; fi
cp "$HERE/blink/LICENSE.musl" "$OUT/musl/LICENSE.musl"
chmod 755 "$OUT/blink" "$OUT/musl/lib/ld-musl-x86_64.so.1"
echo "build-blink: ok $OUT/blink"
