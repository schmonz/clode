// Run from a fresh fixture directory with NAME, NAME.native, NAME.map,
// NAME.so and translator.manifest. Keep logs separate from the inputs.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const blink = process.env.BLINK;
assert.ok(blink && path.isAbsolute(blink));
const logdir = fs.mkdtempSync(path.resolve('run-'));
const hash = name => createHash('sha256').update(fs.readFileSync(name)).digest('hex');
function outcomes(text) {
  const cases = text.trim().split('\n').map(line => {
    const m = /^(\S+)\s+(may|never)\s+rounds (\d+) seen (\d+)$/.exec(line);
    assert.ok(m, line);
    const [, name, kind, rounds, seen] = m;
    assert.ok(+rounds > 0 && +rounds % 4096 === 0 && +seen <= +rounds, line);
    if (kind === 'never') assert.equal(+seen, 0, name);
    return [name, kind];
  });
  assert.equal(new Set(cases.map(c => c[0])).size, cases.length);
  return cases;
}
for (const name of ['vec', 'litmus', 'hard']) {
  const native = fs.readFileSync(name + '.native', 'utf8');
  const lib = path.resolve(name + '.so');
  const identity = [name, name + '.map', 'translator.manifest'].map(hash).join(':');
  const functions = fs.readFileSync(name + '.map', 'utf8').split('\n')[1] === 'functions-v1';
  const oracle = fs.readFileSync(name + (functions ? '.runs' : '.map'), 'utf8');
  assert.equal(oracle.split('\n')[0], hash(name));
  const entries = new Map(oracle.trim().split('\n')
    .slice(1).map(line => line.split(' ').map(n => Number(n).toString(16))));
  if (name === 'litmus') assert.equal(outcomes(native).length, 38);
  for (const mode of ['jit', 'interpreter', 'trace']) {
    // Trace short cases only. The full poll loop would log 200 million moves.
    const trace = mode === 'trace';
    const args = name === 'litmus' ? (trace ? ['0', 'mp'] : ['100']) :
      name === 'hard' && trace ? ['a'] : [];
    const log = path.join(logdir, name + '.' + mode);
    const r = spawnSync(blink, ['-m', ...(mode === 'jit' ? [] : ['-j']), './' + name, ...args], {
      encoding: 'utf8', timeout: 360000, killSignal: 'SIGKILL',
      env: { ...process.env, BLINK_LIFT: lib, BLINK_LIFT_EXPECTED: identity,
        BLINK_LIFT_TRACE: trace ? '1' : '0', BLINK_LOG_FILENAME: log },
    });
    if (r.error) {
      console.error(name, mode, 'stdout tail', (r.stdout || '').slice(-4096));
      console.error(name, mode, 'stderr tail', (r.stderr || '').slice(-4096));
      throw r.error;
    }
    assert.equal(r.status, 0, String(r.signal) + ' ' + r.stderr + r.stdout);
    if (name === 'litmus') {
      assert.deepEqual(outcomes(r.stdout), trace ? [['mp', 'never']] : outcomes(native));
    } else {
      const expected = trace && name === 'hard' ? native.split('\n')[0] + '\n' : native;
      assert.equal(r.stdout, expected);
    }
    const lines = fs.readFileSync(log, 'utf8');
    assert.ok(lines.includes('lift: using ' + lib), log);
    assert.doesNotMatch(lines, /lift: dropped/);
    if (trace) {
      const reached = new Set();
      for (const [, pc, next] of lines.matchAll(/lift-trace: ([a-f0-9]+) ([a-f0-9]+)/g)) {
        assert.ok(entries.has(pc), pc);
        if (next === pc) continue;
        assert.equal(next, entries.get(pc));
        reached.add(pc);
      }
      assert.ok(reached.size, log);
      if (name === 'vec') {
        assert.ok(entries.size >= 9, 'expected multiplication and eight packed min/max operations');
        assert.deepEqual(reached, new Set(entries.keys()));
      }
      console.log(name, args, 'completed distinct entries', reached.size, 'of', entries.size,
        'in map', [...reached].join(' '));
    } else console.log(name, mode, 'passed');
  }
}
