'use strict';
// forced-win32: spawn-injected: the builder, scheduler and supervisor calls use test doubles
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sha = x => createHash('sha256').update(x).digest('hex');
const NO_POSIX = process.platform === 'win32' ? 'POSIX-only lift tooling (uid/mode 0700 checks)' : false;

test('only a completed matching translation switches the selected version', { skip: NO_POSIX }, t => {
  const { choose, finish } = require('../../../tools/lift/switch.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'switch-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const opts = { work: path.join(tmp, 'work'), build: tmp, stage: tmp, target: 'netbsd-arm64' };
  const manifest = path.join(tmp, 'translator.manifest');
  fs.writeFileSync(manifest, 'tool');
  const versions = ['2.1.354', '2.1.353'].map(version => {
    const file = path.join(tmp, version);
    fs.writeFileSync(file, version, { mode: 0o700 });
    return { version, path: file };
  });
  const [next, old] = versions;
  const stage = v => fs.writeFileSync(path.join(tmp, v.version + '-' + sha(v.version) + '.map'),
    sha(v.version) + '\nfunctions-v1\n100 102 1\n');
  const select = overrides => choose(versions, { ...opts, ...overrides });
  assert.equal(select(), null);
  stage(old);
  const make = flags => fs.writeFileSync(flags['--out'], 'verified', { mode: 0o600 });
  finish(old, opts, make);
  assert.equal(select().selected, old);
  assert.equal(select({ latest: true }), null);
  const src = path.dirname(select().env.BLINK_LIFT);
  const wrong = sha(select().env.BLINK_LIFT_EXPECTED.replaceAll(':', '') + 'linux-x64');
  fs.cpSync(src, path.join(opts.work, wrong), { recursive: true });
  assert.equal(select({ target: 'linux-amd64' }), null);
  assert.equal(select({ disabled: true }), null);
  stage(next);
  assert.throws(() => finish(next, opts, flags => { make(flags); throw new Error('interrupted'); }), /interrupted/);
  assert.equal(select().selected, old);
  finish(next, opts, make);
  finish(next, opts, () => assert.fail('unexpected repeat'));
  assert.equal(select().selected, next);
  assert.equal(select().env.BLINK_LIFT_EXPECTED.split(':')[0], sha(next.version));
  fs.writeFileSync(manifest, 'different');
  assert.equal(select(), null);
  fs.writeFileSync(manifest, 'tool');
  fs.writeFileSync(next.path, 'changed');
  assert.equal(select().selected, old);
  fs.writeFileSync(next.path, next.version);
  fs.writeFileSync(select().env.BLINK_LIFT, 'corrupt');
  assert.equal(select().selected, old);
});

test('checkout schedules a missing translation without waiting or sharing its terminal', { skip: NO_POSIX }, async t => {
  const { schedule, worker, supervise } = require('../../../tools/lift/background.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bg-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const v = { version: '2.1.353', path: path.relative(process.cwd(), path.join(tmp, 'guest')) };
  fs.writeFileSync(v.path, 'guest');
  fs.writeFileSync(path.join(tmp, 'translator.manifest'), 'tool');
  const opts = { target: 'linux-amd64', stage: tmp, work: tmp, build: tmp, scheduler: '/test/big-job' };
  let calls = 0, unrefs = 0, request;
  const spawn = (file, args, options) => {
    assert.equal(file, process.execPath);
    assert.equal(args.at(-2), '--supervise');
    assert.equal(options.detached, true);
    assert.equal(options.stdio[0], 'ignore');
    assert.ok(fs.fstatSync(options.stdio[2]).isFile());
    request = args.at(-1);
    assert.ok(path.isAbsolute(JSON.parse(request).v.path));
    calls++;
    return { once() {}, unref() { unrefs++; } };
  };
  assert.equal(schedule(v, opts, spawn), false);
  fs.writeFileSync(path.join(tmp, v.version + '-' + sha('guest') + '.map'),
    sha('guest') + '\nfunctions-v1\n100 101 1\n');
  assert.equal(schedule(v, { ...opts, disabled: true }, spawn), false);
  assert.equal(schedule(v, opts, spawn), true);
  assert.equal(schedule(v, opts, spawn), false);
  assert.equal(calls, 1);
  assert.equal(unrefs, 1);
  assert.throws(() => supervise(request, (file, args) => {
    assert.equal(file, opts.scheduler);
    assert.equal(args.at(-3), process.execPath);
    return { status: 75 };
  }), /75/);
  assert.equal(schedule(v, opts, spawn), true);
  fs.writeFileSync(v.path, 'changed');
  await assert.rejects(worker(request), /changed/);
  fs.writeFileSync(v.path, 'guest');
  assert.equal(schedule(v, opts, spawn), true);
  await assert.rejects(worker(request, () => { throw new Error('failed'); }), /failed/);
  assert.equal(schedule(v, opts, spawn), true);
  await worker(request, flags => fs.writeFileSync(flags['--out'], 'done'));
  assert.equal(schedule(v, opts, spawn), false);
  assert.equal(calls, 4);
});

test('first batch serves a fresh install and never displaces an older completed release', { skip: NO_POSIX }, t => {
  const { choose, finish, prepareBatches } = require('../../../tools/lift/switch.cjs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'batches-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const opts = { work: tmp, build: tmp, stage: tmp, target: 'linux-amd64' };
  fs.writeFileSync(path.join(tmp, 'translator.manifest'), 'tool');
  const versions = ['2.1.354', '2.1.353'].map(version => {
    const file = path.join(tmp, version);
    fs.writeFileSync(file, version);
    const rows = Array.from({length: 65}, (_, i) => (i + 1) + ' ' + (i + 2) + ' 1\n').join('');
    fs.writeFileSync(file + '-' + sha(version) + '.map', sha(version) + '\nfunctions-v1\n' + rows);
    return { version, path: file };
  });
  const [next, old] = versions;
  let batches = 0;
  assert.throws(() => prepareBatches(next, opts, (flags, run, prefix) => {
    if (prefix) {
      batches++;
      fs.writeFileSync(flags['--out'], 'early');
    } else {
      assert.equal(choose([next], opts).partial, true);
      throw new Error('interrupted');
    }
  }), /interrupted/);
  assert.equal(batches, 1);
  const { launchChoice } = require('../../../tools/lift/background.cjs');
  let queued;
  const resume = () => launchChoice([next], { CLODE_LIFT_BACKGROUND: '1', CLODE_LIFT_TRUST_STAT: '1' },
    opts, v => { queued = v; });
  const early = resume();
  assert.ok(early.partial);
  assert.equal(early.env.BLINK_LIFT_ID_CACHE, path.join(path.dirname(early.env.BLINK_LIFT), 'guest.id'));
  assert.equal(queued, next);
  queued = undefined;
  const complete = (flags, run, prefix) => {
    assert.ok(!prefix);
    fs.writeFileSync(flags['--out'], 'complete');
  };
  finish(old, opts, complete);
  assert.equal(choose(versions, opts).selected, old);
  assert.equal(choose([next], opts).partial, true);
  prepareBatches(next, opts, complete);
  assert.equal(choose(versions, opts).selected, next);
  assert.ok(!choose(versions, opts).partial);
  const ready = resume();
  assert.equal(ready.selected, next);
  assert.equal(ready.env.BLINK_LIFT_ID_CACHE, path.join(path.dirname(ready.env.BLINK_LIFT), 'guest.id'));
  assert.notEqual(ready.env.BLINK_LIFT_ID_CACHE, early.env.BLINK_LIFT_ID_CACHE);
  for (const override of ['', path.join(tmp, 'custom')]) {
    const choice = launchChoice([next], { CLODE_LIFT_TRUST_STAT: '1', BLINK_LIFT_ID_CACHE: override }, opts);
    assert.ok(!Object.hasOwn(choice.env, 'BLINK_LIFT_ID_CACHE'));
  }
  assert.equal(launchChoice([next], {}, { ...opts, disabled: true }), null);
  assert.equal(queued, undefined);
});

test('trusted local launch memo reuses stable files only and keeps receipt checks live', { skip: NO_POSIX }, t => {
  const { finish } = require('../../../tools/lift/switch.cjs');
  const { launchChoice } = require('../../../tools/lift/background.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'launch-memo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const opts = { work: root, stage: root, build: root, target: 'linux-amd64' };
  const v = { path: path.join(root, 'guest'), version: '2.1.353' };
  const loader = path.join(root, 'loader');
  fs.writeFileSync(v.path, 'guest');
  fs.writeFileSync(loader, 'loader');
  fs.writeFileSync(path.join(root, 'translator.manifest'), 'tool');
  fs.writeFileSync(path.join(root, v.version + '-' + sha('guest') + '.map'),
    sha('guest') + '\nfunctions-v1\n100 101 1\n');
  const lib = finish(v, opts, flags => fs.writeFileSync(flags['--out'], 'library')).BLINK_LIFT;
  const receipt = path.join(path.dirname(lib), 'receipt');
  const valid = fs.readFileSync(receipt);
  // Simulate stable high-resolution storage independently of the test host.
  // Only ctime changes on an in-place rewrite with mtime restored.
  const stamps = new Map([[v.path, 1000000001n], [loader, 1000000001n], [lib, 1000000001n]]);
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (file, options) => {
    const st = lstat(file, options);
    if (options?.bigint && stamps.has(file)) {
      st.mtimeNs = 1000000001n;
      st.ctimeNs = stamps.get(file);
    }
    return st;
  });
  const records = () => fs.readdirSync(root).filter(name => name.startsWith('.digest-'));
  const select = env => launchChoice([v], env, opts);
  const trusted = { CLODE_LIFT_TRUST_STAT: '1' };
  assert.equal(select({}).payloadHash, undefined);
  assert.equal(select({}).env.BLINK_LIFT_ID_CACHE, undefined);
  assert.equal(select({ ...trusted, CLODE_LIFT_VERIFY: '1' }).payloadHash, undefined);
  assert.deepEqual(records(), []);
  const first = select(trusted);
  assert.equal(first.payloadHash(loader, v.path), sha('loaderguest'));
  const second = select(trusted);
  assert.equal(second.payloadHash(loader, v.path), sha('loaderguest'));
  assert.equal(records().length, 3);
  fs.writeFileSync(receipt, 'wrong');
  assert.equal(select(trusted), null);
  fs.writeFileSync(receipt, valid);
  fs.writeFileSync(loader, 'LOADER');
  stamps.set(loader, 1000000002n);
  assert.equal(select(trusted).payloadHash(loader, v.path), sha('LOADERguest'));
  const original = fs.statSync(v.path);
  fs.writeFileSync(v.path, 'GUEST');
  fs.utimesSync(v.path, original.atime, original.mtime);
  stamps.set(v.path, 1000000002n);
  assert.equal(select(trusted), null);
  fs.writeFileSync(v.path, 'guest');
  stamps.set(v.path, 1000000003n);
  assert.ok(select(trusted));
  fs.writeFileSync(lib, 'LIBRARY');
  stamps.set(lib, 1000000002n);
  assert.equal(select(trusted), null);
});

test('private launch digest records miss on changes, corruption and insecure permissions', { skip: NO_POSIX }, t => {
  const { launchDigest } = require('../../../tools/lift/switch.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'digest-memo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'input');
  fs.writeFileSync(file, 'file');
  let calls = 0;
  const hash = () => { calls++; return sha(fs.readFileSync(file)); };
  // Model an older high-resolution stamp even on coarse test volumes.
  let clock = 1000000001n;
  const stat = name => {
    const st = fs.lstatSync(name, { bigint: true });
    st.ctimeNs = clock;
    return st;
  };
  const get = () => launchDigest(root, [file], hash, stat);
  assert.equal(get(), sha('file'));
  assert.equal(get(), sha('file'));
  assert.equal(calls, 1);
  const record = path.join(root, fs.readdirSync(root).find(n => n.startsWith('.digest-')));
  assert.equal(fs.statSync(record).mode & 0o777, 0o600);
  fs.chmodSync(record, 0o644);
  get();
  assert.equal(calls, 2);
  fs.writeFileSync(record, 'corrupt');
  get();
  assert.equal(calls, 3);
  fs.unlinkSync(record);
  fs.symlinkSync(file, record);
  get();
  assert.equal(calls, 4);
  assert.equal(fs.readFileSync(file, 'utf8'), 'file');
  fs.unlinkSync(file);
  fs.writeFileSync(file, 'next');
  clock++;
  assert.equal(get(), sha('next'));
  assert.equal(calls, 5);
  for (const stamp of [1000000000n, BigInt(Date.now()) * 1000000n, undefined]) {
    clock = stamp;
    const before = calls;
    get();
    get();
    assert.equal(calls - before, 2);
  }
});
