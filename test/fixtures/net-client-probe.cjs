'use strict';
// The client rows of test/shim/node-shim-net-client.test.cjs, run under host node and under tjs + node-shim; the answers are
// compared. PROBE_PORTS is net-client-origin.cjs's PORTS line, PROBE_CA the certificate its tls servers use, and
// argv[2] the group: net, tls, http, or proxy (http's with an environment proxy set, which must not be used).
// Prints one JSON object, { row: answer }. A row that does not settle in 15 s answers 'NEVER SETTLED'.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { Duplex, Readable, Transform, Writable } = require('node:stream');

const PORTS = JSON.parse(process.env.PROBE_PORTS);
const CA = fs.readFileSync(process.env.PROBE_CA);
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const errOf = (e) => ({ name: e.name, code: e.code, message: String(e.message).replace(/\d{4,5}$/, 'P'), syscall: e.syscall,
  address: e.address, port: typeof e.port, errno: typeof e.errno });
const thrown = (fn) => { try { fn(); return 'no throw'; } catch (e) { return { name: e.name, code: e.code }; } };
// every event of a socket, in order, and what it read; settles at 'close'
function watch(s, names = ['connect', 'secureConnect', 'ready', 'end', 'finish', 'error', 'timeout', 'close']) {
  const seen = [];
  const got = [];
  for (const n of names) s.on(n, (a) => seen.push(n === 'error' ? ['error', a.code] : n === 'close' ? ['close', a] : n));
  s.on('data', (d) => got.push(d));
  const closed = new Promise((r) => { s.on('close', r); });
  return { seen, got, text: () => got.map(String).join(''), closed, answer: async () => { await closed; return { seen, text: got.map(String).join('') }; } };
}
const portClosed = () => new Promise((resolve) => {   // a port nothing listens on
  const s = new net.Server();
  s.on('listening', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s._listen2('127.0.0.1', 0, 4, 511);
});
const answer4 = (h, o, cb) => (o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4));

