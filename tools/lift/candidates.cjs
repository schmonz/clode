'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { verifiedImage } = require('./map.cjs');
const MiB = 1024 * 1024;

function runtime(guest, code, helper) {
  const size = code.reduce((sum, p) => sum + p.size, 0);
  if (!size || size > 256 * MiB) throw new Error('invalid runtime size');
  const input = Buffer.alloc(4 + 8 * code.length + size);
  input.writeUInt32LE(code.length);
  let pos = 4;
  for (const p of code) {
    input.writeUInt32LE(p.va, pos);
    input.writeUInt32LE(p.size, pos + 4);
    guest.copy(input, pos + 8, p.off, p.off + p.size);
    pos += 8 + p.size;
  }
  const r = spawnSync(helper, [], { input, maxBuffer: 32 * MiB });
  if (r.error) throw r.error;
  if (r.status !== 0 || !r.stdout.length) throw new Error('runtime scan failed');
  return r.stdout.toString('utf8');
}

// The v6 layout is the one measured in the step 6 study. Only accept a
// header tied to the last RX segment by both file offset and address.
function aot(guest, images, rx) {
  function check(ok) {
    if (!ok) throw new Error('unsupported or invalid AOT image');
  }
  check(images.length === 1);
  const p = images[0];
  const area = guest.subarray(p.off, p.off + p.size);
  const start = area.indexOf('BUNAOT01');
  check(start >= 0 && start + 384 <= area.length);
  const b = area.subarray(start);
  const u64 = at => Number(b.readBigUInt64LE(at));
  const u32 = at => b.readUInt32LE(at);
  const [size, offset, length, address, exe] = [32, 40, 48, 56, 64].map(u64);
  check(u32(72) === 6 && size <= b.length && offset >= 384 &&
    offset + length <= size && exe > 0 && exe <= length &&
    address === p.va + start && address + offset === rx.va &&
    p.off + start + offset === rx.off && exe === rx.size);

  const sections = [];
  function section(index, stride) {
    const off = u32(112 + index * 8), len = u32(116 + index * 8);
    if (!len) return [0, 0];
    check(off >= 384 && off + len <= offset && !(len % stride) &&
      len / stride <= 1000000 &&
      sections.every(([a, z]) => off >= z || off + len <= a));
    sections.push([off, off + len]);
    return [off, off + len];
  }
  const [words, limit] = section(1, 4);
  const [copies, copyEnd] = section(10, 4);
  const [regexps, reEnd] = section(18, 32);
  const [stubs, stubEnd] = section(23, 16);
  const n = u32(336), end = u32(344), re = u32(372), constants = u32(376);
  check(n > 0 && n <= 1000000 && end <= re && re <= exe &&
    re <= constants && constants + u32(380) <= length);
  // Each group of 32 starts has either a base plus 16-bit offsets,
  // or a high-bit tag pointing to a vector of full-width offsets.
  const groups = words + 4 * Math.ceil((n + 1) / 2);
  const count = Math.ceil(n / 32);
  check(groups + count * 4 <= limit);
  const starts = new Uint32Array(n + 1);
  for (let i = 0; i < n; ++i) {
    const tag = u32(groups + 4 * (i >> 5));
    let pc;
    if (tag >>> 31) {
      const index = tag & 0x7fffffff;
      const at = groups + 4 * (index + i % 32);
      check(index >= count && at + 4 <= limit);
      pc = u32(at);
    } else pc = tag + b.readUInt16LE(words + 2 * i);
    check(pc < end && (!i || pc >= starts[i - 1]));
    starts[i] = pc;
  }
  starts[n] = end;
  const rows = [];
  function emit(kind, lo, hi) {
    if (lo === hi) return;
    check(lo < hi && hi <= exe && rows.length < 1000000);
    rows.push(kind + ' ' + (rx.va + lo).toString(16) + ' ' + (hi - lo) + '\n');
  }
  function intervals(kind, set, stop) {
    const sorted = [...set].sort((a, b) => a - b);
    sorted.forEach((x, i) => emit(kind, x, sorted[i + 1] ?? stop));
  }
  const shared = new Set([0]);
  for (let i = stubs; i < stubEnd; i += 16) {
    const x = u32(i + 8);
    if (x < starts[0]) shared.add(x);
  }
  intervals('stub', shared, starts[0]);
  for (let i = copies; i < copyEnd; i += 4)
    check(u32(i) <= end && (i === copies || u32(i) >= u32(i - 4)));
  let copy = copies;
  for (let i = 0; i < n; ++i) {
    while (copy < copyEnd && u32(copy) <= starts[i]) copy += 4;
    emit('aot', starts[i], Math.min(starts[i + 1], copy < copyEnd ? u32(copy) : end));
  }
  const stop = Math.min(exe, constants);
  const patterns = new Set();
  for (let i = regexps; i < reEnd; i += 32) {
    for (const x of [u32(i + 8), u32(i + 12)])
      if (re + x < stop) patterns.add(re + x);
  }
  intervals('re', patterns, stop);
  return rows.join('');
}

function candidates(file, digest, helper) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 1024 * MiB) throw new Error('invalid guest');
  const guest = fs.readFileSync(file);
  const { code, images } = verifiedImage(guest, digest);
  const tail = aot(guest, images, code.pop());
  const result = runtime(guest, code, helper) + tail;
  if (result.length > 32 * MiB) throw new Error('too many candidates');
  return result;
}

module.exports = { runtime, aot, candidates };
if (require.main === module) {
  try {
    const [file, digest, helper] = process.argv.slice(2);
    if (!helper || process.argv.length !== 5)
      throw new Error('usage: node candidates.cjs GUEST SHA256 LIFT_RUNTIME');
    process.stdout.write(candidates(file, digest, helper));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
