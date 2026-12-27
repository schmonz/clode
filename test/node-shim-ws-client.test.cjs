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
const { spawnCollect } = require('./spawn-collect.cjs');
const { selfSignedCert } = require('./self-signed-cert.cjs');
const { engineSpawn, skipUnlessTjs, LOADER, REPO } = require('./node-shim-helper.cjs');

const FIX = path.join(__dirname, 'fixtures');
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
      (async () => { const out = [await go({ proxy: 'http://127.0.0.1:${proxy.address().port}' }), await go({ headers: {} })]; console.log(JSON.stringify(out)); process.exit(0); })();`);
    const [cmd, argv] = engineSpawn(['run', LOADER, f]);
    const r = await spawnCollect(cmd, argv, { env: { ...process.env, NODE_PATH: path.dirname(WS_DIR), no_proxy: '', NO_PROXY: '' } }, { timeoutMs: 30000 });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(first, { proxy: [`CONNECT ${to} HTTP/1.1`], server: ['GET /x HTTP/1.1'] });
    assert.strictEqual(JSON.parse(r.stdout.trim().split('\n').pop())[1], 'function', 'the direct connection was not npm ws\'s');
  } finally { proxy.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
