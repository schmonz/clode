'use strict';
// A library made from a tiny ELF guest exercises Blink's loader without Remill.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const BLINK_FIXTURES = path.join(path.dirname(path.dirname(__dirname)), 'fixtures', 'blink');
const { spawn, spawnSync } = require('node:child_process');
const { compileGuest } = require('../../lib/baude-guest.cjs');
const { LOADER_NAME, fixtureArgs } = require('../../lib/baude-fixtures.cjs');
const { blobulateBaude } = require('../../../libexec/baude-blobulate.cjs');
const { why, setup, guest, blinkOpts } = require('../../lib/blink-harness.cjs');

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

function makeLibrary(c, t, kind = 'direct', packaged = false) {
  const identified = kind === 'identified' || kind === 'without-access';
  const registers = kind === 'registers' || identified;
  const bin = path.join(c.tmp, 'liftguest');
  if (packaged) {
    const loader = path.join(c.out, 'musl', 'lib', LOADER_NAME);
    const name = 'liftpartial-musl';
    compileGuest(fixtureArgs(name, bin, loader), { name });
    if (packaged === 'in-place') {
      // Give the prebuilt guest a large interpreter slot without
      // changing the mapped name, build ID or any instruction.
      const data = fs.readFileSync(bin);
      const info = elf(data);
      const index = info.ph.findIndex(p => p.type === 3);
      assert.ok(index >= 0);
      const ph = Number(data.readBigUInt64LE(32)) + index * 56;
      const { off, size } = info.ph[index];
      const space = Buffer.alloc(768);
      data.copy(space, 0, off, off + size);
      data.writeBigUInt64LE(BigInt(data.length), ph + 8);
      data.writeBigUInt64LE(BigInt(space.length), ph + 32);
      fs.writeFileSync(bin, Buffer.concat([data, space]));
    }
  } else {
    guest('liftguest-static', bin);
  }
  const info = elf(fs.readFileSync(bin));
  const id = info.buildId();
  const symbols = ['partial', 'partial_second'];
  const entries = ['L_partial'];
  if (!registers) {
    symbols.push('add', 'spin', 'spin_jmp', 'spin_end', 'poll', 'poll_read', 'poll_end',
      'change', 'wait', 'wait_end', 'bad', 'bad_end', 'recursive', 'recursive_after_call',
      'recursive_end', 'recursive_seen');
    entries.unshift('L_add');
    entries.push('L_spin', 'L_poll', 'L_change', 'L_wait', 'L_bad', 'L_recursive');
  } else if (!packaged) {
    symbols.push('prefix', 'access', 'resume', 'return', 'wait_again', 'wait_ret', 'entered', 'entered_ret');
    entries.push('L_prefix');
    if (kind !== 'without-access') entries.push('L_access');
    entries.push('L_resume', 'L_wait_again', 'L_entered');
  }
  const header = symbols.map(name => {
    const symbol = name === 'recursive_seen' ? 'recursive_lifted' : 'L_' + name;
    return `#define LIFT_GUEST_${name.toUpperCase()} 0x${info.symbol(symbol).toString(16)}ull\n`;
  }).join('');
  fs.writeFileSync(path.join(c.tmp, 'liftguest-id.h'), header
    + `#define LIFT_GUEST_ID_ADDR 0x${id.addr.toString(16)}ull\n`
    + `#define LIFT_GUEST_ID_BYTES {${[...id.bytes].map(n => `0x${n.toString(16)}`).join(',')}}\n`);
  let expected;
  if (identified) {
    const hashes = [
      fs.readFileSync(bin),
      Buffer.from(JSON.stringify(entries.map(name => info.symbol(name))) + '\n'),
      fs.readFileSync(path.join(BLINK_FIXTURES, 'lift-test-build.json')),
    ].map(bytes => createHash('sha256').update(bytes).digest());
    expected = hashes.map(h => h.toString('hex')).join(':');
    const fields = hashes.map(h => '{' + [...h].join(',') + '}').join(',');
    fs.appendFileSync(path.join(c.tmp, 'liftguest-id.h'), '#define FIXTURE_IDENTITIES ' + fields + '\n');
  }
  const slots = Array(8).fill(null);
  assert.ok(entries.length <= slots.length);
  for (const name of entries) {
    const pc = info.symbol(name);
    let slot = Math.imul(pc >>> 0, 0x9e3779b1) >>> 29;
    while (slots[slot]) slot = (slot + 1) & 7;
    slots[slot] = { pc, name };
  }
  const table = path.join(c.tmp, 'lift-table.S');
  fs.writeFileSync(table, '.section .rodata\n.balign 8\n.globl entries\n.hidden entries\nentries:\n'
    + slots.map(entry => entry
      ? `.long 0x${entry.pc.toString(16)}\n.long ${entry.name} - entries\n`
      : '.long 0\n.long 0\n').join('')
    + '.section .note.GNU-stack,"",@progbits\n');
  const lib = path.join(c.tmp, 'lifthost.so');
  const src = path.join(BLINK_FIXTURES, registers ? 'lifttable.c' : 'lifthost.c');
  const r = spawnSync('cc', ['-shared', '-nostdlib', '-ffreestanding', '-fPIC',
    '-I', c.tmp, '-I', c.out, '-o', lib, src, table], { encoding: 'utf8' });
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
  if (packaged) return { bin, lib, expected };
  return { bin, lib, expected, data: fs.readFileSync(lib), add: info.symbol('L_add'), change: info.symbol('L_change') };
}

