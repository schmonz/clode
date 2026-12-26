#!/bin/sh
# Sourced by the guest script around the in-guest `./build.sh --only engine.compile` (.github/actions/build-leg), so that
# a compile that does not finish says where it is while it is still running.
#
# WHY HERE, IN THE GUEST'S SHELL: the compile runs under the bootstrap engine, which hands a child's output to the parent
# only when the child exits, at every level (build-graph.cjs, build-tjs.cjs). A compile that never ends therefore printed
# nothing: omnios-amd64 was silent for 26 minutes and then cancelled, in CI 51849239267 and 51876838248, against 85-134 s
# for every earlier cold compile. A heartbeat printed from inside those programs would be held back the same way.
#
# guest_compile_versions     what this guest has installed (guest packages are unpinned), before the compile
# guest_compile_meter_start  every 60 s: elapsed time, load, object files and the newest one; at 8 and 16 minutes a dump:
#                            processes, what is running on the CPUs, the newest files, and the stacks and open files of
#                            the compile's processes. It is printed as it is taken: a job cancelled at its limit prints
#                            nothing afterwards.
# guest_compile_ended RC     stops the meter and says how the compile ended. The meter's EXIT trap calls it on a failure.
#
# It only observes. A tool this guest lacks is named and passed over; a tool that hangs is killed after a time limit; and
# nothing the meter starts keeps the step's stdout, because ssh waits for every process that holds it.
# POSIX sh, for a dozen guests: no `local`, no awk -v (Solaris), no mktemp.

guest_compile_now() { # seconds; empty where date(1) has no %s
  case "$(date +%s 2>/dev/null)" in ''|*[!0-9]*) ;; *) date +%s ;; esac
}

# LIMIT-SECONDS LABEL COMMAND...: the command's output (its first 2000 lines), once it has ended or been killed.
guest_compile_run() {
  gcm_limit=$1; gcm_label=$2; shift 2
  if ! command -v "$1" >/dev/null 2>&1; then echo "guest: [$gcm_label] this guest has no $1"; return 0; fi
  "$@" >"$gcm_dir/out" 2>&1 </dev/null &
  gcm_kid=$!
  ( exec >/dev/null 2>&1; sleep "$gcm_limit"; kill -9 "$gcm_kid" ) &
  gcm_killer=$!
  gcm_tool_rc=0
  wait "$gcm_kid" 2>/dev/null || gcm_tool_rc=$?
  kill "$gcm_killer" 2>/dev/null || :
  wait "$gcm_killer" 2>/dev/null || :   # reaped here, or bash reports it as "Terminated"
  echo "guest: [$gcm_label] exit $gcm_tool_rc$([ "$gcm_tool_rc" -ne 137 ] || echo " (killed after $gcm_limit s)")"
  sed -n '1,2000p' "$gcm_dir/out"
}

guest_compile_package_list() {
  case "$(uname -s)" in
    SunOS) pkg list -Hv ;;
    FreeBSD|DragonFly) pkg info ;;
    NetBSD|OpenBSD) PATH="$PATH:/usr/pkg/sbin:/usr/sbin" pkg_info ;;
    MidnightBSD) mport list ;;
    Haiku) ls /boot/system/packages ;;
    *) echo "no package list known for $(uname -s)" ;;
  esac
}

guest_compile_versions() {
  gcm_dir="${TMPDIR:-/tmp}/clode-compile-meter.$$"
  mkdir -p "$gcm_dir" || return 0
  echo "::group::guest: installed versions before the compile"
  uname -a
  for gcm_tool in cc gcc cmake gmake make node git; do
    command -v "$gcm_tool" >/dev/null 2>&1 || continue
    echo "$gcm_tool ($(command -v "$gcm_tool")): $("$gcm_tool" --version 2>&1 </dev/null | sed -n 1p)"
  done
  # whole, not only what the leg asked for: libc and the linker are packages too on some of these
  guest_compile_run 60 'installed packages' guest_compile_package_list
  echo "::endgroup::"
}

guest_compile_ps() { # pid and ppid first; the kernel's wait channel where ps has one
  case "$(uname -s)" in
    SunOS) ps -A -o pid -o ppid -o s -o etime -o time -o wchan -o args ;;
    *) ps -A -ww -o pid -o ppid -o state -o etime -o time -o wchan -o command 2>/dev/null || ps -ef 2>/dev/null || ps ;;
  esac
}

# The compile's processes: every descendant of the guest script, and every process whose arguments name the build or the
# checkout (a child left behind by its parent is no descendant any more, and can still hold a pipe open). Not the meter's.
guest_compile_pids() {
  gcm_meter=$(cat "$gcm_dir/meter" 2>/dev/null || :)
  gcm_pids=" $$ "; gcm_more=1
  while [ "$gcm_more" = 1 ]; do
    gcm_more=0
    while read -r gcm_pid gcm_ppid gcm_rest; do
      case "$gcm_pid$gcm_ppid" in ''|*[!0-9]*) continue ;; esac
      [ "$gcm_pid" != "$gcm_meter" ] && [ "$gcm_ppid" != "$gcm_meter" ] || continue
      case "$gcm_pids" in *" $gcm_pid "*) continue ;; esac
      case "$gcm_pids" in *" $gcm_ppid "*) gcm_pids="$gcm_pids$gcm_pid "; gcm_more=1; continue ;; esac
      case "$gcm_rest" in *"$gcm_build"*|*"$PWD"*) gcm_pids="$gcm_pids$gcm_pid "; gcm_more=1 ;; esac
    done <"$gcm_dir/ps"
  done
  echo "$gcm_pids"
}

