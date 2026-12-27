'use strict';
// forced-win32: spawn-injected: on win32 nothing here spawns (the live row skips); the control lays a node_modules and calls the pure notAsPinned
// bundle-inputs-pinned-gates: the build gate in scripts/provision-bundle-inputs.cjs, which stops a Windows engine
// build when npm left another version, or other bytes, of a bundled package than txiki's lockfile pins. The case it
// exists for (2026-12-27): npm cannot read a pnpm lockfile, and put @jridgewell/sourcemap-codec 1.6.0 where 1.5.5 is
// pinned, with exit 0. It judges the packages a source phase left in the vendor checkout.
//
// FLOOR: 7 (the packages src/js/** imports by itself). CONTROL: three pins, one of them installed at a newer version,
// its digest right for that version, as npm leaves it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
const { requiredPackages } = require('../../scripts/bundle-inputs-gate.cjs');
const { notAsPinned, planned } = require('../../scripts/provision-bundle-inputs.cjs');

// where the checkout is: used here, not judged here, so not required by the literal path that would claim a control for it
const REPO = path.join(__dirname, '..', '..');
const { tjsVendorParentDir } = require(path.join(REPO, 'scripts', 'platform-tag.cjs'));

const CONTROL = [['@jridgewell/sourcemap-codec', '1.5.5'], ['getopts', '2.3.0'], ['uuid', '14.0.0']];

// The packages laid as npm lays them, each with the digest of what is there: the pin's own when it is the pinned one.
function scan({ pins, installed }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-inputs-pinned-'));
  try {
    const packages = {};
    for (const [pkg, version] of Object.entries(installed)) {
      fs.mkdirSync(path.join(dir, 'node_modules', pkg), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
      const pin = pins.find((p) => p.pkg === pkg);
      packages[`node_modules/${pkg}`] = { version, integrity: pin.version === version ? pin.integrity : `sha512-${pkg}@${version}` };
    }
    fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages }));
    return { examined: pins.length, findings: notAsPinned(dir, pins).map((w) => `${w.pkg}: pinned at ${w.version}, found ${w.found}`) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const read = () => {
  if (process.platform === 'win32') return { skip: 'no Windows job has a vendor checkout; the build itself asks there' };
  const checkout = path.join(tjsVendorParentDir(), 'txiki.js');
  if (!fs.existsSync(path.join(checkout, 'pnpm-lock.yaml'))) {
    return { skip: `no vendor checkout at ${checkout}, whose lockfile this reads — run \`node scripts/build-tjs.cjs --source-only\` once` };
  }
  const names = [...requiredPackages(checkout).needed.keys()];
  const pins = planned({ dir: checkout, names, env: process.env, sh: '/bin/sh' });
  const version = (pkg) => {
    try { return (/^\s*"version"\s*:\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(checkout, 'node_modules', pkg, 'package.json'), 'utf8')) || [])[1]; } catch { return undefined; }
  };
  return { pins, installed: Object.fromEntries(names.map((n) => [n, version(n)]).filter(([, v]) => v)) };
};

guardTests(defineGuard({
  name: 'bundle-inputs-as-pinned',
  floor: 7,
  read,
  scan,
  control() {
    const pins = CONTROL.map(([pkg, version]) => ({ pkg, version, integrity: `sha512-${pkg}@${version}` }));
    return { pins, installed: { ...Object.fromEntries(CONTROL), '@jridgewell/sourcemap-codec': '1.6.0' } };
  },
}));
