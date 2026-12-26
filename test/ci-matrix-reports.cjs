'use strict';
// ci-matrix-reports.cjs: which matrix-results-* artifacts a ci.yml run should upload, read from the workflows. The
// fidelity-matrix job (test/fidelity/matrix/gate.cjs) asks, so a job whose artifact never arrived is named instead of
// just being absent. ci-matrix-reports.test.cjs holds every job that reports cells to uploading one.
const fs = require('node:fs');
const path = require('node:path');
const { jobBlocks, CI, SUITE } = require('./ci-gates.cjs');

const REPO = path.join(__dirname, '..');
const MATRIX_DIR = 'test/fidelity/matrix/';   // the matrix's own tests, which report nothing about a subject
const REPORTS = /\b(?:judgeCells|guardCells|noteToolCells|reportCell|reportVerdict)\s*\(/;

// Every tracked-shaped test file under test/ (no node_modules), repo-relative.
function testFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return testFiles(p);
    return e.name.endsWith('.test.cjs') ? [path.relative(REPO, p).split(path.sep).join('/')] : [];
  });
}
// THE CELL PROVIDERS: every test that reports cells, read from the tree.
function providerFiles() {
  const { NODE_API_PROVIDERS } = require('./fidelity/matrix/rows/node-api.cjs');
  return testFiles(path.join(REPO, 'test')).filter((f) => !f.startsWith(MATRIX_DIR)
    && (NODE_API_PROVIDERS.includes(f) || REPORTS.test(fs.readFileSync(path.join(REPO, f), 'utf8'))));
}

const stepsOf = (block) => block.split(/^ {6}- /m).slice(1);
const workflowTexts = () => Object.fromEntries([CI, SUITE].map((f) => [f, fs.readFileSync(path.join(__dirname, '..', f), 'utf8')]));

// A job's `matrix: include:` rows, their one-line values: [{ os, engine, row, ... }].
function matrixRows(block) {
  const rows = [];
  let at = null;   // the indentation of the current row's keys
  for (const line of block.split('\n')) {
    const first = /^( {10})- ([\w-]+):\s*(\S+)\s*$/.exec(line);
    if (first) { rows.push({ [first[2]]: first[3] }); at = `${first[1]}  `; continue; }
    const key = /^( +)([\w-]+):\s*(\S+)\s*$/.exec(line);
    if (at !== null && /^ {0,9}\S/.test(line)) at = null;
    else if (at !== null && key && key[1] === at) rows[rows.length - 1][key[2]] = key[3];
  }
  return rows;
}
const rowsOf = (block) => { const r = matrixRows(block); return r.length ? r : [{}]; };

// The matrix platform a job judges: its row's engine, else what it runs on (a musl container over the runner's own libc).
const RUNNERS = { ubuntu: 'linux-x64-glibc', macos: 'darwin-arm64', windows: 'windows-amd64' };
function platformOf(block, row) {
  if (row.engine) return row.engine;
  if (/^ +image:\s*node:\S*-alpine/m.test(block)) return 'linux-x64-musl';
  const p = RUNNERS[(/^ {4}runs-on:\s*([a-z]+)-/m.exec(block) || [])[1]];
  if (!p) throw new Error(`cannot tell which matrix platform a job judges from its runs-on: ${block.split('\n').slice(0, 4).join(' ')}`);
  return p;
}

// Every matrix-results-* artifact one ci.yml run should upload, a matrix job's name spelled out per row, with the ci.yml
// job it comes from (whose result says whether it could) and the platform its cells are about. Throws on what it cannot
// spell out: a list that silently lacked one would hide exactly the job that did not report.
// -> [{ artifact, job, platform }], by artifact
function expectedReports(texts = workflowTexts()) {
  const blocks = [...jobBlocks(texts[CI])].flatMap(([job, b]) => (
    b.includes(`uses: ./${SUITE}`) ? [...jobBlocks(texts[SUITE]).values()].map((block) => ({ job, block })) : [{ job, block: b }]));
  const out = new Map();
  for (const { job, block } of blocks) {
    for (const step of stepsOf(block)) {
      const m = /actions\/upload-artifact@/.test(step) && /\bname:\s*(matrix-results-[^\n]*?)\s*$/m.exec(step);
      if (!m) continue;
      for (const row of /\$\{\{/.test(m[1]) ? rowsOf(block) : [{}]) {
        const name = m[1].replace(/\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g, (all, k) => row[k] || all);
        if (/\$\{\{/.test(name)) throw new Error(`cannot spell out the artifact name ${name} for the row ${JSON.stringify(row)}`);
        out.set(name, { artifact: name, job, platform: platformOf(block, row) });
      }
    }
  }
  return [...out.values()].sort((a, b) => (a.artifact < b.artifact ? -1 : 1));
}
const expectedArtifacts = (texts) => expectedReports(texts).map((r) => r.artifact);

module.exports = { stepsOf, expectedReports, expectedArtifacts, providerFiles, MATRIX_DIR };
