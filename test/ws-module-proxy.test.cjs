'use strict';
// The bundle's require('ws') takes Bun's `proxy` and `tls` as native's does, under naude and under quaude (2026-12-27).
//
// WHAT WAS WRONG. bun-shim handed the bundle npm ws as it is, and npm ws reads neither option. 2.1.337 passes both, from
// the Monitor tool, voice (whose headers hold the OAuth bearer) and the Chrome bridge: behind a proxy each of them dialled
// its server DIRECTLY, bearer and all, a tls.ca was not applied, a client certificate was never sent, and nothing said
// so. Measured here with this file's rows and the bun-shim of d3a1e5cd, naude and quaude alike.
//
// THE RATCHET: fixtures/ws-module-rows.cjs, recorded inside native's own Bun (ws-module-native.json) and run here under
// host node (naude) and under tjs + node-shim (quaude), compared row by row: the events the caller got AND what arrived
// at every server, so "went direct" is seen from the other end. Re-record with
//   WS_MODULE_RECORD=<native claude binary> node test/run.mjs test/ws-module-proxy.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { testPki } = require('./self-signed-cert.cjs');
const { spawnCollect } = require('./spawn-collect.cjs');
const { engineSpawn, skipUnlessTjs, LOADER, REPO } = require('./node-shim-helper.cjs');
const { preloadOption } = require('../scripts/lib/native-oracle.cjs');

const FIX = path.join(__dirname, 'fixtures');
const ROWS = path.join(FIX, 'ws-module-rows.cjs');
const NATIVE = path.join(FIX, 'ws-module-native.json');
const BUN_SHIM = path.join(REPO, 'libexec/bun-shim.cjs');
const WS_DIR = path.join(REPO, 'deps/claude/node_modules/ws');

