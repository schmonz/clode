'use strict';
// A library made from a tiny ELF guest exercises Blink's loader without Remill.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { why, setup, guest, blinkOpts } = require('./blink-harness.cjs');

function within(b, start, size) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(size)
    && start >= 0 && size >= 0 && start + size <= b.length;
}

function elf(b) {
  assert.ok(within(b, 0, 64) && b.toString('hex', 0, 4) === '7f454c46'
    && b[4] === 2 && b[5] === 1, 'ELF64 little endian required');
  const ph = [], sh = [];
  const phoff = Number(b.readBigUInt64LE(32));
  const shoff = Number(b.readBigUInt64LE(40));
  const nph = b.readUInt16LE(56), nsh = b.readUInt16LE(60);
  assert.ok(within(b, phoff, nph * 56) && within(b, shoff, nsh * 64));
  for (let i = 0; i < nph; i++) {
    const at = phoff + i * 56;
    ph.push({ type: b.readUInt32LE(at), off: Number(b.readBigUInt64LE(at + 8)),
      va: Number(b.readBigUInt64LE(at + 16)), size: Number(b.readBigUInt64LE(at + 32)) });
  }
  for (let i = 0; i < nsh; i++) {
    const at = shoff + i * 64;
    sh.push({ type: b.readUInt32LE(at + 4), off: Number(b.readBigUInt64LE(at + 24)),
      flags: Number(b.readBigUInt64LE(at + 8)),
      size: Number(b.readBigUInt64LE(at + 32)), link: b.readUInt32LE(at + 40),
      entsize: Number(b.readBigUInt64LE(at + 56)) });
  }
  function symbol(name) {
    for (const sec of sh.filter(s => s.type === 2 || s.type === 11)) {
      const names = sh[sec.link];
      if (!names || !sec.entsize || !within(b, sec.off, sec.size)
          || !within(b, names.off, names.size)) continue;
      for (let at = sec.off; at + 24 <= sec.off + sec.size; at += sec.entsize) {
        const noff = b.readUInt32LE(at);
        if (noff >= names.size) continue;
        const end = b.indexOf(0, names.off + noff);
        if (end < 0 || end >= names.off + names.size
            || b.toString('utf8', names.off + noff, end) !== name) continue;
        return Number(b.readBigUInt64LE(at + 8));
      }
    }
    throw new Error(`ELF symbol ${name} missing`);
  }
  function fileOffset(va) {
    const p = ph.find(x => x.type === 1 && va >= x.va && va < x.va + x.size);
    assert.ok(p, `ELF address ${va.toString(16)} has no file segment`);
    return p.off + va - p.va;
  }
  function buildId() {
    for (const p of ph.filter(x => x.type === 4)) {
      assert.ok(within(b, p.off, p.size));
      for (let at = p.off; at + 12 <= p.off + p.size;) {
        const namesz = b.readUInt32LE(at), size = b.readUInt32LE(at + 4);
        const type = b.readUInt32LE(at + 8);
        const name = at + 12, data = name + ((namesz + 3) & ~3);
        const next = data + ((size + 3) & ~3);
        assert.ok(next <= p.off + p.size);
        if (namesz === 4 && b.toString('ascii', name, name + 4) === 'GNU\0' && type === 3) {
          assert.ok(size > 0 && size <= 64);
          return { addr: p.va + data - p.off, bytes: b.subarray(data, data + size) };
        }
        at = next;
      }
    }
    throw new Error('ELF has no GNU build id');
  }
  return { ph, sh, symbol, fileOffset, buildId };
}

function makeLibrary(c, t) {
  const bin = path.join(c.tmp, 'liftguest');
  guest('liftguest-static', bin);
  const info = elf(fs.readFileSync(bin));
  const id = info.buildId();
  fs.writeFileSync(path.join(c.tmp, 'liftguest-id.h'),
    `#define LIFT_GUEST_ADD 0x${info.symbol('L_add').toString(16)}ull\n`
    + `#define LIFT_GUEST_ID_ADDR 0x${id.addr.toString(16)}ull\n`
    + `#define LIFT_GUEST_ID_BYTES {${[...id.bytes].map(n => `0x${n.toString(16)}`).join(',')}}\n`);
  const lib = path.join(c.tmp, 'lifthost.so');
  const src = path.join(__dirname, 'fixtures', 'blink', 'lifthost.c');
  const r = spawnSync('cc', ['-shared', '-nostdlib', '-ffreestanding', '-fPIC',
    '-I', c.tmp, '-I', c.out, '-o', lib, src], { encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') {
    t.skip('no native C compiler for an ELF host library');
    return null;
  }
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `lifthost build: ${r.stderr}`);
  if (fs.readFileSync(lib).toString('hex', 0, 4) !== '7f454c46') {
    t.skip('native compiler does not produce ELF');
    return null;
  }
  return { bin, lib, data: fs.readFileSync(lib), add: info.symbol('L_add') };
}

