'use strict';
// scripts/build/provision-bundle-inputs.cjs, offline: what the source phase does with the provisioner's
// answer, on both routes. What the script itself does is test/build/provision-bundle-inputs.test.cjs; a real
// npm on the Windows route is test/runtimes/tjs/build-tjs-cold-provision.test.cjs.
//
// THE WINDOWS ROWS ALSO RUN ON WINDOWS, on purpose: the lockfile is read there by the sh that comes
// with Git, and no other test or build outside a release leg asks whether that works.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { provisionWithNpm, gitSh, npmFailure } = require('../../scripts/build/provision-bundle-inputs.cjs');
const { esbuildStatus } = require('../../scripts/build/bundle-inputs-gate.cjs');
const { findTool } = require('../../libexec/clode-hosttools.cjs');

const MODULE = path.join(__dirname, '../..', 'scripts', 'build', 'provision-bundle-inputs.cjs');
const ESB = `@esbuild/${process.platform}-${process.arch}`;
const LOCKED = { [ESB]: '0.28.1', top: '1.0.0', inner: '1.0.0' };
const digest = (pkg, version) => `sha512-${Buffer.from(`${pkg}@${version}`).toString('base64')}`;

// A checkout whose source imports `top`, which depends on `inner`; the lockfile pins both at 1.0.0.
function checkout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-provision-npm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src', 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'js', 'index.js'), "import 'top';\n");
  const q = (k) => `'${k}'`;
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), ["lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:',
    ...[ESB, 'top'].flatMap((n) => [`      ${q(n)}:`, `        specifier: ${LOCKED[n]}`, `        version: ${LOCKED[n]}`]), '', 'packages:', '',
    ...Object.entries(LOCKED).flatMap(([n, v]) => [`  ${q(`${n}@${v}`)}:`, `    resolution: {integrity: ${digest(n, v)}}`, '']), 'snapshots:', '',
    `  ${q(`${ESB}@0.28.1`)}: {}`, '', '  top@1.0.0:', '    dependencies:', '      inner: 1.0.0', '', '  inner@1.0.0: {}', ''].join('\n'));
  return dir;
}

const tarballUrl = (pkg, version) => `https://registry.npmjs.org/${pkg}/-/${pkg.slice(pkg.lastIndexOf('/') + 1)}-${version}.tgz`;
const parseSpec = (s) => {
  const npm = /^https:\/\/registry\.npmjs\.org\/(.+)\/-\/[^/]+-([0-9]+\.[0-9]+\.[0-9]+)\.tgz$/.exec(s);
  if (npm) return [npm[1], npm[2]];
  const at = s.lastIndexOf('@');
  return [s.slice(0, at), s.slice(at + 1)];
};

// npm, played: it installs what it is asked for, and what those depend on at the newest version it knows
// (which is the whole trouble), and it records digests as npm does. `twist` spoils the result.
function fakeNpm(dir, twist = () => {}) {
  const nm = path.join(dir, 'node_modules');
  const calls = [];
  const npm = (args, opts) => {
    assert.deepStrictEqual([args[0], opts.cwd], ['install', dir]);
    const specs = args.slice(1).filter((a) => !a.startsWith('--'));
    calls.push(specs);
    const want = new Map([['inner', '1.9.9'], ...specs.map(parseSpec)]);
    const packages = {};
    for (const [pkg, version] of want) {
      fs.mkdirSync(path.join(nm, pkg), { recursive: true });
      fs.writeFileSync(path.join(nm, pkg, 'package.json'), JSON.stringify({ name: pkg, version, ...(pkg === 'top' ? { dependencies: { inner: '^1.0.0' } } : {}) }));
      packages[`node_modules/${pkg}`] = { version, integrity: digest(pkg, version) };
    }
    const bin = esbuildStatus(dir, {}).lookedIn;
    if (bin) { fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, ''); }
    twist({ nm, packages });
    fs.writeFileSync(path.join(nm, '.package-lock.json'), JSON.stringify({ packages }));
  };
  return { npm, calls };
}
const run = (dir, npm, env = {}) => provisionWithNpm({ dir, npm, findTool, env: { ...process.env, CLODE_ESBUILD: '', CLODE_OFFLINE: '', ...env } });
const versionOf = (dir, pkg) => JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', pkg, 'package.json'), 'utf8')).version;

test('npm is told every bundled package\'s locked version, transitive ones included', (t) => {
  const dir = checkout(t);
  const { npm, calls } = fakeNpm(dir);
  run(dir, npm);
  assert.deepStrictEqual(Object.keys(LOCKED).map((p) => versionOf(dir, p)), Object.values(LOCKED));
  // the first round cannot know `inner` yet; the second asks for all of them again, since npm prunes what it is not asked for
  assert.deepStrictEqual(calls, [
    ['esbuild@0.28.1', tarballUrl(ESB, '0.28.1'), tarballUrl('top', '1.0.0')],
    ['esbuild@0.28.1', tarballUrl(ESB, '0.28.1'), tarballUrl('top', '1.0.0'), tarballUrl('inner', '1.0.0')],
  ]);
  run(dir, () => assert.fail('a checkout that is right needs no npm'));
  // one an older build left is put right
  fs.writeFileSync(path.join(dir, 'node_modules', 'inner', 'package.json'), '{"version":"1.9.9"}');
  run(dir, npm);
  assert.strictEqual(versionOf(dir, 'inner'), '1.0.0');
});

