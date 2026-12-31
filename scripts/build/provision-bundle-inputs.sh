#!/bin/sh
# provision-bundle-inputs — put the JS bundle step's two inputs on disk WITHOUT npm.
#
# THE PROBLEM. scripts/build/bundle-inputs-gate.cjs refuses a checkout that cannot build the
# txiki JS bundles, and names two halves: the pinned esbuild, and txiki's OWN JS
# dependency tree (web-streams-polyfill, uuid, getopts, @jsr/std__tar and the rest),
# which esbuild bundles INTO the engine. Both used to arrive only as a side effect of
# `npm install` inside the checkout, and npm is a Node program. That refusal is the
# honest state of a node-free `--source-only`; this file is what makes it unnecessary.
#
# WHERE THE PINS COME FROM — DERIVED, AND THIS IS THE WHOLE DESIGN.
# Not a table in this repo. The pinned txiki checkout carries its own
# `pnpm-lock.yaml`, and ensureCheckout (scripts/build-tjs.cjs) has already verified
# that checkout's HEAD against engine/PINS.md before anything calls us. So for
# every package the gate names we read, out of that lockfile:
#
#   version    what the pinned txiki commit resolved to, for txiki itself: the lockfile covers
#              its website too, which has some of the same packages at other versions
#   tarball    the exact URL, which pnpm records only when it is not the npm registry's usual
#              one (it is for @jsr/*, at npm.jsr.io); the usual one is derived from name+version
#   integrity  sha512-<base64>, the registry's own published digest
#
# (It read `package-lock.json` until txiki v26.11.0 moved to pnpm. Then this refused every
# checkout for two weeks and the builds fell back to `npm install`, which knows no pnpm
# lockfile and so resolved the transitive packages afresh. ONE format is read, the one the
# pinned checkout ships: an npm lockfile found beside it would be somebody's leftover.)
#
# A hand-written digest table here would be the fifteenth list in this tree that can go
# stale, and it would have to move every time the txiki pin moves. The lockfile cannot
# go stale: it IS the pin. `--plan` prints exactly what it read, so an operator can see
# the derivation without a network.
#
# THE BUNDLER, without npm and without a Node wrapper. esbuild publishes one prebuilt
# native binary per platform as an ORDINARY npm tarball — @esbuild/<os>-<arch> — with no
# install script and no JS in it at all (verified 2026-09-20: @esbuild/darwin-arm64
# 0.28.1 is three files, `package/bin/esbuild` is a 10.5MB Mach-O, and it answers
# `--version` with 0.28.1). The `esbuild` package's own postinstall does nothing more
# than copy that binary into place, which is why a warm npm checkout's
# node_modules/.bin/esbuild is already a native executable and not a `#!/usr/bin/env node`
# script. We reproduce that end state directly: extract the platform package and link
# node_modules/.bin/esbuild at its binary. ensureEsbuild and the gate both look exactly
# there, so NEITHER of them changes for this.
#
# VERIFICATION. The lockfile's integrity is sha512-<base64>; a host hasher prints hex. So
# two things are picked and KNOWN-ANSWER TESTED before either is trusted: a sha512 tool
# (the scripts/build/bootstrap-engine.sh chain, one algorithm up) and the base64->hex decoder
# below. Hashing is where this project has silently gone wrong before — a pure-JS verifier
# that hung, a "sha256" that was not one — so nothing here trusts a tool it has not just
# watched reproduce a digest we already know. A digest mismatch DELETES the file and
# refuses; it never falls back to "well, it downloaded".
#
# WHAT IS ALREADY ON DISK is held to the lockfile too: a package there at another version is
# replaced, and so is one that brought nested copies along. Being present proves nothing.
# Until 2026-12-27 it was taken as proof, and checkouts that `npm install` had filled kept
# three packages at versions nobody had pinned.
#
# WHO REFUSES. When this fails, the source phase stops (scripts/build/provision-bundle-inputs.cjs):
# there is no other installer behind it. When it succeeds, bundle-inputs-gate.cjs still
# re-derives from the tree what is missing, so a half-done provision is caught there.
#
# POSIX sh, deliberately: same audience as scripts/build/bootstrap-engine.sh (alpine containers,
# minimal VM guests). No bashisms, no arrays, no `local`, no `tar --strip-components`.
#
# USAGE
#   provision-bundle-inputs.sh <checkout-dir> <name>...
#   provision-bundle-inputs.sh --plan <checkout-dir> <name>...
#     <name>  a package name the gate asked for, or the literal `esbuild`, which means
#             "this host's @esbuild/<os>-<arch> platform binary", not the JS wrapper.
# EXIT
#   0  everything named is on disk      1  refused / could not, loudly and specifically
#   2  usage                            3  esbuild publishes no binary for this platform;
#   4  a registry could not be reached     every package named beside it is on disk
set -eu

