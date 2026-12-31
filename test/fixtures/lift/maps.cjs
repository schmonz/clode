'use strict';
// Fixture-only maps. Use nm -S and objdump -dw from the Linux guest build.
// Select only explicit register encodings, even in functions with inner labels.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

// Optional plain Blink recording. It measures reachability only. The separate
// generated.cjs trace measures actual completions in a library run.
function recording(name, guest) {
  if (!process.argv[2]) return;
  const dir = process.argv[2];
  const files = fs.readdirSync(dir).filter(f => f.startsWith(name + '.') && /^\d+$/.test(f.slice(name.length + 1)));
  assert.equal(files.length, 1, name);
  const data = fs.readFileSync(dir + '/' + files[0]);
  assert.equal(data.toString('hex', 0, 8), '4c534e3101000000');
  const lo = Number(data.readBigUInt64LE(8));
  const hi = Number(data.readBigUInt64LE(16));
  assert.ok(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && hi > lo);
  assert.equal(data.length, 56 + Math.ceil((hi - lo) / 8));
  // build.sh links each static test guest with a GNU build ID.
  const size = data[24];
  assert.ok(size > 0 && size <= 31);
  const note = Buffer.from('040000000000000003000000474e5500', 'hex');
  note.writeUInt32LE(size, 4);
  assert.ok(guest.includes(Buffer.concat([note, data.subarray(25, 25 + size)])), name);
  return pc => {
    assert.ok(pc >= lo && pc < hi);
    const i = pc - lo;
    return Boolean(data[56 + Math.floor(i / 8)] & (1 << (i % 8)));
  };
}

for (const name of ['hard', 'vec', 'litmus']) {
  const guest = fs.readFileSync(name);
  const digest = createHash('sha256').update(guest).digest('hex');
  const reached = recording(name, guest);
  let visited = 0, selected = 0;
  const xadd = [];
  const ranges = [];
  for (const line of fs.readFileSync(name + '.nm', 'utf8').split('\n')) {
    const m = /^([0-9a-f]+) ([0-9a-f]+) [Tt] (L_\w+)$/.exec(line);
    if (!m) continue;
    const start = parseInt(m[1], 16);
    ranges.push({ start, end: start + parseInt(m[2], 16), symbol: m[3] });
  }
  ranges.sort((a, b) => a.start - b.start);
  const functions = ranges.map(r => r.start + ' ' + r.end);
  fs.writeFileSync(name + '.functions', [digest, 'functions-v1', ...functions, ''].join('\n'));
  const runs = [];
  const entries = [];
  const counts = new Map();
  const packed = new Set();
  let total = 0;
  for (const line of fs.readFileSync(name + '.dis', 'utf8').split('\n')) {
    const m = /^\s*([0-9a-f]+):\t([0-9a-f ]+)\t/.exec(line);
    if (!m) continue;
    const pc = parseInt(m[1], 16);
    const fn = ranges.find(r => r.start <= pc && pc < r.end);
    if (!fn) continue;
    ++total;
    const hex = m[2].replaceAll(' ', '');
    const end = pc + hex.length / 2;
    assert.ok(Number.isInteger(end) && end <= fn.end, fn.symbol);
    let kind;
    if (/^(4[0-7])?b[89a-f][0-9a-f]{8}$/.test(hex) ||
        /^4[89a-f]b[89a-f][0-9a-f]{16}$/.test(hex)) kind = 'mov-imm';
    if (/^(4[0-9a-f])?8d[0-9a-f]{10}$/.test(hex) &&
        /\tlea\s+.*\(%rip\),%/.test(line)) kind = 'lea-rip';
    if (/^(4[0-9a-f])?8d([4-7][0-9a-f]{3}|[89ab][0-9a-f]{9})$/.test(hex) &&
        /\tlea\s+[^,]*\(%r[a-z0-9]+\),%/.test(line)) kind = 'lea';
    if (/^(4[0-9a-f])?(89|8b)[c-f][0-9a-f]$/.test(hex)) kind = 'mov';
    if (/^66(4[0-9a-f])?0f3840[c-f][0-9a-f]$/.test(hex)) kind = 'pmulld';
    if (/^66(4[0-9a-f])?0f383[89a-f][c-f][0-9a-f]$/.test(hex)) kind = 'packed min/max';
    if (kind === 'packed min/max' || kind === 'pmulld') packed.add(hex.slice(-4, -2));
    if (reached && reached(pc)) {
      ++visited;
      if (kind) ++selected;
      if (/\bxadd\w*\s+.*\(/.test(line)) {
        assert.equal(kind, undefined);
        xadd.push(pc.toString(16));
      }
    }
    if (!kind) continue;
    const run = runs.at(-1);
    if (run && run.fn === fn && run.end === pc && run.count < 32) {
      run.end = end;
      ++run.count;
    } else runs.push({ fn, start: pc, end, count: 1 });
    entries.push(pc + ' ' + end);
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  assert.ok(entries.length, name);
  if (name === 'vec') {
    assert.deepEqual(packed, new Set(['38', '39', '3a', '3b', '3c', '3d', '3e', '3f', '40']));
  }
  console.log(name, 'functions', ranges.length, 'instructions', total,
    'selected', entries.length, 'left to Blink', total - entries.length, Object.fromEntries(counts));
  if (reached) {
    assert.ok(visited && selected);
    if (name === 'hard') assert.ok(xadd.length);
    console.log(name, 'plain distinct PCs', visited, 'unreached', total - visited,
      'mapped and reached', selected, 'unmapped and reached', visited - selected,
      'reached memory XADD in Blink', xadd);
  }
  console.log(name, 'expected runs', runs.length);
  fs.writeFileSync(name + '.runs', [digest, ...runs.map(r => r.start + ' ' + r.end), ''].join('\n'));
  fs.writeFileSync(name + '.map', [digest, ...entries, ''].join('\n'));
}
