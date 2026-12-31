'use strict';
// forced-win32: spawn-injected: on win32 nothing here spawns (the live row skips); the control lays a node_modules and calls the pure notAsPinned
// bundle-inputs-pinned-gates: the packages a source phase left in the vendor checkout are at the versions txiki's
// lockfile pins, with no copies of their own nested inside (esbuild would bundle those). The case it exists for
// (2026-12-27): npm cannot read a pnpm lockfile, and put @jridgewell/sourcemap-codec 1.6.0 where 1.5.5 is pinned, with
// exit 0. The judge is the one that stops a Windows engine build, notAsPinned in scripts/build/provision-bundle-inputs.cjs.
//
// NOT THE BYTES. That judge also compares digests, but npm is what records them, and no npm fills this checkout: the
// digests laid here are the pins' own. The script checks each tarball as it unpacks it, and that npm's digests are
// judged is test/build/provision-bundle-inputs-npm.test.cjs. A package edited in place afterwards is seen by neither.
//
// FLOOR: 7 (the packages src/js/** imports by itself). CONTROL: three pins, one installed at a newer version, as npm
// leaves it, and one with a nested copy. Each is a finding of its own, by the test below.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
const { requiredPackages } = require('../../scripts/build/bundle-inputs-gate.cjs');
const { notAsPinned, planned } = require('../../scripts/build/provision-bundle-inputs.cjs');

// where the checkout is: used here, not judged here, so not required by the literal path that would claim a control for it
const REPO = path.join(__dirname, '..', '..');
const { tjsVendorParentDir } = require(path.join(REPO, 'scripts', 'platform-tag.cjs'));

const CONTROL = [['@jridgewell/sourcemap-codec', '1.5.5'], ['getopts', '2.3.0'], ['uuid', '14.0.0']];

// installed: { package: { version, nested } }, laid in a tree of its own as npm lays them, for the judge to look at.
function scan({ pins, installed }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-inputs-pinned-'));
  try {
    const packages = {};
    for (const [pkg, { version, nested }] of Object.entries(installed)) {
      fs.mkdirSync(path.join(dir, 'node_modules', pkg, ...(nested ? ['node_modules'] : [])), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
      packages[`node_modules/${pkg}`] = { version, integrity: pins.find((p) => p.pkg === pkg).integrity };
    }
    fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages }));
    return { examined: pins.length, findings: notAsPinned(dir, pins).map((w) => `${w.pkg}: pinned at ${w.version}, found ${w.found}`) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const read = () => {
  const checkout = path.join(tjsVendorParentDir(), 'txiki.js');
  if (!fs.existsSync(path.join(checkout, 'pnpm-lock.yaml'))) {
    return { skip: `no vendor checkout at ${checkout}, whose lockfile this reads — run \`node scripts/build-tjs.cjs --source-only\` once` };
  }
  if (process.platform === 'win32') return { skip: 'this reads the lockfile with /bin/sh; on Windows the build itself asks, with the sh that comes with Git' };
  const names = [...requiredPackages(checkout).needed.keys()];
  const pins = planned({ dir: checkout, names, env: process.env, sh: '/bin/sh' });
  const onDisk = (pkg) => {
    const at = path.join(checkout, 'node_modules', pkg);
    let manifest;
    try { manifest = fs.readFileSync(path.join(at, 'package.json'), 'utf8'); } catch { return null; }
    return { version: (/^\s*"version"\s*:\s*"([^"]+)"/m.exec(manifest) || [])[1], nested: fs.existsSync(path.join(at, 'node_modules')) };
  };
  return { pins, installed: Object.fromEntries(names.map((n) => [n, onDisk(n)]).filter(([, v]) => v)) };
};

const control = () => {
  const pins = CONTROL.map(([pkg, version]) => ({ pkg, version, integrity: `sha512-${pkg}@${version}` }));
  const installed = Object.fromEntries(CONTROL.map(([pkg, version]) => [pkg, { version, nested: false }]));
  installed['@jridgewell/sourcemap-codec'].version = '1.6.0';
  installed.getopts.nested = true;
  return { pins, installed };
};

guardTests(defineGuard({
  name: 'bundle-inputs-as-pinned',
  floor: 7,
  read,
  scan,
  control,
}));

test('bundle-inputs-as-pinned: the control fails for both reasons, and for nothing else', () => {
  assert.deepStrictEqual(scan(control()).findings, [
    '@jridgewell/sourcemap-codec: pinned at 1.5.5, found version 1.6.0',
    'getopts: pinned at 2.3.0, found 2.3.0 with packages of its own nested in it',
  ]);
});