PLAN=
if [ "${1:-}" = '--plan' ]; then PLAN=1; shift; fi
if [ $# -lt 2 ]; then
  printf '%s\n' "usage: provision-bundle-inputs.sh [--plan] <checkout-dir> <name>..." >&2
  exit 2
fi
DIR=$1
shift
NAMES=$*
LOCK=$DIR/pnpm-lock.yaml

note() { printf '%s\n' "$*" >&2; }
die() { printf '%s\n' "$*" >&2; exit 1; }

[ -f "$LOCK" ] || die "provision-bundle-inputs: no $LOCK.
  Every version, URL and digest this script uses is READ from that lockfile — it is the
  pin, and there is no table here to fall back on. Either this is not a txiki checkout,
  or it is a partial one; let the source phase re-clone it."

TMP=$(mktemp -d "${TMPDIR:-/tmp}/clode-bundle-inputs.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM HUP

# --- the cache root ----------------------------------------------------------
# Same precedence as scripts/build/bootstrap-engine.sh's cache_root (which mirrors
# libexec/clode-paths.cjs). Tarballs are cached, not extracted trees: re-extracting is
# milliseconds and a cached TARBALL can be re-verified against the lockfile digest, which
# is the property that makes a cache hit as trustworthy as a fresh fetch.
cache_root() {
  if [ -n "${CLODE_CACHE:-}" ]; then printf '%s\n' "$CLODE_CACHE"; return 0; fi
  if [ -n "${CLODE_STATE_ROOT:-}" ]; then printf '%s/cache/clode\n' "$CLODE_STATE_ROOT"; return 0; fi
  if [ -n "${XDG_CACHE_HOME:-}" ]; then printf '%s/clode\n' "$XDG_CACHE_HOME"; return 0; fi
  printf '%s/.cache/clode\n' "${HOME:-}"
}
CACHE=$(cache_root)/bundle-inputs

# --- the lockfile, read with awk --------------------------------------------
# A targeted reader, not a YAML parser, for the same reason bootstrap-engine.sh's is no JSON
# parser: this runs where neither jq nor yq exists. It leans on the layout pnpm writes (two
# spaces a level, one key a line, `resolution` as a one-line map), so the format is checked by
# its version number first: another one is refused, not misread.
#
# lock_entry NAME prints one tab-separated line:
#   ok       <version> <integrity> [<tarball>]
#   many     <version> <version>...   txiki reaches it at several versions: nothing here can
#                                     tell which one node_modules/NAME should be. When txiki
#                                     depends on NAME directly, only the packages being
#                                     provisioned with it count as reaching it: those are the
#                                     ones bundled, and eslint may need what it likes
#   patched  <version>                pnpm would patch it, which this does not do
#   none                              txiki does not use it
# The version is the root importer's own when txiki depends on NAME directly, else the one
# reached by following `snapshots` from the root's dependencies.
lock_format() {
  awk '/^lockfileVersion:/ { v=$2; gsub(/[^0-9.]/, "", v); print v; exit }' "$LOCK"
}
case "$(lock_format)" in
  9.*) : ;;
  *) die "provision-bundle-inputs: $LOCK has lockfileVersion '$(lock_format)', and this reads 9.x.
  The layout may differ, and a misread pin is worse than none: teach lock_entry the new one." ;;
