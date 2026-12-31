'use strict';
// Every TLS option a caller gives a client is HONOURED or REFUSED BY NAME, never ignored (2026-11-23).
//
// WHAT WAS SILENT, measured against host node and native Claude Code 2.1.330 (Bun 1.4.4):
//   - axios (npm 1.15.2) with `httpsAgent: new https.Agent({ ca })` answered 200 from a server that ca does not cover,
//     where node fails UNABLE_TO_GET_ISSUER_CERT_LOCALLY: the engine's global XMLHttpRequest made axios pick its xhr
//     adapter, which takes no agent. Node and native Bun have no XMLHttpRequest; the node-shim now has none either.
//   - Bun's fetch/WebSocket `tls` option ({ ca, cert, key, passphrase } on EVERY request the bundle makes: its CA
//     list, which BLOCKS four roots the engine trusts, and the CLAUDE_CODE_CLIENT_CERT identity) was read by neither
//     engine. Now the engine's default trust is settable (tls.setDefaultCACertificates -> txiki-default-ca.patch, which
//     the bundle calls with that same list), a tls.ca equal to it is honoured, and anything else is refused by name.
//   - node:https honoured ca/cert/key/servername/rejectUnauthorized already, but ignored crl, sigalgs, ecdhCurve,
//     session... (now refused), joined an array `cert` with ',' (corrupting it), let a request's ca beat its agent's
//     (node: the agent's wins), and answered ECONNFAILED for every verification failure (now node's codes, from the
//     verify detail txiki-tls-verify-detail.patch puts on the handshake error).
//
// THE RATCHET: the two censuses below. The list of options is NODE'S (read out of the host node's own source) and
// BUN'S (recorded from native's own fetch: test/fixtures/bun-tls-option-reads-native.json); a name in either list
// that the shim neither honours nor refuses goes red, so the next option a runtime grows cannot be silently ignored.
// Hermetic: a self-minted CA (test/lib/self-signed-cert.cjs testPki) and local servers; no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn, spawnSync } = require('node:child_process');
const { testPki, selfSignedCert } = require('../lib/self-signed-cert.cjs');
const { engineSpawn, LOADER, runLoader, skipUnlessTjs, REPO } = require('../lib/node-shim-helper.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const HTTP = path.join(REPO, 'libexec/node-shim/modules/http.cjs');
const BUN_SHIM = path.join(REPO, 'libexec/bun-shim.cjs');

function haveOpenssl(t) {
  if (spawnSync('openssl', ['version'], { encoding: 'utf8' }).status === 0) return true;
  t.skip('no openssl on PATH; cannot mint the test certificates');
  return false;
}

// Mint the PKI and start the origin (host node, the oracle's fixed point): -> { pki, ports, stop }.
async function startOrigins() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-options-'));
  const pki = testPki(dir);
  pki.ipCN = selfSignedCert(dir, { name: 'ipCN', san: null });
  pki.ipDNS = selfSignedCert(dir, { name: 'ipDNS', san: 'DNS:127.0.0.1' });
  const proc = spawn(process.execPath, [path.join(FIXTURES, 'tls-options-origin.cjs'), JSON.stringify(pki)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });
  const ports = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`origin printed no PORTS line:\n${stderr}`)), 15000);
    proc.stdout.on('data', (d) => {
      buf += d;
      const m = /PORTS (\{.*\})/.exec(buf);
      if (m) { clearTimeout(timer); resolve(JSON.parse(m[1])); }
    });
    proc.on('close', (code) => { clearTimeout(timer); reject(new Error(`origin exited (${code}):\n${stderr}`)); });
  });
  return { dir, pki, ports, stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// ---- node:https, differentially ----------------------------------------------------------------------------------
test('https client: verification, trust and client certificates answer as host node does', async (t) => {
  if (skipUnlessTjs(t) || !haveOpenssl(t)) return;
  const o = await startOrigins();
  try {
    const env = { PROBE_PKI: JSON.stringify(o.pki), PROBE_PORTS: JSON.stringify(o.ports) };
    const probe = path.join(FIXTURES, 'tls-options-probe.cjs');
    const n = spawnSync(process.execPath, [probe], { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } });
    assert.strictEqual(n.status, 0, `host node oracle failed:\n${n.stderr}`);
    const r = runLoader(probe, [], { env, timeout: 60000 });
    assert.strictEqual(r.status, 0, `tjs probe failed:\n${r.stderr}`);
    const node = JSON.parse(n.stdout); const shim = JSON.parse(r.stdout);
    if (!o.pki.expired) t.diagnostic('this openssl cannot mint an expired certificate (< 3.4): the CERT_HAS_EXPIRED row is not run');
    for (const [k, want] of Object.entries(node)) {
      const got = shim[k];
      if (want.error !== undefined) {
        // the code is node's exactly; the message is node's OpenSSL reason, which node 24 follows with a hint about
        // --use-system-ca and (for a name mismatch) the certificate's altnames, neither of which a node-shim can add
        if (want.error === 'UNABLE_TO_GET_ISSUER_CERT') {   // an intermediate alone in `ca`: refused here too, under another code
          assert.match(String(got && got.error), /^UNABLE_TO_/, `row '${k}': node failed ${want.error}, the shim answered ${JSON.stringify(got)}`);
          continue;
        }
        assert.ok(got && got.error === want.error, `row '${k}': node failed ${want.error}, the shim answered ${JSON.stringify(got)}`);
        assert.ok(got.message && want.message.startsWith(got.message), `row '${k}': '${got.message}' is not node's '${want.message}'`);
      } else {
        assert.deepStrictEqual(got, want, `row '${k}' diverged from node`);
      }
    }
    assert.deepStrictEqual(Object.keys(shim).sort(), Object.keys(node).sort());
  } finally { o.stop(); }
});