const modes = [[], ['-j'], ['-m'], ['-m', '-j']];
function checkRun(c, fixture, mode, file, expected, extra = {}) {
  fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
  const opts = blinkOpts(c);
  opts.env = { ...opts.env, BLINK_LIFT: file, ...extra };
  const r = spawnSync(path.join(c.out, 'blink'), [...mode, fixture.bin, 'add'], opts);
  assert.equal(r.status, 0, `mode ${mode.join(' ')}, stdout=${r.stdout}, stderr=${r.stderr}`);
  assert.equal(r.stdout, 'add: 7\n');
  const lines = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8')
    .split(/\r?\n/).filter(x => x.includes('lift:'));
  assert.equal(lines.length, expected === null ? 0 : 1, lines.join('\n'));
  if (expected !== null) assert.equal(lines[0].slice(lines[0].indexOf('lift:')), expected);
}

test('lift: accept, ignore, and refuse libraries while the plain guest stays correct', async t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  assert.ok(fs.existsSync(path.join(c.out, 'liftabi.h')), 'Blink build must install liftabi.h');
  const f = makeLibrary(c, t);
  if (!f) return;
  const variants = [
    ['not a library for this machine', b => b.writeUInt16LE(0, 18)],
    ['file is cut short', b => {
      const end = Math.max(...elf(b).ph.filter(p => p.type === 1).map(p => p.off + p.size));
      return b.subarray(0, end - 1);
    }],
    ['needs something from outside', b => {
      const rela = elf(b).sh.find(s => s.type === 4 && (s.flags & 2) && s.size >= 24);
      assert.ok(rela, 'a relative relocation is needed for this test');
      b.writeUInt32LE(1, rela.off + 8);
    }],
    ['file is cut short (non-LOAD segment)', b => {
      const at = Number(b.readBigUInt64LE(32));
      const n = b.readUInt16LE(56);
      for (let i = 0; i < n; i++) {
        const p = at + i * 56;
        if (b.readUInt32LE(p) !== 1 && b.readUInt32LE(p) !== 2 &&
            b.readBigUInt64LE(p + 32) > 0n) {
          b.writeBigUInt64LE(BigInt(b.length + 1), p + 32);
          return;
        }
      }
      throw new Error('no non-LOAD segment with file bytes');
    }, 'file is cut short'],
    ['needs something from outside (hidden dynamic relocation)', b => {
      const dyn = elf(b).ph.find(p => p.type === 2);
      assert.ok(dyn, 'PT_DYNAMIC missing');
      for (let at = dyn.off; at + 16 <= dyn.off + dyn.size; at += 16) {
        if (b.readBigUInt64LE(at) === 8n) {
          b.writeBigUInt64LE(b.readBigUInt64LE(at + 8) - 24n, at + 8);
          return;
        }
      }
      throw new Error('DT_RELASZ missing');
    }, 'needs something from outside'],
    ['needs something from outside (RELA file mismatch)', b => {
      const image = elf(b);
      const i = image.sh.findIndex(s => s.type === 4 && (s.flags & 2) && s.size >= 24);
      assert.ok(i >= 0, 'allocated RELA section missing');
      const rela = image.sh[i];
      const copy = Buffer.concat([b, b.subarray(rela.off, rela.off + rela.size)]);
      copy.writeBigUInt64LE(BigInt(b.length), Number(b.readBigUInt64LE(40)) + i * 64 + 24);
      return copy;
    }, 'needs something from outside'],
    ['needs something from outside (packed relocations)', b => {
      const dyn = elf(b).ph.find(p => p.type === 2);
      assert.ok(dyn, 'PT_DYNAMIC missing');
      for (let at = dyn.off; at + 16 <= dyn.off + dyn.size; at += 16) {
        if (b.readBigUInt64LE(at) === 0n) {
          b.writeBigUInt64LE(36n, at);
          b.writeBigUInt64LE(1n, at + 8);
          return;
        }
      }
      throw new Error('DT_NULL missing');
    }, 'needs something from outside'],
    ['needs something from outside (undefined weak symbol)', b => {
      const image = elf(b);
      const syms = image.sh.find(s => s.type === 11);
      assert.ok(syms && syms.entsize === 24, 'dynamic symbols missing');
      const strings = image.sh[syms.link];
      for (let at = syms.off + 24; at + 24 <= syms.off + syms.size; at += 24) {
        const noff = b.readUInt32LE(at);
        if (noff >= strings.size) continue;
        const end = b.indexOf(0, strings.off + noff);
        if (end < 0 || b.toString('ascii', strings.off + noff, end) !== 'L_add') continue;
        b[at + 4] = (2 << 4) | (b[at + 4] & 15);
        b.writeUInt16LE(0, at + 6);
        return;
      }
      throw new Error('L_add dynamic symbol missing');
    }, 'needs something from outside'],
    ['no lift_lib', b => b.writeUInt32LE(0, elf(b).fileOffset(elf(b).symbol('lift_lib')))],
    ['no lift_lib (invalid table target)', b => {
      const entry = elf(b).fileOffset(elf(b).symbol('entries'));
      b.writeUInt32LE(f.add, entry);
      b.writeInt32LE(0x7fffffff, entry + 4);
    }, 'no lift_lib'],
    ['made for another Blink (abi 2, want 1)', b => b.writeUInt32LE(2, elf(b).fileOffset(elf(b).symbol('lift_lib')) + 4)],
    ['needs memory kind 2', b => b.writeUInt32LE(2, elf(b).fileOffset(elf(b).symbol('lift_lib')) + 8)],
    ['offset does not fit', b => b.writeBigInt64LE(0x7fffffffffffffffn,
      elf(b).fileOffset(elf(b).symbol('lift_lib')) + 24)],
    ['offset does not fit (different valid skew)', b => b.writeBigInt64LE(0x20100000000n,
      elf(b).fileOffset(elf(b).symbol('lift_lib')) + 24), 'offset does not fit'],
    ['made from another program', b => b.writeBigUInt64LE(0x400001n,
      elf(b).fileOffset(elf(b).symbol('lift_lib')) + 32)],
  ];
  await t.test('cannot open PATH', () => {
    const file = path.join(c.tmp, 'absent.so');
    for (const mode of modes) checkRun(c, f, mode, file,
      `lift: not used: cannot open ${file}: No such file or directory`);
  });
  if (process.platform === 'linux') {
    await t.test('cannot read PATH', () => {
      for (const mode of modes) checkRun(c, f, mode, c.tmp,
        `lift: not used: cannot open ${c.tmp}: Is a directory`);
    });
  }
  await t.test('CLODE_LIFT=0 ignores a good library', () => {
    for (const mode of modes) checkRun(c, f, mode, f.lib, null, { CLODE_LIFT: '0' });
  });
  await t.test('a good library is accepted only with direct memory', () => {
    for (const mode of modes) checkRun(c, f, mode, f.lib,
      mode.includes('-m') ? 'lift: not used: needs memory kind 1' : `lift: using ${f.lib}`);
  });
  await t.test('BLINK_SKEW disagrees with the library', () => {
    for (const mode of modes) checkRun(c, f, mode, f.lib,
      'lift: not used: offset does not fit', { BLINK_SKEW: '0x30000000000' });
  });
  await t.test('the matching guest reads the fixed-address personality', () => {
    for (const mode of [[], ['-j']]) {
      fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
      const opts = blinkOpts(c);
      opts.env = { ...opts.env, BLINK_LIFT: f.lib };
      const r = spawnSync(path.join(c.out, 'blink'),
        [...mode, f.bin, 'personality'], opts);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, 'personality: 00040000\n');
      const lines = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8')
        .split(/\r?\n/).filter(x => x.includes('lift:'));
      assert.equal(lines.length, 1);
      assert.equal(lines[0].slice(lines[0].indexOf('lift:')), `lift: using ${f.lib}`);
    }
  });
  for (const [i, [reason, change, reported = reason]] of variants.entries()) {
    await t.test(reason, () => {
      const b = Buffer.from(f.data);
      const result = change(b);
      const file = path.join(c.tmp, `bad-${i}.so`);
      fs.writeFileSync(file, Buffer.isBuffer(result) ? result : b);
      for (const mode of modes) {
        if (reason === 'made from another program' && mode.includes('-m')) continue;
        checkRun(c, f, mode, file, `lift: not used: ${reported}`);
      }
    });
  }
});
