'use strict';
// baude-guest.test.cjs — the host gate and guest compiler choice of test/lib/baude-guest.cjs, simulated for every host
// (the non-x64 branch cannot otherwise be exercised on an x64 machine).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BLINK_FIXTURES = path.join(path.dirname(path.dirname(__dirname)), 'fixtures', 'blink');
const { hostWhy, guestCc, compileGuest, renameLineRe, CROSS_CC } = require('../../lib/baude-guest.cjs');
const { FIXTURES } = require('../../lib/baude-fixtures.cjs');

test('the gate admits linux x64 and arm64, netbsd x64 and arm64, and openbsd x64, and nothing else', () => {
  assert.strictEqual(hostWhy('linux', 'x64'), null);
  assert.strictEqual(hostWhy('linux', 'arm64'), null);
  for (const [p, a] of [['darwin', 'x64'], ['darwin', 'arm64'], ['win32', 'x64'], ['linux', 'ia32'], ['linux', 'ppc64']]) {
    assert.match(hostWhy(p, a), new RegExp(`needs a Linux x64 or arm64 host, or NetBSD x64 or arm64, or OpenBSD x64 \\(this is ${p}-${a}\\)`));
  }
});

test('hostWhy admits netbsd-arm64 and netbsd-x64', () => {
  assert.strictEqual(hostWhy('netbsd', 'arm64'), null);
  assert.strictEqual(hostWhy('netbsd', 'x64'), null);
  assert.match(hostWhy('netbsd', 'ia32'), /this is netbsd-ia32/);
  assert.match(hostWhy('freebsd', 'arm64'), /this is freebsd-arm64/);
});

const ENOENT = () => ({ error: Object.assign(new Error('spawn'), { code: 'ENOENT' }), status: null });