esac

lock_entry() {  # name
  awk -v want="$1" -v names="$NAMES" -v q="'" '
    function unq(s) {
      if (substr(s, 1, 1) == q) s = substr(s, 2, length(s) - 2)
      return s
    }
    # "name: value" -> NAME, VALUE. A package name holds no colon.
    function pair(s,   i) { i = index(s, ":"); NAME = unq(substr(s, 1, i - 1)); VALUE = unq(substr(s, i + 2)) }
    # A dependency is recorded as its version, or, when it is an alias, as the whole key it stands for.
    function keyof(name, v) { return v ~ /^[0-9]/ ? name "@" v : v }
    # "@scope/name@1.0.0(peer@2.0.0)" -> "@scope/name"
    function nameof(key) { return substr(key, 1, index(substr(key, 2), "@")) }
    function plain(v) { if (v !~ /patch_hash=/) sub(/\(.*/, "", v); return v }
    function push(key) { if (!(key in seen)) { seen[key] = 1; queue[++n] = key } }
    { sub(/[ \t\r]+$/, "") }
    /^[^ ]/ { section = $0; sub(/:.*/, "", section); entry = group = ""; next }
    /^  [^ ]/ { entry = substr($0, 3); sub(/:( \{\})?$/, "", entry); entry = unq(entry); group = ""; next }
    /^    [^ ]/ {
      group = substr($0, 5); sub(/:.*/, "", group)
      if (section == "packages" && group == "resolution") {
        if (match($0, /integrity: [^,}]*/)) integrity[entry] = substr($0, RSTART + 11, RLENGTH - 11)
        if (match($0, /tarball: [^,}]*/)) tarball[entry] = substr($0, RSTART + 9, RLENGTH - 9)
      }
      next
    }
    group !~ /^(dependencies|optionalDependencies|devDependencies)$/ { next }
    section == "importers" && entry == "." && /^      [^ ]/ { pair(substr($0, 7)); dep = NAME; next }
    section == "importers" && entry == "." && /^        version: / {
      pair(substr($0, 9)); direct[dep] = VALUE; roots[++r] = keyof(dep, VALUE); next
    }
    section == "snapshots" && /^      [^ ]/ {
      pair(substr($0, 7)); edges[entry] = edges[entry] NAME "\t" VALUE "\n"
    }
    END {
      m = split(names, e, " ")
      for (i = 1; i <= m; i++) bundled[e[i]] = 1
      if (want in direct) { v = plain(direct[want]); had[v] = 1; found[++f] = v }
      for (i = 1; i <= r; i++) push(roots[i])
      for (i = 1; i <= n; i++) {
        parent = nameof(queue[i])
        # built here, because busybox awk before 1.34 reads a name, a space and a parenthesis as a call
        suffix = (want in direct) ? " (for " parent ")" : ""
        m = split(edges[queue[i]], e, "\n")
        for (j = 1; j < m; j++) {
          split(e[j], d, "\t")
          push(keyof(d[1], d[2]))
          if (d[1] != want || ((want in direct) && !(parent in bundled))) continue
          v = plain(d[2])
          if (!(v in had)) { had[v] = 1; found[++f] = v suffix }
        }
      }
      if (f > 1) { s = "many\t" found[1]; for (i = 2; i <= f; i++) s = s " " found[i]; print s; exit }
      if (!(1 in found)) { print "none"; exit }
      v = found[1]
      if (v ~ /patch_hash=/) { print "patched\t" v; exit }
      print "ok\t" v "\t" integrity[want "@" v] "\t" tarball[want "@" v]
    }' "$LOCK"
}

