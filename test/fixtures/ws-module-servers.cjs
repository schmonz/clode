'use strict';
// The servers test/shim/ws-module-proxy.test.cjs's rows talk to, run by HOST node with npm ws (WS_DIR): three WebSocket
// origins and HTTP and HTTPS proxies, every arrival of which goes to one log (LOG), so a row can say where it went.
//   node ws-module-servers.cjs <log> <leaf cert> <leaf key> <ca cert> <proxy cert> <proxy key> <proxy ca>
// Origins: ws, wss (the leaf), mtls (the leaf, and asks for a client certificate). Each one's first message is the JSON
// of what it was sent: { path, auth, client }. /reject answers 403 with a header; /silent never answers; /ping pings
// first; /go answers 302 to /landed.
// Proxies (CONNECT and nothing else): open, auth (Basic u:p, else 407), secure (open, reached over TLS with the leaf),
// refuse (403), hangup (closes at the CONNECT), mute (never answers one).
// The log, one JSON line each: { to: <origin>, from: <the client's port> } for a connection, { to: <origin>, line, host,
// auth } for its request, { to: <proxy>, line, headers: [every Proxy-* and X-Proxy-* header] }, and { made: <port> } for
// a connection a proxy made, from which a reader tells a direct one (either end may log first).
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { WebSocketServer } = require(process.env.WS_DIR);

const [log, certFile, keyFile, caFile, proxyCert, proxyKey, proxyCa] = process.argv.slice(2);
const tls = { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) };
const note = (o) => fs.appendFileSync(log, `${JSON.stringify(o)}\n`);
const ports = {};
const wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => [...p][0] || false });
const compressed = new WebSocketServer({ noServer: true, perMessageDeflate: true });

