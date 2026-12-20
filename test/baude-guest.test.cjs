'use strict';
// baude-guest.test.cjs — the host gate and guest compiler choice of test/baude-guest.cjs, simulated for every host
// (the non-x64 branch cannot otherwise be exercised on an x64 machine).
const test = require('node:test');
const assert = require('node:assert');
const { hostWhy, guestCc, compileGuest, renameLineRe, CROSS_CC } = require('./baude-guest.cjs');

test('the gate admits linux x64 and arm64 and nothing else', () => {
  assert.strictEqual(hostWhy('linux', 'x64'), null);
  assert.strictEqual(hostWhy('linux', 'arm64'), null);
  for (const [p, a] of [['darwin', 'x64'], ['darwin', 'arm64'], ['win32', 'x64'], ['linux', 'ia32'], ['linux', 'ppc64']]) {
    assert.match(hostWhy(p, a), new RegExp(`needs a Linux x64 or arm64 host \\(this is ${p}-${a}\\)`));
  }
});

test('the guest compiler is cc on x64 and the x86-64 cross compiler elsewhere', () => {
  assert.strictEqual(guestCc('x64'), 'cc');
  assert.strictEqual(guestCc('arm64'), CROSS_CC);
  assert.strictEqual(CROSS_CC, 'x86_64-linux-gnu-gcc');
});

test('a missing cross compiler on arm64 FAILS, naming the packages, rather than skipping', () => {
  const enoent = () => ({ error: Object.assign(new Error('spawn'), { code: 'ENOENT' }), status: null });
  assert.throws(() => compileGuest(['-o', 'x', 'y.S'], { arch: 'arm64', spawn: enoent }),
    /x86_64-linux-gnu-gcc not found.*gcc-x86-64-linux-gnu.*libc6-dev-amd64-cross/s);
});

test('compileGuest runs the chosen compiler with the given args, and reports a compiler failure', () => {
  const seen = [];
  compileGuest(['-a'], { arch: 'arm64', spawn: (c, a) => { seen.push([c, a]); return { status: 0 }; } });
  compileGuest(['-b'], { arch: 'x64', spawn: (c, a) => { seen.push([c, a]); return { status: 0 }; } });
  assert.deepStrictEqual(seen, [[CROSS_CC, ['-a']], ['cc', ['-b']]]);
  assert.throws(() => compileGuest([], { arch: 'x64', spawn: () => ({ status: 1, stderr: 'boom' }) }), /cc failed \(1\):\nboom/);
});

test('only an x64 host may skip for a missing static libc; off x64 it fails', () => {
  const nolibc = () => ({ status: 1, stderr: '/usr/bin/ld: cannot find -lc' });
  let e;
  try { compileGuest([], { arch: 'x64', spawn: nolibc }); } catch (x) { e = x; }
  assert.strictEqual(e.staticLibcMissing, true);
  try { compileGuest([], { arch: 'arm64', spawn: nolibc }); } catch (x) { e = x; }
  assert.strictEqual(e.staticLibcMissing, false);
  assert.match(e.message, /libc6-dev-amd64-cross/);
});

test('the rename matcher takes rename(2) and aarch64 renameat2 under strace -y, and only the right destination', () => {
  const re = renameLineRe('/c/\\.tmp\\.\\w+', '/c/final');
  assert.ok(re.test('rename("/c/.tmp.abc", "/c/final") = 0'));
  assert.ok(re.test('renameat2(AT_FDCWD</tmp>, "/c/.tmp.abc", AT_FDCWD</tmp>, "/c/final", RENAME_NOREPLACE) = 0'));
  assert.ok(re.test('renameat2(AT_FDCWD, "/c/.tmp.abc", AT_FDCWD, "/c/final", RENAME_NOREPLACE) = 0'));
  assert.ok(!re.test('renameat2(AT_FDCWD</tmp>, "/c/.tmp.abc", AT_FDCWD</tmp>, "/c/other", RENAME_NOREPLACE) = 0'));
});
