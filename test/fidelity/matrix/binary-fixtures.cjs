'use strict';
// binary-fixtures.cjs — tiny synthetic Mach-O and ELF headers, for the tests of binary-requirements.cjs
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

// A 64-bit little-endian ELF with the given program headers ([type, payload string?]).
function elf(phdrs) {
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
  h.writeUInt32BE(0x7f454c46, 0); h[4] = 2; h[5] = 1;
  h.writeBigUInt64LE(BigInt(phoff), 0x20); h.writeUInt16LE(phentsize, 0x36); h.writeUInt16LE(phdrs.length, 0x38);
  return Buffer.concat([h, ph, ...strings]);
}

module.exports = { macho, elf, pack, BUILD, VMIN };
