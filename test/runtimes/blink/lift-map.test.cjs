'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { makeMap } = require('../../../tools/lift/map.cjs');
const sha = b => createHash('sha256').update(b).digest('hex');
const base = 0x30000000;
const guest = Buffer.alloc(512);
guest.write('7f454c46020101', 'hex');
guest.writeUInt16LE(2, 16);
guest.writeUInt16LE(62, 18);
guest.writeUInt32LE(1, 20);
guest.writeBigUInt64LE(64n, 32);
guest.writeUInt16LE(64, 52);
guest.writeUInt16LE(56, 54);
guest.writeUInt16LE(3, 56);
function segment(i, type, flags, off, va, size) {
  const at = 64 + 56 * i;
  guest.writeUInt32LE(type, at);
  guest.writeUInt32LE(flags, at + 4);
  for (const [field, value] of [[8, off], [16, va], [32, size], [40, size]])
    guest.writeBigUInt64LE(BigInt(value), at + field);
}
segment(0, 1, 4, 0, 0x1000, 384);
segment(1, 4, 4, 256, 0x1100, 20);
segment(2, 1, 5, 384, base, 19);
guest.write('040000000400000003000000474e550012345678', 256, 'hex');
const digest = sha(guest);
const candidates = 'rt 30000000 5\nrt 30000006 4\nrt 30000010 3\n';
function seen(...pcs) {
  const b = Buffer.alloc(59);
  b.write('4c534e3101000000', 'hex');
  b.writeBigUInt64LE(BigInt(base), 8);
  b.writeBigUInt64LE(BigInt(base + 19), 16);
  b.write('0412345678', 24, 'hex');
  for (const n of pcs) b[56 + (n >> 3)] |= 1 << (n & 7);
  return b;
}
test('map weights count distinct reached PCs across processes above the old ceiling', () => {
  const a = seen(0, 4, 18), b = seen(0, 17);
  const want = digest + '\nfunctions-v1\n' + base + ' ' + (base + 5) + ' 2\n' +
    (base + 16) + ' ' + (base + 19) + ' 2\n';
  for (const records of [[a, b], [b, a, b]])
    assert.equal(makeMap(guest, digest, candidates, records), want);
});
test('a recording must match the ELF, finish completely and cover only known code', () => {
  const r = seen(4);
  for (const i of [0, 4, 8, 16, 24, 25, 55, 58]) {
    const bad = Buffer.from(r);
    bad[i] ^= 128;
    assert.throws(() => makeMap(guest, digest, candidates, [r, bad]));
  }
  for (const records of [[], [seen()], [r.subarray(0, 58)], [seen(5)], [seen(12), r]])
    assert.throws(() => makeMap(guest, digest, candidates, records));
});
test('reject invalid candidate ranges even when they were never reached', () => {
  for (const row of ['rt 30000001 2', 'rt 30000013 1', 'rt 30000012 2', 'rt 30000012 0',
    'rt 30000012 2x', 'rt 30000012 9007199254740993', 'text', 'rt 1000 1'])
    assert.throws(() => makeMap(guest, digest, candidates + row + '\n', [seen(0)]));
});
test('validate the trusted digest and ELF before reading any PCs', () => {
  assert.throws(() => makeMap(guest, '0'.repeat(64), candidates, [seen(0)]));
  for (const i of [0, 4, 5, 16, 18, 32, 54, 56, 120 + 16, 176 + 4, 176 + 32, 256, 272]) {
    const bad = Buffer.from(guest);
    bad[i] ^= 2;
    assert.throws(() => makeMap(bad, sha(bad), candidates, [seen(0)]), 'offset ' + i);
  }
});
test('an empty load cannot claim file bytes', () => {
  const b = Buffer.from(guest);
  b.writeUInt16LE(4, 56);
  b.writeUInt32LE(1, 232);
  // Move the note to make room for the additional program header.
  guest.copy(b, 300, 256, 276);
  b.fill(0, 236, 288);
  b.writeBigUInt64LE(300n, 120 + 8);
  b.writeBigUInt64LE(0x112cn, 120 + 16);
  assert.match(makeMap(b, sha(b), candidates, [seen(0)]), /functions-v1/);
  b.writeBigUInt64LE(1n, 232 + 32);
  assert.throws(() => makeMap(b, sha(b), candidates, [seen(0)]), /invalid load/);
});

