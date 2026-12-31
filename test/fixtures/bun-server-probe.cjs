'use strict';
// The Bun.listen / Bun.serve probe test/shim/bun-serve-listen.test.cjs runs under node (naude: bun-shim over node's net and
// http) and under tjs + node-shim (quaude), and ran under native Bun through the provider binary (preload oracle,
// BSP_NATIVE set) to record its rows. Each row is a call shape a 2.1.337 caller uses: the port read the moment the call
// returns, a round trip, the listen error, stop(). Values that differ run to run (ports, errno numbers) are reduced to
// their type, so the rows compare across runtimes and platforms.
const net = require('net');
const B = process.env.BSP_NATIVE ? Bun : require('../../libexec/bun-shim.cjs');
const out = [];
const log = (k, v) => out.push([k, v]);

// A raw TCP client: node's (and Bun's) net.connect; under tjs the engine's TCPSocket (node-shim has no net.connect).
function tcpRoundTrip(port, text) {
  if (typeof tjs === 'undefined') {
    return new Promise((resolve, reject) => {
      const c = net.connect(port, '127.0.0.1', () => c.write(text));
      let got = '';
      c.on('data', (d) => { got += d; });
      c.on('error', reject);
      c.on('close', () => resolve(got));
    });
  }
  return (async () => {
    const so = new TCPSocket('127.0.0.1', port);
    const { readable, writable } = await so.opened;
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode(text));
    const r = readable.getReader();
    let got = '';
    for (;;) { const x = await r.read(); if (x.done) break; got += new TextDecoder().decode(x.value); }
    try { so.close(); } catch { /* closed by the peer */ }
    return got;
  })();
}
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // --- Bun.listen: the agent-proxy's handler set, and the loopback WebSocket check's port read ---
  const seen = {};
  let closed;
  const closedP = new Promise((r) => { closed = r; });
  const l = B.listen({
    hostname: '127.0.0.1', port: 0, data: { tag: 'T' },
    socket: {
      open(s) { seen.open = [s.readyState, s.data && s.data.tag]; },
      data(s, d) { seen.data = [Buffer.isBuffer(d), d.toString()]; seen.writeRet = s.write('pong'); s.end(); },
      close(s, e) { seen.close = [s.readyState, e === undefined ? 'undefined' : String(e)]; closed(); },
    },
  });
  log('listenPort', [typeof l.port, l.port > 0, l.hostname]);
  log('listenClient', await tcpRoundTrip(l.port, 'ping'));
  await closedP;
  log('listenHandlers', seen);
  const held = l.port;
  l.stop(true);
  await settle(20);
  try { B.listen({ hostname: '127.0.0.1', port: held, socket: { data() {} } }).stop(true); log('listenReuse', 'ok'); } catch (e) { log('listenReuse', e.code); }
  const a = B.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  try { B.listen({ hostname: '127.0.0.1', port: a.port, socket: { data() {} } }); log('listenDup', 'no throw'); } catch (e) {
    log('listenDup', [e.code, e.message, e.syscall, typeof e.errno]);
  }
  a.stop(true);

  // --- Bun.serve: $.tool.register's loopback MCP server and the gateway's request reads ---
  const reqs = [];
  const srv = B.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req, server) {
      const ip = server.requestIP(req);
      reqs.push({
        url: req.url.replace(String(srv.port), 'PORT'), method: req.method, auth: req.headers.get('authorization'),
        ip: ip && [ip.address, ip.family, typeof ip.port], pending: server.pendingRequests, body: await req.text(),
      });
      return new Response(JSON.stringify({ ok: 1 }), { status: 201, headers: { 'x-a': 'b', 'content-type': 'application/json' } });
    },
  });
  log('servePort', [typeof srv.port, srv.port > 0, srv.hostname, String(srv.url).replace(String(srv.port), 'PORT')]);
  const r = await fetch(`http://127.0.0.1:${srv.port}/plug%20in?v=1`, { method: 'POST', headers: { authorization: 'Bearer x' }, body: 'hello' });
  log('serveResponse', [r.status, r.headers.get('x-a'), r.headers.get('content-type'), r.headers.get('content-length'), await r.text()]);
  const g = await fetch(`http://127.0.0.1:${srv.port}/`);
  log('serveSecond', [g.status, await g.text()]);
  log('serveRequests', reqs);
  log('serveStop', Object.prototype.toString.call(srv.stop(true)));

  const e = B.serve({ hostname: '127.0.0.1', port: 0, fetch() { throw new Error('boom'); }, error(err) { return new Response('handled ' + err.message, { status: 500 }); } });
  const er = await fetch(`http://127.0.0.1:${e.port}/`);
  log('serveErrorHandler', [er.status, await er.text()]);
  e.stop(true);
  const n = B.serve({ hostname: '127.0.0.1', port: 0, fetch() { throw new Error('boom2'); } });
  log('serveNoErrorHandler', (await fetch(`http://127.0.0.1:${n.port}/`)).status);
  n.stop(true);

  console.log(JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.log(JSON.stringify([['FAILED', String(e && e.stack || e)]])); process.exit(1); });
