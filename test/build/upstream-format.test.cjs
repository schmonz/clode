'use strict';
// detectUpstreamFormat tells JS-era upstream (Bun graph with loader-1 rows, <= 2.1.337) from
// machine-code upstream (Bun --aot, >= 2.1.339) by CONTENT. The containers here are built
// byte by byte, minimal but with real section tables, so the test asserts the wire format
// and not a constant the implementation also uses. The section names are the ones measured
// on 2.1.353 (see libexec/upstream-format.cjs).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { detectUpstreamFormat } = require('../../libexec/upstream-format.cjs');

const TRAILER = '\n---- Bun! ----\n';

function put(b, off, val, size, be) {
  let v = BigInt(val);
  for (let i = 0; i < size; i++) b[off + (be ? size - 1 - i : i)] = Number((v >> BigInt(8 * i)) & 0xffn);
}

// ---- containers with a named section (or none) -----------------------------------------
function elf(sections) {
  const names = ['', ...sections];
  let strtab = '';
  const nameAt = names.map((n) => { const at = strtab.length; strtab += n + '\0'; return at; });
  const shstrtab = strtab + '.shstrtab\0';
  const shstrNameAt = strtab.length;
  const shoff = 64 + shstrtab.length;
  const shnum = names.length + 1;
  const b = Buffer.alloc(shoff + shnum * 64, 0);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  put(b, 0x10, 2, 2); put(b, 0x12, 62, 2); put(b, 0x14, 1, 4);
  put(b, 0x28, shoff, 8); put(b, 0x34, 64, 2); put(b, 0x3a, 64, 2);
  put(b, 0x3c, shnum, 2); put(b, 0x3e, shnum - 1, 2);
  b.write(shstrtab, 64, 'latin1');
  names.forEach((_, i) => { put(b, shoff + i * 64, nameAt[i], 4); });
  const last = shoff + (shnum - 1) * 64;
  put(b, last, shstrNameAt, 4); put(b, last + 24, 64, 8); put(b, last + 32, shstrtab.length, 8);
  return b;
}

// A section is a name (in __TEXT, as Bun emits it) or [segname, sectname].
function macho(sectnames, { fat = false } = {}) {
  const nsects = sectnames.length;
  const cmdsize = 72 + nsects * 80;
  const b = Buffer.alloc(32 + cmdsize + 8, 0);
  put(b, 0, 0xfeedfacf, 4); put(b, 4, 0x0100000c, 4); put(b, 12, 2, 4);
  put(b, 16, 2, 4); put(b, 20, cmdsize + 8, 4);       // ncmds, sizeofcmds
  put(b, 32, 0x19, 4); put(b, 36, cmdsize, 4);          // LC_SEGMENT_64
  b.write('__TEXT', 40, 'latin1'); put(b, 96, nsects, 4);
  sectnames.forEach((n, i) => {
    const [seg, sect] = Array.isArray(n) ? n : ['__TEXT', n];
    b.write(sect, 104 + i * 80, 'latin1'); b.write(seg, 104 + i * 80 + 16, 'latin1');
  });
  put(b, 32 + cmdsize, 0x2c, 4); put(b, 36 + cmdsize, 8, 4); // LC_BUILD_VERSION-sized filler
  if (!fat) return b;
  const f = Buffer.alloc(4096 + b.length, 0);
  put(f, 0, 0xcafebabe, 4, true); put(f, 4, 1, 4, true);
  put(f, 8, 0x0100000c, 4, true); put(f, 16, 4096, 4, true); put(f, 20, b.length, 4, true);
  f.set(b, 4096);
  return f;
}

function pe(sectnames) {
  const opt = 0xf0, pehdr = 0x80;
  const b = Buffer.alloc(pehdr + 24 + opt + sectnames.length * 40 + 64, 0);
  b.write('MZ', 0, 'latin1'); put(b, 0x3c, pehdr, 4);
  b.write('PE\0\0', pehdr, 'latin1');
  put(b, pehdr + 4, 0x8664, 2); put(b, pehdr + 6, sectnames.length, 2); put(b, pehdr + 20, opt, 2);
  put(b, pehdr + 24, 0x20b, 2);                         // PE32+
  sectnames.forEach((n, i) => b.write(n, pehdr + 24 + opt + i * 40, 'latin1'));
  return b;
}

