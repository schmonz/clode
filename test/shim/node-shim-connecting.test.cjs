'use strict';
// destroy() of a socket that is still connecting stops the dial, and the process can end, as under node.
//
// WHY (2026-12-27): the shim's destroy() marked the socket and left the engine dialling. The connection was dropped
// when it came, but one that never came (a server that takes the connection and says nothing, an address that does not
// answer) kept the process alive long after its caller had given up: npm ws's handshakeTimeout, a terminate(), an
// https.request timed out. A probe that ended in process.exit() hid it. Every row here is a process of its own that
// must end by itself; node is the oracle for what its caller sees (fixtures/connecting-probe.cjs).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { engineSpawn, skipUnlessTjs, LOADER, REPO } = require('../lib/node-shim-helper.cjs');

const PROBE = path.join(__dirname, '..', 'fixtures/connecting-probe.cjs');
const ROWS = require(PROBE);
const WS_DIR = path.join(REPO, 'deps/claude/node_modules/ws');
const LONG = 20000;   // far past every row's own 300 ms, and a server that never answers holds a stuck row for ever

test('a socket given up while connecting stops its dial and lets the process end, as under node', async (t) => {
  if (skipUnlessTjs(t)) return;
  const haveWs = fs.existsSync(WS_DIR);
  let taken = 0;
  const conns = new Set();
  const mute = net.createServer((c) => { taken++; conns.add(c); c.on('error', () => {}); c.on('close', () => conns.delete(c)); c.resume(); });
  await new Promise((r) => { mute.listen(0, '127.0.0.1', r); });
  const env = { ...process.env, PROBE_PORT: String(mute.address().port), WS_DIR, NODE_PATH: path.dirname(WS_DIR) };
  for (const k of Object.keys(env)) if (/^(no|https?|all)_proxy$/i.test(k)) delete env[k];
  const run = async (cmd, argv, row) => {
    taken = 0;
    const r = await spawnCollect(cmd, argv, { env }, { timeoutMs: LONG });
    if (r.signal || r.status !== 0) return `did not end by itself (signal ${r.signal}, status ${r.status}): ${r.stdout}${r.stderr}`;
    return { seen: JSON.parse(r.stdout.trim().split('\n').pop()), ...(row === 'tcpLookupLate' ? { taken } : {}) };
  };
  try {
    for (const row of ROWS) {
      if (/^ws/.test(row) && !haveWs) { t.diagnostic(`${row}: not run, no deps/claude/node_modules/ws`); continue; }
      await t.test(row, async () => {
        const node = await run(process.execPath, [PROBE, row], row);
        assert.strictEqual(typeof node, 'object', `the oracle: ${node}`);
        const [cmd, argv] = engineSpawn(['run', LOADER, PROBE, row]);
        assert.deepStrictEqual(await run(cmd, argv, row), node);
      });
    }
  } finally { for (const c of conns) c.destroy(); await new Promise((r) => { mute.close(r); }); }
});
