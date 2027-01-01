'use strict';
// baude-blobulate.test.cjs — the JS half of the one-file baude: libexec/baude-blobulate.cjs writes
// Blink ‖ loader ‖ claude ‖ 96-byte trailer, and readTrailer reads the trailer back. The C half (patch 0005,
// blink/baude.c) reads the same layout; test/runtimes/blink/baude-unpack.test.cjs runs the two together. The golden below pins
// the layout byte for byte, so neither side can drift alone.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { blobulateBaude, readTrailer, TRAILER_SIZE } = require('../../../libexec/baude-blobulate.cjs');

function tmpdir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-blobulate-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

// Fixed inputs: a 5-byte "blink", a 3-byte "loader", a 4-byte "claude".
function fixedInputs(d) {
  const p = (n, s) => { const f = path.join(d, n); fs.writeFileSync(f, s); return f; };
  return { blink: p('blink', 'BLINK'), loader: p('loader', 'LDR'), claude: p('claude', 'CLDE'), version: '2.1.353' };
}

// The trailer of fixedInputs, written out by hand (not computed, so the golden cannot follow the code):
// magic 'BAUDE01\0'; payloadOffset 5; loaderLen 3; claudeLen 4 (each u64 LE); sha256('LDRCLDE') (from
// `printf LDRCLDE | shasum -a 256`); version '2.1.353' NUL-padded to 24; reserved 0.
const GOLDEN_SHA = 'e1b69ef6d3fe92d300ba6434aec5783f2591c5d562939803ede1058effc8a39b';
const GOLDEN = [
  '4241554445303100', '0500000000000000', '0300000000000000', '0400000000000000',
  GOLDEN_SHA,
  '322e312e333533' + '0000000000000000000000000000000000',
  '0000000000000000',
].join('');

test('trailer-golden', async (t) => {
  const d = tmpdir(t);
  const out = path.join(d, 'baude');
  const r = await blobulateBaude({ ...fixedInputs(d), out });
  const bytes = fs.readFileSync(out);
  assert.strictEqual(TRAILER_SIZE, 96);
  assert.strictEqual(bytes.length, 5 + 3 + 4 + 96);
  assert.strictEqual(bytes.subarray(0, 12).toString('latin1'), 'BLINKLDRCLDE');
  assert.strictEqual(bytes.subarray(-96).toString('hex'), GOLDEN);
  assert.strictEqual(r.sha256, GOLDEN_SHA);
  assert.strictEqual(r.out, out);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(out).mode & 0o777, 0o755);
});

test('trailer-roundtrip', async (t) => {
  const d = tmpdir(t);
  const out = path.join(d, 'baude');
  // Inputs larger than one copy chunk, so the streaming path is exercised across chunk boundaries.
  // Deterministic bytes (no RNG): every byte value appears, and the pattern does not repeat on a chunk boundary.
  const big = new Uint8Array(3 * 1024 * 1024 + 7);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >>> 8)) & 0xff;
  fs.writeFileSync(path.join(d, 'claude'), big);
  fs.writeFileSync(path.join(d, 'loader'), 'loader-bytes');
  fs.writeFileSync(path.join(d, 'blink'), 'blink-bytes!');
  const r = await blobulateBaude({
    blink: path.join(d, 'blink'), loader: path.join(d, 'loader'), claude: path.join(d, 'claude'),
    version: '2.1.353', out,
  });
  const tr = readTrailer(new Uint8Array(fs.readFileSync(out)));
  assert.deepStrictEqual(tr, {
    payloadOffset: 12, loaderLen: 12, claudeLen: big.length, sha256: r.sha256, version: '2.1.353',
  });
  const expect = crypto.createHash('sha256').update('loader-bytes').update(big).digest('hex');
  assert.strictEqual(r.sha256, expect);
});

test('readTrailer on a file with no trailer is null', async (t) => {
  assert.strictEqual(readTrailer(new Uint8Array(0)), null);
  assert.strictEqual(readTrailer(new Uint8Array(200)), null);
  const d = tmpdir(t);
  const out = path.join(d, 'baude');
  await blobulateBaude({ ...fixedInputs(d), out });
  const bytes = new Uint8Array(fs.readFileSync(out));
  // Truncated: the magic is gone from where the trailer should be.
  assert.strictEqual(readTrailer(bytes.subarray(0, bytes.length - 1)), null);
  // Magic intact but the lengths no longer add up to the file size (an extra byte prepended).
  const longer = new Uint8Array(bytes.length + 1); longer.set(bytes, 1);
  assert.strictEqual(readTrailer(longer), null);
  // Nonzero reserved field.
  const bad = bytes.slice(); bad[bad.length - 1] = 1;
  assert.strictEqual(readTrailer(bad), null);
});

