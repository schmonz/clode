'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { verifiedImage, rangesOf } = require('./map.cjs');

// Only carry scheduling hints. The translator re-decodes the current
// bytes and binds all addresses independently, including RIP-relative ones.
function scanMap(hash, map, rows) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('invalid map identity');
  const header = hash + '\nfunctions-v1\n';
  if (map.length > 3 * 1024 * 1024 || !map.startsWith(header) || !map.endsWith('\n'))
    throw new Error('invalid map header');
  // Sticky matching requires each row to begin exactly where the last ended.
  const row = /([1-9][0-9]{0,9}) ([1-9][0-9]{0,9}) ([1-9][0-9]{0,9})\n/y;
  row.lastIndex = header.length;
  let count = 0, last = 0;
  do {
    const match = row.exec(map);
    if (!match) throw new Error('invalid map row');
    const pc = Number(match[1]), end = Number(match[2]), weight = Number(match[3]);
    if (end > 0xffffffff || pc < last || pc >= end || weight > end - pc || count >= 65536)
      throw new Error('invalid map range or reach count');
    if (rows) rows.set(pc, { pc, end, weight });
    last = end;
    count++;
  } while (row.lastIndex < map.length);
  return { count, header };
}

function countMap(hash, map) {
  return scanMap(hash, map).count;
}

function parseMap(hash, map) {
  const rows = new Map();
  const { header } = scanMap(hash, map, rows);
  return { rows, header };
}

function validate(input) {
  const { guest, hash, map, ranges } = input;
  const { code } = verifiedImage(guest, hash);
  const { rows, header } = parseMap(hash, map);
  let found = 0;
  for (const range of rangesOf(code, ranges)) {
    const row = rows.get(range.pc);
    if (!row || row.end !== range.end) continue;
    ++found;
    row.key = identify(guest, range);
  }
  if (found !== rows.size) throw new Error('map row outside candidate set');
  return { code, rows, header };
}

function identify(guest, { kind, offset, pc, end }) {
  const digest = createHash('sha256').update(guest.subarray(offset, offset + (end - pc)));
  return kind + ':' + digest.digest('hex');
}

function unique(input, code, wanted) {
  const matches = new Map();
  for (const r of rangesOf(code, input.ranges)) {
    const key = identify(input.guest, r);
    if (wanted.has(key)) matches.set(key, matches.has(key) ? null : r);
  }
  return matches;
}

function carry(previous, current) {
  const old = validate(previous), now = validate(current);
  const wanted = new Set(Array.from(old.rows.values(), r => r.key));
  const before = unique(previous, old.code, wanted);
  const after = unique(current, now.code, wanted);
  // Under the row cap keep current measurements, then the most widely
  // reached old functions. Assign a single point to unobserved matches.
  const ranked = [...old.rows.values()].sort((a, b) => b.weight - a.weight || a.pc - b.pc);
  for (const { key } of ranked) {
    if (now.rows.size >= 65536) break;
    const r = after.get(key);
    if (before.get(key) && r && !now.rows.has(r.pc))
      now.rows.set(r.pc, { pc: r.pc, end: r.end, weight: 1 });
  }
  return now.header + [...now.rows.values()].sort((a, b) => a.pc - b.pc)
    .map(r => [r.pc, r.end, r.weight].join(' ') + '\n').join('');
}

module.exports = { carry, countMap, parseMap };
if (require.main === module) {
  function read(file, mib) {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > mib * 1024 * 1024) throw new Error('invalid input');
    return fs.readFileSync(file);
  }
  function input(file, hash, ranges, map) {
    return { guest: read(file, 1024), hash, ranges: read(ranges, 32).toString(),
      map: read(map, 3).toString() };
  }
  try {
    const args = process.argv.slice(2);
    if (args.length !== 8) throw new Error('usage: node carry.cjs GUEST SHA256 CANDIDATES MAP (old then new)');
    process.stdout.write(carry(input(...args.slice(0, 4)), input(...args.slice(4))));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
