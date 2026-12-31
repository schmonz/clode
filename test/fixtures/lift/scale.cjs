// Build scale.S on Linux. Copy scale and its nm output scale.nm to
// a private working directory on the translator host.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const symbols = fs.readFileSync('scale.nm', 'utf8');
function address(name) {
  const line = symbols.split('\n').find(row => row.endsWith(' T L_' + name));
  assert.ok(line);
  return parseInt(line, 16);
}
const first = address('first'), last = address('last'), end = address('end');
assert.equal(last - first, 1025 * 256);
assert.equal(end - last, 4);
const split = process.env.LIFT_SPLIT_RANGES === '1';
const rows = [digest('scale'), 'functions-v1'];
for (let pc = first; pc < last; pc += 1025) {
  if (split) {
    // Omit every eighth padding NOP and the final RET from coverage.
    for (let i = pc; i < pc + 1024; i += 32) rows.push(i + ' ' + (i + 31));
  } else rows.push(pc + ' ' + (pc + 1025));
}
rows.push(last + ' ' + end);
fs.writeFileSync('scale.map', rows.join('\n') + '\n');
fs.mkdirSync('cache', { mode: 0o700 });
const tool = process.env.LIFT_TOOL;
fs.copyFileSync(path.join(path.dirname(tool), 'translator.manifest'), 'translator.manifest');
function invoke(out, ...args) {
  const r = spawnSync(tool, ['scale', 'scale.map', 'linux-x64', out, ...args],
    { encoding: 'utf8', timeout: 180000 });
  if (r.error) throw r.error;
  process.stderr.write(r.stderr);
  assert.equal(r.status, 0);
  assert.match(r.stderr, split ? /eligible=8193 skipped=0 partial=8193 entries=65537 instructions=65537/ :
    /eligible=257 skipped=0 partial=257 entries=65537 instructions=65537/);
  return r.stderr;
}
assert.match(invoke('scale.so', '--cache', 'cache'), split ? /hits=8191 built=2 pending=0/ : /hits=255 built=2 pending=0/);
invoke('scale.so', '--verify');
assert.match(invoke('warm.so', '--cache', 'cache'), split ? /hits=8193 built=0 pending=0/ : /hits=257 built=0 pending=0/);
assert.equal(digest('scale.so'), digest('warm.so'));
const lib = fs.readFileSync('scale.so');
const at = lib.indexOf(Buffer.from('LFT1'));
assert.ok(at >= 0);
assert.equal(lib.readUInt32LE(at + 12), 18);
assert.equal(lib.readUInt32LE(at + 16), split ? 8193 : 1);
console.log('bytes', lib.length, 'sha256', digest('scale.so'));
