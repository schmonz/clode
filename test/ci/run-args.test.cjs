'use strict';
// test/run.mjs's command line (test/lib/run-args.cjs): what it accepts, what it refuses, and that both passes get the cap.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseRunArgs, USAGE } = require('../lib/run-args.cjs');

test('run.mjs args: the mode, the concurrency cap and the files, each optional', () => {
  assert.deepEqual(parseRunArgs([]), { online: false, nodeArgs: [], files: [] }, 'the default hands node --test nothing');
  assert.deepEqual(parseRunArgs(['--online', 'test/a.test.cjs']), { online: true, nodeArgs: [], files: ['test/a.test.cjs'] });
  assert.deepEqual(parseRunArgs(['--test-concurrency=4']), { online: false, nodeArgs: ['--test-concurrency=4'], files: [] });
  for (const argv of [['--offline', '--test-concurrency=12'], ['--test-concurrency=12', '--offline']]) {
    assert.deepEqual(parseRunArgs([...argv, 'test/a.test.cjs']), { online: false, nodeArgs: ['--test-concurrency=12'], files: ['test/a.test.cjs'] });
  }
});

test('run.mjs args: a cap that is not a positive integer, or an unknown option, is a usage error', () => {
  for (const a of ['--test-concurrency', '--test-concurrency=', '--test-concurrency=0', '--test-concurrency=-1', '--test-concurrency=1.5',
    '--test-concurrency=4x', '--test-concurrency=true', '--nope']) assert.deepEqual(parseRunArgs([a]), { error: USAGE }, a);
  assert.deepEqual(parseRunArgs(['--online', '--offline']), { error: USAGE }, 'two modes');
});

// Read from source: run.mjs is never started from a test. A nested run inherits this run's temp root and removes it.
test('run.mjs exits 2 on a refused command line, and hands the cap to every node --test it runs', () => {
  const src = fs.readFileSync(path.join(path.dirname(__dirname), 'run.mjs'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /^const ARGS = parseRunArgs\(process\.argv\.slice\(2\)\);\nif \(ARGS\.error\) \{ console\.error\(ARGS\.error\); process\.exit\(2\); \}$/m);
  const passes = src.match(/^\s*'--test',$/gm) || [];
  assert.equal(passes.length, 2, 'the main pass and the forced-win32 pass');
  assert.equal((src.match(/^\s*'--test',\n\s*\.\.\.ARGS\.nodeArgs,$/gm) || []).length, passes.length);
});
