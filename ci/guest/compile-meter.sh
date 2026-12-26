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
# It only observes. A tool this guest lacks is named and passed over. A tool that hangs is killed at a time limit, and given
# up on a second later if even that does not end it (one waiting in the kernel, on a wedged filesystem). Nothing the meter
# starts holds the step's stdout, because ssh waits for every process that does; the meter's own shell does, and it is
# killed outright if it has not ended 5 s after the compile.
# POSIX sh, for a dozen guests: no `local`, no awk -v (Solaris), no mktemp.

guest_compile_now() { # seconds; empty where date(1) has no %s
  case "$(date +%s 2>/dev/null)" in ''|*[!0-9]*) ;; *) date +%s ;; esac
}

# LIMIT-SECONDS COMMAND...: runs it with its output in $gcm_out and its status in $gcm_tool_rc, 137 when it did not finish.
# What is waited for is a shell around the tool, never the tool: that shell can always be killed.
guest_compile_bounded() {
  gcm_limit=${CLODE_METER_TOOL_SECONDS:-$1}; shift    # the third test knob
  # a file of its own each time: a tool that was given up on may still write to its old one
  gcm_n=$((${gcm_n:-0} + 1)); gcm_out="$gcm_dir/out.$gcm_n"
  : >"$gcm_out"    # before the watcher looks for it
  (
    exec >"$gcm_out" 2>&1 </dev/null
    "$@" &
    echo "$!" >"$gcm_dir/tool"
    wait "$!" 2>/dev/null
  ) &
  gcm_kid=$!
  # The watcher looks, once a second, whether there is still something to kill. Not stopped by a signal: ksh93 can lose one
  # that comes as the watcher starts, which then lives to its limit and kills numbers that are no longer the tool's.
  (
    exec >/dev/null 2>&1 </dev/null
    gcm_left=$gcm_limit
    while [ "$gcm_left" -gt 0 ]; do
      sleep 1; gcm_left=$((gcm_left - 1))
      [ -f "$gcm_out" ] && [ ! -f "$gcm_out.done" ] || exit 0
    done
    : >"$gcm_out.hung"    # not told from the status: ksh93, which is Solaris's sh, has its own for a killed process
    read -r gcm_tool_pid <"$gcm_dir/tool"
    kill -9 "$gcm_tool_pid"
    sleep 1
    [ -f "$gcm_out" ] && [ ! -f "$gcm_out.done" ] || exit 0
    kill -9 "$gcm_kid"
  ) &
  gcm_tool_rc=0
  wait "$gcm_kid" 2>/dev/null || gcm_tool_rc=$?
  : >"$gcm_out.done"
  # finished: its number may be another process's by the time the meter is told to stop
  gcm_kid=''; rm -f "$gcm_dir/tool"
  [ ! -f "$gcm_out.hung" ] || gcm_tool_rc=137
}

# LIMIT-SECONDS LABEL COMMAND...: the command's output (its first 2000 lines), once it has ended or been given up on.
guest_compile_run() {
  gcm_most=$1; gcm_label=$2; shift 2
  if ! command -v "$1" >/dev/null 2>&1; then echo "guest: [$gcm_label] this guest has no $1"; return 0; fi
  guest_compile_bounded "$gcm_most" "$@"
  echo "guest: [$gcm_label] exit $gcm_tool_rc$([ "$gcm_tool_rc" -ne 137 ] || echo " (killed after $gcm_limit s)")"
  sed -n '1,2000p' "$gcm_out"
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
    guest_compile_bounded 10 "$gcm_tool" --version
    if [ "$gcm_tool_rc" -eq 137 ]; then gcm_v="--version did not finish in $gcm_limit s"; else gcm_v=$(sed -n 1p "$gcm_out"); fi
    echo "$gcm_tool ($(command -v "$gcm_tool")): $gcm_v"
  done
  # whole, not only what the leg asked for: libc and the linker are packages too on some of these
  guest_compile_run 60 'installed packages' guest_compile_package_list
  echo "::endgroup::"
}

