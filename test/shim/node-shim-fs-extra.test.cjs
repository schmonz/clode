'use strict';
// Characterization for the phase-3 batch-added fs methods: appendFile(Sync),
// writeSync, write/read (cb), rmSync, mkdtempSync, chmod, symlink, link,
// fsync (best-effort). Runs the same program under HOST NODE and tjs+loader and
// compares. File paths live under a per-run temp dir so the two runs don't
// collide.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runLoader, skipUnlessTjs, hostMode, engineSpawn, LOADER, runFixture } = require('../lib/node-shim-helper.cjs');

const PROG = `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
(async () => {
  const o = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-fsx-'));
  o.push(['mkdtemp', fs.existsSync(dir), path.basename(dir).startsWith('shim-fsx-')]);
  const f = path.join(dir, 'a.txt');
  fs.writeFileSync(f, 'hello');
  fs.appendFileSync(f, ' world');
  o.push(['append', fs.readFileSync(f, 'utf8')]);
  const fd = fs.openSync(f, 'r+');
  const n = fs.writeSync(fd, Buffer.from('HELLO'), 0, 5, 0);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  o.push(['writeSync', n, fs.readFileSync(f, 'utf8')]);
  // fs.write string form (cb)
  const fd2 = fs.openSync(f, 'r+');
  const wn = await new Promise((res, rej) => fs.write(fd2, '!', 11, 'utf8', (e, bytes) => e ? rej(e) : res(bytes)));
  fs.closeSync(fd2);
  o.push(['write-cb', wn, fs.readFileSync(f, 'utf8')]);
  // fs.read (cb)
  const fd3 = fs.openSync(f, 'r');
  const buf = Buffer.alloc(5);
  const rn = await new Promise((res, rej) => fs.read(fd3, buf, 0, 5, 0, (e, bytes) => e ? rej(e) : res(bytes)));
  fs.closeSync(fd3);
  o.push(['read-cb', rn, buf.toString('utf8')]);
  // symlink + chmod via promises
  await fs.promises.symlink(f, path.join(dir, 'lnk'));
  o.push(['symlink', fs.lstatSync(path.join(dir, 'lnk')).isSymbolicLink()]);
  await fs.promises.chmod(f, 0o600);
  o.push(['chmod', (fs.statSync(f).mode & 0o777).toString(8)]);
  // hardlink via promises
  await fs.promises.link(f, path.join(dir, 'hard'));
  o.push(['hardlink', fs.readFileSync(path.join(dir, 'hard'), 'utf8') === fs.readFileSync(f, 'utf8')]);
  // appendFile cb + mkdtemp promise
  await new Promise((res, rej) => fs.appendFile(f, '?', (e) => e ? rej(e) : res()));
  o.push(['appendFileCb', fs.readFileSync(f, 'utf8').endsWith('?')]);
  const td = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'shim-fsx2-'));
  o.push(['mkdtemp-promise', fs.existsSync(td)]);
  // rmSync recursive + force
  fs.rmSync(path.join(dir, 'does-not-exist'), { force: true }); // must not throw
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(td, { recursive: true, force: true });
  o.push(['rmSync', fs.existsSync(dir)]);
  console.log(JSON.stringify(o));
})().catch((e) => { console.log('ERR ' + (e && e.stack || e)); process.exit(3); });
`;

test('fs batch methods: append/writeSync/write/read/symlink/chmod/link/rmSync/mkdtemp vs host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-fsx-drv-'));
  const f = path.join(dir, 'prog.cjs');
  fs.writeFileSync(f, PROG);
  const nodeOut = execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim();
  // The pinned shape (dir/td paths differ per run, so compare the structural
  // parts, not the absolute paths — mkdtemp booleans already assert prefix).
  const expected = JSON.stringify([
    ['mkdtemp', true, true], ['append', 'hello world'], ['writeSync', 5, 'HELLO world'],
    ['write-cb', 1, 'HELLO world!'], ['read-cb', 5, 'HELLO'], ['symlink', true],
    ['chmod', hostMode(0o600)], ['hardlink', true], ['appendFileCb', true], ['mkdtemp-promise', true],
    ['rmSync', false],
  ]);
  assert.strictEqual(nodeOut, expected, `host node output drifted:\n${nodeOut}`);
  const r = runLoader(f, [], { timeout: 30000 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), nodeOut, `tjs != node:\ntjs=${r.stdout}\nnode=${nodeOut}`);
});