// The rows tcp and tls both answer: `dial(opts, cb)` connects to the line-protocol server of that kind.
const common = (dial, connected, port) => ({
  async events() {
    const s = dial({});
    const atOnce = { socket: s instanceof net.Socket, connecting: s.connecting, pending: s.pending, readyState: s.readyState };
    const w = watch(s);
    s.write('bye\n');
    const a = await w.answer();
    return { atOnce, ...a, after: { destroyed: s.destroyed, readyState: s.readyState, bytesRead: s.bytesRead, bytesWritten: s.bytesWritten } };
  },
  async callbackAndAddresses() {
    const s = dial({}, function () { this.end('bye\n'); });
    await new Promise((r) => { s.on(connected, r); });
    const addr = s.address();
    const out = { remote: [s.remoteAddress, s.remoteFamily, s.remotePort === port()], local: [s.localAddress, s.localPort === addr.port], addr: [addr.address, addr.family] };
    const w = watch(s, ['end', 'finish', 'close']);
    return { ...out, ...(await w.answer()) };
  },
  async halfClose() {
    const s = dial({});
    const w = watch(s, ['end', 'close']);
    const body = Buffer.alloc(700000, 'abcdefg');
    s.write('collect\n');
    s.end(body);
    const a = await w.answer();
    return { ...a, right: a.text === `got ${body.length} ${sha1(body)}` };
  },
  async drain() {
    const s = dial({});
    const w = watch(s, ['close']);
    const small = s.write('collect\n');
    const big = s.write(Buffer.alloc(300000, 'x'));
    const need = [s.writableNeedDrain, s.writableLength > 0];
    await new Promise((r) => { s.once('drain', r); });
    const after = [s.writableNeedDrain, s.writableLength];
    s.end();
    await w.closed;
    return { small, big, need, after, text: w.text() };
  },
  async pauseHoldsTheBytes() {
    const s = dial({});
    s.write('big 3000000\n');
    const h = crypto.createHash('sha1');
    let n = 0, pauses = 0, late = 0, paused = false;
    s.on('data', (d) => {
      if (paused) late++;
      n += d.length; h.update(d);
      if (pauses < 3) { pauses++; paused = true; s.pause(); setTimeout(() => { paused = false; s.resume(); }, 30); }
    });
    await new Promise((r) => { s.on('close', r); });
    return { n, sha: h.digest('hex'), pauses, late };
  },
  // a socket nobody listens to keeps what arrives, and read()/unshift()/a late listener get it in order
  async heldUntilRead() {
    const s = dial({});
    s.write('two\n');
    await wait(400);
    const state = { length: s.readableLength, view: [s._readableState.length, s._readableState.endEmitted] };
    const first = String(s.read(2));
    s.unshift(Buffer.from('ON'));
    const w = watch(s, ['end', 'close']);
    return { state, first, ...(await w.answer()) };
  },
  async destroyWithError() {
    const s = dial({});
    const w = watch(s);
    await new Promise((r) => { s.on(connected, r); });
    const ret = s.destroy(Object.assign(new Error('mine'), { code: 'EMINE' })) === s;
    const wrote = await new Promise((r) => { const ok = s.write('late', (e) => r([ok, e && e.code])); });
    return { ret, wrote, ...(await w.answer()) };
  },
  async writeAfterEnd() {
    const s = dial({});
    const w = watch(s, ['error', 'close']);
    s.end('two\n');
    const wrote = await new Promise((r) => { s.write('late', (e) => r(e && e.code)); });
    return { wrote, ...(await w.answer()) };
  },
  async peerDrops() {
    const s = dial({});
    const w = watch(s, ['end', 'close']);
    s.write('drop\n');
    return w.answer();
  },
  async timeoutFiresAndKeepsTheSocket() {
    const s = dial({ timeout: 60 });
    const w = watch(s, ['timeout', 'close']);
    s.write('echo\n');
    await new Promise((r) => { s.once('timeout', r); });
    const open = [s.destroyed, s.timeout];
    s.setTimeout(0);
    await new Promise((r) => { s.once('data', r); s.write('still'); });
    s.end();
    await w.closed;
    return { open, text: w.text(), timeouts: w.seen.filter((x) => x === 'timeout').length };
  },
  async signalAborts() {
    const ac = new AbortController();
    const s = dial({ signal: ac.signal });
    const w = watch(s, ['error', 'close']);
    await new Promise((r) => { s.on(connected, r); });
    ac.abort();
    return w.answer();
  },
  async allowHalfOpen() {
    const s = dial({ allowHalfOpen: true });
    const w = watch(s, ['end', 'finish', 'close']);
    s.write('bye\n');
    await new Promise((r) => { s.on('end', r); });
    await wait(50);
    const open = [s.destroyed, s.writable, s.readyState];
    s.end();
    return { open, ...(await w.answer()) };
  },
  async lookup() {
    const asked = [];
    const s = dial({ host: 'census.invalid', lookup: (h, o, cb) => { asked.push(h); answer4(h, o, cb); } });
    const w = watch(s, ['error', 'close']);
    s.write('bye\n');
    const a = await w.answer();
    const f = dial({ host: 'census.invalid', family: 4, autoSelectFamily: false, lookup: (h, o, cb) => { asked.push([h, o.family, !!o.all]); cb(null, '127.0.0.1', 4); } });
    const fw = watch(f, ['error', 'close']);
    f.write('bye\n');
    const b = await fw.answer();
    const bad = dial({ host: 'census.invalid', autoSelectFamilyAttemptTimeout: 100, lookup: (h, o, cb) => cb(Object.assign(new Error('no such'), { code: 'ECENSUS' })) });
    const bw = watch(bad, ['connect', 'error', 'close']);
    return { asked, a, b, bad: await bw.answer() };
  },
});