# pid, ppid and uid first; the kernel's wait channel where ps has one. THE LOG IS PUBLIC, and `ps -e` prints every process's
# environment on the BSDs (every process, elsewhere): no system may be given -e here, and one this does not know gets only
# POSIX options and columns, but for uid. Arguments are printed; of the other tools used here (ptree, prstat, pstack,
# pflags, pfiles, procstat -kk) none prints an environment (pargs -e and procstat -e would).
guest_compile_ps() {
  case "$(uname -s)" in
    SunOS) ps -A -o pid -o ppid -o uid -o s -o etime -o time -o wchan -o args ;;
    FreeBSD|MidnightBSD|NetBSD|OpenBSD)
      ps -A -ww -o pid -o ppid -o uid -o state -o etime -o time -o wchan -o command || ps -A -ww -o pid -o ppid -o uid -o command || ps -A -ww ;;
    DragonFly) # no etime
      ps -A -ww -o pid -o ppid -o uid -o state -o start -o time -o wchan -o command || ps -A -ww -o pid -o ppid -o uid -o command || ps -A -ww ;;
    Haiku) ps -a ;;   # columns it does not know come out blank, with exit 0; team name first, so no pid is read from it
    *) ps -A -o pid -o ppid -o uid -o args || ps -A ;;
  esac
}

# The compile's processes, most certain first: every descendant of the guest script; every process whose arguments name the
# build or the checkout; and then every process of the script's user whose parent is 1. The last two are for a child left
# behind by its parent, which is no descendant any more and can still hold a pipe open; illumos ps cuts arguments at 80
# characters, so they may not get as far as the build. (A guest whose script runs as root adds its daemons, at the end,
# under the dump's limit.) Not the meter's own; and not the script's ancestors nor any sshd: some of the tools stop the
# process they look at, and one of those carries this step.
guest_compile_pids() {
  gcm_meter=$(cat "$gcm_dir/meter" 2>/dev/null || :)
  gcm_uid=$(id -u 2>/dev/null || :)
  gcm_spared=" 1 "; gcm_child=$$; gcm_more=1
  while [ "$gcm_more" = 1 ]; do
    gcm_more=0
    while read -r gcm_pid gcm_ppid gcm_rest; do
      [ "$gcm_pid" = "$gcm_child" ] || continue
      case "$gcm_ppid" in ''|*[!0-9]*) break ;; esac
      case "$gcm_spared" in *" $gcm_ppid "*) break ;; esac
      gcm_spared="$gcm_spared$gcm_ppid "; gcm_child=$gcm_ppid; gcm_more=1
      break
    done <"$gcm_dir/ps"
  done
  gcm_pids=" $$ "
  for gcm_orphans in no yes; do
    gcm_more=1
    while [ "$gcm_more" = 1 ]; do
      gcm_more=0
      while read -r gcm_pid gcm_ppid gcm_owner gcm_rest; do
        case "$gcm_pid$gcm_ppid" in ''|*[!0-9]*) continue ;; esac
        [ "$gcm_pid" != "$gcm_meter" ] && [ "$gcm_ppid" != "$gcm_meter" ] || continue
        case "$gcm_pids$gcm_spared" in *" $gcm_pid "*) continue ;; esac
        case "$gcm_rest" in *sshd*) continue ;; esac
        case "$gcm_pids" in *" $gcm_ppid "*) gcm_pids="$gcm_pids$gcm_pid "; gcm_more=1; continue ;; esac
        case "$gcm_rest" in *"$gcm_build"*|*"$PWD"*) gcm_pids="$gcm_pids$gcm_pid "; gcm_more=1; continue ;; esac
        if [ "$gcm_orphans" = yes ] && [ "$gcm_ppid" = 1 ] && [ "$gcm_owner" = "$gcm_uid" ]; then
          gcm_pids="$gcm_pids$gcm_pid "; gcm_more=1
        fi
      done <"$gcm_dir/ps"
    done
  done
  echo "$gcm_pids"
}

guest_compile_newest_files() { find "$gcm_build" -type f -exec ls -lt {} + | sed -n '1,25p'; }

