'use strict';
// Compare each arrival with host node, including HEAD where the response has no body.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { engineSpawn, skipUnlessTjs, LOADER } = require('../lib/node-shim-helper.cjs');

const probe = require.resolve('../fixtures/fetch-redirect.cjs');
test('fetch redirects keep credentials on their origin and handle methods, bodies and statuses as node does', async (t) => {
  if (skipUnlessTjs(t)) return;
  let arrivals;
  async function origin() {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        const fields = ['authorization', 'cookie', 'proxy-authorization', 'x-mine', 'content-type', 'content-language'];
        arrivals.push([req.headers.host, url.pathname, req.method, body, ...fields.map(k => req.headers[k])]);
        if (url.searchParams.has('to')) res.setHeader('Location', url.searchParams.get('to'));
        res.statusCode = Number(url.pathname.slice(1)) || 200;
        res.end('answer');
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.close(); server.closeAllConnections(); });
    return 'http://127.0.0.1:' + server.address().port;
  }
  const env = { ...process.env, REDIRECT_ORIGINS: JSON.stringify([await origin(), await origin()]) };
  async function run(cmd, args) {
    arrivals = [];
    const r = await spawnCollect(cmd, args, { env }, { timeoutMs: 60000 });
    assert.equal(r.status, 0, r.stderr);
    return { answers: JSON.parse(r.stdout), arrivals };
  }
  const node = await run(process.execPath, [probe]);
  assert.equal(node.arrivals.length, 112);
  assert.deepEqual(await run(...engineSpawn(['run', LOADER, probe])), node);
});
