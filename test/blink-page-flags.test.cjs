'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the linear anonymous page flag uses no guest or host address bit', () => {
  const patch = fs.readFileSync(path.join(__dirname, '..', 'blink', 'patches',
    '0037-direct-memory-dontneed.patch'), 'utf8');
  const match = patch.match(/^\+#define PAGE_LANON (0x[0-9a-f]+)/m);
  assert.ok(match, 'PAGE_LANON definition');
  const bit = BigInt(match[1]);
  const guestLow = 0xfffn;
  const hostAddress = 0x0000fffffffff000n;
  const allocatedHigh = 0xfff8000000000000n;
  assert.equal(bit & (guestLow | hostAddress | allocatedHigh), 0n);
  assert.equal(bit & (bit - 1n), 0n, 'one bit only');
});