test('runtime starts follow padding and cross-segment calls, excluding trailing padding',
  { skip: !process.env.LIFT_RUNTIME && 'set LIFT_RUNTIME to the built lift-runtime' }, () => {
  const { runtime } = require('../../../tools/lift/candidates.cjs');
  assert.equal(runtime(Buffer.from('b0ccccc3', 'hex'), [{ va: 4096, off: 0, size: 4 }],
    process.env.LIFT_RUNTIME), 'rt 1000 2\nrt 1003 1\n');
  const bytes = Buffer.from('cce8fd0f0000cc90ccc39090c3cc', 'hex');
  const code = [{ va: 4096, off: 0, size: 9 }, { va: 8192, off: 9, size: 5 }];
  assert.equal(runtime(bytes, code, process.env.LIFT_RUNTIME),
    'rt 1001 5\nrt 1007 1\nrt 2000 3\nrt 2003 1\n');
});

test('v6 starts include extended entries and stop before non-executable constants', () => {
  const { aot } = require('../../../tools/lift/candidates.cjs');
  const b = Buffer.alloc(1024);
  b.write('BUNAOT01');
  for (const [i, v] of [1024, 512, 512, 4096, 384].entries())
    b.writeBigUInt64LE(BigInt(v), 32 + i * 8);
  const set = (at, ...values) => values.forEach((x, i) => b.writeUInt32LE(x, at + i * 4));
  set(72, 6);
  set(120, 384, 24);
  set(192, 408, 4);
  set(256, 412, 32);
  set(296, 444, 16);
  set(336, 2, 0, 256);
  set(372, 320, 480, 32);
  set(392, 0x80000001, 32, 128);
  set(408, 100);
  set(420, 0, 16);
  set(452, 8);
  const headers = [{ off: 0, va: 4096, size: 1024 }];
  const rx = { off: 512, va: 4608, size: 384 };
  const run = () => aot(b, headers, rx);
  assert.equal(run(), 'stub 1200 8\nstub 1208 24\naot 1220 68\naot 1280 128\nre 1340 16\nre 1350 48\n');
  for (const [at, value] of [[72, 7], [120, 500], [392, 0xffffffff],
    [400, 31], [336, 0xffffffff], [64, 480], [372, 385], [256, 0]]) {
    const old = b.readUInt32LE(at);
    set(at, value);
    assert.throws(run, /AOT/);
    set(at, old);
  }
  assert.throws(() => aot(b, [], rx), /AOT/);
});

