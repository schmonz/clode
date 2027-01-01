'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const graph = require('../scripts/build/build-graph.cjs');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const runner = require('../scripts/build/build-runner.cjs');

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
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : os.devNull,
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

const { shTest } = require('./lib/posix-host.cjs');

// Drive the real graph with tiny producers. Only the child processes are faked.
function repeatFixture(t) {
  const repo = scratch(t);
  const at = (...parts) => path.join(repo, ...parts);
  function put(rel, bytes = 'good') {
    const file = at(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
  }
  for (const rel of [...graph.bundleSources({ repo: path.resolve(__dirname, '..') }),
    'scripts/build/build-graph.cjs', 'scripts/build/build-runner.cjs', 'scripts/stage0.mjs',
    'scripts/build/bootstrap-engine.sh', 'scripts/build/build-tjs-boot.sh', 'scripts/build/bootstrap-engine.manifest.json',
    'scripts/build-scratch.cjs', 'scripts/canonical-name.cjs', 'scripts/lib/npm-cli.cjs',
    'scripts/engine-recipe.cjs', 'build.sh', '.tool-versions', 'UPSTREAM_PIN',
    'package.json', 'deps/claude/package.json', 'deps/claude/package-lock.json']) {
    put(rel, fs.readFileSync(path.resolve(__dirname, '..', rel)));
  }
  const env = { PATH: at('bin'), HOME: repo, SOURCE_DATE_EPOCH: '1', XPC_FLAGS: '0x0',
    CLODE_CACHE: scratch(t), CLODE_TJS_BUILD: at('cmake'),
    CLODE_TJS_OUT: at('out'), CLODE_TJS_VENDOR: at('vendor'), CLODE_DEPS: at('deps-store') };
  const context = { toolchain: at('tools'), out: at('builder') };
  const outputs = graph.bundleOutputPaths({ repo });
  const source = 'vendor/txiki.js/src';
  const compiled = 'out/' + (process.platform === 'win32' ? 'tjs.exe' : 'tjs');
  const calls = [];
  const cmakeRoots = [];
  const compiler = put('bin/cc', '#!/bin/sh\necho compiler-one\n');
  fs.chmodSync(compiler, 0o755);
  function build(opts = {}) {
    calls.length = 0;
    const result = runner.runGraph({ repo, context, env, traceLog: at('trace'), logFn() {}, reuse: true,
      execFileSyncFn(file, args, options) {
        if (args.includes('--source-only')) {
          calls.push('source');
          put('vendor/txiki.js/.git/HEAD', 'pinned');
          put(source + '/js/main.js');
          put(source + '/native.c');
        } else if (args.includes('--regen-only')) {
          calls.push('bytecode');
          put(source + '/bundles/c/main.c', 'intermediate');
        } else if (args.includes('--build-only')) {
          calls.push('compile');
          cmakeRoots.push(options.env.CLODE_TJS_BUILD);
          put(source + '/bundles/c/main.c');
          // Model CMake's first-configure defaults and a forced include.
          const cache = path.join(options.env.CLODE_TJS_BUILD, 'target/build/CMakeCache.txt');
          if (!fs.existsSync(cache)) put(path.relative(repo, cache), 'BUILD_WITH_MIMALLOC:BOOL=ON');
          put(path.relative(repo, path.join(path.dirname(cache), '_deps/clode-simde', 'a'.repeat(40), 'simde/simde-common.h')));
          const flags = options.env.CFLAGS || '';
          if (flags.startsWith('-include ')
              && fs.readFileSync(flags.slice(9), 'utf8').includes('#error')) throw new Error('invalid header');
          put(compiled, fs.readFileSync(cache, 'utf8').includes('=OFF') ? 'evil' : 'good');
        } else if (args.includes(graph.EMITTER_REL)) {
          calls.push('bundle');
          put('tools/esbuild');
          for (const out of outputs) put(path.relative(repo, out));
        } else if (args.includes('bootstrap')) {
          calls.push('bootstrap');
          put('deps-store/node_modules/a/index.js');
          put('builder');
        } else assert.fail(args);
      }, ...opts });
    assert.equal(result.ran.length, calls.length);
    return [...calls];
  }
  const cold = ['source', 'bytecode', 'compile', 'bundle', 'bootstrap'];
  assert.deepEqual(build(), cold);
  return { at, build, env, cold, put, source, compiled, compiler, cmakeRoots, repo };
}

shTest('validated repeat skips all five producers and follows the changed dependency only', (t) => {
  const { build, put, env } = repeatFixture(t);
  assert.deepEqual(build(), []);
  put('UPSTREAM_PIN', 'claude-code 1.0.0');
  assert.deepEqual(build(), ['bundle', 'bootstrap']);
  put('libexec/clode-main.cjs', 'edit');
  assert.deepEqual(build(), ['bundle', 'bootstrap']);
  put('tools/esbuild', 'altered');
  assert.deepEqual(build(), ['bundle', 'bootstrap']);
  put('scripts/stage0.mjs', 'edit');
  assert.deepEqual(build(), ['bootstrap']);
  put('deps-store/node_modules/a/index.js', 'edit');
  assert.deepEqual(build(), ['bootstrap']);
  assert.deepEqual(build(), []);
  delete env.SOURCE_DATE_EPOCH;
  assert.ok(build().includes('bootstrap'));
  assert.ok(build().includes('bootstrap'));
});

shTest('validated repeat checks mutable vendor, missing outputs and same-size corruption', (t) => {
  const { build, at, put, compiled, source } = repeatFixture(t);
  put('builder', 'evil');
  assert.deepEqual(build(), ['bootstrap']);
  fs.unlinkSync(at('build/bundle/postject/dist/api.js'));
  assert.deepEqual(build(), ['bundle', 'bootstrap']);
  put('vendor/txiki.js/.git/HEAD', 'other');
  assert.ok(build().includes('source'));
  fs.unlinkSync(at(compiled));
  assert.ok(build().includes('compile'));
  for (const rel of [source + '/native.c', source + '/bundles/c/main.c', compiled]) {
    const before = fs.statSync(at(rel));
    put(rel, 'evil');
    fs.utimesSync(at(rel), before.atime, before.mtime);
    const calls = build();
    assert.ok(calls.includes('compile') && calls.includes('bootstrap'));
    assert.equal(fs.readFileSync(at(rel), 'utf8'), 'good');
    assert.deepEqual(build(), []);
  }
});

shTest('validated repeat checks target, flags, tool bytes, pin and epoch', (t) => {
  const { build, put, env, compiler, cmakeRoots } = repeatFixture(t);
  const target = graph.defaultContext().target === 'linux-x64' ? 'macos-arm64' : 'linux-x64';
  assert.ok(build({ target }).includes('compile'));
  env.CFLAGS = '-DTEST';
  assert.ok(build({ target }).includes('compile'));
  assert.notEqual(cmakeRoots.at(-2), cmakeRoots.at(-1));
  fs.appendFileSync(compiler, '# changed\n');
  assert.ok(build({ target }).includes('compile'));
  assert.notEqual(cmakeRoots.at(-2), cmakeRoots.at(-1));
  put('engine/PINS.md', 'new pin');
  assert.ok(build({ target }).includes('compile'));
  env.SOURCE_DATE_EPOCH = '2';
  assert.ok(build({ target }).includes('bootstrap'));
  assert.deepEqual(build({ target }), []);
  env.CLODE_TJS_CROSS_FILE = put('cross.cmake', 'first');
  assert.ok(build({ target }).includes('compile'));
  put('cross.cmake', 'other');
  assert.ok(build({ target }).includes('compile'));
});

shTest('validated repeat ignores legacy bundles and validates the declared pair by bytes', (t) => {
  const { build, put, at } = repeatFixture(t);
  const bundle = at('build/bundle/clode-main.bundle.cjs');
  fs.utimesSync(bundle, 0, 0);
  put('build/alternate/clode-main.bundle.cjs', 'old version');
  assert.deepEqual(build(), []);
  fs.writeFileSync(bundle, 'evil');
  assert.deepEqual(build(), ['bundle', 'bootstrap']);
});

shTest('validated repeat rejects torn receipts and never certifies a failed run', (t) => {
  const { build, put, cold, env, repo } = repeatFixture(t);
  fs.writeFileSync(runner.receiptPath(repo, env), '{');
  assert.deepEqual(build(), cold);
  put('VERSION', 'changed');
  assert.throws(() => build({ execFileSyncFn() { throw new Error('failed producer'); } }), /failed producer/);
  assert.deepEqual(build(), ['bundle', 'bootstrap']);
  assert.deepEqual(build(), []);
});

shTest('engine miss after a persistent CMake edit configures from clean defaults', (t) => {
  const { build, at, cmakeRoots, compiled } = repeatFixture(t);
  const clean = fs.readFileSync(at(compiled));
  const cache = path.join(cmakeRoots[0], 'target/build/CMakeCache.txt');
  fs.writeFileSync(cache, 'BUILD_WITH_MIMALLOC:BOOL=OFF');
  assert.ok(build().includes('compile'));
  assert.deepEqual(fs.readFileSync(at(compiled)), clean);
  assert.notEqual(cmakeRoots[1], cmakeRoots[0]);
  assert.equal(fs.readFileSync(cache, 'utf8'), 'BUILD_WITH_MIMALLOC:BOOL=OFF');
  assert.deepEqual(build(), []);
});

shTest('unchanged compiler flags cannot hide changed external header bytes', (t) => {
  const { build, put, env } = repeatFixture(t);
  env.CLODE_TJS_FILE_PREFIX_MAP = '0';
  env.CFLAGS = '-include ' + put('external.h', '#define OK');
  assert.ok(build().includes('compile'));
  put('external.h', '#error changed');
  assert.throws(() => build(), /invalid header/);
});

shTest('the receipt follows the verified SIMDe headers consumed by CMake', (t) => {
  const { build, cmakeRoots } = repeatFixture(t);
  assert.deepEqual(build(), []);
  fs.writeFileSync(path.join(cmakeRoots[0], 'target/build/_deps/clode-simde', 'a'.repeat(40), 'simde/simde-common.h'), 'changed');
  assert.ok(build().includes('compile'));
});

shTest('untrusted CMake names and unreadable configured tools force private reconfiguration', (t) => {
  const { build, at, env, cmakeRoots } = repeatFixture(t);
  const stamp = runner.receiptPath(at(), env);
  const data = JSON.parse(fs.readFileSync(stamp));
  fs.writeFileSync(stamp, JSON.stringify({ ...data, cmakeName: '../foreign' }));
  assert.ok(build().includes('compile'));
  assert.equal(path.dirname(cmakeRoots[1]), env.CLODE_TJS_BUILD);
  assert.notEqual(cmakeRoots[1], cmakeRoots[0]);
  const cache = path.join(cmakeRoots[1], 'target/build/CMakeCache.txt');
  fs.appendFileSync(cache, '\nCMAKE_COMMAND:INTERNAL=' + at('gone'));
  assert.ok(build().includes('compile'));
  assert.equal(path.dirname(cmakeRoots[2]), env.CLODE_TJS_BUILD);
  assert.notEqual(cmakeRoots[2], cmakeRoots[1]);
  assert.deepEqual(build(), []);
});

shTest('graph receipts and default CMake roots are private and follow the selected cache', (t) => {
  const { build, env, repo, cmakeRoots, cold } = repeatFixture(t);
  delete env.CLODE_TJS_BUILD;
  assert.deepEqual(build(), cold);
  const stamp = runner.receiptPath(repo, env);
  assert.ok(stamp.startsWith(env.CLODE_CACHE + path.sep));
  assert.notEqual(stamp, runner.receiptPath(repo + '2', env));
  assert.ok(cmakeRoots.at(-1).startsWith(env.CLODE_CACHE + path.sep));
  assert.equal(fs.statSync(stamp).mode & 0o077, 0);
  assert.ok(!fs.readFileSync(stamp, 'utf8').includes(repo));
  assert.deepEqual(build(), []);
  env.CLODE_CACHE = scratch(t);
  assert.deepEqual(build(), cold);
  assert.ok(fs.existsSync(stamp));
});
