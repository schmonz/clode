'use strict';
require('./suite-home.cjs').applySuiteHome();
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
const { jobBlocks } = require('./ci-gates.cjs');
const { defineGuard, guardTests } = require('./guard.cjs');
const TJS_LEGS = require('../scripts/tjs-legs.mjs');

const REPO = path.join(__dirname, '..');
const CI_YML = fs.readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8');
const SUITE_YML = fs.readFileSync(path.join(REPO, '.github/workflows/suite.yml'), 'utf8');
const LEG_JOBS = new Set(['tjs', 'tjs-macos', 'tjs-slow']);

function needsOf(block) {
  const m = /^ {4}needs:\s*(\[[^\]]*\]|\S+)/m.exec(block);
  if (!m) return [];
  return m[1].replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
}
// The leg artifacts a block downloads by literal name (tjs-<leg>); `tjs-${{ matrix.engine }}` resolves through the
// matrix's `engine:` values in the same text.
function downloadsOf(block) {
  const out = new Set();
  for (const step of block.split(/^\s*- /m)) {
    if (!/actions\/download-artifact@/.test(step)) continue;
    const m = /\bname:\s*['"]?tjs-([\w${}. -]+?)['"]?\s*(?:#.*)?$/m.exec(step);
    if (!m) continue;
    if (/\$\{\{\s*matrix\.engine\s*\}\}/.test(m[1])) {
      for (const e of block.matchAll(/^\s+engine:\s*([\w.-]+)/gm)) out.add(e[1]);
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
    // the `test` job calls suite.yml: its downloads are suite.yml's
    const text = /uses:\s*\.\/\.github\/workflows\/suite\.yml/.test(block) ? suiteText : block;
    const downloads = downloadsOf(text);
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

// A SUITE ROW'S ENGINE IS ITS RUNNER'S LIBC. The suite judges the shim against the host node (os.constants,
// process.report, dlopen flags), so on an ubuntu runner (glibc node) a musl engine fails rows for being musl, not for
// being wrong (ci 47978115857: SIGUNUSED, RTLD_DEEPBIND, process.report's glibc). musl is judged against musl node in
// node-shim-oracle's alpine container.
function suiteRows(suiteText) {
  const rows = [];
  for (const m of suiteText.matchAll(/^\s*- os:\s*([\w.-]+)[^\n]*\n(?:\s*#[^\n]*\n)*\s*engine:\s*([\w.-]+)/gm)) rows.push({ os: m[1], engine: m[2] });
  return rows;
}
function libcFindings(rows) {
  return rows.filter((r) => /^ubuntu/.test(r.os) && !/-glibc$/.test(r.engine))
    .map((r) => `suite.yml: the ${r.os} row runs engine ${r.engine}, but its host node is glibc: use a -glibc leg`);
}
test('suite rows: each engine is its runner\'s libc (and the rows are read)', () => {
  const rows = suiteRows(SUITE_YML);
  assert.ok(rows.length >= 2, JSON.stringify(rows));
  assert.deepStrictEqual(libcFindings(rows), []);
  assert.deepStrictEqual(libcFindings([{ os: 'ubuntu-latest', engine: 'linux-x64-musl' }]).length, 1, 'the control');
});

test('ci-artifact-needs names each direction: the race and the stall', () => {
  assert.deepStrictEqual(check({ ciText: CONTROL_CI, suiteText: '' }).findings, [
    'early: downloads a leg tjs-macos builds, but does not need tjs-macos: it can run before the artifact exists',
    'early: needs tjs but downloads none of its legs: it waits on runners it never uses',
    'stalled: needs tjs-macos but downloads none of its legs: it waits on runners it never uses',
  ]);
});
