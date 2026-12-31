'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// Bun.listen and Bun.serve answer as native Bun's do, under naude (bun-shim over node's net/http) and under quaude
// (bun-shim over node-shim's, over the engine's TCPServerSocket). Every 2.1.337 caller reads the server's port the
// moment the call returns: $.tool.register's loopback MCP server (a plugin's tools), the model gateway, the sandbox
// agent-proxy and a loopback WebSocket check. Until 2026-12-07 both were TODO stubs that threw, so a plugin's
// registered tools never served under quaude.
//
// NATIVE is the probe's output under native Bun through the 2.1.337 provider binary (the preload oracle:
// BSP_NATIVE=1 BUN_OPTIONS="--preload test/fixtures/bun-server-probe.cjs" claude --version), copied verbatim.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');
const helper = require('../lib/node-shim-helper.cjs');

const PROBE = path.join(__dirname, '..', 'fixtures', 'bun-server-probe.cjs');
const NATIVE = [
  ['listenPort', ['number', true, '127.0.0.1']],
  ['listenClient', 'pong'],
  ['listenHandlers', { open: [1, 'T'], data: [true, 'ping'], writeRet: 4, close: [-1, 'undefined'] }],
  ['listenReuse', 'ok'],
  ['listenDup', ['EADDRINUSE', 'Failed to listen at 127.0.0.1', 'listen', 'number']],
  ['servePort', ['number', true, '127.0.0.1', 'http://127.0.0.1:PORT/']],
  ['serveResponse', [201, 'b', 'application/json', '8', '{"ok":1}']],
  ['serveSecond', [201, '{"ok":1}']],
  ['serveRequests', [
    { url: 'http://127.0.0.1:PORT/plug%20in?v=1', method: 'POST', auth: 'Bearer x', ip: ['127.0.0.1', 'IPv4', 'number'], pending: 1, body: 'hello' },
    { url: 'http://127.0.0.1:PORT/', method: 'GET', auth: null, ip: ['127.0.0.1', 'IPv4', 'number'], pending: 1, body: '' }]],
  ['serveStop', '[object Promise]'],
  ['serveErrorHandler', [500, 'handled boom']],
  ['serveNoErrorHandler', 500],
];

function rows(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').trim().split('\n').pop();
  assert.ok(line && line.startsWith('['), `the probe printed no rows (status ${r.status}): ${r.stdout}${r.stderr}`);
  return JSON.parse(line);
}

test('Bun.listen and Bun.serve under node (naude) answer every row as native Bun does', () => {
  assert.deepStrictEqual(rows(process.execPath, [PROBE]), NATIVE);
});

test('Bun.listen and Bun.serve under tjs + node-shim (quaude) answer every row as native Bun does', (t) => {
  if (helper.skipUnlessTjs(t)) return;
  const [cmd, argv] = helper.engineSpawn(['run', helper.LOADER, PROBE]);
  assert.deepStrictEqual(rows(cmd, argv), NATIVE);
});

// What the shim does not serve it refuses by name, synchronously, before binding anything: a gateway configured with
// TLS fails loudly instead of serving plain HTTP. A host NAME is refused because its port could not be answered at once.
const REFUSE = `
const B = require(${JSON.stringify(path.join(__dirname, '../..', 'libexec', 'bun-shim.cjs'))});
const out = [];
for (const [k, f] of [
  ['serveTls', () => B.serve({ hostname: '127.0.0.1', port: 0, tls: { cert: 'x', key: 'y' }, fetch() {} })],
  ['serveUnix', () => B.serve({ unix: '/tmp/x.sock', fetch() {} })],
  ['serveWebsocket', () => B.serve({ hostname: '127.0.0.1', port: 0, websocket: {}, fetch() {} })],
  ['serveHostName', () => B.serve({ hostname: 'example.invalid', port: 0, fetch() {} })],
  ['listenTls', () => B.listen({ hostname: '127.0.0.1', port: 0, tls: {}, socket: {} })],
  ['listenUnix', () => B.listen({ unix: '/tmp/x.sock', socket: {} })],
]) { try { f(); out.push([k, 'served']); } catch (e) { out.push([k, e.code, e.message]); } }
console.log(JSON.stringify(out));
`;
const REFUSED = [
  ['serveTls', 'ERR_CLODE_UNSUPPORTED', 'quaude does not support Bun.serve with tls yet'],
  ['serveUnix', 'ERR_CLODE_UNSUPPORTED', 'quaude does not support Bun.serve on a unix socket yet'],
  ['serveWebsocket', 'ERR_CLODE_UNSUPPORTED', 'quaude does not support Bun.serve with websocket yet'],
  ['serveHostName', 'ERR_CLODE_UNSUPPORTED', 'quaude does not support a server on a host name yet (example.invalid): use an IP address'],
  ['listenTls', 'ERR_CLODE_UNSUPPORTED', 'quaude does not support Bun.listen with tls yet'],
  ['listenUnix', 'ERR_CLODE_UNSUPPORTED', 'quaude does not support Bun.listen on a unix socket yet'],
];

function scriptRows(t, engine, src) {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-serve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'probe.cjs');
  fs.writeFileSync(f, src);
  const [cmd, argv] = engine ? helper.engineSpawn(['run', helper.LOADER, f]) : [process.execPath, [f]];
  return rows(cmd, argv);
}

