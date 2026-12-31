'use strict';
// The net.Server probe test/shim/node-shim-net-server.test.cjs runs under node and under tjs + node-shim: _listen2's
// synchronous bind (what Bun.listen builds on), its EADDRINUSE as node shapes it, an accepted connection's data/write/
// end/close, close() twice, and an unref'd server that lets the process exit (the process must end by itself).
const net = require('net');
const out = [];
const log = (k, v) => out.push([k, v]);
const s = new net.Server((c) => {
  log('connType', c instanceof net.Socket);
  c.on('data', (d) => { log('srvGot', [Buffer.isBuffer(d), d.toString()]); log('writeRet', c.write('pong')); c.end(); });
  c.on('end', () => log('srvEnd', true));
  c.on('close', (h) => log('srvClose', h));
});
s._listen2('127.0.0.1', 0, 4, 511);
const a = s.address();
log('syncAddr', a && [a.address, a.family, typeof a.port]);
s.on('listening', () => log('listening', true));
const t = new net.Server(); t.on('error', (e) => log('dupErr', [e.code, e.syscall, e.message.replace(String(a.port), 'P'), typeof e.errno, e.address, e.port === a.port]));
t._listen2('127.0.0.1', a.port, 4, 511); log('dupSyncAddr', t.address());
// client: node's net.connect under node; under the shim use fetch-less raw socket via tjs if available
function client(port, cb) {
  if (typeof tjs === 'undefined') { const c = net.connect(port, '127.0.0.1', () => c.write('ping')); let got=''; c.on('data', (d) => got += d); c.on('close', () => cb(got)); return; }
  (async () => { const so = new TCPSocket('127.0.0.1', port); const { readable, writable } = await so.opened; const w = writable.getWriter(); await w.write(new TextEncoder().encode('ping')); const r = readable.getReader(); let got=''; for(;;){ const x = await r.read(); if (x.done) break; got += new TextDecoder().decode(x.value); } so.close(); cb(got); })();
}
setTimeout(() => client(a.port, (got) => { log('clientGot', got); setTimeout(() => { s.close((e) => { log('closeCb', e === undefined ? 'undef' : e); s.close((e2) => { log('closeAgain', e2 && e2.code); const v = new net.Server(); v._listen2('127.0.0.1', 0, 4, 511); v.unref(); console.log(JSON.stringify(out)); }); }); }, 50); }), 20);