const modes = [[], ['-j'], ['-m'], ['-m', '-j']];
const noDirectNetbsdAmd64 = process.platform === 'netbsd' && process.arch === 'x64';
const noDirectReason = 'NetBSD amd64 cannot place a direct guest map at its fixed host address';

function directWhy() {
  return why() || (noDirectNetbsdAmd64 ? noDirectReason : null);
}
function seenFiles(prefix) {
  return fs.readdirSync(path.dirname(prefix))
    .filter(name => name.startsWith(path.basename(prefix) + '.'))
    .map(name => path.join(path.dirname(prefix), name));
}
function readSeen(file) {
  const b = fs.readFileSync(file);
  assert.ok(b.length >= 56, `short seen file ${file}`);
  assert.equal(b.toString('ascii', 0, 4), 'LSN1');
  assert.equal(b.readUInt32LE(4), 1);
  const lo = Number(b.readBigUInt64LE(8));
  const hi = Number(b.readBigUInt64LE(16));
  assert.ok(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && hi > lo);
  assert.equal(b.length, 56 + Math.ceil((hi - lo) / 8));
  return { lo, hi, b, has(pc) {
    assert.ok(pc >= lo && pc < hi, `PC ${pc.toString(16)} outside recording`);
    const n = pc - lo;
    return !!(b[56 + (n >>> 3)] & (1 << (n & 7)));
  } };
}
function checkRun(c, fixture, mode, file, expected, extra = {}, output = 'add: 42\n', which = 'add') {
  fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
  const opts = blinkOpts(c);
  opts.env = { ...opts.env, BLINK_LIFT: file, ...extra };
  const r = spawnSync(path.join(c.out, 'blink'), [...mode, fixture.bin, which], opts);
  assert.equal(r.status, 0, `mode ${mode.join(' ')}, stdout=${r.stdout}, stderr=${r.stderr}`);
  assert.equal(r.stdout, output);
  const lines = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8')
    .split(/\r?\n/).filter(x => x.includes('lift:'));
  assert.equal(lines.length, expected === null ? 0 : 1, lines.join('\n'));
  if (expected !== null) assert.equal(lines[0].slice(lines[0].indexOf('lift:')), expected);
}

test('lift: ABI 2 checks guest, map and translator independently', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'identified');
  if (!f) return;
  function run(expected, reason) {
    checkRun(c, f, ['-m'], f.lib, reason ? 'lift: not used: ' + reason : 'lift: using ' + f.lib,
      { BLINK_LIFT_EXPECTED: expected }, reason ? 'partial: 42\n' : 'partial: 1042\n', 'partial');
  }
  run(f.expected);
  run(undefined, 'missing or invalid identity');
  run(f.expected + '0', 'missing or invalid identity');
  run(f.expected.slice(1), 'missing or invalid identity');
  run('x' + f.expected.slice(1), 'missing or invalid identity');
  for (const [i, field] of ['guest', 'map', 'translator'].entries()) {
    const parts = f.expected.split(':');
    parts[i] = '00'.repeat(32);
    run(parts.join(':'), field + ' identity mismatch');
  }
  const descriptor = elf(f.data).fileOffset(elf(f.data).symbol('lift_lib'));
  for (const [offset, value, reason] of [
    [4, 1, 'expected ABI 2'],
    [8, 1, 'ABI 2 requires register or TLB translations'],
  ]) {
    const changed = Buffer.from(f.data);
    changed.writeUInt32LE(value, descriptor + offset);
    fs.writeFileSync(f.lib, changed);
    run(f.expected, reason);
  }
  // Keep the full symbol size but end its readable segment after the ABI 1 prefix.
  const truncated = Buffer.from(f.data);
  const image = elf(truncated);
  const va = image.symbol('lift_lib');
  const index = image.ph.findIndex(p => p.type === 1 && p.va <= va && va + 160 <= p.va + p.size);
  assert.ok(index >= 0);
  const ph = Number(truncated.readBigUInt64LE(32)) + index * 56;
  const size = BigInt(va + 64 - image.ph[index].va);
  truncated.writeBigUInt64LE(size, ph + 32);
  truncated.writeBigUInt64LE(size, ph + 40);
  fs.writeFileSync(f.lib, truncated);
  run(f.expected, 'short ABI 2 descriptor');
  fs.writeFileSync(f.lib, f.data);
  // Change only a trailing byte outside the segments. The mapped build ID
  // still matches, and the guest must continue to run in plain Blink.
  const before = elf(fs.readFileSync(f.bin)).buildId();
  fs.appendFileSync(f.bin, Buffer.from([1]));
  assert.deepEqual(elf(fs.readFileSync(f.bin)).buildId(), before);
  run(f.expected, 'guest identity mismatch');
});

