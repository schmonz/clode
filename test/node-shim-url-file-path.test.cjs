'use strict';
// url.fileURLToPath under node-shim answers as host node's, for BOTH platforms' rules (node's `windows` option), so
// the Windows branch is judged on every host. It had none: file:///D:/a/b came back "/D:/a/b", and
// module.createRequire of a file URL resolved nothing on Windows (ci 47978115857, node-shim-vm-module).
const test = require('node:test');
const assert = require('node:assert');
const nodeUrl = require('node:url');
const shimUrl = require('../libexec/node-shim/modules/url.cjs');

const CASES = [
  'file:///D:/a/b%20c/x.cjs', 'file:///C:/', 'file://server/share/f', 'file:///d:/x/./y', 'file:///a/b',
  'file:///D:/a%2Fb', 'file:///D:/a%5Cb', 'file:///nodrive/x', 'file://localhost/etc/x', 'file:///tmp/caf%C3%A9',
];
const answer = (fn, u, windows) => { try { return fn(u, { windows }); } catch (e) { return `throws ${e.code}`; } };

test('fileURLToPath: every case, under each platform\'s rule, as host node answers', () => {
  const diffs = [];
  for (const u of CASES) {
    for (const windows of [true, false]) {
      const want = answer(nodeUrl.fileURLToPath, u, windows);
      const got = answer(shimUrl.fileURLToPath, u, windows);
      if (got !== want) diffs.push({ u, windows, node: want, shim: got });
    }
  }
  assert.deepStrictEqual(diffs, []);
});

test('fileURLToPath without the option follows the host, as node does', () => {
  const u = nodeUrl.pathToFileURL(__filename).href;
  assert.strictEqual(shimUrl.fileURLToPath(u), nodeUrl.fileURLToPath(u));
});
