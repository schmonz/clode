'use strict';
// Task 4: build-clode-main.mjs must ALSO pre-build the naude entry bundle
// (build/bundle/naude-entry.bundle.cjs, esbuilt from libexec/naude-entry.cjs)
// so esbuild never has to run on the user's machine when `clode build naude`
// assembles a naude. Unlike clode-main.bundle.cjs, this bundle carries NO
// `define` (Task 3 already turned the builder path into a SEA asset, not an
// esbuild-time constant) — so it must be our-source-only: no __CLODE_BUILDER__
// literal, and no absolute host/repo path baked in by accident.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../..');

test('build-clode-main.mjs also pre-builds naude-entry.bundle.cjs', () => {
  // Other suites read the prebuilt checkout concurrently. Run the real
  // emitter in a fresh tree, with no checkout node_modules or prior outputs.
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'build-clode-'));
  const BUILD_DIR = path.join(root, 'build');
  const OUT = path.join(BUILD_DIR, 'bundle', 'naude-entry.bundle.cjs');
  try {
    const inputs = ['scripts', 'libexec',
      ...fs.readdirSync(path.join(REPO, 'tools/lift')).filter(f => f.endsWith('.cjs')).map(f => 'tools/lift/' + f),
      'VERSION', 'UPSTREAM_PIN', 'deps/clode',
      ...require('../../scripts/build/build-graph.cjs').recipeFiles().filter(p => !/^(scripts|libexec)\//.test(p))];
    for (const input of inputs) {
      fs.cpSync(path.join(REPO, input), path.join(root, input), {
        recursive: true, filter: p => path.basename(p) !== 'node_modules',
      });
    }
    // CAPTURED, NOT INHERITED, and the capture is put back into the failure. With
    // `stdio: 'inherit'` execFileSync's thrown error carries `stdout: null,
    // stderr: null` and says only "Command failed" — the child's real complaint
    // went to the runner's stream, ending up somewhere near this assertion rather
    // than in it. That is how a `Cannot find module 'esbuild'` from
    // ensureToolchain's own loader got reported here as a nameless non-zero exit
    // (2026-09-21), and it is the same shape as the node-shim defect where a
    // child's output was thrown away and the failure named the wrong thing.
    try {
      execFileSync(process.execPath, [path.join(root, 'scripts', 'build', 'build-clode-main.mjs')], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      });
    } catch (e) {
      // Both streams: the script narrates on stderr (`esbuild -> ...`), but a
      // spawned npm's diagnosis can land on either.
      const said = [e.stdout, e.stderr].map((s) => (s || '').trim()).filter(Boolean).join('\n');
      throw new Error(`scripts/build/build-clode-main.mjs failed (${e.message}).\nIt said:\n${said || '(nothing)'}`);
    }

    const { bootstrapBundle } = require('../../libexec/clode-build.cjs');
    const declared = path.join(BUILD_DIR, 'bundle', 'clode-main.bundle.cjs');
    const legacy = path.join(BUILD_DIR, 'legacy', 'clode-main.bundle.cjs');
    fs.mkdirSync(path.dirname(legacy));
    fs.writeFileSync(legacy, 'older version');
    fs.utimesSync(legacy, 0, Date.UTC(2037, 0) / 1000);
    const select = override => bootstrapBundle(root, path.join(root, 'libexec'), override);
    assert.strictEqual(select(), declared);
    // A git-free export with a different root and no toolchain emits the
    // same receipt as the original checkout over these transferred files.
    const graph = require('../../scripts/build/build-graph.cjs');
    const names = graph.bundleSources({ repo: REPO });
    assert.ok(names.every(n => !n.includes('\\') && !path.isAbsolute(n)));
    assert.deepStrictEqual(names, graph.bundleSources({ repo: root }));
    assert.strictEqual(fs.readFileSync(path.join(path.dirname(OUT), graph.BUNDLE_RECEIPT), 'utf8'),
      graph.bundleReceipt(REPO, path.dirname(OUT)));
    // An explicit private output must leave the normal pair and its receipt intact.
    fs.cpSync(path.join(REPO, 'tools', 'lift'), path.join(root, 'tools', 'lift'), { recursive: true });
    const privateDir = execFileSync(process.execPath,
      [path.join(root, 'scripts', 'build', 'build-clode-main.mjs'), '--private-lift'],
      { cwd: root, env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root },
        stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
    const privateMain = path.join(privateDir, 'clode-main.bundle.cjs');
    assert.ok(!fs.existsSync(path.join(privateDir, graph.BUNDLE_RECEIPT)));
    assert.notDeepStrictEqual(fs.readFileSync(privateMain), fs.readFileSync(declared));
    for (const name of graph.bundleOutputNames()) {
      if (name !== graph.BUNDLE_RECEIPT) assert.ok(fs.statSync(path.join(privateDir, name)).isFile(), name);
    }
    assert.strictEqual(select(privateMain), privateMain);
    assert.strictEqual(select(), declared);
    const assembly = graph.stepById(graph.ROOT_ID).inputs(graph.defaultContext({ repo: root, env: {}, engine: 'fake' }));
    for (const name of graph.bundleOutputNames()) {
      assert.ok(assembly.includes(path.join(path.dirname(OUT), name)), name);
    }
    for (const name of [...names, 'scripts/lib/evidence-inputs.cjs']) {
      assert.ok(assembly.includes(path.join(root, name)), 'assembly must declare receipt input ' + name);
    }
    assert.strictEqual(select(legacy), legacy);
    const renamed = path.join(path.dirname(declared), 'custom.cjs');
    fs.copyFileSync(declared, renamed);
    assert.strictEqual(select(renamed), renamed);
    fs.writeFileSync(renamed, 'old override');
    assert.throws(() => select(renamed), /stale bundle/);
    for (const pinFile of ['VERSION', 'UPSTREAM_PIN', 'engine/PINS.md']) {
      const input = path.join(root, pinFile);
      const before = fs.statSync(input);
      fs.utimesSync(input, 0, Date.UTC(2037, 1) / 1000);
      assert.throws(() => select(legacy), /stale bundle/);
      fs.utimesSync(input, before.atime, before.mtime);
    }
    for (const rel of ['VERSION', 'UPSTREAM_PIN', 'engine/PINS.md', 'scripts/build-tjs.cjs',
      'scripts/build-scratch.cjs', 'deps/clode/node-pin.json',
      'libexec/clode-main.cjs', 'build/bundle/naude-entry.bundle.cjs', 'build/bundle/clode-main.bundle.cjs']) {
      const file = path.join(root, rel);
      const original = fs.readFileSync(file);
      fs.appendFileSync(file, 'x');
      fs.utimesSync(file, 0, 0);
      assert.throws(() => select(), /stale bundle/, rel);
      fs.writeFileSync(file, original);
      assert.strictEqual(select(), declared);
    }
    fs.unlinkSync(path.join(path.dirname(OUT), 'bundle-inputs.json'));
    assert.throws(() => select(), /stale bundle/);
    assert.ok(fs.existsSync(OUT), `expected ${OUT} to exist`);
    // Exercise real, locked bytes in an isolated copy. Damage must be detected
    // even for a same-size edit, and even when the other two members are good.
    const { stagePostject, materializeBlobPayload } = require('../../libexec/clode-blobulate.cjs');
    const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'postject-'));
    try {
      const source = path.join(path.dirname(OUT), 'postject');
      const archive = 'deps/clode/node_modules/postject';
      const files = new Map();
      for (const name of ['package.json', 'dist/cli.js', 'dist/api.js']) {
        files.set(archive + '/' + name, fs.readFileSync(path.join(source, name)));
      }
      materializeBlobPayload({ files }, scratch);
      const carried = path.join(scratch, archive);
      for (const [name, bytes] of files) {
        const file = path.join(scratch, name);
        assert.deepStrictEqual(fs.readFileSync(file), bytes);
        fs.unlinkSync(file);
        assert.throws(() => stagePostject(carried), (e) => e.message.includes(file));
        const bad = Buffer.from(bytes);
        bad[0] ^= 1;
        fs.writeFileSync(file, bad);
        assert.throws(() => stagePostject(carried), (e) => e.message.includes(file));
        fs.writeFileSync(file, bytes);
      }
      stagePostject(carried);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }

    const contents = fs.readFileSync(OUT, 'utf8');
    assert.ok(contents.length > 0, 'naude-entry.bundle.cjs must be non-empty');

    // The regression this design removes: a per-builder bundle baked with
    // __CLODE_BUILDER__ (or any other builder-specific define). naude-entry has
    // no version/builder constant, so none should appear in the output.
    assert.ok(!contents.includes('__CLODE_BUILDER__'),
      'naude-entry.bundle.cjs must not contain a __CLODE_BUILDER__ literal (would make it builder-specific)');

    // Crude but effective "not builder-specific" check: no absolute host/repo
    // path baked into the bundle (esbuild sourcemaps/comments can leak these).
    assert.ok(!contents.includes('/Users/'),
      'naude-entry.bundle.cjs must not contain a /Users/ host path');
    assert.ok(!contents.includes(root) && !contents.includes(REPO),
      'naude-entry.bundle.cjs must not contain this repo\'s own absolute path');

    // clode-main.bundle.cjs, by contrast, BAKES the upstream version this clode is released with, so a blobulated
    // clode with no UPSTREAM_PIN beside it can still say "this clode was released with Claude Code X" when it meets
    // a newer upstream (libexec/clode-build.cjs versionSkew; the 2026-11-25 NetBSD report).
    const main = fs.readFileSync(path.join(BUILD_DIR, 'bundle', 'clode-main.bundle.cjs'), 'utf8');
    const pin = require('../../libexec/upstream-pin.cjs').upstreamPin();
    assert.ok(!main.includes('__CLODE_BAKED_UPSTREAM_PIN__'), 'the define must be substituted, not left as a free name');
    assert.ok(main.includes(JSON.stringify(pin)), `clode-main.bundle.cjs must carry the pin ${pin}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// ensureToolchain's idempotence check must ask the question the script ANSWERS
// WITH.
//
// The check was `existsSync(node_modules/.bin/esbuild)`; the use, forty lines
// down, is `toolRequire('esbuild').buildSync(...)`. Two different properties, so
// a toolchain cache that satisfied the first and not the second was declared
// provisioned and then died in the module loader with `Cannot find module
// 'esbuild'` — no install re-run, because the check said there was nothing to do.
//
// That is not hypothetical. toolchainDir() resolves under $TMPDIR (see
// scripts/build-scratch.cjs's candidate order), and macOS reaps /var/folders/*/T
// on its own: com.apple.bsd.dirhelper, StartCalendarInterval 03:35 daily,
// CLEAN_FILES_OLDER_THAN_DAYS=3, deleting FILES by atime and leaving the
// DIRECTORIES standing. On this box on 2026-09-21 at 03:39:31 it took esbuild's
// package.json and lib/main.js (atime 09-17) and spared node_modules/.bin/esbuild
// — a symlink — pointing at the one file it left, the 10.5MB native binary a
// build had exec'd at 03:37. The cache looked provisioned and could not be loaded.
//
// Extracted and run against fixtures (the extractFunction pattern
// test/build/esbuild-edge.test.cjs uses on build-tjs.cjs's ensureEsbuild) rather than
// by reaping a real toolchain dir: the claim is about the DECISION, and a real
// `npm ci` is neither needed to state it nor hermetic to run.
const buildMainSrc = fs.readFileSync(path.join(REPO, 'scripts', 'build', 'build-clode-main.mjs'), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > -1, `function ${name} not found in build-clode-main.mjs`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

// A toolchain dir in the shape dirhelper leaves behind: the .bin entry present,
// the esbuild PACKAGE gone.
function reapedToolchain() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'reaped-toolchain-'));
  fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'esbuild'), '#!/bin/sh\nexit 0\n');
  fs.mkdirSync(path.join(dir, 'node_modules', 'esbuild', 'lib'), { recursive: true });
  for (const name of ['package.json', 'package-lock.json']) {
    fs.copyFileSync(path.join(REPO, 'deps', 'clode', name), path.join(dir, name));
  }
  const version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'))).devDependencies.esbuild;
  fs.writeFileSync(path.join(dir, 'node_modules', 'esbuild', 'package.json'), JSON.stringify({ version }));
  return dir;
}

