'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// ci-matrix-reports: EVERY CI JOB THAT RUNS A CELL PROVIDER REPORTS WHAT IT JUDGED TO THE FIDELITY MATRIX.
//
// A cell provider is a test that calls test/fidelity/matrix/report-cell.cjs (directly, or through test/lib/tool-driver.cjs or
// the Node API differential). It records its cells only where CLODE_MATRIX_OUT is set, and says nothing where it is not:
// a job that runs one without it passes, and the matrix shows those cells as unmeasured for ever, which reads exactly
// like nobody having written the test. So this derives, from the tree, which files are providers and which jobs run
// them, and holds each such job to all of it:
//   sets CLODE_MATRIX_OUT before the first step that runs one (a later step's cells alone would look complete);
//   uploads that directory as matrix-results-<its own name>, whatever its tests concluded (`!cancelled()`), replacing its
//   own earlier attempt's (`overwrite: true`) and never another job's (every name is one job's; a matrix job's varies by
//   row, or the last row to finish would replace the others);
//   opens its step summary first, if it runs the suite as another user (OTHER_USER below);
//   and, in ci.yml, the fidelity-matrix job waits for it, downloads every matrix-results-*, and runs the gate over them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { jobBlocks, names, CI, SUITE } = require('../ci-gates.cjs');
const { stepsOf, expectedReports, expectedArtifacts, providerFiles, MATRIX_DIR } = require('../lib/ci-matrix-reports.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.join(__dirname, '../..');
const WORKFLOWS = '.github/workflows';
const MATRIX_JOB = 'fidelity-matrix';

// Only a literal, nonempty file list bounds what test/run.mjs runs. For that form the
// provider checks below use the same file names as for node --test. Err towards all for
// shell expressions, mixed commands and any options we cannot parse.
function runsSuite(text) {
  if (/\bnpm test\b/.test(text)) return true;
  for (const [, args] of text.replace(/[ \t]\\\r?\n/g, ' ').matchAll(/\btest\/run\.mjs\b([^\n]*)/g)) {
    const { files } = require('../lib/run-args.cjs').parseRunArgs(args.trim().split(/\s+/));
    if (!files?.length || !files.every((f) => /^test\/(?:[\w-]+\/)*[\w.-]+\.test\.cjs$/.test(f))) return true;
  }
  return false;
}
// The runner makes $GITHUB_STEP_SUMMARY anew for every step, writable by its own user alone, and a test that annotates
// (test/lib/gha-annotate.cjs) appends to it. So a step that runs tests as someone else opens it, in that step, before it does.
const OTHER_USER = /(?:^|[\s;&|(])(?:su|sudo\s+(?:-\S+\s+)*?(?:-u|--user)|runuser|setpriv|gosu|su-exec)[\s=]/m;
const RUNS_TESTS = /\bnpm test\b|\btest\/run\.mjs\b|\s--test(?=\s|$)/m;
const OPENS_SUMMARY = /^\s*(?:run:\s*)?chmod\s+(?:a|o|ugo)\+(?:w|rw)\s+"?\$\{?GITHUB_STEP_SUMMARY\b/m;
function closedSummary(s) {
  const at = s.search(OTHER_USER);
  return at >= 0 && RUNS_TESTS.test(s.slice(at)) && !OPENS_SUMMARY.test(s.slice(0, at));
}
const needsOf = (block) => ((/^ {4}needs:\s*\[([^\]]*)\]/m.exec(block) || [, ''])[1]).split(',').map((s) => s.trim());

// texts: { [workflow path]: yaml }; providers: [file].
function check({ texts, providers }) {
  const findings = [];
  const owners = new Map();   // artifact name -> [job]
  const reporting = [];
  for (const [wf, yaml] of Object.entries(texts)) {
    for (const [job, block] of jobBlocks(yaml)) {
      const steps = stepsOf(block);
      // Files are looked for in the whole job (a run line's glob and its EXCLUDE stand apart), the first step in each.
      const ran = runsSuite(block) ? ['the whole suite'] : providers.filter((f) => names(block, f));
      for (const s of steps.filter(closedSummary)) {
        findings.push(`${wf} ${job}: "${(/^name:\s*(.+)$/m.exec(s) || [, '?'])[1]}" runs tests as another user without first opening $GITHUB_STEP_SUMMARY to it (chmod a+w), so a test that annotates dies of EACCES`);
      }
      if (!ran.length) continue;
      const at = `${wf} ${job}`;
      const list = `${ran.slice(0, 3).join(', ')}${ran.length > 3 ? `, and ${ran.length - 3} more` : ''}`;
      reporting.push({ wf, job });
      const first = steps.findIndex((s) => runsSuite(s) || providers.some((f) => names(s, f)));
      const set = steps.findIndex((s) => /CLODE_MATRIX_OUT=\S[^\n]*>>\s*"?\$GITHUB_ENV/.test(s));
      if (set < 0) findings.push(`${at} runs ${list} without CLODE_MATRIX_OUT, so the cells it judges are never recorded`);
      else if (first >= 0 && set > first) findings.push(`${at} sets CLODE_MATRIX_OUT only after a step that already ran a cell provider`);
      const ups = steps.map((s, k) => ({ s, k })).filter(({ s }) => /actions\/upload-artifact@/.test(s) && /\bname:\s*matrix-results-/.test(s));
      if (!ups.length) { findings.push(`${at} runs ${list} but uploads no matrix-results-* artifact`); continue; }
      for (const { s, k } of ups) {
        const name = /\bname:\s*(matrix-results-[^\n]*?)\s*$/m.exec(s)[1];
        owners.set(name, [...(owners.get(name) || []), at]);
        if (!/\boverwrite:\s*true\b/.test(s)) findings.push(`${at} uploads ${name} without overwrite: true, so a re-run collides with its own earlier cells`);
        if (!/^\s*if:.*(?:!\s*cancelled\(\)|\balways\(\))/m.test(s)) findings.push(`${at} uploads ${name} only when nothing failed: a red cell is the one to report`);
        if (!/\bpath:\s*\$\{\{\s*runner\.temp\s*\}\}\/matrix\s*$/m.test(s)) findings.push(`${at} uploads ${name} from somewhere other than $RUNNER_TEMP/matrix, where CLODE_MATRIX_OUT writes`);
        if (steps.some((t, n) => n > k && (runsSuite(t) || providers.some((f) => names(t, f))))) findings.push(`${at} uploads ${name} before its last cell provider has run`);
        if (/^ {4}strategy:/m.test(block) && !/\$\{\{\s*matrix\./.test(name)) findings.push(`${at} is a matrix, and every row uploads ${name}: the last one replaces the others`);
      }
    }
  }
  for (const [name, at] of owners) if (at.length > 1) findings.push(`artifact ${name} is uploaded by ${at.join(' and ')}: one replaces the other's cells`);
  const ci = jobBlocks(texts[CI] || '');
  const matrix = ci.get(MATRIX_JOB);
  if (!matrix) findings.push(`${CI} has no ${MATRIX_JOB} job: nothing judges the cells`);
  else {
    if (!/actions\/download-artifact@/.test(matrix) || !/\bpattern:\s*matrix-results-\*/.test(matrix)) findings.push(`${MATRIX_JOB} does not download matrix-results-*`);
    if (!/CLODE_MATRIX_RESULTS:/.test(matrix) || !matrix.includes(`${MATRIX_DIR}gate.test.cjs`)) findings.push(`${MATRIX_JOB} never runs gate.test.cjs over CLODE_MATRIX_RESULTS`);
    if (!/^\s+CLODE_MATRIX_COLLECTED: '1'/m.test(matrix)) findings.push(`${MATRIX_JOB} does not set CLODE_MATRIX_COLLECTED, so an artifact that never arrived is not named`);
    if (!/^\s+CLODE_MATRIX_NEEDS: \$\{\{ toJSON\(needs\) \}\}/m.test(matrix)) findings.push(`${MATRIX_JOB} does not set CLODE_MATRIX_NEEDS to toJSON(needs), so a cell nobody judged cannot be told from one whose job failed`);
    if (!/^ {4}if:.*!\s*cancelled\(\)/m.test(matrix)) findings.push(`${MATRIX_JOB} is skipped when a job it needs fails: a dead leg must show as unmeasured, not as no matrix`);
    const needs = needsOf(matrix);
    // suite.yml's job runs under the ci.yml jobs that call it.
    const callers = [...ci].filter(([, b]) => b.includes(`uses: ./${SUITE}`)).map(([j]) => j);
    const waits = reporting.flatMap(({ wf, job }) => (wf === CI ? [job] : wf === SUITE ? callers : []));
    for (const j of new Set(waits)) if (!needs.includes(j)) findings.push(`${MATRIX_JOB} does not need ${j}, so it can judge before that job's cells exist`);
  }
  return { findings, examined: reporting.length,
    note: `${providers.length} cell providers; run by ${reporting.map((r) => r.job).join(', ')}` };
}

const PROVIDERS = providerFiles();

// One job reporting as it should, to break one line at a time; and the job that judges it.
const P = 'test/fidelity/rows.test.cjs';
const good = `jobs:
  pty:
    runs-on: ubuntu-latest
    steps:
      - run: echo "CLODE_MATRIX_OUT=$RUNNER_TEMP/matrix" >> "$GITHUB_ENV"
      - run: node --test ${P}
      - uses: actions/upload-artifact@v7
        if: \${{ !cancelled() }}
        with:
          name: matrix-results-pty
          path: \${{ runner.temp }}/matrix
          overwrite: true
  fidelity-matrix:
    needs: [changes, pty]
    if: needs.changes.outputs.code != 'false' && !cancelled()
    steps:
      - uses: actions/download-artifact@v8
        with:
          pattern: matrix-results-*
      - env:
          CLODE_MATRIX_RESULTS: x
          CLODE_MATRIX_COLLECTED: '1'
          CLODE_MATRIX_NEEDS: \${{ toJSON(needs) }}
        run: node --test test/fidelity/matrix/gate.test.cjs
`;
const fixture = (from, to) => {
  if (from !== undefined) assert.ok(good.includes(from), `the fixture has ${from}`);
  return check({ texts: { [CI]: from === undefined ? good : good.replace(from, to) }, providers: [P] });
};

guardTests(defineGuard({
  name: 'ci-matrix-reports',
  floor: 4,   // the suite, both node-shim oracles, linux-x64-pty
  read: () => ({ providers: PROVIDERS, texts: Object.fromEntries(fs.readdirSync(path.join(REPO, WORKFLOWS)).filter((f) => /\.ya?ml$/.test(f))
    .map((f) => [`${WORKFLOWS}/${f}`, fs.readFileSync(path.join(REPO, WORKFLOWS, f), 'utf8')])) }),
  scan: check,
  control: () => ({ providers: [P], texts: { [CI]: good.replace(/ {6}- run: echo[^\n]*\n/, '') } }),
}));

test('ci-matrix-reports: the providers it derives are the ones in the tree', () => {
  for (const f of ['test/fidelity/tools-local.test.cjs', 'test/fidelity/slash-command-diff.test.cjs', 'test/shim/node-shim-differential.test.cjs', 'test/shim/shim-surface.test.cjs']) {
    assert.ok(PROVIDERS.includes(f), `${f}: ${PROVIDERS.join(', ')}`);
  }
  assert.ok(!PROVIDERS.some((f) => f.startsWith(MATRIX_DIR)));
});

test('ci-matrix-reports: only an explicit list of non-provider files can run without a matrix report', () => {
  const reports = (command) => fixture(`node --test ${P}`, command).examined;
  const focused = 'node test/run.mjs --online --test-concurrency=1 test/a.test.cjs';
  assert.strictEqual(reports(focused), 0);
  assert.strictEqual(reports(focused + ' \\\n            test/x/b.test.cjs'), 0);
  for (const run of ['node test/run.mjs', 'node test/run.mjs --offline', 'node test/run.mjs $FILES',
    focused + ' "$OTHER"', focused + ' && npm test', focused + '\n          node test/run.mjs',
    focused + ' \\\n            ' + P]) assert.strictEqual(reports(run), 1, run);
});

test('ci-matrix-reports: each way a job can fail to report is its own finding', () => {
  assert.deepStrictEqual(fixture().findings, []);
  assert.strictEqual(fixture().examined, 1);
  for (const [from, to, want] of [
    ['CLODE_MATRIX_OUT=', 'OTHER=', /without CLODE_MATRIX_OUT/],
    ['name: matrix-results-pty', 'name: other', /uploads no matrix-results-\*/],
    ['          overwrite: true\n', '', /without overwrite/],
    ['        if: ${{ !cancelled() }}\n', '', /only when nothing failed/],
    ['/matrix\n', '/elsewhere\n', /somewhere other than/],
    ['          overwrite: true\n', `          overwrite: true\n      - run: node --test ${P}\n`, /before its last cell provider/],
    ['    runs-on: ubuntu-latest\n', '    strategy:\n      matrix: {}\n', /the last one replaces the others/],
    ['needs: [changes, pty]', 'needs: [changes]', /does not need pty/],
    ["if: needs.changes.outputs.code != 'false' && !cancelled()", "if: needs.changes.outputs.code != 'false'", /is skipped when a job it needs fails/],
    ['pattern: matrix-results-*', 'pattern: gates-ran-*', /does not download/],
    ['CLODE_MATRIX_RESULTS: x', 'X: x', /never runs gate\.test\.cjs over/],
    ["CLODE_MATRIX_COLLECTED: '1'", 'X: x', /an artifact that never arrived is not named/],
    ['CLODE_MATRIX_NEEDS:', 'X:', /cannot be told from one whose job failed/],
    ['  fidelity-matrix:', '  other:', /has no fidelity-matrix job/],
  ]) assert.match(fixture(from, to).findings.join('\n'), want, `${from} -> ${to}`);
  const late = good.replace(/( {6}- run: echo[^\n]*\n)( {6}- run: node[^\n]*\n)/, '$2$1');
  assert.match(check({ texts: { [CI]: late }, providers: [P] }).findings.join('\n'), /only after a step that already ran/);
  const twice = good.replace('  fidelity-matrix:', `${/ {2}pty:[\s\S]*?(?= {2}fidelity-matrix:)/.exec(good)[0].replace('pty:', 'pty2:')}  fidelity-matrix:`);
  assert.match(check({ texts: { [CI]: twice }, providers: [P] }).findings.join('\n'), /matrix-results-pty is uploaded by/);
});

test('expectedArtifacts: every artifact a ci.yml run uploads, one per suite row', () => {
  assert.deepStrictEqual(expectedArtifacts(), ['matrix-results-linux-x64-pty', 'matrix-results-macos-latest-darwin-arm64',
    'matrix-results-node-shim-oracle', 'matrix-results-node-shim-oracle-darwin', 'matrix-results-ubuntu-latest-linux-x64-glibc',
    'matrix-results-ubuntu-latest-linux-x64-musl', 'matrix-results-windows-latest-windows-amd64']);
  assert.deepStrictEqual(expectedArtifacts({ [CI]: good }), ['matrix-results-pty']);
  const odd = good.replace('matrix-results-pty', 'matrix-results-${{ github.job }}');
  assert.throws(() => expectedArtifacts({ [CI]: odd }), /cannot spell out/);
  const by = Object.fromEntries(expectedReports().map((r) => [r.artifact.slice('matrix-results-'.length), `${r.job} ${r.platform}`]));
  assert.strictEqual(by['node-shim-oracle'], 'node-shim-oracle linux-x64-musl', 'its container is alpine');
  assert.strictEqual(by['linux-x64-pty'], 'linux-x64-pty linux-x64-glibc');
  assert.strictEqual(by['node-shim-oracle-darwin'], 'node-shim-oracle-darwin darwin-arm64');
  assert.strictEqual(by['ubuntu-latest-linux-x64-musl'], 'test linux-x64-musl');
  assert.strictEqual(by['macos-latest-darwin-arm64'], 'test-macos darwin-arm64', 'each call uploads its own rows');
  assert.throws(() => expectedReports({ [CI]: good.replace('ubuntu-latest', 'freebsd-latest') }), /cannot tell which matrix platform/);
});

test('ci-matrix-reports: a step that runs tests as another user opens its own step summary first', () => {
  const RUN = `      - run: node --test ${P}\n`;
  assert.ok(good.includes(RUN));
  const as = (...lines) => check({ texts: { [CI]: good.replace(RUN, `      - name: s\n        run: |\n${lines.map((l) => `          ${l}\n`).join('')}`) }, providers: [P] }).findings;
  const open = 'chmod a+w "$GITHUB_STEP_SUMMARY"';
  for (const run of [`su node -s /bin/bash -c 'npm test'`, `sudo -E -u node node --test ${P}`, `runuser -u node -- node test/run.mjs`]) {
    assert.match(as(run).join('\n'), /"s" runs tests as another user without first opening \$GITHUB_STEP_SUMMARY/, run);
    assert.deepStrictEqual(as(open, run), [], run);
    assert.match(as(run, open).join('\n'), /without first opening/, `opened too late: ${run}`);
    assert.match(as(`# ${open}`, run).join('\n'), /without first opening/, `opened only in a comment: ${run}`);
  }
  assert.deepStrictEqual(as(`node --test ${P}   # not as su node`), [], 'its own user');
  // an earlier step's chmod opened an earlier step's file
  const split = good.replace(RUN, `      - run: ${open}\n      - run: su node -c 'npm test'\n`);
  assert.match(check({ texts: { [CI]: split }, providers: [P] }).findings.join('\n'), /without first opening/);
});
