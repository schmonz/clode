'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// EVERY ci.yml JOB THAT DOWNLOADS AN ENGINE LEG'S ARTIFACT NEEDS THE JOB THAT BUILDS THAT LEG, AND NO OTHER LEG JOB.
//
// The class (2026-12-07): the suite rows began downloading tjs-linux-x64-musl and tjs-windows-amd64 and so had to
// `need` the job that builds them; that job also built darwin-arm64 on GitHub's macOS pool, which queued it for over
// an hour (ci 47942891875), and every one of those jobs waited on a leg whose artifact it never reads. Too few needs
// is a race (the download finds nothing, the job's rows skip); too many is a stall. scripts/tjs-legs.mjs's ciLegJob
// names the job that builds each ci-tier leg, so both directions are derived, never declared here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { jobBlocks } = require('../ci-gates.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');
const TJS_LEGS = require('../../scripts/tjs-legs.mjs');
const { suiteRows, rowsOfCall } = require('../../scripts/ci/suite-rows.cjs');

const REPO = path.join(__dirname, '../..');
const CI_YML = fs.readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8');
const SUITE_YML = fs.readFileSync(path.join(REPO, '.github/workflows/suite.yml'), 'utf8');
const LEG_JOBS = new Set(['tjs', 'tjs-macos', 'tjs-slow']);