test('lift: table runs a register prefix and returns to Blink', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'registers');
  if (!f) return;
  for (const mode of [...modes].reverse()) {
    const table = noDirectNetbsdAmd64 || mode.includes('-m');
    checkRun(c, f, mode, '', null, {}, 'partial: 42\n', 'partial');
    checkRun(c, f, mode, f.lib,
      table ? `lift: using ${f.lib}` : 'lift: not used: needs memory kind 3',
      {}, table ? 'partial: 1042\n' : 'partial: 42\n', 'partial');
  }
  const stale = Buffer.from(f.data);
  stale.writeBigUInt64LE(0x400001n, elf(stale).fileOffset(elf(stale).symbol('lift_lib')) + 32);
  const file = path.join(c.tmp, 'stale-registers.so');
  fs.writeFileSync(file, stale);
  for (const mode of [['-m'], ['-m', '-j']]) {
    checkRun(c, f, mode, file, 'lift: not used: made from another program', {}, 'partial: 42\n', 'partial');
  }
});

for (const layout of ['appended', 'in-place']) {
  test('lift: packaged ABI 2 checks the original guest with ' + layout + ' interpreter', async t => {
    const skip = why();
    if (skip) return t.skip(skip);
    const c = setup();
    const f = makeLibrary(c, t, 'identified', layout);
    if (!f) return;
    const out = path.join(c.tmp, 'baude-identified');
    const { sha256 } = await blobulateBaude({
      blink: path.join(c.out, 'blink'), loader: path.join(c.out, 'musl', 'lib', LOADER_NAME),
      claude: f.bin, version: '0.0.0-test', out,
    });
    const cache = path.join(c.tmp, 'cache');
    const bin = path.join(cache, 'clode', 'baude', sha256, 'claude');
    const log = path.join(c.tmp, 'identified.log');
    function check(accepted) {
      const opts = blinkOpts(c);
      delete opts.env.BAUDE_MEMORY;
      Object.assign(opts.env, { BLINK_LOG_FILENAME: log, BLINK_LIFT: f.lib,
        BLINK_LIFT_EXPECTED: f.expected, CLODE_LIFT: '1', XDG_CACHE_HOME: cache });
      fs.rmSync(log, { force: true });
      const r = spawnSync(out, [], opts);
      const lines = fs.readFileSync(log, 'utf8');
      assert.equal(r.status, 0, r.stderr);
      assert.ok(lines.includes(accepted ? 'lift: using ' + f.lib : 'lift: not used: guest identity mismatch'), lines);
      assert.equal(r.stdout, accepted ? '1042\n' : '42\n');
    }
    check(true);
    check(true);
    const unpacked = fs.readFileSync(bin);
    const original = fs.readFileSync(f.bin);
    assert.equal(unpacked.length > original.length, layout === 'appended');
    // Same size and mapped build ID, different byte outside the loaded segments.
    const changed = Buffer.from(unpacked);
    changed[original.length - (layout === 'appended' ? 1 : 769)] ^= 1;
    fs.writeFileSync(bin, changed);
    check(false);
    const altered = Buffer.from(unpacked);
    if (layout === 'in-place') {
      altered[altered.length - 2] = 1; // nonzero interpreter padding
    } else {
      const ph = Number(unpacked.readBigUInt64LE(32)) + elf(unpacked).ph.findIndex(p => p.type === 3) * 56;
      altered[ph + 24] ^= 1; // unchanged p_paddr between the two edited fields
    }
    fs.writeFileSync(bin, altered);
    check(false);
    const alias = Buffer.from(unpacked);
    const interp = elf(alias).ph.find(p => p.type === 3);
    const name = alias.toString('utf8', interp.off, alias.indexOf(0, interp.off));
    assert.ok(name.endsWith(LOADER_NAME));
    const other = name.slice(0, -1) + 'x';
    fs.linkSync(name, other);
    alias.write(other, interp.off);
    fs.writeFileSync(bin, alias);
    check(false);
    fs.writeFileSync(bin, unpacked);
    check(true);
  });
}

