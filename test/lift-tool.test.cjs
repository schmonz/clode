'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { LIFT_TOOL, LIFT_GUEST, LIFT_NM, LIFT_BUNDLE, BLINK_BUILT } = process.env;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  assert.equal(r.signal, null, r.stderr);
  return r;
}

test('translator emits two register blocks and refuses unsupported inputs', t => {
  if (!LIFT_TOOL) return t.skip('set LIFT_TOOL and LIFT_GUEST to test the translator');
  assert.ok(LIFT_GUEST);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-translate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const guest = fs.readFileSync(LIFT_GUEST);
  const nm = run(LIFT_NM || 'nm', [LIFT_GUEST]);
  assert.equal(nm.status, 0, nm.stderr);
  const pcs = ['prefix', 'access', 'resume', 'return', 'pair', 'pair_second', 'registers'].map(name => {
    const line = nm.stdout.split('\n').find(line => line.endsWith(' L_' + name));
    assert.ok(line, name);
    return parseInt(line, 16);
  });
  const [prefix, access, resume, ret, pair, second, registers] = pcs;
  const map = path.join(dir, 'map');
  const text = digest(guest) + '\n' + prefix + ' ' + access + '\n' + resume + ' ' + ret + '\n';
  const out = path.join(dir, 'library.so');
  function build(data, target = 'linux-x64', input = LIFT_GUEST) {
    fs.writeFileSync(map, data);
    return run(LIFT_TOOL, [input, map, target, out]);
  }
  const short = path.join(dir, 'short');
  fs.writeFileSync(short, guest.subarray(0, 60));
  // A second mapping intersects one byte of the requested instruction.
  const ambiguous = Buffer.from(guest);
  const phoff = Number(guest.readBigUInt64LE(32));
  const count = guest.readUInt16LE(56);
  const spare = Array.from({ length: count }, (_, i) => phoff + 56 * i)
    .find(off => guest.readUInt32LE(off) === 0x6474e551); // GNU_STACK
  assert.ok(spare);
  ambiguous.fill(0, spare, spare + 56);
  ambiguous.writeUInt32LE(1, spare);
  ambiguous.writeUInt32LE(6, spare + 4);
  ambiguous.writeBigUInt64LE(BigInt(prefix + 1), spare + 16);
  ambiguous.writeBigUInt64LE(1n, spare + 40);
  const overlap = path.join(dir, 'overlap');
  fs.writeFileSync(overlap, ambiguous);
  for (const args of [
    [digest(ambiguous) + text.slice(64), 'linux-x64', overlap],
    [text, 'unknown'], [text.replace(/^./, 'x')], [text.slice(0, -1)],
    [digest(fs.readFileSync(short)) + text.slice(64), 'linux-x64', short],
    [digest(guest) + '\n1 6\n'], [text + resume + ' ' + ret + '\n'],
    [text.replace(String(resume), String(access - 1))],
    [text.replace(String(access), String(access - 1))],
    [digest(guest) + '\n' + access + ' ' + (access + 2) + '\n'],
  ]) {
    const r = build(...args);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /lift-tool:/);
    assert.ok(!fs.existsSync(out));
  }
  const cache = path.join(dir, 'cache');
  fs.mkdirSync(cache, { mode: 0o700 });
  let next = registers;
  const registerMap = digest(guest) + '\n' + [5, 3, 3, 3, 3, 3, 6, 6].map(length => {
    const pc = next;
    next += length;
    return pc + ' ' + next + '\n';
  }).join('');
  const changed = Buffer.from(guest);
  const load = Array.from({ length: count }, (_, i) => phoff + 56 * i).find(off => {
    const start = Number(guest.readBigUInt64LE(off + 16));
    return guest.readUInt32LE(off) === 1 && start <= prefix &&
      access <= start + Number(guest.readBigUInt64LE(off + 32));
  });
  assert.ok(load);
  const pos = prefix - Number(guest.readBigUInt64LE(load + 16)) + Number(guest.readBigUInt64LE(load + 8));
  assert.equal(changed[pos], 0xb8);
  // The fixture's fault handler accepts 7 and 1007. Exercise a new
  // immediate and the lower signed displacement boundary in a live run.
  changed.writeUInt32LE(1007, pos + 1);
  changed.writeInt8(-128, pos + (resume - prefix) + 2);
  const other = path.join(dir, 'other');
  for (const hex of ['66b8ffff', '48b800000000', '41b90000000000', '6689c0', '488b00', '660f384000', 'f389c0', '488b0500000000', '488d042500000000', '498d4424', '498d442400', '67488d0500000000']) {
    const invalid = Buffer.from(guest);
    invalid.write(hex, pos, 'hex');
    fs.writeFileSync(other, invalid);
    const attempt = build(digest(invalid) + '\n' + prefix + ' ' + (prefix + hex.length / 2) + '\n',
      'linux-x64', other);
    assert.equal(attempt.status, 1, hex);
    assert.match(attempt.stderr, /unsupported register instruction/);
  }
  fs.writeFileSync(other, changed);
  const otherMap = digest(changed) + text.slice(64);
  function cached(data, target, hits, built, input = LIFT_GUEST) {
    fs.writeFileSync(map, data);
    const r = run(LIFT_TOOL, [input, map, target, out, '--cache', cache]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stderr.includes(`hits=${hits} built=${built}`), r.stderr);
    const library = fs.readFileSync(out);
    fs.unlinkSync(out);
    return library;
  }
  for (const [target, machine] of [
    ['linux-arm64', 183], ['netbsd-x64', 62], ['linux-x64', 62], ['netbsd-arm64', 183],
  ]) {
    const r = build(text, target);
    assert.equal(r.status, 0, r.stderr);
    const library = fs.readFileSync(out);
    function verify(bytes, status) {
      fs.writeFileSync(out, bytes);
      const check = run(LIFT_TOOL, [LIFT_GUEST, map, target, out, '--verify']);
      assert.equal(check.status, status, check.stderr);
    }
    verify(library, 0);
    const wrongMachine = machine === 62 ? 'linux-arm64' : 'netbsd-x64';
    assert.equal(run(LIFT_TOOL, [LIFT_GUEST, map, wrongMachine, out, '--verify']).status, 1);
    const shoff = Number(library.readBigUInt64LE(40));
    const sections = Array.from({ length: library.readUInt16LE(60) }, (_, i) => shoff + 64 * i);
    const rela = sections.find(off => library.readUInt32LE(off + 4) === 4);
    const dynamic = sections.find(off => library.readUInt32LE(off + 4) === 6);
    assert.ok(rela && dynamic);
    const dynStart = Number(library.readBigUInt64LE(dynamic + 24));
    const dynCount = Number(library.readBigUInt64LE(dynamic + 32)) / 16;
    const tags = Array.from({ length: dynCount }, (_, i) => dynStart + 16 * i);
    const changes = [rela + 8, rela + 16, rela + 24, ...[7, 8, 9].map(tag => {
      const off = tags.find(i => library.readUInt32LE(i) === tag);
      assert.ok(off);
      return off + 8;
    })];
    for (const off of changes) {
      const invalid = Buffer.from(library);
      invalid[off] ^= 2;
      verify(invalid, 1);
    }
    const descriptor = library.indexOf(Buffer.from('LFT1'));
    assert.ok(descriptor > 0);
    for (const offset of [8, 12, 16, 64, 96, 128]) {
      const damaged = Buffer.from(library);
      damaged[descriptor + offset] ^= 1;
      verify(damaged, 1);
    }
    const entry = library.indexOf(Buffer.from([prefix & 255, prefix >> 8 & 255, prefix >> 16 & 255, prefix >>> 24]));
    assert.ok(entry > 0);
    const wrongEntry = Buffer.from(library);
    wrongEntry[entry + 4] ^= 1;
    verify(wrongEntry, 1);
    verify(library, 0);
    assert.equal(build(text, target).status, 1, 'existing output is preserved');
    fs.unlinkSync(out);
    cached(text.slice(0, text.lastIndexOf('\n', text.length - 2) + 1), target, 0, 1);
    assert.deepEqual(cached(text, target, 1, 1), library);
    assert.deepEqual(cached(text, target, 2, 0), library);
    const warm = cached(otherMap, target, 2, 0, other);
    assert.equal(build(otherMap, target, other).status, 0);
    assert.deepEqual(warm, fs.readFileSync(out));
    fs.unlinkSync(out);
    // Both copies must execute with their own values in one image.
    const pairMap = digest(guest) + '\n' + [pair, second].map(start =>
      start + ' ' + (start + 5) + '\n' + (start + 5) + ' ' + (start + 8) + '\n').join('');
    const pairLibrary = cached(pairMap, target, 4, 0);
    assert.equal(build(pairMap, target).status, 0);
    assert.deepEqual(pairLibrary, fs.readFileSync(out));
    // Values are emitted consecutively in ascending PC order.
    const slots = Buffer.from('0000000080ffffffffffffff7f000000', 'hex');
    const valueOffset = pairLibrary.indexOf(slots);
    assert.ok(valueOffset > 0);
    const pairDescriptor = pairLibrary.indexOf(Buffer.from('LFT1'));
    assert.ok(pairDescriptor > 0);
    assert.equal(pairLibrary.readUInt32LE(pairDescriptor + 16), 2);
    assert.ok(pairLibrary.includes(rangeBytes(pair, pair + 8)));
    assert.ok(pairLibrary.includes(rangeBytes(second, second + 8)));
    const damagedSlot = Buffer.from(pairLibrary);
    damagedSlot[valueOffset + 4] ^= 1;
    verify(damagedSlot, 1);
    fs.unlinkSync(out);
    const names = fs.readdirSync(cache);
    const records = names.map(name => fs.readFileSync(path.join(cache, name)));
    names.forEach((name, i) => fs.writeFileSync(path.join(cache, name), records[(i + 1) % names.length]));
    assert.deepEqual(cached(text, target, 0, 2), library);
    for (const name of fs.readdirSync(cache)) {
      const record = path.join(cache, name);
      assert.equal(fs.statSync(record).mode & 0o077, 0);
      fs.writeFileSync(record, 'broken');
    }
    assert.deepEqual(cached(text, target, 0, 2), library);
    const snapshots = path.join(dir, target + ' snapshots');
    const pieces = path.join(snapshots, 'cache');
    fs.mkdirSync(snapshots, { mode: 0o700 });
    fs.mkdirSync(pieces, { mode: 0o700 });
    fs.writeFileSync(map, text);
    const batch = machine === 62 ? '1' : '3';
    const publish = (...options) => run(LIFT_TOOL,
      [LIFT_GUEST, map, target, snapshots, '--cache', pieces, '--batch', batch, ...options]);
    const first = publish('--max-new', '1');
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stderr, /hits=0 built=1 pending=1/);
    const namesFor = () => fs.readdirSync(snapshots).filter(name => name.endsWith('.so')).sort();
    const [partial] = namesFor();
    assert.match(partial, /^[a-f0-9]{64}-00001\.so$/);
    const firstBytes = fs.readFileSync(path.join(snapshots, partial));
    const limited = publish('--memory-mib', '1');
    assert.equal(limited.status, 1);
    assert.match(limited.stderr, /memory budget .*stage=/);
    assert.deepEqual(namesFor(), [partial]);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, partial)), firstBytes);
    assert.notDeepEqual(firstBytes, library);
    const complete = partial.replace('00001.so', '00002.so');
    if (machine === 62) {
      const blocker = path.join(snapshots, complete);
      fs.mkdirSync(blocker);
      const failed = publish();
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /cannot publish library/);
      assert.deepEqual(fs.readFileSync(path.join(snapshots, partial)), firstBytes);
      fs.rmdirSync(blocker);
    }
    const resumed = publish();
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(resumed.stderr, machine === 62 ? /hits=2 built=0 pending=0/ : /hits=1 built=1 pending=0/);
    assert.deepEqual(namesFor(), [partial, complete]);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, complete)), library);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, partial)), firstBytes);
    const warmFirst = publish('--max-functions', '1');
    assert.equal(warmFirst.status, 0, warmFirst.stderr);
    assert.match(warmFirst.stderr, /hits=1 built=0 pending=1/);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, partial)), firstBytes);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, complete)), library);
    const again = publish('--memory-mib', '1024');
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stderr, /hits=2 built=0 pending=0/);
    assert.match(again.stderr, /workers=1 elapsed_ms=\d+ self_peak_kib=[1-9]\d* linker_peak_kib=[1-9]\d*/);
    const warmMiB = Math.ceil(Number(again.stderr.match(/self_peak_kib=(\d+)/)[1]) / 1024);
    const low = publish('--memory-mib', String(warmMiB + 32));
    assert.equal(low.status, 1);
    assert.match(low.stderr, /memory budget exceeded stage=link/);
    assert.match(low.stderr, /hits=\d+ built=0 pending=\d+/);
    assert.match(low.stderr, /workers=1 elapsed_ms=\d+ self_peak_kib=\d+ linker_peak_kib=0/);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, complete)), library);
    assert.deepEqual(namesFor(), [partial, complete]);
    const weighted = digest(guest) + '\n' + prefix + ' ' + access + ' 1\n' + resume + ' ' + ret + ' 99\n';
    fs.writeFileSync(map, weighted);
    const priority = run(LIFT_TOOL, [LIFT_GUEST, map, target, snapshots, '--cache', pieces, '--batch', '1']);
    assert.equal(priority.status, 0, priority.stderr);
    assert.match(priority.stderr, /hits=2 built=0 pending=0/);
    const firstWeighted = namesFor().find(name => name.endsWith('-00001.so') && name !== partial);
    assert.ok(firstWeighted);
    const hot = fs.readFileSync(path.join(snapshots, firstWeighted));
    function rangeBytes(pc, end) {
      const b = Buffer.alloc(16);
      b.writeBigUInt64LE(BigInt(pc));
      b.writeBigUInt64LE(BigInt(end), 8);
      return b;
    }
    assert.ok(hot.includes(rangeBytes(resume, ret)));
    assert.ok(!hot.includes(rangeBytes(prefix, access)));
    const coldCache = path.join(dir, target + '-cold');
    fs.mkdirSync(coldCache, { mode: 0o700 });
    const cold = run(LIFT_TOOL, [LIFT_GUEST, map, target, snapshots,
      '--cache', coldCache, '--batch', '1', '--max-new', '1']);
    assert.equal(cold.status, 0, cold.stderr);
    assert.match(cold.stderr, /hits=0 built=1 pending=1/);
    assert.deepEqual(fs.readFileSync(path.join(snapshots, firstWeighted)), hot);
    const before = namesFor();
    for (const invalid of ['0', '-1', '01', '4294967296', '1 1', '']) {
      fs.writeFileSync(map, weighted.replace('99\n', invalid + '\n'));
      assert.equal(publish().status, 1);
      assert.deepEqual(namesFor(), before);
    }
    fs.writeFileSync(map, text);
    assert.equal(library.readUInt16LE(16), 3);
    assert.equal(library.readUInt16LE(18), machine);
    // The existing immediate and the duplicate MOV hit. Different REX
    // and ModRM encodings require separate objects.
    const registersLibrary = cached(registerMap, target, 2, 6);
    assert.deepEqual(cached(registerMap, target, 8, 0), registersLibrary);
    // Function maps keep unsupported instructions in Blink. The access
    // region has two translated runs separated by the faulting sequence.
    const header = digest(guest) + '\nfunctions-v1\n';
    const functionMap = header + [
      [prefix, ret, 10], [ret, ret + 1], [pair, pair + 8],
      [second, second + 8], [registers, next],
    ].map(row => row.join(' ') + '\n').join('');
    // The final b8 lacks its immediate. Do not resume at any byte
    // inside an undecodable suffix. Split at the attention bound.
    const tail = Buffer.from(guest);
    tail.write('89c0'.repeat(33) + 'b889c0', pos, 'hex');
    const testGuest = path.join(dir, 'bounded');
    // A single giant function must not prevent translating its neighbors.
    const huge = Buffer.from(guest);
    huge.write('89c0'.repeat(4099), pos, 'hex');
    fs.writeFileSync(testGuest, huge);
    const giant = digest(huge) + '\nfunctions-v1\n' + prefix + ' ' + (prefix + 2) + ' 3\n' +
      (prefix + 2) + ' ' + (prefix + 8196) + ' 2\n' + (prefix + 8196) + ' ' + (prefix + 8198) + '\n';
    const bounded = build(giant, target, testGuest);
    assert.equal(bounded.status, 0, bounded.stderr);
    assert.match(bounded.stderr, /eligible=2 skipped=1 partial=0 entries=2 instructions=2 /);
    assert.match(bounded.stderr, /oversized=1/);
    assert.equal(run(LIFT_TOOL, [testGuest, map, target, out, '--verify']).status, 0);
    const sparse = fs.readFileSync(out);
    assert.equal(sparse.readUInt32LE(sparse.indexOf('LFT1') + 16), 2);
    fs.unlinkSync(out);
    const onlyGiant = digest(huge) + '\nfunctions-v1\n' + prefix + ' ' + (prefix + 8194) + '\n';
    const empty = build(onlyGiant, target, testGuest);
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /oversized=1/);
    assert.ok(!fs.existsSync(out));
    fs.writeFileSync(testGuest, tail);
    const tailMap = digest(tail) + '\nfunctions-v1\n' + prefix + ' ' + (prefix + 69) + '\n';
    const split = build(tailMap, target, testGuest);
    assert.equal(split.status, 0, split.stderr);
    assert.match(split.stderr, /entries=2 instructions=33 unsupported=0 undecoded_tails=1/);
    fs.unlinkSync(out);
    fs.writeFileSync(map, functionMap);
    const decodeLimit = run(LIFT_TOOL, [LIFT_GUEST, map, target, out, '--memory-mib', '64']);
    assert.equal(decodeLimit.status, 1, decodeLimit.stderr);
    assert.match(decodeLimit.stderr, /memory budget exceeded stage=decode/);
    assert.ok(!fs.existsSync(out));
    const fnResult = build(functionMap, target);
    assert.equal(fnResult.status, 0, fnResult.stderr);
    assert.match(fnResult.stderr, /functions=5 eligible=4 skipped=1/);
    assert.match(fnResult.stderr, /entries=5 instructions=14/);
    const fnLibrary = fs.readFileSync(out);
    fs.unlinkSync(out);
    assert.deepEqual(cached(functionMap, target, 1, 3), fnLibrary);
    const fnDescriptor = fnLibrary.indexOf(Buffer.from('LFT1'));
    assert.ok(fnDescriptor > 0);
    assert.equal(fnLibrary.readUInt32LE(fnDescriptor + 16), 4);
    const firstRange = fnLibrary.indexOf(rangeBytes(prefix, ret));
    assert.ok(firstRange > 0, 'cover the entire first function including fallback');
    const cut = Buffer.from(fnLibrary);
    cut.writeBigUInt64LE(BigInt(access), firstRange + 8);
    fs.writeFileSync(out, cut);
    assert.equal(run(LIFT_TOOL, [LIFT_GUEST, map, target, out, '--verify']).status, 1);
    fs.unlinkSync(out);
    const groupMap = header + registers + ' ' + next + '\n';
    const groupLibrary = cached(groupMap, target, 1, 0);
    const movedMap = digest(changed) + functionMap.slice(64);
    const moved = cached(movedMap, target, 4, 0, other);
    assert.equal(build(movedMap, target, other).status, 0);
    assert.deepEqual(fs.readFileSync(out), moved);
    fs.unlinkSync(out);
    for (const bad of [header + ret + ' ' + (ret + 1) + '\n',
      functionMap + prefix + ' ' + access + '\n', header + '1 999\n']) {
      assert.equal(build(bad, target).status, 1);
      assert.ok(!fs.existsSync(out));
    }
    const part = path.join(dir, 'units-' + target);
    fs.mkdirSync(part, { mode: 0o700 });
    fs.writeFileSync(map, functionMap);
    const partialArgs = [LIFT_GUEST, map, target, part, '--cache', part, '--batch', '1'];
    const start = run(LIFT_TOOL, [...partialArgs, '--max-new', '1']);
    assert.equal(start.status, 0, start.stderr);
    assert.match(start.stderr, /hits=0 built=1 pending=3/);
    const firstUnit = fs.readdirSync(part).find(n => n.endsWith('-00001.so'));
    assert.ok(firstUnit);
    const checkpoint = fs.readFileSync(path.join(part, firstUnit));
    assert.ok(checkpoint.includes(rangeBytes(prefix, ret)));
    assert.ok(!checkpoint.includes(rangeBytes(pair, pair + 8)));
    const verifyPart = (...args) => run(LIFT_TOOL,
      [LIFT_GUEST, map, target, path.join(part, firstUnit), ...args]).status;
    assert.equal(verifyPart('--verify'), 1);
    assert.equal(verifyPart('--verify-prefix', '1'), 0);
    assert.equal(verifyPart('--verify-prefix', '2'), 1);
    assert.equal(verifyPart('--verify-prefix', '5'), 1);
    const finish = run(LIFT_TOOL, partialArgs);
    assert.equal(finish.status, 0, finish.stderr);
    assert.match(finish.stderr, /hits=2 built=2 pending=0/);
    assert.deepEqual(fs.readFileSync(path.join(part, firstUnit)), checkpoint);
    assert.deepEqual(fs.readFileSync(path.join(part, firstUnit.replace('00001.so', '00004.so'))), fnLibrary);
    // Select by heat before sorting the published ranges by address.
    const hotPart = path.join(dir, 'hotPart-' + target);
    fs.mkdirSync(hotPart, { mode: 0o700 });
    fs.writeFileSync(map, functionMap.trimEnd() + ' 20\n');
    const hotPartArgs = [LIFT_GUEST, map, target, hotPart, '--cache', hotPart, '--batch', '2'];
    const firstHotPair = run(LIFT_TOOL, [...hotPartArgs, '--max-new', '2']);
    assert.equal(firstHotPair.status, 0, firstHotPair.stderr);
    assert.match(firstHotPair.stderr, /built=2 pending=2/);
    const hotPartFile = path.join(hotPart, fs.readdirSync(hotPart).find(n => n.endsWith('-00002.so')));
    const hotPartBytes = fs.readFileSync(hotPartFile);
    assert.ok(hotPartBytes.includes(rangeBytes(registers, next)));
    assert.ok(hotPartBytes.includes(rangeBytes(prefix, ret)));
    assert.ok(!hotPartBytes.includes(rangeBytes(pair, pair + 8)));
    const checkHot = run(LIFT_TOOL, [LIFT_GUEST, map, target, hotPartFile, '--verify-prefix', '2']);
    assert.equal(checkHot.status, 0, checkHot.stderr);
    const resumeHot = run(LIFT_TOOL, hotPartArgs);
    assert.equal(resumeHot.status, 0, resumeHot.stderr);
    assert.deepEqual(fs.readFileSync(hotPartFile), hotPartBytes);
    const completeHot = hotPartFile.replace('00002.so', '00004.so');
    assert.equal(run(LIFT_TOOL, [LIFT_GUEST, map, target, completeHot, '--verify']).status, 0);
    fs.writeFileSync(map, functionMap);
    // Two identical templates at different PCs must get distinct guest addresses.
    const relative = Buffer.from(guest);
    const relGuest = path.join(dir, 'relative');
    for (const pc of [pair, second]) {
      const offset = pos + pc - prefix;
      relative.write('488d050000000090', offset, 'hex');
      relative.writeInt32LE(pc === pair ? 2147483647 : -2147483648, offset + 3);
    }
    // Combine both results with XOR so the high bits of a negative
    // second address cannot hide a wrong first address.
    const combine = pos + second - prefix + 12;
    assert.equal(relative.subarray(combine, combine + 3).toString('hex'), '4809c8');
    relative[combine + 1] = 0x31;
    fs.writeFileSync(relGuest, relative);
    const relMap = digest(relative) + '\nfunctions-v1\n' +
      [pair, second].map(pc => pc + ' ' + (pc + 7) + '\n').join('');
    const relLibrary = cached(relMap, target, 1, 1, relGuest);
    assert.deepEqual(cached(relMap, target, 2, 0, relGuest), relLibrary);
    const freshRel = build(relMap, target, relGuest);
    assert.equal(freshRel.status, 0, freshRel.stderr);
    assert.deepEqual(fs.readFileSync(out), relLibrary);
    fs.unlinkSync(out);
    const slot = Buffer.alloc(8);
    slot.writeBigInt64LE(BigInt(second + 7 - 2147483648));
    const slotOffset = relLibrary.indexOf(slot);
    assert.ok(slotOffset > 0);
    const badAddress = Buffer.from(relLibrary);
    badAddress[slotOffset + 7] ^= 1;
    fs.writeFileSync(out, badAddress);
    assert.equal(run(LIFT_TOOL, [relGuest, map, target, out, '--verify']).status, 1);
    fs.unlinkSync(out);
    const sectionBase = Number(relLibrary.readBigUInt64LE(40));
    const symtab = Array.from({ length: relLibrary.readUInt16LE(60) }, (_, i) => sectionBase + 64 * i)
      .find(i => relLibrary.readUInt32LE(i + 4) === 2);
    assert.ok(symtab);
    const symBase = Number(relLibrary.readBigUInt64LE(symtab + 24));
    const strSection = sectionBase + relLibrary.readUInt32LE(symtab + 40) * 64;
    const strBase = Number(relLibrary.readBigUInt64LE(strSection + 24));
    const valueSymbol = Array.from({ length: Number(relLibrary.readBigUInt64LE(symtab + 32)) / 24 },
      (_, i) => symBase + 24 * i).find(i => {
      const off = strBase + relLibrary.readUInt32LE(i);
      return relLibrary.toString('ascii', off, off + 6) === 'value_';
    });
    assert.ok(valueSymbol);
    const wrongWidth = Buffer.from(relLibrary);
    wrongWidth.writeBigUInt64LE(4n, valueSymbol + 16);
    fs.writeFileSync(out, wrongWidth);
    assert.equal(run(LIFT_TOOL, [relGuest, map, target, out, '--verify']).status, 1);
    fs.unlinkSync(out);
    const extraSlot = Buffer.from(relLibrary);
    const symEnd = symBase + Number(relLibrary.readBigUInt64LE(symtab + 32));
    const dynamicName = extraSlot.indexOf(Buffer.from('_DYNAMIC\0'), strBase);
    assert.ok(dynamicName >= strBase);
    let extraSymbol;
    for (let i = symBase; i < symEnd; i += 24) {
      if (extraSlot.readUInt32LE(i) === dynamicName - strBase) extraSymbol = i;
    }
    assert.ok(extraSymbol);
    extraSlot.write('value_99', dynamicName, 'ascii');
    relLibrary.copy(extraSlot, extraSymbol + 4, valueSymbol + 4, valueSymbol + 24);
    fs.writeFileSync(out, extraSlot);
    const extraCheck = run(LIFT_TOOL, [relGuest, map, target, out, '--verify']);
    assert.equal(extraCheck.status, 1);
    assert.match(extraCheck.stderr, /unexpected instance binding/);
    fs.unlinkSync(out);
    // Replace the first result copy with mov %r9d,%ecx. REX.B must
    // leave RIP-relative addressing intact for both destinations.
    const narrow = Buffer.from(relative);
    narrow.write('458d0dffffff7f4489c9', pos + pair - prefix, 'hex');
    narrow.write('418d05', pos + second - prefix, 'hex');
    const narrowMap = digest(narrow) + relMap.slice(64);
    fs.writeFileSync(relGuest, narrow);
    const narrowLibrary = cached(narrowMap, target, 0, 2, relGuest);
    // From zero, compute r9=-128, eax=0x80000001 and r9=-2147483776.
    // Add the wide and zero-extended narrow results so both offsets matter.
    const offsets = Buffer.from(guest);
    const startOffset = pos + pair - prefix;
    const bytes = '4531c94d8d497f418d81ffffff7f4d8d89ffffff7f4c01c8c3';
    assert.ok(startOffset + bytes.length / 2 <= combine + 4);
    offsets.write(bytes, startOffset, 'hex');
    const offsetRows = '\nfunctions-v1\n' + (pair + 3) + ' ' + (pair + 7) + '\n' +
      (pair + 7) + ' ' + (pair + 14) + '\n' + (pair + 14) + ' ' + (pair + 21) + '\n';
    const offsetGuest = path.join(dir, 'offsets');
    fs.writeFileSync(offsetGuest, offsets);
    cached(digest(offsets) + offsetRows, target, 0, 3, offsetGuest);
    offsets.writeInt8(-128, startOffset + 6);
    offsets.writeInt32LE(-2147483648 + 129, startOffset + 10);
    offsets.writeInt32LE(-2147483648, startOffset + 17);
    fs.writeFileSync(offsetGuest, offsets);
    const offsetMap = digest(offsets) + offsetRows;
    const offsetLibrary = cached(offsetMap, target, 3, 0, offsetGuest);
    const freshOffsets = build(offsetMap, target, offsetGuest);
    assert.equal(freshOffsets.status, 0, freshOffsets.stderr);
    assert.deepEqual(fs.readFileSync(out), offsetLibrary);
    fs.unlinkSync(out);
    const immediate = Buffer.from(guest);
    const immStart = pos + pair - prefix;
    // mov r9d, imm32 followed by movabs rax, imm64 and xor rax, r9.
    immediate.write('41b90000000048b800000000000000004c31c8c3', immStart, 'hex');
    const immGuest = path.join(dir, 'immediate');
    const immRows = '\nfunctions-v1\n' + pair + ' ' + (pair + 6) + '\n' +
      (pair + 6) + ' ' + (pair + 16) + '\n';
    fs.writeFileSync(immGuest, immediate);
    cached(digest(immediate) + immRows, target, 0, 2, immGuest);
    const newDest = Buffer.from(immediate);
    newDest[immStart + 1] = 0xba; // r10d instead of r9d
    fs.writeFileSync(immGuest, newDest);
    cached(digest(newDest) + immRows, target, 1, 1, immGuest);
    immediate.writeUInt32LE(0x80000001, immStart + 2);
    immediate.writeBigUInt64LE(0xfedcba9876543210n, immStart + 8);
    fs.writeFileSync(immGuest, immediate);
    const immMap = digest(immediate) + immRows;
    const immLibrary = cached(immMap, target, 2, 0, immGuest);
    const immFresh = build(immMap, target, immGuest);
    assert.equal(immFresh.status, 0, immFresh.stderr);
    assert.deepEqual(fs.readFileSync(out), immLibrary);
    fs.unlinkSync(out);
    if (process.env.LIFT_EXPORT) {
      const d = path.join(process.env.LIFT_EXPORT, target);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'offsets'), offsets, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'offsets.map'), offsetMap);
      fs.writeFileSync(path.join(d, 'offsets.so'), offsetLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'immediate'), immediate, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'immediate.map'), immMap);
      fs.writeFileSync(path.join(d, 'immediate.so'), immLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'narrow'), narrow, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'narrow.map'), narrowMap);
      fs.writeFileSync(path.join(d, 'narrow.so'), narrowLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'relative'), relative, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'relative.map'), relMap);
      fs.writeFileSync(path.join(d, 'relative.so'), relLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'group.map'), groupMap);
      fs.writeFileSync(path.join(d, 'group.so'), groupLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'functions.map'), functionMap);
      fs.writeFileSync(path.join(d, 'functions.so'), fnLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'checkpoint.so'), checkpoint, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'registers.map'), registerMap);
      fs.writeFileSync(path.join(d, 'registers.so'), registersLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'pair.map'), pairMap);
      fs.writeFileSync(path.join(d, 'pair.so'), pairLibrary, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'rebound'), changed, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'rebound.map'), otherMap);
      fs.writeFileSync(path.join(d, 'rebound.so'), warm, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'weighted.map'), weighted);
      fs.writeFileSync(path.join(d, 'hot.so'), hot, { mode: 0o600 });
      fs.copyFileSync(path.join(snapshots, firstWeighted.replace('00001.so', '00002.so')), path.join(d, 'weighted.so'));
      fs.writeFileSync(path.join(d, 'partial.so'), firstBytes, { mode: 0o600 });
      fs.copyFileSync(path.join(snapshots, complete), path.join(d, 'library.so'));
      fs.writeFileSync(path.join(d, 'guest'), guest, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'map'), text);
      fs.copyFileSync(path.join(path.dirname(LIFT_TOOL), 'translator.manifest'), path.join(d, 'translator.manifest'));
    }
  }
});

