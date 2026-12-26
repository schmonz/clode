'use strict';
// sleep-copy.cjs: a sleep program that still runs when it is copied under another name, for tests that need a real
// running process whose file is called, say, 2.1.340. /bin/sleep is not always one: Ubuntu 26.04's is a multi-call
// binary that goes by its own name (a copy: "Requested utility `2.1` does not match executable name", exit 1), so the
// copy is gone before anything can look for it. GNU's own sleep is /usr/bin/gnusleep there.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

let found;
function sleepBinary() {
  if (found) return found;
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-sleep-'));
  const tried = [];
  try {
    for (const p of ['/bin/sleep', '/usr/bin/gnusleep', '/usr/bin/sleep'].filter((f) => fs.existsSync(f))) {
      const copy = path.join(d, '2.1.340');
      fs.copyFileSync(p, copy);
      fs.chmodSync(copy, 0o755);
      const r = spawnSync(copy, ['0'], { encoding: 'utf8' });
      if (r.status === 0) return (found = p);
      tried.push(`${p}: ${(r.error && r.error.message) || r.stderr.trim() || `status ${r.status}`}`);
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  throw new Error(`no sleep here runs under another name (${tried.join('; ')})`);
}

module.exports = { sleepBinary };
