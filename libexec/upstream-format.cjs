'use strict';
// WHICH KIND OF UPSTREAM IS THIS? Read from the bytes, never from a version number.
//
// Claude Code through 2.1.337 ships its JS in the Bun graph (loader-1 rows); clode carves
// those. From 2.1.339 upstream builds with Bun `--aot`: the program is machine code and
// the graph's JS rows carry no source. The two take different paths (quaude carve vs. the
// machine-code path), so a wrong guess here is not a small error: a JS-era binary sent
// down the machine-code path, or the reverse, would "work" up to a confusing failure far
// from here. So the answer is a fact of the container, and a binary that shows neither
// fact is refused naming what we saw.
//
// THE AOT SECTION ALONE DOES NOT DISCRIMINATE, and the first draft of this module assumed
// it did. MEASURED 2026-12-19 (range-fetched section tables, and the graph of each ELF):
//   2.1.337 linux-x64, linux-x64-musl, darwin-arm64, win32-x64   AOT section PRESENT,
//       and the graph holds 4233 loader-1 rows, every one with source (the JS-era build);
//   2.1.353 linux-x64   AOT section present, graph of 164 rows: 6 are loader-1 and ALL SIX
//       HAVE ZERO-LENGTH CONTENTS (cli, hooks-worker, leak-scan-canary).
// The section is part of the Bun runtime both eras were built on. What differs is whether the
// JS rows carry source, so "JS rows" here means loader-1 rows with non-empty contents; the
// AOT section is the positive evidence on the machine-code side (empty rows without it are
// not something we recognize, so they are refused).
//
// SECTION NAMES, MEASURED 2026-12-19 on Claude Code 2.1.353 (header-only range fetches of
// the real binaries, section tables walked by hand):
//   linux-x64-musl   ELF section        `.bun_aot`   (4848 bytes)
//   darwin-arm64     Mach-O sect        `__bun_aot`  in segment __TEXT (4776 bytes)
//   win32-x64        PE section         `.bunaot`    (vsize 4848)
// Mach-O keys on both names, __TEXT,__bun_aot, exactly as measured: a __bun_aot section in another segment is
// not the one Bun emits, and is not taken for it.
//
// NO BUFFER: Uint8Array and integer maths, the same portability rule as bun-graph.cjs.

const { decodeBunGraph } = require('./bun-graph.cjs');

const AOT_SECTION = { elf: '.bun_aot', macho: '__bun_aot', pe: '.bunaot' };
const AOT_SEGMENT_MACHO = '__TEXT';
const JS_LOADER = 1;

function fail(container, what) {
  return new Error('clode: unrecognized upstream format: ' + container + ': ' + what);
}

function need(u8, off, len, container, what) {
  if (!(off >= 0) || off + len > u8.length) throw fail(container, 'truncated ' + what);
}
function u16(u8, p, be) { return be ? (u8[p] << 8) | u8[p + 1] : u8[p] | (u8[p + 1] << 8); }
function u32(u8, p, be) {
  return be ? u8[p] * 16777216 + ((u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3])
            : u8[p] + ((u8[p + 1] << 8) | (u8[p + 2] << 16)) + u8[p + 3] * 16777216;
}
function u64(u8, p) { return u32(u8, p, false) + u32(u8, p + 4, false) * 4294967296; }
// A NUL-terminated (or maxLen-capped) name at p.
function cstr(u8, p, maxLen) {
  let s = '';
  for (let i = 0; i < maxLen && p + i < u8.length && u8[p + i] !== 0; i++) s += String.fromCharCode(u8[p + i]);
  return s;
}