function compareFixture(t, source, checkHost) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-fsx-drv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'fixture.cjs');
  fs.writeFileSync(entry, source);
  const want = runFixture(root, '@@FSX@@', process.execPath, [entry]);
  checkHost(want);
  const [cmd, argv] = engineSpawn(['run', LOADER, entry]);
  assert.deepStrictEqual(runFixture(root, '@@FSX@@', cmd, argv), want);
}

test('fs.exists invokes one boolean callback with host Node timing and path forms', (t) => {
  if (skipUnlessTjs(t)) return;
  compareFixture(t, `
    const assert = require('node:assert');
    const fs = require('node:fs');
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    const file = path.resolve('a # b.txt');
    fs.writeFileSync(file, 'contents');
    function sharedPath(value) {
      const source = Buffer.from(value);
      const view = new Uint8Array(new SharedArrayBuffer(source.length + 2), 1, source.length);
      view.set(source);
      return view;
    }
    function exists(p) {
      return new Promise((resolve) => {
        const events = [];
        fs.exists(p, function (found) {
          assert.strictEqual(arguments.length, 1);
          events.push(found);
          setImmediate(() => resolve(events));
        });
        events.push('returned');
      });
    }
    (async () => {
      const events = await exists(file);
      assert.deepEqual(events, ['returned', true]);
      const errors = [];
      for (const cb of [undefined, 'invalid']) {
        try { fs.exists(file, cb); }
        catch (e) { errors.push({ code: e.code, message: e.message }); }
      }
      let invalidCalls = 0;
      const sentinel = new Error('callback error');
      let propagated = false;
      try { fs.exists(Buffer.from(file + '\\0extra'), () => { invalidCalls++; throw sentinel; }); }
      catch (e) { propagated = e === sentinel; }
      console.log('@@FSX@@' + JSON.stringify({
        existing: events,
        missing: await exists(path.resolve('missing')),
        buffer: await exists(Buffer.from(file)),
        shared: await exists(sharedPath(file)),
        sharedNull: await exists(sharedPath(file + '\\0extra')),
        url: await exists(pathToFileURL(file)),
        invalid: await exists(undefined),
        nullByte: await exists(file + '\\0extra'),
        invalidCalls,
        propagated,
        errors,
      }));
    })().catch((e) => { console.error(e); process.exitCode = 1; });
  `, (want) => {
    assert.deepStrictEqual(want.existing, ['returned', true]);
    assert.deepStrictEqual(want.missing, ['returned', false]);
    assert.deepStrictEqual(want.buffer, ['returned', true]);
    assert.deepStrictEqual(want.shared, ['returned', true]);
    assert.deepStrictEqual(want.sharedNull, [false, 'returned']);
    assert.deepStrictEqual(want.url, ['returned', true]);
    assert.deepStrictEqual(want.invalid, [false, 'returned']);
    assert.deepStrictEqual(want.nullByte, [false, 'returned']);
    assert.strictEqual(want.invalidCalls, 1);
    assert.strictEqual(want.propagated, true);
    assert.deepStrictEqual(want.errors.map(({ code }) => code), ['ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_TYPE']);
  });
});

test('native byte access accepts a shared subview and rejects an embedded NUL', (t) => {
  if (skipUnlessTjs(t)) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-fsx-native-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'a.txt');
  fs.writeFileSync(file, 'contents');
  const entry = path.join(root, 'fixture.cjs');
  fs.writeFileSync(entry, `
    const assert = require('node:assert');
    const { constants } = require('node:fs');
    const { accessBytes } = globalThis.__tjs_fs_sync;
    const bytes = Buffer.from(process.argv[2]);
    const view = new Uint8Array(new SharedArrayBuffer(bytes.length + 2));
    view.set(bytes, 1);
    accessBytes(view.subarray(1, -1), constants.F_OK);
    assert.throws(() => accessBytes(view.subarray(1), constants.F_OK), TypeError);
    console.log('native byte access checked');
  `);
  const r = runLoader(entry, [file]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), 'native byte access checked');
});

