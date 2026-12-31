'use strict';
require('../../lib/suite-home.cjs').applySuiteHome();
// A server that answers and then resets the connection: the engine's fetch delivers the answer, as node's does.
//
// Found 2026-12-15 (ci run 49467588157, test/shim/node-shim-fetch-input.test.cjs, ubuntu): "Network request failed" for a
// POST to a node http.Server on 127.0.0.1. That server answers at the request's headers and, the client having sent
// `connection: close`, closes; when the client's body bytes land after that close, the server's kernel answers them
// with a RST. The client's next poll then reports POLLERR with the 200 still queued. libuv turns POLLERR into UV_EBADF
// and stops the poll handle, lws-evlib.c told lws POLLHUP alone, and lws closed without reading
// (txiki-evlib-pollerr-reads.patch). Under load on Linux it took 197 of 720 processes (txiki.js v26.6.0: 302 of 720);
// node's client 0.
//
// Here the reset comes on purpose: a raw TCP server reads the whole request, waits, writes a complete answer and resets
// the connection at once, while the client holds its loop busy, so the answer and the reset are both queued when the
// client next polls. On Linux (epoll) that reproduced the failure 5 of 5; darwin's kqueue reports the reset as EOF
// with the data readable, so there the row holds the behaviour but could not have failed. Both a GET and a POST.
//
// THE REFERENCE IS NODE ON THIS OS, not a fixed 200. Windows discards what was queued when the reset arrives: there
// node's own fetch throws "fetch failed" for both (ci run 49499262750, windows), and the engine throws "Network request
// failed: read failed". So the rows compare outcomes (the status and body, or THREW), and the messages ride the
// assertion; on Linux and darwin node answers 200, so an engine that loses the answer there is red.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const helper = require('../../lib/node-shim-helper.cjs');

const ANSWER = '{"ok":true}';

function startServer() {
  const server = net.createServer((c) => {
    let buf = '';
    c.on('error', () => {});
    c.on('data', (d) => {
      buf += d.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1 || c.answered) return;
      const length = Number((/content-length:\s*(\d+)/i.exec(buf.slice(0, end)) || [0, 0])[1]);
      if (buf.length < end + 4 + length) return;
      c.answered = true;
      // after the client has started holding its loop (CLIENT: from 50 ms to 450 ms after each request starts)
      setTimeout(() => {
        c.write(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${ANSWER.length}\r\n`
          + `connection: close\r\n\r\n${ANSWER}`);
        c.resetAndDestroy();
      }, 150);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

const CLIENT = (port) => `
const busy = (ms) => { const t = Date.now() + ms; while (Date.now() < t); };
const out = {};
for (const [label, init] of [['get', {}], ['post', { method: 'POST', body: '{}' }]]) {
  setTimeout(() => busy(400), 50);
  try {
    const r = await fetch('http://127.0.0.1:${port}/x', init);
    out[label] = r.status + ':' + await r.text();
  } catch (e) { out[label] = 'THREW:' + e.message; }
}
console.log(JSON.stringify(out));
`;

async function drive(t, runtime) {
  const { server, port } = await startServer();
  t.after(() => server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-reset-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'client.mjs');
  fs.writeFileSync(f, CLIENT(port));
  const [cmd, argv] = runtime === 'node' ? [process.execPath, [f]] : helper.engineSpawn(['run', f]);
  const stdout = await new Promise((resolve, reject) => {
    execFile(cmd, argv, { timeout: 30000 }, (err, so, se) => (err ? reject(new Error(`${err.message}\n${so}${se}`)) : resolve(so)));
  });
  return JSON.parse(stdout.trim().split('\n').pop());
}

// an outcome: the answer as received, or THREW (each runtime words its error its own way)
const outcome = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.startsWith('THREW:') ? 'THREW' : v]));
const ANSWERED = { get: `200:${ANSWER}`, post: `200:${ANSWER}` };

// The rows the engine got wrong. Where node has the answer, the engine must have it. Where node threw (Windows drops
// what is queued when the reset arrives), whether a client reads before that is a matter of timing, so the engine may
// throw or deliver the whole answer: ci run 52136577472 (windows) had node throw and the engine deliver the GET's 200.
const lostAnswers = (engine, node) => Object.keys(ANSWERED).filter((row) =>
  engine[row] !== ANSWERED[row] && !(engine[row] === 'THREW' && node[row] === 'THREW'));

test('the rule: a lost or wrong answer is named; an answer delivered where node threw is not', () => {
  const threw = { get: 'THREW', post: 'THREW' };
  assert.deepStrictEqual(lostAnswers(ANSWERED, ANSWERED), []);
  assert.deepStrictEqual(lostAnswers(threw, threw), []);
  assert.deepStrictEqual(lostAnswers({ ...ANSWERED, post: 'THREW' }, threw), []);
  assert.deepStrictEqual(lostAnswers({ ...ANSWERED, post: 'THREW' }, ANSWERED), ['post']);
  assert.deepStrictEqual(lostAnswers({ ...threw, get: '200:{"ok"' }, threw), ['get']);
  assert.deepStrictEqual(lostAnswers({ post: 'THREW' }, threw), ['get']);
});

test('node\'s fetch (the oracle) gives each row the whole answer, or (Windows) a throw', async (t) => {
  const node = outcome(await drive(t, 'node'));
  // row by row: on Windows the same timing decides each one
  assert.deepStrictEqual(lostAnswers(node, { get: 'THREW', post: 'THREW' }), [], `node answered neither way: ${JSON.stringify(node)}`);
});

test('the engine\'s fetch keeps an answer the connection was reset after wherever node\'s does on this OS', async (t) => {
  if (helper.skipUnlessTjs(t)) return;
  const node = await drive(t, 'node');
  const engine = await drive(t, 'tjs');
  assert.deepStrictEqual(lostAnswers(outcome(engine), outcome(node)), [], `node: ${JSON.stringify(node)}; engine: ${JSON.stringify(engine)}`);
});
