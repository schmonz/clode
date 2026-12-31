'use strict';
// THE ACCEPTANCE: a genuinely COLD vendor checkout completes `--source-only` with no npm
// and no node anywhere on PATH, and produces BYTE-IDENTICAL bundles to a warm one, whose
// packages npm itself installed at the versions the checkout's lockfile pins.
//
// WHY THIS FILE AND NOT A ROW IN build-tjs-no-node.test.cjs. Every row there copies a WARM
// checkout — node_modules present, esbuild inside it — so `existsSync` short-circuits and
// the provisioning path is never entered. That file's cold row deletes node_modules, but
// its claim is that the run REFUSES by name. This one's claim is the opposite: that the
// same cold tree now SUCCEEDS, which is a different assertion needing a different setup
// (a network, and an opt-in to reach it).
//
// TWO HALVES, AND THE SECOND IS THE ONE THAT MATTERS.
//   1. cold succeeds. Necessary, and by itself worth very little: this repo has had
//      --version, --help and a bare exit 0 each certify a broken build, and
//      build-tjs.cjs's own continuation catch records that under tjs a swallowed rejection
//      LOOKS like success. So `source tree ready:` is asserted, and so is the provisioner's
//      own line, so a run that silently found a warm tree cannot pass as a cold one.
//   2. cold == warm, byte for byte, over every file under src/bundles/js/**. Provisioning
//      that produces DIFFERENT bundles is not a win, it is a silent correctness bug: those
//      bundles become the bytecode arrays the engine ships. A different esbuild minifies
//      differently, which is the whole reason the pin is load-bearing and the reason
//      ensureEsbuild refuses an esbuild found on PATH. This half is what proves the
//      provisioned bundler and dep tree are the SAME inputs npm would have installed.
//
// THE WARM TREE IS MADE HERE, not taken as found. Since txiki locks with pnpm (v26.11.0),
// an `npm install` in the checkout sees no lockfile and resolves the transitive packages
// afresh: a dev box's node_modules held sourcemap-codec 1.6.0 where the lockfile pins 1.5.5
// (2026-12-27), and a comparison with that would blame the half that is right. So npm is
// asked for the exact versions the script's own --plan names, by the very code that does it
// for the Windows engines (scripts/build/provision-bundle-inputs.cjs provisionWithNpm). It is a second
// installer, with its own download, digest check and unpacking, and its versions are the
// lockfile's. So this row also says that the two routes give the same bundles.
//
// ONLINE, and therefore opt-in: CLODE_BUNDLE_INPUTS_ONLINE=1, which suite.yml sets on its
// Ubuntu row (the one with a vendor checkout). It outranks the suite's CLODE_OFFLINE=1
// (test/run.mjs), which the runs below never see: their environment is built up here.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { npmCliPath } = require('../../../scripts/lib/npm-cli.cjs');
const { spawnSync } = require('node:child_process');
const { engineSpawn, LOADER, REPO, tjsPath } = require('../../lib/node-shim-helper.cjs');
const { copyCheckout, nodeFreePreflight, sha256OfSync } = require('../../lib/engine-build-harness.cjs');
const { requiredPackages } = require('../../../scripts/build/bundle-inputs-gate.cjs');
const { provisionWithNpm } = require('../../../scripts/build/provision-bundle-inputs.cjs');

function why() {
  if (process.env.CLODE_BUNDLE_INPUTS_ONLINE !== '1') {
    return 'opt-in: set CLODE_BUNDLE_INPUTS_ONLINE=1 (fetches ~6MB of pinned npm tarballs '
      + 'and runs two real source phases, ~30s) — this is the gate that answers "can a cold '
      + 'checkout build the bundles with no npm?"';
  }
  return null;
}

// Every file under src/bundles/js/**, path -> sha256. The esbuild INPUT manifest
// (.clode-inputs.json) is included on purpose: it records one sha256 per file esbuild
// actually read, so if the two runs disagreed about which sources went in, that file
// differs even where the minified output happened not to.
function bundleDigests(checkout) {
  const root = path.join(checkout, 'src/bundles/js');
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(next);
      else out[next] = sha256OfSync(path.join(root, next));
    }
  };
  walk('');
  return out;
}

