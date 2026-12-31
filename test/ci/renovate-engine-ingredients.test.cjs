'use strict';
// Every engine ingredient is tracked by Renovate, read where the code reads it, and never automerged.
//
// WHY. Renovate bumped package.json's engines.node ten times (26.5.1 -> 26.15.0, 2026-07-30 .. 2026-12-09) as "naude
// embedded node" while naude kept embedding deps/clode/node-pin.json's 24.18.0: nothing reads engines.node. A custom
// manager whose regex matches the wrong text, or nothing, fails just as quietly (Renovate logs it and opens no PR). So
// this applies each manager's own regex to the file it names and holds what it extracts to what the code uses.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

// depName -> the version the code itself uses (what the manager must extract)
const USED = {
  'txiki.js': () => /^txiki\.js (v\S+) /m.exec(read('engine/PINS.md'))[1],
  cosmocc: () => require('../../scripts/build/cosmocc-pin.cjs').COSMOCC_VERSION,
  rcodesign: () => JSON.parse(read('deps/clode/rcodesign-pin.json')).version,
  'naude-embedded-node': () => require('../../libexec/clode-node.cjs').PINNED_VERSION,
  ugrep: () => /UGREP_VERSION: '([^']+)'/.exec(read('.github/workflows/suite.yml'))[1],
};

function scan({ renovate, files, used, pkg }) {
  const findings = [];
  let examined = 0;
  const managers = renovate.customManagers || [];
  const rules = renovate.packageRules || [];
  for (const [dep, version] of Object.entries(used)) {
    examined++;
    const m = managers.find((x) => x.depNameTemplate === dep);
    if (!m) { findings.push(`${dep}: no custom manager names it (depNameTemplate)`); continue; }
    const hits = files.filter(([f]) => m.fileMatch.some((re) => new RegExp(re).test(f)));
    if (hits.length !== 1) { findings.push(`${dep}: fileMatch ${JSON.stringify(m.fileMatch)} names ${hits.length} tracked files, not 1`); continue; }
    const [file, text] = hits[0];
    for (const ms of m.matchStrings) {
      const all = [...text.matchAll(new RegExp(ms, 'g'))];
      if (all.length !== 1) { findings.push(`${dep}: ${file}: its regex matches ${all.length} times, not once: ${ms}`); continue; }
      const g = all[0].groups || {};
      if (g.currentValue !== version) findings.push(`${dep}: ${file}: the regex extracts ${JSON.stringify(g.currentValue)}, the code uses ${JSON.stringify(version)}`);
      if (/currentDigest/.test(ms) && !/^[0-9a-f]{40}$/.test(g.currentDigest || '')) findings.push(`${dep}: ${file}: no 40-hex commit captured`);
    }
    const rule = rules.find((r) => Array.isArray(r.matchDepNames) && r.matchDepNames.includes(dep));
    if (!rule || rule.automerge !== false) findings.push(`${dep}: no packageRule names it with automerge: false`);
  }
  examined++;
  if (pkg.engines && pkg.engines.node) findings.push('package.json pins engines.node again: nothing reads it, and Renovate bumps it as if it moved something (naude\'s node is deps/clode/node-pin.json)');
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'renovate-engine-ingredients',
  // Measured 2026-12-14: five ingredients plus the engines.node check.
  floor: 6,
  read: () => {
    const list = execFileSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean);
    const wanted = ['engine/PINS.md', 'scripts/build/cosmocc-pin.cjs', 'deps/clode/rcodesign-pin.json', 'deps/clode/node-pin.json', '.github/workflows/suite.yml'];
    return {
      renovate: JSON.parse(read('.github/renovate.json')),
      // every tracked path (so a fileMatch that names two is seen), with text for the ones a manager reads
      files: list.map((f) => [f, wanted.includes(f) ? read(f) : '']),
      used: Object.fromEntries(Object.entries(USED).map(([k, f]) => [k, f()])),
      pkg: JSON.parse(read('package.json')),
    };
  },
  scan,
  // The state before 2026-12-14: engines.node pinned, no ingredient managers.
  control: () => ({ renovate: { customManagers: [], packageRules: [] }, files: [], used: { cosmocc: '4.0.2' }, pkg: { engines: { node: '26.15.0' } } }),
}));
