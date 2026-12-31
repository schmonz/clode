'use strict';
// scripts/build/provision-bundle-inputs.sh, offline. The ONLINE half — a genuinely cold vendor
// checkout completing --source-only with no npm and no node — is
// test/runtimes/tjs/build-tjs-cold-provision.test.cjs; this file is everything that can be proven
// against fixtures, which is the derivation, the refusals, and the two known-answer tests.
//
// WHAT IS WORTH TESTING HERE, and it is not "it downloads". It is:
//   * that every pin is READ FROM THE PINNED CHECKOUT'S OWN pnpm-lock.yaml, so no
//     version, URL or digest is written down in this repo where it could go stale. That
//     is the entire design, and a fixture with invented packages proves it: a script with
//     a hard-coded table cannot satisfy this file.
//   * that the base64->hex decoder and the sha512 tool are BOTH known-answer tested
//     before either verifies anything. Memory has two scars exactly here ("Host-tool
//     provisioning (fetch-verify origin)" — a silent pure-JS verify; "Instruments lie").
//   * that a digest mismatch REFUSES rather than shrugging. These bytes get bundled into
//     the engine.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '../..');
const SH = path.join(REPO, 'scripts', 'build', 'provision-bundle-inputs.sh');

// Same wall as test/build/bootstrap-engine.test.cjs: spawnSync('/bin/sh', ...) on win32 resolves
// to <drive>:\bin\sh and ENOENTs. Windows uses only this script's `--plan`, by the sh that comes
// with Git, and test/build/provision-bundle-inputs-npm.test.cjs drives that there too.
const WIN = process.platform === 'win32';

function sh(args, env = {}) {
  return spawnSync('/bin/sh', [SH, ...args],
    { encoding: 'utf8', env: { ...process.env, ...env } });
}

const mkdtemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clode-provision-'));

// A checkout that is nothing but a lockfile, with INVENTED package names. A script
// carrying its own table of the real seven passes every other row in this file and fails
// this one, which is the point.
//
// Written in the shape pnpm 11 writes (lockfileVersion 9.0): `importers` says which version
// each project asked for, `packages` carries the integrity (and a tarball URL only when it is
// not the registry's usual one), `snapshots` carries each version's own dependencies.
//   entries: { '<name>@<version>': { integrity, tarball?, deps?: { name: version } } }
//   direct:  { name: version } for the root importer; default, every entry
//   website: the same for a second importer, which must never answer for the root's
function fixture(entries, { direct, website = {}, lockfileVersion = '9.0' } = {}) {
  const dir = mkdtemp();
  const q = (k) => (k.startsWith('@') ? `'${k}'` : k);
  const split = (k) => [k.slice(0, k.lastIndexOf('@')), k.slice(k.lastIndexOf('@') + 1)];
  const want = direct || Object.fromEntries(Object.keys(entries).map(split));
  const importer = (name, deps) => [`  ${name}:`, '    dependencies:',
    ...Object.entries(deps).flatMap(([n, v]) => [`      ${q(n)}:`, `        specifier: ${v}`, `        version: ${v}`]), ''];
  const lines = [`lockfileVersion: '${lockfileVersion}'`, '', 'importers:', '',
    ...importer('.', want), ...importer('website', website), 'packages:', ''];
  for (const [k, e] of Object.entries(entries)) {
    lines.push(`  ${q(k)}:`, `    resolution: {integrity: ${e.integrity}${e.tarball ? `, tarball: ${e.tarball}` : ''}}`,
      "    engines: {node: '>=6'}", '');
  }
  lines.push('snapshots:', '');
  for (const [k, e] of Object.entries(entries)) {
    if (!e.deps) { lines.push(`  ${q(k)}: {}`, ''); continue; }
    lines.push(`  ${q(k)}:`, '    dependencies:', ...Object.entries(e.deps).map(([n, v]) => `      ${q(n)}: ${v}`), '');
  }
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), `${lines.join('\n')}\n`);
  return dir;
}

const planOf = (dir, ...names) => {
  const r = sh(['--plan', dir, ...names]);
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout.trim().split('\n');
};

