'use strict';
// THE GATE LIST test/run.mjs writes (CLODE_GATES_REPORT=<dir>), both halves: the reporter's arguments, and its last line.
//
// THE LAST LINE. A list says what a run reported, not whether the run got to its end; ci.yml's `needs` cannot
// say it either, since needs.test is one result for three suite rows. So test/run.mjs adds one record, { type: 'run:end' },
// beside its suite.jsonl when `node --test` ended by itself (0, or 1 for failing tests) and printed its summary. A run
// killed part way leaves none, and test/ci-gates.cjs then takes its silence about a test as unknown. It says the RUNNER ended, not
// that every file did: a file whose process died is a record under the file's own name, which ci-gates.cjs reads itself.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
function gatesReportArgs(dir) {
  if (!dir) return [];
  fs.mkdirSync(dir, { recursive: true });
  // A file URL, not a path: node imports a custom reporter, and a Windows path (D:\...) is not an import specifier.
  return ['--test-reporter', pathToFileURL(path.join(__dirname, '..', 'cell-reporter.mjs')).href,
    '--test-reporter-destination', path.join(dir, 'suite.jsonl')];
}
function writeRunEnd(dir, res, sawSummary) {
  if (!dir || res.signal || ![0, 1].includes(res.status) || !sawSummary) return;
  fs.writeFileSync(path.join(dir, 'run-end.jsonl'), `${JSON.stringify({ type: 'run:end' })}\n`);
}
module.exports = { gatesReportArgs, writeRunEnd };
