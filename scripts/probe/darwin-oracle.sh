#!/bin/sh
# Run CI's node-shim-oracle-darwin HERE, before a push, and judge it as gates-ran-in-ci will: the job's own file set
# (read from ci.yml's FILES lines, so the two cannot drift), its own inputs (the pinned darwin-arm64 provider,
# minimised by scripts/probe/stage-provider.mjs's make-min-provider exactly as the job does, and CI's tjs-darwin-arm64
# engine), its own reporter (test/cell-reporter.mjs), then scripts/ci/judge-gates.cjs over the records.
#
# WHY (2026-12-07). CI 47742324164 went red on gates-ran-in-ci alone: two keychain rows skipped in this job on the
# 2.1.337 carve. Here they had passed, for two reasons that are each a class: a bare local run resolves
# ~/.local/bin/claude (some other version) where the job stages the pin, and nothing local judges a skip. This script
# fixes both for this job: the pin, minimised, and the aggregator's judgement.
#
#   scripts/probe/darwin-oracle.sh [--tjs ENGINE] [--run CI_RUN_ID] [extra test files ...]
#
#   --tjs   the engine to use (default: CLODE_TJS, else the tjs-darwin-arm64 artifact of --run)
#   --run   the CI run whose engine to download (default: the newest main ci run that has one)
#
# Nothing outside a throwaway directory is written: caches, provider store and HOME all point into it.
set -eu

TJS=${CLODE_TJS:-} RUN=
while [ $# -gt 0 ]; do
  case "$1" in
    --tjs) TJS=$2; shift 2 ;;
    --run) RUN=$2; shift 2 ;;
    --) shift; break ;;
    -*) echo "darwin-oracle: unknown option $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
EXTRA="$*"

[ "$(uname -s)" = Darwin ] || { echo "darwin-oracle: this is the darwin job; on linux use scripts/probe/linux-oracle.sh" >&2; exit 2; }
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
PIN=$(sed -n 's/^claude-code //p' UPSTREAM_PIN)
[ -n "$PIN" ] || { echo "darwin-oracle: no pin (UPSTREAM_PIN)" >&2; exit 1; }
[ -d deps/claude/node_modules ] || { echo "darwin-oracle: deps/claude has no node_modules (npm ci --prefix deps/claude)" >&2; exit 1; }

FILELINES=$(awk '/^  node-shim-oracle-darwin:/{on=1; next} on && /^  [A-Za-z0-9_-]+:$/{on=0} on' .github/workflows/ci.yml \
  | sed -n 's/^ *\(EXCLUDE=.*\)$/\1/p; s/^ *\(FILES=.*\)$/\1/p')
case "$FILELINES" in *FILES=*) ;; *) echo "darwin-oracle: found no FILES= lines in ci.yml's node-shim-oracle-darwin job" >&2; exit 1 ;; esac

WORK=$(mktemp -d "${TMPDIR:-/tmp}/darwin-oracle.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
LOG=${TMPDIR:-/tmp}/darwin-oracle.log

if [ -z "$TJS" ]; then
  if [ -z "$RUN" ]; then
    for r in $(gh run list --branch main --workflow ci --limit 15 --json databaseId -q '.[].databaseId'); do
      if gh api "repos/{owner}/{repo}/actions/runs/$r/artifacts" --paginate -q '.artifacts[].name' | grep -qx tjs-darwin-arm64; then RUN=$r; break; fi
    done
    [ -n "$RUN" ] || { echo "darwin-oracle: no recent main ci run has a tjs-darwin-arm64 artifact; pass --run or --tjs" >&2; exit 1; }
  fi
  gh run download "$RUN" -n tjs-darwin-arm64 -D "$WORK/eng" >/dev/null
  TJS=$WORK/eng/tjs
  chmod +x "$TJS"
fi

# The npm beside the node that runs the tests (a shim or a second node on PATH may carry a different, or broken, npm).
NPM=$(dirname "$(node -p process.execPath)")/npm
(cd "$WORK" && "$NPM" pack "@anthropic-ai/claude-code-darwin-arm64@$PIN" >/dev/null 2>&1 && tar xzf ./*.tgz)
node scripts/probe/make-min-provider.cjs "$WORK/package/claude" "$WORK/provider-min" >/dev/null
echo "darwin-oracle: engine $TJS; provider darwin-arm64 $PIN (minimised)"

export CLODE_TJS="$TJS" CLODE_PROVIDER_BIN="$WORK/provider-min"
# The native oracle is the pinned binary itself: unset, the tests take whatever `claude` PATH finds.
export CLODE_NATIVE_ORACLE="$WORK/package/claude"
export XDG_CACHE_HOME="$WORK/cache" CLODE_TEST_PROVIDER_STORE="$WORK/providers" CLODE_DEPS="$WORK/deps" CLODE_CACHE="$WORK/clode-cache"
export CLODE_TEST_NATIVE_LAUNCHER="$WORK/no-native/claude" CLODE_TEST_NATIVE_VERSIONS="$WORK/no-native/versions"
# The test harness (node-pty, axios), installed as the job installs it (`npm install --prefix test`), but into this
# run's own directory: never the checkout, never a harness some earlier run left behind.
mkdir -p "$WORK/harness"
cp test/package.json "$WORK/harness/"
[ ! -f test/package-lock.json ] || cp test/package-lock.json "$WORK/harness/"
"$NPM" install --prefix "$WORK/harness" >/dev/null 2>&1 || { echo "darwin-oracle: npm install of test/package.json failed" >&2; exit 1; }
HARNESS=$WORK/harness/node_modules
export NODE_PATH="$HARNESS${NODE_PATH:+:$NODE_PATH}"
node test/lib/harness-preflight.cjs   # as the job does: it also restores node-pty's spawn-helper mode
# A short TMPDIR, as a runner's is: tests bind unix sockets under it, and sun_path holds 104 bytes on macOS.
TTMP=$(mktemp -d /tmp/dor.XXXXXX)
# chmod first: the fs tests leave mode-000 directories behind for the runner's own cleanup to meet.
trap 'chmod -R u+rwx "$WORK" "$TTMP" 2>/dev/null; rm -rf "$WORK" "$TTMP"' EXIT
export TMPDIR="$TTMP"
eval "$FILELINES"
FILES="$FILES $EXTRA"
set +e
# shellcheck disable=SC2086
node --require ./test/file-watchdog-preload.cjs --test --test-concurrency=1 --test-reporter=tap --test-reporter-destination=stdout \
  --test-reporter=./test/cell-reporter.mjs --test-reporter-destination="$WORK/records.jsonl" $FILES > "$LOG" 2>&1
rc=$?
set -e
grep -E '^# (pass|fail|skip)|^not ok' "$LOG" || true
echo "darwin-oracle: full log $LOG (rc=$rc)"
node scripts/ci/judge-gates.cjs node-shim-oracle-darwin "$WORK/records.jsonl"
exit $rc
