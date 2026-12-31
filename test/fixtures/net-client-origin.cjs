'use strict';
// The server test/shim/node-shim-net-client.test.cjs's rows talk to, run by HOST node, the fixed point for both sides.
//   node net-client-origin.cjs <cert> <key>      prints `PORTS {"tcp":n,"tls":n,"http":n,"https":n}` once listening
// tcp and tls speak the same line protocol; the first line a client sends says what the server does:
//   echo              echoes every byte that follows
//   collect           counts what arrives until the client's end, then answers `got <bytes> <sha1>` and ends: only a
//                     client whose end() closed its write side alone reads the answer
//   big <n>           sends n patterned bytes and ends
//   bye               answers `bye` and ends
//   drop              destroys the connection
//   two               answers `one`, 50 ms later `two`, and ends 50 ms after that
// http and https answer any request with the JSON of what they got; an upgrade answers 101 with the bytes `HEAD` in
// the same packet and then echoes; /hang never answers and closes the connection after 100 ms.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');

const cert = fs.readFileSync(process.argv[2]);
const key = fs.readFileSync(process.argv[3]);

function pattern(n) { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 255; return b; }

function serve(c) {
  c.on('error', () => {});
  let head = Buffer.alloc(0);
  const onHead = (d) => {
    head = Buffer.concat([head, d]);
    const nl = head.indexOf(10);
    if (nl < 0) return;
    c.removeListener('data', onHead);
    const [verb, arg] = head.subarray(0, nl).toString().trim().split(' ');
    const rest = head.subarray(nl + 1);
    if (verb === 'echo') {
      if (rest.length) c.write(rest);
      c.on('data', (x) => c.write(x));
      c.on('end', () => c.end());
    } else if (verb === 'collect') {
      const h = crypto.createHash('sha1').update(rest);
      let n = rest.length;
      c.on('data', (x) => { n += x.length; h.update(x); });
      c.on('end', () => c.end(`got ${n} ${h.digest('hex')}`));
    } else if (verb === 'big') c.end(pattern(Number(arg)));
    else if (verb === 'bye') c.end('bye');
    else if (verb === 'drop') c.destroy();
    else if (verb === 'two') {
      c.write('one');
      setTimeout(() => { c.write('two'); setTimeout(() => c.end(), 50); }, 50);
    }
  };
  c.on('data', onHead);
}

function web(server) {
  server.on('request', (req, res) => {
    if (req.url === '/hang') { setTimeout(() => req.socket.destroy(), 100); return; }
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const { host, ...headers } = req.headers;
      res.end(JSON.stringify({ method: req.method, url: req.url, headers, body: Buffer.concat(parts).toString() }));
    });
  });
  server.on('upgrade', (req, sock) => {
    sock.on('error', () => {});
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: raw\r\nConnection: Upgrade\r\n\r\nHEAD');
    sock.on('data', (d) => sock.write(d));
    sock.on('end', () => sock.end());
  });
  return server;
}

const servers = {
  tcp: net.createServer({ allowHalfOpen: true }, serve),
  tls: tls.createServer({ cert, key, allowHalfOpen: true, ALPNProtocols: ['clode/1'] }, serve).on('tlsClientError', () => {}),
  http: web(http.createServer()),
  https: web(https.createServer({ cert, key })).on('tlsClientError', () => {}),
};
(async () => {
  const ports = {};
  for (const [name, s] of Object.entries(servers)) {
    await new Promise((r) => { s.listen(0, '127.0.0.1', r); });
    ports[name] = s.address().port;
  }
  process.stdout.write(`PORTS ${JSON.stringify(ports)}\n`);
})();
