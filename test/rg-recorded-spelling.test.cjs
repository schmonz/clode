'use strict';
// test/rg-recorded-spelling.cjs, driven as Windows from any host: the separators of an answer read as a POSIX-recorded
// table spells them, the escaped pair in --json, and a row whose recorded answer has a backslash of its own untouched.
const test = require('node:test');
const assert = require('node:assert');
const { asRecorded } = require('./rg-recorded-spelling.cjs');

test('a Windows answer reads with the recorded table\'s separators, and nowhere else', () => {
  const w = { platform: 'win32' };
  assert.strictEqual(asRecorded('q/early\\early.dat:1:x\n', 'q/early/early.dat:1:x\n', w), 'q/early/early.dat:1:x\n');
  assert.strictEqual(asRecorded('.\\a.txt\0', './a.txt\0', w), './a.txt\0');
  assert.strictEqual(asRecorded('{"text":"one\\\\only.txt"}\n{"text":"a\\n"}', '{"text":"one/only.txt"}', { ...w, json: true }),
    '{"text":"one/only.txt"}\n{"text":"a\\n"}');
  assert.strictEqual(asRecorded('a\\b:x\n', 'a\\b:x\n', w), 'a\\b:x\n');
  assert.strictEqual(asRecorded('q/early\\early.dat\n', 'q/early/early.dat\n', { platform: 'linux' }), 'q/early\\early.dat\n');
});
