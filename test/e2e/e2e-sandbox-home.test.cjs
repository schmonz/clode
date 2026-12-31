'use strict';
// The e2e sandbox's home is the home a child sees, on every platform: HOME on POSIX, USERPROFILE on Windows (libuv's
// uv_os_homedir; without USERPROFILE it falls back to the account's real profile, and on the Windows runner every
// sandboxed spawn of the real bundle read the runner's own .claude.json: Windows CI for b17dada1).
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { sandbox } = require('../lib/e2e.cjs');

test('a child spawned with the sandbox env answers os.homedir() with the sandbox home', (t) => {
  const sbx = sandbox(t);
  assert.strictEqual(sbx.env.HOME, sbx.home);
  assert.strictEqual(sbx.env.USERPROFILE, sbx.home);
  const seen = execFileSync(process.execPath, ['-e', 'process.stdout.write(require("os").homedir())'],
    { env: sbx.env, encoding: 'utf8' });
  assert.strictEqual(seen, sbx.home);
});
