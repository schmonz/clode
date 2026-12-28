'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { runLoader, skipUnlessTjs } = require('./node-shim-helper.cjs');

function fixture(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dns-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'probe.cjs');
  fs.writeFileSync(file, source);
  return file;
}

test('dns.ADDRCONFIG matches host headers', t => {
  if (skipUnlessTjs(t)) return;
  const host = require('node:dns');
  const result = runLoader(fixture(t, 'console.log(JSON.stringify({ ADDRCONFIG: require("node:dns").ADDRCONFIG }));'));
  assert.equal(result.status, 0, result.stderr);
  const shim = JSON.parse(result.stdout);
  assert.equal(shim.ADDRCONFIG, host.ADDRCONFIG);
});

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { engineSpawn, LOADER } = require('./node-shim-helper.cjs');
const run = promisify(execFile);

async function compare(t, source, observe = () => {}) {
  const file = fixture(t, source);
  const answers = [];
  for (const [cmd, args] of [[process.execPath, [file]], engineSpawn(['run', LOADER, file])]) {
    const { stdout } = await run(cmd, args, { timeout: 10000 });
    const answer = JSON.parse(stdout);
    observe(answer);
    answers.push(answer);
  }
  assert.deepEqual(answers[1], answers[0]);
}

test('dns/promises shares Resolver, record methods, validation and server semantics with node', async t => {
  if (skipUnlessTjs(t)) return;
  await compare(t, String.raw`
const { Resolver } = require('dns/promises');
const r = new Resolver();
function check(fn) {
  try { fn(); return 'ok'; }
  catch(e) { return [e.name, e.code, e.message]; }
}
const answers = {
  same: Resolver === require('node:dns').promises.Resolver,
  methods: Object.getOwnPropertyNames(Resolver.prototype).sort(),
  base: Object.getOwnPropertyNames(Object.getPrototypeOf(Resolver.prototype)).sort(),
  opts: [null, {}, { timeout: -1 }, { timeout: -2 }, { timeout: 'x' }, { tries: 0 },
    { tries: 1.2 }, { maxTimeout: -1 }, { maxTimeout: 2 ** 32 }].map(o => check(() => new Resolver(o))),
  servers: [[], ['::1', '127.0.0.1:53', '[::1]:12345'], ['127.0.0.1:11111'], ['bad'],
    [1], 'bad'].map(value => [check(() => r.setServers(value)), r.getServers()]),
  local: [['::1'], ['::1','::'], ['127.0.0.1','::1'], ['bad'], [null]].map(a => check(() => r.setLocalAddress(...a))),
  invalid: [check(() => r.resolve('foo.test', 'bad')), check(() => r.resolve4(null))],
};
console.log(JSON.stringify(answers));
`);
});

// The pinned Node rejects both synchronously. Node 24.18.0 instead wraps the
// port and sends a truncated name, so keep these expectations fixed to 26.
test('Resolver rejects invalid ports and embedded NULs before sending anything', t => {
  if (skipUnlessTjs(t)) return;
  const file = fixture(t, String.raw`
const r = new (require('dns/promises').Resolver)();
r.setServers([]);
const codes = [];
try { r.setServers(['127.0.0.1:65536']); } catch (e) { codes.push(e.code); }
try { r.resolveTxt('x\0'); } catch (e) { codes.push(e.code); }
console.log(JSON.stringify(codes));
`);
  const result = runLoader(file);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['ERR_SOCKET_BAD_PORT', 'ERR_INVALID_ARG_VALUE']);
});

function wireName(name) {
  return Buffer.concat([...name.split('.').map(s => Buffer.from(String.fromCharCode(s.length) + s)), Buffer.of(0)]);
}

// Two independently observed, ephemeral loopback nameservers. Answer the exact question
// (excluding any EDNS extension) with a compressed owner name and a 60s TTL.
async function nameserver(t, last) {
  const udp = require('node:dgram').createSocket('udp4');
  const seen = [];
  t.after(() => udp.close());
  const name = wireName('reply.test');
  const records = {
    1: Buffer.of(192, 0, 2, last), 28: Buffer.from('20010db8000000000000000000000001', 'hex'),
    16: Buffer.from('\x03one\x03two'), 2: name, 5: name, 12: name,
    15: Buffer.concat([Buffer.of(0, 10), name]),
    33: Buffer.concat([Buffer.of(0, 1, 0, 2, 1, 187), name]),
    6: Buffer.concat([name, name, Buffer.from('0000000100000002000000030000000400000005', 'hex')]),
    35: Buffer.concat([Buffer.from('\x00\x01\x00\x02\x01s\x03sip\x00'), name]),
    52: Buffer.of(3, 1, 1, ...Buffer.alloc(32, 42)), 257: Buffer.from('\x00\x05issueca.test'),
  };
  udp.on('message', (q, peer) => {
    const end = q.indexOf(0, 12) + 5;
    const type = q.readUInt16BE(end - 4);
    const label = q.toString('ascii', 13, 13 + q[12]).toLowerCase();
    seen.push(label + '/' + type);
    if (label === 'silent') return;
    const status = label === 'missing' ? 3 : 0;
    const answers = status || label === 'empty' ? [] : type === 255 ? [1, 28, 16, 2, 12, 15, 33, 6, 35, 52, 257] : [type];
    const parts = [q.subarray(0, 2), Buffer.of(129, 128 | status, 0, 1, 0, answers.length, 0, 0, 0, 0), q.subarray(12, end)];
    for (const n of answers) {
      const data = records[n];
      parts.push(Buffer.of(192, 12, n >> 8, n & 255, 0, 1, 0, 0, 0, 60, 0, data.length), data);
    }
    udp.send(Buffer.concat(parts), peer.port, peer.address);
  });
  await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve));
  return { seen, address: '127.0.0.1:' + udp.address().port };
}

