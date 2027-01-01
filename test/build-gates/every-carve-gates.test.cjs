'use strict';
// forced-win32: spawn-injected: only the pure maySkipMachineCode policy and workflow text are checked. No carve is run.
// The pin and a manual bump must still attempt a carve. Only next may
// classify a verified machine-code artifact as inapplicable.
const fs = require('node:fs');
const path = require('node:path');
const { maySkipMachineCode } = require('../../scripts/ci/every-carve.mjs');
const { defineGuard, guardTests } = require('../guard.cjs');

guardTests(defineGuard({
  name: 'every-carve-format-policy',
  read: () => ({ workflow: fs.readFileSync(path.join(__dirname, '../../.github/workflows/upstream-drift.yml'), 'utf8') }),
  scan({ workflow }) {
    const commands = workflow.split(/\r?\n/).filter((line) => /^\s*run: node scripts\/ci\/every-carve\.mjs /.test(line));
    const findings = [];
    const pin = commands.find((line) => line.includes('--version pin '));
    const next = commands.find((line) => line.includes('@anthropic-ai/claude-code@next version'));
    if (!pin || pin.includes('--skip-machine-code') || maySkipMachineCode('pin', ['--skip-machine-code']))
      findings.push('the pinned carve must be unconditional');
    if (!next || !maySkipMachineCode('2.1.358', next.split(/\s+/)) || maySkipMachineCode('2.1.358', []))
      findings.push('only next should opt in to per-platform machine-code skips');
    return { examined: commands.length, findings };
  },
  floor: 2,
  control: () => ({ workflow: 'run: node scripts/ci/every-carve.mjs --version pin --skip-machine-code\n'
    + 'run: node scripts/ci/every-carve.mjs --version "$(npm view @anthropic-ai/claude-code@next version)" --skip-machine-code' }),
}));
