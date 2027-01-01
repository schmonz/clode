'use strict';
// forced-win32: spawn-injected: only filesystem staging runs on Windows. All launch and cache cases require POSIX.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { prepare, embeddedBlink, baudeOutputDir, pruneVersions, baudeUnpackDir } = require('../../libexec/clode-launch.cjs');
const { blinkBundleInputs } = require('../../libexec/clode-build.cjs');

const names = ['blink', 'LICENSE.blink', 'musl/lib/ld-musl-x86_64.so.1', 'musl/LICENSE.musl'];
const posix = { skip: process.platform === 'win32' && 'baude uses POSIX owners and modes' };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-embedded-blink-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = new Map();
  const members = {};
  for (const rel of names) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const bytes = Buffer.from('fixture-' + rel);
    fs.writeFileSync(file, bytes);
    const key = 'blink/' + rel;
    files.set(key, new Uint8Array(bytes));
    members[key] = { len: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const vfs = { manifest: { role: 'builder', members }, files };
  const guest = path.join(root, '2.1.353');
  fs.writeFileSync(guest, 'guest');
  const env = { CLODE_STATE_ROOT: root, HOME: root };
  const run = () => prepare(guest, 'baude', env, { checkInput: () => null, vfs });
  return { root, vfs, env, guest, run };
}

test('bootstrap stages only the four explicit native Blink inputs', t => {
  const { root } = fixture(t);
  const env = { CLODE_BLINK_BUNDLE: root };
  assert.equal(blinkBundleInputs({}, true), undefined);
  assert.equal(blinkBundleInputs(env, false), undefined);
  assert.equal(blinkBundleInputs({ ...env, CLODE_TARGET_TEMPLATE: 'foreign' }, true), undefined);
  assert.throws(() => blinkBundleInputs({ CLODE_BLINK_BUNDLE: 'relative' }, true), /absolute/);
  fs.writeFileSync(path.join(root, 'private.so'), 'private');
  assert.deepEqual(blinkBundleInputs(env, true), names.map(rel => ({ name: 'blink/' + rel, file: path.join(root, rel) })));
  fs.unlinkSync(path.join(root, 'LICENSE.blink'));
  assert.throws(() => blinkBundleInputs(env, true), /LICENSE.blink/);
});

test('a clean builder uses its own runtime, verifies the cache and repairs damaged bytes', posix, async t => {
  const { run, root, vfs } = fixture(t);
  const out = await run();
  assert.ok(fs.readFileSync(out).subarray(0, 13).equals(Buffer.from('fixture-blink')));
  const kits = path.join(root, 'share', 'clode', 'blink-bundles');
  const entries = fs.readdirSync(kits);
  assert.equal(entries.length, 1);
  const dir = path.join(kits, entries[0]);
  assert.equal(embeddedBlink({ CLODE_STATE_ROOT: root }, vfs).root, dir);
  for (const d of [kits, dir, path.join(dir, 'musl'), path.join(dir, 'musl', 'lib')]) assert.equal(fs.statSync(d).mode & 0o777, 0o700);
  for (const name of names) {
    const file = path.join(dir, name);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(vfs.files.get('blink/' + name)));
    assert.equal(fs.statSync(file).mode & 0o777, name.includes('LICENSE') ? 0o600 : 0o700);
  }
  const blink = path.join(dir, 'blink');
  const ino = fs.statSync(blink).ino;
  await run();
  assert.equal(fs.statSync(blink).ino, ino);
  fs.writeFileSync(blink, 'corrupt-blink');
  await run();
  assert.equal(fs.readFileSync(blink, 'utf8'), 'fixture-blink');
  const victim = path.join(root, 'victim');
  fs.writeFileSync(victim, 'untouched');
  fs.unlinkSync(blink);
  fs.symlinkSync(victim, blink);
  await assert.rejects(run(), /unsafe/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');
});

test('a corrupt or incomplete embedded kit never falls through to loose files', posix, async t => {
  const { root, run, vfs } = fixture(t);
  const data = path.join(root, 'share', 'clode');
  for (const rel of names) {
    const p = path.join(data, 'blink', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'loose');
  }
  vfs.files.get('blink/blink')[0] ^= 1;
  await assert.rejects(run(), /integrity/);
  vfs.files.get('blink/blink')[0] ^= 1;
  vfs.files.delete('blink/musl/LICENSE.musl');
  await assert.rejects(run(), /integrity/);
  assert.ok(!fs.existsSync(path.join(data, 'blink-bundles')));
});

