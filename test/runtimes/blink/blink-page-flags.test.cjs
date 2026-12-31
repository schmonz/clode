'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../../guard.cjs');

function scan({ patch }) {
  const match = patch.match(/^\+#define PAGE_LANON (0x[0-9a-f]+)/m);
  if (!match) return { examined: 0, findings: ['PAGE_LANON definition missing'] };
  const bit = BigInt(match[1]);
  const addresses = 0xfffn | 0x0000fffffffff000n | 0xfff8000000000000n;
  const findings = [];
  if (bit & addresses) findings.push('PAGE_LANON overlaps a guest or host address bit');
  if (!bit || (bit & (bit - 1n))) findings.push('PAGE_LANON must use one bit');
  return { examined: 1, findings };
}

guardTests(defineGuard({
  name: 'linear-anonymous-page-flag',
  floor: 1,
  read: () => ({ patch: fs.readFileSync(path.join(__dirname, '../../..', 'blink', 'patches',
    '0037-direct-memory-dontneed.patch'), 'utf8') }),
  scan,
  control: () => ({ patch: '+#define PAGE_LANON 0x1000\n' }),
}));
