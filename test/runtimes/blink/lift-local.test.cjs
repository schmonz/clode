'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const sha = v => createHash('sha256').update(v).digest('hex');
const NO_POSIX = process.platform === 'win32' ? 'POSIX-only lift tooling (uid/mode 0700 checks)' : false;

test('checkout lift accepts --for and requires local inputs', () => {
  const run = (...args) => spawnSync(process.execPath, ['scripts/stage0.mjs', 'lift', ...args], { encoding: 'utf8' });
  const help = spawnSync(process.execPath, ['scripts/stage0.mjs', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--for/);
  const missing = run('--for', 'netbsd-arm64');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /requires --guest/);
});

test('private translation exports a complete verified snapshot once', { skip: NO_POSIX }, t => {
  const { local } = require('../../../tools/lift/local.cjs');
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

test('a trusted export digest binds the target, guest, map, translator and exact copy', { skip: NO_POSIX }, t => {
  const { acceptTransfer, describe, completed, finish } = require('../../../tools/lift/switch.cjs');
  const { local } = require('../../../tools/lift/local.cjs');
  const top = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'transfer-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const v = { version: '2.1.353', path: path.join(top, 'guest') };
  const opts = { target: 'linux-amd64', build: top, stage: top, work: path.join(top, 'target') };
  const manifest = path.join(top, 'translator.manifest');
  const map = path.join(top, v.version + '-' + sha('guest') + '.map');
  const text = sha('guest') + '\nfunctions-v1\n100 101 1\n';
  fs.writeFileSync(v.path, 'guest');
  fs.writeFileSync(manifest, 'build');
  fs.writeFileSync(map, text);
  const prefix = path.basename(describe(v, opts).dir);
  const out = path.join(top, 'copy.so');
  let token;
  local({ '--guest': v.path, '--map': map, '--build': top, '--work': path.join(top, 'origin'),
    '--for': opts.target, '--out': out }, (_, args) => {
    if (args[4] !== '--verify') fs.writeFileSync(path.join(args[3], prefix + '-00001.so'), 'library');
    return { status: 0 };
  }, false, digest => { token = digest; });
  assert.match(token, /^[a-f0-9]{64}$/);
  const receive = (settings = opts) => acceptTransfer(v, settings, out, token);
  assert.throws(() => receive({ ...opts, target: 'netbsd-amd64' }), /transfer/);
  for (const [file, data] of [[manifest, 'different'], [map, text.replace('101', '102')], [out, 'other']]) {
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, data);
    assert.throws(() => receive(), /transfer/);
    fs.writeFileSync(file, original);
  }
  fs.writeFileSync(v.path, 'changed');
  assert.throws(() => receive(), /ENOENT/);
  fs.writeFileSync(v.path, 'guest');
  assert.equal(completed(describe(v, opts)), null);
  const before = describe(v, opts);
  fs.writeFileSync(manifest, 'other');
  assert.throws(() => finish(v, opts, () => assert.fail(), false, before.dir), /transfer inputs changed/);
  fs.writeFileSync(manifest, 'build');
  const selected = receive();
  assert.equal(fs.readFileSync(selected.BLINK_LIFT, 'utf8'), 'library');
  assert.deepEqual(receive(), selected);
  assert.throws(() => acceptTransfer(v, opts, out, '0'.repeat(64)), /transfer/);
  assert.deepEqual(completed(describe(v, opts)), selected);
});

for (const host of ['linux', 'darwin']) test('a private ' + host + ' install copies only tool inputs and requires a new directory', t => {
  const { install } = require('../../../tools/lift/install-private.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lift-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'private-builder');
  const dest = path.join(dir, 'private install');
  fs.writeFileSync(exe, 'builder');
  fs.writeFileSync(path.join(dir, 'guest'), 'excluded');
  assert.throws(() => install(exe, dir, dest, host), /ENOENT/);
  assert.ok(!fs.existsSync(dest));
  const files = ['lift-tool', 'lift-runtime', 'translator.manifest', 'share/remill/22/semantics/amd64.bc'];
  if (host === 'linux')
    files.push('ld.lld', 'lib/libLLVM.so.22.1', 'lib/libc++.so.1', 'lib/libc++abi.so.1');
  else
    files.push('clang22/bin/ld.lld', 'llvm22/lib/libLLVM.dylib', 'libcxx22/lib/libc++.1.dylib',
      'libcxx22/lib/libc++abi.1.dylib');
  for (const name of files) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, name);
  }
  install(exe, dir, dest, host);
  assert.deepEqual(fs.readdirSync(dest).sort(), ['clode', 'translator']);
  assert.equal(fs.readFileSync(path.join(dest, 'clode'), 'utf8'), 'builder');
  assert.ok(!fs.existsSync(path.join(dest, 'translator', 'guest')));
  for (const name of files)
    assert.equal(fs.readFileSync(path.join(dest, 'translator', name), 'utf8'), name);
  assert.throws(() => install(exe, dir, dest, host), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(dest, 'clode'), 'utf8'), 'builder');
});