test('lift: table library selects page tables before baude loads its guest', async t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'registers', true);
  if (!f) return;
  const out = path.join(c.tmp, 'baude-table');
  const { sha256 } = await blobulateBaude({
    blink: path.join(c.out, 'blink'), loader: path.join(c.out, 'musl', 'lib', LOADER_NAME),
    claude: f.bin, version: '0.0.0-test', out,
  });
  const log = path.join(c.tmp, 'cache', 'clode', 'baude', sha256, 'blink.log');
  function run(extra) {
    const opts = blinkOpts(c);
    delete opts.env.BLINK_LOG_FILENAME;
    delete opts.env.BAUDE_MEMORY;
    fs.rmSync(log, { force: true });
    Object.assign(opts.env, { BLINK_LIFT: f.lib, CLODE_LIFT: '1', XDG_CACHE_HOME: path.join(c.tmp, 'cache') }, extra);
    return spawnSync(out, [], opts);
  }
  function check(extra, want, memory, reason) {
    const r = run(extra);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, want + '\n');
    const lines = fs.readFileSync(log, 'utf8').split('\n');
    const choices = lines.filter(x => / memory: (direct|page table)/.test(x));
    assert.equal(choices.length, 1);
    assert.match(choices[0], memory);
    const lift = lines.filter(x => x.includes('lift: '));
    assert.equal(lift.length, reason ? 1 : 0);
    if (reason) assert.ok(lift[0].endsWith(reason), lift[0]);
    return choices[0].endsWith('memory: direct');
  }
  const direct = check({ BLINK_LIFT: '' }, 42, /memory: (direct|page table)/);
  check({}, 1042, /memory: page table/, `lift: using ${f.lib}`);
  check({ BAUDE_MEMORY: 'table' }, 1042, /memory: page table/, `lift: using ${f.lib}`);
  const ordinary = direct ? /memory: direct$/ : /memory: page table/;
  check({ CLODE_LIFT: '0' }, 42, ordinary);
  check({ BLINK_LIFT: f.lib + '.missing' }, 42, ordinary, 'No such file or directory');
  if (direct) check({ BAUDE_MEMORY: 'direct' }, 42, ordinary, 'needs memory kind 3');
  const bad = run({ BAUDE_MEMORY: 'invalid' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /BAUDE_MEMORY must be direct or table/);
});

test('lift: trace counts completed blocks including the same-PC handoff', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'identified');
  if (!f) return;
  const info = elf(fs.readFileSync(f.bin));
  const pc = name => info.symbol('L_' + name).toString(16);
  const log = path.join(c.tmp, 'blink.log');
  const trace = () => [...fs.readFileSync(log, 'utf8').matchAll(/lift-trace: (\w+) (\w+)/g)]
    .map(m => m.slice(1));
  const control = spawnSync(path.join(c.out, 'blink'), ['-m', f.bin, 'omit-prefix'], blinkOpts(c));
  assert.equal(control.status, 8, control.stderr);
  for (const mode of [['-m'], ['-m', '-j']]) {
    for (const which of ['prefix', 'access']) {
      const prefix = which === 'prefix';
      const output = 'faults=1 word=1 result=' + (prefix ? 3042 : 2042) + '\n';
      const expectation = [[pc('access'), pc('access')], [pc('resume'), pc('return')]];
      if (prefix) expectation.unshift([pc('prefix'), pc('access')]);
      for (const setting of [undefined, '1', 'first']) {
        checkRun(c, f, mode, f.lib, 'lift: using ' + f.lib,
          { BLINK_LIFT_EXPECTED: f.expected, BLINK_LIFT_TRACE: setting }, output, which);
        const first = expectation.find(([from, to]) => from !== to);
        assert.deepEqual(trace(), setting === 'first' ? [first] : setting ? expectation : []);
      }
    }
  }
});

test('lift: a missing entry hands off without calling the translation', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'without-access');
  if (!f) return;
  const info = elf(fs.readFileSync(f.bin));
  const pc = name => info.symbol('L_' + name).toString(16);
  for (const mode of [['-m'], ['-m', '-j']]) {
    checkRun(c, f, mode, f.lib, 'lift: using ' + f.lib,
      { BLINK_LIFT_EXPECTED: f.expected, BLINK_LIFT_TRACE: '1' },
      'faults=1 word=1 result=42\n', 'access');
    const log = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8');
    assert.deepEqual(log.match(/lift-trace: .*/g), ['lift-trace: ' + pc('resume') + ' ' + pc('return')]);
  }
});

test('lift: table hands a protected increment to Blink and resumes', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'registers');
  if (!f) return;
  for (const mode of modes) {
    for (const which of ['prefix', 'access']) {
      const table = noDirectNetbsdAmd64 || mode.includes('-m');
      const value = table ? (which === 'prefix' ? 3042 : 2042) : 42;
      checkRun(c, f, mode, '', null, {}, 'faults=1 word=1 result=42\n', which);
      checkRun(c, f, mode, f.lib,
        table ? `lift: using ${f.lib}` : 'lift: not used: needs memory kind 3',
        {}, `faults=1 word=1 result=${value}\n`, which);
    }
  }
});

