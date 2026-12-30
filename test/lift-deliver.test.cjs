'use strict';
// forced-win32: spawn-injected: all worker and scheduling calls use fake builders and fake child processes
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const sha = data => createHash('sha256').update(data).digest('hex');

test('private mirror delivers only checked numeric maps', async t => {
  const { mirror, receive } = require('../tools/lift/deliver.cjs');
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

test('a background miss fetches its map before translating and releases a failed request', async t => {
  const { schedule, worker } = require('../tools/lift/background.cjs');
  const { choose } = require('../tools/lift/switch.cjs');
  const { mirror } = require('../tools/lift/deliver.cjs');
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
  const { ensureMap } = require('../tools/lift/background.cjs');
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