const NET = {
  ...common((o, cb) => net.connect({ port: PORTS.tcp, host: '127.0.0.1', ...o }, cb), 'connect', () => PORTS.tcp),
  async forms() {
    const run = async (s) => { const w = watch(s, ['close']); s.write('bye\n'); await w.closed; return w.text(); };
    return {
      portHost: await run(net.connect(PORTS.tcp, '127.0.0.1')),
      portAlone: await run(net.createConnection(PORTS.tcp, () => {})),
      portString: await run(net.connect(String(PORTS.tcp), '127.0.0.1')),
      newSocket: await run(new net.Socket().connect(PORTS.tcp, '127.0.0.1', () => {})),
      same: net.connect === net.createConnection || typeof net.createConnection,
    };
  },
  async connectAgain() {
    const s = new net.Socket();
    const out = [];
    s.on('data', (d) => out.push(String(d)));
    for (let i = 0; i < 2; i++) {
      const closed = new Promise((r) => { s.once('close', r); });
      s.connect(PORTS.tcp, '127.0.0.1');
      s.write('bye\n');
      await closed;
    }
    return out;
  },
  async refused() {
    const s = net.connect(await portClosed(), '127.0.0.1');
    let err;
    s.on('error', (e) => { err = errOf(e); });
    const w = watch(s);
    return { ...(await w.answer()), err };
  },
  badArguments: async () => ({
    none: thrown(() => net.connect({})), port: thrown(() => net.connect({ port: 70000 })), nan: thrown(() => net.connect({ port: 'x1' })),
    lookup: thrown(() => net.connect({ port: 1, lookup: 'x' })),
    chunk: await new Promise((r) => { const s = net.connect(PORTS.tcp, '127.0.0.1'); s.on('error', () => {}); r(thrown(() => s.write(5))); s.destroy(); }),
  }),
  async encodingAndPipe() {
    const s = net.connect(PORTS.tcp, '127.0.0.1');
    s.setEncoding('utf8');
    const w = watch(s, ['close']);
    s.write('echo\n');
    const snow = Buffer.from('snow \u2603 man');
    s.write(snow.subarray(0, 6));
    await wait(100);
    s.end(snow.subarray(6));
    await w.closed;
    const types = [...new Set(w.got.map((x) => typeof x))];
    const p = net.connect(PORTS.tcp, '127.0.0.1');
    p.write('big 500000\n');
    const h = crypto.createHash('sha1');
    const slow = new Writable({ highWaterMark: 1000, write(c, e, cb) { h.update(c); setImmediate(cb); } });
    await new Promise((r) => { p.pipe(slow).on('finish', r); });
    return { text: w.text(), types, piped: h.digest('hex') };
  },
  // options set to the values that ask for nothing
  async askingNothing() {
    const s = net.connect({ port: PORTS.tcp, host: '127.0.0.1', noDelay: false, keepAlive: false, path: '', hints: 0 });
    const w = watch(s);
    s.write('bye\n');
    return w.answer();
  },
  async isAStream() {
    const s = net.connect(PORTS.tcp, '127.0.0.1');
    class Mine extends Duplex {}
    const is = [Duplex, Readable, Writable, Transform, Mine].map((C) => s instanceof C);
    s.destroy();
    return { is, own: [new Duplex() instanceof Duplex, new Mine() instanceof Mine, new Writable() instanceof Duplex, {} instanceof Duplex, null instanceof Readable] };
  },
  // nobody reads: the socket stops at about a high-water mark, however much the peer has for it, and loses none of it
  async unreadStopsAtTheLimit() {
    const s = net.connect(PORTS.tcp, '127.0.0.1');
    s.write('big 20000000\n');
    await wait(700);
    const held = [s.bytesRead > 0, s.bytesRead < 1000000, s.readableLength < 1000000];
    const h = crypto.createHash('sha1');
    let n = 0;
    s.on('data', (d) => { n += d.length; h.update(d); });
    await new Promise((r) => { s.on('close', r); });
    return { held, n, sha: h.digest('hex') };
  },
  async readable() {
    const s = net.connect(PORTS.tcp, '127.0.0.1');
    s.write('two\n');
    let out = '';
    s.on('readable', () => { for (let c; (c = s.read()) !== null;) out += c; });
    await new Promise((r) => { s.on('end', r); });
    return out;
  },
  async iterated() {
    const s = net.connect(PORTS.tcp, '127.0.0.1');
    s.write('two\n');
    let out = '';
    for await (const c of s) out += c;
    return out;
  },
};

