'use strict';
// forced-win32: spawn-injected: no test here spawns; it reads a committed patch and calls the pure parsePatch
// patch-hunks-gates: the build gate over scripts/build/patch-hunks.cjs, which refuses a hunk git apply would place by
// nearest match. The case it exists for (2026-12-14): quickjs-ng-canonical-le-bytecode.patch's reader hunk had the
// same 3-line context as the writer's loop, and after the quickjs-ng v0.17 bump git apply put it in the writer — the
// writer swapped twice, the reader never, and a big-endian engine could not read one builtin (ci run 49448496119;
// only the netbsd-sparc leg could see it). Read from the committed patch, this holds where each swap CALL lands:
// once in JS_WriteFunctionBytecode, once in JS_ReadFunctionBytecode, as git names each hunk's function.
//
// FLOOR: 2 (the two hunks that insert the operand swap).
// CONTROL: the real patch with the reader hunk's function renamed to the writer's — the shape git apply produced.
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
const { parsePatch } = require('../../scripts/build/patch-hunks.cjs');

const PATCH = path.join(__dirname, '..', '..', 'engine', 'patches', 'quickjs-ng-canonical-le-bytecode.patch');
const WANT = [['JS_WriteFunctionBytecode', 1], ['JS_ReadFunctionBytecode', 1]];

guardTests(defineGuard({
  name: 'canonical-le-swap-placement',
  floor: 2,
  read() { return { text: fs.readFileSync(PATCH, 'utf8') }; },
  scan({ text }) {
    // per hunk: the function git names in its header, and how many swap CALLS it adds (the definition is not a call)
    const files = parsePatch(text).filter((f) => f.file === 'quickjs.c');
    if (!files.length) return { examined: 0, findings: ['the canonical-LE patch has no quickjs.c hunks'] };
    const calls = text.split(/^(?=@@ )/m).slice(1).map((h) => [
      (/^@@ [^@]* @@ (?:static )?\w[\w\s*]*?(\w+)\(/.exec(h) || [])[1],
      (h.match(/^\+\s+bc_bswap_op_operands\(bc_buf, pos,/gm) || []).length,
    ]).filter(([, n]) => n);
    const findings = JSON.stringify(calls) === JSON.stringify(WANT) ? [] : [
      `the operand swap lands in ${JSON.stringify(calls)}, not once in the writer and once in the reader: in the writer `
      + 'twice it is dead on little-endian and fatal on big-endian (ci run 49448496119). Regenerate the patch '
      + '(scripts/build/engine-patch-base.cjs) and let scripts/build/patch-hunks.cjs place it.'];
    return { examined: calls.length, findings };
  },
  control() {
    const text = fs.readFileSync(PATCH, 'utf8');
    return { text: text.replace(/(^@@ [^@]* @@ (?:static )?\w[\w\s*]*?)JS_ReadFunctionBytecode\(/m, '$1JS_WriteFunctionBytecode(') };
  },
}));
