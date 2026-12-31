'use strict';
// pinned-node-store.cjs: the pinned Node a naude embeds, as a PRECONDITION of the naude the suite builds.
//
// WHY. `clode build naude` downloads that Node itself when its store lacks it, and test/run.mjs gives every run a fresh
// store. So a suite declared offline fetched from nodejs.org, and when nodejs.org did not answer, the build failed with an
// engine and a provider on hand: a product failure by built-binary.cjs's rule, in every file that asks for the naude, over
// nothing the product did. Here the Node is found, or fetched, before any build; without it the naude tests SKIP, saying
// which command fetches it.
//
// THE SKIP IS NOT ACCEPTED IN CI. suite.yml fetches that Node in its own step, and a job whose tests skip for want of it is
// a finding of gates-ran-in-ci (test/ci-gates.cjs checkRan reads PINNED_NODE_ABSENT).
//
// The stores, in order: CLODE_NODES; CLODE_TEST_NODES, the operator's own, which suite-home.cjs notes before it moves
// HOME (read only: a Node that is there is never fetched again); this env's.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nodeStore } = require('../../libexec/clode-paths.cjs');
const { nodeBinPath, PINNED_VERSION } = require('../../libexec/clode-node.cjs');

const ENTRY = path.join(__dirname, '../..', 'scripts', 'stage0.mjs');
const PINNED_NODE_ABSENT = /^the pinned Node a naude embeds is not here/;
const absent = (why) => ({ skip: `the pinned Node a naude embeds is not here (${PINNED_VERSION}, ${process.platform}-${process.arch}): ${why}; `
  + 'fetch it with `clode fetch node` (node scripts/stage0.mjs fetch node)' });

// -> { nodes: <the store that holds it> } | { skip }
function pinnedNode(env = process.env, run = spawnSync) {
  const has = (nodes) => fs.existsSync(nodeBinPath({ ...env, CLODE_NODES: nodes }));
  const stores = [env.CLODE_NODES, env.CLODE_TEST_NODES, nodeStore(env)].filter(Boolean);
  const nodes = stores.find(has);
  if (nodes) return { nodes };
  if (env.CLODE_OFFLINE === '1') return absent(`none in ${[...new Set(stores)].join(', ')}, and CLODE_OFFLINE=1`);
  const into = nodeStore(env);
  const r = run(process.execPath, [ENTRY, 'fetch', 'node'], { encoding: 'utf8', timeout: 300000, env: { ...env, CLODE_NODES: into } });
  if (has(into)) return { nodes: into };
  return absent(`fetching it failed: ${String(r.error ? r.error.message : r.stderr || `status ${r.status}`).trim().slice(-300)}`);
}

module.exports = { pinnedNode, PINNED_NODE_ABSENT };
