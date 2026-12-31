'use strict';
// suite-rows.cjs: the rows of the full-suite job (.github/workflows/suite.yml), as its matrix `include`.
//
// WHY DATA AND NOT YAML IN suite.yml. ci.yml calls suite.yml twice, so that the Ubuntu, Windows and Alpine rows do not wait
// for a macOS runner: the macOS row takes the engine ci.yml's tjs-macos leg builds, that leg queues for GitHub's macOS pool
// (over an hour, ci 47942891875), and a reusable workflow is one job to its caller, so one call made every row wait for it.
// A matrix cannot pick its rows by an input itself: a plan job asks here, as tjs-legs.yml's asks scripts/tjs-legs.mjs.
//
//   node scripts/ci/suite-rows.cjs [macos|notmacos]     the rows, JSON; no argument: all of them (release.yml)
//
// Who reads the rows: suite.yml's plan job; test/ci-gates.cjs JOBS (`test-<row>`); test/lib/ci-matrix-reports.cjs;
// test/ci/ci-artifact-needs.test.cjs; test/runtimes/node/node-pins-agree.test.cjs and .github/renovate.json (the container's node).
//
//   row     this row's name, in its artifacts (test/ci-gates.cjs JOBS `test-<row>`); two rows can share an os
//   engine  the leg whose engine it runs. EACH ROW'S ENGINE IS ITS HOST NODE'S LIBC (test/ci/ci-artifact-needs.test.cjs holds
//           it). The suite judges the shim against the host node, and a musl engine answers musl's tables (SIGUNUSED, no
//           RTLD_DEEPBIND, no glibc in process.report) against glibc node's (ci 47978115857: rows red for being musl, not
//           for being wrong). So the ubuntu runner itself judges the glibc engine, and musl has its own row, in an Alpine
//           container.
const ROWS = [
  { os: 'ubuntu-latest', engine: 'linux-x64-glibc', row: 'ubuntu-latest' },
  { os: 'windows-latest', engine: 'windows-amd64', row: 'windows-latest' },
  // The platform the fidelity matrix records its fallback reference on, and the one macOS suite run.
  { os: 'macos-latest', engine: 'darwin-arm64', row: 'macos-latest' },
  // linux-x64-musl. Until 2026-12-25 musl was judged only by node-shim-oracle (ci.yml): this suite had no musl node to
  // judge it against, since setup-node serves glibc builds only. The container brings one: the image IS this row's node,
  // held to .tool-versions by a step of suite.yml and by test/runtimes/node/node-pins-agree.test.cjs. naude is not judged here: it embeds
  // nodejs.org's glibc Node, which does not run on musl (not a target, test/fidelity/matrix).
  // ::1 is off in a container unless asked for, and the connect-family rows need both loopbacks. --init: the container's
  // own first process reaps nothing, so every orphan a test kills would stay, as a zombie, "alive".
  { os: 'ubuntu-latest', engine: 'linux-x64-musl', row: 'alpine',
    container: { image: 'node:26.15.0-alpine', options: '--init --sysctl net.ipv6.conf.all.disable_ipv6=0' } },
];
const ONLY = {
  '': () => true,
  macos: (r) => /^macos/.test(r.os),
  notmacos: (r) => !/^macos/.test(r.os),
};

function suiteRows(only = '') {
  if (!Object.hasOwn(ONLY, only)) throw new Error(`suite-rows: ${JSON.stringify(only)} is not one of ${Object.keys(ONLY).map((k) => k || "''").join(', ')}`);
  return ROWS.filter(ONLY[only]);
}
// The rows a job that calls suite.yml asks for, from that job's own YAML (its `with: only:`).
const rowsOfCall = (block) => suiteRows((/^ +only:\s*['"]?([\w-]*)['"]?\s*$/m.exec(block) || [, ''])[1]);

module.exports = { suiteRows, rowsOfCall };

if (require.main === module) console.log(JSON.stringify(suiteRows(process.argv[2])));