guest_compile_newest_files() { find "$gcm_build" -type f -exec ls -lt {} + | sed -n '1,25p'; }

guest_compile_dump() {
  echo "guest: engine.compile has not finished after $1: what it is doing"
  gcm_dump_t0=$(guest_compile_now)
  guest_compile_run 20 'processes' guest_compile_ps
  cp "$gcm_dir/out" "$gcm_dir/ps" 2>/dev/null || :
  guest_compile_run 20 "newest files in $gcm_build" guest_compile_newest_files
  if [ "$(uname -s)" = SunOS ]; then
    guest_compile_run 20 'process tree' ptree "$$"
    guest_compile_run 20 'on the CPUs' prstat -c -n 15 1 2
  fi
  gcm_seen=0
  for gcm_p in $(guest_compile_pids); do
    [ "$gcm_p" != "$$" ] || continue
    # so many slow tools must not stop the once-a-minute line for long
    gcm_t=$(guest_compile_now); gcm_seen=$((gcm_seen + 1))
    if [ "$gcm_seen" -gt 40 ] || [ $((${gcm_t:-0} - ${gcm_dump_t0:-0})) -gt 120 ]; then
      echo "guest: no more processes examined in this dump (40, or 2 minutes)"; break
    fi
    case "$(uname -s)" in
      SunOS)
        guest_compile_run 10 "stack of $gcm_p" pstack "$gcm_p"
        guest_compile_run 10 "system call of $gcm_p" pflags "$gcm_p"
        guest_compile_run 10 "open files of $gcm_p" pfiles "$gcm_p" ;;
      FreeBSD|DragonFly|MidnightBSD)
        guest_compile_run 10 "kernel stack of $gcm_p" procstat -kk "$gcm_p" ;;
      *) guest_compile_run 10 "stack of $gcm_p" pstack "$gcm_p" ;;
    esac
  done
  echo "guest: end of the dump at $1"
}

guest_compile_line() {
  find "$gcm_build" -type f -name '*.o' >"$gcm_dir/objects" 2>/dev/null </dev/null || :
  gcm_newest=''; gcm_count=0
  while read -r gcm_o; do
    gcm_count=$((gcm_count + 1))
    if [ -z "$gcm_newest" ] || [ "$gcm_o" -nt "$gcm_newest" ]; then gcm_newest=$gcm_o; fi
  done <"$gcm_dir/objects"
  gcm_load=$(uptime 2>/dev/null </dev/null | sed -n 's/.*load average[s]*: *//p')
  echo "guest: engine.compile still running after $1; load ${gcm_load:-not reported}; $gcm_count object files (+$((gcm_count - gcm_last)) since the last report), newest: ${gcm_newest:-none yet in $gcm_build}"
  gcm_last=$gcm_count
}

guest_compile_meter() {
  set +e
  gcm_kid=''; gcm_killer=''; gcm_last=0; gcm_ticks=0
  trap - EXIT
  trap 'kill $gcm_kid $gcm_killer 2>/dev/null; exit 0' TERM
  # `kill -0 $$`: with the guest script gone there is nothing to report on
  while kill -0 "$$" 2>/dev/null; do
    sleep "$gcm_every" >/dev/null 2>&1 </dev/null &
    gcm_kid=$!
    wait "$gcm_kid"
    gcm_ticks=$((gcm_ticks + 1))
    gcm_now=$(guest_compile_now)
    if [ -n "$gcm_now" ] && [ -n "$gcm_t0" ]; then gcm_s=$((gcm_now - gcm_t0)); else gcm_s=$((gcm_ticks * gcm_every)); fi
    guest_compile_line "$((gcm_s / 60))m$((gcm_s % 60))s"
    # shellcheck disable=SC2086 # a list
    set -- $gcm_dumps
    if [ -n "${1:-}" ] && [ "$gcm_s" -ge "$1" ]; then
      shift; gcm_dumps="$*"
      guest_compile_dump "$((gcm_s / 60))m$((gcm_s % 60))s"
    fi
  done
}

guest_compile_meter_start() {
  gcm_every=${CLODE_METER_SECONDS:-60}          # the two test knobs
  gcm_dumps=${CLODE_METER_DUMPS:-480 960}
  # scripts/build-tjs.cjs buildRoot
  gcm_build="${CLODE_TJS_BUILD:-${CLODE_TJS_LOCAL_ROOT:-${TMPDIR:-/tmp}}/clode-tjs-build}"
  gcm_dir="${TMPDIR:-/tmp}/clode-compile-meter.$$"
  mkdir -p "$gcm_dir" || { echo "guest: no compile meter: cannot make $gcm_dir"; return 0; }
  gcm_t0=$(guest_compile_now)
  guest_compile_meter &
  gcm_meter=$!
  echo "$gcm_meter" >"$gcm_dir/meter"
  # the compile's own status is the script's, whatever the meter does
  trap 'gcm_rc=$?; guest_compile_ended "$gcm_rc" || :; exit "$gcm_rc"' EXIT
}

guest_compile_ended() {
  trap - EXIT
  [ -n "${gcm_meter:-}" ] || return 0
  # not waited for: a meter that will not go must not hold the job
  kill "$gcm_meter" 2>/dev/null || :
  gcm_now=$(guest_compile_now)
  echo "guest: engine.compile ended (exit $1) after $((${gcm_now:-0} - ${gcm_t0:-0})) s"
  rm -rf "$gcm_dir" 2>/dev/null || :
}
