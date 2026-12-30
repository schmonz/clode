'use strict';
// Fixture-only maps. Use nm -S and objdump -dw from the Linux guest build.
// Select only explicit register encodings, even in functions with inner labels.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

for (const name of ['hard', 'vec', 'litmus']) {
  const guest = fs.readFileSync(name);
  const digest = createHash('sha256').update(guest).digest('hex');
  const ranges = [];
  for (const line of fs.readFileSync(name + '.nm', 'utf8').split('\n')) {
    const m = /^([0-9a-f]+) ([0-9a-f]+) [Tt] (L_\w+)$/.exec(line);
    if (!m) continue;
    const start = parseInt(m[1], 16);
    ranges.push({ start, end: start + parseInt(m[2], 16), symbol: m[3] });
  }
  const entries = [];
  const counts = new Map();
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
    if (/^(4[0-9a-f])?(89|8b)[c-f][0-9a-f]$/.test(hex)) kind = 'mov';
    if (/^66(4[0-9a-f])?0f3840[c-f][0-9a-f]$/.test(hex)) kind = 'pmulld';
    if (!kind) continue;
    entries.push(pc + ' ' + end);
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  assert.ok(entries.length, name);
  console.log(name, 'functions', ranges.length, 'instructions', total,
    'selected', entries.length, 'left to Blink', total - entries.length, Object.fromEntries(counts));
  fs.writeFileSync(name + '.map', [digest, ...entries, ''].join('\n'));
}
