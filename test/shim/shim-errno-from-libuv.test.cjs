'use strict';
// Every errno and exit code the shims report comes from libuv's table (libexec/node-shim/internal/uv-errors.cjs), as
// node's do: never a number written into the shim. Two shims had one, each right on POSIX and wrong on Windows, where
// libuv's ENOENT is -4058, not -2: node-errors.cjs built `-errno` (fixed 490f0991), and child_process.cjs closed a
// child that could not launch with the engine's errno or a literal -2 (ci 48015686641, three spawn rows).
//
// THE GUARD: a code line of node-shim or bun-shim that names an errno or exit code and holds a negative literal (or
// -n) is a finding, unless the line says why it is libuv's own fallback (`uv-fallback: <why>`).
require('../lib/suite-home.cjs').applySuiteHome();
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');

const LIBEXEC = path.join(__dirname, '../..', 'libexec');
// errno and the exit-code names anywhere on the line with a negative literal; a bare `code` only when it is ASSIGNED one
// (`code` is also a character code beside -1 sentinels: path.cjs's `code === CHAR_DOT && dots !== -1`)
const NAMES = /\b(errno|exitCode|closeCode)\b[^\n]{0,100}?(?<![\w.$])-(\d+|n)\b|\bcode\s*[:=]\s*-\s*(\d+|n)\b/;
function scan({ files }) {
  const findings = [];
  let examined = 0;
  for (const { file, text } of files) {
    examined++;
    text.split('\n').forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*')) return;
      if (!NAMES.test(line)) return;
      if (/\/\/ uv-fallback: \S/.test(line)) return;
      findings.push(`${file}:${i + 1}: an errno or exit code written into the shim (take it from uv-errors.cjs, or say \`// uv-fallback: <why>\`): ${t.slice(0, 120)}`);
    });
  }
  return { findings, examined };
}
function shimFiles() {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.c?js$/.test(e.name)) out.push(p);
    }
  })(path.join(LIBEXEC, 'node-shim'));
  out.push(path.join(LIBEXEC, 'bun-shim.cjs'));
  return out.map((p) => ({ file: path.relative(path.join(__dirname, '../..'), p), text: fs.readFileSync(p, 'utf8') }));
}

guardTests(defineGuard({
  name: 'shim-errno-from-libuv',
  floor: 30,
  read: () => ({ files: shimFiles() }),
  scan,
  control: () => ({ files: [{ file: 'libexec/node-shim/modules/x.cjs', text: [
    '  child.exitCode = -2;',
    '  emit({ code: -4058 });',
    '  e.errno = -n; // a comment that is not the marker',
    '  // e.errno = -2 in a comment is not code',
  ].join('\n') }] }),
}));
