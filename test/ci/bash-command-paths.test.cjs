'use strict';
// A host path put into a Bash tool command goes through shellPath (test/lib/tool-driver.cjs) (2026-12-08).
//
// WHAT WAS WRONG. test/build/quaude-naude-updateguard.test.cjs built `touch ${markerOk}` with a bare host path. The Bash
// tool's shell is a POSIX shell everywhere (Git Bash on Windows), so on windows-latest D:\a\_temp\... lost its
// backslashes to escape processing and the marker landed elsewhere: the benign row failed (ci 48081381926), and the
// "denied: the marker does not exist" row passed without proving anything.
//
// THE RATCHET. Every Bash tool_use command template under test/ (an object with name 'Bash' and an input.command
// template literal) is read; an interpolation that names a path-shaped value (marker, path, dir, file, home, tmp, root,
// or a path.join/resolve call) and is not shellPath(...) is a finding. Plain values (a mark, a pid, an arithmetic
// result) are not paths and pass.
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');

const ROOT = path.dirname(__dirname);
const PATHISH = /\b(marker|path|dir|file|home|tmp|root)\w*\b|\bpath\.(join|resolve)\(/i;

function testSources(dir = ROOT, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'fixtures' && e.name !== 'node_modules') testSources(p, out); }
    else if (/\.c?js$/.test(e.name) && p !== __filename) out.push({ name: path.relative(ROOT, p), text: fs.readFileSync(p, 'utf8') });
  }
  return out;
}

// PURE. Each `name: 'Bash', input: { command: `...` }` template on one line; each ${...} in it.
function scan({ sources }) {
  const findings = [];
  let examined = 0;
  for (const { name, text } of sources) {
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/name: 'Bash', input: \{ command: `((?:[^`\\]|\\.)*)`/g)) {
        examined++;
        for (const x of m[1].matchAll(/\$\{([^}]*)\}/g)) {
          const expr = x[1].trim();
          if (PATHISH.test(expr) && !/^shellPath\(/.test(expr)) {
            findings.push(`${name}:${i + 1}: \${${expr}} puts a host path into a Bash command without shellPath()`);
          }
        }
      }
    });
  }
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'bash-command-paths',
  floor: 8,
  read: () => ({ sources: testSources() }),
  scan,
  control: () => ({ sources: [{ name: 'x.test.cjs', text: "const A = { name: 'Bash', input: { command: `touch ${markerOk} && echo ok` }, id: 'a' };" }] }),
}));

test('shellPath: forward slashes and single quotes, so Git Bash and POSIX shells read one word', () => {
  const { shellPath } = require('../lib/tool-driver.cjs');
  const assert = require('node:assert');
  assert.strictEqual(shellPath('D:\\a\\_temp\\m'), "'D:/a/_temp/m'");
  assert.strictEqual(shellPath("/t/it's"), "'/t/it'\\''s'");
});
