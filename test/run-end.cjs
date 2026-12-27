'use strict';
// THE GATE LIST'S LAST LINE. A list says what a run reported, not whether the run got to its end; ci.yml's `needs` cannot
// say it either, since needs.test is one result for three suite rows. So test/run.mjs adds one record, { type: 'run:end' },
// beside its suite.jsonl when `node --test` ended by itself (0, or 1 for failing tests) and printed its summary. A run
// killed part way leaves none, and test/ci-gates.cjs then takes its silence about a test as unknown.
const fs = require('node:fs');
const path = require('node:path');
function writeRunEnd(dir, res, sawSummary) {
  if (!dir || res.signal || ![0, 1].includes(res.status) || !sawSummary) return;
  fs.writeFileSync(path.join(dir, 'run-end.jsonl'), `${JSON.stringify({ type: 'run:end' })}\n`);
}
module.exports = { writeRunEnd };
