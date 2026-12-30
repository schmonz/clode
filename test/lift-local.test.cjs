'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const sha = v => createHash('sha256').update(v).digest('hex');

test('checkout lift accepts --for and requires local inputs', () => {
  const run = (...args) => spawnSync(process.execPath, ['scripts/stage0.mjs', 'lift', ...args], { encoding: 'utf8' });
  const help = spawnSync(process.execPath, ['scripts/stage0.mjs', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--for/);
  const missing = run('--for', 'netbsd-arm64');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /requires --guest/);
});

test('private translation exports a complete verified snapshot once', t => {
  const { local } = require('../tools/lift/local.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lift-local-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const guest = path.join(tmp, 'guest'), map = path.join(tmp, 'map'), out = path.join(tmp, 'one.so');
  const flags = { '--guest': guest, '--map': map, '--build': tmp, '--work': path.join(tmp, 'work'),
    '--for': 'linux-amd64', '--out': out };
  fs.writeFileSync(guest, 'image');
  fs.writeFileSync(path.join(tmp, 'translator.manifest'), 'tool');
  const text = sha('image') + '\nfunctions-v1\n100 101 1\n200 201 1\n';
  const prefix = sha(sha('image') + sha(text) + sha('tool') + 'linux-x64');
  let state = 'fail', calls = 0, cache;
  function fake(tool, args) {
    calls++;
    assert.equal(tool, path.join(tmp, 'lift-tool'));
    assert.deepEqual(args.slice(0, 3), [guest, map, 'linux-x64']);
    if (args[4] === '--verify') {
      assert.equal(fs.readFileSync(args[3], 'utf8'), 'ready');
      return { status: state === 'invalid' ? 1 : 0 };
    }
    assert.equal(args[4], '--cache');
    if (cache) assert.equal(args[5], cache);
    cache = args[5];
    fs.writeFileSync(path.join(args[3], prefix + '-00001.so'), 'partial');
    if (state === 'fail') return { status: 1 };
    fs.writeFileSync(path.join(args[3], prefix + '-00002.so'), 'ready');
    return { status: 0 };
  }
  assert.throws(() => local({ ...flags, '--guest': tmp }, fake), /invalid guest/);
  fs.writeFileSync(map, 'wrong');
  assert.throws(() => local(flags, fake), /invalid map/);
  fs.writeFileSync(map, text);
  assert.throws(() => local({ ...flags, '--for': 'other' }, fake), /unsupported/);
  assert.equal(calls, 0);
  assert.throws(() => local(flags, fake), /translation/);
  state = 'invalid';
  assert.throws(() => local(flags, fake), /verification/);
  assert.ok(!fs.existsSync(out));
  state = 'ok';
  assert.equal(local(flags, fake), out);
  assert.equal(fs.readFileSync(out, 'utf8'), 'ready');
  fs.writeFileSync(out, 'mine');
  assert.throws(() => local(flags, fake), /exist/);
  assert.equal(fs.readFileSync(out, 'utf8'), 'mine');
});
