'use strict';
// scripts/provision-bundle-inputs.sh, offline. The ONLINE half — a genuinely cold vendor
// checkout completing --source-only with no npm and no node — is
// test/build-tjs-cold-provision.test.cjs; this file is everything that can be proven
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

const REPO = path.join(__dirname, '..');
const SH = path.join(REPO, 'scripts', 'provision-bundle-inputs.sh');

// Same wall as test/bootstrap-engine.test.cjs: spawnSync('/bin/sh', ...) on win32 resolves
// to <drive>:\bin\sh and ENOENTs, and no Windows path reaches this script anyway (see the
// scope note in build-tjs.cjs's provisionBundleInputs).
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

// The REAL checkout, planned but not fetched: this is the row that would go red if the
// pinned txiki commit ever stopped declaring one of the packages the gate derives from its
// own src/js/**, which is the one way this whole scheme can quietly stop working.
test('the real pinned checkout can pin every package the gate derives from it', (t) => {
  if (WIN) return t.skip('POSIX sh: scripts/provision-bundle-inputs.sh pins the bundle inputs, and no Windows leg runs it');
  const { tjsVendorParentDir } = require('../scripts/platform-tag.cjs');
  const { requiredPackages, ESBUILD_PIN } = require('../scripts/bundle-inputs-gate.cjs');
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

// POSIX-sh compatibility, RUN rather than grepped. scripts/bootstrap-engine.sh's shape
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
