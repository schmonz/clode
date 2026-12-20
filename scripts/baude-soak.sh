#!/bin/sh
# baude-soak.sh — run a command N times and count how each run came out. The reliability gate for baude: Claude
# Code under Blink must reach the expected result in at least 99 of 100 runs.
#
#   sh scripts/baude-soak.sh [-n N] [-t SECONDS] [-e EXPECT_RC] [-m EXPECT_REGEX] -o OUT.tsv -- CMD [ARGS...]
#
#   -n N            runs, sequential (default 1)
#   -t SECONDS      a run still going after this long is a hang (default 90)
#   -e EXPECT_RC    the exit code that counts as expected (default 0)
#   -m EXPECT_REGEX an ERE the run's combined stdout+stderr must match (default: none required)
#   -o OUT.tsv      one row per run: run<TAB>result<TAB>rc<TAB>seconds
#
# Results: ok (expected rc and regex), crash (rc >= 128: a signal), hang (timeout; the whole process group is
# killed with KILL and rc is recorded as 137), wrong (any other rc, or the regex did not match).
# Prints `soak: N=<n> ok=<a> crash=<b> hang=<c> wrong=<d>`; exits 0 if every run is ok, else 1.
#
# Portable POSIX sh (Ubuntu's dash, NetBSD's sh, macOS): no timeout(1), no setsid, no arrays. Each run's command
# gets its own process group from `set -m` in a subshell; a watcher kills that group on timeout, so a grandchild
# of CMD (Blink's children, say) cannot outlive a hung run. Where `set -m` is refused (dash with no controlling
# tty, e.g. over ssh) the watcher kills CMD's descendants found with ps instead; see kill_tree. Seconds are whole
# seconds (date +%s).
n=1; tmo=90; erc=0; re=; out=
while [ $# -gt 0 ]; do
  case $1 in
    -n) n=$2; shift 2 ;;
    -t) tmo=$2; shift 2 ;;
    -e) erc=$2; shift 2 ;;
    -m) re=$2; shift 2 ;;
    -o) out=$2; shift 2 ;;
    --) shift; break ;;
    *) echo "baude-soak: unknown option: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$out" ] || [ $# -eq 0 ]; then
  echo "usage: baude-soak.sh [-n N] [-t SECONDS] [-e EXPECT_RC] [-m EXPECT_REGEX] -o OUT.tsv -- CMD [ARGS...]" >&2
  exit 2
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/baude-soak.XXXXXX") || exit 2
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
: >"$out" || exit 2

# descendants PID: every descendant of PID, from one ps snapshot.
descendants() {
  ps -A -o pid= -o ppid= | awk -v root="$1" '
    { kid[NR] = $1; par[NR] = $2 }
    END {
      seen[root] = 1; grew = 1
      while (grew) {
        grew = 0
        for (i = 1; i <= NR; i++) if ((par[i] in seen) && !(kid[i] in seen)) { seen[kid[i]] = 1; print kid[i]; grew = 1 }
      }
    }'
}

# kill_tree PID: KILL PID and everything under it. Where job control is on, the whole process group goes too.
# Where it is not (dash with no controlling tty, as under ssh: `set -m` is refused), the tree is walked with ps:
# STOP it first and re-walk until it stops growing, so nothing forks away while we work, then KILL it all.
# A descendant already orphaned (reparented to init) before the walk is out of reach there.
kill_tree() {
  case $- in *m*) kill -s KILL -- "-$1" 2>/dev/null ;; esac
  all=$1; prev=
  while [ "$all" != "$prev" ]; do
    prev=$all
    kill -s STOP $all 2>/dev/null
    all="$1 $(descendants "$1" | tr '\n' ' ')"
  done
  kill -s KILL $all 2>/dev/null
}

# run_one: CMD in its own group (where `set -m` works), its combined output in $work/log, its rc in $work/rc,
# $work/hang if it timed out.
run_one() {
  rm -f "$work/rc" "$work/hang"
  (
    set -m 2>/dev/null
    "$@" >"$work/log" 2>&1 </dev/null &
    cpid=$!
    ( sleep "$tmo"; : >"$work/hang"; kill_tree "$cpid" ) &
    wpid=$!
    wait "$cpid"
    rc=$?
    kill_tree "$wpid"
    case $- in *m*) kill -s KILL -- "-$cpid" 2>/dev/null ;; esac
    echo "$rc" >"$work/rc"
  ) 2>/dev/null
}

ok=0; crash=0; hang=0; wrong=0
i=1
while [ "$i" -le "$n" ]; do
  t0=$(date +%s)
  run_one "$@"
  t1=$(date +%s)
  rc=$(cat "$work/rc" 2>/dev/null)
  [ -n "$rc" ] || rc=1
  if [ -f "$work/hang" ]; then
    res=hang; rc=137; hang=$((hang + 1))
  elif [ "$rc" -ge 128 ]; then
    res=crash; crash=$((crash + 1))
  elif [ "$rc" -ne "$erc" ]; then
    res=wrong; wrong=$((wrong + 1))
  elif [ -n "$re" ] && ! grep -E -q -e "$re" "$work/log"; then
    res=wrong; wrong=$((wrong + 1))
  else
    res=ok; ok=$((ok + 1))
  fi
  printf '%s\t%s\t%s\t%s\n' "$i" "$res" "$rc" "$((t1 - t0))" >>"$out"
  i=$((i + 1))
done

echo "soak: N=$n ok=$ok crash=$crash hang=$hang wrong=$wrong"
[ "$ok" -eq "$n" ]
