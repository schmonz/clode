'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { LIFT_TOOL, LIFT_GUEST, LIFT_NM, LIFT_BUNDLE, BLINK_BUILT } = process.env;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  assert.equal(r.signal, null, r.stderr);
  return r;
}

test('translator emits two register blocks and refuses unsupported inputs', t => {
  if (!LIFT_TOOL) return t.skip('set LIFT_TOOL and LIFT_GUEST to test the translator');
  assert.ok(LIFT_GUEST);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-translate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const guest = fs.readFileSync(LIFT_GUEST);
  const nm = run(LIFT_NM || 'nm', [LIFT_GUEST]);
  assert.equal(nm.status, 0, nm.stderr);
  const pcs = ['prefix', 'access', 'resume', 'return'].map(name => {
    const line = nm.stdout.split('\n').find(line => line.endsWith(' L_' + name));
    assert.ok(line, name);
    return parseInt(line, 16);
  });
  const [prefix, access, resume, ret] = pcs;
  const map = path.join(dir, 'map');
  const text = digest(guest) + '\n' + prefix + ' ' + access + '\n' + resume + ' ' + ret + '\n';
  const out = path.join(dir, 'library.so');
  function build(data, target = 'linux-x64', input = LIFT_GUEST) {
    fs.writeFileSync(map, data);
    return run(LIFT_TOOL, [input, map, target, out]);
  }
  const short = path.join(dir, 'short');
  fs.writeFileSync(short, guest.subarray(0, 60));
  // A second mapping intersects one byte of the requested instruction.
  const ambiguous = Buffer.from(guest);
  const phoff = Number(guest.readBigUInt64LE(32));
  const count = guest.readUInt16LE(56);
  const spare = Array.from({ length: count }, (_, i) => phoff + 56 * i)
    .find(off => guest.readUInt32LE(off) === 0x6474e551); // GNU_STACK
  assert.ok(spare);
  ambiguous.fill(0, spare, spare + 56);
  ambiguous.writeUInt32LE(1, spare);
  ambiguous.writeUInt32LE(6, spare + 4);
  ambiguous.writeBigUInt64LE(BigInt(prefix + 1), spare + 16);
  ambiguous.writeBigUInt64LE(1n, spare + 40);
  const overlap = path.join(dir, 'overlap');
  fs.writeFileSync(overlap, ambiguous);
  for (const args of [
    [digest(ambiguous) + text.slice(64), 'linux-x64', overlap],
    [text, 'unknown'], [text.replace(/^./, 'x')], [text.slice(0, -1)],
    [digest(fs.readFileSync(short)) + text.slice(64), 'linux-x64', short],
    [digest(guest) + '\n1 6\n'], [text + resume + ' ' + ret + '\n'],
    [text.replace(String(resume), String(access - 1))],
    [text.replace(String(access), String(access - 1))],
    [digest(guest) + '\n' + access + ' ' + (access + 2) + '\n'],
  ]) {
    const r = build(...args);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /lift-tool:/);
    assert.ok(!fs.existsSync(out));
  }
  for (const [target, machine] of [['linux-x64', 62], ['netbsd-arm64', 183]]) {
    const r = build(text, target);
    assert.equal(r.status, 0, r.stderr);
    const library = fs.readFileSync(out);
    assert.equal(library.readUInt16LE(16), 3);
    assert.equal(library.readUInt16LE(18), machine);
    if (process.env.LIFT_EXPORT) {
      const d = path.join(process.env.LIFT_EXPORT, target);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'library.so'), library, { mode: 0o600 });
      fs.writeFileSync(path.join(d, 'guest'), guest, { mode: 0o700 });
      fs.writeFileSync(path.join(d, 'map'), text);
      fs.copyFileSync(path.join(path.dirname(LIFT_TOOL), 'translator.manifest'), path.join(d, 'translator.manifest'));
    }
    fs.unlinkSync(out);
  }
});

test('generated blocks run around the protected increment', t => {
  if (!LIFT_BUNDLE) return t.skip('set LIFT_BUNDLE to run generated code');
  assert.ok(BLINK_BUILT);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.resolve(LIFT_BUNDLE, name);
  const hashes = ['guest', 'map', 'translator.manifest'].map(name => digest(fs.readFileSync(file(name))));
  const [hash, ...pcs] = fs.readFileSync(file('map'), 'utf8').trim().split(/\s+/);
  assert.equal(hashes[0], hash);
  const [prefix, access, resume, ret] = pcs.map(n => Number(n).toString(16));
  const log = path.join(dir, 'blink.log');
  for (const arg of ['prefix', 'access']) {
    const output = 'faults=1 word=1 result=42\n';
    if (process.platform === 'linux' && process.arch === 'x64') {
      const r = run(file('guest'), [arg]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, output);
    }
    for (const mode of [['-m'], ['-m', '-j']]) {
      fs.writeFileSync(log, '');
      const r = run(path.resolve(BLINK_BUILT, 'blink'), [...mode, file('guest'), arg], {
        BLINK_LIFT: file('library.so'), BLINK_LIFT_EXPECTED: hashes.join(':'),
        BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, output);
      const lines = fs.readFileSync(log, 'utf8');
      assert.ok(lines.includes('lift: using ' + file('library.so')), lines);
      const want = ['lift-trace: ' + resume + ' ' + ret];
      if (arg === 'prefix') want.unshift('lift-trace: ' + prefix + ' ' + access);
      assert.deepEqual(lines.match(/lift-trace: .*/g), want);
    }
  }
  const changed = path.join(dir, 'changed');
  fs.copyFileSync(file('guest'), changed);
  fs.appendFileSync(changed, Buffer.from([1]));
  for (const [i, name] of ['guest', 'map', 'translator'].entries()) {
    const expected = [...hashes];
    if (i) expected[i] = '00'.repeat(32);
    fs.writeFileSync(log, '');
    const r = run(path.resolve(BLINK_BUILT, 'blink'), ['-m', i ? file('guest') : changed, 'prefix'], {
      BLINK_LIFT: file('library.so'), BLINK_LIFT_EXPECTED: expected.join(':'),
      BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'faults=1 word=1 result=42\n');
    const lines = fs.readFileSync(log, 'utf8');
    assert.ok(lines.includes('lift: not used: ' + name + ' identity mismatch'), lines);
    assert.doesNotMatch(lines, /lift-trace:|lift: using/);
  }
});
