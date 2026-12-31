'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('./guard.cjs');

const REPO = path.resolve(__dirname, '..');
const anchors = `
  build-blink.sh build-naude.mjs build-scratch.cjs build-tjs.cjs canonical-name.cjs
  engine-recipe.cjs merge-step.mjs platform-tag.cjs runtime-patches.mjs sea-sign.cjs
  stage0.mjs tar-pack.cjs tjs-legs.mjs
  cosmo.toolchain.cmake darwin-ppc.toolchain.cmake darwin-x64.toolchain.cmake
  darwin-x86.toolchain.cmake linux-riscv64.toolchain.cmake linux-s390x.toolchain.cmake
  netbsd.toolchain.cmake
`.trim().split(/\s+/);

// Temporary flat names. Delete each line group when its job moves.
const pending = {
  build: `
    ar-determinism.cjs bootstrap-engine.manifest.json bootstrap-engine.sh build-clode-main.mjs
    build-depscan.cjs build-graph.cjs build-runner.cjs build-tjs-boot.sh bundle-inputs-gate.cjs
    ccache-launcher.cjs cosmocc-pin.cjs depscan-verdict.cjs engine-api-floor.cjs
    engine-patch-base.cjs fetch-musl-loader.sh file-prefix-map.cjs oracle-native-version.cjs
    patch-hunks.cjs provision-bundle-inputs.cjs provision-bundle-inputs.sh tjs-source-reset.cjs`,
  ci: `
    cell-profile-diff.cjs changed-paths.mjs check-guest-versions.mjs ci-ccache.sh engine-test.mjs
    every-carve.mjs fidelity-ledger.mjs fidelity-matrix-record.mjs fidelity-matrix.mjs
    guest-packages-check.mjs guest-pkg-closure.sh judge-gates.cjs netbsd-arm64-evidence.mjs
    renovate-health.mjs runner-labels.cjs suite-rows.cjs upstream-drift-check.mjs`,
  gen: `
    extract-cacert-pem.mjs gen-crypto-constants.mjs gen-node-constants.mjs gen-rg-regex-data.cjs
    gen-rg-regex-oracle.cjs gen-rg-types.cjs gen-unicode-data.cjs render-build-graph.cjs
    unicode-inputs.json`,
  lib: `
    elf-machine.cjs macho-floor.cjs sha256-field.sh`,
  probe: `
    apicheck.mjs baude-soak.sh bc-le-gate.mjs bundle-shape.mjs carve-probe.mjs darwin-oracle.sh
    exec-probe.mjs find-provider.mjs first-run.mjs floor-probe.mjs linux-oracle.sh
    m3-live-roundtrip.sh make-min-provider.cjs mcp-transport-probe.mjs paint-differential.cjs
    probe-run-preload.cjs probe-run.mjs record-provider.mjs rg-inventory.mjs spawn-cost-probe.mjs
    stage-provider.mjs text-differential.cjs tui-probe.mjs`,
  release: `
    build-templates-manifest.mjs floored-asset-name.cjs pin-refresh.cjs templates-drift.mjs
    trust-key.cjs upstream-release-notes.mjs`,
};

const flat = new Set([...anchors, ...Object.values(pending).join(' ').trim().split(/\s+/)]);
const jobs = /^(?:build|ci|gen|lib|probe|release|cmake|cosmo-compat)\//;
const required = [...anchors, 'bootstrap-engine.sh', 'bootstrap-engine.manifest.json'];

function scan({ scripts, actions }) {
  const findings = [];
  for (const name of scripts) {
    if (!flat.has(name) && !jobs.test(name)) findings.push(`unclassified scripts/${name}`);
  }
  for (const name of required) {
    if (!scripts.has(name)) findings.push(`missing scripts/${name}`);
  }

  // A leftover untracked file must never satisfy a composite action in a clean checkout.
  let examined = 0;
  for (const [file, yaml] of actions) {
    for (const [, name] of yaml.matchAll(/\bscripts\/([\w./-]+\.(?:[cm]?js|sh|py|json|cmake))\b/g)) {
      examined++;
      if (!scripts.has(name)) findings.push(`${file}: missing scripts/${name}`);
    }
  }
  return { findings, examined, note: `${scripts.size} scripts, ${actions.length} composite actions` };
}

function read() {
  const files = execFileSync('git', ['ls-files', '-z', 'scripts', '.github/actions'],
    { cwd: REPO, encoding: 'utf8' }).split('\0').filter(Boolean);
  const scripts = new Set();
  const actions = [];
  for (const file of files) {
    const full = path.join(REPO, file);
    if (file.startsWith('scripts/')) {
      if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) scripts.add(file.slice('scripts/'.length));
    } else if (/\.ya?ml$/.test(file)) actions.push([file, fs.readFileSync(full, 'utf8')]);
  }
  return { scripts, actions };
}

function control() {
  const scripts = new Set(required);
  scripts.delete('stage0.mjs');
  scripts.delete('bootstrap-engine.sh');
  scripts.add('new.sh');
  scripts.add('misc/stray.cjs');
  scripts.add('ci/nested.mjs');
  return { scripts, actions: [['.github/actions/example/action.yml',
    'run: |\n  node scripts/ci/nested.mjs\n  node scripts/nested.mjs\n  node scripts/ci/removed.mjs\n']] };
}

test('reject an unclassified root script, a missing bootstrap and a stale composite action path', () => {
  assert.deepEqual(scan(control()).findings, [
    'unclassified scripts/new.sh',
    'unclassified scripts/misc/stray.cjs',
    'missing scripts/stage0.mjs',
    'missing scripts/bootstrap-engine.sh',
    '.github/actions/example/action.yml: missing scripts/nested.mjs',
    '.github/actions/example/action.yml: missing scripts/ci/removed.mjs',
  ]);
});

// 89 literal references across five actions. Reading only build-leg would leave 77.
guardTests(defineGuard({ name: 'layout-scripts', read, scan, control, floor: 80 }));
