'use strict';
// sleep-copy.cjs: sleepCopy(dest) puts a sleep program at `dest` that really runs there, for tests that need a running
// process whose file is called, say, 2.1.340. A plain copy of /bin/sleep does not always run:
// - Ubuntu 26.04's is a multi-call binary that goes by its own name (a copy: "Requested utility `2.1` does not match
//   executable name", exit 1). GNU's own sleep is /usr/bin/gnusleep there.
// - macOS 27 on arm64 kills (SIGKILL) a copy of Apple's run from another path, until it is signed again ad hoc.
// Either way the process is gone before anything can look for it, so the copy is run once before it is handed out.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runs(file) {
  const r = spawnSync(file, ['0'], { encoding: 'utf8' });
  if (r.status === 0) return null;
  return (r.error && r.error.message) || (r.signal && `killed by ${r.signal}`) || r.stderr.trim() || `status ${r.status}`;
}

function sleepCopy(dest) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-sleep-'));
  const tried = [];
  try {
    for (const p of ['/bin/sleep', '/usr/bin/gnusleep', '/usr/bin/sleep'].filter((f) => fs.existsSync(f))) {
      const probe = path.join(d, '2.1.340');  // a name no multi-call binary answers to, whatever `dest` is called
      fs.rmSync(probe, { force: true });
      fs.copyFileSync(p, probe);
      fs.chmodSync(probe, 0o755);
      let why = runs(probe);
      if (why && process.platform === 'darwin') {
        const s = spawnSync('/usr/bin/codesign', ['-f', '-s', '-', probe], { encoding: 'utf8' });
        why = s.status === 0 ? runs(probe) : `${why}; codesign: ${(s.error && s.error.message) || s.stderr.trim()}`;
      }
      if (!why) {
        fs.copyFileSync(probe, dest);
        fs.chmodSync(dest, 0o755);
        return;
      }
      tried.push(`${p}: ${why}`);
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  throw new Error(`no sleep here runs under another name (${tried.join('; ')})`);
}

module.exports = { sleepCopy };
