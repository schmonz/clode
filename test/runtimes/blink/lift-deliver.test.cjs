'use strict';
// forced-win32: spawn-injected: all worker and scheduling calls use fake builders and fake child processes
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const sha = data => createHash('sha256').update(data).digest('hex');
const NO_POSIX = process.platform === 'win32' ? 'POSIX-only lift tooling (uid/mode 0700 checks)' : false;

test('private mirror delivers only checked numeric maps', { skip: NO_POSIX }, async t => {
  const { mirror, receive } = require('../../../tools/lift/deliver.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'deliver-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dest = path.join(tmp, 'dest'), root = path.join(tmp, 'mirror');
  const guest = sha('guest'), name = '2.1.353-' + guest + '.map';
  const src = path.join(tmp, name), url = pathToFileURL(root).href;
  const map = guest + '\nfunctions-v1\n100 101 1\n';
  const get = () => receive(url, dest, '2.1.353', guest);
  fs.writeFileSync(src, map + 'extra\n');
  assert.throws(() => mirror(src, root), /invalid map/);
  fs.writeFileSync(src, map);
  mirror(src, root);
  mirror(src, root);
  assert.deepEqual(fs.readdirSync(root).sort(), [name, name + '.sha256']);
  const file = path.join(root, name);
  fs.writeFileSync(file, map.replace('101', '102'));
  await assert.rejects(get(), /checksum/);
  assert.ok(!fs.existsSync(path.join(dest, name)));
  assert.throws(() => mirror(src, root), /conflict/);
  fs.writeFileSync(file, map);
  await assert.rejects(receive(url, dest, '../x', guest), /identity/);
  await assert.rejects(receive('http://example.invalid', dest, '2.1.353', guest), /HTTPS/);
  await assert.rejects(receive(url, dest, '2.1.354', guest), /ENOENT/);
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(a, b);
  assert.equal(fs.readFileSync(a, 'utf8'), map);
  assert.deepEqual(fs.readdirSync(dest), [name]);
  const remote = fetch => receive('https://example.invalid/maps', path.join(tmp, 'remote'), '2.1.353', guest, fetch);
  await assert.rejects(remote(async () => new Response('X'.repeat(66))), /too large/);
  await assert.rejects(remote(async url => new Response(url.endsWith('sha256') ? sha(map) + '\n' :
    ' '.repeat(3 * 1024 * 1024 + 1))), /too large/);
  const output = await remote(async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    return new Response(url.endsWith('sha256') ? sha(map) + '\n' : map);
  });
  assert.equal(fs.readFileSync(output, 'utf8'), map);
});

