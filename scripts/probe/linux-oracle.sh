#!/bin/sh
# Run CI's linux node-shim-oracle HERE, before a push: its own file set (read from ci.yml's FILES lines, so the two
# cannot drift), in its own image (node:<.tool-versions>-alpine, musl), with CI's own engine (the tjs-linux-x64-musl
# artifact of a CI run) and the pinned linux-x64-musl provider, on a docker host.
#
# Then scripts/ci/judge-gates.cjs judges the records as gates-ran-in-ci will (a reported skip is red there).
#
# WHY (2026-12-06). At the 2.1.337 bump, linux was left to CI ("the fix is portable; CI's linux oracle judges it")
# because measuring it needed a container. CI's node-shim-oracle went red, and what it found led to three classes
# (BACKLOG, "The pin bump to 2.1.337", items 6-9). Run this before pushing anything that touches the shim or the pin.
#
#   scripts/probe/linux-oracle.sh [--host H] [--run CI_RUN_ID] [--dump OUT.json] [extra test files ...]
#
#   --host   ssh host whose docker reaches a linux daemon (default ultimate-hat; docker via a login shell there)
#   --run    the CI run whose tjs-linux-x64-musl engine to use (default: the newest main ci run that has one).
#            Its engine must carry this tree's engine patches: after an engine-patch change, push first or pass
#            the run that built them.
#   --dump   also write the differential's dump (CLODE_SHIM_DIFF_DUMP) here, for
#            `node test/shim-differential/freeze.cjs OUT.json` (the linux freeze)
#
# What leaves this machine: tracked files plus new, unignored files under libexec/, scripts/ and test/ (never the
# repository root, so never a token), the engine, and nothing else. The container is removed at the end.
set -eu

HOST=ultimate-hat RUN= DUMP=
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST=$2; shift 2 ;;
    --run) RUN=$2; shift 2 ;;
    --dump) DUMP=$2; shift 2 ;;
    --) shift; break ;;
    -*) echo "linux-oracle: unknown option $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
EXTRA="$*"

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
NODEV=$(sed -n 's/^nodejs //p' .tool-versions)
PIN=$(sed -n 's/^claude-code //p' UPSTREAM_PIN)
[ -n "$NODEV" ] && [ -n "$PIN" ] || { echo "linux-oracle: no node version (.tool-versions) or pin (UPSTREAM_PIN)" >&2; exit 1; }

# ci.yml's node-shim-oracle job, its EXCLUDE= and FILES= lines verbatim (plain shell over ls/grep)
FILELINES=$(awk '/^  node-shim-oracle:/{on=1; next} on && /^  [A-Za-z0-9_-]+:$/{on=0} on' .github/workflows/ci.yml \
  | sed -n 's/^ *\(EXCLUDE=.*\)$/\1/p; s/^ *\(FILES=.*\)$/\1/p')
case "$FILELINES" in *FILES=*) ;; *) echo "linux-oracle: found no FILES= lines in ci.yml's node-shim-oracle job" >&2; exit 1 ;; esac