test('local recordings require both complete workloads and remove their private files', async t => {
  const { record } = require('../../../tools/lift/record.cjs');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'record-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, data] of Object.entries({ guest, candidates, blink: 'b', 'musl/lib/ld-musl-x86_64.so.1': 'm' })) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  const homes = new Set();
  let calls = 0;
  function run(program, args, { cwd, env }) {
    ++calls;
    assert.equal(env.HOME, cwd);
    assert.ok(!homes.has(cwd));
    homes.add(cwd);
    assert.equal(env.BAUDE_MEMORY, 'table');
    assert.equal(env.BLINK_LIFT, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.ok(fs.statSync(program).isFile());
    const version = args[0] === '--version';
    assert.deepEqual(args, version ? ['--version'] : ['-p', 'hello']);
    fs.writeFileSync(env.BLINK_LIFT_SEEN + '.1', seen(version ? 0 : 17));
    return { pid: 1, status: version ? 0 : 1, stdout: version ? '1.2.3 (Claude Code)\n' : 'Not logged in', stderr: '' };
  }
  const invoke = (spawn, hash = digest) => record(dir, path.join(dir, 'guest'), hash,
    '1.2.3', path.join(dir, 'candidates'), spawn);
  await assert.rejects(invoke(run, '0'.repeat(64)), /digest/);
  assert.equal(calls, 0);
  assert.equal(await invoke(run), makeMap(guest, digest, candidates, [seen(0), seen(17)]));
  assert.equal(calls, 2);
  await assert.rejects(invoke(() => ({ status: 0, stdout: '1.2.3 (Claude Code)' })), /missing/);
  await assert.rejects(invoke((...args) => {
    const result = run(...args);
    fs.writeFileSync(args[2].env.BLINK_LIFT_SEEN + '.2', 'incomplete');
    return result;
  }), /incomplete/);
  for (const change of [{ status: 2 }, { stdout: '1.2.4 (Claude Code)' }, { signal: 'SIGTERM' }])
    await assert.rejects(invoke((...args) => ({ ...run(...args), ...change })), /workload/);
  for (const issue of ['empty', 'child-only', 'bad-output']) {
    await assert.rejects(invoke((...args) => {
      const result = run(...args);
      if (args[1][0] === '-p') {
        if (issue === 'empty') fs.writeFileSync(args[2].env.BLINK_LIFT_SEEN + '.1', seen());
        if (issue === 'child-only') result.pid = 3;
        if (issue === 'bad-output') result.stdout = 'unrelated error';
      }
      return result;
    }), /prompt/);
  }
  for (const home of homes) assert.ok(!fs.existsSync(home));
});

test('carry only uniquely matched functions, preferring newly recorded weights', () => {
  const { carry } = require('../../../tools/lift/carry.cjs');
  const input = (bytes, kind = 'rt', rows = [[0, 3, 2]]) => {
    const g = Buffer.from(guest);
    g.write(bytes, 384, 'hex');
    const hash = sha(g);
    const ranges = [0, 4, 8, 12].map(x => kind + ' ' + (base + x).toString(16) + ' 3\n').join('');
    const map = hash + '\nfunctions-v1\n' + rows.map(([a, b, w]) =>
      [base + a, base + b, w].join(' ') + '\n').join('');
    return { guest: g, hash, ranges, map };
  };
  const prev = input('010203000405060007080900070809', 'rt', [[0, 3, 3], [4, 7, 2], [8, 11, 1]]);
  const now = input('040506000708090001020300ffffff');
  assert.equal(carry(prev, now), now.map + (base + 8) + ' ' + (base + 11) + ' 1\n');
  const tie = input('010203000000000000000000ffffff', 'rt', [[12, 15, 1]]);
  assert.equal(carry(prev, tie), tie.map.replace('functions-v1\n',
    'functions-v1\n' + base + ' ' + (base + 3) + ' 1\n'));
  const duplicate = input('040506000102030001020300ffffff');
  const changed = input('040506000708090001020400ffffff');
  const different = input('040506000708090001020300ffffff', 'aot');
  for (const next of [duplicate, changed, different]) assert.equal(carry(prev, next), next.map);
  for (const bad of [{ hash: digest }, { map: prev.map }, { ranges: now.ranges.slice(0, -1) },
    { map: now.map.replace('805306371', '805306370') }, { map: now.map + now.map.slice(78) },
    { map: now.map.replace(' 2\n', ' 0\n') }])
    assert.throws(() => carry(prev, { ...now, ...bad }));
});

test('a full current map retains every observation before adding historical rows', () => {
  const { carry } = require('../../../tools/lift/carry.cjs');
  const g = Buffer.alloc(384 + 65537);
  guest.copy(g);
  g[384] = 1;
  for (const at of [32, 40]) g.writeBigUInt64LE(65537n, 64 + 2 * 56 + at);
  const hash = sha(g);
  const header = hash + '\nfunctions-v1\n';
  const ranges = Array.from({ length: 65537 }, (_, i) => 'rt ' + (base + i).toString(16) + ' 1\n').join('');
  const row = i => [base + i, base + i + 1, 1].join(' ') + '\n';
  const old = { guest: g, hash, ranges, map: header + row(0) };
  const now = { ...old, map: header + Array.from({ length: 65536 }, (_, i) => row(i + 1)).join('') };
  assert.equal(carry(old, now), now.map);
});

test('startup comparison requires the expected library throughout both workloads', async t => {
  const { compare } = require('../../../tools/lift/check.cjs');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lift-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const map = makeMap(guest, digest, candidates, [seen(0)]);
  const manifest = 'test manifest';
  const library = path.join(dir, 'lib.so');
  for (const [name, data] of Object.entries({ guest, map, manifest, blink: 'b',
    'musl/lib/ld-musl-x86_64.so.1': 'm', 'lib.so': 'test' })) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  const homes = [];
  function check(change, extra = '') {
    return compare(dir, path.join(dir, 'guest'), digest, '1.2.3', path.join(dir, 'map'),
      path.join(dir, 'manifest'), library, (out, args, { env, cwd }) => {
        assert.ok(!homes.includes(cwd));
        homes.push(cwd);
        assert.equal(env.BLINK_LIFT_SEEN, undefined);
        assert.equal(env.BAUDE_MEMORY, 'table');
        const version = args[0] === '--version';
        let log = 'I:blink/baude.c:75:0 memory: page table (asked for)\n';
        if (env.BLINK_LIFT) {
          assert.equal(env.BLINK_LIFT, library);
          assert.equal(env.BLINK_LIFT_EXPECTED, [digest, sha(map), sha(manifest)].join(':'));
          log += 'I:blink/lift.c:10:2 lift: using ' + library + '\n';
          if (!version) log = change(log);
        }
        fs.writeFileSync(env.BLINK_LOG_FILENAME, log);
        return { status: version ? 0 : 1, stdout: version ? '1.2.3 (Claude Code)' : 'Not logged in',
          stderr: !version && env.BLINK_LIFT ? extra : '' };
      });
  }
  assert.equal((await check(x => x)).length, 4);
  await assert.rejects(check(x => x, 'unexpected diagnostic'), /prompt output/);
  for (const change of [x => x.replace('using', 'not used'), x => x.replace('lib.so', 'lib.so.old'),
    x => x.replace('page table', 'direct'), x => x + 'I:blink/lift.c:3:1 lift: dropped: code changed\n',
    x => x + x]) await assert.rejects(check(change), /selection/);
  for (const home of homes) assert.ok(!fs.existsSync(home));
});