// ---- the node TLS option census (the ratchet) --------------------------------------------------------------------
// node's TLS options: what tls.connect, tls.createSecureContext and configSecureContext read from their options, minus
// what net.connect reads (those are the socket's, not TLS's) and three tls.connect reads that are no caller's TLS
// choice: highWaterMark (stream buffering), singleUse (tls.connect sets it itself) and socket (an existing socket to
// wrap: a connection target, refused by the client's own createConnection/socketPath rows).
const NOT_TLS = ['highWaterMark', 'singleUse', 'socket'];
function nodeTlsOptions() {
  const src = `
    const tls = require('tls'); const net = require('net'); const sc = require('internal/tls/secure-context');
    const reads = (s) => [...s.matchAll(/\\boptions\\.([A-Za-z_]\\w*)/g)].map((m) => m[1]);
    const destructured = (s) => [...s.matchAll(/(?:const|let)\\s*\\{([^}]*)\\}\\s*=\\s*options/g)]
      .flatMap((m) => m[1].split(',').map((x) => x.trim().split(/[:=\\s]/)[0]).filter(Boolean));
    const tlsSrc = [tls.connect, tls.createSecureContext, sc.configSecureContext].map(String).join('\\n');
    const netSrc = [net.Socket, net.Socket.prototype.connect, net.connect].map(String).join('\\n');
    const netKeys = new Set(reads(netSrc));
    const names = new Set([...reads(tlsSrc), ...destructured(tlsSrc)].filter((k) => !netKeys.has(k)));
    console.log(JSON.stringify([...names].sort()));`;
  const r = spawnSync(process.execPath, ['--expose-internals', '-e', src], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `could not read node's TLS options from its own source:\n${r.stderr}`);
  return JSON.parse(r.stdout).filter((k) => !NOT_TLS.includes(k));
}