// Starts the servers; -> { dir, env: WS_ROWS for the rows file, stop }
async function servers() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-module-'));
  let proc = null;
  const stop = () => { if (proc) proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); };
  try {
    const pki = testPki(dir, { proxy: true });
    const log = path.join(dir, 'log');
    fs.writeFileSync(log, '');
    proc = spawn(process.execPath, [path.join(FIX, 'ws-module-servers.cjs'), log, pki.leaf.cert, pki.leaf.key, pki.ca.cert,
      pki.proxy.cert, pki.proxy.key, pki.ca2.cert],
      { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, WS_DIR } });
    const ports = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stdout.on('data', (d) => { buf += d; const m = /PORTS (.*)\n/.exec(buf); if (m) resolve(JSON.parse(m[1])); });
      proc.on('close', (code) => reject(new Error(`the servers exited (${code})`)));
    });
    return { dir, stop, rows: { log, ports, ca: pki.ca.cert, ca2: pki.ca2.cert, client: pki.client, proxyClient: pki.proxyClient } };
  } catch (e) { stop(); throw e; }
}
function skip(t) {
  if (!fs.existsSync(WS_DIR)) { t.skip('no deps/claude/node_modules/ws (npm ci --prefix deps/claude)'); return true; }
  if (spawnSync('openssl', ['version']).status !== 0) { t.skip('no openssl on PATH; cannot mint a test certificate'); return true; }
  return false;
}
// no proxy of the shell's own: a row sets what it needs
const BARE = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(https?|all|no)_proxy$/i.test(k)));
// Runs `file` with bun-shim loaded first, as a built naude or quaude loads it, ws installed beside it.
async function under(who, s, file, env = {}) {
  const f = path.join(s.dir, `${path.basename(file)}.${who}.cjs`);
  fs.writeFileSync(f, `require(${JSON.stringify(BUN_SHIM)});\nrequire(${JSON.stringify(file)});\n`);
  const [cmd, argv] = who === 'naude' ? [process.execPath, [f]] : engineSpawn(['run', LOADER, f]);
  const r = await spawnCollect(cmd, argv, { env: { ...BARE, NODE_PATH: path.dirname(WS_DIR), WS_ROWS: JSON.stringify(s.rows), ...env } }, { timeoutMs: 180000 });
  assert.strictEqual(r.status, 0, `${who}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
const native = () => { const { _recorded, ...rows } = JSON.parse(fs.readFileSync(NATIVE, 'utf8')); return rows; };
const rowsApart = (want, got) => Object.keys({ ...want, ...got }).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(got[k]))
  .map((row) => ({ row, want: want[row], got: got[row] }));

// Assert the wire observations separately. A recording with two wrong endpoints cannot turn the test green.
function checkHops(rows) {
  for (const client of ['monitor', 'voice', 'chrome', 'global']) {
    for (const kind of ['ws.split', 'wss.split', 'wss.splitRefused', 'wss.splitBadProxy', 'wss.splitBadOrigin']) {
      const key = `${client}.${kind}`;
      const { events, arrivals } = rows[key];
      const directConnections = arrivals.filter((a) => a.direct).length;
      assert.equal(directConnections, 0, key);
      const [proxy, connection, origin] = arrivals;
      assert.equal(proxy?.to, 'split', key);
      assert.equal(proxy.auth, undefined, key);
      const proxyAuthorizationAtOrigin = origin?.proxyAuthorization;
      assert.equal(proxyAuthorizationAtOrigin, undefined, key);
      assert.equal(origin?.proxyExtra, undefined, key);
      if (kind.endsWith('BadProxy')) {
        assert.equal(proxy.line, 'a TLS handshake that failed', key);
      } else {
        assert.match(proxy.line, /^CONNECT /, key);
        assert.equal(proxy.client, 'proxy client', key);
        assert.equal(proxy.authorized, true, key);
        assert.equal(proxy.sni, 'proxy.test', key);
      }
      if (kind.endsWith('split')) {
        assert.equal(connection.direct, false, key);
        assert.equal(origin.auth, client === 'chrome' ? null : 'Bearer SECRET', key);
        assert.equal(events[0][0], 'open', key);
        if (kind === 'wss.split') {
          assert.equal(origin.sni, 'localhost', key);
          assert.equal(JSON.parse(events[1].at(-1)).client, 'test client', key);
        }
      } else {
        assert.equal(events[0][0], 'error', key);
        assert.equal(origin, undefined, key);
        assert.equal(arrivals.length, kind.endsWith('BadOrigin') ? 2 : 1, key);
      }
    }
  }
}

test('require("ws") under naude goes where native\'s goes, for every option the bundle passes', async (t) => {
  if (skip(t)) return;
  const s = await servers();
  try {
    const record = process.env.WS_MODULE_RECORD;
    if (record) {
      const home = path.join(s.dir, 'home');
      fs.mkdirSync(home);
      const out = path.join(s.dir, 'native.json');
      const env = { PATH: '/usr/bin:/bin', HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), DISABLE_AUTOUPDATER: '1' };
      const r = spawnSync(record, ['--version'], { encoding: 'utf8', timeout: 180000, env: { ...env, WS_ROWS: JSON.stringify(s.rows), OUTF: out, BUN_OPTIONS: preloadOption(ROWS) } });
      assert.ok(fs.existsSync(out) && fs.statSync(out).size > 2, `the native preload wrote nothing: ${r.stderr}`);
      const version = String(spawnSync(record, ['--version'], { encoding: 'utf8', timeout: 60000, env }).stdout).trim();
      const rows = JSON.parse(fs.readFileSync(out, 'utf8'));
      checkHops(rows);
      const _recorded = `${new Date().toISOString().slice(0, 10)}, native ${version}, ${process.platform}-${process.arch}, preload of test/fixtures/ws-module-rows.cjs`;
      const recording = `${JSON.stringify({ _recorded, ...rows }, null, 1)}\n`;
      if (!fs.existsSync(NATIVE) || fs.readFileSync(NATIVE, 'utf8') !== recording) fs.writeFileSync(NATIVE, recording);
      t.diagnostic(`re-recorded ${NATIVE}`);
      return;
    }
    const want = native();
    assert.ok(Object.keys(want).length >= 111, `only ${Object.keys(want).length} rows recorded`);
    // what the recording itself must show, or the comparison proves nothing: a proxied row reached a proxy and never
    // the server directly
    for (const [k, v] of Object.entries(want)) if (/^\w+\.wss?\.proxy(Object|Userinfo|ClientCert)?$/.test(k)) assert.ok(/^CONNECT /.test(v.arrivals[0].line) && !v.arrivals.some((a) => a.direct), k);
    checkHops(want);
    const got = await under('naude', s, ROWS);
    checkHops(got);
    assert.deepStrictEqual(rowsApart(want, got), [], 'rows where naude does not do what native does');
  } finally { s.stop(); }
});

test('require("ws") under quaude goes where native\'s goes, including TLS over TLS', async (t) => {
  if (process.env.WS_MODULE_RECORD) { t.skip('recording'); return; }
  if (skipUnlessTjs(t) || skip(t)) return;
  const s = await servers();
  try {
    const want = native();
    const got = await under('quaude', s, ROWS);
    checkHops(got);
    assert.deepStrictEqual(rowsApart(want, got), [], 'rows where quaude does not do what native does');
  } finally { s.stop(); }
});

test('what the engine\'s client cannot honour is refused by name in the fallback without npm ws', async (t) => {
  if (process.env.WS_MODULE_RECORD) { t.skip('recording'); return; }
  if (skipUnlessTjs(t) || skip(t)) return;
  const s = await servers();
  try {
    const f = path.join(s.dir, 'refuse.cjs');
    fs.writeFileSync(f, `const R = JSON.parse(process.env.WS_ROWS); const P = R.ports; const fs = require('fs');
      require('tls').setDefaultCACertificates([fs.readFileSync(R.ca, 'utf8')]);
      const W = require('ws'); const proxy = 'http://127.0.0.1:' + P.open; const WSS = 'wss://127.0.0.1:' + P.wss + '/x'; const out = {};
      const ask = (o, url = WSS) => { try { new W(url, ['p'], { proxy, ...o }).on('error', () => {}); return 'NOT REFUSED'; } catch (e) { return [e.code, e.option]; } };
      for (const [k, o] of Object.entries({ followRedirects: { followRedirects: true }, maxPayload: { maxPayload: 5 }, protocolVersion: { protocolVersion: 8 },
        signal: { signal: new AbortController().signal }, finishRequest: { finishRequest() {} }, autoPong: { autoPong: false } })) out[k] = ask(o);
      out.unix = ask({}, 'ws+unix:/tmp/none.sock:/x');
      out.arrived = fs.readFileSync(R.log, 'utf8');
      const w = new W('ws://127.0.0.1:' + P.ws + '/x', { headers: { Authorization: 'Bearer S' }, proxy });
      w.on('message', () => w.close()); w.on('error', (e) => { out.error = e.message; });
      w.on('close', () => { out.log = fs.readFileSync(R.log, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l).line).filter(Boolean).map((l) => l.replace(/\\d+$/, 'P')); console.log(JSON.stringify(out)); process.exit(0); });`);
    const no = (option) => ['ERR_CLODE_UNSUPPORTED_OPTION', option];
    const want = { followRedirects: no('followRedirects'), maxPayload: no('maxPayload'), protocolVersion: no('protocolVersion'), signal: no('signal'),
      finishRequest: no('finishRequest'), autoPong: no('autoPong'), unix: no('proxy'), arrived: '', log: ['CONNECT 127.0.0.1:P', 'GET /x'] };
    assert.deepStrictEqual(await under('quaude', s, f, { NODE_PATH: '' }), want, 'without npm ws');
  } finally { s.stop(); }
});

test('globalThis.WebSocket under naude goes through the proxy it names, over ws: and wss:', async (t) => {
  if (process.env.WS_MODULE_RECORD) { t.skip('recording'); return; }
  if (skip(t)) return;
  const s = await servers();
  try {
    const f = path.join(s.dir, 'global.cjs');
    fs.writeFileSync(f, `const R = JSON.parse(process.env.WS_ROWS); const P = R.ports; const ca = require('fs').readFileSync(R.ca, 'utf8');
      const go = (url) => new Promise((r) => { const w = new WebSocket(url, { protocols: ['mcp'], headers: { Authorization: 'Bearer S' }, proxy: 'http://u:p@127.0.0.1:' + P.auth, tls: { ca } });
        const seen = []; w.addEventListener('open', () => seen.push('open ' + w.protocol)); w.addEventListener('message', () => { seen.push('message'); w.close(); }); w.addEventListener('error', (e) => seen.push(e.message)); w.addEventListener('close', () => r(seen)); });
      (async () => { const out = [await go('ws://127.0.0.1:' + P.ws + '/x'), await go('wss://127.0.0.1:' + P.wss + '/x')];
        const log = require('fs').readFileSync(R.log, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l)); const made = new Set(log.map((e) => e.made));
        console.log(JSON.stringify({ out, direct: log.filter((e) => e.from && !made.has(e.from)).length, through: log.filter((e) => e.to === 'auth').length })); process.exit(0); })();`);
    assert.deepStrictEqual(await under('naude', s, f), { out: [['open mcp', 'message'], ['open mcp', 'message']], direct: 0, through: 2 });
  } finally { s.stop(); }
});

for (const who of ['naude', 'quaude']) test(`${who} owns the proxy tunnel through secureConnect, timeout and cancellation`, async (t) => {
  if (who === 'quaude' && skipUnlessTjs(t)) return;
  if (skip(t)) return;
  const s = await servers();
  try {
    const f = path.join(s.dir, 'handshake.cjs');
    fs.writeFileSync(f, `
      const { ports, ca } = JSON.parse(process.env.WS_ROWS);
      const W = require('ws'), tls = require('tls');
      const connect = tls.connect;
      let mode, ws, socket, controller;
      tls.connect = function (opts) {
        socket = connect(opts);
        if (mode === 'busy') {
          // Hold the event loop while the separate server sends its ServerHello.
          const until = Date.now() + 50;
          while (Date.now() < until) { /* tjs disallows Atomics.wait on its main thread */ }
        } else if (mode === 'cancel') setImmediate(() => ws.terminate());
        else if (mode === 'abort') setImmediate(() => controller.abort());
        return socket;
      };
      async function attempt(kind) {
        controller = new AbortController();
        mode = kind;
        socket = null;
        const events = [];
        await new Promise(resolve => {
          ws = new W('wss://127.0.0.1:' + (kind === 'busy' ? ports.wss : ports.stall), {
            proxy: 'http://127.0.0.1:' + ports.open, tls: { ca: require('fs').readFileSync(ca) },
            handshakeTimeout: kind === 'timeout' ? 1000 : 5000, signal: controller.signal,
          });
          ws.on('open', () => { events.push('open'); ws.close(); });
          ws.on('error', e => events.push(kind === 'abort' ? e.code : e.message));
          ws.on('close', resolve);
        });
        return [events, socket && socket.destroyed];
      }
      (async () => console.log(JSON.stringify([await attempt('busy'), await attempt('timeout'), await attempt('cancel'), await attempt('abort')])))();
    `);
    const [busy, timeout, cancel, abort] = await under(who, s, f);
    assert.deepStrictEqual(busy[0], ['open']);
    assert.deepStrictEqual(timeout, [['Opening handshake has timed out'], true]);
    assert.deepStrictEqual(abort, [['ABORT_ERR'], true]);
    assert.deepStrictEqual(cancel, [['WebSocket was closed before the connection was established'], true]);
  } finally { s.stop(); }
});

// A separate Node transport check. Bun's shared CA shorthand must never forward the origin's identity.
test('HTTPS proxies receive only their own client identity and verification settings', async (t) => {
  if (process.env.WS_MODULE_RECORD) { t.skip('recording'); return; }
  if (skipUnlessTjs(t) || skip(t)) return;
  const s = await servers();
  try {
    const f = path.join(s.dir, 'isolate.cjs');
    fs.writeFileSync(f, `
      const R = JSON.parse(process.env.WS_ROWS);
      const pem = file => require('fs').readFileSync(file, 'utf8');
      const W = require('ws');
      const ca = pem(R.ca);
      const tls = { ca, cert: pem(R.client.cert), key: pem(R.client.key), serverName: 'localhost' };
      require('tls').setDefaultCACertificates([pem(R.ca2)]);
      const url = 'https://127.0.0.1:' + R.ports.ask;
      const go = (proxy, originTls = tls) => new Promise(resolve => {
        const w = new W('wss://127.0.0.1:' + R.ports.mtls + '/x', { proxy, tls: originTls });
        let outcome;
        w.on('message', d => { outcome = JSON.parse(String(d)).client; w.close(); });
        w.on('error', e => { outcome = e.code; });
        w.on('close', () => resolve(outcome));
      });
      (async () => {
        const results = [await go(url), await go({ url, tls: { ca } }), await go({ url, tls: { serverName: 'localhost' } }),
          await go({ url, tls: { ca: pem(R.ca2) } }, { ...tls, rejectUnauthorized: false })];
        console.log(JSON.stringify(results));
      })();
    `);
    for (const who of ['naude', 'quaude']) {
      fs.writeFileSync(s.rows.log, '');
      assert.deepStrictEqual(await under(who, s, f), ['test client', 'test client', 'SELF_SIGNED_CERT_IN_CHAIN', 'SELF_SIGNED_CERT_IN_CHAIN'], who);
      const log = fs.readFileSync(s.rows.log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      const connected = log.filter(e => e.line?.startsWith('CONNECT '));
      assert.deepStrictEqual(connected.map(e => [e.to, e.client, e.sni]), [['ask', null, null], ['ask', null, null]], who);
      assert.equal(log.filter(e => e.to === 'mtls' && e.from).length, 2, who);
    }
  } finally { s.stop(); }
});

for (const who of ['naude', 'quaude']) test(`${who} scopes credentials on explicit redirects with and without a redirect observer`, async (t) => {
  if (process.env.WS_MODULE_RECORD) { t.skip('recording'); return; }
  if ((who === 'quaude' && skipUnlessTjs(t)) || skip(t)) return;
  const s = await servers();
  try {
    const f = path.join(s.dir, 'redirect.cjs');
    fs.writeFileSync(f, `
      const R = JSON.parse(process.env.WS_ROWS);
      const pem = file => require('fs').readFileSync(file, 'utf8');
      const W = require('ws');
      const tls = { ca: pem(R.ca), cert: pem(R.client.cert), key: pem(R.client.key) };
      const proxy = 'http://u:p@127.0.0.1:' + R.ports.auth;
      const go = (path, observe) => new Promise(resolve => {
        const port = path === 'downgrade' ? R.ports.both : R.ports.wss;
        const w = new W('wss://127.0.0.1:' + port + '/' + path, {
          proxy, tls, followRedirects: true, headers: { Authorization: 'Bearer FIRST', Cookie: 'token=FIRST' }, handshakeTimeout: 5000
        });
        let redirects = 0, reply;
        if (observe) w.on('redirect', () => { redirects++; });
        w.on('message', d => { reply = JSON.parse(String(d)); w.close(); });
        w.on('close', () => resolve({ redirects, reply }));
      });
      (async () => {
        const out = [];
        for (const observe of [false, true]) for (const path of ['move', 'downgrade', 'go']) out.push(await go(path, observe));
        console.log(JSON.stringify(out));
      })();
    `);
    const replies = await under(who, s, f);
    const log = fs.readFileSync(s.rows.log, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.line);
    const expected = [];
    const requests = [];
    for (const observed of [false, true]) for (const target of ['mtls', 'ws', 'wss']) {
      const same = target === 'wss';
      const auth = same ? 'Bearer FIRST' : null;
      expected.push({ redirects: Number(observed), reply: { path: '/landed', auth, client: null } });
      requests.push(['auth', undefined, undefined, undefined], ['wss', 'Bearer FIRST', 'token=FIRST', undefined],
        ['auth', undefined, undefined, undefined], [target, auth, same ? 'token=FIRST' : undefined, undefined]);
    }
    assert.deepStrictEqual(log.map(e => [e.to, e.auth, e.cookie, e.proxyAuthorization]), requests, who);
    assert.deepStrictEqual(replies, expected, who);
  } finally { s.stop(); }
});
