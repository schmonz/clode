'use strict';
// test/lib/rg-recorded-spelling.cjs, driven as Windows from any host: the separators of an answer read as a POSIX-recorded
// table spells them, the escaped pair in --json with the bytes it printed, and a recorded backslash of its own kept.
const test = require('node:test');
const assert = require('node:assert');
const { asRecorded } = require('../lib/rg-recorded-spelling.cjs');

test('a Windows answer reads with the recorded table\'s separators, and nowhere else', () => {
  const w = { platform: 'win32' };
  assert.strictEqual(asRecorded('q/early\\early.dat:1:x\n', 'q/early/early.dat:1:x\n', w), 'q/early/early.dat:1:x\n');
  assert.strictEqual(asRecorded('.\\a.txt\0', './a.txt\0', w), './a.txt\0');
  assert.strictEqual(asRecorded('a\\b:x\n', 'a\\b:x\n', w), 'a\\b:x\n');
  assert.strictEqual(asRecorded('q/early\\early.dat\n', 'q/early/early.dat\n', { platform: 'linux' }), 'q/early\\early.dat\n');
});

test('a recorded backslash of its own is kept; only a separator between two names reads as /', () => {
  // RG-BINARY-QUIT on Windows CI for 2e1b1e3f, verbatim
  const got = 'q/late\\late.dat:1:first needle line\nq/late\\late.dat: WARNING: stopped searching binary file after match (found "\\0" byte around offset 120030)\n';
  const want = 'q/late/late.dat:1:first needle line\nq/late/late.dat: WARNING: stopped searching binary file after match (found "\\0" byte around offset 120030)\n';
  assert.strictEqual(asRecorded(got, want, { platform: 'win32' }), want);
});

test('--json: the escaped pair reads as /, and each end record and the summary count the bytes as / prints them', () => {
  const rec = (p, bp) => [
    `{"type":"begin","data":{"path":{"text":"${p}"}}}`,
    `{"type":"match","data":{"path":{"text":"${p}"},"lines":{"text":"a\\n"}}}`,
    `{"type":"end","data":{"path":{"text":"${p}"},"binary_offset":null,"stats":{"bytes_printed":${bp}}}}`,
  ];
  const got = [...rec('.\\\\two\\\\1.txt', 104), ...rec('.\\\\a.txt', 52),
    '{"data":{"stats":{"bytes_printed":156}},"type":"summary"}', ''].join('\n');
  const want = [...rec('./two/1.txt', 100), ...rec('./a.txt', 50),
    '{"data":{"stats":{"bytes_printed":150}},"type":"summary"}', ''].join('\n');
  assert.strictEqual(asRecorded(got, want, { platform: 'win32', json: true }), want);
});

test('--json: a line\'s own backslash is never a separator; only a path field is respelled', () => {
  // RG-JSON-ESCAPE on Windows CI for ba718460: esc.txt holds `b\\c`, escaped in JSON as the separator's pair
  const got = '{"type":"match","data":{"path":{"text":"sub\\\\esc.txt"},"lines":{"text":"q\\"b\\\\c mark\\n"}}}\n'
    + '{"type":"end","data":{"path":{"text":"sub\\\\esc.txt"},"stats":{"bytes_printed":100}}}\n';
  const want = '{"type":"match","data":{"path":{"text":"sub/esc.txt"},"lines":{"text":"q\\"b\\\\c mark\\n"}}}\n'
    + '{"type":"end","data":{"path":{"text":"sub/esc.txt"},"stats":{"bytes_printed":99}}}\n';
  assert.strictEqual(asRecorded(got, want, { platform: 'win32', json: true }), want);
  assert.strictEqual(asRecorded(got, 'something else', { platform: 'win32', json: true }), want);
});
