'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');

const env = { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 't@example.org',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 't@example.org' };
function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', ...args], { cwd, env, encoding: 'utf8' });
}

function fixture(t, runtime, variant) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'patch-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tjs = runtime === 'tjs';
  const src = path.join(root, 'txiki.js');
  const scripts = path.join(root, 'scripts');
  const dir = tjs ? 'engine' : 'blink';
  const patches = path.join(root, dir, 'patches');
  const first = tjs ? 'txiki-z.patch' : '0001-z.patch';
  const second = tjs ? 'txiki-a.patch' : '0002-a.patch';
  const write = (name, text) => fs.writeFileSync(path.join(patches, name), text);
  fs.mkdirSync(path.join(scripts, 'build'), { recursive: true });
  fs.mkdirSync(patches, { recursive: true });
  for (const name of ['runtime-patches.mjs', 'build/patch-hunks.cjs']) {
    fs.copyFileSync(path.join(__dirname, '../scripts', name), path.join(scripts, name));
  }
  fs.mkdirSync(src);
  git(src, 'init', '-q');
  const nested = path.join(src, 'deps/quickjs');
  if (tjs) {
    fs.mkdirSync(nested, { recursive: true });
    git(nested, 'init', '-q');
    fs.writeFileSync(path.join(nested, 'base'), 'ordinary\n');
    git(nested, 'add', 'base');
    git(nested, 'commit', '-qm', 'dependency');
    const id = git(nested, 'rev-parse', 'HEAD').trim();
    for (const name of ['quickjs', 'libuv', 'libwebsockets', 'mimalloc', 'mbedtls', 'wamr']) {
      if (variant === 'missing' && name === 'libwebsockets') continue;
      if (name !== 'quickjs') fs.cpSync(nested, path.join(src, 'deps', name), { recursive: true });
      git(src, 'update-index', '--add', '--cacheinfo', '160000', id, 'deps/' + name);
    }
    const conditional = ['unexpected', 'conditional', 'both'].includes(variant);
    if (conditional) {
      const patch = (from, to) => '--- a/base\n+++ b/base\n@@ -1 +1 @@\n-' + from + '\n+' + to + '\n';
      fs.mkdirSync(path.join(patches, 'cosmo'));
      write('cosmo/libwebsockets-cosmo.patch', patch('ordinary', 'cosmo'));
      fs.mkdirSync(path.join(src, 'patches'));
      fs.writeFileSync(path.join(src, 'patches/lws-test.patch'), patch('cosmo', 'patched'));
      git(src, 'add', 'patches');
      fs.writeFileSync(path.join(scripts, 'build-tjs.cjs'), `
const TXIKI_APPLY_PATCHES_CALL = null;
function txikiOwnPatchPlan() {
  return [{ dir: 'deps/${variant === 'unexpected' ? 'other' : 'libwebsockets'}', prefix: 'lws-',
    patches: ${variant === 'conditional' ? "['lws-test.patch']" : '[]'} }];
}
function applyTxikiOwnPatches() {}
function fixupLwsDragonflySoPriority() {}
let tjsDir;
  fixupLwsDragonflySoPriority(tjsDir);
  // cosmo patches apply LAST
function bytecodeBundlePairs() {}
// THERE IS NO STALENESS
`);
    }
    fs.writeFileSync(path.join(root, 'engine/patch-order.cjs'), `
      module.exports = {
        FAMILIES: [{ prefix: 'txiki-', dir: '.' }, { prefix: 'quickjs-ng-', dir: 'deps/quickjs' }],
        orderedPatches: p => p === 'txiki-' ? ['${first}', '${second}'] : [],
        COSMO_PATCHES: ${conditional ? "['libwebsockets-cosmo.patch']" : '[]'},
        checkedOverlay: () => [], checkedPatches: (dir, names) => names
      };
    `);
  }
  const before = 'a\nb\nc\none\ne\nf\ng\n';
  const commit = (text) => {
    fs.writeFileSync(path.join(src, 'item'), text);
    git(src, 'add', 'item');
    git(src, 'commit', '-qm', 'change');
    return git(src, 'rev-parse', 'HEAD').trim();
  };
  const old = commit(before);
  const pin = tjs ? 'txiki.js v1 ' + old + '\nquickjs-ng v1 ' + git(nested, 'rev-parse', 'HEAD') : 'blink v1 ' + old;
  fs.writeFileSync(path.join(root, dir, tjs ? 'PINS.md' : 'PIN'), pin);
  const after = before.replace('one', 'two');
  const absorbed = commit(after);
  const raw = '# keep verbatim\n\n--- a/item\n+++ b/item\n@@ -1,7 +1,7 @@\n a\n b\n c\n-one\n+two\n e\n f\n g\n';
  write(first, raw);
  commit(before.replace('one', 'three'));
  const mail = git(src, 'format-patch', '--src-prefix=a/', '--dst-prefix=b/', '-1', '--stdout');
  write(second, mail);
  git(src, 'checkout', '-q', old);
  const drift = commit('new line\n' + before);
  git(src, 'checkout', '-q', old);
  const conflict = commit(before.replace('one', 'incompatible'));
  git(src, 'checkout', '-q', old);
  fs.writeFileSync(path.join(src, 'item'), 'dirty\n');
  function run(to, reject) {
    const args = to ? ['refresh', runtime, '--from', old, '--to', to] : ['check', runtime];
    const result = spawnSync(process.execPath, ['scripts/runtime-patches.mjs', ...args], {
      cwd: root, encoding: 'utf8', env: { ...env, CLODE_TJS_VENDOR: root, BLINK_SRC: src, BLINK_PIN: '', TMPDIR: root, TEMP: root, TMP: root },
    });
    assert.equal(result.status, reject ? 1 : 0, result.stderr);
    assert.equal(git(src, 'rev-parse', 'HEAD').trim(), old);
    assert.equal(fs.readFileSync(path.join(src, 'item'), 'utf8'), 'dirty\n');
    assert.equal(fs.readFileSync(path.join(patches, first), 'utf8'), raw);
    if (reject) {
      assert.ok(result.stderr.includes(reject), result.stderr);
      return;
    }
    if (!to) return;
    const out = result.stdout.trim();
    assert.equal(path.dirname(out), root);
    return name => fs.readFileSync(path.join(out, dir, 'patches', name), 'utf8');
  }
  return { run, write, pinPath: path.join(root, dir, tjs ? 'PINS.md' : 'PIN'), old, first, second, raw, mail, nested, absorbed, conflict, drift };
}