# --- sha512: base64 (what the lockfile records) vs hex (what hashers print) ----------
# A base64 decoder in awk, because the expected digest arrives base64 and every portable
# sha512 tool prints hex. `base64 -d` is not portable (-D on older macOS, absent in some
# minimal guests) and `openssl base64 -d` would make openssl mandatory; 20 lines of awk
# make neither true. KAT'd below against a digest we already know, so a decoder that
# silently truncated could not be used to "verify" anything.
b64_to_hex() {
  awk -v s="$1" '
    BEGIN {
      a="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
      for (i = 1; i <= 64; i++) v[substr(a, i, 1)] = i - 1
      hx="0123456789abcdef"
      gsub(/[=[:space:]]/, "", s)
      acc=0; bits=0; out=""
      n=length(s)
      for (i = 1; i <= n; i++) {
        c=substr(s, i, 1)
        if (!(c in v)) exit 1
        acc = acc * 64 + v[c]; bits += 6
        if (bits >= 8) {
          bits -= 8; p = 2 ^ bits
          byte = int(acc / p); acc = acc - byte * p
          out = out substr(hx, int(byte / 16) + 1, 1) substr(hx, (byte % 16) + 1, 1)
        }
      }
      print out
    }'
}

KAT_INPUT='clode-bundle-inputs'
KAT_HEX='e9d0822b9ac9028f9617eea1091d79268a457b6aa54a319154d0aa8190e0374d313ebe32fae23d888378182eae403418c52af63500a8a7b193e7bc3adff40abf'
KAT_B64='6dCCK5rJAo+WF+6hCR15JopFe2qlSjGRVNCqgZDgN00xPr4y+uI9iIN4GC6uQDQYxSr2NQCop7GT57w63/QKvw=='

HASHER=
HASHER_PICKED=
KAT_TRIED=

hash_file() {
  eval "$HASHER \"\$1\"" 2>/dev/null | tr -c '0-9a-f' '\n' | grep -E '^[0-9a-f]{128}$' | head -n 1
}

try_hasher() {
  th_word=${1%% *}
  command -v "$th_word" >/dev/null 2>&1 || return 1
  HASHER=$1
  th_got=$(hash_file "$TMP/kat")
  if [ "$th_got" = "$KAT_HEX" ]; then return 0; fi
  HASHER=
  KAT_TRIED="$KAT_TRIED
  $1 -> ${th_got:-(no 128-hex digest in its output)}"
  return 1
}

# ONE pick per run, and the DECODER is tested in the same breath as the hasher: both
# answers must agree on a string whose digest is written above. Either one broken alone
# would turn every verification into a false negative; broken together in a way that
# cancels out is what this pairing makes impossible.
pick_hasher() {
  if [ -n "$HASHER_PICKED" ]; then
    if [ -n "$HASHER" ]; then return 0; fi
    return 1
  fi
  HASHER_PICKED=1
  printf '%s' "$KAT_INPUT" > "$TMP/kat"
  ph_dec=$(b64_to_hex "$KAT_B64" || :)
  if [ "$ph_dec" != "$KAT_HEX" ]; then
    HASHER=
    KAT_TRIED="$KAT_TRIED
  the base64 decoder -> ${ph_dec:-(nothing)} (expected $KAT_HEX)"
    return 1
  fi
  if [ -n "${CLODE_SHA512:-}" ]; then
    if try_hasher "$CLODE_SHA512"; then return 0; fi
    return 1
  fi
  if try_hasher 'sha512sum' || try_hasher 'shasum -a 512' || try_hasher 'sha512 -q' \
    || try_hasher 'openssl dgst -sha512' || try_hasher 'cksum -a sha512' \
    || try_hasher 'digest -a sha512'; then return 0; fi
  return 1
}

require_hasher() {
  if pick_hasher; then return 0; fi
  die "provision-bundle-inputs: nothing on this host can verify a sha512, so a downloaded
  build input will not be trusted.$KAT_TRIED
  sha512 of '$KAT_INPUT' must be $KAT_HEX.
  Install one (sha512sum / shasum / openssl / cksum -a sha512 / digest -a sha512), or point
  CLODE_SHA512 at one."
}

verify() {  # file integrity-field
  vf_want=$(b64_to_hex "${2#sha512-}" || :)
  vf_got=$(hash_file "$1" || :)
  [ -n "$vf_want" ] && [ "$vf_got" = "$vf_want" ]
}