test('Resolver sends DNS records, times out, cancels only its own work and exits with idle channels', async t => {
  if (skipUnlessTjs(t)) return;
  const a = await nameserver(t, 1);
  const b = await nameserver(t, 2);
  await compare(t, `
const { Resolver } = require('node:dns/promises');
function make(server) {
  const r = new Resolver({ timeout: 300, tries: 1 });
  r.setServers([server]);
  r.setLocalAddress('127.0.0.1');
  return r;
}
const a = make('${a.address}');
const b = make('${b.address}');
function outcome(p) {
  return p.catch(({name, message, code, errno, syscall, hostname}) => ({name, message, code, errno, syscall, hostname}));
}
(async () => {
  const answers = {};
  for (const type of ['A','AAAA','TXT','NS','CNAME','PTR','MX','SRV','SOA','NAPTR','TLSA','CAA','ANY']) {
    answers[type] = await a.resolve('host.test', type);
    if (type === 'TLSA') answers[type][0].data = Array.from(new Uint8Array(answers[type][0].data));
  }
  answers.default = await a.resolve('default.test');
  answers.ttl = await a.resolve6('ttl.test', { ttl: true });
  answers.reverse = await a.reverse('192.0.2.123');
  answers.bad = await outcome(a.reverse('invalid'));
  answers.missing = await outcome(a.resolve4('missing.test'));
  answers.empty = await outcome(a.resolveTxt('empty.test'));
  const first = outcome(a.resolve4('silent.test'));
  const second = outcome(a.resolve6('silent.test'));
  const other = b.resolve4('other.test', {ttl:true});
  try { a.setServers(b.getServers()); }
  catch (e) { answers.busy = [e.code, e.message, a.getServers()]; }
  a.cancel();
  a.cancel();
  answers.cancel = await Promise.all([first, second, other]);
  answers.again = await a.resolve4('again.test');
  answers.timeout = await outcome(a.resolveTxt('silent.test'));
  console.log(JSON.stringify(answers));
})().catch(e => { console.error(e); process.exit(1); });
`, answers => {
    assert.deepEqual(answers.again, ['192.0.2.1']);
    assert.equal(answers.busy[0], 'ERR_DNS_SET_SERVERS_FAILED');
    assert.deepEqual(answers.cancel[2], [{ address: '192.0.2.2', ttl: 60 }]);
    assert.equal(answers.cancel[0].code, 'ECANCELLED');
    assert.equal(answers.cancel[1].code, 'ECANCELLED');
    assert.equal(answers.timeout.code, 'ETIMEOUT');
    assert.deepEqual(b.seen.splice(0), ['other/1']);
    assert.deepEqual(a.seen.splice(0).sort(), [
      ...[1, 28, 16, 2, 5, 12, 15, 33, 6, 35, 52, 257, 255].map(type => 'host/' + type),
      'default/1', 'ttl/28', '123/12', 'missing/1', 'empty/16', 'silent/1', 'silent/28', 'again/1', 'silent/16',
    ].sort());
  });
});

test('Resolver releases cancelled channels and keeps an unreferenced query alive until completion', async t => {
  if (skipUnlessTjs(t)) return;
  const server = await nameserver(t, 7);
  await compare(t, `
const { Resolver } = require('dns/promises');
function resolver() {
  const r = new Resolver({timeout: 1000, tries: 1});
  r.setServers(['${server.address}']);
  return r;
}
(async () => {
  const results = [];
  for (let i = 0; i < 12; ++i) {
    const r = resolver();
    const request = r.resolve4('silent.test').catch(e => e.code);
    r.cancel();
    results.push(await request, await resolver().resolve4('alive.test'));
  }
  console.log(JSON.stringify(results));
})().catch(e => { console.error(e); process.exit(1); });
`, answers => {
    assert.deepEqual(answers, Array.from({length: 12}, () => ['ECANCELLED', ['192.0.2.7']]).flat());
    assert.equal(server.seen.splice(0).length, 24);
  });
});
