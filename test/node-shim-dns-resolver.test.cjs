'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { runLoader, skipUnlessTjs } = require('./node-shim-helper.cjs');

function fixture(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dns-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'probe.cjs');
  fs.writeFileSync(file, source);
  return file;
}

test('dns.ADDRCONFIG matches host headers', t => {
  if (skipUnlessTjs(t)) return;
  const host = require('node:dns');
  const result = runLoader(fixture(t, 'console.log(JSON.stringify({ ADDRCONFIG: require("node:dns").ADDRCONFIG }));'));
  assert.equal(result.status, 0, result.stderr);
  const shim = JSON.parse(result.stdout);
  assert.equal(shim.ADDRCONFIG, host.ADDRCONFIG);
});
