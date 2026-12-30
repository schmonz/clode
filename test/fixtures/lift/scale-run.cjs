// Run in a private directory containing the guest, symbols, map, library
// and translator.manifest produced by scale.cjs. BLINK is the host build.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const expected = ['scale', 'scale.map', 'translator.manifest'].map(digest).join(':');
const library = path.resolve('scale.so');
const first = Number(fs.readFileSync('scale.map', 'utf8').split('\n')[2].split(' ')[0]);
const dir = fs.mkdtempSync(path.resolve('logs-'));
for (const flags of [[], ['-j']]) {
  const samples = [];
  for (let i = 0; i <= 5; ++i) {
    const log = path.join(dir, 'scale-' + flags.length + '-' + i + '.log');
    const begin = process.hrtime.bigint();
    const r = spawnSync(process.env.BLINK, ['-m', ...flags, './scale'], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, BLINK_LIFT: library, BLINK_LIFT_EXPECTED: expected,
        BLINK_LOG_FILENAME: log, BLINK_LIFT_TRACE: i ? '0' : '1' },
    });
    const elapsed = Number(process.hrtime.bigint() - begin) / 1e6;
    if (r.error) throw r.error;
    assert.equal(r.status, 0, r.stderr);
    const text = fs.readFileSync(log, 'utf8');
    assert.ok(text.includes('lift: using ' + library), log);
    assert.doesNotMatch(text, /lift: dropped/);
    if (i) samples.push(elapsed);
    else {
      let count = 0;
      for (const [, start, end] of text.matchAll(/lift-trace: ([a-f0-9]+) ([a-f0-9]+)/g)) {
        const pc = first + 4 * count + Math.floor(count / 256);
        assert.equal(parseInt(start, 16), pc);
        assert.equal(parseInt(end, 16), pc + 3);
        ++count;
      }
      assert.equal(count, 65537);
      console.log('-m', ...flags, 'traced', count);
    }
  }
  console.log('-m', ...flags, 'whole run ms', samples.join(','), 'median', samples.sort((a, b) => a - b)[2]);
}
