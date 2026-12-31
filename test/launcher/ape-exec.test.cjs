'use strict';
// libexec/ape-exec.cjs is the one answer to "how do I spawn a binary that may be a cosmo APE", and every script CI
// hands a built quaude to must ask it. A cosmo .com is MZ-headed: POSIX execve answers ENOEXEC and only a shell's
// fallback runs it. scripts/probe/mcp-transport-probe.mjs spawned the binary directly, so the first cosmo .com smoke on
// macos-latest died `spawn ENOEXEC` after the build had passed its own PONG (CI run 49200365040, 2026-12-14);
// scripts/probe/rg-inventory.mjs, the next step, had the same direct spawn.
//
// THE GUARD: every `node scripts/<file> "$SMOKE"` in a GitHub action or workflow (SMOKE is the built quaude in
// .github/actions/full-smoke) names a script that requires libexec/ape-exec.cjs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const { apeCmd, hostPlatform } = require('../../libexec/ape-exec.cjs');

const REPO = path.resolve(__dirname, '../..');
const CALL_RE = /node (scripts\/[\w./-]+\.(?:mjs|cjs|js)) "?\$\{?SMOKE\b/g;

function scan({ yamls, read }) {
  const findings = []; let examined = 0;
  for (const [file, text] of yamls) {
    for (const m of text.matchAll(CALL_RE)) {
      examined++;
      if (!/ape-exec\.cjs/.test(read(m[1]))) {
        findings.push(`${file}: runs ${m[1]} on the built quaude, and ${m[1]} does not use libexec/ape-exec.cjs `
          + '(a cosmo .com is an APE: spawn it through apeCmd, or POSIX answers ENOEXEC)');
      }
    }
  }
  return { findings, examined, note: `${examined} script call(s) on "$SMOKE"` };
}

guardTests(defineGuard({
  name: 'smoke-scripts-spawn-ape-aware',
  // Measured 2026-12-14: two (mcp-transport-probe.mjs and rg-inventory.mjs, both in full-smoke).
  floor: 2,
  read: () => {
    const files = execFileSync('git', ['ls-files', '-z', '.github'], { cwd: REPO, encoding: 'utf8' })
      .split('\0').filter((f) => /\.ya?ml$/.test(f));
    return {
      yamls: files.map((f) => [f, fs.readFileSync(path.join(REPO, f), 'utf8')]),
      read: (rel) => { try { return fs.readFileSync(path.join(REPO, rel), 'utf8'); } catch { return ''; } },
    };
  },
  scan,
  control: () => ({
    yamls: [['x.yml', 'node scripts/direct.mjs "$SMOKE" --x\nnode scripts/aware.mjs "$SMOKE"\n']],
    read: (rel) => (rel === 'scripts/aware.mjs' ? "require('../libexec/ape-exec.cjs')" : "spawn(binary, ['-p'])"),
  }),
}));

test('apeCmd: an MZ file goes through /bin/sh on POSIX and runs directly on win32; anything else runs directly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ape-exec-'));
  try {
    const ape = path.join(dir, 'q.com'); fs.writeFileSync(ape, 'MZqFpD=\'\n');
    const elf = path.join(dir, 'q'); fs.writeFileSync(elf, '\x7fELF');
    assert.deepStrictEqual(apeCmd([ape, '-p', 'hi'], 'darwin'), ['/bin/sh', '-c', '"$@"', 'sh', ape, '-p', 'hi']);
    assert.deepStrictEqual(apeCmd([ape, '-p', 'hi'], 'win32'), [ape, '-p', 'hi']);
    assert.deepStrictEqual(apeCmd([elf, '-p'], 'linux'), [elf, '-p']);
    assert.deepStrictEqual(apeCmd([path.join(dir, 'absent')], 'linux'), [path.join(dir, 'absent')]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('hostPlatform: the running kernel decides, so the cosmo .com on Windows answers win32 whatever the build calls itself', () => {
  const uname = (sysname) => () => ({ sysname, release: '', version: '', machine: 'x86_64' });
  assert.strictEqual(hostPlatform({ platform: 'win32' }, undefined), 'win32');
  assert.strictEqual(hostPlatform({ platform: 'cosmo' }, uname('Windows')), 'win32');
  assert.strictEqual(hostPlatform({ platform: 'cosmo' }, uname('Darwin')), 'cosmo');
  assert.strictEqual(hostPlatform({ platform: 'linux' }, uname('Linux')), 'linux');
  assert.strictEqual(hostPlatform({ platform: 'darwin' }, () => { throw new Error('x'); }), 'darwin');
  assert.strictEqual(hostPlatform({ platform: 'darwin' }, undefined), 'darwin');
});
