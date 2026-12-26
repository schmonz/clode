'use strict';
// binary-fixtures.cjs — tiny synthetic Mach-O and ELF headers, for the tests of scripts/lib/binary-requirements.cjs
// and of applicability.cjs (which reads naude's engine through it). Only the bytes the readers look at.
const pack = (maj, min, patch = 0) => (maj << 16) | (min << 8) | patch;

// A thin Mach-O: header + the given load commands ([cmd, ...u32 payload]).
function macho({ is64 = true, le = true, cpu = 0x01000007, cmds = [] }) {
  const body = cmds.map(([cmd, ...words]) => {
    const b = Buffer.alloc(8 + 4 * words.length);
    const w = (v, o) => (le ? b.writeUInt32LE(v >>> 0, o) : b.writeUInt32BE(v >>> 0, o));
    w(cmd, 0); w(b.length, 4); words.forEach((v, i) => w(v, 8 + 4 * i));
    return b;
  });
  const sizeofcmds = body.reduce((n, b) => n + b.length, 0);
  const h = Buffer.alloc(is64 ? 32 : 28);
  const w = (v, o) => (le ? h.writeUInt32LE(v >>> 0, o) : h.writeUInt32BE(v >>> 0, o));
  w(is64 ? 0xfeedfacf : 0xfeedface, 0); w(cpu, 4); w(2, 12); w(cmds.length, 16); w(sizeofcmds, 20);
  return Buffer.concat([h, ...body]);
}
const BUILD = (major, minor, platform = 1) => [0x32, platform, pack(major, minor), pack(15, 0), 0];
const VMIN = (major, minor) => [0x24, pack(major, minor), pack(10, 9)];

// A universal Mach-O of the given [cpu, slice] pairs.
function fat(slices) {
  const head = Buffer.alloc(8 + 20 * slices.length);
  head.writeUInt32BE(0xcafebabe, 0); head.writeUInt32BE(slices.length, 4);
  let at = head.length;
  slices.forEach(([cpu, b], i) => {
    const o = 8 + 20 * i;
    head.writeUInt32BE(cpu, o); head.writeUInt32BE(at, o + 8); head.writeUInt32BE(b.length, o + 12);
    at += b.length;
  });
  return Buffer.concat([head, ...slices.map(([, b]) => b)]);
}

// A PE: 'MZ', e_lfanew -> the signature, the machine, and the start of a 64-bit optional header.
function pe(machine) {
  const at = 0x78, b = Buffer.alloc(at + 24 + 112);
  b.write('MZ', 0, 'latin1'); b.writeUInt32LE(at, 0x3c); b.writeUInt32LE(0x4550, at); b.writeUInt16LE(machine, at + 4);
  b.writeUInt16LE(112, at + 20); b.writeUInt16LE(0x20b, at + 24);
  return b;
}

// A 64-bit little-endian ELF (x86-64 unless told) with the given program headers ([type, payload string?]). `be` marks
// it big-endian in the identification alone.
function elf(phdrs, { machine = 62, osabi = 0, be = false } = {}) {
  const phoff = 64, phentsize = 56;
  const strings = [];
  let dataOff = phoff + phentsize * phdrs.length;
  const ph = Buffer.alloc(phentsize * phdrs.length);
  phdrs.forEach(([type, str], i) => {
    const o = i * phentsize;
    ph.writeUInt32LE(type, o);
    if (str !== undefined) {
      const s = Buffer.from(`${str}\0`, 'latin1');
      ph.writeBigUInt64LE(BigInt(dataOff), o + 8); ph.writeBigUInt64LE(BigInt(s.length), o + 0x20);
      strings.push(s); dataOff += s.length;
    }
  });
  const h = Buffer.alloc(64);
  h.writeUInt32BE(0x7f454c46, 0); h[4] = 2; h[5] = 1; h[7] = osabi;
  h.writeUInt16LE(machine, 18);
  h.writeBigUInt64LE(BigInt(phoff), 0x20); h.writeUInt16LE(phentsize, 0x36); h.writeUInt16LE(phdrs.length, 0x38);
  if (be) { h[5] = 2; h.writeUInt16BE(machine, 18); h.writeBigUInt64BE(BigInt(phoff), 0x20); h.writeUInt16BE(phentsize, 0x36); h.writeUInt16BE(phdrs.length, 0x38); ph.swap32(); }
  return Buffer.concat([h, ph, ...strings]);
}

module.exports = { macho, fat, elf, pe, pack, BUILD, VMIN };
