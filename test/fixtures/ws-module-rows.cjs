'use strict';
// THE BUNDLE'S `import WebSocket from "ws"`, driven as its three users drive it (test/shim/ws-module-proxy.test.cjs).
//
// Native Claude Code runs in Bun, whose own `ws` takes Bun's `proxy` and `tls` beside npm ws's options. In 2.1.337 the
// Monitor tool, voice and the Chrome bridge import it, each with a shape of its own (read in the bundle):
//   monitor   new WebSocket(url, protocols, { proxy, headers, tls })
//   voice     new WebSocket(url, { headers, proxy, tls })            the headers carry the OAuth bearer
//   chrome    new WebSocket(url, { ...tls, proxy, tls: { ...tls, proxy } })
// Each row answers with the client's events and where its connection went: { to, line, ... } per arrival at a server
// (ws-module-servers.cjs logs them; `direct` is false for a connection one of the proxies made). Recorded inside native's
// Bun as a preload (ws-module-native.json) and run here under host node and under tjs + node-shim, with bun-shim loaded.
//
// WS_ROWS (env): { log, ports, ca, ca2, client, proxyClient }.   WS_ONLY: a comma-separated list of rows.
const fs = require('fs');

const R = JSON.parse(process.env.WS_ROWS);
const P = R.ports;
const pem = (f) => fs.readFileSync(f, 'utf8');
const CA = pem(R.ca);
const OTHER = pem(R.ca2);
const ID = { cert: pem(R.client.cert), key: pem(R.client.key) };
const PROXY_ID = { cert: pem(R.proxyClient.cert), key: pem(R.proxyClient.key) };
// the default trust is the test CA, as the bundle makes it the list it also passes in tls.ca
require('tls').setDefaultCACertificates([CA]);
const W = require('ws');