// The censuses are guards (test/guard.cjs): read() is the runtime's option names and the shim's tables, scan() names
// every option in neither, and each control is the real tables with one name dropped, which must go red.
function readNodeCensus() {
  const { TLS_OPTIONS_HONOURED, UNSUPPORTED_TLS_OPTIONS } = require(HTTP)._internals.tls;
  return { names: nodeTlsOptions(), honoured: TLS_OPTIONS_HONOURED, refused: UNSUPPORTED_TLS_OPTIONS };
}
guardTests(defineGuard({
  name: 'tls-option-census-node',
  floor: 30,
  read: readNodeCensus,
  scan({ names, honoured, refused }) {
    const findings = [];
    // a floor on the derivation itself, so a node whose source moved cannot pass this vacuously
    for (const k of ['ca', 'cert', 'key', 'servername', 'rejectUnauthorized', 'checkServerIdentity', 'crl', 'minVersion', 'pfx']) {
      if (!names.includes(k)) findings.push(`the derivation from node's source lost '${k}' (got ${names.join(', ')})`);
    }
    for (const k of honoured.filter((x) => refused.includes(x))) findings.push(`'${k}' is both honoured and refused`);
    for (const k of names.filter((x) => !honoured.includes(x) && !refused.includes(x))) {
      findings.push(`node reads TLS option '${k}' and node-shim's https client neither honours nor refuses it, so it `
        + 'IGNORES it (libexec/node-shim/modules/http.cjs TLS_OPTIONS_HONOURED / UNSUPPORTED_TLS_OPTIONS)');
    }
    return { findings, examined: names.length };
  },
  control() {
    const r = readNodeCensus();
    return { ...r, refused: r.refused.filter((k) => k !== 'crl') };
  },
}));

