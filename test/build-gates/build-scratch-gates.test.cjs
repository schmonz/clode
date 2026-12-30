'use strict';
// forced-win32: spawn-injected: stageExecutable and cleanup use only the filesystem. This guard never calls probeExec.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stageExecutable } = require('../../scripts/build-scratch.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');

// A directory at --out must be refused before an assembler runs. Exercise
// a regular destination too so a staging failure on every path cannot pass.
guardTests(defineGuard({
  name: 'executable staging rejects directory destinations',
  floor: 2,
  read() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-destination-'));
    try {
      const dest = path.join(root, 'naude');
      // Use an existing executable as the prior version. The candidate's
      // staging and cleanup must leave its contents byte-for-byte intact.
      const previous = fs.readFileSync(path.resolve(__dirname, '../../build.sh'));
      fs.writeFileSync(dest, previous);
      const staged = stageExecutable(dest, 'win32');
      staged.cleanup();
      const intact = fs.readFileSync(dest).equals(previous);
      fs.unlinkSync(dest);
      fs.mkdirSync(dest);
      let refused = false;
      try { stageExecutable(dest, 'win32').cleanup(); }
      catch (err) {
        if (!/invalid executable destination/.test(err.message)) throw err;
        refused = true;
      }
      return { name: path.basename(staged.file), intact, refused };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  scan({ name, intact, refused }) {
    const findings = [];
    if (name !== 'naude.exe') findings.push('Windows candidate lacks its executable suffix');
    if (!intact) findings.push('changed the existing executable before publication');
    if (!refused) findings.push('accepted a directory as the executable destination');
    return { findings, examined: 2 };
  },
  control: () => ({ name: 'naude.exe', intact: true, refused: false }),
}));
