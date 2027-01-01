'use strict';
// Classify the actual provider. Unknown formats must fail the drift job.
const fs = require('node:fs');
const { detectUpstreamFormat } = require('../../libexec/upstream-format.cjs');

function driftFormat(file) {
  return detectUpstreamFormat(fs.readFileSync(file)).kind;
}

if (require.main === module) console.log(driftFormat(process.argv[2]));
module.exports = { driftFormat };