# --- the network -------------------------------------------------------------
# A download that fails is one of two different things. The registry answering "there is no
# such file" is about the pin. Anything else is about the network or the registry, and it says
# so first, because in a red CI job the first line is the one that gets read.
fetch() {  # url out
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$2" "$1" 2> "$TMP/fetch-err" && return 0
  elif command -v wget >/dev/null 2>&1; then
    # not -q, under which GNU wget does not say what the server answered; LC_ALL, since it translates it
    LC_ALL=C wget -O "$2" "$1" 2> "$TMP/fetch-err" && return 0
  else
    die "provision-bundle-inputs: neither curl nor wget is on this host, so the pinned
  build inputs cannot be fetched. Install one."
  fi
  fe_said=$(cat "$TMP/fetch-err")
  # curl: "returned error: 404"; GNU wget: "ERROR 404: Not Found."; busybox wget: "error: HTTP/1.1 404 Not Found"
  if grep -Ei 'error:? (HTTP/[0-9.]+ )?(404|410)' "$TMP/fetch-err" >/dev/null; then
    die "provision-bundle-inputs: the registry does not have $1
  ${fe_said}
  $LOCK pins it, so either it was withdrawn or this script derives the URL wrongly."
  fi
  note "provision-bundle-inputs: REGISTRY OUTAGE, or no network here: could not download $1
  ${fe_said:-(the downloader gave no reason)}
  Nothing was compared with the lockfile, so this says nothing about the pin. Run it again
  when the registry answers."
  exit 4
}

# --- what is on disk ---------------------------------------------------------
# The top-level "version" of a package.json, or nothing. Read a character at a time because
# the word turns up in nested objects and in strings, and the file may be a single line.
manifest_version() {  # file
  awk '
    { s = s $0 "\n" }
    END {
      n = length(s)
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1)
        if (c == "\"") {
          str = ""
          for (i++; i <= n; i++) {
            c = substr(s, i, 1)
            if (c == "\\") { str = str c substr(s, ++i, 1); continue }
            if (c == "\"") break
            str = str c
          }
          if (depth == 1 && value) { if (key == "version") { print str; exit } }
          else key = str
        }
        else if (c == "{" || c == "[") depth++
        else if (c == "}" || c == "]") depth--
        else if (c == ":" && depth == 1) value = 1
        else if (c == "," && depth == 1) value = 0
      }
    }' "$1" 2>/dev/null
}

# Is node_modules/NAME the version the lockfile pins, with no copies of its own inside?
on_disk() {  # dest version
  [ -f "$1/package.json" ] || return 1
  od_ver=$(manifest_version "$1/package.json" || :)
  if [ "$od_ver" != "$2" ]; then
    note "provision-bundle-inputs: $1 is version '$od_ver' and $LOCK pins $2: replacing it."
    return 1
  fi
  if [ -d "$1/node_modules" ]; then
    note "provision-bundle-inputs: $1 has packages of its own nested in it, which would be bundled instead of the pinned ones: replacing it."
    return 1
  fi
}

