'use strict';
// scripts/patch-hunks.cjs: a patch hunk is placed by construction or not at all. The case it exists for (2026-12-14):
// quickjs-ng-canonical-le-bytecode.patch's reader hunk had the same 3-line context as the writer's loop, and after the
// v0.17 bump git apply put it in the writer, which only a big-endian leg could see (ci run 49448496119). This builds
// that shape in miniature, so the rule is held on every box, no vendor tree or big-endian host needed.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ambiguousHunks, parsePatch } = require('../scripts/patch-hunks.cjs');

const loop = ['    while (pos < len) {', '        op = buf[pos];', '        n = size(op);', '        switch (fmt(op)) {', '        case A:', '        case B:'];
const file = (pad) => ['static void writer(void) {', ...loop, '        }', '    }', '}', ...Array(pad).fill(''),
  'static void reader(void) {', ...loop, '        }', '    }', '}', ''].join('\n');
// a hunk inserting a line into reader(), written when reader()'s loop started at line `at`
const hunk = (at) => [
  'diff --git a/q.c b/q.c', '--- a/q.c', '+++ b/q.c', `@@ -${at},6 +${at},7 @@`,
  ...loop.slice(0, 3).map((l) => ` ${l}`), '+        swap(buf, pos);', ...loop.slice(3).map((l) => ` ${l}`), ''].join('\n');

function tree(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-hunks-'));
  fs.writeFileSync(path.join(dir, 'q.c'), text);
  return dir;
}

test('a hunk that matches where it says is placed by construction', () => {
  const dir = tree(file(3));
  try {
    const readerLoop = file(3).split('\n').indexOf('static void reader(void) {') + 2;
    assert.deepStrictEqual(ambiguousHunks(hunk(readerLoop), dir, 'p'), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a hunk whose line moved and whose context matches twice is refused, naming both places', () => {
  const dir = tree(file(3));
  try {
    // written against an older file where reader()'s loop sat 900 lines further down
    const f = ambiguousHunks(hunk(920), dir, 'p');
    assert.strictEqual(f.length, 1);
    assert.match(f[0], /q\.c hunk #1 .* matches at 2 places \(lines 2, 1[0-9]\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a hunk whose line moved but whose context is unique is placed by construction', () => {
  const dir = tree(['int a;', ...loop, 'int b;', ''].join('\n'));
  try {
    assert.deepStrictEqual(ambiguousHunks(hunk(500), dir, 'p'), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the parser reads a hunk\'s stated line and its preimage (context and removed lines)', () => {
  const [f] = parsePatch(['--- a/x.c', '+++ b/x.c', '@@ -7,3 +7,3 @@ fn', ' a', '-b', '+B', ' c', ''].join('\n'));
  assert.strictEqual(f.file, 'x.c');
  assert.deepStrictEqual(f.hunks.map((h) => [h.oldStart, h.pre]), [[7, ['a', 'b', 'c']]]);
});

test('canonical-LE: the operand swap is inserted once into the writer and once into the reader, each named by its hunk', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'engine', 'patches', 'quickjs-ng-canonical-le-bytecode.patch'), 'utf8');
  // per hunk: the function git names in its header, and how many swap CALLS it adds (the definition is not a call)
  const calls = text.split(/^(?=@@ )/m).slice(1).map((h) => [
    (/^@@ [^@]* @@ (?:static )?\w[\w\s*]*?(\w+)\(/.exec(h) || [])[1],
    (h.match(/^\+\s+bc_bswap_op_operands\(bc_buf, pos,/gm) || []).length,
  ]).filter(([, n]) => n);
  assert.deepStrictEqual(calls, [['JS_WriteFunctionBytecode', 1], ['JS_ReadFunctionBytecode', 1]],
    'the reader\'s swap must sit in JS_ReadFunctionBytecode; in the writer it is dead on LE and fatal on BE (ci run 49448496119)');
});
