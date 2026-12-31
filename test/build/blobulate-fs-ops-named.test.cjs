'use strict';
// libexec/quaude-blobulate.js: every tjs filesystem call either goes through fsOp (which names the op and the path in
// the error) or sits on a line that catches its own failure. WHY: tjs raises an async fs error from C with no
// JavaScript frames, so an unnamed one prints only "Error: EINVAL: invalid argument" — the whole of what the cosmo
// windows-latest smoke said on a8976d29 (CI 49227264243), with five unnamed calls it could have been.
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');

const FILE = 'libexec/quaude-blobulate.js';
const RAW = /\btjs\.(?:readFile|writeFile|readDir|stat|lstat|open|rename|remove|makeDir|realPath|chmod|copyFile)\(/;

function scan({ text }) {
  const findings = [];
  let calls = 0;
  text.split('\n').forEach((line, i) => {
    if (!RAW.test(line)) return;
    calls++;
    if (/fsOp\(/.test(line) || /\btry\b/.test(line)) return;
    findings.push(`${FILE}:${i + 1}: a tjs fs call that neither goes through fsOp nor catches: ${line.trim()}`);
  });
  return { findings, examined: calls, note: `${calls} tjs fs call(s)` };
}

guardTests(defineGuard({
  name: 'blobulate-fs-ops-named',
  // Measured 2026-12-14: 7 tjs fs calls in the file.
  floor: 5,
  read: () => ({ text: fs.readFileSync(path.join(__dirname, '../..', FILE), 'utf8') }),
  scan,
  control: () => ({ text: "await fsOp('stat', d, () => tjs.stat(d));\nfor await (const e of await tjs.readDir(d)) {}\n"
    + "try { await tjs.readFile(f); } catch {}\nconst a = await tjs.stat(f);\nawait tjs.writeFile(o, b);\n" }),
}));