for (const runtime of ['tjs', 'blink']) {
  test(runtime + ' checks an ordered pair and round-trips raw preamble and mail exactly', t => {
    const f = fixture(t, runtime);
    f.run();
    const read = f.run(f.old);
    assert.equal(read(f.first), f.raw);
    assert.equal(read(f.second), f.mail);
  });
  test(runtime + ' refresh rebases onto drift and preserves mail authorship', t => {
    const f = fixture(t, runtime);
    const read = f.run(f.drift);
    assert.match(read(f.first), /^# keep verbatim\n\n[\s\S]*@@ -2,7/);
    assert.match(read(f.second), /From: Fixture <t@example.org>/);
    assert.match(read(f.second), /@@ -2,7/);
  });
  test(runtime + ' rejects absorbed commits, conflicts and the first bad hunk', t => {
    const f = fixture(t, runtime);
    f.run(f.absorbed, f.first);
    f.run(f.conflict, f.first);
    f.write(f.second, f.mail.replace('-two', '-missing'));
    f.run(null, f.second);
    fs.writeFileSync(f.pinPath, (runtime === 'tjs' ? 'txiki.js' : 'blink') + ' v1 ' + f.drift);
    f.run(null, 'expected HEAD');
  });
}
test('tjs refuses a nested checkout drifting from its gitlink', t => {
  const f = fixture(t, 'tjs');
  git(f.nested, 'commit', '--allow-empty', '-qm', 'drift');
  f.run(null, 'quickjs');
});

test('Blink accepts a context-free replacement only when its removed line matches', t => {
  const f = fixture(t, 'blink');
  f.write(f.second, '--- a/item\n+++ b/item\n@@ -4,1 +4,1 @@\n-two\n+three\n');
  f.run();
  f.write(f.second, '--- a/item\n+++ b/item\n@@ -4,1 +4,1 @@\n-missing\n+three\n');
  f.run(null, f.second);
});

test('tjs requires the libwebsockets gitlink', t => {
  fixture(t, 'tjs', 'missing').run(null, 'deps/libwebsockets');
});
test('tjs refuses an unexpected dependency plan even if it names no patches', t => {
  fixture(t, 'tjs', 'unexpected').run(null, 'deps/other');
});
test('tjs refuses an upstream patch applicable only after Cosmo', t => {
  fixture(t, 'tjs', 'conditional').run(null, 'lws-test.patch');
});

const { defineGuard, guardTests } = require('./guard.cjs');
guardTests(defineGuard({
  name: 'Blink shell glob and numeric patch order agree',
  read: () => fs.readdirSync(path.join(__dirname, '../blink/patches'))
    .filter(name => !name.startsWith('.') && name.endsWith('.patch')).sort(),
  control: () => ['0001-first.patch', '0003-gap.patch'],
  scan(names) {
    const findings = names.filter((name, i) => !name.startsWith(String(i + 1).padStart(4, '0') + '-'));
    return { findings, examined: names.length };
  },
}));

// Solaris headers declare the same codec names with different signatures.
// Both renames must come from one required QuickJS patch, before cutils.h.
const codecPatch = 'quickjs-ng-canonical-le-bytecode.patch';
function codecInputs() {
  const { PATCHES, orderedPatches } = require('../engine/patch-order.cjs');
  const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const patches = orderedPatches('quickjs-ng-').map(name => ({ name, text: read(path.join(PATCHES, name)) }));
  return { patches, builder: read(path.join(__dirname, '../scripts/build-tjs.cjs')) };
}

guardTests(defineGuard({
  name: 'QuickJS Solaris codec renames have one unconditional producer',
  read: codecInputs,
  control() {
    const { patches } = codecInputs();
    const patch = patches.find(p => p.name === codecPatch);
    patch.text = patch.text.replace('qjs__b64_decode', 'broken_decode');
    return { patches, builder: '' };
  },
  scan({ patches, builder }) {
    const findings = [];
    const names = /qjs__b64_(?:encode|decode)/;
    if (names.test(builder) || builder.includes('fixupQjsSunosB64')) findings.push('duplicate Solaris codec fixup in build-tjs.cjs');
    const producers = patches.filter(p => names.test(p.text));
    if (producers.length !== 1 || producers[0].name !== codecPatch) {
      findings.push('expected only ' + codecPatch + ' to supply the Solaris codec renames');
    } else {
      const { text } = producers[0];
      const block = [
        '+#if defined(__sun)',
        '+#define b64_encode qjs__b64_encode',
        '+#define b64_decode qjs__b64_decode',
        '+#endif',
        ' #include "cutils.h"',
      ].join('\n');
      const quickjs = text.split('\n+++ b/quickjs.c\n')[1]?.split('\ndiff --git ')[0];
      if (!quickjs?.replace(/^\+\/\*[^*]*\*\/\n/gm, '').includes(block) ||
          text.match(/qjs__b64_(?:encode|decode)/g).length !== 2)
        findings.push('missing or duplicated Solaris codec block in ' + codecPatch);
    }
    return { findings, examined: patches.length };
  },
}));
