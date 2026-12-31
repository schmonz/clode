'use strict';
// Build the functions-v1 input for register-only translations from complete
// Blink LSN1 recordings. A bit means reached at least once, regardless of
// loop count or how many processes visited it.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const MiB = 1024 * 1024;
function requireMap(ok, why) {
  if (!ok) throw new Error(why);
}
function image(b) {
  requireMap(b.length >= 64 && b.length <= 1024 * MiB &&
    b.toString('hex', 0, 7) === '7f454c46020101' &&
    b.readUInt16LE(16) === 2 && b.readUInt16LE(18) === 62 &&
    b.readUInt32LE(20) === 1 && b.readUInt16LE(52) === 64 &&
    b.readUInt16LE(54) === 56, 'expected an x86-64 ELF executable');
  const ph = Number(b.readBigUInt64LE(32)), count = b.readUInt16LE(56);
  requireMap(count && count <= 1024 && ph >= 64 && ph + count * 56 <= b.length, 'invalid program headers');
  const loads = [], notes = [], images = [];
  for (let i = 0; i < count; ++i) {
    const at = ph + i * 56;
    const type = b.readUInt32LE(at);
    const u64 = field => Number(b.readBigUInt64LE(at + field));
    const off = u64(8), va = u64(16), size = u64(32), mem = u64(40);
    requireMap(off + size <= b.length, 'segment outside guest');
    if (type === 1) {
      requireMap(size <= mem && Number.isSafeInteger(va + mem), 'invalid load');
      if (!mem) continue;
      loads.push({ off, va, size, end: va + mem, flags: b.readUInt32LE(at + 4) & 7 });
    } else if (type === 0x6fb00002) images.push({ off, va, size });
    else if (type === 4) notes.push({ off, va, size });
  }
  loads.sort((a, b) => a.va - b.va);
  for (let i = 1; i < loads.length; ++i)
    requireMap(loads[i].va >= loads[i - 1].end, 'overlapping loads');
  const code = loads.filter(p => p.flags & 1);
  requireMap(code.length && code.every(p => p.flags === 5 && p.va && p.end <= 0xffffffff),
    'need read-only executable segments within map bounds');
  let id;
  const padded = n => Math.ceil(n / 4) * 4;
  for (const p of notes) {
    const end = p.off + p.size;
    for (let at = p.off; at < end;) {
      requireMap(at + 12 <= end, 'short ELF note');
      const namesz = b.readUInt32LE(at), size = b.readUInt32LE(at + 4);
      const name = at + 12, data = name + padded(namesz);
      const next = data + padded(size);
      requireMap(next <= end, 'truncated ELF note');
      if (b.readUInt32LE(at + 8) === 3 && namesz === 4 && b.readUInt32LE(name) === 0x00554e47) {
        requireMap(!id && size && size <= 31 && loads.some(l => (l.flags & 4) &&
          p.off >= l.off && end <= l.off + l.size && l.va + (p.off - l.off) === p.va),
        'invalid mapped GNU build ID');
        id = b.subarray(data, data + size);
      }
      at = next;
    }
  }
  requireMap(id, 'missing build ID');
  return { code, images, lo: code[0].va, hi: code.at(-1).end, id };
}

function verifiedImage(guest, expected) {
  const digest = createHash('sha256').update(guest).digest('hex');
  requireMap(digest === expected, 'guest digest mismatch');
  return { ...image(guest), digest };
}

function* rangesOf(code, candidates) {
  const lo = code[0].va;
  requireMap(candidates.length <= 32 * MiB && candidates.endsWith('\n'), 'invalid candidate list');
  let last = lo, segment = 0;
  for (const line of candidates.slice(0, -1).split('\n')) {
    const m = /^(rt|aot|stub|re) ([1-9a-f][0-9a-f]{0,7}) ([1-9][0-9]{0,9})$/.exec(line);
    requireMap(m, 'invalid candidate');
    const pc = parseInt(m[2], 16), end = pc + Number(m[3]);
    while (segment < code.length && code[segment].end <= pc) ++segment;
    const p = code[segment];
    requireMap(pc >= last && p && p.va <= pc && end <= p.va + p.size, 'invalid candidate range');
    last = end;
    yield { kind: m[1], pc, end, offset: p.off + pc - p.va };
  }
}

function makeMap(guest, expected, candidates, recordings) {
  const { code, lo, hi, id, digest } = verifiedImage(guest, expected);
  const length = Math.ceil((hi - lo) / 8);
  const header = Buffer.alloc(56);
  header.write('4c534e3101000000', 'hex');
  header.writeBigUInt64LE(BigInt(lo), 8);
  header.writeBigUInt64LE(BigInt(hi), 16);
  header[24] = id.length;
  id.copy(header, 25);
  let bits;
  for (const record of recordings) {
    requireMap(record.length === length + 56 && record.subarray(0, 56).equals(header),
      'incomplete or mismatched LSN1 recording');
    if (!bits) bits = Buffer.from(record.subarray(56));
    else for (let i = 0; i < length; ++i) bits[i] |= record[56 + i];
  }
  requireMap(bits, 'no recordings');
  const rows = [];
  for (const { pc, end } of rangesOf(code, candidates)) {
    let weight = 0;
    for (let i = pc - lo; i < end - lo;) {
      const index = i >>> 3;
      const n = Math.min(8 - (i & 7), end - lo - i);
      const mask = ((1 << n) - 1) << (i & 7);
      let hits = bits[index] & mask;
      while (hits) { ++weight; hits &= hits - 1; }
      bits[index] &= ~mask;
      i += n;
    }
    if (weight) rows.push(pc + ' ' + end + ' ' + weight);
    requireMap(rows.length <= 65536, 'too many reached functions');
  }
  requireMap(!bits.some(Boolean), 'uncovered recorded PC or nonzero padding');
  requireMap(rows.length, 'no reached functions');
  return digest + '\nfunctions-v1\n' + rows.join('\n') + '\n';
}

module.exports = { makeMap, verifiedImage, rangesOf };
if (require.main === module) {
  try {
    const [guest, digest, candidates, ...names] = process.argv.slice(2);
    requireMap(names.length, 'usage: node map.cjs GUEST SHA256 CANDIDATES RECORDING...');
    function read(file, max) {
      const stat = fs.statSync(file);
      requireMap(stat.isFile() && stat.size <= max, 'invalid input size or type');
      return fs.readFileSync(file);
    }
    function* recordings() {
      for (const file of names) yield read(file, 512 * MiB + 56);
    }
    process.stdout.write(makeMap(read(guest, 1024 * MiB), digest,
      read(candidates, 32 * MiB).toString('utf8'), recordings()));
  } catch (error) {
    console.error('lift-map: ' + error.message);
    process.exitCode = 1;
  }
}
