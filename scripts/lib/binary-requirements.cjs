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
// And whether THIS host can run a given file at all (runsOnFile, for scripts/lib/native-oracle.cjs), asked before it is run.
// Running it and reading the failure does not work: a file exec refuses is ENOEXEC to node on macOS and musl, but glibc's
// and NetBSD's execvp hand it to /bin/sh, whose exit 127 or 2 looks like a program that ran and failed (measured
// 2026-12-26).
//
// Readers take read(offset, length) -> Buffer, so a file is read in header-sized pieces, never whole.
const fs = require('node:fs');
const path = require('node:path');
const { compareVersions } = require('../../libexec/version-compare.cjs');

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
  if (cmds.length < sizeofcmds) return null;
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

// An ELF -> { machine, osabi, le, interp }: interp is its PT_INTERP path, or null when it has none (static). undefined when
// the bytes are not ELF, or are cut off.
function elfOf(read) {
  const id = read(0, 64);
  // The ELF header is 52 bytes (32-bit) or 64 (64-bit); a shorter one is not a readable ELF.
  if (id.length < 52 || id.readUInt32BE(0) !== 0x7f454c46 || id.length < (id[4] === 2 ? 64 : 52)) return undefined;
  const is64 = id[4] === 2;
  const le = id[5] === 1;
  const u16 = (b, o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const facts = (interp) => ({ machine: u16(id, 18), osabi: id[7], le, interp });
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
    return facts(read(off, size).toString('latin1').replace(/\0+$/, ''));
  }
  return facts(null);
}
const elfInterpreterOf = (read) => { const e = elfOf(read); return e && e.interp; };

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

// ---- whether a host can run it ---------------------------------------------------------------------
// Names are Node's: process.arch and process.platform.
const ELF_MACHINE = { 2: 'sparc', 3: 'ia32', 8: 'mips', 20: 'ppc', 21: 'ppc64', 22: 's390x', 40: 'arm', 43: 'sparc64', 62: 'x64', 183: 'arm64', 243: 'riscv64', 258: 'loong64' };
const ELF_OSABI = { 2: 'netbsd', 3: 'linux', 6: 'sunos', 9: 'freebsd', 12: 'openbsd' };
const PE_MACHINE = { 0x14c: 'ia32', 0x8664: 'x64', 0xaa64: 'arm64' };
const MACHO_ARCH = { x64: 'x86_64', arm64: 'arm64', ia32: 'i386', ppc: 'ppc', ppc64: 'ppc64' };
// What a processor runs besides its own code, as the system comes: x64 runs ia32; Windows on arm64 emulates both.
const ALSO_RUNS = { x64: ['ia32'], arm64: [] };
const cannot = (why) => ({ runs: false, why });
const undecided = (why) => ({ undecided: why });
const hex = (n) => `0x${n.toString(16)}`;

function elfRunsOn(read, host) {
  if (host.platform === 'darwin' || host.platform === 'win32') return cannot(`is an ELF, and this host is ${host.platform}`);
  const e = elfOf(read);
  if (!e || e.interp === '') return undecided('its ELF header cannot be read');
  const arch = ELF_MACHINE[e.machine];
  if (!arch) return undecided(`it is for ELF machine ${hex(e.machine)}, which has no name here`);
  if (!Object.values(ELF_MACHINE).includes(host.arch.replace(/^mipsel$/, 'mips'))) return undecided(`this host's processor, ${host.arch}, has no ELF name here`);
  if (e.le !== host.littleEndian) return cannot(`is ${e.le ? 'little' : 'big'}-endian, and this host is not`);
  if (arch !== host.arch.replace(/^mipsel$/, 'mips') && !(ALSO_RUNS[host.arch] || []).includes(arch)) return cannot(`is for ${arch}, and this host is ${host.arch}`);
  // Another system's emulation of Linux is not counted: no native is judged under one.
  const os = ELF_OSABI[e.osabi] || (e.interp && /\/ld-(?:linux|musl)[^/]*$/.test(e.interp) ? 'linux' : null);
  if (os && os !== host.platform) return cannot(`is a ${os === 'linux' ? 'Linux' : os} program, and this host is ${host.platform}`);
  if (e.interp) return host.exists(e.interp) ? { runs: true } : cannot(`asks for the loader ${e.interp}, which is not here`);
  // A static one with no OS/ABI is Linux's habit, but not only Linux's.
  return os || host.platform === 'linux' ? { runs: true } : undecided('it is a static ELF, which does not say which system it is for');
}