function needsOf(block) {
  const m = /^ {4}needs:\s*(\[[^\]]*\]|\S+)/m.exec(block);
  if (!m) return [];
  return m[1].replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
}
// The leg artifacts a block downloads by literal name (tjs-<leg>); `tjs-${{ matrix.engine }}` is every engine
// of `rows`, the suite rows its caller asks for (scripts/ci/suite-rows.cjs).
function downloadsOf(block, rows = []) {
  const out = new Set();
  for (const step of block.split(/^\s*- /m)) {
    if (!/actions\/download-artifact@/.test(step)) continue;
    const m = /\bname:\s*['"]?tjs-([\w${}. -]+?)['"]?\s*(?:#.*)?$/m.exec(step);
    if (!m) continue;
    if (/\$\{\{\s*matrix\.engine\s*\}\}/.test(m[1])) {
      for (const r of rows) out.add(r.engine);
    } else if (!/\$\{\{/.test(m[1])) out.add(m[1].trim());
    else out.add(m[1].trim()); // another expression: judged by name below (tjs-fast-smoke's matrix.leg is exempt)
  }
  return [...out];
}

// Jobs whose leg needs are not their downloads, each with why.
const EXEMPT = {
  'tjs-fast-smoke': 'downloads tjs-${{ matrix.leg }} over the whole fast plan (both halves), so it needs both',
  'gates-ran-in-ci': 'the aggregator: it waits for every job whose gate list it reads, the leg jobs included',
  'tjs-fast-plan': 'computes the fast plan; downloads nothing',
};

function check({ ciText, suiteText }) {
  const legs = new Map(TJS_LEGS.legsFor('ci').map((l) => [l.leg, l]));
  const findings = [];
  let examined = 0;
  const blocks = new Map(jobBlocks(ciText));
  for (const [job, block] of blocks) {
    if (EXEMPT[job] || LEG_JOBS.has(job)) continue;
    // `test` and `test-macos` call suite.yml: their downloads are suite.yml's, for the rows each asks for
    const calls = /uses:\s*\.\/\.github\/workflows\/suite\.yml/.test(block);
    const downloads = calls ? downloadsOf(suiteText, rowsOfCall(block)) : downloadsOf(block);
    const needs = needsOf(block);
    const want = new Set();
    for (const d of downloads) {
      examined++;
      const leg = legs.get(d);
      if (!leg) { findings.push(`${job}: downloads tjs-${d}, which is no ci-tier leg (scripts/tjs-legs.mjs)`); continue; }
      want.add(TJS_LEGS.ciLegJob(leg));
    }
    for (const w of want) if (!needs.includes(w)) findings.push(`${job}: downloads a leg ${w} builds, but does not need ${w}: it can run before the artifact exists`);
    for (const n of needs) if (LEG_JOBS.has(n) && !want.has(n)) findings.push(`${job}: needs ${n} but downloads none of its legs: it waits on runners it never uses`);
  }
  return { findings, examined };
}

// A job that downloads a macOS leg while needing only `tjs` (a race), and one that needs tjs-macos for a Linux leg (a
// stall).
const CONTROL_CI = `jobs:
  tjs:
    uses: ./.github/workflows/tjs-legs.yml
  tjs-macos:
    uses: ./.github/workflows/tjs-legs.yml
  early:
    needs: [changes, tjs]
    steps:
      - uses: actions/download-artifact@v8.0.2
        with:
          name: tjs-darwin-arm64
  stalled:
    needs: [changes, tjs, tjs-macos]
    steps:
      - uses: actions/download-artifact@v8.0.2
        with:
          name: tjs-linux-x64-musl
`;

guardTests(defineGuard({
  name: 'ci-artifact-needs',
  // ci.yml's consumers download at least eight leg artifacts (the suite's two engines among them)
  floor: 8,
  read: () => ({ ciText: CI_YML, suiteText: SUITE_YML }),
  scan: check,
  control: () => ({ ciText: CONTROL_CI, suiteText: '' }),
}));

// A SUITE ROW'S ENGINE IS ITS HOST NODE'S LIBC. The suite judges the shim against the host node (os.constants,
// process.report, dlopen flags), so on an ubuntu runner (glibc node) a musl engine fails rows for being musl, not for
// being wrong (ci 47978115857: SIGUNUSED, RTLD_DEEPBIND, process.report's glibc). A row in an alpine container has
// musl's node (the image's), so there a glibc engine is the mismatch, and any other image is one this cannot place.
const suiteRowsAt = (only) => suiteRows(only).map((r) => ({ os: r.os, engine: r.engine, ...(r.container ? { image: r.container.image } : {}) }));
function libcFindings(rows) {
  return rows.flatMap((r) => {
    if (!/^ubuntu/.test(r.os)) return [];
    if (r.image && !/alpine/.test(r.image)) return [`suite-rows.cjs: the ${r.engine} row runs in ${r.image}: which libc is its node?`];
    const node = r.image ? 'musl' : 'glibc';
    return r.engine.endsWith(`-${node}`) ? []
      : [`suite-rows.cjs: the ${r.os} row runs engine ${r.engine}, but its host node is ${node}: use a -${node} leg`];
  });
}
test('suite rows: each engine is its host node\'s libc (and the rows are read)', () => {
  const rows = suiteRowsAt();
  assert.deepStrictEqual(rows.map((r) => r.engine), ['linux-x64-glibc', 'windows-amd64', 'darwin-arm64', 'linux-x64-musl']);
  assert.deepStrictEqual(rows.map((r) => Boolean(r.image)), [false, false, false, true]);
  assert.deepStrictEqual(libcFindings(rows), []);
  const [musl, glibc] = ['linux-x64-musl', 'linux-x64-glibc'];
  assert.match(libcFindings([{ os: 'ubuntu-latest', engine: musl }]).join(), /host node is glibc/, 'control: musl on the runner');
  assert.match(libcFindings([{ os: 'ubuntu-latest', engine: glibc, image: 'node:26.15.0-alpine' }]).join(), /host node is musl/, 'control: glibc in alpine');
  assert.match(libcFindings([{ os: 'ubuntu-latest', engine: musl, image: 'node:26' }]).join(), /which libc/, 'control: an image of unknown libc');
});

test('ci.yml\'s calls of suite.yml add up to every row, once; release.yml\'s one call is every row', () => {
  const calls = (yaml) => [...jobBlocks(yaml).values()].filter((b) => /uses:\s*\.\/\.github\/workflows\/suite\.yml/.test(b));
  const all = suiteRows().map((r) => r.row).sort();
  assert.deepStrictEqual(calls(CI_YML).flatMap(rowsOfCall).map((r) => r.row).sort(), all);
  const release = calls(fs.readFileSync(path.join(REPO, '.github/workflows/release.yml'), 'utf8'));
  assert.deepStrictEqual(release.map((b) => rowsOfCall(b).map((r) => r.row).sort()), [all]);
  assert.throws(() => suiteRows('mac'), /"mac" is not one of '', macos, notmacos/, 'a misspelled subset is no empty matrix');
  assert.match(SUITE_YML, /node scripts\/ci\/suite-rows\.cjs '\$\{\{ inputs\.only \}\}'/);
});

// release.yml calls the same suite.yml, and builds its legs in two jobs: `leg` (only: notdarwin) and `darwin-slices`. An
// engine NO release leg builds is not judged: linux-x64-glibc is ciOnly, so the ubuntu row runs at a tag without an engine
// and skips its quaude tests, by design (suite.yml's header).
function releaseSuiteFindings(releaseText, engines) {
  const suite = new Map(jobBlocks(releaseText)).get('suite') || '';
  const legs = new Set(TJS_LEGS.legsFor('release').map((l) => l.leg));
  return engines.filter((e) => legs.has(e))
    .map((e) => [e, /^darwin/.test(e) ? 'darwin-slices' : 'leg'])
    .filter(([, job]) => !needsOf(suite).includes(job))
    .map(([e, job]) => `release.yml's suite downloads tjs-${e} but does not need ${job}, which builds it`);
}
test('release.yml: the suite waits for the job that builds each row\'s engine', () => {
  const release = fs.readFileSync(path.join(REPO, '.github/workflows/release.yml'), 'utf8');
  const engines = suiteRowsAt().map((r) => r.engine);
  assert.deepStrictEqual(releaseSuiteFindings(release, engines), []);
  assert.deepStrictEqual(engines.filter((e) => !TJS_LEGS.legsFor('release').some((l) => l.leg === e)), ['linux-x64-glibc'],
    'the one row with no engine at a tag');
  const race = release.replace('needs: [leg, darwin-slices]\n    if: ${{ !cancelled() }}\n    uses: ./.github/workflows/suite.yml',
    'needs: [leg]\n    if: ${{ !cancelled() }}\n    uses: ./.github/workflows/suite.yml');
  assert.deepStrictEqual(releaseSuiteFindings(race, engines), ["release.yml's suite downloads tjs-darwin-arm64 but does not need darwin-slices, which builds it"]);
});

test('ci-artifact-needs names each direction: the race and the stall', () => {
  assert.deepStrictEqual(check({ ciText: CONTROL_CI, suiteText: '' }).findings, [
    'early: downloads a leg tjs-macos builds, but does not need tjs-macos: it can run before the artifact exists',
    'early: needs tjs but downloads none of its legs: it waits on runners it never uses',
    'stalled: needs tjs-macos but downloads none of its legs: it waits on runners it never uses',
  ]);
});