test('compileGuest uses BAUDE_GUESTS when no cross compiler exists', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-guest-test-'));
  try {
    fs.mkdirSync(path.join(d, 'guests'));
    fs.writeFileSync(path.join(d, 'guests', 'hello-static'), 'prebuilt');
    const out = path.join(d, 'out');
    const r = compileGuest(['-nostdlib', '-static', '-o', out, 'hello.S'], {
      name: 'hello-static', arch: 'arm64', spawn: ENOENT, env: { BAUDE_GUESTS: path.join(d, 'guests') },
    });
    assert.strictEqual(fs.readFileSync(out, 'utf8'), 'prebuilt');
    if (process.platform !== 'win32') assert.ok(fs.statSync(out).mode & 0o100, 'the copy is executable');
    assert.strictEqual(r.status, 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('compileGuest fails naming BAUDE_GUESTS and the cross packages when both are missing', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-guest-test-'));
  try {
    const opts = { name: 'hello-static', arch: 'arm64', spawn: ENOENT };
    const args = ['-o', path.join(d, 'out'), 'hello.S'];
    const names = ['BAUDE_GUESTS', 'node test/lib/build-guests.cjs', 'gcc-x86-64-linux-gnu', 'libc6-dev-amd64-cross'];
    const want = { test: (m) => names.every((x) => m.includes(x)) };
    assert.throws(() => compileGuest(args, { ...opts, env: {} }), (e) => want.test(e.message));
    // Set, but the file for this fixture is not in it: the same failure, naming the file.
    assert.throws(() => compileGuest(args, { ...opts, env: { BAUDE_GUESTS: d } }),
      (e) => want.test(e.message) && e.message.includes(path.join(d, 'hello-static')));
    assert.ok(!fs.existsSync(path.join(d, 'out')));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('every fixture names a source that exists', () => {
  assert.ok(Object.keys(FIXTURES).length >= 15);
  for (const [name, f] of Object.entries(FIXTURES)) {
    assert.ok(fs.existsSync(path.join(BLINK_FIXTURES, f.src)), `${name}: ${f.src}`);
    assert.match(name, /^[a-z0-9-]+$/);
  }
});

test('hostWhy admits openbsd-x64 and no other OpenBSD arch', () => {
  assert.strictEqual(hostWhy('openbsd', 'x64'), null);
  assert.match(hostWhy('openbsd', 'arm64'), /this is openbsd-arm64/);
});

test('guestCc on openbsd-x64 is not cc', () => {
  assert.strictEqual(guestCc('x64', 'openbsd'), CROSS_CC);
  assert.notStrictEqual(guestCc('x64', 'openbsd'), 'cc');
});

test('compileGuest on openbsd-x64 uses BAUDE_GUESTS, not cc, and a missing static libc fails', () => {
  const seen = [];
  assert.throws(() => compileGuest(['-o', 'x'], { arch: 'x64', platform: 'openbsd', env: {},
    spawn: (c) => { seen.push(c); return ENOENT(); } }), /on a openbsd-x64 host they need[\s\S]*BAUDE_GUESTS is not set/);
  assert.deepStrictEqual(seen, [CROSS_CC]);
  let e;
  try { compileGuest([], { arch: 'x64', platform: 'openbsd', spawn: () => ({ status: 1, stderr: 'cannot find -lc' }) }); } catch (x) { e = x; }
  assert.strictEqual(e.staticLibcMissing, false);
});

test('guestCc on netbsd-x64 is not cc', () => {
  assert.strictEqual(guestCc('x64', 'netbsd'), CROSS_CC);
  assert.notStrictEqual(guestCc('x64', 'netbsd'), 'cc');
});

test('the guest compiler is cc on linux-x64 and the x86-64 cross compiler elsewhere', () => {
  assert.strictEqual(guestCc('x64', 'linux'), 'cc');
  assert.strictEqual(guestCc('arm64', 'linux'), CROSS_CC);
  assert.strictEqual(CROSS_CC, 'x86_64-linux-gnu-gcc');
});

test('a missing cross compiler on arm64 FAILS, naming the packages, rather than skipping', () => {
  const enoent = () => ({ error: Object.assign(new Error('spawn'), { code: 'ENOENT' }), status: null });
  assert.throws(() => compileGuest(['-o', 'x', 'y.S'], { arch: 'arm64', platform: 'linux', spawn: enoent }),
    /x86_64-linux-gnu-gcc not found.*gcc-x86-64-linux-gnu.*libc6-dev-amd64-cross/s);
});

test('compileGuest runs the chosen compiler with the given args, and reports a compiler failure', () => {
  const seen = [];
  compileGuest(['-a'], { arch: 'arm64', platform: 'linux', spawn: (c, a) => { seen.push([c, a]); return { status: 0 }; } });
  compileGuest(['-b'], { arch: 'x64', platform: 'linux', spawn: (c, a) => { seen.push([c, a]); return { status: 0 }; } });
  assert.deepStrictEqual(seen, [[CROSS_CC, ['-a']], ['cc', ['-b']]]);
  assert.throws(() => compileGuest([], { arch: 'x64', platform: 'linux', spawn: () => ({ status: 1, stderr: 'boom' }) }), /cc failed \(1\):\nboom/);
});

test('compileGuest on netbsd-x64 uses BAUDE_GUESTS, not cc', () => {
  const seen = [];
  assert.throws(() => compileGuest(['-o', 'x'], { arch: 'x64', platform: 'netbsd', env: {},
    spawn: (c) => { seen.push(c); return ENOENT(); } }), /on a netbsd-x64 host they need[\s\S]*BAUDE_GUESTS is not set/);
  assert.deepStrictEqual(seen, [CROSS_CC]);
});

test('only a linux-x64 host may skip for a missing static libc; elsewhere it fails', () => {
  const nolibc = () => ({ status: 1, stderr: '/usr/bin/ld: cannot find -lc' });
  let e;
  try { compileGuest([], { arch: 'x64', platform: 'linux', spawn: nolibc }); } catch (x) { e = x; }
  assert.strictEqual(e.staticLibcMissing, true);
  try { compileGuest([], { arch: 'arm64', platform: 'linux', spawn: nolibc }); } catch (x) { e = x; }
  assert.strictEqual(e.staticLibcMissing, false);
  assert.match(e.message, /libc6-dev-amd64-cross/);
  // netbsd-x64 is x64 too, but its cc makes NetBSD programs: a cross compiler there missing its libc fails
  e = null;
  try { compileGuest([], { arch: 'x64', platform: 'netbsd', spawn: nolibc }); } catch (x) { e = x; }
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