test('lift: table maps the guest interval from the Linux PIE collision', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'registers');
  if (!f) return;
  for (const mode of [['-m'], ['-m', '-j']]) {
    checkRun(c, f, mode, f.lib, `lift: using ${f.lib}`, {}, 'mapped: 1042\n', 'table-map');
  }
});

test('lift: table keeps a guest page independent of the live PIE image', async t => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    return t.skip('Linux x64 PIE layout and /proc maps');
  }
  const c = setup();
  const f = makeLibrary(c, t, 'registers');
  if (!f) return;
  const opts = blinkOpts(c);
  opts.env.BLINK_LIFT = f.lib;
  const blink = path.resolve(c.out, 'blink');
  fs.writeFileSync(opts.env.BLINK_LOG_FILENAME, '');
  const child = spawn(blink, ['-m', f.bin, 'live-map'], opts);
  const { once } = require('node:events');
  const ended = once(child, 'close');
  let output = '';
  try {
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output !== 'ready\n') continue;
      const maps = fs.readFileSync(`/proc/${child.pid}/maps`, 'utf8');
      const image = maps.split('\n').find(row => row.includes(' r-xp ') &&
        row.endsWith(' ' + fs.realpathSync(blink)));
      assert.ok(image, 'executable Blink mapping');
      const address = BigInt('0x' + image.split('-')[0]);
      const guest = address - 0x20000000000n;
      if (guest < 0x400000000000n || guest >= 0x700000000000n) {
        return t.skip('host image outside the guest fixture window');
      }
      t.diagnostic(`guest 0x${guest.toString(16)} plus direct skew lands on ${image}`);
      child.stdin.end(guest.toString(16) + '\n');
    }
    assert.deepEqual(await ended, [0, null]);
    assert.equal(output, 'ready\nmapped: 1042\n');
    assert.ok(fs.readFileSync(opts.env.BLINK_LOG_FILENAME, 'utf8').includes(`lift: using ${f.lib}`));
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end();
    await ended;
  }
});

test('lift: table retires a register loop while another thread changes code', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t, 'registers');
  if (!f) return;
  for (const mode of [['-m'], ['-m', '-j']]) {
    const opts = blinkOpts(c, 20000);
    fs.writeFileSync(opts.env.BLINK_LOG_FILENAME, '');
    opts.env.BLINK_LIFT = f.lib;
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'table-drop'], opts);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'loop=1042 after=42\n');
    const log = fs.readFileSync(opts.env.BLINK_LOG_FILENAME, 'utf8');
    assert.deepEqual(log.match(/lift: .*/g), [`lift: using ${f.lib}`, 'lift: dropped: code changed']);
  }
});

test('lift: runs the library function', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    checkRun(c, f, mode, '', null);
    const direct = !mode.includes('-m');
    checkRun(c, f, mode, f.lib,
      direct ? `lift: using ${f.lib}` : 'lift: not used: needs memory kind 1',
      {}, direct ? 'add: 1042\n' : 'add: 42\n');
  }
});

test('lift: an instruction left to Blink', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    checkRun(c, f, mode, '', null, {}, 'partial: 42\n', 'partial');
    const table = mode.includes('-m');
    checkRun(c, f, mode, f.lib,
      table ? 'lift: not used: needs memory kind 1' : `lift: using ${f.lib}`,
      {}, table ? 'partial: 42\n' : 'partial: 1042\n', 'partial');
  }
});

test('lift: a signal reaches a translated loop', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'signal'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    const match = /^signal: ticks=(\d+) value=(\d+) max_ms=(\d+)\n$/.exec(r.stdout);
    assert.ok(match, `mode ${mode.join(' ')}: ${r.stdout}`);
    assert.equal(Number(match[1]), 200);
    assert.equal(Number(match[2]), mode.includes('-m') ? 200 : 1200);
    assert.ok(Number(match[3]) < 50, `mode ${mode.join(' ')}: slowest signal gap ${match[3]} ms`);
    const lines = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8')
      .split(/\r?\n/).filter(x => x.includes('lift:'));
    assert.equal(lines.length, 1, lines.join('\n'));
  }
});

test('lift: a protected poll page stops a loop with exact registers', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'poll'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    assert.equal(r.stdout, 'poll: pre=42 faults=100\n');
  }
});

