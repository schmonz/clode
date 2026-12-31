'use strict';
// A ROW THAT ONLY ONE PLATFORM CAN JUDGE: `skip: onlyOn('darwin', why)` is false on darwin and the reason
// `ONLY darwin: <why>` everywhere else. The suite matrix is ubuntu and windows, so a darwin-only row ran in no CI job
// until a darwin job named its file by hand (2026-12-07: eleven rows in five files). Now the file list is DERIVED from
// this call: node-shim-oracle-darwin runs every test file that calls onlyOn('darwin', ...) (ci.yml) and is judged on
// each of them (test/ci-gates.cjs FILES), and test/ci/platform-only.test.cjs refuses a darwin-gated skip written any
// other way, so a new one cannot miss the darwin job.
const ONLY_RE = /\bonlyOn\(\s*'(darwin)'/;

function onlyOn(platform, why) {
  if (typeof why !== 'string' || !why) throw new Error('onlyOn: say why only that platform can judge this row');
  return process.platform === platform ? false : `ONLY ${platform}: ${why}`;
}

// The test files (repo-relative, '/'-separated) that call onlyOn(platform, ...).
function filesOnlyOn(platform, repo = require('node:path').join(__dirname, '../..')) {
  const fs = require('node:fs');
  const path = require('node:path');
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'fixtures' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.c?js$/.test(e.name)) {
        const m = ONLY_RE.exec(fs.readFileSync(p, 'utf8'));
        if (m && m[1] === platform) out.push(path.relative(repo, p).split(path.sep).join('/'));
      }
    }
  };
  walk(path.join(repo, 'test'));
  return out.sort();
}

module.exports = { onlyOn, filesOnlyOn };

if (require.main === module) console.log(filesOnlyOn(process.argv[2] || 'darwin').join(' '));
