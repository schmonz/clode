'use strict';
// binary-requirements.test.cjs — the header readers naude's applicability rests on, proven on tiny
// synthetic headers built here (every Mach-O/ELF shape the reader takes), and, gated, on the real
// pinned Node naude embeds (`clode fetch node --target macos-amd64|linux-amd64` into CLODE_MATRIX_PROVIDER_HOME).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { macosMinOf, elfInterpreterOf, macosMinOfFile, elfInterpreterOfFile, runsOn, runsOnFile, thisHost } = require('../../../scripts/lib/binary-requirements.cjs');
const { nodeBinPath } = require('../../../libexec/clode-node.cjs');

const reader = (buf) => (offset, length) => buf.subarray(offset, offset + length);
const { macho, fat, elf, pe, pack, BUILD, VMIN } = require('./binary-fixtures.cjs');

test('a thin 64-bit Mach-O: LC_BUILD_VERSION minos for macOS, other platforms ignored', () => {
  assert.deepEqual(macosMinOf(reader(macho({ cmds: [[0x19, 0, 0], BUILD(13, 5)] }))), [{ cpu: 'x86_64', minos: '13.5' }]);
  assert.deepEqual(macosMinOf(reader(macho({ cmds: [BUILD(17, 0, 2)] }))), [{ cpu: 'x86_64', minos: null }], 'an iOS build version is not a macOS floor');
  const patch = macho({ cmds: [[0x32, 1, pack(10, 13, 4), 0, 0]] });
  assert.deepEqual(macosMinOf(reader(patch)), [{ cpu: 'x86_64', minos: '10.13.4' }]);
});

test('a 32-bit big-endian (ppc) Mach-O: LC_VERSION_MIN_MACOSX', () => {
  const b = macho({ is64: false, le: false, cpu: 0x12, cmds: [VMIN(10, 4)] });
  assert.deepEqual(macosMinOf(reader(b)), [{ cpu: 'ppc', minos: '10.4' }]);
});

test('a fat Mach-O: each slice\'s own floor', () => {
  const x = macho({ cmds: [VMIN(10, 9)] });
  const a = macho({ cpu: 0x0100000c, cmds: [BUILD(11, 0)] });
  const head = Buffer.alloc(8 + 2 * 20);
  head.writeUInt32BE(0xcafebabe, 0); head.writeUInt32BE(2, 4);
  const offX = 4096, offA = 8192;
  head.writeUInt32BE(0x01000007, 8); head.writeUInt32BE(offX, 16); head.writeUInt32BE(x.length, 20);
  head.writeUInt32BE(0x0100000c, 28); head.writeUInt32BE(offA, 36); head.writeUInt32BE(a.length, 40);
  const fat = Buffer.alloc(offA + a.length);
  head.copy(fat, 0); x.copy(fat, offX); a.copy(fat, offA);
  assert.deepEqual(macosMinOf(reader(fat)), [{ cpu: 'x86_64', minos: '10.9' }, { cpu: 'arm64', minos: '11.0' }]);
});

test('a thin 64-bit Mach-O with only LC_VERSION_MIN_MACOSX; with both commands, LC_BUILD_VERSION wins in either order', () => {
  assert.deepEqual(macosMinOf(reader(macho({ cmds: [VMIN(10, 9)] }))), [{ cpu: 'x86_64', minos: '10.9' }]);
  assert.deepEqual(macosMinOf(reader(macho({ cmds: [VMIN(10, 9), BUILD(13, 5)] }))), [{ cpu: 'x86_64', minos: '13.5' }]);
  assert.deepEqual(macosMinOf(reader(macho({ cmds: [BUILD(13, 5), VMIN(10, 9)] }))), [{ cpu: 'x86_64', minos: '13.5' }]);
});

test('a fat64 Mach-O (0xcafebabf): 64-bit slice offsets', () => {
  const x = macho({ cmds: [BUILD(13, 5)] });
  const head = Buffer.alloc(8 + 32);
  head.writeUInt32BE(0xcafebabf, 0); head.writeUInt32BE(1, 4);
  head.writeUInt32BE(0x01000007, 8); head.writeBigUInt64BE(4096n, 16); head.writeBigUInt64BE(BigInt(x.length), 24);
  const fat = Buffer.alloc(4096 + x.length);
  head.copy(fat, 0); x.copy(fat, 4096);
  assert.deepEqual(macosMinOf(reader(fat)), [{ cpu: 'x86_64', minos: '13.5' }]);
});

