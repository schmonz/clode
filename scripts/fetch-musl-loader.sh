#!/bin/sh
# Fetch the pinned musl loader (the ld-musl-x86_64.so.1 baude carries) and write it to FILE.
#   sh scripts/fetch-musl-loader.sh FILE
# Sources are blink/PIN's `musl-loader` lines, tried in order: "musl-loader ORIGIN NAME SHA256 URL MEMBER", an
# archive (.apk or .tar.gz) with its own sha256 and the tar member that is the loader. A source that cannot be
# downloaded is skipped; one that downloads with the wrong sha256, lacks the member, or holds a loader whose sha256 is
# not the `musl-loader-file` pin is fatal, never skipped, because that is not "gone" but "different".
# WHY MORE THAN ONE SOURCE: Alpine's main/ repo keeps only the current revision of a package, so the pinned apk 404s
# once Alpine ships the next revision. Its releases/ minirootfs tarballs stay. MEASURED 2026-12-19 (curl -I):
# v3.10/releases/x86_64/alpine-minirootfs-3.10.0-x86_64.tar.gz -> 200, v3.10/main/x86_64/musl-1.1.22-r0.apk -> 404.
# Env: BLINK_PIN  another PIN file (tests).
set -eu

HERE=$(cd "$(dirname "$0")/.." && pwd)
DEST=${1:?usage: fetch-musl-loader.sh FILE}
PIN=${BLINK_PIN:-$HERE/blink/PIN}

die() { echo "build-blink: $*" >&2; exit 1; }

# The same hasher order scripts/bootstrap-engine.sh uses. Output formats differ (sha256sum "HEX  FILE"; OpenBSD
# `sha256 -q` bare HEX; NetBSD/OpenBSD `sha256`/`cksum -a sha256` "SHA256 (FILE) = HEX"; openssl "SHA2-256(FILE)= HEX"),
# so take the first 64-hex-digit word of whatever the tool prints.
hex64() { awk '{ for (i = 1; i <= NF; i++) if (length($i) == 64 && $i !~ /[^0-9a-f]/) { print $i; exit } }'; }
sha256_of() {
  for h in 'sha256sum' 'shasum -a 256' 'sha256 -q' 'openssl dgst -sha256' 'cksum -a sha256' 'digest -a sha256'; do
    command -v "${h%% *}" >/dev/null 2>&1 || continue
    # shellcheck disable=SC2086
    out=$($h "$1" 2>/dev/null </dev/null | hex64) || out=
    if [ -n "$out" ]; then printf '%s\n' "$out"; return 0; fi
  done
  die "no sha256 tool on PATH (tried sha256sum, shasum, sha256, openssl, cksum -a sha256, digest)"
}

LOADER_SHA=$(awk '$1=="musl-loader-file"{print $3}' "$PIN")
[ -n "$LOADER_SHA" ] || die "no musl-loader-file line in $PIN"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/fetch-musl.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

awk '$1=="musl-loader"{print $3, $4, $5, $6}' "$PIN" >"$WORK/sources"
[ -s "$WORK/sources" ] || die "no musl-loader lines in $PIN"

FOUND=
while read -r name sha url member; do
  [ -n "${member:-}" ] || die "incomplete musl-loader line for $name in $PIN"
  rm -rf "$WORK/archive" "$WORK/x"
  mkdir "$WORK/x"
  if ! curl -fsSL -o "$WORK/archive" "$url" </dev/null; then
    echo "build-blink: fetch of $url failed; trying the next musl-loader source" >&2
    continue
  fi
  got=$(sha256_of "$WORK/archive")
  [ "$got" = "$sha" ] || die "$name sha256 is $got, pin is $sha ($url)"
  tar -xzf "$WORK/archive" -C "$WORK/x" "$member" 2>/dev/null || die "$name has no $member"
  got=$(sha256_of "$WORK/x/$member")
  [ "$got" = "$LOADER_SHA" ] || die "the loader in $name has sha256 $got, pin is $LOADER_SHA"
  FOUND=$WORK/x/$member
  echo "build-blink: musl loader from $name"
  break
done <"$WORK/sources"
[ -n "$FOUND" ] || die "no musl-loader source in $PIN could be downloaded"
cp "$FOUND" "$DEST"