guest_compile_dump() {
  echo "guest: engine.compile has not finished after $1: what it is doing"
  gcm_dump_t0=$(guest_compile_now)
  guest_compile_run 20 'processes' guest_compile_ps
  cp "$gcm_out" "$gcm_dir/ps" 2>/dev/null || :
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

guest_compile_newest_object() { # COUNT NEWEST, of the paths in $gcm_objects
  gcm_newest=''; gcm_count=0
  while read -r gcm_o; do
    gcm_count=$((gcm_count + 1))
    if [ -z "$gcm_newest" ] || [ "$gcm_o" -nt "$gcm_newest" ]; then gcm_newest=$gcm_o; fi
  done <"$gcm_objects"
  echo "$gcm_count ${gcm_newest:-none yet in $gcm_build}"
}

# Everything here that asks the system something is bounded: this line comes before the dump, and must not cost it.
guest_compile_line() {
  guest_compile_bounded 10 find "$gcm_build" -type f -name '*.o'
  gcm_objects=$gcm_out
  # find's other failures are files that a running compile removed under it
  [ "$gcm_tool_rc" -eq 137 ] || guest_compile_bounded 10 guest_compile_newest_object
  if [ "$gcm_tool_rc" -eq 137 ]; then
    gcm_line="object files not counted (find did not finish in $gcm_limit s)"
  else
    read -r gcm_count gcm_newest <"$gcm_out"
    gcm_line="$gcm_count object files (+$((gcm_count - gcm_last)) since the last report), newest: $gcm_newest"
    gcm_last=$gcm_count
  fi
  guest_compile_bounded 10 uptime
  if [ "$gcm_tool_rc" -eq 137 ]; then gcm_load="not reported (uptime did not finish in $gcm_limit s)"; else
    gcm_load=$(sed -n 's/.*load average[s]*: *//p' "$gcm_out")
  fi
  echo "guest: engine.compile still running after $1; load ${gcm_load:-not reported}; $gcm_line"
}

guest_compile_meter() {
  set +e
  gcm_kid=''; gcm_last=0; gcm_ticks=0
  trap - EXIT
  # removing `meter` says that it has ended (guest_compile_ended)
  trap 'exec 2>/dev/null
    if [ -f "$gcm_dir/tool" ]; then read -r gcm_tool_pid <"$gcm_dir/tool"; kill -9 "$gcm_tool_pid"; fi
    kill $gcm_kid; rm -f "$gcm_dir/meter"; exit 0' TERM
  # `kill -0 $$`: with the guest script gone there is nothing to report on
  while kill -0 "$$" 2>/dev/null; do
    sleep "$gcm_every" >/dev/null 2>&1 </dev/null &
    gcm_kid=$!
    wait "$gcm_kid"
    gcm_kid=''
    gcm_ticks=$((gcm_ticks + 1))
    gcm_now=$(guest_compile_now)
    if [ -n "$gcm_now" ] && [ -n "$gcm_t0" ]; then gcm_s=$((gcm_now - gcm_t0)); else gcm_s=$((gcm_ticks * gcm_every)); fi
    rm -f "$gcm_dir"/out.*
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
  gcm_every=${CLODE_METER_SECONDS:-60}          # two of the test knobs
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
  kill "$gcm_meter" 2>/dev/null || :
  # Not waited for. It ends at once, unless something it runs itself is stuck; after 5 s it is killed outright, so that is
  # the longest it can hold the step's stdout. This watcher holds none of it.
  (
    exec >/dev/null 2>&1 </dev/null
    trap - EXIT
    for gcm_nap in 1 2 3 4 5; do [ -f "$gcm_dir/meter" ] || break; sleep 1; done
    [ ! -f "$gcm_dir/meter" ] || kill -9 "$gcm_meter"
    rm -rf "$gcm_dir"
  ) &
  gcm_now=$(guest_compile_now)
  echo "guest: engine.compile ended (exit $1) after $((${gcm_now:-0} - ${gcm_t0:-0})) s"
}
