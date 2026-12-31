#!/bin/sh
# baude-soak.sh — run a command N times and count how each run came out. The reliability gate for baude: Claude
# Code under Blink must reach the expected result in at least 99 of 100 runs.
#
#   sh scripts/probe/baude-soak.sh [-n N] [-t SECONDS] [-e EXPECT_RC] [-m EXPECT_REGEX] -o OUT.tsv -- CMD [ARGS...]
#
#   -n N            runs, sequential (default 1)
#   -t SECONDS      a run still going after this long is a hang (default 90)
#   -e EXPECT_RC    the exit code that counts as expected (default 0)
#   -m EXPECT_REGEX an ERE the run's combined stdout+stderr must match (default: none required)
#   -o OUT.tsv      one row per run: run<TAB>result<TAB>rc<TAB>seconds
#
# Results: ok (expected rc and regex), crash (rc >= 128: a signal), hang (timeout; CMD and every descendant are
# killed with KILL and rc is recorded as 137), wrong (any other rc, or the regex did not match).
# After every run, whatever its result, the run's leftover processes are killed (see sweep; not on macOS).
# Prints `soak: N=<n> ok=<a> crash=<b> hang=<c> wrong=<d>`; exits 0 if every run is ok, else 1.
#
# Portable POSIX sh (Ubuntu's dash, NetBSD's sh, macOS): no timeout(1), no setsid, no arrays, and no job control:
# `set -m` is not used, because it cannot be trusted to mean anything (NetBSD's sh accepts it without a tty, then gives
# the child no process group of its own, and its `wait` returns when the child is merely STOPped). A watcher kills the
# tree of CMD on timeout, found with ps (see kill_tree).
# Seconds: whole seconds, rounded, from /proc/uptime where it is readable (Linux; NetBSD's procfs), a clock that a
# wall-clock step does not move (per kernel source; not measured with a real clock step: UNVERIFIED). Elsewhere (macOS)
# from date +%s, where a step can show; a negative difference is recorded as 0.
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

# kill_tree PID: KILL PID and everything under it. STOP it first and re-walk until the tree stops growing, so nothing
# forks away while we work, then KILL it all. A descendant already orphaned (reparented to init) before the walk is out
# of reach. PID may be a command that exec'd in place (`sh -c 'exec sleep 30'`): it is in the list itself.
kill_tree() {
  all=$1; prev=; stopped=
  while [ "$all" != "$prev" ]; do
    prev=$all
    kill -s STOP $all 2>/dev/null
    stopped="$stopped $all"
    all="$1 $(descendants "$1" | tr '\n' ' ')"
  done
  kill -s KILL $all 2>/dev/null
  cont_rest "$stopped" "$all"
}

# cont_rest STOPPED FINAL: CONT every pid in STOPPED that is not in FINAL. A listed pid can exit and be reused by an
# unrelated process before the next STOP; that process is not in the final set, so it is not KILLed: it must not be
# left stopped either.
cont_rest() {
  rest=
  for p in $1; do
    case " $2 " in *" $p "*) ;; *) rest="$rest $p" ;; esac
  done
  [ -z "$rest" ] || kill -s CONT $rest 2>/dev/null
}

# now: a clock reading in hundredths of a second (see the header).
now() {
  if [ -r /proc/uptime ]; then awk '{ printf "%d\n", $1 * 100 }' /proc/uptime; else echo "$(date +%s)00"; fi
}

# env_pids VALUE: the pids of the processes whose environment holds BAUDE_SOAK_RUN=VALUE, read the way $envhow says
# (proc: /proc/<pid>/environ; ps-e: NetBSD's ps -e, which appends the environment). ps-e matches arguments as well as
# the environment; the marker is matched as one string that awk's own arguments do not contain, so the awk does not
# find itself.
env_pids() {
  case $envhow in
    proc) grep -l -a -F -e "BAUDE_SOAK_RUN=$1" /proc/[0-9]*/environ 2>/dev/null | sed 's|^/proc/||; s|/environ$||' ;;
    ps-e) ps -A -e -ww -o pid= -o command= 2>/dev/null |
      awk -v a=BAUDE_SOAK_RUN= -v b="$1" 'index($0, a b) { print $1 }' ;;
  esac
}