test('what the shim does not serve, Bun.serve and Bun.listen refuse by name (naude)', (t) => {
  assert.deepStrictEqual(scriptRows(t, false, REFUSE), REFUSED);
});

test('what the shim does not serve, Bun.serve and Bun.listen refuse by name (quaude)', (t) => {
  if (helper.skipUnlessTjs(t)) return;
  assert.deepStrictEqual(scriptRows(t, true, REFUSE), REFUSED);
});

// unref() lets the process exit with the server still open ($.tool.register unrefs its MCP server, the agent-proxy its
// held port); a server not unref'd holds the process, which the CONTROL shows by timing out.
function exitsWithin(t, engine, unref, ms) {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-serve-unref-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'hold.cjs');
  fs.writeFileSync(f, `const B = require(${JSON.stringify(path.join(__dirname, '../..', 'libexec', 'bun-shim.cjs'))});
const s = B.serve({ hostname: '127.0.0.1', port: 0, fetch() { return new Response('x'); } });
const l = B.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
${unref ? 's.unref(); l.unref();' : ''}
console.log('BOUND', typeof s.port, typeof l.port);
`);
  return new Promise((resolve) => {
    const [cmd, argv] = engine ? helper.engineSpawn(['run', helper.LOADER, f]) : [process.execPath, [f]];
    execFile(cmd, argv, { timeout: ms }, (err, stdout, stderr) => {
      // Both servers bound first, or the row proves nothing about holding the process.
      assert.match(String(stdout), /BOUND number number/, `the servers never bound: ${stdout}${stderr}`);
      resolve(!err || !err.killed);
    });
  });
}

test('unref() lets the process exit with Bun.serve and Bun.listen open; without it they hold it (CONTROL) (naude)', async (t) => {
  assert.strictEqual(await exitsWithin(t, false, true, 10000), true, 'unref\'d servers held the process');
  assert.strictEqual(await exitsWithin(t, false, false, 1500), false, 'CONTROL: a ref\'d server let the process exit');
});

test('unref() lets the process exit with Bun.serve and Bun.listen open; without it they hold it (CONTROL) (quaude)', async (t) => {
  if (helper.skipUnlessTjs(t)) return;
  assert.strictEqual(await exitsWithin(t, true, true, 15000), true, 'unref\'d servers held the process');
  assert.strictEqual(await exitsWithin(t, true, false, 3000), false, 'CONTROL: a ref\'d server let the process exit');
});
