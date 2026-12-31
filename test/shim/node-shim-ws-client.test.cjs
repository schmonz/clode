'use strict';
// npm ws's client works under tjs + node-shim as it does under host node, over ws: and wss:.
//
// WHY (2026-12-27): the bundle opens every WebSocket (an MCP server of type ws, the remote-control bridge) with npm ws,
// and ws asks more of node than any other caller here: a createConnection of its own on http.request, net.connect or
// tls.connect behind it, the raw socket handed over at the upgrade with nothing lost, _readableState and _writableState,
// a Writable that waits for an asynchronous _write, and raw deflate streams it can flush and reset, because it offers
// permessage-deflate and a server may take it. None of that worked, so no such connection was ever made.
// fixtures/ws-client-probe.cjs's rows run on both sides against one server host node runs; node is the oracle.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { selfSignedCert } = require('../lib/self-signed-cert.cjs');
const { engineSpawn, skipUnlessTjs, LOADER, REPO } = require('../lib/node-shim-helper.cjs');

const FIX = path.join(__dirname, '..', 'fixtures');
const PROBE = path.join(FIX, 'ws-client-probe.cjs');
const WS_DIR = path.join(REPO, 'deps/claude/node_modules/ws');

function run(cmd, argv, env, who) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 180000, env: { ...process.env, ...env } });
  assert.strictEqual(r.status, 0, `${who} (signal ${r.signal}): ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

for (const scheme of ['ws', 'wss']) {
  test(`npm ws over ${scheme}: under tjs + node-shim answers every row as it does under host node`, async (t) => {
    if (skipUnlessTjs(t)) return;
    if (!fs.existsSync(WS_DIR)) { t.skip('no deps/claude/node_modules/ws (npm ci --prefix deps/claude)'); return; }
    if (spawnSync('openssl', ['version']).status !== 0) { t.skip('no openssl on PATH; cannot mint a test certificate'); return; }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-wsc-'));
    const { cert, key } = selfSignedCert(dir, { cn: 'localhost', san: 'DNS:localhost,IP:127.0.0.1', days: 2, stdio: 'ignore' });
    const origin = spawn(process.execPath, [path.join(FIX, 'ws-client-origin.cjs'), cert, key], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, WS_DIR } });
    try {
      const ports = await new Promise((resolve, reject) => {
        let buf = '';
        origin.stdout.on('data', (d) => { buf += d; const m = /PORTS (.*)\n/.exec(buf); if (m) resolve(m[1]); });
        origin.on('close', (code) => reject(new Error(`the origin exited (${code})`)));
      });
      const env = { WS_DIR, PROBE_PORTS: ports, PROBE_CA: cert };
      const node = run(process.execPath, [PROBE, scheme], env, 'node');
      assert.ok(Object.keys(node).length >= 18, `only ${Object.keys(node).length} rows ran`);
      const bad = Object.entries(node).filter(([, v]) => typeof v === 'string' || v.same === false);
      assert.deepStrictEqual(bad, [], 'the oracle itself did not answer these rows');
      const [cmd, argv] = engineSpawn(['run', LOADER, PROBE, scheme]);
      const shim = run(cmd, argv, env, 'shim');
      const differ = Object.keys(node).filter((k) => JSON.stringify(node[k]) !== JSON.stringify(shim[k]));
      assert.deepStrictEqual(differ.map((row) => ({ row, node: node[row], shim: shim[row] })), [], 'rows where the shim differs from node');
    } finally { origin.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
}

// The bundle's own WebSocket (bun-shim) under tjs, with ws installed beside it as in a built quaude. ws knows no proxy:
// a connection that names one must reach the proxy, and one that names none must reach the server through ws.
test('a WebSocket that names a proxy goes to the proxy under quaude, never around it', async (t) => {
  if (skipUnlessTjs(t)) return;
  if (!fs.existsSync(WS_DIR)) { t.skip('no deps/claude/node_modules/ws (npm ci --prefix deps/claude)'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-wsp-'));
  const first = { proxy: [], server: [] };   // the first line of every connection each one took
  const listen = (name) => new Promise((resolve) => {
    const s = net.createServer((c) => {
      c.on('error', () => {});
      c.once('data', (d) => { first[name].push(String(d).split('\r\n')[0]); c.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n'); });
    }).listen(0, '127.0.0.1', () => resolve(s));
  });
  const proxy = await listen('proxy');
  const server = await listen('server');
  try {
    const to = `127.0.0.1:${server.address().port}`;
    const f = path.join(dir, 'p.cjs');
    fs.writeFileSync(f, `require(${JSON.stringify(path.join(REPO, 'libexec/bun-shim.cjs'))});
      const go = (opts) => new Promise((r) => { const w = new WebSocket('ws://${to}/x', opts); w.addEventListener('error', () => {}); w.addEventListener('close', () => r(typeof w.ping)); });
      (async () => { const out = [await go({ proxy: 'http://127.0.0.1:${proxy.address().port}' }), await go({ headers: {} })]; console.log(JSON.stringify(out)); })();`);
    const [cmd, argv] = engineSpawn(['run', LOADER, f]);
    const r = await spawnCollect(cmd, argv, { env: { ...process.env, NODE_PATH: path.dirname(WS_DIR), no_proxy: '', NO_PROXY: '' } }, { timeoutMs: 30000 });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(first, { proxy: [`CONNECT ${to} HTTP/1.1`], server: ['GET /x HTTP/1.1'] });
    assert.strictEqual(JSON.parse(r.stdout.trim().split('\n').pop())[1], 'function', 'the direct connection was not npm ws\'s');
  } finally { proxy.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// maxPayload bounds what a server can make this process hold. ws checks it from the inflater's 'data' listener and
// reset()s the stream there; the shim inflated a whole frame before that listener was asked, so 300 KB of compressed
// zeros became 300 MB (743 MB resident; node: 66 MB). What the engine's inflater was made to produce is counted, not the
// process's memory: a peak is over before anything here could read it.
test('a compressed message far past maxPayload is not inflated far past it', async (t) => {
  if (skipUnlessTjs(t)) return;
  if (!fs.existsSync(WS_DIR)) { t.skip('no deps/claude/node_modules/ws (npm ci --prefix deps/claude)'); return; }
  const { WebSocketServer } = require(WS_DIR);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-wsm-'));
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', perMessageDeflate: true });
  await new Promise((r) => { server.on('listening', r); });
  server.on('connection', (c) => { c.on('error', () => {}); c.send(Buffer.alloc(64e6)); });
  try {
    const f = path.join(dir, 'm.cjs');
    fs.writeFileSync(f, `
      let made = 0;
      const Real = globalThis.DecompressionStream;
      globalThis.DecompressionStream = class {
        constructor(format) {
          const ds = new Real(format);
          this.writable = ds.writable;
          this.readable = { getReader() { const r = ds.readable.getReader(); return { async read() { const x = await r.read(); if (x.value) made += x.value.byteLength; return x; } }; } };
        }
      };
      const WebSocket = require(${JSON.stringify(WS_DIR)});
      const out = [];
      const w = new WebSocket('ws://127.0.0.1:${server.address().port}/', { maxPayload: 1e6 });
      w.on('message', () => out.push('message')); w.on('error', (e) => out.push(e.code));
      w.on('close', (code) => console.log(JSON.stringify({ out, code, made })));`);
    const [cmd, argv] = engineSpawn(['run', LOADER, f]);
    const r = await spawnCollect(cmd, argv, {}, { timeoutMs: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const { made, ...seen } = JSON.parse(r.stdout.trim());
    assert.deepStrictEqual(seen, { out: ['WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'], code: 1006 });
    assert.ok(made > 1e6 && made < 10e6, `${made} bytes were inflated for a maxPayload of 1000000`);
  } finally { for (const c of server.clients) c.terminate(); await new Promise((r) => { server.close(r); }); fs.rmSync(dir, { recursive: true, force: true }); }
});

// The same for a stream its reader closes, destroys or resets while a write is being inflated: it reads no more of it.
test('an inflater closed, destroyed or reset from its data listener inflates no more of that write', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-inf-'));
  try {
    const f = path.join(dir, 'i.cjs');
    fs.writeFileSync(f, `
      const zlib = require('zlib');
      const big = zlib.deflateRawSync(Buffer.alloc(64e6));
      (async () => {
        const out = {};
        for (const how of ['close', 'destroy', 'reset']) {
          const z = zlib.createInflateRaw({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
          let n = 0, errors = 0;
          z.on('error', () => { errors++; });
          z.on('data', (d) => { n += d.length; if (n > 1e6) { z.removeAllListeners('data'); z.on('data', (e) => { n += e.length; }); z[how](); } });
          z.write(big);
          await new Promise((r) => { setTimeout(r, 1500); });
          out[how] = [n < 10e6, errors];
        }
        console.log(JSON.stringify(out));
      })();`);
    const [cmd, argv] = engineSpawn(['run', LOADER, f]);
    const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { close: [true, 0], destroy: [true, 0], reset: [true, 0] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