test('a COLD checkout builds the same bundles as a warm one, with no npm and no node', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-tjs-cold-provision-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  const pre = nodeFreePreflight(t, path.join(dir, 'nodefree-bin'));
  if (!pre) return;

  // TWO SEPARATE VENDOR PARENTS, because CLODE_TJS_VENDOR names the PARENT of txiki.js and
  // build-tjs.cjs always builds `<vendor>/txiki.js`. One dir per run keeps the two trees
  // from being the same tree, which is the only way the comparison below means anything.
  const mk = (name, cold) => {
    const parent = path.join(dir, name);
    fs.mkdirSync(parent, { recursive: true });
    const checkout = path.join(parent, 'txiki.js');
    copyCheckout(pre.srcCheckout, checkout);
    // COLD IS COLD: the whole tree, not the esbuild packages alone. node_modules is not in
    // git, so this is exactly what
    // a cache MISS leaves behind, and it is what defeats the existsSync short-circuit
    // every warm row inherits.
    if (cold) fs.rmSync(path.join(checkout, 'node_modules'), { recursive: true, force: true });
    return { parent, checkout };
  };

  const sourceOnly = (parent, extra = {}) => {
    const [cmd, argv] = engineSpawn(['run', LOADER,
      path.join(REPO, 'scripts/build-tjs.cjs'), '--source-only']);
    return spawnSync(cmd, argv, {
      cwd: REPO,
      // Built up, never inherited: an ambient CLODE_TJS_TARGET=cosmo would steer this
      // somewhere else entirely and the assertions would describe a different code path.
      env: {
        PATH: pre.bare,
        HOME: process.env.HOME,
        CLODE_TJS_VENDOR: parent,
        CLODE_TJS_BUILD: path.join(parent, 'build'),
        CLODE_CACHE: path.join(dir, 'cache'),   // shared: the fetch happens once
        CLODE_DEPS: path.join(parent, 'deps'),
        ...extra,
      },
      encoding: 'utf8',
      timeout: 900000,
    });
  };

  const warm = mk('warm', false);
  const cold = mk('cold', true);
  assert.ok(!fs.existsSync(path.join(cold.checkout, 'node_modules')),
    'the cold tree still has a node_modules — this row would then prove nothing');

  // What the lockfile pins, as the script reads it, and npm's own install of exactly that.
  const plan = () => {
    const names = [...requiredPackages(warm.checkout).needed.keys()];
    const r = spawnSync('/bin/sh', [path.join(REPO, 'scripts/build/provision-bundle-inputs.sh'), '--plan', warm.checkout, ...names],
      { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    return r.stdout.trim().split('\n').map((l) => l.split(' ').slice(1, 3));
  };
  // a warm copy may hold packages at any version; npm's route has to put them right
  provisionWithNpm({
    dir: warm.checkout, env: { ...process.env, CLODE_ESBUILD: '', CLODE_OFFLINE: '' }, sh: '/bin/sh',
    npm: (args, { cwd }) => {
      const r = spawnSync(process.execPath, [npmCliPath(), ...args], { cwd, encoding: 'utf8', timeout: 600000,
        env: { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}` } });   // its postinstalls run `node`
      if (r.status !== 0) throw Object.assign(new Error(`npm: ${r.error || r.signal || `exit ${r.status}`}`), { stderr: r.stderr });
    },
  });
  const pinned = plan();
  const installed = pinned.map(([n]) => [n, JSON.parse(fs.readFileSync(
    path.join(warm.checkout, 'node_modules', n, 'package.json'), 'utf8')).version]);
  assert.deepStrictEqual(installed, pinned, 'npm did not leave the lockfile\'s versions, so the warm tree is no reference');

  const wr = sourceOnly(warm.parent);
  assert.strictEqual(wr.status, 0, `the WARM baseline failed:\n${wr.stdout}\n${wr.stderr}`);
  assert.match(wr.stdout, /source tree ready:/, `warm baseline never finished:\n${wr.stdout}`);
  // The warm path must NOT provision: a warm checkout satisfies both inputs already, and a
  // fetch there would mean the network is on the normal dev/CI path. Silence is the claim.
  assert.doesNotMatch(`${wr.stdout}${wr.stderr}`, /bundle inputs: provisioning/,
    `a warm checkout must never reach the network:\n${wr.stdout}\n${wr.stderr}`);

  const cr = sourceOnly(cold.parent);
  const coldOut = `${cr.stdout}${cr.stderr}`;
  assert.strictEqual(cr.status, 0, `the COLD checkout did not complete --source-only:\n${coldOut}`);
  assert.match(cr.stdout, /source tree ready:/,
    'exit 0 without the source-phase marker is exactly what a swallowed rejection looks '
    + `like under tjs:\n${coldOut}`);
  // It really took the cold path. Without this, a copyCheckout that quietly preserved
  // node_modules would make this row pass while testing the warm path twice.
  assert.match(coldOut, /bundle inputs: provisioning/,
    `the cold run never entered the provisioning path:\n${coldOut}`);
  assert.match(coldOut, /web-streams-polyfill/,
    `the cold run must name what it provisioned, package by package:\n${coldOut}`);
  assert.doesNotMatch(coldOut, /spawnSync npm ENOENT/, `npm must never be reached:\n${coldOut}`);
  // The gate is unchanged and still runs; it simply has nothing left to refuse.
  assert.doesNotMatch(coldOut, /cannot build the txiki JS bundles/,
    `provisioning ran and the gate still refused:\n${coldOut}`);
  // The bundler it used is the provisioned native binary, not a node wrapper: there is no
  // node to run a wrapper with, so this is load-bearing rather than cosmetic.
  const esb = path.join(cold.checkout, 'node_modules/.bin/esbuild');
  assert.ok(fs.existsSync(esb), `no provisioned bundler at ${esb}`);
  const ver = spawnSync(esb, ['--version'], { encoding: 'utf8', env: { PATH: pre.bare, HOME: process.env.HOME } });
  assert.strictEqual(ver.stdout.trim(), '0.28.1',
    `the provisioned bundler is not the pin:\n${ver.stdout}${ver.stderr}`);

  // ---- THE HALF THAT MATTERS ------------------------------------------------
  const warmD = bundleDigests(warm.checkout);
  const coldD = bundleDigests(cold.checkout);
  // 17 today: the four JS_BUNDLES, twelve src/js/stdlib/*.js, and the esbuild input
  // manifest. A floor rather than an equality, so adding a stdlib module is not a test
  // change — but a floor at all, because an empty or half-written src/bundles/js would
  // otherwise let deepStrictEqual([], []) declare two broken runs identical.
  assert.ok(Object.keys(warmD).length >= 16,
    `only ${Object.keys(warmD).length} bundle files — the baseline itself looks wrong`);
  assert.deepStrictEqual(Object.keys(coldD).sort(), Object.keys(warmD).sort(),
    'the cold run produced a different SET of bundles than the warm run');
  const differing = Object.keys(warmD).filter((k) => warmD[k] !== coldD[k]);
  assert.deepStrictEqual(differing, [],
    'provisioned inputs produced DIFFERENT bundles than npm-installed ones. These bytes '
    + 'become the bytecode arrays the engine ships, so this is a silent correctness bug, '
    + `not a cosmetic diff:\n${differing.map((k) => `  ${k}: warm ${warmD[k]} cold ${coldD[k]}`).join('\n')}`);
});

// Exercise the real compile entry, offline, with a tiny archive and a CMake
// project that stops as soon as it sees the include tree. No vendor or Git.
test('SIMDe is verified before configure, even when seeded offline', (t) => {
  if (process.platform === 'win32') return t.skip('WAMR omits SIMDe on Windows');
  if (spawnSync('cmake', ['--version']).status !== 0) return t.skip('needs cmake to exercise FetchContent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simde build '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = 'simde-' + 'a'.repeat(40);
  const checkout = path.join(dir, 'txiki.js');
  const cache = path.join(dir, 'cache');
  const archive = path.join(cache, 'simde', root + '.tar.gz');
  for (const name of ['libexec', 'scripts', 'engine/patch-order.cjs'])
    fs.cpSync(path.join(REPO, name), path.join(dir, name), { recursive: true });
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.mkdirSync(path.join(dir, root, 'simde'), { recursive: true });
  fs.writeFileSync(path.join(dir, root, 'simde/simde-common.h'), 'verified');
  const tar = spawnSync('cmake', ['-E', 'tar', 'czf', archive, root], { cwd: dir });
  assert.strictEqual(tar.status, 0, String(tar.stderr));
  fs.writeFileSync(path.join(dir, 'engine/PINS.md'),
    `simde v0.8.2 ${root.slice(6)} 2026-12-30 ${sha256OfSync(archive)}\n`);
  fs.mkdirSync(path.join(checkout, 'src/js/stdlib'), { recursive: true });
  fs.mkdirSync(path.join(checkout, 'src/bundles/js/core'), { recursive: true });
  const project = path.join(checkout, 'CMakeLists.txt');
  fs.writeFileSync(project, [
    'cmake_minimum_required(VERSION 3.10)', 'project(offline NONE)',
    'if(BUILD_WITH_WASM STREQUAL "OFF")', '  message(FATAL_ERROR "lean build")', 'endif()',
    'include(FetchContent)', 'FetchContent_Declare(simde SOURCE_DIR "${CMAKE_SOURCE_DIR}/missing")',
    'FetchContent_MakeAvailable(simde)', 'file(READ "${simde_SOURCE_DIR}/simde/simde-common.h" actual)',
    'message(FATAL_ERROR "header=${actual}")', '',
  ].join('\n'));
  const manifest = {};
  for (const name of ['core', 'polyfills', 'run-main', 'run-repl']) {
    const file = `src/bundles/js/core/${name}.js`;
    fs.writeFileSync(path.join(checkout, file), '//');
    manifest[file] = { 'CMakeLists.txt': sha256OfSync(project) };
  }
  fs.writeFileSync(path.join(checkout, 'src/bundles/js/.clode-inputs.json'), JSON.stringify(manifest));
  // Also test a cold download without giving the child real network access.
  const hook = path.join(dir, 'fetch.cjs');
  fs.writeFileSync(hook, `
    global.fetch = async url => {
      if (url !== 'https://codeload.github.com/simd-everywhere/simde/tar.gz/${root.slice(6)}')
        throw Error('unexpected URL: ' + url);
      if (process.env.CLODE_OFFLINE === '1') throw Error('unexpected fetch');
      return new Response(require('node:fs').readFileSync('mirror'));
    };
  `);
  const configure = (wasm, offline = '1', shim = false) => {
    const argv = [path.join(dir, 'scripts/build-tjs.cjs'), '--build-only'];
    const [cmd, args] = shim ? engineSpawn(['run', LOADER, ...argv])
      : [process.execPath, ['--require', hook, ...argv]];
    const r = spawnSync(cmd, args, {
      cwd: dir, encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: dir, CLODE_CACHE: cache, CLODE_OFFLINE: offline,
        CLODE_TJS_WASM: wasm, CLODE_TJS_VENDOR: dir, CLODE_TJS_BUILD: path.join(dir, 'build'),
        CLODE_TJS_OUT: path.join(dir, 'out') },
    });
    assert.strictEqual(r.status, 1, String(r.error || r.stderr));
    return r.stdout + r.stderr;
  };
  const token = require('node:crypto').createHash('sha256').update(path.join(dir, 'out')).digest('hex').slice(0, 12);
  const legacy = path.join(dir, 'build', 'out-' + token, 'build/_deps/simde-src');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'local-edit'), 'keep');
  assert.match(configure('on'), /header=verified/);
  assert.strictEqual(fs.readFileSync(path.join(legacy, 'local-edit'), 'utf8'), 'keep');
  if (tjsPath()) assert.match(configure('on', '1', true), /header=verified/);
  fs.copyFileSync(archive, path.join(dir, 'mirror'));
  fs.appendFileSync(archive, 'corrupt');
  assert.match(configure('on'), /simde.*sha256 mismatch/i);
  fs.rmSync(archive, { force: true });
  assert.match(configure('on'), /simde.*CLODE_OFFLINE=1/i);
  assert.match(configure('off'), /lean build/);
  assert.match(configure('on', '0'), /header=verified/);
  assert.strictEqual(sha256OfSync(archive), sha256OfSync(path.join(dir, 'mirror')));
  fs.rmSync(archive);
  fs.appendFileSync(path.join(dir, 'mirror'), 'corrupt');
  assert.match(configure('on', '0'), /simde.*sha256 mismatch/i);
  assert.ok(!fs.existsSync(archive));
});

// Run the staging and guest commands with the network replaced by local
// copies. The real pin must reach the runner URL and the guest directory.
test('the QEMU bake checks the same SIMDe tarball on both sides of the transfer', (t) => {
  if (process.platform === 'win32') return t.skip('the bake runner uses Bash on Linux');
  for (const cmd of ['cmake', 'bash', 'sha256sum']) {
    if (spawnSync(cmd, ['--version']).status !== 0) return t.skip(`the bake runner needs ${cmd}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simde-guest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
  const pins = read('engine/PINS.md');
  const [, tag, commit, , digest] = pins.match(/^simde .+$/m)[0].split(' ');
  assert.strictEqual(commit, '71fd833d9666141edcd1d3c109a80e228303d8d7');
  assert.strictEqual(digest, '72b2c14a487560b7eb203795f2c2fead5c7499662e639944cca2a9bb19f09029');
  const root = `simde-${commit}`;
  const run = (command, input) => spawnSync(command, [], { cwd: dir, input, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, W: dir, S: '.matrix/qemu-bake' } });
  fs.mkdirSync(path.join(dir, 'engine'));
  fs.mkdirSync(path.join(dir, '.matrix/qemu-bake'), { recursive: true });
  fs.mkdirSync(path.join(dir, root, 'simde'), { recursive: true });
  fs.writeFileSync(path.join(dir, root, 'simde/simde-common.h'), 'verified');
  const tar = run('sh', `cmake -E tar czf local.tar.gz ${root}`);
  assert.strictEqual(tar.status, 0, tar.stderr);
  fs.rmSync(path.join(dir, root), { recursive: true });
  const local = sha256OfSync(path.join(dir, 'local.tar.gz'));
  fs.writeFileSync(path.join(dir, 'engine/PINS.md'), pins.replace(digest, local));
  const action = read('.github/actions/build-leg/action.yml');
  const stage = action.match(/# Stage SIMDe[^]+?(?=\n\n)/)?.[0];
  assert.ok(stage, 'no SIMDe staging commands');
  const stageRun = () => run('bash', `set -eu
    curl() {
      [ "$2" = "https://codeload.github.com/simd-everywhere/simde/tar.gz/${commit}" ] || exit 3
      cp local.tar.gz "$4"
    }
    ${stage}`);
  const staged = stageRun();
  assert.strictEqual(staged.status, 0, staged.stderr);
  const served = path.join(dir, '.matrix/qemu-bake', `simde-${tag}.tar.gz`);
  assert.strictEqual(sha256OfSync(served), local);
  // Docker stages the same recipe from offline seeds. Leave the older
  // repack in place to prove only the commit-named archive reaches the guest.
  fs.rmSync(served);
  const dist = path.join(dir, 'dist');
  fs.mkdirSync(dist);
  fs.mkdirSync(path.join(dir, 'ci'));
  const recipe = read('ci/guest/ci-guest-bake.sh').replace(digest, local);
  fs.writeFileSync(path.join(dir, 'ci/ci-guest-bake.sh'), recipe);
  fs.writeFileSync(path.join(dist, 'txiki-canonical-le.tar.gz'), 'txiki fixture');
  fs.writeFileSync(path.join(dist, path.basename(served)), 'historical repack');
  const seed = path.join(dist, root + '.tar.gz');
  fs.copyFileSync(path.join(dir, 'local.tar.gz'), seed);
  const floor = spawnSync(process.execPath, [path.join(REPO, 'scripts/build/engine-api-floor.cjs'), '--emit-check']);
  assert.strictEqual(floor.status, 0, String(floor.stderr));
  assert.ok(floor.stdout.length);
  fs.writeFileSync(path.join(dist, 'engine-api-floor.js'), floor.stdout);
  const docker = read('spike/quickjs/qemu/docker-loop/bake.sh');
  const commands = docker.match(/# Stage where[^]+?(?=    echo "\[bake\] launching driver)/)?.[0];
  assert.ok(commands, 'no Docker staging commands');
  const dockerRun = () => run('sh', 'set -eu\n' + commands.replaceAll('/work/workspace/', './')
    .replaceAll('/dist/', './dist/').replaceAll('/ci/', './ci/'));
  const prepared = dockerRun();
  assert.strictEqual(prepared.status, 0, prepared.stderr);
  assert.strictEqual(sha256OfSync(served), local);
  assert.strictEqual(fs.readFileSync(path.join(dist, path.basename(served)), 'utf8'), 'historical repack');
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, '.matrix/qemu-bake/engine-api-floor.js')), floor.stdout);
  assert.strictEqual(fs.readFileSync(path.join(dir, '.matrix/qemu-bake/txiki-canonical-le.tar.gz'), 'utf8'), 'txiki fixture');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'ci-guest-bake.sh'), 'utf8'), recipe);
  const guest = recipe.match(/^SIMDE_COMMIT=[^]+?(?=\n\n)/m)?.[0];
  assert.ok(guest, 'no SIMDe guest verification');
  const bake = () => run('sh', `set -u
    f1() { cp "$2" "$1"; }
    ${guest.replaceAll('/usr/local/bin/cmake', 'cmake')}`);
  const ok = bake();
  assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
  assert.strictEqual(fs.readFileSync(path.join(dir, root, 'simde/simde-common.h'), 'utf8'), 'verified');
  fs.appendFileSync(served, 'bad');
  assert.strictEqual(bake().status, 1, 'the guest accepted corrupted bytes');
  fs.appendFileSync(seed, 'bad');
  assert.strictEqual(dockerRun().status, 1, 'Docker accepted corrupted seed bytes');
  fs.appendFileSync(path.join(dir, 'local.tar.gz'), 'bad');
  assert.strictEqual(stageRun().status, 1, 'the runner accepted corrupted bytes');
});