test('a background miss fetches its map before translating and releases a failed request', { skip: NO_POSIX }, async t => {
  const { schedule, worker } = require('../../../tools/lift/background.cjs');
  const { choose } = require('../../../tools/lift/switch.cjs');
  const { mirror } = require('../../../tools/lift/deliver.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'background-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const v = { version: '2.1.353', path: path.join(tmp, 'guest') };
  const root = path.join(tmp, 'mirror');
  const opts = { work: tmp, stage: path.join(tmp, 'stage'), build: tmp, target: 'linux-amd64',
    source: pathToFileURL(root).href };
  fs.writeFileSync(v.path, 'image');
  fs.writeFileSync(path.join(tmp, 'translator.manifest'), 'tool');
  const file = path.join(tmp, v.version + '-' + sha('image') + '.map');
  fs.writeFileSync(file, sha('image') + '\nfunctions-v1\n101 102 1\n');
  let request;
  const spawn = (_, args, settings) => {
    request = args.at(-1);
    assert.ok(!request.includes(opts.source));
    assert.equal(settings.env.CLODE_LIFT_MAPS, opts.source);
    return { once() {}, unref() {} };
  };
  assert.throws(() => schedule(v, { ...opts, source: 'https://user:secret@example.invalid' }, spawn), /HTTPS/);
  fs.mkdirSync(opts.stage);
  fs.chmodSync(opts.stage, 0o755);
  assert.throws(() => schedule(v, opts, spawn), /private/);
  assert.equal(request, undefined);
  fs.rmdirSync(opts.stage);
  assert.ok(schedule(v, opts, spawn));
  await assert.rejects(worker(request, undefined, opts.source), /ENOENT/);
  assert.ok(schedule(v, opts, spawn));
  mirror(file, root);
  await worker(request, flags => {
    assert.equal(schedule(v, opts, spawn), false);
    fs.writeFileSync(flags['--out'], 'library');
  }, opts.source);
  assert.equal(choose([v], opts).selected, v);
  assert.equal(schedule(v, opts, spawn), false);
  fs.unlinkSync(path.join(tmp, 'translator.manifest'));
  assert.equal(schedule(v, opts, spawn), false);
});

test('update checks the exact staged version and digest before allowing a new input', async t => {
  const { ensureMap } = require('../../../tools/lift/background.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'guard-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const env = { CLODE_LIFT_STAGE: tmp, CLODE_LIFT_BUILD: tmp, CLODE_LIFT_WORK: tmp };
  const version = '2.1.355', hash = sha('image');
  await assert.rejects(ensureMap(version, hash, env), /no tested map/);
  const name = path.join(tmp, version + '-' + hash + '.map');
  fs.writeFileSync(name, sha('other') + '\nfunctions-v1\n100 101 1\n');
  await assert.rejects(ensureMap(version, hash, env), /invalid map/);
  fs.writeFileSync(name, hash + '\nfunctions-v1\n100 101 1\n');
  assert.equal(await ensureMap(version, hash, env), name);
  await assert.rejects(ensureMap('2.1.356', hash, env), /no tested map/);
  await assert.rejects(ensureMap(version, sha('other'), env), /no tested map/);
});

test('local background staging requires a matching released guest and a validated map', { skip: NO_POSIX }, async t => {
  const { schedule, worker } = require('../../../tools/lift/background.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'local-map-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const v = { version: '2.1.353', path: path.join(tmp, 'guest') };
  const opts = { work: tmp, stage: path.join(tmp, 'stage'), build: tmp, target: 'linux-amd64',
    blink: path.join(tmp, 'blink-built') };
  const released = path.join(tmp, v.version);
  fs.mkdirSync(released);
  const manifest = checksum => fs.writeFileSync(path.join(released, 'manifest.json'),
    JSON.stringify({ platforms: { 'linux-x64-musl': { checksum } } }));
  const env = { CLODE_RELEASES_URL: pathToFileURL(tmp).href };
  fs.writeFileSync(v.path, 'image');
  fs.writeFileSync(path.join(tmp, 'translator.manifest'), 'tool');
  const hash = sha('image');
  const file = path.join(opts.stage, v.version + '-' + hash + '.map');
  const map = hash + '\nfunctions-v1\n100 101 1\n';
  let request;
  function start(_, args) {
    request = args.at(-1);
    return { once() {}, unref() {} };
  }
  const invoke = produce => {
    assert.ok(schedule(v, opts, start));
    return worker(request, flags => fs.writeFileSync(flags['--out'], 'lib'), null, env, produce);
  };
  const { launchChoice } = require('../../../tools/lift/background.cjs');
  const mirror = pathToFileURL(path.join(tmp, 'missing')).href;
  let queued;
  launchChoice([v], { CLODE_LIFT_BACKGROUND: '1', CLODE_LIFT_LOCAL_BLINK: opts.blink,
    CLODE_LIFT_MAPS: mirror }, { ...opts, blink: undefined }, (entry, settings) => {
    queued = settings;
    assert.ok(schedule(entry, settings, start));
  });
  assert.equal(queued.blink, opts.blink);
  assert.equal(queued.source, mirror);
  await assert.rejects(worker(request, undefined, queued.source, env, () => assert.fail()), /ENOENT/);
  manifest(sha('different'));
  await assert.rejects(invoke(() => assert.fail()), /checksum/);
  manifest(hash);
  await assert.rejects(invoke(() => 'invalid'), /invalid map/);
  await assert.rejects(invoke(() => { fs.writeFileSync(v.path, 'changed'); return map; }), /checksum/);
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(v.path, 'image');
  await invoke((blink, build, guest, digest, version) => {
    assert.deepEqual([blink, build, digest, version], [opts.blink, tmp, hash, v.version]);
    assert.notEqual(guest, v.path);
    assert.equal(fs.readFileSync(guest, 'utf8'), 'image');
    return map;
  });
  assert.equal(fs.readFileSync(file, 'utf8'), map);
});

test('delivery carries only verified older hints before testing the current map', { skip: NO_POSIX }, async t => {
  const { deliver } = require('../../../tools/lift/deliver.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'prior-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'stage'), dest = path.join(tmp, 'mirror');
  fs.mkdirSync(root, { mode: 0o700 });
  const env = { CLODE_RELEASES_URL: pathToFileURL(tmp).href };
  const platform = 'linux-x64-musl';
  const row = hash => hash + '\nfunctions-v1\n100 103 2\n';
  function release(version, bytes) {
    const dir = path.join(tmp, version);
    fs.mkdirSync(path.join(dir, platform), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'),
      JSON.stringify({ platforms: { [platform]: { checksum: sha(bytes) } } }));
    fs.writeFileSync(path.join(dir, platform, 'claude'), bytes);
  }
  function prior(version, bytes) {
    fs.writeFileSync(path.join(root, version + '-' + sha(bytes) + '.map'), row(sha(bytes)));
  }
  prior('2.1.9', 'older');
  prior('2.1.10', 'previous');
  prior('2.1.12', 'future');
  release('2.1.10', 'previous');
  release('2.1.11', 'current');
  const current = row(sha('current'));
  const combined = current + '200 202 1\n';
  const warnings = [], scratch = [], tested = [];
  let reject = true, expected = combined;
  function run(command, args, opts) {
    const stage = path.basename(command === process.execPath ? args[0] : command);
    scratch.push(opts.cwd);
    let stdout = '';
    if (stage === 'candidates.cjs') stdout = 'rt 64 3\n';
    else if (stage === 'record.cjs') stdout = current;
    else if (stage === 'carry.cjs') {
      assert.equal(fs.readFileSync(args[1], 'utf8'), 'previous');
      assert.equal(args[2], sha('previous'));
      assert.equal(fs.readFileSync(args[4], 'utf8'), row(sha('previous')));
      assert.equal(fs.readFileSync(args[8], 'utf8'), current);
      stdout = combined;
    } else if (stage === 'lift-tool') {
      assert.ok(!fs.existsSync(path.join(opts.cwd, 'previous')));
      assert.ok(!fs.existsSync(path.join(opts.cwd, 'previous.candidates')));
      tested.push(args[4] || 'compile');
      assert.equal(fs.readFileSync(args[1], 'utf8'), expected);
    } else {
      assert.equal(stage, 'check.cjs');
      tested.push('compare');
      assert.equal(fs.readFileSync(args[5], 'utf8'), expected);
      if (reject) return { status: 1 };
    }
    return { status: 0, stdout: Buffer.from(stdout) };
  }
  const invoke = () => deliver(tmp, tmp, root, dest, '2.1.11', env, run, s => warnings.push(s));
  await assert.rejects(invoke(), /check failed/);
  assert.deepEqual(tested, ['compile', '--verify', 'compare']);
  assert.ok(!fs.existsSync(dest));
  assert.equal(fs.readdirSync(root).length, 3);
  assert.equal(warnings.length, 0);
  reject = false;
  const file = await invoke();
  assert.equal(fs.readFileSync(file, 'utf8'), combined);
  assert.equal(await invoke(), file);
  assert.equal(tested.length, 6);
  assert.equal(fs.readdirSync(dest).length, 2);
  expected = current;
  for (const mode of ['bytes', 'digest', 'ambiguous']) {
    fs.unlinkSync(path.join(root, path.basename(file)));
    fs.rmSync(dest, { recursive: true });
    if (mode === 'bytes') fs.writeFileSync(path.join(tmp, '2.1.10', platform, 'claude'), 'wrong');
    else if (mode === 'digest') release('2.1.10', 'changed');
    else prior('2.1.10', 'changed');
    assert.equal(fs.readFileSync(await invoke(), 'utf8'), current);
  }
  assert.equal(warnings.length, 3);
  for (const dir of scratch) assert.ok(!fs.existsSync(dir));
});
