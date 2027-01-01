'use strict';
// Live probe for manual release dry runs. Keep the download and all products
// in the guest's private scratch, outside the workspace returned to the runner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function checkLaunch(asset, scratch, run = spawnSync) {
  const home = fs.mkdtempSync(path.join(scratch, 'baude-smoke-'));
  try {
    const builder = path.join(home, 'clode');
    const claude = path.join(home, '.local', 'bin', 'claude');
    fs.copyFileSync(asset, builder);
    fs.chmodSync(builder, 0o700);
    const cwd = path.join(home, 'project');
    fs.mkdirSync(cwd);
    function invoke(file, args, status) {
      const start = Date.now();
      const result = run(file, args, { cwd, encoding: 'utf8', timeout: 360000, killSignal: 'SIGKILL',
        env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, DISABLE_AUTOUPDATER: '1' } });
      if (result.error) throw result.error;
      const label = path.basename(file) + ' ' + args.join(' ');
      console.log(label, Date.now() - start, 'ms, exit', result.status);
      assert.equal(result.status, status, label + ' failed: ' + (result.signal || result.stderr || result.stdout));
      if (status === 1) assert.equal(result.stderr, '');
      return result.stdout;
    }
    invoke(builder, ['install'], 0);
    const version = invoke(claude, ['--version'], 0);
    assert.match(version, /^\d+\.\d+\.\d+ \(Claude Code\)\n$/);
    console.log('Installed version', version.trim());
    assert.equal(invoke(claude, ['--version'], 0), version);
    assert.equal(invoke(claude, ['-p', 'hello'], 1), 'Not logged in · Please run /login\n');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
if (require.main === module) checkLaunch(process.argv[2], process.argv[3]);
module.exports = { checkLaunch };
