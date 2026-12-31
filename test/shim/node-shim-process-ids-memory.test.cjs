'use strict';
// process.getuid/geteuid/getgid/getegid and process.memoryUsage().rss, availableMemory() and constrainedMemory() under
// quaude, judged against host node in the same environment. Each is node's own call through the engine
// (txiki-process-globals.patch: getuid(2) and siblings; libuv's uv_resident_set_memory, uv_get_available_memory,
// uv_get_constrained_memory). Before it, getuid came from `id -u`, the other three ids did not exist, rss was a fixed
// 0 and constrainedMemory a fixed 0 (latent-capabilities audit 2026-11-27, Rank 5).
//
// The ids and constrainedMemory are facts about the process and its limits, so they must be EQUAL to node's. rss and
// availableMemory move from one moment to the next, and quaude's process is not node's: rss must be a real process's
// (more than 1 MiB, less than the machine), availableMemory a real figure no larger than the machine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runLoader, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');

const PROG = `
const has = (f) => typeof process[f] === 'function';
const out = { ids: {}, constrained: process.constrainedMemory(), rss: process.memoryUsage().rss,
  rssFast: process.memoryUsage.rss(), available: has('availableMemory') ? process.availableMemory() : 'absent',
  total: require('os').totalmem() };
for (const f of ['getuid', 'geteuid', 'getgid', 'getegid']) out.ids[f] = has(f) ? process[f]() : 'absent';
console.log(JSON.stringify(out));
`;

function both(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-ids-mem-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'p.cjs');
  fs.writeFileSync(f, PROG);
  const n = spawnSync(process.execPath, [f], { encoding: 'utf8' });
  assert.strictEqual(n.status, 0, n.stderr);
  const q = runLoader(f);
  assert.strictEqual(q.status, 0, q.stderr);
  const last = (s) => JSON.parse(String(s).trim().split('\n').pop());
  return { node: last(n.stdout), quaude: last(q.stdout) };
}

test('the four process ids are node\'s, and present exactly where node has them', (t) => {
  if (skipUnlessTjs(t)) return;
  const { node, quaude } = both(t);
  assert.deepStrictEqual(quaude.ids, node.ids);
});

test('constrainedMemory is node\'s; rss and availableMemory are real figures', (t) => {
  if (skipUnlessTjs(t)) return;
  const { node, quaude } = both(t);
  assert.strictEqual(quaude.constrained, node.constrained);
  for (const k of ['rss', 'rssFast']) {
    assert.ok(quaude[k] > 1024 * 1024 && quaude[k] < quaude.total, `${k} ${quaude[k]} is not a running process's (total ${quaude.total})`);
  }
  assert.strictEqual(typeof node.available, 'number', 'host node has process.availableMemory');
  assert.ok(quaude.available > 0 && quaude.available <= quaude.total, `availableMemory ${quaude.available} (total ${quaude.total})`);
});