// ensureToolchain asks scripts/lib/esbuild-loads.cjs (a child node) whether esbuild loads; each test
// states that answer through a toolRequire-shaped stub, so the decision under test is unchanged.
function runEnsureToolchain({ privateLift = false, toolchain, toolRequire, runNpm, stagePostject = () => {} }) {
  const esbuildLoads = (dir) => {
    assert.strictEqual(dir, toolchain, 'the probe must ask about the toolchain dir');
    try { toolRequire('esbuild').transformSync(''); return { ok: true }; }
    catch (e) { return { ok: false, why: e.message }; }
  };
  const fn = new Function('fs', 'path', 'REPO', 'TOOLCHAIN', 'esbuildLoads', 'runNpm', 'privateLift', 'console', 'stagePostject',
    `${extractFunction(buildMainSrc, 'ensureToolchain')}\nreturn ensureToolchain;`)(
    fs, path, REPO, toolchain, esbuildLoads, runNpm, privateLift, { error() {} }, stagePostject);
  return fn();
}

for (const privateLift of [false, true]) test(
  `ensureToolchain reinstalls a toolchain whose esbuild cannot be loaded (privateLift=${privateLift})`, () => {
  const dir = reapedToolchain();
  try {
    let installed = false;
    const calls = [];
    const toolRequire = (name) => {
      assert.strictEqual(name, 'esbuild');
      if (!installed) throw Object.assign(new Error("Cannot find module 'esbuild'"), { code: 'MODULE_NOT_FOUND' });
      return { transformSync: () => ({ code: '' }), buildSync: () => {} };
    };
    runEnsureToolchain({
      privateLift, toolchain: dir,
      toolRequire,
      runNpm: (args, opts) => { calls.push({ args, opts }); installed = true; },
    });
    assert.strictEqual(calls.length, 1,
      'a toolchain whose esbuild does not load must be re-provisioned, not skipped because '
      + 'node_modules/.bin/esbuild happens to still be there');
    assert.deepStrictEqual(calls[0].opts.stdio, privateLift ? [0, 2, 2] : 'inherit');
    assert.strictEqual(calls[0].opts.cwd, dir, 'the install must target the toolchain dir');
    assert.ok(calls[0].args.includes('ci') || calls[0].args.includes('install'),
      `expected an npm install command, got ${JSON.stringify(calls[0].args)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureToolchain installs nothing when esbuild already loads', () => {
  const dir = reapedToolchain();
  try {
    runEnsureToolchain({
      toolchain: dir,
      toolRequire: () => ({ transformSync: () => ({ code: '' }), buildSync: () => {} }),
      runNpm: () => { throw new Error('ensureToolchain re-installed a toolchain that already works'); },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureToolchain refuses when the install leaves esbuild still unloadable', () => {
  const dir = reapedToolchain();
  try {
    assert.throws(() => runEnsureToolchain({
      toolchain: dir,
      toolRequire: () => { throw Object.assign(new Error("Cannot find module 'esbuild'"), { code: 'MODULE_NOT_FOUND' }); },
      runNpm: () => {},
    }), (e) => {
      assert.match(e.message, /esbuild/, 'the refusal must name esbuild');
      assert.ok(e.message.includes(dir), `the refusal must name the toolchain dir, got: ${e.message}`);
      assert.match(e.message, /Cannot find module 'esbuild'/, 'the refusal must carry the probe\'s own reason');
      return true;
    }, 'an install that did not produce a loadable esbuild must refuse here, not fail later in the loader');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureToolchain repairs damaged postject even when esbuild loads', () => {
  const dir = reapedToolchain();
  try {
    let installs = 0;
    runEnsureToolchain({
      toolchain: dir,
      toolRequire: () => ({ transformSync() {} }),
      stagePostject: () => { throw new Error('postject: SHA-256 mismatch'); },
      runNpm: () => { installs++; },
    });
    assert.strictEqual(installs, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a loadable esbuild with a wrong version or incomplete toolchain is repaired', () => {
  const dir = reapedToolchain();
  try {
    for (const name of ['package-lock.json', 'node_modules/esbuild/package.json']) {
      const file = path.join(dir, name);
      const original = fs.readFileSync(file);
      fs.writeFileSync(file, '{"version":"0.1.0"}');
      let calls = 0;
      runEnsureToolchain({ toolchain: dir, toolRequire: () => ({ transformSync() {} }),
        runNpm() { calls++; fs.writeFileSync(file, original); } });
      assert.strictEqual(calls, 1, name);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