# --- this host's esbuild platform package ------------------------------------
# esbuild's own naming, not clode's canonical vocabulary: these strings are package names
# on the registry (@esbuild/darwin-arm64), so canonical-name.cjs's amd64/macos spelling
# would be exactly wrong here. A platform this cannot spell is NAMED and refused — never
# guessed, because a guess resolves to a 404 or, worse, to another platform's binary.
esbuild_platform() {
  ep_os=$(uname -s 2>/dev/null | tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz')
  case "$ep_os" in
    darwin) ep_os=darwin ;;
    linux) ep_os=linux ;;
    freebsd) ep_os=freebsd ;;
    netbsd) ep_os=netbsd ;;
    openbsd) ep_os=openbsd ;;
    sunos) ep_os=sunos ;;
    *) return 1 ;;
  esac
  # The machine is not everywhere the processor. NetBSD's ARM ports all call themselves evbarm, and
  # illumos and Solaris say i86pc on 32-bit and 64-bit x86 alike.
  ep_arch=$(uname -m 2>/dev/null)
  case "$ep_os/$ep_arch" in
    netbsd/evbarm) ep_arch=$(uname -p 2>/dev/null) ;;
    sunos/i86pc) ep_arch=$(isainfo -k 2>/dev/null) ;;
  esac
  case "$ep_arch" in
    x86_64|amd64) ep_arch=x64 ;;
    aarch64|arm64) ep_arch=arm64 ;;
    i386|i486|i586|i686) ep_arch=ia32 ;;
    armv7*|earmv7*|armv6*|armv8l) ep_arch=arm ;;
    ppc64le|powerpc64le) ep_arch=ppc64 ;;
    riscv64) ep_arch=riscv64 ;;
    s390x) ep_arch=s390x ;;
    loongarch64) ep_arch=loong64 ;;
    *) return 1 ;;
  esac
  # The lockfile lists every platform esbuild publishes for, and freebsd-ia32, say, is none of them.
  [ "$(lock_entry "@esbuild/$ep_os-$ep_arch")" != none ] || return 1
  printf '%s-%s\n' "$ep_os" "$ep_arch"
}

