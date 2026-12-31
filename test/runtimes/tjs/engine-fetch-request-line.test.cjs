'use strict';
require('../../lib/suite-home.cjs').applySuiteHome();
// The engine's fetch sends the request line and Host node's fetch sends, and hands back every response header the
// server sent. A raw TCP server here records the bytes that arrive and answers a fixed response; the same script runs
// under node (the oracle, undici) and under the bare engine.
//
// Three engine bugs, found 2026-12-07 driving Bun.serve under quaude with the engine's own fetch as the client:
//  - `GET //` for a root URL (fixupHttpclientAsyncDns prepended a slash to lws_parse_uri's "/"; ws.c had the same bug,
//    txiki-ws-root-path.patch);
//  - `Host: 127.0.0.1` without the port (txiki-httpclient-host-port.patch);
//  - a response header whose name is a strict prefix of one lws knows ("a" of "accept", "x-a" of "x-auth-token") was
//    lost, and the header after it too (lws-custom-header-prefix.patch).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const helper = require('../../lib/node-shim-helper.cjs');

// Response header names: each strict prefix of a header lws knows is followed by an ordinary one, which the bug also
// swallowed; a CONTROL name that is no known prefix.
const RESPONSE_HEADERS = [['x-a', '1'], ['content-type', 'text/x-probe'], ['a', '2'], ['x-after-a', '3'],
  ['acc', '4'], ['x-control', '5']];
const PATHS = ['/', '/a/b?c=1', '/plug%20in'];

function startServer() {
  const seen = [];
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1) return;
      const lines = buf.slice(0, end).split('\r\n');
      const host = lines.slice(1).find((l) => /^host:/i.test(l));
      seen.push({ requestLine: lines[0], host: host ? host.replace(/^host:\s*/i, '') : null });
      const head = RESPONSE_HEADERS.map(([k, v]) => `${k}: ${v}\r\n`).join('');
      c.end(`HTTP/1.1 200 OK\r\n${head}Content-Length: 2\r\nConnection: close\r\n\r\nok`);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

// The client: fetch each path, print the response header names it got (in order, connection/content-length dropped).
const CLIENT = (port) => `
const out = [];
for (const p of ${JSON.stringify(PATHS)}) {
  const r = await fetch('http://127.0.0.1:${port}' + p);
  await r.text();
  out.push([...r.headers].map(([k, v]) => k + '=' + v).filter((x) => !/^(connection|content-length|date)=/.test(x)).sort());
}
console.log(JSON.stringify(out));
`;

async function drive(t, runtime) {
  const { server, seen, port } = await startServer();
  t.after(() => server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-line-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'client.mjs');
  fs.writeFileSync(f, CLIENT(port));
  const [cmd, argv] = runtime === 'node' ? [process.execPath, [f]] : helper.engineSpawn(['run', f]);
  const stdout = await new Promise((resolve, reject) => {
    execFile(cmd, argv, { timeout: 30000 }, (err, so, se) => (err ? reject(new Error(`${err.message}\n${so}${se}`)) : resolve(so)));
  });
  const got = JSON.parse(stdout.trim().split('\n').pop());
  return { seen: seen.map((s) => ({ ...s, host: s.host && s.host.replace(String(port), 'PORT') })), got };
}

const EXPECTED_SEEN = PATHS.map((p) => ({ requestLine: `GET ${p} HTTP/1.1`, host: '127.0.0.1:PORT' }));
const EXPECTED_HEADERS = PATHS.map(() => RESPONSE_HEADERS.map(([k, v]) => `${k}=${v}`).sort());

test('node\'s fetch (the oracle) sends `GET /` and a Host with the port, and keeps every response header', async (t) => {
  const { seen, got } = await drive(t, 'node');
  assert.deepStrictEqual(seen, EXPECTED_SEEN);
  assert.deepStrictEqual(got, EXPECTED_HEADERS);
});

test('the engine\'s fetch sends the request line and Host node\'s does', async (t) => {
  if (helper.skipUnlessTjs(t)) return;
  const { seen } = await drive(t, 'tjs');
  assert.deepStrictEqual(seen, EXPECTED_SEEN);
});

test('the engine\'s fetch keeps every response header, a known name\'s prefix ("a", "x-a") and the one after it too', async (t) => {
  if (helper.skipUnlessTjs(t)) return;
  const { got } = await drive(t, 'tjs');
  assert.deepStrictEqual(got, EXPECTED_HEADERS);
});