// Each reader returns the AOT section's name if the container has one, else null.
function elfAot(u8) {
  // The header first: a file cut short before byte 6 has no class or data to name.
  need(u8, 0, 64, 'elf', 'header');
  if (u8[4] !== 2 || u8[5] !== 1) throw fail('elf', 'only 64-bit little-endian ELF is read (class ' + u8[4] + ', data ' + u8[5] + ')');
  const shoff = u64(u8, 0x28), shentsize = u16(u8, 0x3a), shnum = u16(u8, 0x3c), shstrndx = u16(u8, 0x3e);
  if (shnum === 0) return null;
  if (shentsize < 64) throw fail('elf', 'section header entry size ' + shentsize);
  need(u8, shoff, shnum * shentsize, 'elf', 'section table');
  if (shstrndx >= shnum) throw fail('elf', 'section name table index ' + shstrndx + ' >= ' + shnum + ' sections');
  const str = shoff + shstrndx * shentsize;
  const strOff = u64(u8, str + 24), strSize = u64(u8, str + 32);
  need(u8, strOff, strSize, 'elf', 'section name table');
  for (let i = 0; i < shnum; i++) {
    const nameAt = u32(u8, shoff + i * shentsize, false);
    if (nameAt >= strSize) continue;
    if (cstr(u8, strOff + nameAt, strSize - nameAt) === AOT_SECTION.elf) return AOT_SECTION.elf;
  }
  return null;
}

function machoAot(u8, base) {
  need(u8, base, 32, 'macho', 'header');
  const ncmds = u32(u8, base + 16, false);
  let p = base + 32;
  for (let i = 0; i < ncmds; i++) {
    need(u8, p, 8, 'macho', 'load command');
    const cmd = u32(u8, p, false), size = u32(u8, p + 4, false);
    if (size < 8) throw fail('macho', 'load command size ' + size);
    if (cmd === 0x19) {                                   // LC_SEGMENT_64
      need(u8, p, 72, 'macho', 'segment command');
      const nsects = u32(u8, p + 64, false);
      need(u8, p + 72, nsects * 80, 'macho', 'section list');
      for (let k = 0; k < nsects; k++) {
        const s = p + 72 + k * 80;                        // section_64: sectname[16], then segname[16]
        if (cstr(u8, s, 16) === AOT_SECTION.macho && cstr(u8, s + 16, 16) === AOT_SEGMENT_MACHO) return AOT_SECTION.macho;
      }
    }
    p += size;
  }
  return null;
}

function macho(u8) {
  // A fat file's slices are all one program; the first is enough to answer "does it carry AOT".
  if (u8[0] === 0xca && u8[1] === 0xfe && u8[2] === 0xba && u8[3] === 0xbe) {
    need(u8, 0, 28, 'macho', 'fat header');
    if (u32(u8, 4, true) < 1) throw fail('macho', 'fat file with no slices');
    return machoAot(u8, u32(u8, 16, true));
  }
  return machoAot(u8, 0);
}

function peAot(u8) {
  need(u8, 0, 0x40, 'pe', 'DOS header');
  const pe = u32(u8, 0x3c, false);
  need(u8, pe, 24, 'pe', 'PE header');
  if (u32(u8, pe, false) !== 0x00004550) throw fail('pe', 'no PE signature at ' + pe);
  const nsects = u16(u8, pe + 6, false), optSize = u16(u8, pe + 20, false);
  const tbl = pe + 24 + optSize;
  need(u8, tbl, nsects * 40, 'pe', 'section table');
  for (let k = 0; k < nsects; k++) {
    if (cstr(u8, tbl + k * 40, 8) === AOT_SECTION.pe) return AOT_SECTION.pe;
  }
  return null;
}

function containerOf(u8) {
  if (u8.length >= 4) {
    if (u8[0] === 0x7f && u8[1] === 0x45 && u8[2] === 0x4c && u8[3] === 0x46) return 'elf';
    if (u8[0] === 0xcf && u8[1] === 0xfa && u8[2] === 0xed && u8[3] === 0xfe) return 'macho';
    if (u8[0] === 0xca && u8[1] === 0xfe && u8[2] === 0xba && u8[3] === 0xbe) return 'macho';
  }
  if (u8.length >= 2 && u8[0] === 0x4d && u8[1] === 0x5a) return 'pe';
  return null;
}

