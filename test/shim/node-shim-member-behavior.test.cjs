'use strict';
// These references produce no calls in the general differential. Once an export
// exists, shim-surface has no verdict either. Run each probe verbatim under both
// runtimes, separately so a shim error or hang fails just that member's cell.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { engineSpawn, LOADER, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');
const { reportNodeApiCells } = require('../fidelity/matrix/node-api-cells.cjs');
const { startedJudging, callerFile } = require('../fidelity/matrix/report-cell.cjs');

const probes = {
  'fs.exists': async () => {
    const fs = require('node:fs');
    const check = file => new Promise(resolve => {
      const events = [];
      fs.exists(file, (...args) => {
        events.push(args);
        setImmediate(() => resolve(events));
      });
      events.push('returned');
    });
    return [await check('keep.txt'), await check('absent.txt')];
  },
  'fs.fchown': async () => {
    const fs = require('node:fs');
    const { uid, gid } = fs.statSync('keep.txt');
    const fd = fs.openSync('keep.txt', 'r');
    const change = () => new Promise(resolve => {
      const events = [];
      fs.fchown(fd, uid, gid, function (err) {
        events.push([arguments.length, err === null ? null : err.code]);
        setImmediate(() => resolve(events));
      });
      events.push('returned');
    });
    const open = await change();
    fs.closeSync(fd);
    return [open, await change()];
  },
  'fs/promises.glob': async () => {
    const { glob } = require('node:fs/promises');
    const matches = [];
    const files = glob('**/*.txt', { cwd: '.', withFileTypes: true, exclude: ['skip/**'] });
    for await (const entry of files) matches.push([entry.name, entry.isFile()]);
    return [files[Symbol.asyncIterator]() === files, matches];
  },
  'dns.ADDRCONFIG': async () => {
    const { ADDRCONFIG, promises } = require('node:dns');
    return [ADDRCONFIG, await promises.lookup('127.0.0.1', { hints: ADDRCONFIG })];
  },
  'dns/promises.Resolver': async server => {
    const resolver = new (require('node:dns/promises').Resolver)({ timeout: 1000, tries: 1 });
    resolver.setServers([server]);
    return resolver.resolve4('member.test', { ttl: true });
  },
  'http.maxHeaderSize': async () => {
    const http = require('node:http');
    const net = require('node:net');
    const server = http.createServer((req, res) => res.end());
    const host = '127.0.0.1';
    await new Promise(resolve => server.listen(0, host, resolve));
    const request = size => new Promise((resolve, reject) => {
      const s = net.connect({ host, port: server.address().port }, () => {
        // URL '/' + field names 'Host' and 'X' + value 'x' consume seven bytes.
        s.write('GET / HTTP/1.1\r\nHost: x\r\nX: ' + 'a'.repeat(size - 7) + '\r\n\r\n');
      });
      s.on('error', reject);
      let response = '';
      s.on('data', data => {
        response += data.toString();
        if (!response.includes('\r\n')) return;
        s.destroy();
        resolve(Number(response.split(' ')[1]));
      });
    });
    const limit = http.maxHeaderSize;
    try { return [limit, await request(limit - 1), await request(limit)]; }
    finally { server.close(); }
  },
};

// Require an A question on loopback from each runtime, independently of what
// resolve4 returns. Echo only the question (the client may also send EDNS).
async function nameserver(t) {
  const socket = require('node:dgram').createSocket('udp4');
  const question = Buffer.from('\x06member\x04test\x00\x00\x01\x00\x01');
  let queries = 0;
  socket.on('message', (q, peer) => {
    const asked = q.subarray(12, 12 + question.length);
    if (asked.toString('latin1').toLowerCase() !== question.toString('latin1')) return;
    queries++;
    const answer = Buffer.concat([q.subarray(0, 2), Buffer.of(129, 128, 0, 1, 0, 1, 0, 0, 0, 0), asked,
      Buffer.of(192, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 41)]);
    socket.send(answer, peer.port, peer.address);
  });
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', resolve);
  });
  t.after(() => socket.close());
  return { address: '127.0.0.1:' + socket.address().port, count: () => queries };
}

test('node members outside the carve differential agree with host node', async t => {
  if (skipUnlessTjs(t)) return;
  startedJudging(callerFile());
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'members-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ['skip', 'include']) fs.mkdirSync(path.join(cwd, dir));
  for (const name of ['keep.txt', 'include/nested.txt', 'skip/drop.txt', 'other.js']) fs.writeFileSync(path.join(cwd, name), '');
  const file = path.join(cwd, 'probe.cjs');
  const cells = {};
  for (const [api, probe] of Object.entries(probes)) {
    const dns = api === 'dns/promises.Resolver' ? await nameserver(t) : null;
    fs.writeFileSync(file, `(${probe})(${JSON.stringify(dns?.address)}).then(
      value => console.log(JSON.stringify(value)), err => { console.error(err); process.exit(1); });`);
    async function observe([cmd, args]) {
      const before = dns?.count();
      const { status, stdout, stderr } = await spawnCollect(cmd, args, { cwd }, { timeoutMs: 10000 });
      assert.equal(status, 0, stderr);
      if (dns) assert.ok(dns.count() > before, 'no A request reached the loopback nameserver');
      return JSON.parse(stdout);
    }
    // A missing reference is a broken run. Never report or finish in that case.
    const host = await observe([process.execPath, [file]]);
    try {
      const shim = await observe(engineSpawn(['run', LOADER, file]));
      assert.deepEqual(shim, host);
      cells[api] = { verdict: 'match', detail: JSON.stringify(host) };
    } catch (err) {
      cells[api] = { verdict: 'diverge', failed: true, detail: err.message };
    }
  }
  const result = reportNodeApiCells(cells, { driver: __filename, nameUnjudged: false });
  t.diagnostic(result.note);
  assert.deepEqual(result.noRow, []);
  const failures = Object.entries(cells).filter(([, cell]) => cell.failed);
  if (failures.length) assert.fail(failures.map(([api, cell]) => `${api}: ${cell.detail}`).join('\n'));
});