test('lift: overlapping and larger poll protections keep guest registers', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'),
      [...mode, f.bin, 'poll-overlap'], opts);
    assert.equal(r.status, 0,
      `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    assert.equal(r.stdout, 'poll-overlap: first=42 second=42 faults=2\n');
  }
});

test('lift: changing translated code drops the library', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  assert.notEqual(f.change & 4095, 0, 'short protection needs the function past the page start');
  for (const how of ['change-write', 'change-map', 'change-unmap', 'change-short']) {
    for (const mode of modes) {
      fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
      const opts = blinkOpts(c, 20000);
      opts.env = { ...opts.env, BLINK_LIFT: f.lib };
      const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, how], opts);
      assert.equal(r.status, 0,
        `${how} mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
      const direct = !mode.includes('-m');
      assert.equal(r.stdout, `change: before=${direct ? 1042 : 42} after=42\n`);
      const lines = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8')
        .split(/\r?\n/).filter(x => x.includes('lift:'));
      assert.deepEqual(lines.map(x => x.slice(x.indexOf('lift:'))), direct
        ? [`lift: using ${f.lib}`, 'lift: dropped: code changed']
        : ['lift: not used: needs memory kind 1']);
    }
  }
});

test('lift: a thread leaves a translation when its code changes', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'drop-inside'], opts);
    assert.equal(r.status, 0,
      `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    const match = /^drop-inside: entered=(\d+) result=(\d+) ms=(\d+)\n$/.exec(r.stdout);
    assert.ok(match, r.stdout);
    assert.equal(Number(match[1]), mode.includes('-m') ? 1 : 2);
    assert.equal(Number(match[2]), 42);
    assert.ok(Number(match[3]) < 50, r.stdout);
    const lines = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8')
      .split(/\r?\n/).filter(x => x.includes('lift:'));
    assert.deepEqual(lines.map(x => x.slice(x.indexOf('lift:'))), mode.includes('-m')
      ? ['lift: not used: needs memory kind 1']
      : [`lift: using ${f.lib}`, 'lift: dropped: code changed']);
  }
});

test('lift: eight threads run 100000 calls each', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    const opts = blinkOpts(c, 90000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'threads'], opts);
    assert.equal(r.status, 0,
      `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    assert.equal(r.stdout, `threads: total=${800000 * (mode.includes('-m') ? 42 : 1042)}\n`);
  }
});

test('lift: fork retains the library, exec of another program refuses it', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  const hello = path.join(c.tmp, 'hello-static');
  guest('hello-static', hello);
  for (const mode of modes) {
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const forked = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'fork'], opts);
    assert.equal(forked.status, 0, `fork ${mode.join(' ')}: ${forked.stderr}`);
    assert.equal(forked.stdout, `fork-child: ${mode.includes('-m') ? 42 : 1042}\n`);
    fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
    const execed = spawnSync(path.join(c.out, 'blink'),
      [...mode, f.bin, 'exec-other', hello], opts);
    assert.equal(execed.status, 0, `exec ${mode.join(' ')}: ${execed.stderr}`);
    assert.equal(execed.stdout, 'hello\n');
    if (!mode.includes('-m')) {
      const log = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8');
      assert.match(log, /lift: not used: made from another program/);
    }
  }
});

test('lift: exec of the same program accepts the library again', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'exec-same'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}, stdout=${r.stdout}, stderr=${r.stderr}`);
    assert.equal(r.stdout, `add: ${mode.includes('-m') ? 42 : 1042}\n`);
  }
});

test('lift: unexpected fault reports guest address and uncertain registers', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'bad'], opts);
    assert.equal(r.status, 0,
      `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    assert.equal(r.stdout, 'bad: addr=0 regs=ok\n');
    const log = fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8');
    if (!mode.includes('-m'))
      assert.match(log, /lift: fault in translated code, registers may be stale/);
  }
});

