'use strict';
// A socket given up while it is still connecting (test/shim/node-shim-connecting.test.cjs): each row dials PROBE_PORT, a
// server that takes a connection and never says a word, gives up, and must then let the process end BY ITSELF. Nothing
// here calls process.exit. Prints what the caller saw, as one JSON line, when the process ends.
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const PORT = Number(process.env.PROBE_PORT);
const HOST = '127.0.0.1';

const seen = [];
function watch(e, ...names) {
  for (const n of names) e.on(n, (a) => seen.push(n === 'error' ? [n, a.code, a.message] : n === 'close' && typeof a === 'number' ? [n, a] : n));
  return e;
}
const later = (fn) => setTimeout(fn, 200);
const silentLookup = (list) => (h, o, cb) => cb(null, o.all ? list : list[0].address, 4);

const ROWS = {
  tlsAtOnce() { watch(tls.connect(PORT, HOST), 'connect', 'error', 'close').destroy(); },
  tlsLater() { const s = watch(tls.connect(PORT, HOST), 'secureConnect', 'error', 'close'); later(() => s.destroy()); },
  tlsWithError() { const s = watch(tls.connect(PORT, HOST), 'secureConnect', 'error', 'close'); later(() => s.destroy(Object.assign(new Error('mine'), { code: 'EMINE' }))); },
  // a name with one address, and one with several (attempts racing), take other paths through the connector
  tlsName() {
    const s = watch(tls.connect({ port: PORT, host: 'one.example', lookup: silentLookup([{ address: HOST, family: 4 }]) }), 'secureConnect', 'error', 'close');
    later(() => s.destroy());
  },
  tlsNames() {
    const s = watch(tls.connect({ port: PORT, host: 'two.example', autoSelectFamilyAttemptTimeout: 50,
      lookup: silentLookup([{ address: HOST, family: 4 }, { address: '127.0.0.2', family: 4 }]) }), 'secureConnect', 'error', 'close');
    setTimeout(() => s.destroy(), 20);
  },
  tlsSignal() { const ac = new AbortController(); watch(tls.connect({ port: PORT, host: HOST, signal: ac.signal }), 'error', 'close'); later(() => ac.abort()); },
  // the name is answered after the socket was given up: nothing is dialled then
  tcpLookupLate() {
    const s = watch(net.connect({ port: PORT, host: 'late.example', lookup: (h, o, cb) => later(() => silentLookup([{ address: HOST, family: 4 }])(h, o, cb)) }), 'connect', 'error', 'close');
    setTimeout(() => s.destroy(), 20);
  },
  // given up, and connected again: the first dial's end is not the second one's
  tcpAgain() {
    const s = watch(net.connect(PORT, HOST), 'connect', 'error', 'close');
    s.destroy();
    s.once('close', () => { s.connect(PORT, HOST); s.once('connect', () => later(() => s.destroy())); });
  },
  httpsRequest() { const r = watch(https.request({ port: PORT, host: HOST }), 'error', 'close'); r.end(); later(() => r.destroy()); },
  httpsAbort() { const r = watch(https.request({ port: PORT, host: HOST }), 'error', 'close'); r.end(); later(() => r.abort()); },
  httpsAbortAtOnce() { const r = watch(https.request({ port: PORT, host: HOST }), 'error', 'close'); r.end(); r.abort(); },
  httpsDestroyAtOnce() { const r = watch(https.request({ port: PORT, host: HOST }), 'error', 'close'); r.end(); r.destroy(); },
  httpSilent() { const r = watch(http.request({ port: PORT, host: HOST }), 'error', 'close'); r.end(); later(() => r.destroy()); },
  httpsTimeout() { const r = watch(https.request({ port: PORT, host: HOST, timeout: 200 }), 'timeout', 'error', 'close'); r.on('timeout', () => r.destroy()); r.end(); },
  httpsSocket() { const r = watch(https.request({ port: PORT, host: HOST }), 'error', 'close'); r.on('socket', (s) => later(() => s.destroy())); r.end(); },
  httpSocketAtOnce() { const r = watch(http.request({ port: PORT, host: HOST }), 'error', 'close'); r.on('socket', (s) => s.destroy()); r.end(); },
  wssHandshakeTimeout() { watch(new (require(process.env.WS_DIR))(`wss://${HOST}:${PORT}/`, { handshakeTimeout: 300 }), 'open', 'error', 'close'); },
  wssTerminate() { const w = watch(new (require(process.env.WS_DIR))(`wss://${HOST}:${PORT}/`), 'open', 'error', 'close'); later(() => w.terminate()); },
};
// The bundle's require('ws') through a proxy that takes the connection and never answers its CONNECT.
const bundleWs = () => { require('../../libexec/bun-shim.cjs'); return require('module')._load('ws', module, false); };
for (const scheme of ['ws', 'wss']) {
  ROWS[`${scheme}MuteProxy`] = () => {
    const w = watch(new (bundleWs())(`${scheme}://origin.example/`, { proxy: `http://${HOST}:${PORT}` }), 'open', 'error', 'close');
    later(() => w.terminate());
  };
}

module.exports = Object.keys(ROWS);
if (process.argv[2]) {
  process.on('exit', () => console.log(JSON.stringify(seen)));
  ROWS[process.argv[2]]();
}
