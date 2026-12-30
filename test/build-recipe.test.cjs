'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const graph = require('../scripts/build-graph.cjs');

test('postject crosses the bundle → bootstrap edge as three required files', () => {
  const ctx = graph.defaultContext();
  const outputs = graph.stepById('bundle.clode-main').outputs(ctx);
  const inputs = graph.stepById('clode.blobulate').inputs(ctx);
  for (const name of ['package.json', 'dist/cli.js', 'dist/api.js']) {
    const file = path.join(ctx.repo, 'build', 'bundle', 'postject', name);
    assert.ok(outputs.includes(file), 'bundle must emit ' + file);
    assert.ok(inputs.includes(file), 'bootstrap must consume ' + file);
  }
});
