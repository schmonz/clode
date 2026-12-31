'use strict';
// net.connect, tls.connect and http.request's createConnection answer as node's do.
//
// WHY (2026-12-27): MCP over WebSocket failed under quaude. npm ws hands http.request a createConnection built on
// net.connect (ws:) or tls.connect (wss:) on every connection, and node-shim refused all three by name. The rows of
// fixtures/net-client-probe.cjs run under host node, the oracle, and under tjs + node-shim, against one server host
// node runs (fixtures/net-client-origin.cjs). npm ws itself over them: test/shim/node-shim-ws-client.test.cjs.
// The options these rows prove are named by title in libexec/node-shim/internal/options.cjs (NET_CLIENT).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { selfSignedCert } = require('../lib/self-signed-cert.cjs');
const { engineSpawn, skipUnlessTjs, LOADER } = require('../lib/node-shim-helper.cjs');

const FIX = path.join(__dirname, '..', 'fixtures');
const PROBE = path.join(FIX, 'net-client-probe.cjs');

let origin = null;
test.after(() => { if (origin) { origin.proc.kill(); fs.rmSync(origin.dir, { recursive: true, force: true }); } });
async function theOrigin() {
  if (origin) return origin;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-netc-'));
  const { cert, key } = selfSignedCert(dir, { cn: 'localhost', san: 'DNS:localhost,IP:127.0.0.1', days: 2, stdio: 'ignore' });
  const proc = spawn(process.execPath, [path.join(FIX, 'net-client-origin.cjs'), cert, key], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ports = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.on('data', (d) => { buf += d; const m = /PORTS (.*)\n/.exec(buf); if (m) resolve(m[1]); });
    proc.on('close', (code) => reject(new Error(`the origin exited (${code})`)));
  });
  origin = { proc, dir, env: { PROBE_PORTS: ports, PROBE_CA: cert } };
  return origin;
}

function run(cmd, argv, env, who) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 120000, env: { ...process.env, ...env } });
  assert.strictEqual(r.signal, null, `${who}: the probe did not exit by itself: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.status, 0, `${who}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
async function compare(group, floor, extra = {}) {
  const env = { ...(await theOrigin()).env, ...extra };
  const node = run(process.execPath, [PROBE, group], env, 'node');
  assert.ok(Object.keys(node).length >= floor, `only ${Object.keys(node).length} rows ran`);
  const bad = Object.entries(node).filter(([, v]) => typeof v === 'string' && /^(NEVER SETTLED|ROW THREW)/.test(v));
  assert.deepStrictEqual(bad, [], 'the oracle itself did not answer these rows');
  const [cmd, argv] = engineSpawn(['run', LOADER, PROBE, group]);
  const shim = run(cmd, argv, env, 'shim');
  const differ = Object.keys(node).filter((k) => JSON.stringify(node[k]) !== JSON.stringify(shim[k]));
  assert.deepStrictEqual(differ.map((row) => ({ row, node: node[row], shim: shim[row] })), [], 'rows where the shim differs from node');
}
function skip(t) {
  if (skipUnlessTjs(t)) return true;
  if (spawnSync('openssl', ['version']).status !== 0) { t.skip('no openssl on PATH; cannot mint a test certificate'); return true; }
  return false;
}

test('net.connect under tjs + node-shim answers every row as host node does', async (t) => {
  if (skip(t)) return;
  await compare('net', 22);
});

test('tls.connect under tjs + node-shim answers every row as host node does', async (t) => {
  if (skip(t)) return;
  await compare('tls', 20);
});

test('http.request createConnection under tjs + node-shim answers every row as host node does', async (t) => {
  if (skip(t)) return;
  await compare('http', 24);
});

// node applies the environment's proxy to the global agent, and a request that brings its own createConnection uses no
// agent. The proxy here is a port nothing listens on: a request that went to it would fail.
test('a request with its own createConnection does not go to the environment\'s proxy, as on node', async (t) => {
  if (skip(t)) return;
  const dead = 'http://127.0.0.1:9';
  await compare('proxy', 2, { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: dead, HTTPS_PROXY: dead, http_proxy: dead, https_proxy: dead, NO_PROXY: '', no_proxy: '' });
});

// What this engine cannot do is refused by name, from the call, before anything is sent.
test('net.connect and tls.connect refuse by name a unix socket, and TLS over a caller\'s socket', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-netr-'));
  try {
    const f = path.join(dir, 'r.cjs');
    fs.writeFileSync(f, `const net = require('net'); const tls = require('tls');
      const code = (fn) => { try { fn(); return 'NO THROW'; } catch (e) { return [e.code, e.option]; } };
      console.log(JSON.stringify([code(() => net.connect('/tmp/x.sock')), code(() => net.connect({ path: '/tmp/x.sock' })),
        code(() => tls.connect({ path: '/tmp/x.sock' })), code(() => tls.connect({ socket: new net.Socket() })), code(() => new tls.TLSSocket(new net.Socket())),
        code(() => tls.connect({ port: 1, checkServerIdentity() {} })) ]));`);
    const [cmd, argv] = engineSpawn(['run', LOADER, f]);
    const got = run(cmd, argv, {}, 'shim');
    const REF = 'ERR_SHIM_UNSUPPORTED_OPTION';
    assert.deepStrictEqual(got.map((x) => (x[1] ? x : [x[0]])), [[REF, 'path'], [REF, 'path'], [REF, 'path'], [REF, 'socket'], [REF, 'socket'], ['ERR_SHIM_HTTPS_UNSUPPORTED_TLS_OPTION']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// What the engine does not hand back (the peer's certificate) is refused by name. The bundle asks from a 'secureConnect'
// listener, where a throw would end the process: there it is the socket's 'error'.
test('TLSSocket#getPeerCertificate is refused by name, and from a secureConnect listener is the socket\'s error', async (t) => {
  if (skip(t)) return;
  const { env, dir } = await theOrigin();
  const f = path.join(dir, 'peer.cjs');
  fs.writeFileSync(f, `const tls = require('tls'); const out = [];
    const s = tls.connect({ port: JSON.parse(process.env.PROBE_PORTS).tls, host: '127.0.0.1', rejectUnauthorized: false });
    s.once('secureConnect', () => { out.push('asked'); s.getPeerCertificate(true); out.push('answered'); });
    s.on('error', (e) => out.push(e.code)); s.on('close', () => console.log(JSON.stringify(out)));`);
  const [cmd, argv] = engineSpawn(['run', LOADER, f]);
  assert.deepStrictEqual(run(cmd, argv, env, 'shim'), ['asked', 'ERR_SHIM_TLS_NOT_HANDED_BACK']);
});