test('lift: deep recursion finishes after translation depth runs out', t => {
  const skip = directWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  for (const mode of modes) {
    const opts = blinkOpts(c, 120000);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'recursive'], opts);
    assert.equal(r.status, 0,
      `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    const match = /^recursive: result=(\d+) lifted=(\d+)\n$/.exec(r.stdout);
    assert.ok(match, r.stdout);
    assert.equal(Number(match[1]), 1000000);
    assert.equal(Number(match[2]) > 0, !mode.includes('-m'));
  }
});

test('lift: records called instructions and omits an uncalled function', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'liftguest');
  guest('liftguest-static', bin);
  const info = elf(fs.readFileSync(bin));
  for (const [index, mode] of modes.entries()) {
    const prefix = path.join(c.tmp, `seen-basic-${index}`);
    const opts = blinkOpts(c);
    opts.env = { ...opts.env, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, 'add'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, 'add: 42\n');
    const files = seenFiles(prefix);
    assert.equal(files.length, 1, files.join(', '));
    const recording = readSeen(files[0]);
    const id = info.buildId().bytes;
    assert.equal(recording.b[24], id.length);
    assert.deepEqual(recording.b.subarray(25, 25 + id.length), id);
    assert.equal(recording.has(info.symbol('L_add')), true);
    assert.equal(recording.has(info.symbol('L_partial')), false);
  }
});

test('lift: records code above the old address limit', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'liftguest-high');
  guest('liftguest-high-static', bin);
  const add = elf(fs.readFileSync(bin)).symbol('L_add');
  assert.ok(add >= 0x30000000);
  for (const [index, mode] of modes.entries()) {
    const prefix = path.join(c.tmp, `seen-high-${index}`);
    const opts = blinkOpts(c);
    opts.env = { ...opts.env, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, 'add'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, 'add: 42\n');
    const files = seenFiles(prefix);
    assert.equal(files.length, 1, files.join(', '));
    assert.equal(readSeen(files[0]).has(add), true);
  }
});

test('lift: recording write failure stops the run', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'liftguest');
  guest('liftguest-static', bin);
  const prefix = path.join(c.tmp, 'missing', 'seen');
  for (const mode of modes) {
    const opts = blinkOpts(c);
    opts.env = { ...opts.env, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, 'add'], opts);
    assert.notEqual(r.status, 0, `mode ${mode.join(' ')} silently lost recording`);
    assert.match(r.stderr, /missing\/seen/);
  }
});

test('lift: a forked child writes its own recording', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'liftguest');
  guest('liftguest-static', bin);
  const add = elf(fs.readFileSync(bin)).symbol('L_add');
  for (const [index, mode] of modes.entries()) {
    const prefix = path.join(c.tmp, `seen-fork-${index}`);
    const opts = blinkOpts(c);
    opts.env = { ...opts.env, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, 'fork'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, 'fork-child: 42\n');
    const files = seenFiles(prefix);
    assert.equal(files.length, 2, files.join(', '));
    assert.deepEqual(files.map(file => readSeen(file).has(add)).sort(), [false, true]);
  }
});

test('lift: recording includes guest signal-handler instructions', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'liftguest');
  guest('liftguest-static', bin);
  const tick = elf(fs.readFileSync(bin)).symbol('tick');
  for (const [index, mode] of modes.entries()) {
    const prefix = path.join(c.tmp, `seen-signal-${index}`);
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, 'signal-blocked'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, 'signal-blocked: ticks=1\n');
    const files = seenFiles(prefix);
    assert.equal(files.length, 1, files.join(', '));
    assert.equal(readSeen(files[0]).has(tick), true);
  }
});

test('lift: recording takes precedence over an accepted library', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const f = makeLibrary(c, t);
  if (!f) return;
  const add = elf(fs.readFileSync(f.bin)).symbol('L_add');
  for (const [index, mode] of modes.entries()) {
    const prefix = path.join(c.tmp, `seen-with-library-${index}`);
    fs.writeFileSync(path.join(c.tmp, 'blink.log'), '');
    const opts = blinkOpts(c);
    opts.env = { ...opts.env, BLINK_LIFT: f.lib, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, f.bin, 'add'], opts);
    assert.equal(r.status, 0, `mode ${mode.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, 'add: 42\n');
    const files = seenFiles(prefix);
    assert.equal(files.length, 1, files.join(', '));
    assert.equal(readSeen(files[0]).has(add), true);
    assert.match(fs.readFileSync(path.join(c.tmp, 'blink.log'), 'utf8'),
      /lift: not used: recording instructions/);
  }
});

test('lift: forked child with a running thread finishes its recording', t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'liftguest');
  guest('liftguest-static', bin);
  const add = elf(fs.readFileSync(bin)).symbol('L_add');
  for (const [index, mode] of modes.entries()) {
    const prefix = path.join(c.tmp, `seen-fork-thread-${index}`);
    const opts = blinkOpts(c, 20000);
    opts.env = { ...opts.env, BLINK_LIFT_SEEN: prefix };
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, 'fork-thread'], opts);
    assert.equal(r.status, 0,
      `mode ${mode.join(' ')}, signal=${r.signal}, stdout=${r.stdout}, stderr=${r.stderr}`);
    assert.equal(r.stdout, 'fork-thread: ok\n');
    const files = seenFiles(prefix);
    assert.equal(files.length, 2, files.join(', '));
    assert.deepEqual(files.map(file => readSeen(file).has(add)).sort(), [false, true]);
  }
});

