'use strict';
// The key upstream looks a project's trust up by in ~/.claude.json's projects (2.1.337's aMe): the path normalized,
// and on Windows spelled with '/'. Keyed with the host's backslashes the trust dialog paints instead of the session
// (every Windows update-notify capture through CI for 2e1b1e3f). Every seeded trusted project goes through this
// (test/ci/trust-key-seeded.test.cjs refuses one that does not).
const path = require('node:path');

// PURE.
function trustKey(cwd, platform = process.platform) {
  const p = (platform === 'win32' ? path.win32 : path.posix).normalize(cwd);
  return platform === 'win32' ? p.replaceAll('\\', '/') : p;
}
module.exports = { trustKey };