const ENV = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];
const env = (vars) => { for (const k of ENV) delete process.env[k]; Object.assign(process.env, vars || {}); };
let seen = 0;
function arrivals() {
  const all = fs.readFileSync(R.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const made = new Set(all.map((e) => e.made));
  const fresh = all.slice(seen);
  seen = all.length;
  return fresh.filter((e) => !e.made).map(({ from, ...e }) => (from ? { ...e, direct: !made.has(from) } : e));
}

const BEARER = { Authorization: 'Bearer SECRET', 'User-Agent': 'rows' };
const SHAPES = {
  monitor: (url, { proxy, tls }) => new W(url, ['p1'], { proxy, headers: { ...BEARER }, tls }),
  voice: (url, { proxy, tls }) => new W(url, { headers: { ...BEARER }, proxy, tls }),
  chrome: (url, { proxy, tls }) => { const c = { ...tls, ...(proxy && { proxy }) }; return new W(url, { ...c, tls: c }); },
};
// Drives one client until it closes; `after` runs on the first message instead of the usual echo and close.
function drive(make, vars, { listen = {}, act, global } = {}) {
  env(vars);
  return new Promise((resolve) => {
    const events = [];
    let timer = null;
    const done = () => { clearTimeout(timer); env({}); setTimeout(() => resolve({ events, arrivals: arrivals() }), 30); };
    let w;
    try { w = make(); } catch (e) { events.push({ threw: { name: e.name, code: e.code || null, option: e.option || null, message: e.message } }); done(); return; }
    timer = setTimeout(() => { events.push('NEVER CLOSED'); try { w.terminate(); } catch { /* */ } done(); }, 6000);
    if (global) {
      w.addEventListener('open', () => events.push(['open', w.readyState === W.OPEN, w.protocol]));
      w.addEventListener('message', (e) => { events.push(['message', String(e.data)]); w.close(1000, 'done'); });
      w.addEventListener('error', (e) => events.push(['error', e.message]));
      w.addEventListener('close', (e) => { events.push(['close', e.code, e.reason, w.readyState === W.CLOSED]); done(); });
      return;
    }
    let n = 0;
    w.on('open', () => events.push(['open', w.readyState === W.OPEN, w.protocol]));
    w.on('message', (d, binary) => {
      n++;
      events.push(['message', Buffer.isBuffer(d), binary, String(d)]);
      if (n === 1) w.send('echo'); else if (n === 2) w.send(Buffer.from([1, 2, 255])); else w.close(1000, 'done');
    });
    // node says which name the certificate lacks, and tips a flag of its own; Bun does neither
    w.on('error', (e) => events.push(['error', e instanceof Error, e.code || null, e.message.replace(/(certificate's altnames).*/, '$1').replace(/;.*--use-system-ca.*$/, '')]));
    w.on('close', (code, why) => { events.push(['close', code, Buffer.isBuffer(why), String(why), w.readyState === W.CLOSED]); done(); });
    for (const [k, fn] of Object.entries(listen)) w.on(k, (...a) => { const at = events.length; const got = fn(w, ...a); events.splice(at, 0, [k, ...got]); });
    if (act) act(w, events);
  });
}
const PX = `http://127.0.0.1:${P.open}`;
const PA = `http://127.0.0.1:${P.auth}`;
const PU = `http://u:p@127.0.0.1:${P.auth}`;
const BASIC = `Basic ${Buffer.from('u:p').toString('base64')}`;
const WS = `ws://127.0.0.1:${P.ws}/x`;
const WSS = `wss://127.0.0.1:${P.wss}/x`;
const MTLS = `wss://127.0.0.1:${P.mtls}/x`;
const T = { ca: [CA] };
const upgradeRejected = { 'unexpected-response': (w, req, res) => { res.resume(); w.terminate(); return [res.statusCode, res.headers['cf-mitigated']]; } };   // Monitor's handler

const ROWS = {};
for (const [name, make] of Object.entries(SHAPES)) {
  Object.assign(ROWS, {
    [`${name}.ws.proxy`]: () => drive(() => make(WS, { proxy: PX })),
    [`${name}.wss.proxy`]: () => drive(() => make(WSS, { proxy: PX, tls: T })),
    [`${name}.wss.proxyObject`]: () => drive(() => make(WSS, { proxy: { url: PA, headers: { 'Proxy-Authorization': BASIC, 'X-Proxy-Extra': 'e' } }, tls: T })),
    [`${name}.wss.proxyUserinfo`]: () => drive(() => make(WSS, { proxy: PU, tls: T })),
    [`${name}.wss.proxy407`]: () => drive(() => make(WSS, { proxy: PA, tls: T })),
    [`${name}.wss.proxyDead`]: () => drive(() => make(WSS, { proxy: `http://127.0.0.1:${P.dead}`, tls: T })),
    [`${name}.wss.noProxy`]: () => drive(() => make(WSS, { proxy: PX, tls: T }), { NO_PROXY: '127.0.0.1' }),
    [`${name}.wss.envIgnored`]: () => drive(() => make(WSS, { tls: T }), { HTTPS_PROXY: PX, HTTP_PROXY: PX }),
    [`${name}.wss.direct`]: () => drive(() => make(WSS, { tls: T })),
    [`${name}.wss.otherCa`]: () => drive(() => make(WSS, { tls: { ca: [OTHER] } })),
    [`${name}.wss.proxyOtherCa`]: () => drive(() => make(WSS, { proxy: PX, tls: { ca: [OTHER] } })),
    [`${name}.wss.clientCert`]: () => drive(() => make(MTLS, { tls: { ...T, ...ID } })),
    [`${name}.wss.proxyClientCert`]: () => drive(() => make(MTLS, { proxy: PX, tls: { ...T, ...ID } })),
    [`${name}.wss.proxySecure`]: () => drive(() => make(WSS, { proxy: `https://127.0.0.1:${P.secure}`, tls: T })),
  });
}
const outer = { ca: [OTHER], serverName: 'proxy.test', ...PROXY_ID };
const inner = { ...T, serverName: 'localhost', ...ID };
const split = { url: `https://127.0.0.1:${P.split}`, tls: outer, headers: { 'Proxy-Authorization': BASIC, 'X-Proxy-Extra': 'e' } };
const globalClient = (url, opts) => new WebSocket(url, { ...opts, protocols: ['p1'], headers: { ...BEARER } });
for (const [name, make] of Object.entries({ ...SHAPES, global: globalClient })) {
  const attempt = (url, proxy, tls) => () => drive(() => make(url.replace('/x', '/split'), { proxy, tls }), {}, { global: name === 'global' });
  ROWS[`${name}.ws.split`] = attempt(WS, split);
  ROWS[`${name}.wss.split`] = attempt(MTLS, split, inner);
  ROWS[`${name}.wss.splitBadProxy`] = attempt(MTLS, { ...split, tls: { ...outer, ca: [CA] } }, inner);
  ROWS[`${name}.wss.splitBadOrigin`] = attempt(MTLS, split, { ...inner, ca: [OTHER] });
  ROWS[`${name}.wss.splitRefused`] = attempt(MTLS, { ...split, headers: {} }, inner);
}
Object.assign(ROWS, {
  'ws.proxy407': () => drive(() => SHAPES.voice(WS, { proxy: PA })),
  'ws.proxyDead': () => drive(() => SHAPES.voice(WS, { proxy: `http://127.0.0.1:${P.dead}` })),
  'ws.proxyFalse': () => drive(() => SHAPES.voice(WS, { proxy: false }), { HTTP_PROXY: PX }),
  'ws.proxyEmpty': () => drive(() => SHAPES.voice(WS, { proxy: '' })),
  'ws.proxyURL': () => drive(() => SHAPES.voice(WS, { proxy: new URL(PX) })),
  'ws.proxyObjectURL': () => drive(() => SHAPES.voice(WS, { proxy: { url: new URL(PX) } })),
  'ws.proxyObjectNoUrl': () => drive(() => SHAPES.voice(WS, { proxy: { headers: { 'X-Proxy-Extra': 'e' } } })),
  'ws.proxyNumber': () => drive(() => SHAPES.voice(WS, { proxy: 5 })),
  'ws.proxySocks': () => drive(() => SHAPES.voice(WS, { proxy: `socks5://127.0.0.1:${P.open}` })),
  'ws.proxyNoScheme': () => drive(() => SHAPES.voice(WS, { proxy: `127.0.0.1:${P.open}` })),
  'ws.proxyByName': () => drive(() => SHAPES.voice(`ws://no.such.host.invalid:${P.ws}/x`, { proxy: PX })),
  'ws.noProxyIgnored': () => drive(() => SHAPES.voice(WS, { proxy: { url: PX, respectNoProxy: false } }), { NO_PROXY: '127.0.0.1' }),
  'ws.noProxyRange': () => drive(() => SHAPES.voice(WS, { proxy: PX }), { NO_PROXY: '127.0.0.0/8' }),
  'ws.noProxyMatcher': async () => {
    const out = {};
    for (const np of ['127.0.0.0/8', '127.0.0.1/32', '127.0.0.2/32', '10.0.0.0/8', '0.0.0.0/0', '127.0.0.0/33', '127.0.0.0/', '127.0.0.0/x', '127.*', '127.0.0.0/8:1', '::ffff:127.0.0.0/104', '.0.0.1', 'localhost', '::/0', '::ffff:127.0.0.1']) {
      out[np] = (await drive(() => new W(WS.replace('/x', '/reject'), { proxy: PX }), { NO_PROXY: np })).arrivals[0].to;
    }
    return out;
  },
  'ws.noProxyMatcher6': async () => {
    const out = {};
    for (const np of ['::1', '[::1]', '::/0', '::1/128', 'fe80::/10', '127.0.0.0/8', '0.0.0.0/0']) {
      const got = (await drive(() => new W(WS.replace('127.0.0.1', '[::1]').replace('/x', '/reject'), { proxy: PX }), { NO_PROXY: np })).arrivals;
      out[np] = got.length ? got[0].to : 'direct, and refused';   // the origin listens on IPv4 alone
    }
    return out;
  },
  'ws.proxyRefused': () => drive(() => SHAPES.voice(WS, { proxy: `http://127.0.0.1:${P.refuse}` })),
  'wss.proxyRefused': () => drive(() => SHAPES.voice(WSS, { proxy: `http://127.0.0.1:${P.refuse}`, tls: T })),
  'ws.proxyHangsUp': () => drive(() => SHAPES.voice(WS, { proxy: `http://127.0.0.1:${P.hangup}` })),
  'ws.proxySilent': () => drive(() => new W(WS, { headers: BEARER, proxy: `http://127.0.0.1:${P.mute}`, handshakeTimeout: 200 })),
  'ws.proxySecure': () => drive(() => SHAPES.voice(WS, { proxy: `https://127.0.0.1:${P.secure}`, tls: T })),
  'ws.proxySecureOwnTls': () => drive(() => SHAPES.voice(WS, { proxy: { url: `https://127.0.0.1:${P.secure}`, tls: T } })),
  'wss.proxySecureOtherCa': () => drive(() => SHAPES.voice(WSS, { proxy: `https://127.0.0.1:${P.secure}`, tls: { ca: [OTHER] } })),
  'wss.proxySecureOwnTls': () => drive(() => SHAPES.voice(WSS, { proxy: { url: `https://127.0.0.1:${P.secure}`, tls: T }, tls: { ca: [OTHER] } })),
  'wss.proxySecureOwnOtherTls': () => drive(() => SHAPES.voice(WSS, { proxy: { url: `https://127.0.0.1:${P.secure}`, tls: { ca: [OTHER] } }, tls: T })),
  'ws.proxyNameNoScheme': () => drive(() => SHAPES.voice(WS, { proxy: `localhost:${P.open}` })),
  'ws.noProxyOtherPort': () => drive(() => SHAPES.voice(WS, { proxy: PX }), { NO_PROXY: '127.0.0.1:1' }),
  'ws.agentProxy': () => drive(() => new W(WS, { headers: BEARER, agent: { proxy: new URL(PX), options: {} } })),
  'ws.proxyRejected': () => drive(() => SHAPES.monitor(WS.replace('/x', '/reject'), { proxy: PX })),
  'ws.proxyRejectedHeard': () => drive(() => SHAPES.monitor(WS.replace('/x', '/reject'), { proxy: PX }), {}, { listen: upgradeRejected }),
  'wss.proxyRejectedHeard': () => drive(() => SHAPES.voice(WSS.replace('/x', '/reject'), { proxy: PX, tls: T }), {}, { listen: upgradeRejected }),
  'ws.rejectedHeard': () => drive(() => SHAPES.monitor(WS.replace('/x', '/reject'), {}), {}, { listen: upgradeRejected }),
  'ws.proxyPing': () => drive(() => SHAPES.monitor(WS.replace('/x', '/ping'), { proxy: PX }), {}, { listen: { ping: (w, d) => [String(d)] } }),
  'ws.proxyRedirect': () => drive(() => new W(WS.replace('/x', '/go'), { headers: BEARER, proxy: PX, followRedirects: true })),
  'ws.redirectNotFollowed': () => drive(() => SHAPES.voice(WS.replace('/x', '/go'), { proxy: PX })),
  'wss.redirectNotFollowed': () => drive(() => SHAPES.voice(WSS.replace('/x', '/go'), { proxy: PX, tls: T })),
  'wss.proxyTimeout': () => drive(() => new W(WSS.replace('/x', '/silent'), { headers: BEARER, proxy: PX, tls: T, handshakeTimeout: 200 })),
  'wss.proxyClosedEarly': () => drive(() => SHAPES.voice(WSS.replace('/x', '/silent'), { proxy: PX, tls: T }), {}, { act: (w) => setTimeout(() => w.close(), 150) }),
  'ws.proxyTimeout': () => drive(() => new W(WS.replace('/x', '/silent'), { headers: BEARER, proxy: PX, handshakeTimeout: 200 })),
  'ws.proxyClosedEarly': () => drive(() => SHAPES.voice(WS.replace('/x', '/silent'), { proxy: PX }), {}, { act: (w) => setTimeout(() => w.close(), 150) }),
  'ws.proxyTerminated': () => drive(() => SHAPES.voice(WS.replace('/x', '/silent'), { proxy: PX }), {}, { act: (w) => setTimeout(() => w.terminate(), 150) }),
  'ws.tlsIgnored': () => drive(() => SHAPES.voice(WS, { tls: { ca: [OTHER], ...ID } })),
  'wss.unverified': () => drive(() => SHAPES.voice(WSS, { tls: { ca: [OTHER], rejectUnauthorized: false } })),
  'wss.serverName': () => drive(() => SHAPES.voice(WSS, { tls: { ...T, serverName: 'localhost' } })),
  'wss.serverNameWrong': () => drive(() => SHAPES.voice(WSS, { tls: { ...T, serverName: 'other.test' } })),
  // npm ws's own spelling: node's TLS options beside the others, with no `tls`
  'wss.nodeCa': () => drive(() => new W(WSS, { headers: BEARER, ca: [CA] })),
  'wss.nodeCaOther': () => drive(() => new W(WSS, { headers: BEARER, ca: [OTHER] })),
  // a `tls` object is the whole answer: node's options beside it do not count
  'wss.tlsWinsOverNode': () => drive(() => new W(WSS, { headers: BEARER, ca: [OTHER], rejectUnauthorized: false, tls: { ca: [CA] } })),
  'wss.tlsRefusesDespiteNode': () => drive(() => new W(WSS, { headers: BEARER, rejectUnauthorized: false, tls: { ca: [OTHER] } })),
});

function named(v) {
  let s = JSON.stringify(v);
  for (const [k, port] of Object.entries(P)) s = s.split(String(port)).join(`<${k}>`);
  return JSON.parse(s);
}
(async () => {
  const only = (process.env.WS_ONLY || '').split(',').filter(Boolean);
  arrivals();
  const out = { _module: { same: W.WebSocket === W, constants: [W.CONNECTING, W.OPEN, W.CLOSING, W.CLOSED], server: typeof W.WebSocketServer, isFunction: typeof W } };
  for (const [k, row] of Object.entries(ROWS)) {
    if (only.length && !only.includes(k)) continue;
    try { out[k] = named(await row()); } catch (e) { out[k] = { rowThrew: String(e && e.stack) }; }
  }
  const text = JSON.stringify(out);
  if (process.env.OUTF) fs.writeFileSync(process.env.OUTF, `${text}\n`); else console.log(text);
  process.exit(0);
})();
