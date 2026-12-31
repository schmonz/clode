'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// node-shim's net.Server answers as node's does (2026-12-07; it threw "net.Server#listen not implemented"): the
// synchronous _listen2 bind that bun-shim's Bun.listen builds on, node's EADDRINUSE shape, an accepted connection's
// events and writes, close() twice (ERR_SERVER_NOT_RUNNING), and unref(). The probe's rows under host node are the
// oracle. net.createServer keeps its sandbox refusal (test/shim/node-shim-net.test.cjs).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const helper = require('../lib/node-shim-helper.cjs');

const PROBE = path.join(__dirname, '..', 'fixtures', 'net-server-probe.cjs');
function rows(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.signal, null, `the probe did not exit by itself (an unref'd server held it?): ${r.stdout}${r.stderr}`);
  const line = (r.stdout || '').trim().split('\n').pop();
  assert.ok(line && line.startsWith('['), `the probe printed no rows (status ${r.status}): ${r.stdout}${r.stderr}`);
  return JSON.parse(line);
}

test('net.Server under tjs + node-shim answers every row as host node does', (t) => {
  if (helper.skipUnlessTjs(t)) return;
  const oracle = rows(process.execPath, [PROBE]);
  assert.ok(oracle.length >= 12, `the oracle answered too few rows: ${JSON.stringify(oracle)}`);
  const [cmd, argv] = helper.engineSpawn(['run', helper.LOADER, PROBE]);
  assert.deepStrictEqual(rows(cmd, argv), oracle);
});
