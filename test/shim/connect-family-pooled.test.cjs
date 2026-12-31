'use strict';
// Two pooled-connection cases the engine's fetch must get right (txiki.js v26.11.0 pools). First: concurrent fetches to a name with an address of each family (localhost: ::1 and 127.0.0.1), and a server on the
// second family only: every request reaches the server, as native Bun's fetch does (each tries the addresses in order).
//
// WHAT WAS WRONG (2026-12-14, txiki.js v26.11.0). The engine's fetch pooled connections (LCCSCF_PIPELINE). So the 2nd and 3rd of three concurrent fetches to
// localhost queued on the 1st's connection while it was still connecting to ::1. That connect was refused; the 1st went
// on to 127.0.0.1 (connect-next-address), but lws closed the requests queued on it as CLOSED_CLIENT_HTTP, not a
// connection error, and they failed "Network request failed". The server saw 2 of 5 requests. Measured with a node
// server on 127.0.0.1 only and an SSE answer streamed over ~450 ms (what the Messages API does): quaude's --debug log
// showed "API error ... Connection error." and a retry.
//
// NOW: a request whose pooled leader went away before it was written dials again from the address it last tried
// (scripts/build-tjs.cjs fixupHttpclientAsyncDns, TJS_HTTP_MAX_REJOINS).
const test = require('node:test');
const assert = require('node:assert');
const dns = require('node:dns');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { runLoader, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');

async function localhostOrder() {
  let all;
  try { all = await dns.promises.lookup('localhost', { all: true, order: 'verbatim' }); } catch (_) { return null; }
  const addrs = all.map((a) => a.address).filter((a) => a === '::1' || a === '127.0.0.1');
  return new Set(addrs).size === 2 ? [...new Set(addrs)] : null;
}

// an SSE answer in three parts over ~300 ms, keep-alive; prints PORT, then one line per request on stderr
const SERVER = `
const http = require('http'); let n = 0; const conns = new Set();
const s = http.createServer((req, res) => { conns.add(req.socket); req.resume(); req.on('end', () => { const k = ++n;
  process.stderr.write('REQ ' + k + '\\n');
  res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
  let i = 0; const t = setInterval(() => { res.write('data: ' + k + '.' + i + '\\n\\n'); if (++i === 3) { clearInterval(t); res.end(); } }, 100); }); });
s.listen(0, process.argv[1], () => console.log('PORT ' + s.address().port));
`;

const CLIENT = `
const port = process.env.POOL_PORT;
const one = async (i) => { try { const r = await fetch('http://localhost:' + port + '/v1/messages', { method: 'POST', body: JSON.stringify({ i }), headers: { 'content-type': 'application/json' } }); const t = await r.text(); return r.status + ' ' + (t.match(/data:/g) || []).length; } catch (e) { return 'ERR ' + (e && e.message); } };
(async () => {
  const first = await Promise.all([0, 1, 2].map(one));
  const then = await Promise.all([3, 4].map(one));
  console.log(JSON.stringify([...first, ...then]));
})();
`;

test('concurrent fetches to localhost, server on its second address only: every one reaches it', async (t) => {
  if (process.platform === 'win32') { t.skip('Windows\'s localhost resolution is unmeasured'); return; }
  if (skipUnlessTjs(t)) return;
  const order = await localhostOrder();
  if (!order) { t.skip('localhost does not resolve to both ::1 and 127.0.0.1 here'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-pooled-'));
  const srv = spawn(process.execPath, ['-e', SERVER, order[1]], { stdio: ['ignore', 'pipe', 'pipe'] });
  let reqs = 0;
  srv.stderr.on('data', (d) => { reqs += (String(d).match(/^REQ /gm) || []).length; });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('server printed no PORT')), 15000);
      srv.stdout.on('data', (d) => { buf += d; const m = /PORT (\d+)/.exec(buf); if (m) { clearTimeout(timer); resolve(m[1]); } });
    });
    const f = path.join(dir, 'client.cjs');
    fs.writeFileSync(f, CLIENT);
    const r = runLoader(f, [], { env: { POOL_PORT: port }, timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepStrictEqual(got, Array(5).fill('200 3'), `the first family (${order[0]}) refuses; every request must go on to ${order[1]}`);
    await new Promise((res) => setTimeout(res, 200));
    assert.strictEqual(reqs, 5, 'the server saw every request');
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A HEAD answered with no Content-Length (node's http server does this, keep-alive), then a POST on the pooled
// connection: lws took the HEAD's body as running until hangup, so the HEAD completed only at node's 5 s keep-alive
// close and the POST queued behind it was written to the closing socket ("read failed"). Claude Code does exactly this
// (HEAD /api/hello, then POST /v1/messages): engine/patches/lws-client-no-body-response.patch.
const HEAD_SERVER = `
const http = require('http'); const seen = [];
const s = http.createServer((q, r) => { q.resume(); q.on('end', () => { process.stderr.write(q.method + '\\n'); r.writeHead(200, { 'content-type': 'application/json' }); r.end('{}'); }); });
s.listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port));
`;
const HEAD_CLIENT = `
const base = 'http://127.0.0.1:' + process.env.POOL_PORT + '/x'; const t0 = Date.now();
(async () => {
  const out = [];
  try { const h = await fetch(base, { method: 'HEAD' }); out.push('HEAD ' + h.status); } catch (e) { out.push('HEAD ERR ' + e.message); }
  await new Promise((r) => setTimeout(r, 300));
  try { const p = await fetch(base, { method: 'POST', body: '{}' }); out.push('POST ' + p.status + ' ' + (await p.text())); } catch (e) { out.push('POST ERR ' + e.message); }
  out.push(Date.now() - t0 < 4000 ? 'prompt' : 'slow ' + (Date.now() - t0) + 'ms');
  console.log(JSON.stringify(out));
})();
`;

test('a HEAD with no Content-Length, then a POST: the POST is answered, promptly', async (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-pooled-'));
  const srv = spawn(process.execPath, ['-e', HEAD_SERVER], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('server printed no PORT')), 15000);
      srv.stdout.on('data', (d) => { buf += d; const m = /PORT (\d+)/.exec(buf); if (m) { clearTimeout(timer); resolve(m[1]); } });
    });
    const f = path.join(dir, 'client.cjs');
    fs.writeFileSync(f, HEAD_CLIENT);
    const r = runLoader(f, [], { env: { POOL_PORT: port }, timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout.trim().split('\n').pop()), ['HEAD 200', 'POST 200 {}', 'prompt']);
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Two NAMES for one ADDRESS must never share a connection. The engine resolves a name itself and hands lws the IP
// (fixupHttpclientAsyncDns), so lws's pool matched on the IP: a fetch to platform.claude.com rode the open TLS session
// to api.anthropic.com (both 160.79.104.10, a certificate for api.anthropic.com only) and was answered 403 in 10 ms,
// its headers sent to the other host. Measured 2026-12-14 on txiki.js v26.11.0; the theme-picker rows showed it as
// "Unable to connect to Anthropic services". Plain http shows the same sharing: the server echoes the connection.
const ECHO_SERVER = `
const http = require('http');
const s = http.createServer((q, r) => { q.resume(); q.on('end', () => r.end(q.headers.host + ' ' + q.socket.remotePort)); });
s.listen(0, '::', () => console.log('PORT ' + s.address().port));
`;
const ECHO_CLIENT = `
const p = process.env.POOL_PORT, lit = process.env.POOL_LITERAL;
(async () => {
  const out = [];
  for (const u of ['http://localhost:' + p + '/a', 'http://' + lit + ':' + p + '/b', 'http://localhost:' + p + '/c']) {
    try { const r = await fetch(u); out.push(await r.text()); } catch (e) { out.push('ERR ' + e.message); }
  }
  console.log(JSON.stringify(out));
})();
`;

test('two names for one address never share a connection (the Host each request names is the server it reaches)', async (t) => {
  if (process.platform === 'win32') { t.skip('Windows\'s localhost resolution is unmeasured'); return; }
  if (skipUnlessTjs(t)) return;
  const order = await localhostOrder();
  if (!order) { t.skip('localhost does not resolve to both ::1 and 127.0.0.1 here'); return; }
  const literal = order[0].includes(':') ? `[${order[0]}]` : order[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-names-'));
  const srv = spawn(process.execPath, ['-e', ECHO_SERVER], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('server printed no PORT')), 15000);
      srv.stdout.on('data', (d) => { buf += d; const m = /PORT (\d+)/.exec(buf); if (m) { clearTimeout(timer); resolve(m[1]); } });
    });
    const f = path.join(dir, 'client.cjs');
    fs.writeFileSync(f, ECHO_CLIENT);
    const r = runLoader(f, [], { env: { POOL_PORT: port, POOL_LITERAL: literal }, timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout.trim().split('\n').pop()).map((l) => l.split(' '));
    assert.deepStrictEqual(got.map(([h]) => h), [`localhost:${port}`, `${literal}:${port}`, `localhost:${port}`]);
    assert.notStrictEqual(got[1][1], got[0][1], `${literal} rode localhost's connection`);
    assert.notStrictEqual(got[1][1], got[2][1], `localhost rode ${literal}'s connection`);
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
