'use strict';
// Characterization: node:http / node:https must expose a real, subclassable
// Agent constructor (the -p bundle's proxy-agent stack does
// `class X extends require('http').Agent`). The request/server surface is a
// documented divergence (fetch is the transport); this only locks the Agent
// shape the boot depends on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLoader, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');

test('http/https: Agent is a real subclassable constructor (matches host node shape)', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-http-'));
  const f = path.join(dir, 'http.cjs');
  fs.writeFileSync(f, `const http = require('http');
const https = require('https');
class MyAgent extends http.Agent {
  constructor(o) { super(o); this.tag = 'mine'; }
}
const a = new MyAgent({ maxSockets: 4 });
console.log(JSON.stringify({
  httpAgentFn: typeof http.Agent,
  httpsAgentFn: typeof https.Agent,
  subConstructs: a instanceof http.Agent && a.tag === 'mine' && a.maxSockets === 4,
  httpsExtendsHttp: (new https.Agent()) instanceof http.Agent,
  globalAgent: typeof http.globalAgent,
}));`);
  const nodeOut = require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim();
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), nodeOut);
});

test('http.maxHeaderSize matches node and bounds incoming requests and responses', t => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-limit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'probe.cjs');
  // Fix the header names and values on each side to control the exact byte count.
  fs.writeFileSync(file, String.raw`
const http = require('node:http');
const net = require('node:net');
async function probe(face, maxHeaderSize, delta) {
  const request = face === 'request';
  const limit = maxHeaderSize || ${require('node:http').maxHeaderSize};
  // Node counts the URL or reason, field names and values. '/' + Host + x + X = 7, OK + X + Content-Length + 0 + Connection + close = 33.
  const padding = 'a'.repeat(limit - (request ? 7 : 33) + delta);
  const line = 'X: ' + padding + '\r\n\r\n';
  const server = request ? http.createServer({maxHeaderSize}, (req, res) => res.end())
    : http.createServer((req, res) => {
      res.sendDate = false;
      res.writeHead(200, { Connection: 'close', 'Content-Length': '0', X: padding });
      res.end();
    });
  const host = '127.0.0.1';
  await new Promise(resolve => server.listen(0, host, resolve));
  const port = server.address().port;
  const result = await new Promise((resolve, reject) => {
    if (request) {
      const socket = net.connect({host, port}, () => socket.write('GET / HTTP/1.1\r\nHost: x\r\n' + line));
      socket.on('error', reject);
      socket.once('data', buf => { socket.destroy(); resolve(Number(buf.toString().split(' ')[1])); });
    } else {
      http.get({host, port, maxHeaderSize}, res => { res.resume(); resolve(res.statusCode); })
        .on('error', e => resolve(e.code));
    }
  });
  server.close();
  return result;
}
(async () => {
  const answers = [];
  for (const limit of [undefined, 80]) {
    for (const face of ['request', 'response']) {
      for (const delta of [-1, 0]) answers.push(await probe(face, limit, delta));
    }
  }
  const invalid = [];
  for (const maxHeaderSize of [-1, 1.5, '2', null, NaN]) {
    for (const op of ['request', 'createServer']) {
      try { http[op]({ maxHeaderSize, host: '127.0.0.1' }); }
      catch (e) { invalid.push([e.name, e.code, e.message]); }
    }
  }
  console.log(JSON.stringify({ maxHeaderSize: http.maxHeaderSize, answers, invalid }));
})().catch(e => { console.error(e); process.exit(1); });
`);
  const host = JSON.parse(require('node:child_process').execFileSync(process.execPath, [file], { timeout: 10000 }));
  const result = runLoader(file, [], { timeout: 10000 });
  assert.strictEqual(result.status, 0, result.stderr);
  const shim = JSON.parse(result.stdout);
  assert.equal(shim.maxHeaderSize, host.maxHeaderSize);
  assert.deepStrictEqual(host.answers, [200, 431, 200, 'HPE_HEADER_OVERFLOW', 200, 431, 200, 'HPE_HEADER_OVERFLOW']);
  assert.deepStrictEqual(shim.answers, host.answers);
  assert.deepStrictEqual(shim.invalid, host.invalid);
});