test('private export requires an absolute environment override and prefers --build', t => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lift-override-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const run = (build, ...args) => spawnSync(process.execPath, [
    require.resolve('../../../tools/lift/private-main.cjs'), 'lift', '--guest', 'missing-guest',
    '--map', 'map', '--work', 'work', '--out', 'out', ...args,
  ], { encoding: 'utf8', cwd: tmp, env: { ...process.env, CLODE_LIFT_BUILD: build } });
  assert.match(run('relative').stderr, /absolute CLODE_LIFT_BUILD/);
  assert.match(run(tmp).stderr, /missing-guest/);
  assert.match(run('relative', '--build', tmp).stderr, /missing-guest/);
});

test('dedicated TLB builds verify the early batch and publish a complete parallel build only on success',
  { skip: NO_POSIX }, t => {
    const { local } = require('../../../tools/lift/local.cjs');
    const { choose, prepareBatches } = require('../../../tools/lift/switch.cjs');
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lift-tlb-local-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const opts = { work: tmp, stage: tmp, build: tmp, target: 'netbsd-arm64' };
    const v = { version: '2.1.353', path: path.join(tmp, 'guest') };
    fs.writeFileSync(v.path, 'image');
    const manifest = 'lift-tool 2\nmemory tlb\n';
    fs.writeFileSync(path.join(tmp, 'translator.manifest'), manifest);
    const text = sha('image') + '\nfunctions-v1\n' +
      Array.from({ length: 65 }, (_, i) => [i + 1, i + 2, 1].join(' ') + '\n').join('');
    const map = path.join(tmp, v.version + '-' + sha('image') + '.map');
    fs.writeFileSync(map, text);
    const prefix = sha(sha('image') + sha(text) + sha(manifest) + opts.target);
    let fail = true;
    let report = '';
    const calls = [];
    function run(tool, args) {
      assert.deepEqual(args.slice(0, 3), [v.path, map, opts.target]);
      const [file, action, ...rest] = args.slice(3);
      const cache = path.join(tmp, 'objects');
      if (action.startsWith('--verify')) {
        calls.push(action);
        const early = action === '--verify-prefix';
        assert.deepEqual(rest, early ? ['64'] : ['--memory', 'tlb']);
        assert.equal(fs.readFileSync(file, 'utf8'), early ? 'first' : 'full');
        return { status: !early && fail ? 1 : 0 };
      }
      if (args.includes('--batch')) {
        calls.push('early');
        assert.deepEqual(args.slice(4), ['--cache', cache, '--batch', '64', '--max-functions', '64']);
        fs.writeFileSync(path.join(file, prefix + '-00064.so'), 'first');
      } else {
        calls.push('full');
        assert.deepEqual(args.slice(4), ['--cache', cache, '--memory', 'tlb', '--jobs', '2']);
        fs.writeFileSync(file, 'full');
        return { status: 0, stderr: report };
      }
      return { status: 0 };
    }
    const build = () => prepareBatches(v, opts, (flags, _, early) => local(flags, run, early));
    const line = id => 'target=' + opts.target + ' guest=' + sha('image') + ' translator=' + id + ' workers=2\n';
    for (report of ['', line(sha('stale')), line(sha(manifest)) + line(sha('stale'))]) {
      assert.throws(build, /translator identity/);
      assert.equal(choose([v], opts).partial, true);
      assert.equal(fs.existsSync(path.join(tmp, prefix)), false);
    }
    const out = path.join(tmp, 'export.so');
    report = line(sha('stale'));
    assert.throws(() => local({ '--guest': v.path, '--build': tmp, '--map': map,
      '--work': tmp, '--for': opts.target, '--out': out }, run), /translator identity/);
    assert.equal(fs.existsSync(out), false);
    assert.equal(fs.readdirSync(tmp).some(f => f.startsWith('.lift-')), false);
    assert.deepEqual(calls.splice(0), ['early', '--verify-prefix', 'full', 'full', 'full', 'full']);
    report = line(sha(manifest));
    assert.throws(build, /verification failed/);
    assert.equal(choose([v], opts).partial, true);
    fail = false;
    build();
    assert.deepEqual(calls, ['full', '--verify', 'full', '--verify']);
    assert.equal(fs.readFileSync(choose([v], opts).env.BLINK_LIFT, 'utf8'), 'full');
    fs.writeFileSync(path.join(tmp, 'translator.manifest'), 'lift-tool 2\n');
    assert.equal(choose([v], opts), null);
  });

test('launch map counting enforces the scheduling parser boundaries without materializing rows', () => {
  const { countMap, parseMap } = require('../../../tools/lift/carry.cjs');
  const digest = sha('image');
  const head = digest + '\nfunctions-v1\n';
  const max = Array.from({ length: 65536 }, (_, i) => (i + 1) + ' ' + (i + 2) + ' 1\n').join('');
  for (const [body, count] of [['1 2 1\n4294967294 4294967295 1\n', 2], [max, 65536]]) {
    assert.equal(countMap(digest, head + body), count);
    assert.equal(parseMap(digest, head + body).rows.size, count);
  }
  for (const body of ['', '1 2 1', '0 1 1\n', '1 2 0\n', '1 2 2\n', '1 1 1\n',
    '1 4 1\n2 5 1\n', '1 4294967296 1\n', '01 2 1\n', '1 2 1\r\n', '1 2 1\n\n',
    '1 2 1\njunk\n3 4 1\n', max + '65537 65538 1\n']) {
    for (const check of [parseMap, countMap]) assert.throws(() => check(digest, head + body), /invalid map/);
  }
});
