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
const { runLoader, skipUnlessTjs } = require('./node-shim-helper.cjs');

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
