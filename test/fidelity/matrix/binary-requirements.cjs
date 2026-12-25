'use strict';
// binary-requirements.cjs — what an executable's own header says it needs from the box, read from its
// bytes in pure JS (no otool/readelf, so the answer is the same on every host that judges the matrix).
//
// WHY. Whether naude runs on a platform is a property of the Node binary naude embeds, not a belief
// about Node: a Mach-O carries the oldest macOS it loads on (LC_BUILD_VERSION minos, or the older
// LC_VERSION_MIN_MACOSX), and a dynamic ELF names the loader it needs (PT_INTERP: glibc's
// /lib64/ld-linux-x86-64.so.2 does not exist on a musl box). scripts/macho-floor.cjs reads the same
// facts from `otool -l` TEXT, which only a Mac can produce; this reads the bytes.
//
// Readers take read(offset, length) -> Buffer, so a file is read in header-sized pieces, never whole.
const fs = require('node:fs');

const LC_VERSION_MIN_MACOSX = 0x24;
const LC_BUILD_VERSION = 0x32;
const PLATFORM_MACOS = 1;
const PT_INTERP = 3;
const MAX_FAT_SLICES = 64;
const CPU_NAMES = { 0x7: 'i386', 0x01000007: 'x86_64', 0xc: 'arm', 0x0100000c: 'arm64', 0x12: 'ppc', 0x01000012: 'ppc64' };

// X.Y.Z packed as xxxx.yy.zz; the patch only when non-zero (minos 13.5, not 13.5.0).
const unpackVersion = (v) => `${v >>> 16}.${(v >>> 8) & 0xff}${v & 0xff ? `.${v & 0xff}` : ''}`;

// One thin Mach-O at `base` -> { cpu, minos } (minos null when no command carries one), or null.
function thinSlice(read, base) {
  const head = read(base, 32);
  if (head.length < 28) return null;
  let le;
  if (head.readUInt32LE(0) === 0xfeedface || head.readUInt32LE(0) === 0xfeedfacf) le = true;
  else if (head.readUInt32BE(0) === 0xfeedface || head.readUInt32BE(0) === 0xfeedfacf) le = false;
  else return null;
  const u32 = (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const is64 = u32(head, 0) === 0xfeedfacf;
  const cpu = CPU_NAMES[u32(head, 4)] || `cpu:0x${u32(head, 4).toString(16)}`;
  const ncmds = u32(head, 16);
  const sizeofcmds = u32(head, 20);
  const cmds = read(base + (is64 ? 32 : 28), sizeofcmds);
  let minos = null;
  for (let off = 0, i = 0; i < ncmds && off + 8 <= cmds.length; i++) {
    const cmd = u32(cmds, off);
    const size = u32(cmds, off + 4);
    if (size < 8) break;
    if (cmd === LC_BUILD_VERSION && off + 16 <= cmds.length && u32(cmds, off + 8) === PLATFORM_MACOS) minos = unpackVersion(u32(cmds, off + 12));
    else if (cmd === LC_VERSION_MIN_MACOSX && off + 12 <= cmds.length && minos === null) minos = unpackVersion(u32(cmds, off + 8));
    off += size;
  }
  return { cpu, minos };
}

// A Mach-O (thin or fat) -> [{ cpu, minos }] per slice; null when the bytes are not Mach-O.
function macosMinOf(read) {
  const magic = read(0, 8);
  if (magic.length < 8) return null;
  const fat = magic.readUInt32BE(0);
  if (fat === 0xcafebabe || fat === 0xcafebabf) {
    // A Java class file shares 0xcafebabe (its next word is the class version, 45..70ish): no real fat
    // Mach-O carries more than a handful of slices, so a large count is not a fat Mach-O.
    const n = magic.readUInt32BE(4);
    if (n === 0 || n > MAX_FAT_SLICES) return null;
    const entry = fat === 0xcafebabf ? 32 : 20;
    const table = read(8, n * entry);
    if (table.length < n * entry) return null;
    const slices = [];
    for (let i = 0; i < n; i++) {
      const o = i * entry;
      const offset = fat === 0xcafebabf ? Number(table.readBigUInt64BE(o + 8)) : table.readUInt32BE(o + 8);
      const s = thinSlice(read, offset);
      if (s === null) return null;
      slices.push(s);
    }
    return slices;
  }
  const s = thinSlice(read, 0);
  return s === null ? null : [s];
}

// An ELF -> its PT_INTERP path, or null when it has none (static); undefined when the bytes are not ELF.
function elfInterpreterOf(read) {
  const id = read(0, 64);
  // The ELF header is 52 bytes (32-bit) or 64 (64-bit); a shorter one is not a readable ELF.
  if (id.length < 52 || id.readUInt32BE(0) !== 0x7f454c46 || id.length < (id[4] === 2 ? 64 : 52)) return undefined;
  const is64 = id[4] === 2;
  const le = id[5] === 1;
  const u16 = (b, o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const u64 = (b, o) => Number(le ? b.readBigUInt64LE(o) : b.readBigUInt64BE(o));
  const phoff = is64 ? u64(id, 0x20) : u32(id, 0x1c);
  const phentsize = u16(id, is64 ? 0x36 : 0x2a);
  const phnum = u16(id, is64 ? 0x38 : 0x2c);
  const ph = read(phoff, phentsize * phnum);
  if (ph.length < phentsize * phnum) return undefined;
  for (let i = 0; i < phnum; i++) {
    const o = i * phentsize;
    if (u32(ph, o) !== PT_INTERP) continue;
    const off = is64 ? u64(ph, o + 8) : u32(ph, o + 4);
    const size = is64 ? u64(ph, o + 0x20) : u32(ph, o + 0x10);
    return read(off, size).toString('latin1').replace(/\0+$/, '');
  }
  return null;
}

// read(offset, length) over a file, for the readers above.
function fileReader(file) {
  const fd = fs.openSync(file, 'r');
  const read = (offset, length) => {
    const b = Buffer.alloc(length);
    const n = fs.readSync(fd, b, 0, length, offset);
    return b.subarray(0, n);
  };
  return { read, close: () => fs.closeSync(fd) };
}
function withFile(file, fn) {
  const r = fileReader(file);
  try { return fn(r.read); } finally { r.close(); }
}

module.exports = {
  macosMinOf, elfInterpreterOf,
  macosMinOfFile: (file) => withFile(file, macosMinOf),
  elfInterpreterOfFile: (file) => withFile(file, elfInterpreterOf),
};
