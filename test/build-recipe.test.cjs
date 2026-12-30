'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const graph = require('../scripts/build-graph.cjs');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const runner = require('../scripts/build-runner.cjs');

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

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder time '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// Stop at the stage0 boundary and inspect the environment the real graph passes it.
function assembly(repo, env, flags = [], options = {}) {
  let epoch;
  runner.runGraph({
    only: graph.ROOT_ID, needs: 'assume', repo, env,
    ...runner.parseArgs(flags), ...options,
    traceLog: path.join(repo, 'trace.jsonl'),
    logFn() {}, existsFn: () => true,
    execFileSyncFn(file, args, opts) {
      if (args.includes('bootstrap')) epoch = opts.env.SOURCE_DATE_EPOCH;
    },
  });
  return epoch;
}

test('builder uses the source commit in clean clones regardless of mtime or ambient Git directory', (t) => {
  const root = scratch(t);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  delete env.SOURCE_DATE_EPOCH;
  const git = (...args) => execFileSync('git', args, {
    cwd: root, stdio: 'pipe',
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull,
      GIT_AUTHOR_DATE: '1600000000 +0000', GIT_COMMITTER_DATE: '1700000000 +0000' },
  });
  git('init', '.');
  fs.writeFileSync(path.join(root, 'source'), 'fixture');
  git('add', 'source');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'source');
  for (const dir of ['a', 'b']) {
    git('clone', '--no-local', '.', dir);
    const clone = path.join(root, dir);
    fs.utimesSync(path.join(clone, 'source'), 0, dir === 'a' ? 1 : 2);
    const foreign = { ...env, GIT_DIR: path.join(root, 'nonexistent') };
    assert.equal(assembly(clone, foreign), '1700000000');
    assert.equal(assembly(clone, { ...foreign, SOURCE_DATE_EPOCH: '' }), '1700000000');
    assert.equal(assembly(clone, { ...foreign, SOURCE_DATE_EPOCH: '0' }), '0');
    assert.equal(foreign.SOURCE_DATE_EPOCH, undefined);
  }
  // Nested export must never inherit its parent's repository.
  const exported = path.join(root, 'export');
  fs.mkdirSync(exported);
  assert.equal(assembly(exported, env), undefined);
  assert.throws(() => assembly(exported, env, ['--reproducible']), /SOURCE_DATE_EPOCH/);
});

test('malformed and out-of-range builder epochs fail before bootstrap', (t) => {
  const repo = scratch(t);
  for (const value of ['-1', ' ', '123.5', '99999999999999999']) {
    assert.throws(() => assembly(repo, { SOURCE_DATE_EPOCH: value }), /SOURCE_DATE_EPOCH/);
  }
});

test('Git-free reproducible assembly rejects missing and empty epochs and accepts zero', (t) => {
  const repo = scratch(t);
  const flags = ['--reproducible'];
  for (const env of [{}, { SOURCE_DATE_EPOCH: '' }]) {
    assert.throws(() => assembly(repo, env, flags), /SOURCE_DATE_EPOCH/);
  }
  assert.equal(assembly(repo, { SOURCE_DATE_EPOCH: '0' }, flags), '0');
  assert.doesNotThrow(() => assembly(repo, {}, [...flags, '--plan']));
  assert.doesNotThrow(() => assembly(repo, {}, flags, { only: 'engine.bytecode' }));
});