# Which way of reading another process's environment works here: the first that finds a probe process carrying a
# marker. None (envhow empty) means no sweep, said once on stderr. The probe is the sh that echoes its own pid: it
# carries the marker from its exec on, so the probe cannot race it.
# macOS gets no sweep: its ps -E shows the environment (measured with a probe, read-only), but a sweep there has not
# been exercised, and macOS is not a soak host.
envhow=
probe="${work##*/}-probe"
case $(uname -s) in Darwin) hows= ;; *) hows="proc ps-e" ;; esac
for how in $hows; do
  pp=$(BAUDE_SOAK_RUN=$probe sh -c 'echo $$; exec sleep 30 >/dev/null 2>&1' &)
  envhow=$how
  found=$(env_pids "$probe")
  kill -s KILL "$pp" 2>/dev/null
  [ -n "$pp" ] && [ "$found" = "$pp" ] && break
  envhow=
done
if [ -z "$envhow" ]; then
  if [ -z "$hows" ]; then why="not done on $(uname -s)"
  else why="no way to read other processes' environments found (tried: $hows)"; fi
  echo "baude-soak: no orphan sweep ($why): a run's leftover processes are not killed" >&2
fi

# sweep VALUE: KILL every process carrying BAUDE_SOAK_RUN=VALUE: CMD's descendants, orphaned or not, since each inherits
# the environment (one that drops or changes the variable escapes). STOP them and re-read until the set stops changing,
# so none forks away meanwhile, then KILL. VALUE is unique to the run, and this script never carries it, so the sweep
# reaches nothing outside the run. A pid STOPped but not in the final set (reused meanwhile) is CONTinued.
sweep() {
  [ -n "$envhow" ] || return 0
  sall=; sprev=x; sstopped=
  while [ "$sall" != "$sprev" ]; do
    sprev=$sall
    [ -z "$sall" ] || kill -s STOP $sall 2>/dev/null
    sstopped="$sstopped $sall"
    sall=$(env_pids "$1" | sort -n | tr '\n' ' ')
  done
  [ -z "$sall" ] || kill -s KILL $sall 2>/dev/null
  cont_rest "$sstopped" "$sall"
}

# run_one MARK CMD...: CMD with BAUDE_SOAK_RUN=MARK in its environment, its combined output in $work/log, its rc in
# $work/rc, $work/hang if it timed out.
run_one() {
  mark=$1; shift
  rm -f "$work/rc" "$work/hang"
  (
    BAUDE_SOAK_RUN=$mark "$@" >"$work/log" 2>&1 </dev/null &
    cpid=$!
    ( sleep "$tmo"; : >"$work/hang"; kill_tree "$cpid" ) &
    wpid=$!
    wait "$cpid"
    rc=$?
    # A timed-out run: let the watcher finish its KILL (it may be what woke us, by STOPping CMD), do not cut it short.
    if [ -f "$work/hang" ]; then wait "$wpid"; else kill_tree "$wpid"; fi
    echo "$rc" >"$work/rc"
  ) 2>/dev/null
}

ok=0; crash=0; hang=0; wrong=0
i=1
while [ "$i" -le "$n" ]; do
  # The marker has one length for every run (the work dir's name is fixed-length), so it moves every run's environment
  # by the same bytes (the online soak sweeps stack layouts through PAD).
  mark="${work##*/}-$(printf %06d "$i")"
  t0=$(now)
  run_one "$mark" "$@"
  t1=$(now)
  sweep "$mark"
  secs=$(( (t1 - t0 + 50) / 100 )); [ "$secs" -ge 0 ] || secs=0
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
  printf '%s\t%s\t%s\t%s\n' "$i" "$res" "$rc" "$secs" >>"$out"
  i=$((i + 1))
done

echo "soak: N=$n ok=$ok crash=$crash hang=$hang wrong=$wrong"
[ "$ok" -eq "$n" ]
