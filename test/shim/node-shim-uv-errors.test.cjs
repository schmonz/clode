'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// libuv's error table under node-shim is host node's, entry for entry, on whatever platform the suite runs: number,
// name and text. The shim's fs errors take their errno and text from it by name, so on Windows they say -4058 and
// "no such file or directory" for ENOENT where they said -2 and "unknown error" (ci 47978115857: ~400 rows of
// node-shim-differential, Bun.file's messages, rg's error text). Judged on every OS the suite runs, Windows included.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const util = require('node:util');
const { skipUnlessTjs, runLoader } = require('../lib/node-shim-helper.cjs');

const PROG = `
const util = require('node:util');
const fs = require('node:fs');
const map = [...util.getSystemErrorMap()];
const msg = [util.getSystemErrorMessage(-1), util.getSystemErrorMessage(-99999)];
let e; try { fs.readFileSync(process.argv[2]); } catch (x) { e = { code: x.code, errno: x.errno, message: x.message, syscall: x.syscall }; }
console.log(JSON.stringify({ map, msg, e }));
`;

test('util.getSystemErrorMap and getSystemErrorMessage answer as host node, and an fs error carries libuv\'s number and text', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-uv-errors-'));
  try {
    const f = path.join(dir, 'p.cjs');
    fs.writeFileSync(f, PROG);
    const missing = path.join(dir, 'missing');
    const r = runLoader(f, [missing]);
    assert.strictEqual(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout.trim().split('\n').pop());
    const sorted = (m) => [...m].sort((a, b) => a[0] - b[0]);
    assert.deepStrictEqual(sorted(got.map), sorted(util.getSystemErrorMap()));
    assert.deepStrictEqual(got.msg, [util.getSystemErrorMessage(-1), util.getSystemErrorMessage(-99999)]);
    let want;
    try { fs.readFileSync(missing); } catch (x) { want = { code: x.code, errno: x.errno, message: x.message, syscall: x.syscall }; }
    assert.deepStrictEqual(got.e, want);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