// JS rows (loader 1, with source) in the Bun graph. NO GRAPH counts as 0 rows (a machine-code build may carry
// none); a graph that is present but undecodable is NOT quietly 0: that would turn a
// JS-era binary we failed to read into "machine-code" or "neither" with the real cause hidden.
function jsRowCount(u8, container) {
  let g;
  try { g = decodeBunGraph(u8); } catch (e) {
    if (/^bun-graph: no .*trailer/.test(e.message)) return { rows: 0, graph: 'absent' };
    throw fail(container, 'Bun graph present but undecodable (' + e.message + ')');
  }
  let n = 0;
  for (const r of g.rows) if (r.loader === JS_LOADER && r.contentsLength > 0) n++;
  return { rows: n, graph: g.count + ' rows' };
}

function detectUpstreamFormat(u8) {
  const container = containerOf(u8);
  if (!container) throw new Error('clode: unrecognized upstream format: not an ELF, Mach-O or PE container');
  const aotSection = container === 'elf' ? elfAot(u8) : container === 'macho' ? macho(u8) : peAot(u8);
  const { rows: jsRows, graph } = jsRowCount(u8, container);
  if (jsRows > 0) return { kind: 'js', container, jsRows, aotSection };
  if (aotSection) return { kind: 'machine-code', container, jsRows: 0, aotSection };
  throw fail(container, 'no AOT section (' + AOT_SECTION[container] + ') and no JS module rows with source (graph: ' + graph + ')');
}

// WHICH LIBC IS THIS BUILD FOR? baude runs upstream's linux-x64-musl build only, and on a glibc Linux host versions/
// holds the linux-x64 one. Told apart by the ELF program interpreter (PT_INTERP), which names the loader:
// /lib/ld-musl-x86_64.so.1 or /lib64/ld-linux-x86-64.so.2 (measured on 2.1.353; see elfFacts' caller). Reads only the
// ELF header, the program header table and the interpreter string, never the whole ~324 MB file.
// Returns null when `file` is not an ELF, else { cls, data, machine, interp } (interp null when there is none).
const PT_INTERP = 3;
function elfFacts(file, fs = require('node:fs')) {
  const fd = fs.openSync(file, 'r');
  try {
    const at = (off, len) => {
      const b = new Uint8Array(len);
      return fs.readSync(fd, b, 0, len, off) === len ? b : null;
    };
    const h = at(0, 64);
    if (!h || h[0] !== 0x7f || h[1] !== 0x45 || h[2] !== 0x4c || h[3] !== 0x46) return null;
    const facts = { cls: h[4], data: h[5], machine: u16(h, 0x12, h[5] === 2), interp: null };
    if (h[4] !== 2 || h[5] !== 1) return facts;   // only 64-bit little-endian is read further
    const phoff = u64(h, 0x20), phentsize = u16(h, 0x36, false), phnum = u16(h, 0x38, false);
    if (phentsize < 56 || phnum === 0) return facts;
    const ph = at(phoff, phnum * phentsize);
    if (!ph) throw fail('elf', 'truncated program header table');
    for (let i = 0; i < phnum; i++) {
      const p = i * phentsize;
      if (u32(ph, p, false) !== PT_INTERP) continue;
      const off = u64(ph, p + 8), size = u64(ph, p + 32);
      if (size === 0 || size > 4096) throw fail('elf', 'PT_INTERP of ' + size + ' bytes');
      const str = at(off, size);
      if (!str) throw fail('elf', 'truncated PT_INTERP');
      facts.interp = cstr(str, 0, size);
      break;
    }
    return facts;
  } finally { fs.closeSync(fd); }
}

module.exports = { detectUpstreamFormat, AOT_SECTION, elfFacts };