test('lift: accept, ignore, and refuse libraries while the plain guest stays correct', async t => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  assert.ok(fs.existsSync(path.join(c.out, 'liftabi.h')), 'Blink build must install liftabi.h');
  const f = makeLibrary(c, t);
  if (!f) return;
  // Give each occupied entry its own one-byte range. The table is
  // hashed, so sort by PC independently of slot order.
  function narrow(data, change) {
    const info = elf(data);
    const start = info.fileOffset(info.symbol('ranges'));
    const entries = info.fileOffset(info.symbol('entries'));
    const rows = Array.from({ length: 8 }, (_, i) => data.readUInt32LE(entries + i * 8))
      .sort((a, b) => a - b).map(pc => [pc, pc + 1]);
    assert.ok(rows[0][0] > 1);
    change(rows);
    rows.forEach(([lo, hi], i) => {
      data.writeBigUInt64LE(BigInt(lo), start + 16 * i);
      data.writeBigUInt64LE(BigInt(hi), start + 16 * i + 8);
    });
  }
  const variants = [
    ['entry at an exclusive range end', b => narrow(b, rows => {
      const pc = rows[7][0];
      rows[7] = [pc - 1, pc];
    }), 'no lift_lib'],
    ['entry missing from reversed ranges', b => narrow(b, rows => {
      rows.reverse();
      const pc = rows[4][0];
      rows[4] = [pc - 1, pc];
    }), 'no lift_lib'],
    ['entry before the first range', b => narrow(b, rows => {
      const pc = rows[0][0];
      rows[0] = [pc + 1, pc + 2];
    }), 'no lift_lib'],
    ['entry in a gap', b => narrow(b, rows => {
      const pc = rows[3][0];
      rows[3] = [pc - 1, pc];
    }), 'no lift_lib'],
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
        if (end < 0 || b.toString('ascii', strings.off + noff, end) !== 'lift_lib') continue;
        b[at + 4] = (2 << 4) | (b[at + 4] & 15);
        b.writeUInt16LE(0, at + 6);
        return;
      }
      throw new Error('lift_lib dynamic symbol missing');
    }, 'needs something from outside'],
    ['no lift_lib', b => b.writeUInt32LE(0, elf(b).fileOffset(elf(b).symbol('lift_lib')))],
    ['no lift_lib (invalid table target)', b => {
      const entry = elf(b).fileOffset(elf(b).symbol('entries'));
      b.writeUInt32LE(f.add, entry);
      b.writeInt32LE(0x7fffffff, entry + 4);
    }, 'no lift_lib'],
    ['made for another Blink (abi 3, want 1 or 2)', b => b.writeUInt32LE(3, elf(b).fileOffset(elf(b).symbol('lift_lib')) + 4)],
    ['short ABI 2 descriptor', b => b.writeUInt32LE(2, elf(b).fileOffset(elf(b).symbol('lift_lib')) + 4)],
    ['direct library relabeled as registers', b => b.writeUInt32LE(3,
      elf(b).fileOffset(elf(b).symbol('lift_lib')) + 8), 'offset does not fit'],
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
    for (const mode of modes) {
      const table = mode.includes('-m') || noDirectNetbsdAmd64;
      checkRun(c, f, mode, f.lib,
        table ? 'lift: not used: needs memory kind 1' : `lift: using ${f.lib}`,
        {}, table ? 'add: 42\n' : 'add: 1042\n');
    }
  });
  await t.test('large ordered ranges include their start and exclude their end', () => {
    for (const valid of [true, false]) {
      const b = Buffer.from(f.data);
      const info = elf(b);
      b.writeUInt32LE(1024, info.fileOffset(info.symbol('lift_lib')) + 16);
      narrow(b, rows => {
        // The first 1016 ranges all end before the guest text. The final
        // occupied PC is exactly at the end of the last range on rejection.
        assert.ok(rows[0][0] > 1016);
        const pc = rows[7][0];
        rows[7] = valid ? [pc, 2 ** 32] : [pc - 1, pc];
        assert.ok(rows[6][1] <= rows[7][0]);
        rows.unshift(...Array.from({ length: 1016 }, (_, i) => [i, i + 1]));
      });
      const file = path.join(c.tmp, 'large-' + valid + '.so');
      fs.writeFileSync(file, b);
      checkRun(c, f, ['-m'], file, 'lift: not used: ' +
        (valid ? 'needs memory kind 1' : 'no lift_lib'));
    }
  });
  for (const order of ['ascending', 'reverse', 'nested']) {
    await t.test('valid ranges: ' + order, () => {
      const b = Buffer.from(f.data);
      narrow(b, rows => {
        if (order === 'reverse') rows.reverse();
        if (order === 'nested') {
          // Cover the third entry only in the first range. Spanning
          // distant text sections can include unrelated writable pages.
          const end = rows[2][1];
          rows[0][1] = end;
          rows[2] = [end, end + 1];
        }
      });
      const file = path.join(c.tmp, 'ranges-' + order + '.so');
      fs.writeFileSync(file, b);
      checkRun(c, f, ['-m'], file, 'lift: not used: needs memory kind 1');
      if (!noDirectNetbsdAmd64) checkRun(c, f, [], file, 'lift: using ' + file, {}, 'add: 1042\n');
    });
  }
  await t.test('BLINK_SKEW disagrees with the library', () => {
    for (const mode of modes) checkRun(c, f, mode, f.lib,
      'lift: not used: offset does not fit', { BLINK_SKEW: '0x30000000000' });
  });
  await t.test('the matching guest reads the fixed-address personality', st => {
    if (noDirectNetbsdAmd64) return st.skip(noDirectReason);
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
    await t.test(reason, st => {
      if (noDirectNetbsdAmd64 && reason === 'made from another program') {
        return st.skip('the build-id check requires direct memory');
      }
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