test('every pin is read from the checkout lockfile, not from a table in this repo', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'not-a-real-package@9.9.9': { integrity: 'sha512-AAAA', deps: { 'also-invented': '1.2.0' } },
    'also-invented@1.2.0': { integrity: 'sha512-BBBB' },
    '@invented/scoped@2.0.0': { integrity: 'sha512-CCCC' },
    '@elsewhere/pkg@0.1.0': { integrity: 'sha512-DDDD', tarball: 'https://example.invalid/~/11/@elsewhere/pkg/0.1.0.tgz' },
  }, { direct: { 'not-a-real-package': '9.9.9', '@invented/scoped': '2.0.0', '@elsewhere/pkg': '0.1.0' } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // pnpm leaves the URL out when it is the npm registry's usual one, which is <name>/-/<name without its scope>-<version>.tgz
  assert.deepStrictEqual(planOf(dir, 'not-a-real-package', 'also-invented', '@invented/scoped', '@elsewhere/pkg'), [
    'plan not-a-real-package 9.9.9 https://registry.npmjs.org/not-a-real-package/-/not-a-real-package-9.9.9.tgz sha512-AAAA',
    'plan also-invented 1.2.0 https://registry.npmjs.org/also-invented/-/also-invented-1.2.0.tgz sha512-BBBB',
    'plan @invented/scoped 2.0.0 https://registry.npmjs.org/@invented/scoped/-/scoped-2.0.0.tgz sha512-CCCC',
    'plan @elsewhere/pkg 0.1.0 https://example.invalid/~/11/@elsewhere/pkg/0.1.0.tgz sha512-DDDD',
  ]);
});

// One lockfile covers txiki AND its website, so a name can be there at several versions (the real one has uuid at 11.1.1,
// the website's, and 14.0.0, which is bundled into the engine). The root project's own is the only right answer.
test('a package locked at several versions is pinned at the one the root project uses, not the first listed', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'twice@1.0.0': { integrity: 'sha512-OLD0' },
    'twice@2.0.0': { integrity: 'sha512-NEW0' },
    'deep@1.0.0': { integrity: 'sha512-OLD1' },
    'deep@2.0.0': { integrity: 'sha512-NEW1' },
    'parent@1.0.0': { integrity: 'sha512-PPPP', deps: { deep: '2.0.0' } },
    'sitelib@1.0.0': { integrity: 'sha512-SSSS', deps: { deep: '1.0.0' } },
  }, { direct: { twice: '2.0.0', parent: '1.0.0' }, website: { twice: '1.0.0', sitelib: '1.0.0' } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepStrictEqual(planOf(dir, 'twice', 'deep').map((l) => l.split(' ').slice(1, 3).join('@')),
    ['twice@2.0.0', 'deep@2.0.0']);
  // reachable only from the website: not the root's, so not pinned for it
  const r = sh(['--plan', dir, 'sitelib']);
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /no complete entry for sitelib/);
});

test('a package the root project reaches at two versions is refused, never one of them picked', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'a@1.0.0': { integrity: 'sha512-AAAA', deps: { deep: '1.0.0' } },
    'b@1.0.0': { integrity: 'sha512-BBBB', deps: { deep: '2.0.0' } },
    'deep@1.0.0': { integrity: 'sha512-OLD1' },
    'deep@2.0.0': { integrity: 'sha512-NEW1' },
  }, { direct: { a: '1.0.0', b: '1.0.0' } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = sh(['--plan', dir, 'deep']);
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /deep .*more than one version.*1\.0\.0 2\.0\.0/s);
});

test('a lockfile of a format it was not written for is refused by name', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({ 'x@1.0.0': { integrity: 'sha512-AAAA' } }, { lockfileVersion: '12.0' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = sh(['--plan', dir, 'x']);
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /lockfileVersion '12\.0'/);
});

test('a name the lockfile does not carry is refused, never fetched unpinned', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({});
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = sh([dir, 'web-streams-polyfill']);
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /no complete entry for web-streams-polyfill/);
  assert.match(r.stderr, /unpinned fetch is not something this script will do/);
});