test('not a Mach-O -> null: a script, and a Java class file (it shares 0xcafebabe)', () => {
  assert.equal(macosMinOf(reader(Buffer.from('#!/bin/sh\necho hi\n'))), null);
  const java21 = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x41, 0x00, 0x0d]);
  assert.equal(macosMinOf(reader(java21)), null, 'major version 65: more slices than any fat Mach-O carries');
  const java8 = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34, 0x00, 0x0d]);
  assert.equal(macosMinOf(reader(java8)), null, 'major version 52: a slice table the file does not hold');
});

test('an ELF: its PT_INTERP, null when static, undefined when not ELF', () => {
  assert.equal(elfInterpreterOf(reader(elf([[6], [3, '/lib64/ld-linux-x86-64.so.2'], [1]]))), '/lib64/ld-linux-x86-64.so.2');
  assert.equal(elfInterpreterOf(reader(elf([[3, '/lib/ld-musl-x86_64.so.1']]))), '/lib/ld-musl-x86_64.so.1');
  assert.equal(elfInterpreterOf(reader(elf([[1], [4]]))), null);
  assert.equal(elfInterpreterOf(reader(macho({}))), undefined);
  // A 64-bit ELF cut off inside its 64-byte header is not a readable ELF (not a RangeError, and not
  // null, which would claim "static, needs no loader").
  const whole = elf([[3, '/lib64/ld-linux-x86-64.so.2']]);
  for (const n of [52, 60, 63]) assert.equal(elfInterpreterOf(reader(whole.subarray(0, n))), undefined, `${n} bytes`);
  assert.equal(elfInterpreterOf(reader(whole.subarray(0, 64 + 20))), undefined, 'program headers cut off');
});