test('generated blocks run around the protected increment', t => {
  if (!LIFT_BUNDLE) return t.skip('set LIFT_BUNDLE to run generated code');
  assert.ok(BLINK_BUILT);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.resolve(LIFT_BUNDLE, name);
  const hashes = ['guest', 'map', 'translator.manifest'].map(name => digest(fs.readFileSync(file(name))));
  const [hash, ...pcs] = fs.readFileSync(file('map'), 'utf8').trim().split(/\s+/);
  assert.equal(hashes[0], hash);
  const [prefix, access, resume, ret] = pcs.map(n => Number(n).toString(16));
  const log = path.join(dir, 'blink.log');
  for (const arg of ['prefix', 'access']) {
    const output = 'faults=1 word=1 result=42\n';
    if (process.platform === 'linux' && process.arch === 'x64') {
      const r = run(file('guest'), [arg]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, output);
    }
    for (const mode of [['-m'], ['-m', '-j']]) {
      fs.writeFileSync(log, '');
      const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('guest'), arg], {
        BLINK_LIFT: file('library.so'), BLINK_LIFT_EXPECTED: hashes.join(':'),
        BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, output);
      const lines = fs.readFileSync(log, 'utf8');
      assert.ok(lines.includes('lift: using ' + file('library.so')), lines);
      const want = ['lift-trace: ' + resume + ' ' + ret];
      if (arg === 'prefix') want.unshift('lift-trace: ' + prefix + ' ' + access);
      assert.deepEqual(lines.match(/lift-trace: .*/g), want);
    }
  }
  const registerMap = fs.readFileSync(file('registers.map'), 'utf8');
  const registerTrace = registerMap.trim().split('\n').slice(1).map(row =>
    'lift-trace: ' + row.split(' ').map(n => Number(n).toString(16)).join(' '));
  assert.equal(registerTrace.length, 8);
  for (const mode of [['-m'], ['-m', '-j']]) {
    fs.writeFileSync(log, '');
    const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('guest'), 'registers'], {
      BLINK_LIFT: file('registers.so'),
      BLINK_LIFT_EXPECTED: [hash, digest(registerMap), hashes[2]].join(':'),
      BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'registers ok\n');
    assert.deepEqual(fs.readFileSync(log, 'utf8').match(/lift-trace: .*/g), registerTrace);
  }
  for (const name of ['relative', 'narrow', 'immediate', 'offsets']) {
    const relMap = fs.readFileSync(file(name + '.map'), 'utf8');
    const [relHash, , ...relRows] = relMap.trim().split('\n');
    assert.equal(relHash, digest(fs.readFileSync(file(name))));
    const relTrace = relRows.map(row => 'lift-trace: ' + row.split(' ').map(n => Number(n).toString(16)).join(' '));
    const low = Number(relRows[1].split(' ')[1]) - 2147483648;
    const high = Number(relRows[0].split(' ')[1]) + 2147483647;
    const result = name === 'offsets' ? 0xffffffffffffff81n : name === 'immediate' ? 0xfedcba98f6543211n :
      (BigInt(high) << 32n) ^ BigInt.asUintN(name === 'relative' ? 64 : 32, BigInt(low));
    const relOutput = 'pair=' + result.toString(16).padStart(16, '0') + '\n';
    if (process.platform === 'linux' && process.arch === 'x64') {
      const native = run(file(name), ['bindings']);
      assert.equal(native.status, 0, native.stderr);
      assert.equal(native.stdout, relOutput);
    }
    for (const flags of [['-m'], ['-m', '-j']]) {
      fs.writeFileSync(log, '');
      const r = run(path.resolve(BLINK_BUILT, 'blink'), [...flags, file(name), 'bindings'], {
        BLINK_LIFT: file(name + '.so'), BLINK_LIFT_EXPECTED: [relHash, digest(relMap), hashes[2]].join(':'),
        BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, relOutput);
      assert.deepEqual(fs.readFileSync(log, 'utf8').match(/lift-trace: .*/g), relTrace);
    }
  }
  const pairMap = fs.readFileSync(file('pair.map'), 'utf8');
  const pairIdentity = [hashes[0], digest(pairMap), hashes[2]];
  const pairTrace = pairMap.trim().split('\n').slice(1).map(line =>
    'lift-trace: ' + line.split(' ').map(n => Number(n).toString(16)).join(' '));
  const pairOutput = 'pair=ffffff800000007e\n';
  if (process.platform === 'linux' && process.arch === 'x64') {
    const r = run(file('guest'), ['bindings']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, pairOutput);
  }
  for (const mode of [['-m'], ['-m', '-j']]) {
    fs.writeFileSync(log, '');
    const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('guest'), 'bindings'], {
      BLINK_LIFT: file('pair.so'), BLINK_LIFT_EXPECTED: pairIdentity.join(':'),
      BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, pairOutput);
    assert.deepEqual(fs.readFileSync(log, 'utf8').match(/lift-trace: .*/g), pairTrace);
  }
  const fnMap = fs.readFileSync(file('functions.map'), 'utf8');
  const regions = fnMap.trim().split('\n').slice(2).map(row =>
    row.split(' ').slice(0, 2).map(n => Number(n).toString(16)).join(' '));
  const handoff = [prefix + ' ' + access, resume + ' ' + ret];
  for (const [library, arg, expected, trace] of [
    ['checkpoint.so', 'prefix', 'faults=1 word=1 result=42\n', handoff],
    ['functions.so', 'prefix', 'faults=1 word=1 result=42\n', handoff],
    ['functions.so', 'bindings', pairOutput, regions.slice(2, 4)],
    ['group.so', 'registers', 'registers ok\n', regions.slice(4)],
    ['functions.so', 'registers', 'registers ok\n', regions.slice(4)],
  ]) {
    const sourceMap = library === 'group.so' ? fs.readFileSync(file('group.map')) : fnMap;
    for (const mode of [['-m'], ['-m', '-j']]) {
      fs.writeFileSync(log, '');
      const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('guest'), arg], {
        BLINK_LIFT: file(library), BLINK_LIFT_EXPECTED: [hash, digest(sourceMap), hashes[2]].join(':'),
        BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, expected);
      assert.deepEqual(fs.readFileSync(log, 'utf8').match(/lift-trace: .*/g),
        trace.map(pc => 'lift-trace: ' + pc));
    }
  }
  const rebound = ['rebound', 'rebound.map', 'translator.manifest'].map(name => digest(fs.readFileSync(file(name))));
  const expectedResult = 'faults=1 word=1 result=879\n';
  if (process.platform === 'linux' && process.arch === 'x64') {
    const r = run(file('rebound'), ['prefix']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, expectedResult);
  }
  for (const mode of [['-m'], ['-m', '-j']]) {
    fs.writeFileSync(log, '');
    const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('rebound'), 'prefix'], {
      BLINK_LIFT: file('rebound.so'), BLINK_LIFT_EXPECTED: rebound.join(':'),
      BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, expectedResult);
    assert.deepEqual(fs.readFileSync(log, 'utf8').match(/lift-trace: .*/g),
      ['lift-trace: ' + prefix + ' ' + access, 'lift-trace: ' + resume + ' ' + ret]);
  }
  const weightedHashes = [hashes[0], digest(fs.readFileSync(file('weighted.map'))), hashes[2]];
  const intro = 'lift-trace: ' + prefix + ' ' + access;
  const continuation = 'lift-trace: ' + resume + ' ' + ret;
  for (const [name, expected, trace] of [
    ['partial.so', hashes, [intro]],
    ['hot.so', weightedHashes, [continuation]],
    ['weighted.so', weightedHashes, [intro, continuation]],
  ]) {
    for (const mode of [['-m'], ['-m', '-j']]) {
      fs.writeFileSync(log, '');
      const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('guest'), 'prefix'], {
        BLINK_LIFT: file(name), BLINK_LIFT_EXPECTED: expected.join(':'),
        BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, 'faults=1 word=1 result=42\n');
      const lines = fs.readFileSync(log, 'utf8');
      assert.ok(lines.includes('lift: using ' + file(name)), lines);
      assert.deepEqual(lines.match(/lift-trace: .*/g), trace);
    }
  }
  const changed = path.join(dir, 'changed');
  fs.copyFileSync(file('guest'), changed);
  fs.appendFileSync(changed, Buffer.from([1]));
  for (const [i, name] of ['guest', 'map', 'translator'].entries()) {
    const expected = [...hashes];
    if (i) expected[i] = '00'.repeat(32);
    fs.writeFileSync(log, '');
    const r = run(path.resolve(BLINK_BUILT, 'blink'), ['-m', i ? file('guest') : changed, 'prefix'], {
      BLINK_LIFT: file('library.so'), BLINK_LIFT_EXPECTED: expected.join(':'),
      BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'faults=1 word=1 result=42\n');
    const lines = fs.readFileSync(log, 'utf8');
    assert.ok(lines.includes('lift: not used: ' + name + ' identity mismatch'), lines);
    assert.doesNotMatch(lines, /lift-trace:|lift: using/);
  }
});