test('an integrity that is not sha512-<base64> is refused, not skipped', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'legacy@1.0.0': { integrity: 'sha1-abcdef' },
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = sh([dir, 'legacy']);
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /not the sha512-<base64> this verifies/);
});

// THE KNOWN-ANSWER TEST, tested. CLODE_SHA512 is the override the script offers, so
// pointing it at a program that confidently prints the WRONG 128 hex digits is the exact
// shape of "the measuring device was wrong" — and the script must refuse to use it rather
// than verify a download with it.
test('a sha512 tool that fails its known-answer test is not used to verify anything', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'x@1.0.0': { integrity: `sha512-${'A'.repeat(86)}==` },
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const liar = path.join(dir, 'liar');
  fs.writeFileSync(liar, `#!/bin/sh\nprintf '%s\\n' '${'0'.repeat(128)}'\n`);
  fs.chmodSync(liar, 0o755);
  const r = sh([dir, 'x'], { CLODE_SHA512: liar });
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /nothing on this host can verify a sha512/);
  assert.match(r.stderr, new RegExp(`${liar} -> ${'0'.repeat(128)}`),
    `the refusal must name the tool AND what it answered:\n${r.stderr}`);
});

// A digest mismatch must DELETE and refuse. Proven without a network by pre-seeding the
// tarball cache with the wrong bytes: the script re-verifies a cache hit for exactly this
// reason (bytes from somewhere else), so the file:// path is not needed to reach the check.
test('a cached tarball whose digest does not match the lockfile is discarded, not used', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'bogus@1.0.0': { integrity: `sha512-${'A'.repeat(86)}==` },
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, 'cache');
  fs.mkdirSync(path.join(cache, 'bundle-inputs'), { recursive: true });
  const tgz = path.join(cache, 'bundle-inputs', 'bogus-1.0.0.tgz');
  fs.writeFileSync(tgz, 'these are not the bytes the lockfile pins');
  const r = sh([dir, 'bogus'], { CLODE_CACHE: cache, CLODE_OFFLINE: '1' });
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /does not match the sha512 .* records — discarding and re-fetching/);
  assert.ok(!fs.existsSync(tgz), 'a tarball that failed its digest must not survive the run');
  // And with nothing to re-fetch from, it says THAT rather than proceeding.
  assert.match(r.stderr, /CLODE_OFFLINE=1 and bogus@1\.0\.0 is not in the\n\s*cache/);
});

// A PATH whose first `curl` is ours: the network, played offline. `body` is what the fake does with
// the output file it is asked to write ($out) and the URL ($url).
function fakeCurl(dir, body) {
  const bin = path.join(dir, 'fakebin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; --retry) shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac; done
echo "$url" >> '${dir}/fetched'
${body}
`, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLODE_CACHE: path.join(dir, 'cache'), CLODE_OFFLINE: '' };
}
const fetched = (dir) => { try { return fs.readFileSync(path.join(dir, 'fetched'), 'utf8').trim().split('\n'); } catch { return []; } };

// One published package, as the registry would serve it: the tarball's path and its integrity.
function published(dir, name, version, extra = {}) {
  const at = path.join(dir, 'published', `${name}-${version}`);
  fs.mkdirSync(path.join(at, 'package'), { recursive: true });
  fs.writeFileSync(path.join(at, 'package', 'package.json'), JSON.stringify({ name, version, ...extra }));
  const tgz = `${at}.tgz`;
  const r = spawnSync('sh', ['-c', 'cd "$1" && tar -cf - package | gzip -c > "$2"', 'sh', at, tgz], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return { tgz, integrity: `sha512-${require('node:crypto').createHash('sha512').update(fs.readFileSync(tgz)).digest('base64')}` };
}

// The check on a FRESH download, which the cached-tarball row above cannot reach.
test('a download whose digest does not match the lockfile is neither installed nor cached', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({ 'bogus@1.0.0': { integrity: `sha512-${'A'.repeat(86)}==` } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // a REAL tarball, so that without the digest check everything after it succeeds
  const { tgz } = published(dir, 'bogus', '1.0.0');
  const r = sh([dir, 'bogus'], fakeCurl(dir, `cp '${tgz}' "$out"`));
  assert.deepStrictEqual(fetched(dir), ['https://registry.npmjs.org/bogus/-/bogus-1.0.0.tgz'], 'the fake curl was never asked');
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /bogus-1\.0\.0\.tgz does not match the sha512/);
  assert.ok(!fs.existsSync(path.join(dir, 'node_modules', 'bogus')), 'the unverified bytes were installed');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'cache', 'bundle-inputs')), [], 'the unverified bytes were cached');
});

test('a registry that cannot be reached is reported as an outage, not as a pin problem', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({ 'x@1.0.0': { integrity: `sha512-${'A'.repeat(86)}==` } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [said, code] of [['curl: (6) Could not resolve host: registry.npmjs.org', 6],
    ['curl: (22) The requested URL returned error: 503', 22]]) {
    const r = sh([dir, 'x'], fakeCurl(dir, `echo '${said}' >&2; exit ${code}`));
    assert.strictEqual(r.status, 4, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /REGISTRY OUTAGE.*registry\.npmjs\.org\/x\/-\/x-1\.0\.0\.tgz/);
    assert.ok(r.stderr.includes(said), `curl's own reason is part of it:\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /does not match/);
  }
  // "there is no such version" is an answer, and it IS about the pin
  const gone = sh([dir, 'x'], fakeCurl(dir, "echo 'curl: (22) The requested URL returned error: 404' >&2; exit 22"));
  assert.strictEqual(gone.status, 1, `${gone.stdout}${gone.stderr}`);
  assert.match(gone.stderr, /the registry does not have/);
  assert.doesNotMatch(gone.stderr, /OUTAGE/);
});

