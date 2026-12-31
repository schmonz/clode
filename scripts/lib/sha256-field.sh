# sha256-field.sh — sourced (`. scripts/lib/sha256-field.sh`), never run: the sha256 tools scripts/build/bootstrap-engine.sh
# and scripts/build/fetch-musl-loader.sh try, in order, and where each prints its digest. POSIX sh, and pure shell: no
# awk, grep or tr, because bootstrap-engine.sh runs where those are the legacy ones (Solaris /usr/bin, see there).
#
# SHA256_HASHERS: one entry per line, "FIELD COMMAND...": the command is run as `COMMAND FILE`, and FIELD says which
# word of its first line of output is the digest. Each tool's single-file output, MEASURED with a file whose path has
# a space (baude-arm64-drop/openbsd/report-tw2-*.txt, tw2/hashers-*.txt, tw2/digest-mac.txt):
#   sha256sum (GNU coreutils 9.4), shasum -a 256 (Darwin 13, Ubuntu 24.04, NetBSD pkgsrc): "HEX  FILE"  -> first
#   sha256 -q (OpenBSD 8.0, NetBSD 11.1): "HEX"                                                       -> first
#   openssl dgst -sha256: "SHA2-256(FILE)= HEX" (OpenSSL 3.0, 3.5), "SHA256(FILE)= HEX" (LibreSSL 4.4)  -> last
#   cksum -a sha256 (OpenBSD 8.0, NetBSD 11.1, GNU coreutils 9.4): "SHA256 (FILE) = HEX"              -> last
#   digest sha256 (pkgsrc digest-20220214 on Darwin 13; its usage is "digest algorithm [file...]"):
#     "SHA256 (FILE) = HEX"                                                                            -> last
#   digest -a sha256 (Solaris): the bare HEX, as CI run 35535250926 recorded it (test/build/bootstrap-engine.test.cjs);
#     not measured here, UNVERIFIED                                                                    -> first
# (pkgsrc's digest also answers `digest -a sha256`, after "digest: illegal option -- a" on stderr; NetBSD 11.1 and
# OpenBSD 8.0 have no digest at all.) FILE can hold a word of 64 hex digits (a temp dir, a cache keyed by digest), so
# the digest is read from its field, never searched for.
SHA256_HASHERS='first sha256sum
first shasum -a 256
first sha256 -q
last openssl dgst -sha256
last cksum -a sha256
last digest sha256
first digest -a sha256'

# sha256_field FIELD TEXT: prints the digest in the first line of TEXT, at FIELD: `first` word, `last` word, or
# `either` (the first if it is a digest, else the last: for a tool named by the user, whose format is not known).
# A word that is not 64 lowercase hex digits is no digest: prints nothing, returns 1. Words are split on blanks only.
# Every `case` word is quoted (bootstrap-engine.sh says why).
sha256_field() {
  sf_line=${2%%"
"*}
  sf_ifs=$IFS
  IFS=' 	'
  set -f
  # shellcheck disable=SC2086
  set -- "$1" $sf_line
  set +f
  IFS=$sf_ifs
  sf_pos=$1
  shift
  if [ "$#" -eq 0 ]; then return 1; fi
  sf_first=$1
  eval "sf_last=\${$#}"
  case "$sf_pos" in
    first) sha256_word "$sf_first" ;;
    last) sha256_word "$sf_last" ;;
    either) sha256_word "$sf_first" || sha256_word "$sf_last" ;;
    *) return 1 ;;
  esac
}

sha256_word() {
  case "${#1}" in 64) ;; *) return 1 ;; esac
  case "$1" in *[!0-9a-f]*) return 1 ;; esac
  printf '%s\n' "$1"
}
