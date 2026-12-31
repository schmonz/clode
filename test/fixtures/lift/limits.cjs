// Optional large decoder test using the static scale.S ELF as a header.
// The generated guest is only input to the translator and is never run.
'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const seed = fs.readFileSync('scale');
const ph = Number(seed.readBigUInt64LE(32));
const segments = Array.from({ length: seed.readUInt16LE(56) }, (_, i) => ph + 56 * i)
  .filter(i => seed.readUInt32LE(i) === 1);
const text = segments.at(-1);
assert.equal(seed.readUInt32LE(text + 4), 5);
const offset = Number(seed.readBigUInt64LE(text + 8));
const base = Number(seed.readBigUInt64LE(text + 16));
const limit = 1 << 23;
const guest = Buffer.alloc(seed.length + 2 * (limit + 4097 + 1));
seed.copy(guest);
guest.fill(Buffer.from([0x89, 0xc0]), seed.length);
for (const field of [32, 40]) guest.writeBigUInt64LE(BigInt(guest.length - offset), text + field);
fs.writeFileSync('limits.elf', guest, { flag: 'wx', mode: 0o600 });
const rows = [createHash('sha256').update(guest).digest('hex'), 'functions-v1'];
let pc = base + seed.length - offset;
function region(n) {
  rows.push(pc + ' ' + (pc + 2 * n));
  pc += 2 * n;
}
region(1);
for (let i = 0; i < 2047; ++i) region(4096);
region(4094); // One place left. The next function must be omitted whole.
region(4097);
region(1);
for (const extra of [false, true]) {
  if (extra) region(1);
  const map = extra ? 'over.map' : 'exact.map';
  const dir = extra ? 'over' : 'exact';
  fs.writeFileSync(map, rows.join('\n') + '\n', { flag: 'wx' });
  fs.mkdirSync(dir, { mode: 0o700 });
  const r = spawnSync(process.env.LIFT_TOOL, ['limits.elf', map, 'linux-x64', dir,
    '--cache', dir, '--batch', '1', '--max-new', '1', '--memory-mib', '1536'],
  { encoding: 'utf8', timeout: 300000 });
  if (r.error) throw r.error;
  process.stderr.write(r.stderr);
  assert.equal(r.status, extra ? 1 : 0);
  if (extra) {
    assert.match(r.stderr, /instruction budget exceeded at function/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } else {
    assert.match(r.stderr, /eligible=2050 skipped=1 .*instructions=8388608 .*oversized=1/);
    assert.match(r.stderr, /built=1 pending=2049/);
  }
}
