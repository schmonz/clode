#!/bin/sh
# Run in a fresh Linux x64 fixture build, with an absolute Blink path.
set -eu
: "${BLINK:?set BLINK to the Blink binary}"
unset BLINK_LIFT BLINK_LIFT_EXPECTED BLINK_LIFT_TRACE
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
        awk 'NF != 6 || $3 != "rounds" || $4 < 1 || $5 != "seen" || ($2 == "never" && $6 != 0) {exit 1}
             END {if (NR != 38) exit 1}' "$n.$mode"
        cut -d' ' -f1 "$n.native" >"$n.expected"
        cut -d' ' -f1 "$n.$mode" | diff -u "$n.expected" -
      else
        diff -u "$n.native" "$n.$mode"
      fi
      printf '%s %s passed, %s lines\n' "$n" "$mode" "$(wc -l <"$n.$mode")"
    )
  done
done