// Without curl. GNU wget says nothing at all under -q, not even the status, so a withdrawn package read as an outage.
test('wget: a 404 is about the pin, and anything else is an outage', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({ 'x@1.0.0': { integrity: `sha512-${'A'.repeat(86)}==` } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // a PATH with everything the script runs, and no curl
  const bin = path.join(dir, 'nocurl');
  fs.mkdirSync(bin);
  const { findTool } = require('../../libexec/clode-hosttools.cjs');
  for (const tool of ['sh', 'awk', 'cat', 'cut', 'cmp', 'dirname', 'grep', 'gzip', 'head', 'mkdir', 'mktemp', 'mv', 'perl', 'rm', 'tar', 'tr', 'uname',
    'sha512sum', 'shasum', 'openssl']) {
    const at = findTool(tool);
    if (at) fs.symlinkSync(at, path.join(bin, tool));
  }
  const wget = (quiet, body) => {
    fs.writeFileSync(path.join(bin, 'wget'), `#!/bin/sh\nq=\nfor a in "$@"; do [ "$a" != -q ] || q=1; done\n${quiet ? '[ -z "$q" ] || exit 8\n' : ''}${body}\n`, { mode: 0o755 });
    return sh([dir, 'x'], { PATH: bin, CLODE_CACHE: path.join(dir, 'cache'), CLODE_OFFLINE: '' });
  };
  const gnu = (status) => `echo 'HTTP request sent, awaiting response... ${status}' >&2; echo '2026-12-27 12:00:00 ERROR ${status}.' >&2; exit 8`;
  for (const [quiet, body, code] of [
    [true, gnu('404: Not Found'), 1],
    [true, gnu('410: Gone'), 1],
    [true, gnu('503: Service Unavailable'), 4],
    [true, "echo 'Length: 404 [text/html]' >&2; echo 'Read error at byte 404 (Connection reset by peer).' >&2; exit 4", 4],
    [false, "echo 'wget: server returned error: HTTP/1.1 404 Not Found' >&2; exit 1", 1],   // busybox
    [false, "echo \"wget: bad address 'registry.npmjs.org'\" >&2; exit 1", 4],
  ]) {
    const r = wget(quiet, body);
    assert.strictEqual(r.status, code, `${body}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, code === 1 ? /the registry does not have/ : /REGISTRY OUTAGE/);
  }
});

// busybox awk before 1.34 reads `v (` as a call to a function named v, and stops. No other awk minds, so nothing here
// would notice one coming back.
test('no awk program here has a variable followed by a space and a parenthesis', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const lines = fs.readFileSync(SH, 'utf8').split('\n');
  const KEYWORDS = new Set(['if', 'for', 'while', 'in', 'return', 'print', 'else']);
  let inside = false;
  let programs = 0;
  const found = [];
  for (const [i, line] of lines.entries()) {
    if (!inside) { if (/\bawk\b.*'$/.test(line) && !line.trim().startsWith('#')) { inside = true; programs++; } continue; }
    if (/^\s*\}?'/.test(line)) { inside = false; continue; }
    const code = line.replace(/"(\\.|[^"\\])*"/g, '""').replace(/#.*/, '');
    for (const m of code.matchAll(/([A-Za-z_]\w*) \(/g)) if (!KEYWORDS.has(m[1])) found.push(`${i + 1}: ${line.trim()}`);
  }
  assert.ok(programs >= 3, `found only ${programs} awk programs: this row no longer reads the script`);
  assert.deepStrictEqual(found, []);
});

// node_modules keeps one copy of a package at the top, so a bundled parent that needs another
// version than txiki's own would be bundled with the wrong one.
test('a direct package that a bundled parent needs at another version is refused by name', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({
    'par@1.0.0': { integrity: 'sha512-PPPP', deps: { deep: '2.0.0' } },
    'tool@1.0.0': { integrity: 'sha512-TTTT', deps: { other: '2.0.0' } },
    'deep@1.0.0': { integrity: 'sha512-OLD1' },
    'deep@2.0.0': { integrity: 'sha512-NEW1' },
    'other@1.0.0': { integrity: 'sha512-OLD2' },
    'other@2.0.0': { integrity: 'sha512-NEW2' },
  }, { direct: { par: '1.0.0', tool: '1.0.0', deep: '1.0.0', other: '1.0.0' } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = sh(['--plan', dir, 'deep', 'par']);
  assert.strictEqual(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /deep .*more than one version.*1\.0\.0 2\.0\.0 \(for par\)/s);
  // `tool` is txiki's but nobody asked for it, so it is not bundled and what it needs is its own affair (eslint's, really)
  assert.deepStrictEqual(planOf(dir, 'other', 'par').map((l) => l.split(' ').slice(1, 3).join('@')), ['other@1.0.0', 'par@1.0.0']);
});

// A checkout npm filled while txiki's lockfile was unreadable to it held three packages at versions
// nobody pinned, and every later build took them as they were.
test('a package on disk at another version than the lockfile\'s is replaced; the right one is left alone', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const scratch = mkdtemp();
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const good = published(scratch, 'pkg', '1.5.5');
  const dir = fixture({ 'pkg@1.5.5': { integrity: good.integrity } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = path.join(dir, 'node_modules', 'pkg');
  const lay = (json) => {
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
    fs.rmSync(path.join(dir, 'fetched'), { force: true });
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'package.json'), json);
    fs.writeFileSync(path.join(at, 'was-here'), '');
  };
  const env = fakeCurl(dir, `cp '${good.tgz}' "$out"`);
  // the version is the manifest's own, wherever it stands and whatever else is called "version" in there
  const manifests = [
    ['{"name":"pkg","version":"1.6.0"}', true],
    ['{\n  "engines": { "version": "1.5.5" },\n  "description": "\\"version\\": \\"1.5.5\\" {",\n  "version": "1.6.0"\n}\n', true],
    ['{"name":"pkg"}', true],
    ['', true],
    ['{"name":"pkg","version":"1.5.5"}', false],
    ['{\n  "config": { "version": "1.6.0" },\n  "files": ["version", "1.6.0"],\n  "version" : "1.5.5"\n}\n', false],
  ];
  for (const [json, replaced] of manifests) {
    lay(json);
    const r = sh([dir, 'pkg'], env);
    assert.strictEqual(r.status, 0, `${json}\n${r.stdout}${r.stderr}`);
    assert.strictEqual(fs.existsSync(path.join(at, 'was-here')), !replaced, `${json}\n${r.stdout}${r.stderr}`);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')).version, '1.5.5');
    if (!replaced) assert.strictEqual(`${r.stdout}${r.stderr}`, '', 'nothing to do is silent');
  }
  // a package that brought its own copies along (npm nests one when versions clash) would bundle those
  lay('{"name":"pkg","version":"1.5.5"}');
  fs.mkdirSync(path.join(at, 'node_modules', 'dep'), { recursive: true });
  assert.strictEqual(sh([dir, 'pkg'], env).status, 0);
  assert.ok(!fs.existsSync(path.join(at, 'node_modules')), 'a nested copy survived');
  // offline with nothing cached: refused, and the wrong one is not taken for right
  lay('{"name":"pkg","version":"1.6.0"}');
  const off = sh([dir, 'pkg'], { CLODE_CACHE: path.join(dir, 'empty'), CLODE_OFFLINE: '1' });
  assert.strictEqual(off.status, 1, `${off.stdout}${off.stderr}`);
  assert.match(off.stderr, /1\.6\.0.*1\.5\.5/s);
});

test('a bundler on disk at another version than the lockfile\'s is replaced, and .bin/esbuild with it', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const scratch = mkdtemp();
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const at = path.join(scratch, 'pub');
  fs.mkdirSync(path.join(at, 'package', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(at, 'package', 'package.json'), '{"name":"@esbuild/linux-x64","version":"2.0.0"}');
  fs.writeFileSync(path.join(at, 'package', 'bin', 'esbuild'), '#!/bin/sh\necho 2.0.0\n', { mode: 0o755 });
  const tgz = path.join(scratch, 'e.tgz');
  assert.strictEqual(spawnSync('sh', ['-c', 'cd "$1" && tar -cf - package | gzip -c > "$2"', 'sh', at, tgz]).status, 0);
  const integrity = `sha512-${require('node:crypto').createHash('sha512').update(fs.readFileSync(tgz)).digest('base64')}`;
  const dir = fixture({ '@esbuild/linux-x64@2.0.0': { integrity } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = fakeCurl(dir, `cp '${tgz}' "$out"`);
  fs.writeFileSync(path.join(dir, 'fakebin', 'uname'), '#!/bin/sh\ncase "$1" in -m) echo x86_64 ;; *) echo Linux ;; esac\n', { mode: 0o755 });
  // npm's layout: the platform package, and .bin/esbuild leading to a copy inside the esbuild package
  const nm = path.join(dir, 'node_modules');
  for (const p of ['@esbuild/linux-x64/bin', 'esbuild/bin', '.bin']) fs.mkdirSync(path.join(nm, p), { recursive: true });
  fs.writeFileSync(path.join(nm, '@esbuild/linux-x64/package.json'), '{"version":"1.0.0"}');
  for (const p of ['@esbuild/linux-x64/bin/esbuild', 'esbuild/bin/esbuild']) fs.writeFileSync(path.join(nm, p), '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 });
  fs.symlinkSync('../esbuild/bin/esbuild', path.join(nm, '.bin/esbuild'));
  const answers = () => spawnSync(path.join(nm, '.bin/esbuild'), ['--version'], { encoding: 'utf8' }).stdout.trim();
  assert.strictEqual(answers(), '1.0.0');
  const r = sh([dir, 'esbuild'], env);
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.strictEqual(answers(), '2.0.0');
  // and again: nothing to do, nothing said, nothing fetched
  const again = sh([dir, 'esbuild'], env);
  assert.deepStrictEqual([again.status, `${again.stdout}${again.stderr}`, fetched(dir).length], [0, '', 1]);
});

// The one thing about this script that is not derived from the lockfile: which
// @esbuild/<os>-<arch> package THIS host wants. A wrong answer must be loud, never a
// silently-different platform's binary.
test('an unmapped host platform is named and refused, never guessed', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dir = fixture({});
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fakebin = path.join(dir, 'bin');
  fs.mkdirSync(fakebin);
  fs.writeFileSync(path.join(fakebin, 'uname'), '#!/bin/sh\nprintf "%s\\n" Plan9\n');
  fs.chmodSync(path.join(fakebin, 'uname'), 0o755);
  const r = sh([dir, 'esbuild'], { PATH: `${fakebin}${path.delimiter}${process.env.PATH}` });
  assert.strictEqual(r.status, 3, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /no esbuild platform package for Plan9/);
  assert.match(r.stderr, /set CLODE_ESBUILD/);
});

// `uname -m` is the machine, which is not everywhere the processor: NetBSD/arm64 says evbarm, illumos and Solaris say
// i86pc, and a 32-bit Linux on a 64-bit ARM says armv8l. What each host answers, and the package that runs there.
// ("evbarm" stopped every engine build on NetBSD/arm64 on 2026-12-27.)
test('each host gets the esbuild for its processor, by whatever name its uname has for it', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const PUBLISHED = ['darwin-arm64', 'darwin-x64', 'freebsd-arm64', 'freebsd-x64', 'linux-arm', 'linux-arm64', 'linux-ia32', 'linux-loong64',
    'linux-mips64el', 'linux-ppc64', 'linux-riscv64', 'linux-s390x', 'linux-x64', 'netbsd-arm64', 'netbsd-x64', 'openbsd-arm64', 'openbsd-x64', 'sunos-x64'];
  const dir = fixture(Object.fromEntries(PUBLISHED.map((p) => [`@esbuild/${p}@1.0.0`, { integrity: 'sha512-AAAA' }])));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fakebin = path.join(dir, 'bin');
  fs.mkdirSync(fakebin);
  // [uname -s, uname -m, uname -p, isainfo -k, the package or null]
  const hosts = [
    ['NetBSD', 'evbarm', 'aarch64', '', 'netbsd-arm64'],
    ['NetBSD', 'evbarm', 'aarch64eb', '', null],     // big-endian: not the same processor to a binary
    ['NetBSD', 'evbarm', 'earmv7hf', '', null],      // esbuild publishes no netbsd-arm
    ['NetBSD', 'amd64', 'x86_64', '', 'netbsd-x64'],
    ['NetBSD', 'i386', 'i386', '', null],            // nor any 32-bit x86 but Linux's
    ['FreeBSD', 'arm64', 'aarch64', '', 'freebsd-arm64'],
    ['FreeBSD', 'amd64', 'amd64', '', 'freebsd-x64'],
    ['OpenBSD', 'arm64', 'aarch64', '', 'openbsd-arm64'],
    ['OpenBSD', 'amd64', 'amd64', '', 'openbsd-x64'],
    ['SunOS', 'i86pc', 'i386', 'amd64', 'sunos-x64'],
    ['SunOS', 'i86pc', 'i386', 'i386', null],
    ['SunOS', 'sun4v', 'sparc', 'sparcv9', null],
    ['Darwin', 'arm64', 'arm', '', 'darwin-arm64'],
    ['Darwin', 'x86_64', 'i386', '', 'darwin-x64'],
    ['Darwin', 'Power Macintosh', 'powerpc', '', null],
    ['Linux', 'x86_64', 'unknown', '', 'linux-x64'],
    ['Linux', 'i686', 'unknown', '', 'linux-ia32'],
    ['Linux', 'aarch64', 'unknown', '', 'linux-arm64'],
    ['Linux', 'armv7l', 'unknown', '', 'linux-arm'],
    ['Linux', 'armv8l', 'unknown', '', 'linux-arm'],
    ['Linux', 'ppc64le', 'unknown', '', 'linux-ppc64'],
    ['Linux', 'ppc64', 'unknown', '', null],
    ['Linux', 'riscv64', 'unknown', '', 'linux-riscv64'],
    ['Linux', 's390x', 'unknown', '', 'linux-s390x'],
    ['Linux', 'loongarch64', 'unknown', '', 'linux-loong64'],
    ['Linux', 'mips64', 'unknown', '', null],        // said by both byte orders, and esbuild has one
  ];
  const got = hosts.map(([s, m, p, k]) => {
    fs.writeFileSync(path.join(fakebin, 'uname'), `#!/bin/sh\ncase "$1" in -s) echo '${s}' ;; -m) echo '${m}' ;; -p) echo '${p}' ;; esac\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(fakebin, 'isainfo'), `#!/bin/sh\n[ "$1" = -k ] && echo '${k}'\n`, { mode: 0o755 });
    const r = sh(['--plan', dir, 'esbuild'], { PATH: `${fakebin}${path.delimiter}${process.env.PATH}` });
    const plan = /^plan @esbuild\/(\S+) /.exec(r.stdout);
    return [s, m, p, k, plan ? plan[1] : r.status === 3 ? null : `exit ${r.status}: ${r.stderr}`];
  });
  assert.deepStrictEqual(got, hosts);
});

// The REAL checkout, planned but not fetched: this is the row that would go red if the
// pinned txiki commit ever stopped declaring one of the packages the gate derives from its
// own src/js/**, which is the one way this whole scheme can quietly stop working.
test('the real pinned checkout can pin every package the gate derives from it', (t) => {
  if (WIN) return t.skip('POSIX sh: scripts/build/provision-bundle-inputs.sh pins the bundle inputs, and no Windows leg runs it');
  const { tjsVendorParentDir } = require('../../scripts/platform-tag.cjs');
  const { requiredPackages, ESBUILD_PIN } = require('../../scripts/build/bundle-inputs-gate.cjs');
  const checkout = path.join(tjsVendorParentDir(), 'txiki.js');
  if (!fs.existsSync(path.join(checkout, 'pnpm-lock.yaml'))) {
    return t.skip(`no vendor checkout at ${checkout}, whose lockfile this row reads — run \`node scripts/build-tjs.cjs --source-only\` once`);
  }
  const names = [...requiredPackages(checkout).needed.keys()];
  assert.ok(names.length >= 7, `the derivation found only ${names.length} packages`);
  const r = sh(['--plan', checkout, 'esbuild', ...names]);
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  const planned = r.stdout.trim().split('\n');
  assert.strictEqual(planned.length, names.length + 1,
    `every name must plan to exactly one pinned tarball:\n${r.stdout}`);
  for (const line of planned) {
    assert.match(line, /^plan \S+ \S+ https:\/\/\S+ sha512-\S+$/, `unpinned plan line: ${line}`);
  }
  // The bundler's pin is ONE pin: ensureEsbuild's literal, bundle-inputs-gate's
  // ESBUILD_PIN, and whatever version the lockfile would actually fetch.
  const esb = planned.find((l) => l.startsWith('plan @esbuild/'));
  assert.strictEqual(`esbuild@${esb.split(' ')[2]}`, ESBUILD_PIN,
    `the lockfile would provision a different esbuild than ${ESBUILD_PIN}:\n${esb}`);
});

// POSIX-sh compatibility, RUN rather than grepped. scripts/build/bootstrap-engine.sh's shape
// guard scans for a list of bashisms; this file's subject has the same audience (alpine
// containers, minimal VM guests) and gets the behavioural version of that check, because
// the failure being guarded against — a construct /bin/sh accepts here and dash does not —
// is one an actual dash run demonstrates and a pattern list only approximates. Skipped, with
// the reason, on a host with no dash; that is a host that cannot ask the question.
test('it behaves identically under dash', (t) => {
  if (WIN) return t.skip('POSIX sh');
  const dash = spawnSync('sh', ['-c', 'command -v dash || true'], { encoding: 'utf8' });
  const bin = dash.stdout.trim();
  if (!bin) return t.skip('no dash on this host — the strictest shell available is /bin/sh');
  const dir = fixture({
    'solo@2.0.0': { integrity: 'sha512-ZZZZ' },
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const underDash = spawnSync(bin, [SH, '--plan', dir, 'solo'], { encoding: 'utf8', env: process.env });
  const underSh = sh(['--plan', dir, 'solo']);
  // 0, not merely equal: two refusals agree too, and this row passed for two weeks on a script that refused everything
  assert.strictEqual(underSh.status, 0, underSh.stderr);
  assert.strictEqual(underDash.status, 0, underDash.stderr);
  assert.strictEqual(underDash.stdout, underSh.stdout,
    `dash and /bin/sh disagree about the same checkout:\n${underDash.stdout}\n${underSh.stdout}`);
});