test('a builder rejects a redirected runtime cache before writing any members', posix, async t => {
  const { root, run } = fixture(t);
  const data = path.join(root, 'share', 'clode');
  fs.mkdirSync(data, { recursive: true });
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.symlinkSync(outside, path.join(data, 'blink-bundles'));
  await assert.rejects(run(), /unsafe/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('an upgraded builder refreshes a cached baude after a same-length loader replacement', posix, async t => {
  const { run, vfs } = fixture(t);
  const before = fs.readFileSync(await run());
  const key = 'blink/musl/lib/ld-musl-x86_64.so.1';
  const loader = vfs.files.get(key);
  loader[0] ^= 1;
  vfs.manifest.members[key].sha256 = createHash('sha256').update(loader).digest('hex');
  const after = fs.readFileSync(await run());
  assert.equal(before.length, after.length);
  assert.notDeepEqual(before, after);
  assert.ok(after.includes(loader));
});

test('no embedded executables are written under a world-writable data directory', posix, async t => {
  const { root, run } = fixture(t);
  const data = path.join(root, 'share', 'clode');
  fs.mkdirSync(data, { recursive: true });
  fs.chmodSync(data, 0o777);
  await assert.rejects(run(), /unsafe/);
  assert.ok(!fs.existsSync(path.join(data, 'blink-bundles')));
});

test('a redirected musl directory cannot move a staged loader outside the private kit', posix, async t => {
  const { env, root, vfs, run } = fixture(t);
  const kit = embeddedBlink(env, vfs);
  assert.equal(kit.loader, path.join(kit.root, 'musl', 'lib', 'ld-musl-x86_64.so.1'));
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.rmSync(path.join(kit.root, 'musl'), { recursive: true });
  fs.symlinkSync(outside, path.join(kit.root, 'musl'));
  await assert.rejects(run(), /unsafe/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('a shared home keeps different host runtimes in separate output directories', posix, async t => {
  const { run, vfs, env } = fixture(t);
  const first = await run();
  const original = fs.readFileSync(first);
  const key = 'blink/blink';
  const blink = vfs.files.get(key);
  blink[0] ^= 1;
  vfs.manifest.members[key].sha256 = createHash('sha256').update(blink).digest('hex');
  const second = await run();
  assert.notEqual(first, second);
  assert.deepEqual(fs.readFileSync(first), original);
  assert.notDeepEqual(fs.readFileSync(second), original);
  assert.equal(path.dirname(second), baudeOutputDir(env, vfs));
  assert.equal(path.dirname(path.dirname(second)), baudeOutputDir(env, null));
  assert.equal(path.basename(path.dirname(second)), path.basename(embeddedBlink(env, vfs).root));
});

test('prune only removes old versions of this kit and counts all hosts when keeping payloads', posix, async t => {
  const { root, env, vfs } = fixture(t);
  const { readTrailerFromFile } = require('../../libexec/baude-blobulate.cjs');
  const inputs = path.join(root, 'inputs');
  fs.mkdirSync(inputs);
  async function three(label) {
    const outputs = [];
    for (const version of ['2.1.353', '2.1.354', '2.1.355']) {
      const guest = path.join(inputs, version);
      fs.writeFileSync(guest, label + version);
      outputs.push(await prepare(guest, 'baude', env, { vfs, checkInput: () => null }));
    }
    return outputs;
  }
  const other = await three('other');
  const key = 'blink/blink';
  const blink = vfs.files.get(key);
  blink[0] ^= 1;
  vfs.manifest.members[key].sha256 = createHash('sha256').update(blink).digest('hex');
  const current = await three('current');
  const cache = baudeUnpackDir(env);
  const payload = exe => path.join(cache, readTrailerFromFile(exe).sha256);
  const currentOld = payload(current[0]);
  const remoteTmp = path.join(cache, '.tmp.' + readTrailerFromFile(other[0]).sha256 + '.other');
  for (const p of [...other.map(payload), ...current.map(payload), remoteTmp]) fs.mkdirSync(p, { recursive: true });
  const removed = pruneVersions(inputs, { env, vfs, inUse: () => false });
  assert.ok(removed.includes(current[0]));
  assert.ok(removed.includes(currentOld));
  assert.ok(fs.existsSync(remoteTmp));
  for (const exe of [...other, ...current.slice(1)]) {
    assert.ok(fs.existsSync(exe));
    assert.ok(fs.existsSync(payload(exe)));
  }
});

test('a linked output directory cannot redirect kit publication or pruning', posix, async t => {
  const { root, env, vfs, run } = fixture(t);
  const dir = baudeOutputDir(env, vfs);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.symlinkSync(outside, dir);
  await assert.rejects(run(), /unsafe/);
  assert.throws(() => pruneVersions(path.join(root, 'inputs'), { env, vfs, inUse: () => false }), /unsafe/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('a bundled launcher refuses a link in place of a cached executable', posix, async t => {
  const { root, run } = fixture(t);
  const out = await run();
  const elsewhere = path.join(root, 'elsewhere');
  fs.renameSync(out, elsewhere);
  fs.symlinkSync(elsewhere, out);
  await assert.rejects(run(), /unsafe/);
  assert.ok(fs.lstatSync(out).isSymbolicLink());
});
