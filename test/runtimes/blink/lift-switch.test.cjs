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
  const resume = () => launchChoice([next], { CLODE_LIFT_BACKGROUND: '1' },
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
    const choice = launchChoice([next], { BLINK_LIFT_ID_CACHE: override }, opts);
    assert.ok(!Object.hasOwn(choice.env, 'BLINK_LIFT_ID_CACHE'));
  }
  assert.equal(launchChoice([next], {}, { ...opts, disabled: true }), null);
  assert.equal(queued, undefined);
});
