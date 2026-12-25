'use strict';
// binary-requirements.test.cjs — the header readers naude's applicability rests on, proven on tiny
// synthetic headers built here (every Mach-O/ELF shape the reader takes), and, gated, on the real
// pinned Node naude embeds (`clode fetch node --target macos-amd64|linux-amd64` into CLODE_MATRIX_PROVIDER_HOME).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { macosMinOf, elfInterpreterOf, macosMinOfFile, elfInterpreterOfFile } = require('./binary-requirements.cjs');
const { nodeBinPath } = require('../../../libexec/clode-node.cjs');

const reader = (buf) => (offset, length) => buf.subarray(offset, offset + length);
const { macho, elf, pack, BUILD, VMIN } = require('./binary-fixtures.cjs');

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