test('fs.exists distinguishes a raw Buffer pathname from the UTF-8 replacement name', (t) => {
  if (skipUnlessTjs(t)) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-exists-bytes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const replacementOnly = path.join(root, 'replacement-only');
  const both = path.join(root, 'both');
  for (const stem of [replacementOnly, both]) fs.writeFileSync(stem + '\uFFFD', 'replacement');
  const raw = Buffer.concat([Buffer.from(both), Buffer.from([0xff])]);
  let supportsRaw = false;
  try {
    fs.writeFileSync(raw, 'raw bytes', { flag: 'wx' });
    supportsRaw = true;
  } catch (e) {
    // Filesystems that require UTF-8 (including APFS) can refuse the raw name.
    if (!['ECHARSET', 'EILSEQ', 'EINVAL', 'ENOENT', 'EPERM'].includes(e.code)) throw e;
    t.diagnostic(`filesystem refused creating the raw-byte filename (${e.code}); checked the replacement-only pair`);
  }

  const entry = path.join(root, 'fixture.cjs');
  fs.writeFileSync(entry, `
    const fs = require('node:fs');
    const exists = (p) => new Promise((resolve) => fs.exists(p, resolve));
    (async () => {
      const out = [];
      for (const stem of process.argv.slice(2)) {
        // The extra bytes check that access respects the view's offset and length.
        const bytes = Buffer.concat([Buffer.from('!' + stem), Buffer.from([0xff, 0x21])]);
        const replacement = Buffer.from('!' + stem + '\uFFFD!');
        out.push([await exists(bytes.subarray(1, -1)), await exists(replacement.subarray(1, -1))]);
      }
      console.log('@@FSX@@' + JSON.stringify(out));
    })().catch((e) => { console.error(e); process.exitCode = 1; });
  `);
  const args = supportsRaw ? [replacementOnly, both] : [replacementOnly];
  const want = runFixture(root, '@@FSX@@', process.execPath, [entry, ...args]);
  assert.deepStrictEqual(want, supportsRaw ? [[false, true], [true, true]] : [[false, true]]);
  const [cmd, argv] = engineSpawn(['run', LOADER, entry, ...args]);
  assert.deepStrictEqual(runFixture(root, '@@FSX@@', cmd, argv), want);
});

test('fs.rmSync only ignores ENOTDIR with recursive force and preserves the file parent', (t) => {
  if (skipUnlessTjs(t)) return;
  compareFixture(t, `
    const fs = require('node:fs');
    const path = require('node:path');
    const parent = 'parent.txt';
    const target = path.join(parent, 'child');
    fs.writeFileSync(parent, 'parent contents');
    const error = (e) => ({ code: e.code, errno: e.errno, syscall: e.syscall, path: e.path, message: e.message });
    (async () => {
      const sync = [];
      for (const recursive of [false, true]) {
        for (const force of [false, true]) {
          let result;
          try { result = fs.rmSync(target, { recursive, force }) === undefined ? 'undefined' : 'other'; }
          catch (e) { result = error(e); }
          sync.push({ recursive, force, result, parent: fs.readFileSync(parent, 'utf8') });
        }
      }
      let promises;
      try { await fs.promises.rm(target, { recursive: true, force: true }); }
      catch (e) { promises = error(e); }
      console.log('@@FSX@@' + JSON.stringify({ sync, promises, parent: fs.readFileSync(parent, 'utf8') }));
    })().catch((e) => { console.error(e); process.exitCode = 1; });
  `, (want) => {
    assert.strictEqual(want.sync.length, 4);
    assert.ok(want.sync.every((row) => row.parent === 'parent contents'));
    assert.strictEqual(want.parent, 'parent contents');
    if (process.platform === 'darwin' || process.platform === 'linux') {
      assert.deepStrictEqual(want.sync.map(({ result }) => result.code ?? result),
        ['ENOTDIR', 'ENOTDIR', 'ENOTDIR', 'undefined']);
      assert.strictEqual(want.promises.code, 'ENOTDIR');
    }
  });
});
