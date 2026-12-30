'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { makeMap } = require('../tools/lift/map.cjs');
const sha = b => createHash('sha256').update(b).digest('hex');
const base = 0x30000000;
const guest = Buffer.alloc(512);
guest.write('7f454c46020101', 'hex');
guest.writeUInt16LE(2, 16);
guest.writeUInt16LE(62, 18);
guest.writeUInt32LE(1, 20);
guest.writeBigUInt64LE(64n, 32);
guest.writeUInt16LE(64, 52);
guest.writeUInt16LE(56, 54);
guest.writeUInt16LE(3, 56);
function segment(i, type, flags, off, va, size) {
  const at = 64 + 56 * i;
  guest.writeUInt32LE(type, at);
  guest.writeUInt32LE(flags, at + 4);
  for (const [field, value] of [[8, off], [16, va], [32, size], [40, size]])
    guest.writeBigUInt64LE(BigInt(value), at + field);
}
segment(0, 1, 4, 0, 0x1000, 384);
segment(1, 4, 4, 256, 0x1100, 20);
segment(2, 1, 5, 384, base, 19);
guest.write('040000000400000003000000474e550012345678', 256, 'hex');
const digest = sha(guest);
const candidates = 'rt 30000000 5\nrt 30000006 4\nrt 30000010 3\n';
function seen(...pcs) {
  const b = Buffer.alloc(59);
  b.write('4c534e3101000000', 'hex');
  b.writeBigUInt64LE(BigInt(base), 8);
  b.writeBigUInt64LE(BigInt(base + 19), 16);
  b.write('0412345678', 24, 'hex');
  for (const n of pcs) b[56 + (n >> 3)] |= 1 << (n & 7);
  return b;
}
test('map weights count distinct reached PCs across processes above the old ceiling', () => {
  const a = seen(0, 4, 18), b = seen(0, 17);
  const want = digest + '\nfunctions-v1\n' + base + ' ' + (base + 5) + ' 2\n' +
    (base + 16) + ' ' + (base + 19) + ' 2\n';
  for (const records of [[a, b], [b, a, b]])
    assert.equal(makeMap(guest, digest, candidates, records), want);
});
test('a recording must match the ELF, finish completely and cover only known code', () => {
  const r = seen(4);
  for (const i of [0, 4, 8, 16, 24, 25, 55, 58]) {
    const bad = Buffer.from(r);
    bad[i] ^= 128;
    assert.throws(() => makeMap(guest, digest, candidates, [r, bad]));
  }
  for (const records of [[], [seen()], [r.subarray(0, 58)], [seen(5)], [seen(12), r]])
    assert.throws(() => makeMap(guest, digest, candidates, records));
});
test('reject invalid candidate ranges even when they were never reached', () => {
  for (const row of ['rt 30000001 2', 'rt 30000013 1', 'rt 30000012 2', 'rt 30000012 0',
    'rt 30000012 2x', 'rt 30000012 9007199254740993', 'text', 'rt 1000 1'])
    assert.throws(() => makeMap(guest, digest, candidates + row + '\n', [seen(0)]));
});
test('validate the trusted digest and ELF before reading any PCs', () => {
  assert.throws(() => makeMap(guest, '0'.repeat(64), candidates, [seen(0)]));
  for (const i of [0, 4, 5, 16, 18, 32, 54, 56, 120 + 16, 176 + 4, 176 + 32, 256, 272]) {
    const bad = Buffer.from(guest);
    bad[i] ^= 2;
    assert.throws(() => makeMap(bad, sha(bad), candidates, [seen(0)]), 'offset ' + i);
  }
});
test('an empty load cannot claim file bytes', () => {
  const b = Buffer.from(guest);
  b.writeUInt16LE(4, 56);
  b.writeUInt32LE(1, 232);
  // Move the note to make room for the additional program header.
  guest.copy(b, 300, 256, 276);
  b.fill(0, 236, 288);
  b.writeBigUInt64LE(300n, 120 + 8);
  b.writeBigUInt64LE(0x112cn, 120 + 16);
  assert.match(makeMap(b, sha(b), candidates, [seen(0)]), /functions-v1/);
  b.writeBigUInt64LE(1n, 232 + 32);
  assert.throws(() => makeMap(b, sha(b), candidates, [seen(0)]), /invalid load/);
});