// ---- a Bun graph: rows of {name, loader}, appended after the container -----------------
// base = trailer - 32 - byteCount, so the graph's offsets are relative to its own start.
function graph(rows) {
  const parts = []; const meta = []; let off = 0;
  for (const r of rows) {
    const name = Buffer.from(r.name), body = Buffer.from(r.empty ? '' : 'x');
    parts.push(name, Buffer.from([0]), body, Buffer.from([0]));
    meta.push({ nameOff: off, nameLen: name.length, bodyOff: off + name.length + 1, bodyLen: body.length, loader: r.loader });
    off += name.length + 1 + body.length + 1;
  }
  const table = Buffer.alloc(rows.length * 52);
  meta.forEach((m, i) => {
    put(table, i * 52, m.nameOff, 4); put(table, i * 52 + 4, m.nameLen, 4);
    put(table, i * 52 + 8, m.bodyOff, 4); put(table, i * 52 + 12, m.bodyLen, 4);
    table[i * 52 + 49] = m.loader; table[i * 52 + 50] = 1;
  });
  const h = off + table.length + 1;
  const offsets = Buffer.alloc(32);
  put(offsets, 0, h, 4); put(offsets, 8, off, 4); put(offsets, 12, table.length, 4);
  return Buffer.concat([...parts, table, Buffer.alloc(1), offsets, Buffer.from(TRAILER)]);
}

const JS_ROW = [{ name: '/$bunfs/root/cli', loader: 1 }];
// 2.1.353's shape, measured: loader-1 rows exist but carry no source.
const EMPTY_JS_ROWS = [{ name: '/$bunfs/root/cli', loader: 1, empty: true }, { name: '/$bunfs/root/w.js', loader: 1, empty: true }];
const ASSET_ROW = [{ name: '/$bunfs/root/a.bin', loader: 5 }];
const u8 = (b) => new Uint8Array(b);

test('detects-js: no AOT section plus a loader-1 row is JS-era, in every container', () => {
  for (const [container, head] of [['elf', elf(['.text'])], ['macho', macho(['__text'])], ['pe', pe(['.text'])]]) {
    assert.deepStrictEqual(detectUpstreamFormat(u8(Buffer.concat([head, graph(JS_ROW)]))),
      { kind: 'js', container, jsRows: 1, aotSection: null }, container);
  }
});

test('detects-machine-code: an AOT section and no JS rows, with the measured section names', () => {
  const cases = [
    ['elf', elf(['.text', '.bun_aot']), '.bun_aot'],
    ['macho', macho(['__text', '__bun_aot']), '__bun_aot'],
    ['macho', macho(['__text', '__bun_aot'], { fat: true }), '__bun_aot'],
    ['pe', pe(['.text', '.bunaot']), '.bunaot'],
  ];
  for (const [container, head, section] of cases) {
    // Both with a graph that carries only non-JS rows and with no graph at all.
    for (const tail of [graph(ASSET_ROW), graph(EMPTY_JS_ROWS), Buffer.alloc(0)]) {
      assert.deepStrictEqual(detectUpstreamFormat(u8(Buffer.concat([head, tail]))),
        { kind: 'machine-code', container, jsRows: 0, aotSection: section }, container);
    }
  }
});

test('detects-machine-code: a section merely named like the AOT one in another container does not count', () => {
  // `.bun_aot` is the ELF name; a PE with that name (8-byte field, 8 chars) is not AOT.
  assert.throws(() => detectUpstreamFormat(u8(pe(['.bun_aot']))), /unrecognized upstream format: pe/);
});

test('detects-machine-code: Mach-O __bun_aot counts only in segment __TEXT', () => {
  // The decoy: the right section name in __DATA. The control: the same file with __TEXT is machine-code.
  assert.throws(() => detectUpstreamFormat(u8(macho(['__text', ['__DATA', '__bun_aot']]))),
    /unrecognized upstream format: macho.*no AOT section \(__bun_aot\)/);
  assert.strictEqual(detectUpstreamFormat(u8(macho(['__text', ['__TEXT', '__bun_aot']]))).kind, 'machine-code');
});

test('detects-neither: no AOT section and no graph throws, naming the container and what was found', () => {
  assert.throws(() => detectUpstreamFormat(u8(elf(['.text']))), /unrecognized upstream format: elf.*\.bun_aot.*graph: absent/);
  assert.throws(() => detectUpstreamFormat(u8(macho(['__text']))), /unrecognized upstream format: macho/);
  assert.throws(() => detectUpstreamFormat(u8(pe(['.text']))), /unrecognized upstream format: pe/);
  assert.throws(() => detectUpstreamFormat(u8(Buffer.concat([elf(['.text']), graph(ASSET_ROW)]))),
    /unrecognized upstream format: elf.*graph: 1 rows/);
});