function machoRunsOn(read, host) {
  if (host.platform !== 'darwin') return cannot(`is a macOS program, and this host is ${host.platform}`);
  const slices = macosMinOf(read);
  if (!slices) return undecided('its Mach-O header cannot be read');
  // Rosetta exists only on Apple silicon, so a host that has it runs both, whichever of the two this node is.
  const own = MACHO_ARCH[host.arch];
  const cpus = host.rosetta() ? ['arm64', 'x86_64'] : [own];
  const mine = slices.filter((s) => cpus.includes(s.cpu));
  if (!mine.length) return cannot(`is for ${slices.map((s) => s.cpu).join(' and ')}, and this host is ${own || host.arch}`);
  if (mine.some((s) => s.minos === null)) return undecided('it names no oldest macOS it runs on');
  const now = host.macos();
  if (!now) return undecided("this macOS's version could not be read");
  const floors = mine.map((s) => s.minos);
  return floors.some((m) => compareVersions(now, m) >= 0) ? { runs: true } : cannot(`needs macOS ${floors.join(' or ')}, and this is ${now}`);
}

function peRunsOn(read, host, name) {
  const at = read(0x3c, 4), pe = at.length === 4 ? read(at.readUInt32LE(0), 26) : at;
  if (pe.length < 6 || pe.readUInt32LE(0) !== 0x4550) return undecided('it begins with MZ, and no PE header follows');
  if (host.platform !== 'win32') return cannot(`is a Windows program, and this host is ${host.platform}`);
  // What scripts/make-min-provider.cjs keeps of a win32 provider: the header through its machine, then the modules.
  if (pe.length < 26 || ![0x10b, 0x20b].includes(pe.readUInt16LE(24))) return cannot('is no whole program: its PE header stops after its machine, as a minimised carve\'s does');
  // CI 47978115857: about twenty rows, `spawn ... ENOENT`, for a file that was there.
  if (!path.win32.extname(name)) return cannot('has a name with no extension, which Windows does not start');
  const arch = PE_MACHINE[pe.readUInt16LE(4)];
  if (!arch) return undecided(`it is for PE machine ${hex(pe.readUInt16LE(4))}, which has no name here`);
  const runs = [host.arch, ...(host.arch === 'arm64' ? ['x64', 'ia32'] : ALSO_RUNS[host.arch] || [])];
  return runs.includes(arch) ? { runs: true } : cannot(`is for ${arch}, and this host is ${host.arch}`);
}

// runsOn(read, host, name) -> { runs: true } | { runs: false, why } | { undecided: why }: what the file's own header says of
// running on `host` (thisHost's shape). `undecided` is a header this cannot read or does not know: neither answer is guessed.
// It is about the header alone: a glibc too old for the file, or a library that is absent, is found by running it.
function runsOn(read, host, name) {
  const head = read(0, 512);
  if (!head.length) return undecided('it is empty');
  if (head.toString('latin1', 0, 2) === '#!') {
    if (host.platform === 'win32') return cannot('is a script, which Windows does not start');
    const interp = /^#![ \t]*([^\s]+)/.exec(head.toString('latin1'));
    if (!interp) return undecided('its #! line names no interpreter');
    return host.exists(interp[1]) ? { runs: true } : cannot(`asks for the interpreter ${interp[1]}, which is not here`);
  }
  if (head.toString('latin1', 0, 2) === 'MZ') return peRunsOn(read, host, name);
  const magic = head.length >= 4 ? head.readUInt32BE(0) : 0;
  if (magic === 0x7f454c46) return elfRunsOn(read, host);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(magic)) return machoRunsOn(read, host);
  return undecided(`it begins with ${head.toString('hex', 0, 4)}, which is no program format known here`);
}

let macosVersion = null;
function thisHost() {
  const { platform, arch } = process;
  return {
    platform, arch, littleEndian: require('node:os').endianness() === 'LE', exists: fs.existsSync,
    macos: () => {
      if (macosVersion) return macosVersion;
      const r = require('node:child_process').spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 30000 });
      const v = /^\d+(?:\.\d+)+$/.exec(String(r.stdout || '').trim());
      return r.status === 0 && v ? (macosVersion = v[0]) : null;
    },
    rosetta: () => fs.existsSync('/Library/Apple/usr/libexec/oah/libRosettaRuntime'),
  };
}
// The same of a file on this host, its execute permission first: a minimised carve has none (Windows has none to read).
function runsOnFile(file, host = thisHost()) {
  if (host.platform !== 'win32') {
    try { fs.accessSync(file, fs.constants.X_OK); } catch (e) {
      if (e.code === 'EACCES') return cannot('is not executable');
      return undecided(`it cannot be read: ${e.message}`);
    }
  }
  try { return withFile(file, (read) => runsOn(read, host, path.basename(file))); } catch (e) { return undecided(`it cannot be read: ${e.message}`); }
}

module.exports = {
  runsOn, runsOnFile, thisHost,
  macosMinOf, elfInterpreterOf,
  macosMinOfFile: (file) => withFile(file, macosMinOf),
  elfInterpreterOfFile: (file) => withFile(file, elfInterpreterOf),
};
