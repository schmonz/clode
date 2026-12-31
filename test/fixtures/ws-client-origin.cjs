'use strict';
// The WebSocket servers test/shim/node-shim-ws-client.test.cjs's rows talk to, run by HOST node with npm ws (WS_DIR), the
// fixed point for both sides.   node ws-client-origin.cjs <cert> <key>   prints `PORTS {"ws":n,"wss":n}`
// The path says what the server does; deflate and small-window are the permessage-deflate settings it accepts:
//   /echo /deflate /takeover-less /window   echo each message as it came (and a ping as ws does)
//   /hello      sends one message in the same turn as its 101 answer, then closes 4001 "bye"
//   /headers    sends the JSON of { protocol, extensions offered, a caller's header }
//   /drop       destroys the connection after the first message
//   /close      answers a message by closing 4002 "asked"
//   /flood      sends 200 numbered messages of 8 KB
//   /garbage    sends a frame no client may accept (a reserved bit set)
//   /whole      (deflating) sends two messages that are each a finished deflate stream, as RFC 7692 7.2.3.4 allows
//   /reject     answers 403;   /badaccept  answers 101 with a wrong Sec-WebSocket-Accept;   /silent  never answers
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { WebSocketServer } = require(process.env.WS_DIR);

const cert = fs.readFileSync(process.argv[2]);
const key = fs.readFileSync(process.argv[3]);
const pick = (protocols) => [...protocols].pop() || false;   // the last one offered, so a client's own guess shows
const DEFLATE = {
  '/deflate': { threshold: 0 },
  '/takeover-less': { threshold: 0, serverNoContextTakeover: true, clientNoContextTakeover: true },
  '/whole': {},
  '/window': { threshold: 0, serverMaxWindowBits: 12, clientMaxWindowBits: 9 },   // Python's websockets negotiates 12
};
const plain = new WebSocketServer({ noServer: true, handleProtocols: pick });
const deflating = Object.fromEntries(Object.entries(DEFLATE).map(([p, o]) => [p, new WebSocketServer({ noServer: true, handleProtocols: pick, perMessageDeflate: o })]));

function behave(path, ws, req) {
  ws.on('error', () => {});
  if (path === '/hello') { ws.send('hello'); ws.close(4001, 'bye'); return; }
  if (path === '/headers') { ws.send(JSON.stringify({ protocol: ws.protocol, extensions: req.headers['sec-websocket-extensions'], mine: req.headers['x-mine'], ua: req.headers['user-agent'] })); return; }
  if (path === '/flood') { for (let i = 0; i < 200; i++) ws.send(`${i}:${'x'.repeat(8192)}`); return; }
  if (path === '/garbage') { ws._socket.write(Buffer.from([0xc1, 0x01, 0x41])); return; }
  if (path === '/whole') {
    for (const m of ['the first', 'the second']) { const z = Buffer.concat([zlib.deflateRawSync(m), Buffer.from([0])]); ws._socket.write(Buffer.concat([Buffer.from([0xc1, z.length]), z])); }
    ws.close(1000);
    return;
  }
  ws.on('message', (data, binary) => {
    if (path === '/drop') ws._socket.destroy();
    else if (path === '/close') ws.close(4002, 'asked');
    else ws.send(data, { binary });
  });
}
function web(server) {
  server.on('upgrade', (req, sock, head) => {
    sock.on('error', () => {});
    const path = req.url.split('?')[0];
    if (path === '/reject') { sock.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\n\r\nno'); return; }
    if (path === '/badaccept') { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: nope\r\n\r\n'); return; }
    if (path === '/silent') return;
    (deflating[path] || plain).handleUpgrade(req, sock, head, (ws) => behave(path, ws, req));
  });
  return server;
}
(async () => {
  const ports = {};
  for (const [name, s] of [['ws', web(http.createServer())], ['wss', web(https.createServer({ cert, key })).on('tlsClientError', () => {})]]) {
    await new Promise((r) => { s.listen(0, '127.0.0.1', r); });
    ports[name] = s.address().port;
  }
  process.stdout.write(`PORTS ${JSON.stringify(ports)}\n`);
})();