test('census: each refused TLS option throws ERR_SHIM_HTTPS_UNSUPPORTED_TLS_OPTION before any connection', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-refused-'));
  const f = path.join(dir, 'refused.cjs');
  fs.writeFileSync(f, `
const https = require('node:https');
const { UNSUPPORTED_TLS_OPTIONS } = require('node:http')._internals.tls;
const out = {};
for (const k of UNSUPPORTED_TLS_OPTIONS) {
  const v = /^(?:checkServerIdentity|pskCallback)$/.test(k) ? () => undefined : (/^(?:enableTrace|requestOCSP|honorCipherOrder|allowPartialTrustChain)$/.test(k) ? true : 'x');
  for (const where of ['request', 'agent']) {
    try {
      const o = { host: '127.0.0.1', port: 9, path: '/' };
      if (where === 'request') o[k] = v; else o.agent = new https.Agent({ [k]: v });
      https.request(o).on('error', () => {});
      out[k + '/' + where] = 'NOT REFUSED';
    } catch (e) { out[k + '/' + where] = e.code; }
  }
}
console.log(JSON.stringify(out));
`);
  try {
    const r = runLoader(f);
    assert.strictEqual(r.status, 0, r.stderr);
    for (const [k, code] of Object.entries(JSON.parse(r.stdout))) {
      assert.strictEqual(code, 'ERR_SHIM_HTTPS_UNSUPPORTED_TLS_OPTION', `TLS option ${k} was not refused by name`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- Bun's tls option (fetch, WebSocket) --------------------------------------------------------------------------
function readBunCensus() {
  const native = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'bun-tls-option-reads-native.json'), 'utf8'));
  const { honoured, falseIsUnset, refused } = require(BUN_SHIM)._bunTlsKeys;
  return { native, named: [...honoured, ...falseIsUnset, ...refused] };
}
guardTests(defineGuard({
  name: 'tls-option-census-bun',
  floor: 20,
  read: readBunCensus,
  scan({ native, named }) {
    const findings = [];
    if (new Set(named).size !== named.length) findings.push("a key is in more than one of bun-shim's lists");
    for (const surface of ['fetch', 'WebSocket']) {
      for (const k of native[surface].filter((x) => !named.includes(x))) {
        findings.push(`native Bun's ${surface} reads tls key '${k}' and bun-shim neither honours nor refuses it, so it `
          + 'is IGNORED (libexec/bun-shim.cjs BUN_TLS_*)');
      }
    }
    // and nothing named that Bun does not read: a stale name would hide a renamed one
    for (const k of named.filter((x) => !native.fetch.includes(x))) findings.push(`bun-shim names '${k}', which Bun does not read`);
    return { findings, examined: Math.min(native.fetch.length, native.WebSocket.length) };
  },
  control() {
    const r = readBunCensus();
    return { ...r, named: r.named.filter((k) => k !== 'cert') };
  },
}));

test('bun-shim tls check: the default trust is honoured; anything it cannot apply is refused by name', () => {
  const { _checkBunTls } = require(BUN_SHIM);
  const tls = require('node:tls');
  const def = tls.getCACertificates('default');
  const url = 'https://api.example.test/v1';
  const refusal = (opts, option, u = url) => assert.throws(() => _checkBunTls(opts, u),
    (e) => e.code === 'ERR_CLODE_UNSUPPORTED_TLS_OPTION' && e.option === option, `expected tls.${option} refused`);
  // honoured
  for (const ok of [undefined, null, false, {}, { ca: def }, { ca: [...def].reverse() }, { ca: def.join('\n') },
    { rejectUnauthorized: true }, { serverName: 'api.example.test' }, { servername: 'API.example.test' },
    { requestCert: false, lowMemoryMode: false, allowPartialTrustChain: false }]) {
    assert.doesNotThrow(() => _checkBunTls(ok, url), `refused ${JSON.stringify(ok && Object.keys(ok))}`);
  }
  // an http: URL: Bun applies no tls at all
  assert.doesNotThrow(() => _checkBunTls({ cert: 'x', ca: ['nope'] }, 'http://127.0.0.1:1/'));
  // refused
  refusal({ ca: def.slice(1) }, 'ca');                                  // trusts one fewer than the engine would
  const another = def[0].replace(/(-----BEGIN CERTIFICATE-----\s*)(\S{8})/, (m, h, b) => h + (b === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA'));
  assert.notStrictEqual(another, def[0]);
  refusal({ ca: [...def, another] }, 'ca');                             // and one more
  refusal({ cert: 'pem', key: 'pem' }, 'cert');
  refusal({ key: 'pem' }, 'key');
  refusal({ passphrase: 'p' }, 'passphrase');
  refusal({ checkServerIdentity: () => undefined }, 'checkServerIdentity');
  refusal({ rejectUnauthorized: false }, 'rejectUnauthorized');
  refusal({ serverName: 'other.example' }, 'serverName');
  refusal({ minVersion: 'TLSv1.3' }, 'minVersion');
  refusal({ caFile: '/etc/ssl/cert.pem' }, 'caFile');
  refusal({ requestCert: true }, 'requestCert');
  refusal({ cert: 'pem' }, 'cert', 'wss://api.example.test/ws');
});

test('_wsArgs: Bun tls keys become node tls.connect options for npm ws, or are refused', () => {
  const { _wsArgs } = require(BUN_SHIM);
  assert.deepStrictEqual(_wsArgs('wss://x', { tls: { serverName: 'x', ca: 'C', rejectUnauthorized: false, lowMemoryMode: false } }),
    ['wss://x', undefined, { servername: 'x', ca: 'C', rejectUnauthorized: false }]);
  assert.throws(() => _wsArgs('wss://x', { tls: { caFile: '/x' } }), { code: 'ERR_CLODE_UNSUPPORTED_TLS_OPTION' });
});

// ---- under the engine: fetch, setDefaultCACertificates, no XMLHttpRequest, axios ---------------------------------
test('engine: fetch honours tls.ca through the default trust, refuses another set, and axios keeps its agent', async (t) => {
  if (skipUnlessTjs(t) || !haveOpenssl(t)) return;
  let axiosPath = null;
  try { axiosPath = require.resolve('axios/dist/node/axios.cjs', { paths: [path.dirname(__dirname)] }); } catch { /* row skipped below */ }
  const o = await startOrigins();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-fetch-'));
  const f = path.join(dir, 'fetch.cjs');
  fs.writeFileSync(f, `
require(${JSON.stringify(BUN_SHIM)});
const tls = require('node:tls'); const https = require('node:https'); const fs = require('node:fs');
const pki = JSON.parse(process.env.PROBE_PKI); const ports = JSON.parse(process.env.PROBE_PORTS);
const CA = fs.readFileSync(pki.ca.cert, 'utf8'); const CA2 = fs.readFileSync(pki.ca2.cert, 'utf8');
const url = 'https://127.0.0.1:' + ports.leaf + '/f';
const out = { xhr: typeof XMLHttpRequest };
const go = async (label, init) => {
  try { const r = await fetch(url, init); out[label] = r.status; await r.text(); }
  catch (e) { out[label] = e.code === 'ERR_CLODE_UNSUPPORTED_TLS_OPTION' ? 'refused:' + e.option : 'failed'; }
};
(async () => {
  await go('beforeSet', {});
  tls.setDefaultCACertificates([CA]);
  out.defaultIsSet = tls.getCACertificates('default').length;
  await go('afterSet', {});
  await go('caIsDefault', { tls: { ca: [CA] } });
  await go('caOther', { tls: { ca: [CA2] } });
  await go('clientCert', { tls: { ca: [CA], cert: 'x', key: 'y' } });
  tls.setDefaultCACertificates([CA2]);
  await go('afterReset', {});
  try { tls.setDefaultCACertificates(['no certificate here']); out.garbageSet = 'accepted'; } catch (e) { out.garbageSet = e.code; }
  if (process.env.AXIOS) {
    const axios = require(process.env.AXIOS);
    for (const [label, ca] of [['axiosNotInCa', CA2], ['axiosTrusted', CA]]) {
      try { const r = await axios.get(url, { maxRedirects: 0, httpsAgent: new https.Agent({ ca }) }); out[label] = r.status; }
      catch (e) { out[label] = e.code; }
    }
  }
  console.log(JSON.stringify(out)); process.exit(0);
})();
`);
  try {
    const env = { PROBE_PKI: JSON.stringify(o.pki), PROBE_PORTS: JSON.stringify(o.ports), ...(axiosPath ? { AXIOS: axiosPath } : {}) };
    const r = runLoader(f, [], { env, timeout: 60000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepStrictEqual(got, {
      xhr: 'undefined',                 // node and native Bun have no XMLHttpRequest
      beforeSet: 'failed',              // the engine's compiled-in roots do not cover the test CA
      defaultIsSet: 1,
      afterSet: 200,                    // setDefaultCACertificates replaced fetch's trust
      caIsDefault: 200,                 // tls.ca = the default in force: honoured
      caOther: 'refused:ca',            // any other set: refused by name, not ignored
      clientCert: 'refused:cert',       // a client certificate fetch cannot present: refused
      afterReset: 'failed',             // replaced again: the test CA is no longer trusted
      garbageSet: 'ERR_CRYPTO_OPERATION_FAILED',
      ...(axiosPath ? { axiosNotInCa: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', axiosTrusted: 200 } : {}),
    });
    if (!axiosPath) t.diagnostic('axios is not installed under test/ (npm install --prefix test): the axios rows were not run');
  } finally { o.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- connect-multiple: a failed handshake ends the attempt, as node's does ----------------------------------------
test('connect-multiple: a TLS handshake failure is final, not a reason to try the next address', async () => {
  const { makeConnectMultiple } = require(path.join(REPO, 'libexec/node-shim/internal/connect-multiple.cjs'));
  const tried = [];
  const verifyFailure = Object.assign(new Error('X509 - Certificate verification failed'), { mbedtlsCode: -0x2700, verifyFlags: 8 });
  const { connectHost } = makeConnectMultiple({
    lookup: async () => [{ address: '10.0.0.1', family: 4 }, { address: '10.0.0.2', family: 4 }],
    connect: async (transport, address) => { tried.push(address); throw verifyFailure; },
  });
  await assert.rejects(connectHost('tls', 'example.test', 443, {}, {}), (e) => e === verifyFailure);
  assert.deepStrictEqual(tried, ['10.0.0.1']);
});

// Run this same client under node and the shim. Let both exit naturally so a live handle fails the test.
async function transportClient(ports, pki) {
  const tls = require('node:tls');
  const net = require('node:net');
  const read = require('node:fs').readFileSync;
  const credentials = (ca, identity) => ({ ca: read(ca.cert), cert: read(identity.cert), key: read(identity.key) });
  const origin = credentials(pki.ca, pki.client);
  const proxy = credentials(pki.ca2, pki.proxyClient);
  const results = {};
  const connect = (socket, event) => new Promise((resolve, reject) => {
    socket.once('error', reject).once(event, () => {
      // The wrapper alone must handle transport errors after takeover.
      socket.off('error', reject);
      resolve();
    });
  });
  async function run(name, options = {}) {
    const nested = name.startsWith('nested');
    const port = nested ? ports.nested : name.startsWith('abort') ? ports.timeout : ports[name] || ports.origin;
    const address = { host: '127.0.0.1', port };
    const control = new AbortController();
    const inferred = name === 'fresh' || name === 'reused';
    let socket;
    if (inferred) {
      socket = new net.Socket();
      if (name === 'reused') {
        socket.connect({ host: '127.0.0.1', port: ports.timeout });
        await connect(socket, 'connect');
        const closed = new Promise((resolve) => socket.once('close', resolve));
        socket.destroy();
        await closed;
      }
      socket.connect({ host: 'other.test', port: ports.localhost, family: 4,
        lookup: (host, opts, cb) => process.nextTick(cb, null, '127.0.0.1', 4) });
    } else if (nested) {
      socket = tls.connect({ ...address, ...proxy, servername: 'proxy.test', highWaterMark: 64 });
    } else {
      if (name === 'abortShared') address.signal = control.signal;
      socket = net.connect(address);
    }
    const row = results[name] = { secure: 0, close: 0, transportClose: 0, errors: [], response: '' };
    const closed = new Promise((resolve) => socket.on('close', () => {
      if (name === 'abortShared') row.errorHandlersAtClose = socket.listenerCount('error');
      row.transportClose++;
      resolve();
    }));
    await connect(socket, nested ? 'secureConnect' : 'connect');
    if (nested && typeof globalThis.__tjs_tls_session === 'function') {
      // Without a tunnel destination the shim must refuse before transferring
      // ownership. The usable outer socket then carries the actual test.
      try { tls.connect({ socket, ...origin }); }
      catch (err) { row.unnamed = [err.code, err.option, socket.bytesWritten]; }
    }
    if (name === 'buffered') {
      // As at the end of a CONNECT response, return the already-read tunnel
      // bytes to the socket. The server sends no more data after this alert.
      const bytes = [];
      for (let count = 0; count < 7;) {
        const chunk = await new Promise((resolve) => socket.once('data', resolve));
        bytes.push(chunk);
        count += chunk.length;
      }
      socket.pause();
      socket.unshift(Buffer.concat(bytes));
    }
    let client;
    try {
      const peer = inferred ? { ca: read(pki.localhost.cert) } : { host: '127.0.0.1' };
      client = tls.connect({ socket, signal: control.signal, ALPNProtocols: ['http/1.1'], ...origin, ...peer, ...options });
    } catch (err) {
      if (name !== 'wrongKey') throw err;
      row.errors.push(err.code);
      socket.destroy();
      return closed;
    }
    client.on('error', (err) => {
      row.errors.push(err.code);
      if (inferred) row.host = err.host;
    });
    client.on('data', (chunk) => { row.response += chunk; });
    client.on('secureConnect', () => {
      row.secure++;
      row.authorized = client.authorized;
      row.alpn = client.alpnProtocol;
      row.room = client.write(Buffer.alloc(180000, 65));
    });
    client.on('drain', () => { row.drained = true; });
    if (name.startsWith('abort')) {
      client.write('never sent', (err) => { row.writeErrors = (row.writeErrors || 0) + Number(!!err); });
      setTimeout(() => { control.abort(); control.abort(); client.destroy(); }, 10);
    } else if (name === 'timeout') {
      client.setTimeout(30, () => { row.timeout = true; client.destroy(); });
    }
    await Promise.all([closed, new Promise((resolve) => client.on('close', () => { row.close++; resolve(); }))]);
    if (name === 'abortShared') row.errorHandlersAfterClose = socket.listenerCount('error');
  }
  await run('origin');
  await run('nested', { servername: 'localhost' });
  await run('nestedWrongRoot', { servername: 'localhost', ca: proxy.ca });
  await run('fresh');
  await run('reused');
  await run('wrongName', { servername: 'other.test' });
  await run('wrongRoot', { ca: proxy.ca });
  await run('wrongIP', { host: '127.0.0.2' });
  await run('eof');
  await run('timeout');
  for (let i = 0; i < 8; i++) await run('abort' + i);
  await run('abortShared');
  await run('buffered');
  await run('wrongKey', { key: proxy.key });
  console.log(JSON.stringify(results));
}

test('tls.connect wraps connected TCP and TLS sockets with independent verification', async (t) => {
  if (skipUnlessTjs(t) || !haveOpenssl(t)) return;
  const tls = require('node:tls');
  const net = require('node:net');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-stream-'));
  const peers = new Set();
  const servers = [];
  t.after(() => {
    for (const peer of peers) peer.destroy();
    for (const server of servers) server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const pki = testPki(dir, { proxy: true });
  pki.localhost = selfSignedCert(dir, { name: 'localhost', cn: 'localhost', san: 'DNS:localhost' });
  const observed = [];
  const track = (peer) => {
    peers.add(peer);
    peer.on('error', () => peer.destroy()).on('close', () => peers.delete(peer));
  };
  const listen = async (server) => {
    servers.push(server);
    server.on('connection', track);
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    return server.address().port;
  };
  const serve = (name, cert, ca, accept) => listen(tls.createServer({
    cert: fs.readFileSync(cert.cert), key: fs.readFileSync(cert.key), ca: fs.readFileSync(ca.cert),
    requestCert: true, rejectUnauthorized: true, ALPNProtocols: ['http/1.1'],
  }, (socket) => {
    socket.on('error', () => socket.destroy());
    observed.push([name, socket.servername || false, socket.getPeerCertificate().subject.CN]);
    accept(socket);
  }));
  const localhost = await serve('localhost', pki.localhost, pki.ca, (socket) => socket.end('unexpected'));
  const origin = await serve('origin', pki.leaf, pki.ca, (socket) => {
    let bytes = 0;
    socket.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes === 180000) socket.end('ok');
    });
  });
  const nested = await serve('proxy', pki.proxy, pki.ca2, (socket) => {
    const upstream = net.connect(origin, '127.0.0.1');
    track(upstream);
    socket.on('close', () => upstream.destroy());
    // A closed pipe destination pauses its source. Keep reading the outer
    // session to observe its close_notify/FIN after the inner one has ended.
    upstream.on('close', () => socket.resume());
    socket.pipe(upstream);
    upstream.once('data', (first) => {
      upstream.pause();
      socket.write(first.subarray(0, 2));
      setImmediate(() => { socket.write(first.subarray(2)); upstream.pipe(socket); });
    });
  });
  const timeout = await listen(net.createServer((socket) => socket.resume()));
  const eof = await listen(net.createServer((socket) => socket.once('data', () => socket.end())));
  const buffered = await listen(net.createServer((socket) => {
    socket.resume();
    socket.write(Buffer.from([21, 3, 3, 0, 2, 2, 40]));  // TLS fatal handshake_failure
  }));
  const file = path.join(dir, 'transport.cjs');
  fs.writeFileSync(file, `(${transportClient})(${JSON.stringify({ origin, nested, timeout, eof, buffered, localhost })}, ${JSON.stringify(pki)}).catch(e => { console.error(e); process.exit(1); });`);
  for (const [cmd, argv] of [[process.execPath, [file]], engineSpawn(['run', LOADER, file])]) {
    observed.length = 0;
    const output = await new Promise((resolve, reject) => execFile(cmd, argv,
      { timeout: 20000 }, (e, stdout, stderr) => {
        if (e) reject(e);
        else if (/ABORT_ERR|AbortError/.test(stderr)) reject(new Error(stderr));
        else resolve(stdout);
      }));
    const rows = JSON.parse(output);
    if (cmd !== process.execPath) {
      assert.equal(rows.abortShared.errorHandlersAtClose, 1);
      assert.equal(rows.abortShared.errorHandlersAfterClose, 0);
      assert.deepStrictEqual(rows.nested.unnamed, ['ERR_SHIM_UNSUPPORTED_OPTION', 'host', 0]);
    }
    for (const [name, row] of Object.entries(rows)) {
      const success = ['origin', 'nested'].includes(name);
      assert.equal(row.secure, success ? 1 : 0, name);
      assert.equal(row.close, name === 'wrongKey' ? 0 : 1, name);
      assert.equal(row.transportClose, 1, name);
      if (success) {
        assert.equal(row.authorized, true);
        assert.equal(row.alpn, 'http/1.1');
        assert.equal(row.room, false);
        assert.equal(row.drained, true);
        assert.equal(row.response, 'ok');
        assert.deepStrictEqual(row.errors, []);
      }
    }
    for (const row of [rows.fresh, rows.reused]) {
      assert.deepStrictEqual(row.errors, ['ERR_TLS_CERT_ALTNAME_INVALID']);
      assert.equal(row.host, 'other.test');
    }
    assert.deepStrictEqual(rows.wrongName.errors, ['ERR_TLS_CERT_ALTNAME_INVALID']);
    assert.deepStrictEqual(rows.wrongIP.errors, ['ERR_TLS_CERT_ALTNAME_INVALID']);
    assert.deepStrictEqual(rows.eof.errors, ['ECONNRESET']);
    assert.equal(rows.timeout.timeout, true);
    assert.deepStrictEqual(rows.timeout.errors, []);
    for (let i = 0; i < 8; i++) {
      assert.deepStrictEqual(rows['abort' + i].errors, ['ABORT_ERR']);
      assert.equal(rows['abort' + i].writeErrors, 1);
    }
    // Node 26 forwards both AbortErrors to the wrapper. The shim settles
    // only once, even if the transport has already queued its error.
    const shared = rows.abortShared;
    assert.equal(shared.writeErrors, 1);
    assert.deepStrictEqual([...new Set(shared.errors)], ['ABORT_ERR']);
    if (cmd !== process.execPath) assert.equal(shared.errors.length, 1);
    assert.equal(rows.buffered.errors.length, 1);
    if (cmd === process.execPath) assert.match(rows.buffered.errors[0], /ALERT_HANDSHAKE_FAILURE$/);
    else assert.equal(rows.buffered.errors[0], 'ERR_SHIM_TLS_HANDSHAKE');
    assert.deepStrictEqual(rows.wrongRoot.errors, ['SELF_SIGNED_CERT_IN_CHAIN']);
    assert.deepStrictEqual(rows.nestedWrongRoot.errors, ['SELF_SIGNED_CERT_IN_CHAIN']);
    assert.deepStrictEqual(rows.wrongKey.errors, ['ERR_OSSL_X509_KEY_VALUES_MISMATCH']);
    assert.deepStrictEqual(observed, [['origin', false, 'test client'], ['proxy', 'proxy.test', 'proxy client'],
      ['origin', 'localhost', 'test client'], ['proxy', 'proxy.test', 'proxy client']]);
    for (let i = 0; peers.size && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(peers.size, 0, 'transport peer still open after client exited');
  }
});

test('tls.connect refuses a missing session adapter before writing or taking ownership', async (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-floor-'));
  const file = path.join(dir, 'floor.cjs');
  const seen = [];
  const server = require('node:net').createServer((socket) => socket.on('data', (chunk) => seen.push(chunk)));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  fs.writeFileSync(file, `
    const tls = require('node:tls');
    const socket = require('node:net').connect(${server.address().port}, '127.0.0.1', () => {
      if (typeof globalThis.__tjs_tls_session === 'function') globalThis.__tjs_tls_session = undefined;
      try { tls.connect({ socket, host: 'example.test' }); }
      catch (e) { console.log(JSON.stringify([e.code, e.option, socket.destroyed, socket.bytesWritten])); }
      socket.destroy();
    });
  `);
  const [cmd, args] = engineSpawn(['run', LOADER, file]);
  const output = await new Promise((resolve, reject) => execFile(cmd, args,
    { timeout: 10000, env: { ...process.env, CLODE_ENGINE_FLOOR_LOG: '' } }, (e, stdout) => e ? reject(e) : resolve(stdout)));
  assert.deepStrictEqual(JSON.parse(output), ['ERR_CLODE_ENGINE_FLOOR', 'socket', false, 0]);
  assert.equal(seen.length, 0);
});