test('a version longer than 24 bytes is refused', async (t) => {
  const d = tmpdir(t);
  await assert.rejects(blobulateBaude({ ...fixedInputs(d), version: 'x'.repeat(25), out: path.join(d, 'o') }),
    /version/);
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['blink', 'claude', 'loader']);
});

test('blobulate-atomic: a write failing midway leaves neither out nor a .tmp file', async (t) => {
  const d = tmpdir(t);
  const out = path.join(d, 'baude');
  const real = fs.writeSync;
  let calls = 0;
  fs.writeSync = function (...args) {
    if (++calls === 2) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return real.apply(this, args);
  };
  try {
    await assert.rejects(blobulateBaude({ ...fixedInputs(d), out }), /ENOSPC/);
  } finally { fs.writeSync = real; }
  assert.ok(calls >= 2, 'the stub was reached');
  assert.strictEqual(fs.existsSync(out), false);
  assert.deepStrictEqual(fs.readdirSync(d).filter((n) => n.includes('.tmp')), []);
});

test('blobulate-atomic: an existing out is replaced whole, not rewritten in place', async (t) => {
  const d = tmpdir(t);
  const out = path.join(d, 'baude');
  fs.writeFileSync(out, 'old');
  const real = fs.writeSync;
  fs.writeSync = () => { throw new Error('EIO'); };
  try {
    await assert.rejects(blobulateBaude({ ...fixedInputs(d), out }), /EIO/);
  } finally { fs.writeSync = real; }
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'old');
});

// A rename that fails (here: `out` is a non-empty directory) comes after the output fd was closed. The cleanup must
// not close it again: by then the number may belong to another file this process opened, which a second close would
// shut out from under its owner. Every fd is closed exactly once, and the temp file is still removed.
test('blobulate-atomic: a failed rename closes the output fd once and removes the temp file', async (t) => {
  const d = tmpdir(t);
  const out = path.join(d, 'baude');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'occupied'), '');
  // fd numbers are reused (each input is opened and closed in turn), so what is tracked is which are open now.
  const realOpen = fs.openSync;
  const realClose = fs.closeSync;
  const open = new Set();
  const notOpen = [];
  let closes = 0;
  fs.openSync = function (...args) { const fd = realOpen.apply(this, args); open.add(fd); return fd; };
  fs.closeSync = function (fd) {
    closes++;
    if (!open.delete(fd)) notOpen.push(fd);
    return realClose.call(this, fd);
  };
  try {
    await assert.rejects(blobulateBaude({ ...fixedInputs(d), out }), (e) => ['EISDIR', 'ENOTEMPTY', 'EEXIST',
      'EPERM'].includes(e.code));
  } finally { fs.openSync = realOpen; fs.closeSync = realClose; }
  assert.ok(closes >= 4, 'the stubs saw the opens and closes');
  assert.deepStrictEqual(notOpen, [], 'closed an fd that was not open');
  assert.deepStrictEqual([...open], [], 'left an fd open');
  assert.deepStrictEqual(fs.readdirSync(d).filter((n) => n.includes('.tmp')), []);
  assert.deepStrictEqual(fs.readdirSync(out), ['occupied']);
});

test('native builder streams payload bytes through tjs:hashing during assembly and reuse', async t => {
  const prev = globalThis.__clodeTjsHashing;
  t.after(() => {
    if (prev === undefined) delete globalThis.__clodeTjsHashing;
    else globalThis.__clodeTjsHashing = prev;
  });
  const calls = [];
  globalThis.__clodeTjsHashing = { createHash(name) {
    const h = crypto.createHash(name);
    const chunks = [];
    calls.push(chunks);
    return {
      update(bytes) { chunks.push(bytes.length); h.update(bytes); },
      bytes() { return new Uint8Array(h.digest()); },
    };
  } };
  const d = tmpdir(t);
  const inputs = fixedInputs(d);
  const out = path.join(d, 'baude');
  const { payloadHash } = require('../../../libexec/baude-blobulate.cjs');
  assert.strictEqual((await blobulateBaude({ ...inputs, out })).sha256, GOLDEN_SHA);
  assert.strictEqual(payloadHash(inputs.loader, inputs.claude), GOLDEN_SHA);
  assert.deepStrictEqual(calls, [[3, 4], [3, 4]]);
});