const TLS_BASE = { host: '127.0.0.1', servername: 'localhost', ca: CA };
const TLS = {
  ...common((o, cb) => tls.connect({ port: PORTS.tls, ...TLS_BASE, ...o }, cb), 'secureConnect', () => PORTS.tls),
  async verified() {
    const s = tls.connect(PORTS.tls, '127.0.0.1', { servername: 'localhost', ca: [CA], ALPNProtocols: ['clode/1'] });
    await new Promise((r) => { s.on('secureConnect', r); });
    const out = { cls: s instanceof tls.TLSSocket, net: s instanceof net.Socket, encrypted: s.encrypted, authorized: s.authorized,
      error: s.authorizationError, alpn: s.alpnProtocol, servername: s.servername };
    s.destroy();
    const plain = tls.connect({ port: PORTS.tls, ...TLS_BASE });
    await new Promise((r) => { plain.on('secureConnect', r); });
    const noAlpn = plain.alpnProtocol;
    plain.destroy();
    return { ...out, noAlpn };
  },
  async byAddress() {   // no servername: the certificate is checked against the address (npm ws connects this way)
    const s = tls.connect({ port: PORTS.tls, host: '127.0.0.1', servername: '', ca: CA });
    const w = watch(s);
    s.write('bye\n');
    return w.answer();
  },
  async untrusted() {
    const s = tls.connect({ port: PORTS.tls, host: '127.0.0.1', servername: 'localhost' });
    const w = watch(s);
    s.write('collect\nsecret');
    return w.answer();
  },
  async nullIsNotFalse() {   // only `false` turns the check off
    const s = tls.connect({ port: PORTS.tls, host: '127.0.0.1', servername: 'localhost', rejectUnauthorized: null });
    return watch(s, ['error', 'close']).answer();
  },
  async wrongName() {
    const s = tls.connect({ port: PORTS.tls, host: '127.0.0.1', servername: 'elsewhere.test', ca: CA });
    return watch(s, ['error', 'close']).answer();
  },
  async unchecked() {
    const s = tls.connect({ port: PORTS.tls, host: '127.0.0.1', servername: 'elsewhere.test', rejectUnauthorized: false });
    const w = watch(s);
    s.write('bye\n');
    return { ...(await w.answer()), authorized: s.authorized };
  },
  // a server that hangs up, and one that speaks no TLS: failures of the handshake, never of a certificate
  async noHandshake() {
    const answer = async (onData, host) => {
      const srv = new net.Server((c) => { c.on('error', () => {}); c.once('data', () => onData(c)); });
      srv._listen2('127.0.0.1', 0, 4, 511);
      const s = tls.connect({ port: srv.address().port, ...TLS_BASE, ...(host ? { host } : {}) });
      let message;
      s.on('error', (e) => { message = e.message; });
      const { seen } = await watch(s, ['secureConnect', 'error', 'close']).answer();
      srv.close();
      return { seen, message };
    };
    const plain = await answer((c) => c.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
    // the codes differ by design: node's is OpenSSL's, the shim's its own
    const code = plain.seen[0][1];
    // by name, where the other address (::1) refuses: the one that hung up is the answer
    return { hungUp: await answer((c) => c.end()), hungUpByName: await answer((c) => c.end(), 'localhost'), plain: [/^(ERR_SSL_|ERR_SHIM_TLS_HANDSHAKE$)/.test(code) || code, plain.seen.slice(1)] };
  },
  async highWaterMark() {
    const s = tls.connect({ port: PORTS.tls, ...TLS_BASE, highWaterMark: 10 });
    const w = watch(s, ['close']);
    const ok = s.write('collect\n1234567890');
    s.end();
    await w.closed;
    return { ok, hwm: s.writableHighWaterMark, text: w.text() };
  },
  badArguments: async () => ({
    none: thrown(() => tls.connect({})), ip: thrown(() => tls.connect({ port: 1, servername: '127.0.0.1' })),
    cert: thrown(() => tls.connect({ port: 1, cert: 'nonsense' })),
  }),
};

// One request to its end: the events it emitted and what it answered.
function requested(mod, opts, body, tweak) {
  return new Promise((resolve) => {
    const seen = [];
    let req;
    try { req = mod.request(opts); } catch (e) { resolve({ threw: e.code || e.message }); return; }
    const out = {};
    req.on('socket', (s) => { seen.push('socket'); out.mine = s === opts.box.s; });
    req.on('error', (e) => {
      seen.push(['error', e.code, e.message.replace(/\d{4,5}$/, 'P')]);
      setTimeout(() => resolve({ seen, ...out }), 100);   // node emits no 'close' for a socket it was never given
    });
    req.on('response', (res) => {
      seen.push('response');
      let t = '';
      res.on('data', (d) => { t += d; });
      res.on('end', () => { const j = JSON.parse(t); out.answer = { method: j.method, url: j.url, body: j.body, connection: j.headers.connection }; });
    });
    req.on('close', () => { seen.push('close'); resolve({ seen, ...out }); });
    if (tweak) tweak(req);
    req.end(body);
  });
}
function httpRows(mod, port, connect) {
  const base = (create) => { const o = { host: '127.0.0.1', port, path: '/p?q=1', ca: CA, servername: 'localhost', box: {} }; o.createConnection = create(o); return o; };
  const returns = (o) => (opts) => (o.box.s = connect(opts));
  return {
    returned: () => requested(mod, base(returns)),
    posted: () => requested(mod, { ...base(returns), method: 'POST', headers: { 'content-type': 'text/plain' } }, 'x'.repeat(100)),
    calledBack: () => requested(mod, base((o) => (opts, cb) => { const s = connect(opts, () => cb(null, s)); o.box.s = s; })),
    both: () => requested(mod, base((o) => (opts, cb) => { const s = connect(opts); o.box.s = s; cb(null, s); return connect(opts).on('error', () => {}).destroy(); })),
    failed: () => requested(mod, base(() => (opts, cb) => { cb(Object.assign(new Error('not today'), { code: 'EMINE' })); })),
    threw: () => requested(mod, base(() => () => { throw Object.assign(new Error('thrown'), { code: 'ETHROWN' }); })),
    refused: async () => { const p = await portClosed(); return requested(mod, base((o) => (opts) => (o.box.s = connect({ ...opts, port: p })))); },
    hangUp: () => requested(mod, { ...base(returns), path: '/hang' }),
    async given() {   // what it is called with, and when
      let got;
      const o = base((x) => (opts, cb) => { got = { host: opts.host, port: opts.port === port, path: opts.path, headers: opts.headers, method: opts.method, cb: typeof cb, extra: opts.extra, signal: 'signal' in opts && opts.signal !== undefined, copy: opts !== x }; return (x.box.s = connect(opts)); });
      Object.assign(o, { extra: 7, headers: { a: 'b' }, method: 'GET', signal: new AbortController().signal });
      const p = requested(mod, o);
      const atOnce = got !== undefined;
      await p;
      return { atOnce, ...got };
    },
    async agentWins() {   // an agent makes its own sockets: the request's createConnection is not asked
      let asked = 0;
      const own = (agent) => ({ ...base(() => () => { asked++; throw new Error('asked'); }), agent });
      const a = await requested(mod, own(new mod.Agent()));
      const b = await requested(mod, own(false));
      const c = await requested(mod, { ...base(() => 'not a function') });
      return { asked, a: [a.seen, a.answer.url], b: [b.seen, b.answer.url], c: [c.seen, c.answer.url] };
    },
    timeout: () => new Promise((resolve) => {
      const o = { ...base(returns), path: '/hang', timeout: 30 };
      const seen = [];
      const req = mod.request(o);
      req.on('timeout', () => { seen.push('timeout'); req.destroy(new Error('gave up')); });
      req.on('error', (e) => seen.push(e.message));
      req.on('close', () => resolve({ seen, destroyed: o.box.s.destroyed }));
      req.end();
    }),
    upgrade: () => new Promise((resolve) => {
      const o = { ...base(returns), headers: { connection: 'Upgrade', upgrade: 'raw' } };
      const req = mod.request(o);
      const out = {};
      req.on('response', () => resolve('a response'));
      req.on('error', (e) => resolve(e.code));
      req.on('upgrade', (res, sock, head) => {
        out.status = [res.statusCode, res.headers.upgrade, sock === o.box.s, String(head)];
        sock.write('while nobody listens');
        // the new owner arrives late, and what came meanwhile is kept for it; the request's own listeners are gone
        setTimeout(() => {
          out.left = { data: sock.listenerCount('data'), error: sock.listenerCount('error'), timeout: sock.listenerCount('timeout') };
          if (head.length) sock.unshift(head);
          const w = watch(sock, ['end', 'finish', 'close']);
          sock.end('.');
          w.answer().then((a) => resolve({ ...out, ...a }));
        }, 100);
      });
      req.end();
    }),
  };
}
const HTTP = {};
for (const [k, f] of Object.entries(httpRows(http, PORTS.http, (o, cb) => net.connect(o, cb)))) HTTP[`http.${k}`] = f;
for (const [k, f] of Object.entries(httpRows(https, PORTS.https, (o, cb) => tls.connect(o, cb)))) HTTP[`https.${k}`] = f;
const PROXY = { 'http.returned': HTTP['http.returned'], 'https.returned': HTTP['https.returned'] };

(async () => {
  const out = {};
  const group = { net: NET, tls: TLS, http: HTTP, proxy: PROXY }[process.argv[2]];
  for (const [name, row] of Object.entries(group)) {
    let t;
    const late = new Promise((r) => { t = setTimeout(() => r('NEVER SETTLED'), 15000); });
    out[name] = await Promise.race([row().catch((e) => `ROW THREW ${e && e.stack}`), late]);
    clearTimeout(t);
  }
  // an unref'd connection does not keep the process: it must end by itself after this
  if (process.argv[2] === 'net') {
    const s = net.connect(PORTS.tcp, '127.0.0.1', () => { s.unref(); console.log(JSON.stringify(out)); });
  } else console.log(JSON.stringify(out));
})();
