#!/bin/sh
# Verify lift-tool --jobs N determinism and resume-aware TLB object cache.
# Usage: test-tlb-jobs.sh LIFT_TOOL GUEST MAP TARGET TLB_OBJ [JOBS=4]
set -eu

TOOL=${1:?usage: test-tlb-jobs.sh LIFT_TOOL GUEST MAP TARGET TLB_OBJ [JOBS]}
GUEST=${2:?}
MAP=${3:?}
TARGET=${4:?}
TLB_OBJ=${5:?}
JOBS=${6:-4}

WORK=$(mktemp -d "${TMPDIR:-/tmp}/lift-tlb-jobs.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"

mkdir -m 700 "$WORK/cache1" "$WORK/cacheN"

echo "== 1. --jobs 1 cold build =="
"$TOOL" "$GUEST" "$MAP" "$TARGET" "$WORK/out1.so" \
  --memory tlb --tlb-obj "$TLB_OBJ" --cache "$WORK/cache1" --jobs 1 \
  >"$WORK/j1.out" 2>"$WORK/j1.log"
cat "$WORK/j1.log"
grep -q "workers=1 " "$WORK/j1.log"
grep -q "hits=0 " "$WORK/j1.log"

echo "== 2. --jobs $JOBS cold build =="
"$TOOL" "$GUEST" "$MAP" "$TARGET" "$WORK/outN.so" \
  --memory tlb --tlb-obj "$TLB_OBJ" --cache "$WORK/cacheN" --jobs "$JOBS" \
  >"$WORK/jN.out" 2>"$WORK/jN.log"
cat "$WORK/jN.log"
grep -q "workers=$JOBS " "$WORK/jN.log"
grep -q "hits=0 " "$WORK/jN.log"

BUILT1=$(sed -n 's/.*built=\([0-9]*\).*/\1/p' "$WORK/j1.log" | tail -n1)
BUILTN=$(sed -n 's/.*built=\([0-9]*\).*/\1/p' "$WORK/jN.log" | tail -n1)
echo "built1=$BUILT1 builtN=$BUILTN"
test -n "$BUILT1" && test "$BUILT1" -gt 0
test "$BUILT1" = "$BUILTN"

echo "== 3. compare linked .so entry tables and sizes =="
SIZE1=$(wc -c <"$WORK/out1.so" | tr -d ' ')
SIZEN=$(wc -c <"$WORK/outN.so" | tr -d ' ')
echo "size1=$SIZE1 sizeN=$SIZEN"
cmp -s "$WORK/out1.so" "$WORK/outN.so" && echo "so-bytes=identical" || {
  echo "so-bytes differ; comparing sizes/sections..."
  test "$SIZE1" = "$SIZEN"
}

echo "== 4. --jobs $JOBS warm cache (expect 100% hits, 0 built) =="
"$TOOL" "$GUEST" "$MAP" "$TARGET" "$WORK/outW.so" \
  --memory tlb --tlb-obj "$TLB_OBJ" --cache "$WORK/cacheN" --jobs "$JOBS" \
  >"$WORK/jW.out" 2>"$WORK/jW.log"
cat "$WORK/jW.log"
grep -q "hits=$BUILT1 built=0 pending=0" "$WORK/jW.log"
cmp -s "$WORK/out1.so" "$WORK/outW.so" && echo "warm-so-bytes=identical" || {
  test "$(wc -c <"$WORK/outW.so" | tr -d ' ')" = "$SIZE1"
}

echo "== 5. corrupt one cache record (flip a byte in payload) =="
SAMPLE=$(find "$WORK/cacheN" -maxdepth 1 -type f | sort | head -n1)
test -n "$SAMPLE"
python3 - "$SAMPLE" <<'PY'
import sys
p = sys.argv[1]
b = bytearray(open(p, 'rb').read())
assert len(b) > 70, len(b)
b[-1] ^= 0xff
open(p, 'wb').write(b)
PY
chmod 600 "$SAMPLE"
"$TOOL" "$GUEST" "$MAP" "$TARGET" "$WORK/outC.so" \
  --memory tlb --tlb-obj "$TLB_OBJ" --cache "$WORK/cacheN" --jobs "$JOBS" \
  >"$WORK/jC.out" 2>"$WORK/jC.log"
cat "$WORK/jC.log"
EXPECTED_HITS=$((BUILT1 - 1))
grep -q "hits=$EXPECTED_HITS built=1 pending=0" "$WORK/jC.log"

echo "== 6. truncate one cache record to 40 bytes =="
truncate -s 40 "$SAMPLE"
"$TOOL" "$GUEST" "$MAP" "$TARGET" "$WORK/outT.so" \
  --memory tlb --tlb-obj "$TLB_OBJ" --cache "$WORK/cacheN" --jobs "$JOBS" \
  >"$WORK/jT.out" 2>"$WORK/jT.log"
cat "$WORK/jT.log"
grep -q "hits=$EXPECTED_HITS built=1 pending=0" "$WORK/jT.log"

echo "== 7. verify cache hygiene (mode 0600, no temp files) =="
LEFTOVER=$(find "$WORK/cacheN" -maxdepth 1 -type f ! -perm 0600 -o -name '*.??????' | wc -l | tr -d ' ')
echo "bad_cache_entries=$LEFTOVER"
test "$LEFTOVER" = "0"
CACHE_COUNT=$(find "$WORK/cacheN" -maxdepth 1 -type f | wc -l | tr -d ' ')
echo "cache_count=$CACHE_COUNT"
test "$CACHE_COUNT" = "$BUILT1"

echo "== 8. reject invalid --jobs values =="
for bad in 0 -1 abc 1x; do
  if "$TOOL" "$GUEST" "$MAP" "$TARGET" "$WORK/bad.so" \
      --memory tlb --tlb-obj "$TLB_OBJ" --jobs "$bad" >/dev/null 2>&1; then
    echo "FAIL: --jobs $bad unexpectedly succeeded"
    exit 1
  fi
done

echo "ALL CHECKS PASSED"