test('http.maxHeaderSize ignores a fragmented status prefix just like an unsplit one', async t => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-fragment-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'client.cjs');
  const peer = require('node:net').createServer(socket => {
    let request = '';
    socket.setEncoding('ascii');
    socket.on('data', function receive(chunk) {
      request += chunk;
      if (!request.includes('\r\n\r\n')) return;
      socket.removeListener('data', receive);
      const reply = 'HTTP/1.1 204 OK\r\n\r\n';
      if (request.startsWith('GET /whole ')) return socket.end(reply);
      // Wait for the client to read the prefix. A timed write could coalesce.
      socket.write(reply.slice(0, 8));
      socket.once('data', () => socket.end(reply.slice(8)));
    });
  });
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => peer.close());
  fs.writeFileSync(file, `
const http = require('node:http');
function get(path) {
  return new Promise(resolve => {
    const request = http.get({host: '127.0.0.1', port: ${peer.address().port}, path, maxHeaderSize: 8}, res => {
      res.resume();
      resolve([res.statusCode, res.statusMessage]);
    });
    if (path === '/split') request.on('socket', socket => {
      let received = 0;
      socket.on('data', chunk => {
        received += chunk.length;
        if (received === 8) socket.write('ack');
      });
    });
    request.on('error', e => resolve(e.code));
  });
}
Promise.all([get('/whole'), get('/split')]).then(answers => console.log(JSON.stringify(answers)));
`);
  const { spawnCollect } = require('../lib/spawn-collect.cjs');
  const { engineSpawn, LOADER } = require('../lib/node-shim-helper.cjs');
  async function observe(cmd, args) {
    const { status, stdout, stderr } = await spawnCollect(cmd, args, {}, { timeoutMs: 10000 });
    assert.strictEqual(status, 0, stderr);
    return JSON.parse(stdout);
  }
  const host = await observe(process.execPath, [file]);
  assert.deepStrictEqual(host, [[204, 'OK'], [204, 'OK']]);
  assert.deepStrictEqual(await observe(...engineSpawn(['run', LOADER, file])), host);
});

test('http clientError listener owns the overflowing connection through response and EOF', t => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-overflow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'server.cjs');
  fs.writeFileSync(file, String.raw`
const http = require('node:http');
const net = require('node:net');
async function probe(mode) {
  const host = '127.0.0.1';
  const server = http.createServer({maxHeaderSize: 8});
  let code;
  server.on('clientError', (err, socket) => {
    code = err.code;
    if (mode === 'destroy') return socket.destroy();
    if (mode === 'empty') return socket.end();
    const response = 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n';
    if (mode === 'end') return socket.end(response + 'custom');
    socket.write(response);
    socket.end('custom');
  });
  await new Promise(resolve => server.listen(0, host, resolve));
  const answer = await new Promise((resolve, reject) => {
    let body = '';
    const client = net.connect({ host, port: server.address().port }, () => {
      client.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
    });
    client.on('error', reject);
    client.on('data', chunk => { body += chunk.toString(); });
    client.on('end', () => resolve([code, body]));
  });
  server.close();
  return answer;
}
(async () => {
  const results = [];
  for (const mode of ['end', 'write', 'empty', 'destroy']) results.push(await probe(mode));
  console.log(JSON.stringify(results));
})().catch(e => { console.error(e); process.exit(1); });
`);
  const host = JSON.parse(require('node:child_process').execFileSync(process.execPath, [file], { timeout: 10000 }));
  const shim = runLoader(file, [], { timeout: 10000 });
  assert.strictEqual(shim.status, 0, shim.stderr || String(shim.error));
  const custom = 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\ncustom';
  assert.deepStrictEqual(host, [custom, custom, '', ''].map(body => ['HPE_HEADER_OVERFLOW', body]));
  assert.deepStrictEqual(JSON.parse(shim.stdout), host);
});
