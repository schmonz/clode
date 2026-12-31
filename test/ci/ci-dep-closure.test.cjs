'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// A JOB THAT INSTALLS QUAUDE'S CLOSURE (deps/claude) INSTALLS THE BUILDER'S TOO (deps/clode). A test that builds a
// naude takes postject from deps/clode/node_modules (scripts/build-naude.mjs), and which tests do that is not a job's
// to know: the suite rows lacked deps/clode and their naude rows died "Cannot find module .../postject" (fixed in
// suite.yml, 2026-12-08), then node-shim-oracle-darwin died the same way the same day (ci 48003080581). Read from
// every workflow, comments stripped, so neither half can be dropped from one job alone.
const fs = require('node:fs');
const path = require('node:path');
const { jobBlocks } = require('../ci-gates.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');

const WF = path.join(__dirname, '../..', '.github', 'workflows');
// a job that runs node's test runner (directly, through test/run.mjs, or as `npm test`, which is test/run.mjs); a
// build-only job (release.yml's darwin-universal, naude-cross.yml's builds) installs deps/claude to assemble, and
// runs no test that could build a naude
const RUNS_TESTS = /(?:^|\s)--test(?:\s|$)|test\/run\.mjs|\bnpm\s+test\b/m;
const installs = (block, prefix) => new RegExp(`npm\\s+(?:ci|install)\\b[^\\n]*--prefix\\s+${prefix.replace('/', '\\/')}\\b`).test(block);

function scan({ workflows }) {
  const findings = [];
  let examined = 0;
  for (const { file, text } of workflows) {
    for (const [job, block] of jobBlocks(text)) {
      if (!installs(block, 'deps/claude') || !RUNS_TESTS.test(block)) continue;
      examined++;
      if (!installs(block, 'deps/clode')) findings.push(`${file} ${job}: installs deps/claude but not deps/clode, so a naude its tests build finds no postject`);
    }
  }
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'ci-dep-closure',
  // ci.yml's three Windows jobs, both node-shim oracles, native-builder-oracle and linux-x64-pty; suite.yml's row;
  // release.yml's be-bytecode-oracle; upstream-drift.yml's anchors
  floor: 10,
  read: () => ({ workflows: fs.readdirSync(WF).filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ file: f, text: fs.readFileSync(path.join(WF, f), 'utf8') })) }),
  scan,
  control: () => ({ workflows: [{ file: 'ci.yml', text: [
    'jobs:',
    '  half:',
    '    steps:',
    '      - run: npm ci --prefix deps/claude',
    '      - run: node --test test/x.test.cjs',
    '      # npm ci --prefix deps/clode  (a comment installs nothing)',
  ].join('\n') }] }),
}));
