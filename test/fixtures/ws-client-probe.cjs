'use strict';
// npm ws's client, as the bundle uses it, driven under host node and under tjs + node-shim
// (test/shim/node-shim-ws-client.test.cjs compares the answers). WS_DIR is the ws package, PROBE_PORTS ws-client-origin.cjs's
// PORTS line, PROBE_CA its certificate, argv[2] the scheme: ws or wss. Prints one JSON object, { row: answer }.
const crypto = require('node:crypto');
const fs = require('node:fs');
const WebSocket = require(process.env.WS_DIR);

const SCHEME = process.argv[2];
const PORT = JSON.parse(process.env.PROBE_PORTS)[SCHEME];
const CA = fs.readFileSync(process.env.PROBE_CA);
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const short = (d, binary) => [binary ? 'binary' : 'text', d.length > 60 ? `${d.length} ${sha1(d)}` : String(d)];
const dial = (path, protocols, opts) => new WebSocket(`${SCHEME}://127.0.0.1:${PORT}${path}`, protocols, { ca: CA, ...opts });

// Every event of a client, in order; settles at 'close'.
function watch(ws) {
  const seen = [];
  ws.on('open', () => seen.push('open'));
  ws.on('message', (d, b) => seen.push(['message', ...short(d, b)]));
  ws.on('error', (e) => seen.push(['error', e.code, e.message.replace(/\d{4,5}$/, 'P').replace(/;.*--use-system-ca$/, '')]));   // node's tip for its own flag
  ws.on('unexpected-response', () => {});
  ws.removeAllListeners('unexpected-response');
  const closed = new Promise((r) => { ws.on('close', (code, why) => { seen.push(['close', code, String(why)]); r(seen); }); });
  return { seen, closed };
}
const opened = (ws) => new Promise((r) => { ws.on('open', r); });
const random = (n, seed) => { const parts = []; for (let i = 0; i * 20 < n; i++) parts.push(crypto.createHash('sha1').update(`${seed}${i}`).digest()); return Buffer.concat(parts).subarray(0, n); };
const words = (n) => { let s = ''; for (let i = 0; s.length < n; i++) s += `word${(i * 7919) % 613} `; return s.slice(0, n); };

// What an echoing server hands back: text, binary, empty, large, compressible and not, many at once, in order.
async function echoes(path) {
  const ws = dial(path);
  const w = watch(ws);
  await opened(ws);
  const sent = ['hi', '', words(200), words(150000), Buffer.from([0, 1, 2, 255]), random(200000, 'r'), 'snow \u2603', words(5000), words(5000), 'last'];
  for (const m of sent) ws.send(m);
  await new Promise((r) => { let n = 0; ws.on('message', () => { if (++n === sent.length) r(); }); });
  const right = sent.map((m) => ['message', ...short(Buffer.from(m), typeof m !== 'string')]);
  const same = JSON.stringify(w.seen.slice(1)) === JSON.stringify(right);
  const buffered = ws.bufferedAmount;
  ws.close(1000, 'done');
  await w.closed;
  return { extensions: ws.extensions, same, buffered, end: w.seen.slice(-1), n: w.seen.length, readyState: ws.readyState };
}

const ROWS = {
  echo: () => echoes('/echo'),
  deflate: () => echoes('/deflate'),
  deflateWithoutTakeover: () => echoes('/takeover-less'),
  deflateSmallWindow: () => echoes('/window'),
  async deflateWholeStreams() { return watch(dial('/whole')).closed; },
  async openComesFirst() { return watch(dial('/hello')).closed; },
  async handshake() {
    const ws = dial('/headers', ['a', 'mcp'], { headers: { 'x-mine': 'yes', 'user-agent': 'probe' } });
    const got = await new Promise((r) => { ws.on('message', (d) => r(JSON.parse(String(d)))); });
    const out = { got, protocol: ws.protocol, readyState: ws.readyState, url: ws.url.replace(/:\d+\//, ':P/') };
    ws.terminate();
    return out;
  },
  async asEventTarget() {   // the WHATWG face the bundle also uses
    const ws = dial('/close');
    const seen = [];
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', (e) => { seen.push(e.type); ws.send('x'); });
    return new Promise((r) => { ws.addEventListener('close', (e) => r([...seen, e.type, e.code, e.reason, e.wasClean])); });
  },
  async serverDrops() { const ws = dial('/drop'); const w = watch(ws); ws.on('open', () => ws.send('x')); return w.closed; },
  async terminated() { const ws = dial('/echo'); const w = watch(ws); ws.on('open', () => ws.terminate()); return w.closed; },
  async garbage() { return watch(dial('/garbage')).closed; },
  async garbageIn() { return watch(dial('/garbage', undefined, { perMessageDeflate: false })).closed; },
  async rejected() { return watch(dial('/reject')).closed; },
  async badAccept() { return watch(dial('/badaccept')).closed; },
  async handshakeTimeout() { return watch(dial('/silent', undefined, { handshakeTimeout: 100 })).closed; },
  async refused() {
    const s = new (require('node:net').Server)();
    s._listen2('127.0.0.1', 0, 4, 511);
    const { port } = s.address();
    await new Promise((r) => { s.close(r); });
    return watch(new WebSocket(`${SCHEME}://127.0.0.1:${port}/`, { ca: CA })).closed;
  },
  async pings() {
    const ws = dial('/echo');
    await opened(ws);
    const p = await new Promise((r) => { ws.on('pong', (d) => r(String(d))); ws.ping('are you there'); });
    ws.close();
    return [p, (await watch(ws).closed).pop()];
  },
  async pausedReadsNothing() {
    const ws = dial('/flood');
    let n = 0, late = 0, ordered = true, paused = false;
    await new Promise((r) => {
      ws.on('message', (d) => {
        if (paused) late++;
        ordered = ordered && String(d).startsWith(`${n}:`);
        n++;
        if (n === 20) { ws.pause(); setImmediate(() => { paused = true; }); setTimeout(() => { paused = false; ws.resume(); }, 100); }
        if (n === 200) r();
      });
    });
    ws.terminate();
    return { n, ordered, late };
  },
  async tooBig() { const ws = dial('/flood', undefined, { maxPayload: 100 }); return watch(ws).closed; },
  ...(SCHEME === 'wss' ? {
    async untrusted() { return watch(dial('/echo', undefined, { ca: undefined })).closed; },
    async unchecked() { const ws = dial('/hello', undefined, { ca: undefined, rejectUnauthorized: false }); return watch(ws).closed; },
  } : {}),
};

(async () => {
  const out = {};
  for (const [name, row] of Object.entries(ROWS)) {
    let t;
    const late = new Promise((r) => { t = setTimeout(() => r('NEVER SETTLED'), 15000); });
    out[name] = await Promise.race([row().catch((e) => `ROW THREW ${e && e.stack}`), late]);
    clearTimeout(t);
  }
  // no process.exit: every row's connection is over, so the process must end by itself, as it does under node
  console.log(JSON.stringify(out));
})();
