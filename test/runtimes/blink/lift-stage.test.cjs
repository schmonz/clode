'use strict';
// forced-win32: spawn-injected: every producer is supplied by the test and file URLs use local fixtures
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const sha = text => createHash('sha256').update(text).digest('hex');
const NO_POSIX = process.platform === 'win32' ? 'POSIX-only lift tooling (uid/mode 0700 checks)' : false;

test('release staging checks versions, preserves working maps and keeps only numeric data', { skip: NO_POSIX }, async t => {
  const { stage } = require('../../../tools/lift/stage.cjs');
  const top = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stage-test-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const root = path.join(top, 'stage');
  const release = path.join(top, '1.2.3');
  const platform = 'linux-x64-musl';
  const file = path.join(release, platform, 'claude');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const channel = v => fs.writeFileSync(path.join(top, 'latest'), v);
  const manifest = checksum => fs.writeFileSync(path.join(release, 'manifest.json'),
    JSON.stringify({ platforms: { [platform]: { checksum } } }));
  const invoke = producer => stage('blink', 'build', root, 'latest',
    { CLODE_RELEASES_URL: pathToFileURL(top).href }, producer);
  const paths = [];
  function fake(blink, build, guest, digest, version) {
    paths.push(guest);
    assert.equal(version, '1.2.3');
    assert.equal(sha(fs.readFileSync(guest)), digest);
    return digest + '\nfunctions-v1\n100 101 1\n';
  }
  channel('1.2.3/other');
  await assert.rejects(invoke(fake), /version/);
  channel('1.2.3\n');
  manifest('no digest');
  await assert.rejects(invoke(fake), /checksum/);
  manifest(sha('one'));
  fs.writeFileSync(file, 'two');
  await assert.rejects(invoke(fake), /checksum/);
  assert.equal(paths.length, 0);
  fs.writeFileSync(file, 'one');
  fs.chmodSync(root, 0o755);
  fs.mkdirSync(path.join(top, 'private', 'leaf'), { recursive: true, mode: 0o700 });
  fs.symlinkSync(path.join(top, 'private', 'leaf'), path.join(root, 'link'));
  await assert.rejects(stage('blink', 'build', root + '/link/..', 'latest',
    { CLODE_RELEASES_URL: pathToFileURL(top).href }, fake), /private staging/);
  fs.unlinkSync(path.join(root, 'link'));
  fs.chmodSync(root, 0o700);
  const first = await invoke(fake);
  assert.equal(path.basename(first), '1.2.3-' + sha('one') + '.map');
  const previous = fs.readFileSync(first, 'utf8');
  assert.equal(await invoke(fake), first);
  assert.equal(paths.length, 1);
  manifest(sha('two'));
  fs.writeFileSync(file, 'two');
  await assert.rejects(invoke((b, dir, guest) => { paths.push(guest); throw new Error('failed'); }), /failed/);
  await assert.rejects(invoke(() => previous), /invalid map/);
  await assert.rejects(invoke(() => 'private'), /invalid map/);
  assert.deepEqual(fs.readdirSync(root), [path.basename(first)]);
  const [a, b] = await Promise.all([invoke(fake), invoke(fake)]);
  assert.equal(paths.length, 4);
  assert.equal(a, b);
  assert.notEqual(a, first);
  assert.equal(fs.readFileSync(first, 'utf8'), previous);
  assert.equal(fs.readdirSync(root).length, 2);
  for (const name of paths) assert.ok(!fs.existsSync(path.dirname(name)));
  fs.writeFileSync(a, 'partial');
  await assert.rejects(invoke(fake), /invalid map/);
});

test('private watcher queues one delivery at a time and recovers after an unavailable release', { skip: NO_POSIX }, async t => {
  const { watch } = require('../../../tools/lift/watch.cjs');
  const { stage } = require('../../../tools/lift/stage.cjs');
  const { mirror } = require('../../../tools/lift/deliver.cjs');
  const top = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'watch-test-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const root = path.join(top, 'stage');
  const dest = path.join(top, 'mirror');
  const args = ['blink', 'build', root, dest, 'latest'];
  const env = { CLODE_RELEASES_URL: pathToFileURL(top).href };
  const abort = new AbortController();
  const warnings = [];
  let active = 0, calls = 0, waits = 0;
  const options = {
    signal: abort.signal, warn: message => warnings.push(message),
    async run(command, argv) {
      assert.equal(++active, 1);
      assert.equal(command, '/tools/big-job');
      assert.deepEqual(argv, ['--cpus', '2', '--minutes', '45', '--name', 'clode: private map latest',
        '--', process.execPath, require.resolve('../../../tools/lift/deliver.cjs'), ...args]);
      const version = ++calls === 1 ? '1.0.1' : '1.0.2';
      fs.writeFileSync(path.join(top, 'latest'), version);
      if (calls !== 2) {
        const dir = path.join(top, version);
        fs.mkdirSync(path.join(dir, 'linux-x64-musl'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'linux-x64-musl', 'claude'), version);
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
          platforms: { 'linux-x64-musl': { checksum: sha(version) } },
        }));
      }
      try {
        const src = await stage('blink', 'build', root, 'latest', env,
          () => sha(version) + '\nfunctions-v1\n100 101 1\n');
        mirror(src, dest);
        if (calls === 3) abort.abort();
      } finally { active--; }
    },
    async wait(ms) {
      assert.equal(ms, 900000);
      assert.equal(active, 0);
      assert.ok(++waits <= 2);
    },
  };
  await watch('/tools/big-job', args, options);
  assert.equal(calls, 3);
  assert.equal(waits, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /manifest/);
  for (const version of ['1.0.1', '1.0.2']) {
    const file = path.join(dest, version + '-' + sha(version) + '.map');
    assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), sha(fs.readFileSync(file)) + '\n');
  }
  await assert.rejects(watch('relative', args, options), /scheduler/);
});

test('watcher reports a refused slot, drains a pending job and wakes from sleep on shutdown', async () => {
  const { watch, deliver } = require('../../../tools/lift/watch.cjs');
  const args = ['blink', 'build', 'stage', 'mirror', 'stable'];
  const stop = new AbortController();
  let runs = 0;
  const warnings = [];
  let complete = false;
  await watch('/big-job', args, {
    signal: stop.signal, warn: msg => warnings.push(msg), wait: async () => {},
    async run(...command) {
      if (++runs > 2) { stop.abort(); throw new Error("unexpected extra cycle"); }
      await deliver(...command, () => {
        const job = new (require('node:events').EventEmitter)();
        if (runs === 2) stop.abort();
        setImmediate(() => {
          complete = runs === 2;
          job.emit('close', complete ? 0 : 75, null);
        });
        return job;
      });
    },
  });
  assert.ok(complete);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /stable.*75/);
  const asleep = new AbortController();
  await watch('/big-job', args, {
    signal: asleep.signal,
    async run() { setImmediate(() => asleep.abort()); },
  });
});