# --- one package -------------------------------------------------------------
# dest is where the package's own package.json must end up, i.e. what both esbuild's
# resolver and bundle-inputs-gate.cjs look for.
provision_one() {  # lockname dest [a file it must have and may execute]
  po_name=$1
  po_dest=$2
  po_entry=$(lock_entry "$po_name")
  po_got=$(printf '%s\n' "$po_entry" | cut -f1)
  po_ver=$(printf '%s\n' "$po_entry" | cut -s -f2)
  po_int=$(printf '%s\n' "$po_entry" | cut -s -f3)
  po_url=$(printf '%s\n' "$po_entry" | cut -s -f4)
  case "$po_got" in
    many) die "provision-bundle-inputs: $po_name is in $LOCK at more than one version
  that txiki itself uses ($po_ver), and one node_modules/$po_name cannot be all of them.
  Refusing rather than picking one: the choice changes the bytes bundled into the engine." ;;
    patched) die "provision-bundle-inputs: $LOCK pins $po_name at $po_ver, with a pnpm patch
  over the published package. This only unpacks published ones, so what it put on disk
  would not be what the lockfile pins." ;;
  esac
  # pnpm omits the URL when it is the npm registry's usual one for this name and version.
  if [ -n "$po_ver" ] && [ -z "$po_url" ]; then
    po_url=https://registry.npmjs.org/$po_name/-/${po_name##*/}-$po_ver.tgz
  fi
  if [ -z "$po_ver" ] || [ -z "$po_url" ] || [ -z "$po_int" ]; then
    die "provision-bundle-inputs: $LOCK has no complete entry for $po_name
  (version='$po_ver' tarball='$po_url' integrity='$po_int').
  The gate derived this name from an import under src/js/**, so the pinned txiki
  checkout is expected to declare it. A name the lockfile does not carry cannot be
  pinned, and an unpinned fetch is not something this script will do."
  fi
  case "$po_int" in
    sha512-*) : ;;
    *) die "provision-bundle-inputs: $po_name's integrity in $LOCK is '$po_int', which is
  not the sha512-<base64> this verifies. Refusing rather than skipping the check." ;;
  esac
  po_tgz=$CACHE/$(printf '%s' "$po_name" | tr '/@' '__')-$po_ver.tgz

  if [ -n "$PLAN" ]; then
    printf 'plan %s %s %s %s\n' "$po_name" "$po_ver" "$po_url" "$po_int"
    return 0
  fi

  if on_disk "$po_dest" "$po_ver" && { [ -z "${3:-}" ] || [ -x "$po_dest/$3" ]; }; then return 0; fi

  require_hasher
  if [ -f "$po_tgz" ] && ! verify "$po_tgz" "$po_int"; then
    note "provision-bundle-inputs: cached $po_tgz does not match the sha512 $LOCK records — discarding and re-fetching."
    rm -f "$po_tgz"
  fi
  if [ ! -f "$po_tgz" ]; then
    if [ "${CLODE_OFFLINE:-}" = '1' ]; then
      die "provision-bundle-inputs: CLODE_OFFLINE=1 and $po_name@$po_ver is not in the
  cache at $po_tgz, so there is nothing to provision it from. Run online once to fill the
  cache, or unset CLODE_OFFLINE."
    fi
    mkdir -p "$CACHE"
    note "provision-bundle-inputs: fetching $po_name@$po_ver"
    fetch "$po_url" "$TMP/dl.tgz"
    if ! verify "$TMP/dl.tgz" "$po_int"; then
      die "provision-bundle-inputs: $po_url does not match the sha512 $LOCK records for
  $po_name@$po_ver.
    expected $(b64_to_hex "${po_int#sha512-}")
    got      $(hash_file "$TMP/dl.tgz")
  Refusing to use it. These bytes get bundled INTO the engine, so a digest that does not
  match the pin is a supply-chain finding, not a flake."
    fi
    mv "$TMP/dl.tgz" "$po_tgz"
  fi

  # Extract via an explicit gzip pipe and a `package/` move rather than
  # `tar --strip-components`, which busybox/old-BSD tar spell differently or not at all.
  # The move also PROVES the single-root assumption instead of assuming it.
  rm -rf "$TMP/x"
  mkdir -p "$TMP/x"
  gzip -dc < "$po_tgz" | (cd "$TMP/x" && tar -xf -) \
    || die "provision-bundle-inputs: could not unpack $po_tgz"
  [ -d "$TMP/x/package" ] || die "provision-bundle-inputs: $po_tgz does not have the single
  top-level 'package/' directory every npm tarball has — refusing to guess its layout."
  rm -rf "$po_dest"
  mkdir -p "$(dirname "$po_dest")" 2>/dev/null || :
  mv "$TMP/x/package" "$po_dest"
  printf 'provisioned %s@%s -> %s\n' "$po_name" "$po_ver" "$po_dest"
}

RC=0
for want in "$@"; do
  case "$want" in
    esbuild)
      tok=$(esbuild_platform || :)
      if [ -z "$tok" ]; then
        note "provision-bundle-inputs: no esbuild platform package for $(uname -s 2>/dev/null)/$(uname -m 2>/dev/null) (processor $(uname -p 2>/dev/null || :))."
        note "provision-bundle-inputs: esbuild publishes one prebuilt binary per platform and this host is not one of them; set CLODE_ESBUILD, or build the bundles on a host that is."
        RC=3
        continue
      fi
      dest=$DIR/node_modules/@esbuild/$tok
      provision_one "@esbuild/$tok" "$dest" bin/esbuild
      [ -z "$PLAN" ] || continue
      # what npm left there may lead to a copy inside its `esbuild` package, of any version
      if cmp -s "$dest/bin/esbuild" "$DIR/node_modules/.bin/esbuild"; then continue; fi
      chmod +x "$dest/bin/esbuild" 2>/dev/null || :
      # The end state a warm `npm install` leaves behind: .bin/esbuild IS the native
      # binary (esbuild's postinstall overwrites its JS wrapper with it), never a
      # `#!/usr/bin/env node` script — which is the whole reason a node-free host can use
      # it. ensureEsbuild and bundle-inputs-gate.cjs both look exactly here, so neither
      # needs to know this script exists.
      mkdir -p "$DIR/node_modules/.bin"
      rm -f "$DIR/node_modules/.bin/esbuild"
      ln -s "../@esbuild/$tok/bin/esbuild" "$DIR/node_modules/.bin/esbuild" 2>/dev/null \
        || cp "$dest/bin/esbuild" "$DIR/node_modules/.bin/esbuild"
      printf 'provisioned the bundler -> %s/node_modules/.bin/esbuild\n' "$DIR"
      ;;
    *)
      provision_one "$want" "$DIR/node_modules/$want"
      ;;
  esac
done
exit $RC
