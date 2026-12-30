#!/bin/sh
# Run in a fresh Linux x64 fixture build, with an absolute Blink path.
set -eu
: "${BLINK:?set BLINK to the Blink binary}"
unset BLINK_LIFT BLINK_LIFT_EXPECTED BLINK_LIFT_TRACE BLINK_LIFT_SEEN
check_litmus() {
  awk 'NF != 6 || names[$1]++ || ($2 != "never" && $2 != "may") ||
       $3 != "rounds" || $4 !~ /^[0-9]+$/ || !$4 || $4 % 4096 ||
       $5 != "seen" || $6 !~ /^[0-9]+$/ || $6 > $4 ||
       ($2 == "never" && $6 != 0) {exit 1}
       {print $1, $2}
       END {if (NR != 38) exit 1}' "$1"
}
for n in hard vec litmus; do
  set --
  if test "$n" = litmus; then set -- 100; fi
  timeout 120 "./$n" "$@" >"$n.native" 2>"$n.native.err"
  for mode in jit interpreter; do
    (
      if test "$mode" = interpreter; then set -- -j "./$n" "$@"
      else set -- "./$n" "$@"
      fi
      timeout 360 "$BLINK" -m -L "$n.$mode.log" "$@" >"$n.$mode" 2>"$n.$mode.err"
      if test "$n" = litmus; then
        check_litmus "$n.native" >"$n.expected"
        check_litmus "$n.$mode" >"$n.$mode.cases"
        diff -u "$n.expected" "$n.$mode.cases"
      else
        diff -u "$n.native" "$n.$mode"
      fi
      printf '%s %s passed, %s lines\n' "$n" "$mode" "$(wc -l <"$n.$mode")"
    )
  done
done