function origin(name, server) {
  server.on(name === 'ws' ? 'connection' : 'secureConnection', (c) => c.on('error', () => {}));
  // a connection is noted when it is made, whether or not a request ever follows
  server.on('connection', (c) => { c.on('error', () => {}); note({ to: name, from: c.remotePort }); });
  server.on('tlsClientError', () => {});
  server.on('upgrade', (req, sock, head) => {
    note({ to: name, line: `${req.method} ${req.url}`, host: req.headers.host, auth: req.headers.authorization || null,
      cookie: req.headers.cookie, proxyAuthorization: req.headers['proxy-authorization'], proxyExtra: req.headers['x-proxy-extra'],
      ...(req.url === '/split' && { sni: sock.servername || null }) });
    if (req.url === '/reject') { sock.end('HTTP/1.1 403 Forbidden\r\ncf-mitigated: challenge\r\nContent-Length: 2\r\n\r\nno'); return; }
    if (req.url === '/go') { sock.end('HTTP/1.1 302 Found\r\nLocation: /landed\r\nContent-Length: 0\r\n\r\n'); return; }
    if (req.url === '/move') { sock.end(`HTTP/1.1 302 Found\r\nLocation: wss://127.0.0.1:${ports.mtls}/landed\r\nContent-Length: 0\r\n\r\n`); return; }
    if (req.url === '/other') { sock.end(`HTTP/1.1 302 Found\r\nLocation: wss://localhost:${ports.mtls}/landed\r\nContent-Length: 0\r\n\r\n`); return; }
    if (req.url === '/downgrade') { sock.end(`HTTP/1.1 302 Found\r\nLocation: ws://127.0.0.1:${ports.both}/landed\r\nContent-Length: 0\r\n\r\n`); return; }
    if (req.url === '/silent') { sock.resume(); return; }
    if (req.url === '/large' || req.url === '/compression') {
      compressed.handleUpgrade(req, sock, head, (ws) => {
        ws.on('error', () => {});
        if (req.url === '/large') ws.send(Buffer.alloc(8 * 1024 * 1024));
        else ws.send(JSON.stringify({ offer: req.headers['sec-websocket-extensions'] ?? null, negotiated: ws.extensions }));
      });
      return;
    }
    wss.handleUpgrade(req, sock, head, (ws) => {
      ws.on('error', () => {});
      if (req.url === '/ping') ws.ping('there?');
      const peer = req.socket.getPeerCertificate ? req.socket.getPeerCertificate() : null;
      ws.send(JSON.stringify({ path: req.url, auth: req.headers.authorization || null, client: (peer && peer.subject && peer.subject.CN) || null }));
      ws.on('message', (d, binary) => ws.send(d, { binary }));
    });
  });
  return server;
}
function proxy(name, server, auth, instead) {
  const about = (req) => { const out = []; for (let i = 0; i < req.rawHeaders.length; i += 2) if (/^(proxy-|x-proxy-)/i.test(req.rawHeaders[i])) out.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`); return out; };
  server.on('request', (req, res) => { note({ to: name, line: `${req.method} ${req.url}`, headers: about(req) }); res.writeHead(400); res.end(); });
  server.on('tlsClientError', () => note({ to: name, line: 'a TLS handshake that failed' }));
  server.on('connect', (req, sock, head) => {
    sock.on('error', () => {});
    note({ to: name, line: `CONNECT ${req.url}`, headers: about(req), auth: req.headers.authorization, cookie: req.headers.cookie,
      ...((name === 'split' || name === 'ask') && { sni: sock.servername || null, client: sock.getPeerCertificate()?.subject?.CN || null, authorized: sock.authorized }) });
    if (instead) { instead(sock); return; }
    if (auth && req.headers['proxy-authorization'] !== auth) {
      sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="p"\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const i = req.url.lastIndexOf(':');
    const up = net.connect({ port: Number(req.url.slice(i + 1)), host: '127.0.0.1' });   // names a proxy alone can resolve too
    up.on('connect', () => {
      note({ made: up.localPort });
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(sock); sock.pipe(up);
    });
    up.on('error', () => sock.destroy());
    up.on('close', () => sock.resume());
    sock.on('close', () => up.destroy());
  });
  return server;
}
(async () => {
  const servers = {
    stall: net.createServer((s) => {
      s.on('error', () => {});
      s.once('data', (d) => note({ to: 'stall', record: d[0] })); // read ClientHello, never answer
      s.resume();
    }),
    delayed: net.createServer((s) => {
      s.on('error', () => {});
      s.once('data', (d) => {
        s.pause();
        s.unshift(d);
        setTimeout(() => { if (!s.destroyed) servers.wss.emit('connection', s); }, 150);
      });
    }),
    ws: origin('ws', http.createServer()), wss: origin('wss', https.createServer(tls)),
    // Keep the authority identical across a wss -> ws redirect. Route the first TLS record or GET to its parser.
    both: net.createServer((c) => {
      c.on('error', () => {});
      c.once('data', (d) => {
        c.pause();
        c.unshift(d);
        (d[0] === 22 ? servers.wss : servers.ws).emit('connection', c);
        if (d[0] !== 22) c.resume();
      });
    }),
    mtls: origin('mtls', https.createServer({ ...tls, ca: fs.readFileSync(caFile), requestCert: true, rejectUnauthorized: false })),
    open: proxy('open', http.createServer()), auth: proxy('auth', http.createServer(), `Basic ${Buffer.from('u:p').toString('base64')}`),
    secure: proxy('secure', https.createServer(tls)),
    quiet: proxy('quiet', https.createServer(tls), null, (s) => s.resume()),
    ask: proxy('ask', https.createServer({ ...tls, ca: fs.readFileSync(caFile), requestCert: true, rejectUnauthorized: false })),
    split: proxy('split', https.createServer({ cert: fs.readFileSync(proxyCert), key: fs.readFileSync(proxyKey),
      ca: fs.readFileSync(proxyCa), requestCert: true, rejectUnauthorized: false }), `Basic ${Buffer.from('u:p').toString('base64')}`),
    refuse: proxy('refuse', http.createServer(), null, (s) => s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')),
    hangup: proxy('hangup', http.createServer(), null, (s) => s.destroy()), mute: proxy('mute', http.createServer(), null, (s) => s.resume()),
  };
  for (const [name, s] of Object.entries(servers)) {
    // Separate from the native rows. Observe the TCP peers, including TLS connections that never finish.
    if (process.env.WS_PEERS) s.on('connection', (c) => {
      fs.appendFileSync(process.env.WS_PEERS, '+');
      c.once('close', () => fs.appendFileSync(process.env.WS_PEERS, '-'));
    });
    await new Promise((r) => { s.listen(0, '127.0.0.1', r); });
    ports[name] = s.address().port;
  }
  // a port nothing listens on
  const s = net.createServer(); await new Promise((r) => { s.listen(0, '127.0.0.1', r); }); ports.dead = s.address().port; s.close();
  process.stdout.write(`PORTS ${JSON.stringify(ports)}\n`);
})();