// WHETHER A FILE CAN RUN ON A HOST, from its header alone (runsOn), before anything runs it. What a refused exec looks like
// to node depends on the host's execvp: glibc and NetBSD hand the file to /bin/sh, so it is an exit 127 or 2 and no error.
const X64 = 0x01000007, ARM64 = 0x0100000c, LINUX_X64 = '/lib64/ld-linux-x86-64.so.2', LINUX_ARM64 = '/lib/ld-linux-aarch64.so.1';
const host = (platform, arch, files = [], more = {}) => ({ platform, arch, littleEndian: true, macos: () => '15.2', rosetta: () => false, exists: (f) => files.includes(f), ...more });
const GLIBC = host('linux', 'x64', [LINUX_X64, '/bin/sh']), MUSL = host('linux', 'x64', ['/lib/ld-musl-x86_64.so.1', '/bin/sh']);
const NETBSD = host('netbsd', 'arm64', ['/libexec/ld.elf_so', '/bin/sh']);
const MAC = host('darwin', 'arm64'), MAVERICKS = host('darwin', 'x64', [], { macos: () => '10.9.5' }), WIN = host('win32', 'x64');
const linuxX64 = elf([[3, LINUX_X64]]), linuxArm64 = elf([[3, LINUX_ARM64]], { machine: 183 });
const netbsdArm64 = elf([[3, '/libexec/ld.elf_so']], { machine: 183 });
const mac = (cpu, ...min) => macho({ cpu, cmds: [BUILD(...min)] });
const RUNS = [
  ['glibc x64 on glibc x64', linuxX64, GLIBC], ['musl on musl', elf([[3, '/lib/ld-musl-x86_64.so.1']]), MUSL],
  ['static on linux', elf([[1]]), MUSL], ['a NetBSD program on NetBSD', netbsdArm64, NETBSD],
  ['static, naming its system', elf([[1]], { machine: 183, osabi: 2 }), NETBSD],
  ['arm64 on Apple silicon', mac(ARM64, 13, 0), MAC], ['x86_64 there, with Rosetta', mac(X64, 13, 0), { ...MAC, rosetta: () => true }],
  ['arm64 under a node that Rosetta runs', mac(ARM64, 13, 0), { ...MAC, arch: 'x64', rosetta: () => true }],
  ['a universal file, by its own slice', fat([[X64, mac(X64, 10, 9)], [ARM64, mac(ARM64, 26, 0)]]), MAVERICKS],
  ['the minimum itself', mac(X64, 10, 9), { ...MAVERICKS, macos: () => '10.9' }],
  ['x64 on Windows', pe(0x8664), WIN, 'claude.exe'], ['x64 on Windows arm64, emulated', pe(0x8664), { ...WIN, arch: 'arm64' }, 'claude.exe'],
  ['a script', Buffer.from('#! /bin/sh -e\necho\n'), GLIBC],
];
const CANNOT = [
  ['x86_64 Linux on arm64', linuxX64, host('linux', 'arm64', [LINUX_X64]), /for x64, and this host is arm64/],
  ['arm64 Linux on x64', linuxArm64, GLIBC, /for arm64/],
  ['glibc on musl', linuxX64, MUSL, /asks for the loader \/lib64\/ld-linux-x86-64\.so\.2, which is not here/],
  ['Linux on NetBSD, the same processor', linuxArm64, { ...NETBSD, exists: () => true }, /is a Linux program, and this host is netbsd/],
  ['Linux by its OS/ABI byte', elf([[1]], { machine: 183, osabi: 3 }), NETBSD, /linux program/i],
  ['a FreeBSD one on Linux', elf([[1]], { osabi: 9 }), GLIBC, /is a freebsd program/],
  ['big-endian on little', elf([[1]], { be: true }), GLIBC, /big-endian/],
  ['ELF on macOS', linuxArm64, MAC, /is an ELF/], ['ELF on Windows', linuxX64, WIN, /is an ELF/, 'claude.exe'],
  ['Mach-O on Linux', mac(X64, 13, 0), GLIBC, /is a macOS program/], ['Mach-O on NetBSD', mac(ARM64, 13, 0), NETBSD, /is a macOS program/],
  ['Mach-O too new for Mavericks', mac(X64, 13, 0), MAVERICKS, /needs macOS 13\.0, and this is 10\.9\.5/],
  ['a universal file whose slice is too new', fat([[X64, mac(X64, 13, 0)], [ARM64, mac(ARM64, 11, 0)]]), MAVERICKS, /needs macOS 13\.0/],
  ['arm64 on an Intel Mac', mac(ARM64, 11, 0), MAVERICKS, /for arm64, and this host is x86_64/],
  ['x86_64 without Rosetta', mac(X64, 13, 0), MAC, /for x86_64, and this host is arm64/],
  ['PE on Linux', pe(0x8664), GLIBC, /is a Windows program/], ['PE on macOS', pe(0xaa64), MAC, /is a Windows program/],
  ['arm64 PE on x64', pe(0xaa64), WIN, /for arm64/, 'claude.exe'],
  ['a minimised win32 carve', pe(0x8664).subarray(0, 0x7e), WIN, /stops after its machine/, 'min.exe'],
  ['a name Windows does not start', pe(0x8664), WIN, /no extension/, 'provider-min'],
  ['a script whose interpreter is absent', Buffer.from('#!/no/such/sh\n'), GLIBC, /interpreter \/no\/such\/sh, which is not here/],
  ['a script on Windows', Buffer.from('#!/bin/sh\n'), WIN, /a script/, 'x.cjs'],
];
// neither: said as such, never taken for one of the two
const UNDECIDED = [
  ['empty', Buffer.alloc(0), GLIBC, /is empty/], ['no format known here', Buffer.from('hello world, no program'), GLIBC, /begins with 68656c6c/],
  ['an ELF cut off', linuxX64.subarray(0, 60), GLIBC, /ELF header cannot be read/], ['its program headers cut off', linuxX64.subarray(0, 80), GLIBC, /ELF header cannot be read/],
  ['a Mach-O cut off', mac(ARM64, 13, 0).subarray(0, 40), MAC, /Mach-O header cannot be read/],
  ['a Mach-O with no minimum', macho({ cpu: ARM64 }), MAC, /names no oldest macOS/],
  ['a processor with no name here', elf([[1]], { machine: 0x7777 }), GLIBC, /machine 0x7777/],
  ['a host with no name here', linuxX64, { ...GLIBC, arch: 'vax' }, /this host's processor, vax/],
  ['a static ELF off Linux that names no system', elf([[1]], { machine: 183 }), NETBSD, /does not say which system/],
  ['a macOS that does not say its version', mac(ARM64, 13, 0), { ...MAC, macos: () => null }, /this macOS's version/],
  ['MZ and no PE', Buffer.concat([Buffer.from('MZqFpD=\'\n'), Buffer.alloc(100)]), GLIBC, /MZ, and no PE header/],
];
test('runsOn: a header that says it can run here, one that says it cannot and why, and one that does not say', () => {
  for (const [what, buf, h, name = 'claude'] of RUNS) assert.deepEqual(runsOn(reader(buf), h, name), { runs: true }, what);
  for (const [what, buf, h, why, name = 'claude'] of CANNOT) {
    const v = runsOn(reader(buf), h, name);
    assert.equal(v.runs, false, `${what}: ${JSON.stringify(v)}`); assert.match(v.why, why, what);
  }
  for (const [what, buf, h, why] of UNDECIDED) {
    const v = runsOn(reader(buf), h, 'claude');
    assert.deepEqual(Object.keys(v), ['undecided'], `${what}: ${JSON.stringify(v)}`); assert.match(v.undecided, why, what);
  }
});
test('runsOnFile, on this host: node itself runs; a file that is not executable does not', () => {
  assert.deepEqual(runsOnFile(process.execPath), { runs: true }, JSON.stringify([process.platform, process.arch]));
  assert.ok(thisHost().platform !== 'darwin' || /^\d+\.\d+/.test(thisHost().macos()));
  if (process.platform === 'win32') return;
  assert.match(runsOnFile(__filename).why, /is not executable/);
  assert.match(runsOnFile('/no/such/file').undecided, /cannot be read: .*ENOENT/);
});

// GATED: the pinned Node naude embeds, where `clode fetch node --target` stores it.
const engine = (platform, arch) => {
  const home = process.env.CLODE_MATRIX_PROVIDER_HOME;
  if (!home) return null;
  const p = nodeBinPath({ HOME: home }, platform, arch);
  return fs.existsSync(p) ? p : null;
};

test('live: the pinned darwin-x64 Node naude embeds needs macOS 13.5 (otool agrees)', (t) => {
  const p = engine('darwin', 'x64');
  if (!p) { t.skip('no pinned darwin-x64 Node under CLODE_MATRIX_PROVIDER_HOME (clode fetch node --target macos-amd64)'); return; }
  assert.deepEqual(macosMinOfFile(p), [{ cpu: 'x86_64', minos: '13.5' }]);
});

test('live: the pinned linux-x64 Node naude embeds asks for glibc\'s loader', (t) => {
  const p = engine('linux', 'x64');
  if (!p) { t.skip('no pinned linux-x64 Node under CLODE_MATRIX_PROVIDER_HOME (clode fetch node --target linux-amd64)'); return; }
  assert.equal(elfInterpreterOfFile(p), '/lib64/ld-linux-x86-64.so.2');
});

// The pinned natives themselves, executable as `clode fetch claude` leaves them: this host's answers, another's is refused.
test('live: every pinned provider at hand either answers as native here or cannot run here, and none fails', (t) => {
  const { runsHere } = require('../../../scripts/lib/native-oracle.cjs');
  const { pinnedVersion } = require('../../provider-resolve.cjs');
  const root = process.env.CLODE_MATRIX_PROVIDER_HOME && path.join(process.env.CLODE_MATRIX_PROVIDER_HOME, '.local', 'share', 'clode', 'providers', pinnedVersion());
  if (!root || !fs.existsSync(root)) { t.skip('no providers under CLODE_MATRIX_PROVIDER_HOME (clode fetch claude)'); return; }
  const said = Object.fromEntries(fs.readdirSync(root).map((p) => [p, runsHere(path.join(root, p, 'claude'))]));
  assert.ok(Object.keys(said).length, `no provider under ${root}`);
  for (const [p, runs] of Object.entries(said)) if (runs) assert.equal(p.split('-')[0], { darwin: 'macos', win32: 'windows' }[process.platform] || process.platform, JSON.stringify(said));
  t.diagnostic(JSON.stringify(said));
});
