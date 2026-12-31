'use strict';
// Time a whole Blink invocation. Each guest calls the same eight-operation
// sequence 100000 times, so all samples include guest startup and fallback.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const file = name => path.resolve(process.env.LIFT_BUNDLE, name);
const hash = name => createHash('sha256').update(fs.readFileSync(file(name))).digest('hex');
const blink = path.resolve(process.env.BLINK_BUILT, 'blink');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-handoff-'));
const log = path.join(dir, 'blink.log');
function measure(kind, flags) {
  fs.writeFileSync(log, '');
  const env = { ...process.env, BLINK_LOG_FILENAME: log };
  for (const key of ['BLINK_LIFT', 'BLINK_LIFT_SEEN', 'BLINK_LIFT_TRACE', 'BLINK_LIFT_EXPECTED', 'CLODE_LIFT'])
    delete env[key];
  if (kind !== 'plain') {
    env.BLINK_LIFT = file(kind + '.so');
    env.BLINK_LIFT_EXPECTED = ['guest', kind + '.map', 'translator.manifest'].map(hash).join(':');
  }
  const start = process.hrtime.bigint();
  const result = spawnSync(blink, ['-m', ...flags, file('guest'), 'registers-bench'], {
    encoding: 'utf8', timeout: 30000, env,
  });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'sum=429496773700000\n');
  const lines = fs.readFileSync(log, 'utf8');
  if (kind !== 'plain') assert.ok(lines.includes('lift: using ' + env.BLINK_LIFT), lines);
  else assert.doesNotMatch(lines, /lift: using/);
  assert.doesNotMatch(lines, /lift: dropped/);
  return ms;
}
try {
  for (const flags of [[], ['-j']]) {
    const samples = { plain: [], registers: [], group: [] };
    const order = Object.keys(samples);
    for (const kind of order) measure(kind, flags);
    for (let i = 0; i < 15; ++i) {
      for (const kind of order) samples[kind].push(measure(kind, flags));
      order.push(order.shift());
    }
    for (const [kind, values] of Object.entries(samples)) {
      const mode = flags.length ? '-m -j' : '-m';
      console.log(mode, kind, 'ms', values.join(','), 'median', values.sort((a, b) => a - b)[7]);
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