test('an AOT section does not make a binary machine-code: 2.1.337 carries one beside 4233 JS rows', () => {
  // Measured on the real 2.1.337 binaries in all four containers; the section is the runtime's.
  assert.deepStrictEqual(detectUpstreamFormat(u8(Buffer.concat([elf(['.bun_aot']), graph(JS_ROW)]))),
    { kind: 'js', container: 'elf', jsRows: 1, aotSection: '.bun_aot' });
});

test('empty JS rows without an AOT section are neither, and say so', () => {
  assert.throws(() => detectUpstreamFormat(u8(Buffer.concat([elf(['.text']), graph(EMPTY_JS_ROWS)]))),
    /unrecognized upstream format: elf.*no JS module rows with source/);
});

test('a present but undecodable graph is refused, not counted as zero rows', () => {
  const bad = Buffer.concat([elf(['.bun_aot']), Buffer.alloc(64, 7), Buffer.from(TRAILER)]);
  assert.throws(() => detectUpstreamFormat(u8(bad)), /unrecognized upstream format: elf.*undecodable/);
});

test('not an executable container, and truncated containers, are refused', () => {
  assert.throws(() => detectUpstreamFormat(u8(Buffer.from('#!/bin/sh\n'))), /unrecognized upstream format: not an ELF, Mach-O or PE/);
  assert.throws(() => detectUpstreamFormat(new Uint8Array(0)), /unrecognized upstream format/);
  // Cut short inside the ELF header (before class and data): truncated, not "class undefined".
  for (const n of [4, 5, 6, 63]) {
    assert.throws(() => detectUpstreamFormat(u8(elf(['.bun_aot']).subarray(0, n))),
      (e) => /unrecognized upstream format: elf: truncated header/.test(e.message) && !/undefined/.test(e.message), String(n));
  }
  const e = elf(['.bun_aot']);
  assert.throws(() => detectUpstreamFormat(u8(e.subarray(0, e.length - 100))), /unrecognized upstream format: elf: truncated/);
  assert.throws(() => detectUpstreamFormat(u8(pe(['.bunaot']).subarray(0, 0x90))), /unrecognized upstream format: pe: truncated/);
});

// ---- online: the real binaries ---------------------------------------------------------
// 2.1.339 is the first AOT release (2.1.338 has no manifest: 404) and 2.1.345 one in the middle, so the machine-code
// answer is not just the newest release's. MEASURED 2026-12-19, linux-x64: 2.1.339 (294691688 bytes) and 2.1.345
// (303960936 bytes) both {kind: machine-code, container: elf, jsRows: 0, aotSection: .bun_aot}.
// Fetches ~190-300 MB each into a per-run temp dir and deletes them; nothing is cached or kept
// (upstream's bytes are not ours to leave behind).
const ONLINE = process.env.CLODE_OFFLINE !== '1';
test('online: 2.1.337 linux-x64 is js; 2.1.339, 2.1.345 and 2.1.353 linux-x64 are machine-code',
  { skip: ONLINE ? false : 'CLODE_OFFLINE=1: run with `node test/run.mjs --online` (fetches ~1.1 GB)' },
  async () => {
    const { downloadFile } = require('../../libexec/clode-net.cjs');
    const base = process.env.CLODE_RELEASES_URL || 'https://downloads.claude.ai/claude-code-releases';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-upstream-format-'));
    try {
      for (const [ver, kind] of [['2.1.337', 'js'], ['2.1.339', 'machine-code'],
        ['2.1.345', 'machine-code'], ['2.1.353', 'machine-code']]) {
        const dest = path.join(dir, `claude-${ver}`);
        await downloadFile(`${base}/${ver}/linux-x64/claude`, dest);
        const got = detectUpstreamFormat(new Uint8Array(fs.readFileSync(dest)));
        fs.rmSync(dest, { force: true });
        assert.strictEqual(got.kind, kind, ver);
        assert.strictEqual(got.container, 'elf', ver);
        assert.strictEqual(got.aotSection, '.bun_aot', ver);   // both eras carry it: see upstream-format.cjs
        assert.strictEqual(got.jsRows > 0, kind === 'js', ver);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
