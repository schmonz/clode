'use strict';
// forced-win32: spawn-injected: parsePin is pure. This guard never starts Git or runs the CLI.
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
const { parsePin } = require('../../scripts/runtime-patches.mjs');

guardTests(defineGuard({
  name: 'patch maintenance resolves one commit per pinned source',
  floor: 3,
  read() {
    const text = file => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
    const tjs = text('engine/PINS.md');
    return [['txiki.js', tjs], ['quickjs-ng', tjs], ['blink', text('blink/PIN')]];
  },
  control() {
    const row = 'blink v1 ' + 'a'.repeat(40);
    return [['blink', row + '\n' + row], ['quickjs-ng', ''], ['txiki.js', 'txiki.js v2 short']];
  },
  scan(inputs) {
    const findings = [];
    for (const [name, text] of inputs) {
      try {
        const revision = parsePin(text, name);
        if (!/^[a-f0-9]{40}$/.test(revision)) findings.push(name + ' resolved to ' + revision);
      } catch (error) { findings.push(error.message); }
    }
    return { findings, examined: inputs.length };
  },
}));

require('node:test')('patch pins reject repeated, missing and abbreviated revisions', () => {
  const { throws } = require('node:assert/strict');
  const row = 'blink v1 ' + 'a'.repeat(40);
  for (const text of [row + '\n' + row, '', 'blink v1 aaaaaaaa']) {
    throws(() => parsePin(text, 'blink'), /invalid blink pin/);
  }
});