test('anything else than the pinned bytes stops the build, naming the package', (t) => {
  const spoil = {
    'inner: pinned at 1\\.0\\.0, found version 1\\.9\\.9': ({ nm }) => fs.writeFileSync(path.join(nm, 'inner', 'package.json'), '{"version":"1.9.9"}'),
    'top: pinned at 1\\.0\\.0, found 1\\.0\\.0 with digest sha512-other': ({ packages }) => { packages['node_modules/top'].integrity = 'sha512-other'; },
    'top: pinned at 1\\.0\\.0, found 1\\.0\\.0 with digest unrecorded': ({ packages }) => { delete packages['node_modules/top']; },
    'top: .* packages of its own nested': ({ nm }) => fs.mkdirSync(path.join(nm, 'top', 'node_modules', 'inner'), { recursive: true }),
    'inner: .* found nothing': ({ nm }) => fs.rmSync(path.join(nm, 'inner'), { recursive: true }),
    'esbuild: .* no node_modules/\\.bin/esbuild': ({ nm }) => fs.rmSync(path.join(nm, '.bin'), { recursive: true }),
  };
  for (const [says, twist] of Object.entries(spoil)) {
    const dir = checkout(t);
    assert.throws(() => run(dir, fakeNpm(dir, twist).npm), new RegExp(`left something else:[^]*${says}`));
  }
});

test('npm failing stops the build, and a registry out of reach is called that', (t) => {
  const dir = checkout(t);
  const failing = (stderr) => () => { throw Object.assign(new Error('Command failed: npm install'), { stderr }); };
  assert.throws(() => run(dir, failing('npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/top failed\n')),
    /^Error: REGISTRY OUTAGE[^]*npm error code ENOTFOUND/);
  assert.throws(() => run(dir, failing('npm error code ETARGET\nnpm error No matching version found for top@1.0.0\n')),
    /^Error: npm could not install the versions the lockfile pins[^]*ETARGET/);
  assert.match(npmFailure('npm error code E503'), /OUTAGE/);
  assert.doesNotMatch(npmFailure('npm error code E404'), /OUTAGE/);
  assert.throws(() => run(dir, () => assert.fail('asked npm while offline'), { CLODE_OFFLINE: '1' }), /CLODE_OFFLINE=1[^]*top: pinned at 1\.0\.0, found nothing/);
});

test('a lockfile that cannot be read stops the build before npm is asked for anything', (t) => {
  const dir = checkout(t);
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), "lockfileVersion: '12.0'\n");
  assert.throws(() => run(dir, () => assert.fail('npm was asked')), /could not be read out of[^]*lockfileVersion '12\.0'/);
});

test('without sh on PATH, the one beside git is used, and having neither is said', () => {
  const root = path.join(path.sep, 'Git');
  const sh = path.join(root, 'usr', 'bin', 'sh.exe');
  for (const git of [path.join(root, 'cmd', 'git.exe'), path.join(root, 'mingw64', 'bin', 'git.exe')]) {
    assert.strictEqual(gitSh((n) => (n === 'git' ? git : null), (p) => p === sh), sh);
  }
  assert.throws(() => gitSh(() => null, () => false), /no `sh` on PATH and none beside git/);
});

// The POSIX route in a process of its own, with an npm on PATH that must not be touched.
test('a failed provision stops the source phase with the provisioner\'s reason, and npm is not run instead', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX sh');
  const dir = checkout(t);
  const bin = path.join(dir, 'fakebin');
  fs.mkdirSync(bin);
  const curl = (body) => fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\ntouch '${dir}/npm-ran'\n`, { mode: 0o755 });
  const go = (env = {}) => spawnSync(process.execPath, ['-e',
    `require(${JSON.stringify(MODULE)}).provisionBundleInputs({ dir: ${JSON.stringify(dir)}, npm() { throw new Error('npm') } }); console.log('CARRIED ON')`],
  { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLODE_CACHE: path.join(dir, 'cache'), CLODE_ESBUILD: '', CLODE_OFFLINE: '', ...env } });

  curl('echo "curl: (6) Could not resolve host" >&2; exit 6');
  const out = go();
  assert.notStrictEqual(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.match(out.stderr, /REGISTRY OUTAGE[^]*could not be provisioned \(exit 4\)[^]*says nothing about the pin/);

  curl('while [ "$1" != -o ]; do shift; done; echo junk > "$2"');
  const junk = go();
  assert.notStrictEqual(junk.status, 0);
  assert.match(junk.stderr, /does not match the sha512[^]*could not be provisioned \(exit 1\)/);

  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), "lockfileVersion: '12.0'\n");
  const format = go();
  assert.notStrictEqual(format.status, 0);
  assert.match(format.stderr, /lockfileVersion '12\.0'[^]*could not be provisioned/);

  assert.doesNotMatch(`${out.stdout}${junk.stdout}${format.stdout}`, /CARRIED ON/);
  assert.ok(!fs.existsSync(path.join(dir, 'npm-ran')), 'npm was run');
  // offline is not a failure of provisioning: the gate, next, names what is missing
  const off = go({ CLODE_OFFLINE: '1' });
  assert.strictEqual(off.status, 0, off.stderr);
  assert.match(off.stdout, /3 missing|2 missing/);
});