WORK=$(mktemp -d "${TMPDIR:-/tmp}/linux-oracle.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

if [ -z "$RUN" ]; then
  for r in $(gh run list --branch main --workflow ci --limit 15 --json databaseId -q '.[].databaseId'); do
    if gh api "repos/{owner}/{repo}/actions/runs/$r/artifacts" --paginate -q '.artifacts[].name' | grep -qx tjs-linux-x64-musl; then RUN=$r; break; fi
  done
  [ -n "$RUN" ] || { echo "linux-oracle: no recent main ci run has a tjs-linux-x64-musl artifact; pass --run" >&2; exit 1; }
fi
echo "linux-oracle: engine from CI run $RUN; node $NODEV-alpine; provider linux-x64-musl $PIN; host $HOST"
gh run download "$RUN" -n tjs-linux-x64-musl -D "$WORK/eng" >/dev/null

{ git ls-files; git ls-files -o --exclude-standard -- libexec scripts test; } | sort -u > "$WORK/files"
COPYFILE_DISABLE=1 tar czf "$WORK/src.tgz" -T "$WORK/files"

cat > "$WORK/inside.sh" <<EOF
set -eu
apk add --no-cache bash git openssl procps libstdc++ tzdata zstd >/dev/null
mkdir -p /w && cd /w && tar xzf /src.tgz
chmod +x /tjs
npm ci --prefix deps/claude >/dev/null 2>&1
mkdir -p /prov && cd /prov && npm pack @anthropic-ai/claude-code-linux-x64-musl@$PIN >/dev/null 2>&1 && tar xzf ./*.tgz && cd /w
# As the job: the provider minimised (scripts/probe/stage-provider.mjs's make-min-provider), and the pinned binary as the
# native oracle (the job's npm i -g puts it on PATH; this names it instead).
node scripts/probe/make-min-provider.cjs /prov/package/claude /prov/provider-min >/dev/null
export CLODE_TJS=/tjs CLODE_PROVIDER_BIN=/prov/provider-min CLODE_NATIVE_ORACLE=/prov/package/claude
node -e '
const path = require("path"); const { extractIfNeeded } = require("./libexec/clode-extract.cjs");
const { clodeCacheDir } = require("./libexec/clode-paths.cjs");
extractIfNeeded({ bin: process.env.CLODE_PROVIDER_BIN, cacheDir: path.join(clodeCacheDir(process.env), "$PIN"), libexec: "libexec", key: "$PIN" });'
$FILELINES
FILES="\$FILES $EXTRA"
set +e
CLODE_SHIM_DIFF_DUMP=/w/dump.json node --require ./test/file-watchdog-preload.cjs --test --test-concurrency=1 --test-reporter=tap \\
  --test-reporter-destination=stdout --test-reporter=./test/cell-reporter.mjs --test-reporter-destination=/w/records.jsonl \$FILES > /w/oracle.log 2>&1
echo "rc=\$?" >> /w/oracle.log
EOF

C="linux-oracle-$$"
R="/tmp/$C"
ssh "$HOST" "mkdir -p $R"
scp -q "$WORK/src.tgz" "$WORK/inside.sh" "$WORK/eng/tjs" "$HOST:$R/"
# IPv6 on, as a GitHub container has it: musl then sorts localhost ::1 first, which
# test/shim/node-shim-connect-multiple.test.cjs needs (docker's default here gave 127.0.0.1 first, measured 2026-12-07).
ssh "$HOST" "zsh -lc 'docker run -d --name $C --sysctl net.ipv6.conf.all.disable_ipv6=0 node:$NODEV-alpine sleep 7200 >/dev/null \
  && docker cp $R/src.tgz $C:/src.tgz && docker cp $R/tjs $C:/tjs && docker cp $R/inside.sh $C:/inside.sh \
  && docker exec $C sh /inside.sh; docker cp $C:/w/oracle.log $R/oracle.log; docker cp $C:/w/records.jsonl $R/records.jsonl 2>/dev/null; docker cp $C:/w/dump.json $R/dump.json 2>/dev/null; docker rm -f $C >/dev/null'"
scp -q "$HOST:$R/oracle.log" "$WORK/oracle.log"
scp -q "$HOST:$R/records.jsonl" "$WORK/records.jsonl" || : > "$WORK/records.jsonl"
[ -z "$DUMP" ] || scp -q "$HOST:$R/dump.json" "$DUMP"
ssh "$HOST" "rm -rf $R"

LOG=${TMPDIR:-/tmp}/linux-oracle.log
cp "$WORK/oracle.log" "$LOG"
grep -E '^# (pass|fail|skip)|^not ok' "$LOG" || true
echo "linux-oracle: full log $LOG"
# gates-ran-in-ci's judgement of this job, here (scripts/ci/judge-gates.cjs): a reported skip is red there, so here.
# Judged on this side because the judge loads the guard registry with git, and the container holds a tarball.
judged=0; node scripts/ci/judge-gates.cjs node-shim-oracle "$WORK/records.jsonl" || judged=1
tail -1 "$LOG" | grep -qx 'rc=0' && [ $judged = 0 ]
