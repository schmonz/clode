'use strict';
require('./suite-home.cjs').applySuiteHome();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('./guard.cjs');
const G = require('./ci-gates.cjs');
const F = require('./forced-win32.cjs');
const discoverTests = require('./discover-tests.cjs');
const { discoverTestFiles } = require('./guards-population.cjs');
const { OVERRIDES } = require('./file-watchdog.cjs');
const { SKIP_CLASSES } = require('./skip-classes.cjs');
const { NODE_API_PROVIDERS } = require('./fidelity/matrix/rows/node-api.cjs');
const { providerFiles } = require('./ci-matrix-reports.cjs');

const repo = path.dirname(__dirname);
const relative = (f) => path.relative(repo, f).split(path.sep).join('/');
const blocks = () => G.jobBlocks(fs.readFileSync(path.join(repo, G.CI), 'utf8'));

// Keep multiplicity. Substituting another copy of a neighbour preserves a file count.
function compare(lane, expected, actual) {
  const delta = new Map();
  for (const f of expected) delta.set(f, (delta.get(f) || 0) + 1);
  for (const f of actual) delta.set(f, (delta.get(f) || 0) - 1);
  return [...delta].filter(([, n]) => n).map(([f, n]) => `${lane}: ${n > 0 ? 'missing' : 'extra'} ${f}`);
}

function scan({ files, lanes, references }) {
  const findings = lanes.flatMap(([lane, expected, actual]) => compare(lane, expected, actual));
  const known = new Set(files);
  for (const [source, file] of references) if (!known.has(file)) findings.push(`${source}: unknown ${file}`);
  return { findings, examined: files.length };
}

function read(ci = blocks()) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'test'],
    { cwd: repo, encoding: 'utf8' }).split('\0').filter((f) => f.endsWith('.test.cjs') && !/\/(?:\.|fixtures\/|node_modules\/)/.test(f));
  const lanes = [
    ['suite', files, discoverTests(__dirname).map(relative)],
    ['forced Windows inputs', files, F.discover(__dirname).map(relative)],
    ['guard population', files, discoverTestFiles(__dirname).map(relative)],
  ];
  const shims = files.filter((f) => /^test\/(?:shim\/)?node-shim-/.test(f) && !f.includes('node-shim-tty'));
  for (const id of ['node-shim-oracle', 'node-shim-oracle-darwin']) {
    lanes.push([id, shims, shims.filter((f) => G.names(ci.get(id), f))]);
    lanes.push([id + ' manifest', shims, shims.filter((f) => G.FILES[f]?.jobs.includes(id))]);
  }
  const providers = providerFiles();
  const references = [
    ...Object.keys(OVERRIDES).map((f) => ['watchdog', f]),
    ...SKIP_CLASSES.flatMap((s) => (s.coveredBy || []).map(({ job, file }) => [job, file])),
    ...require('../scripts/lib/rig-run.mjs').FILES.map((f) => ['rig', f]),
  ];
  lanes.push(['matrix', NODE_API_PROVIDERS, NODE_API_PROVIDERS.filter((f) => providers.includes(f))]);
  for (const { platform, id, job } of G.JOBS.filter((j) => j.platform)) {
    const guest = G.platformBlock(ci.get(job), platform);
    const expected = Object.keys(G.FILES).filter((f) => G.FILES[f].jobs.includes(id));
    // Only inspect the reporter commands. The OpenBSD path is also in a shell condition.
    const commands = guest.replace(/\\\r?\n/g, ' ').split('\n').filter((line) => line.includes('--test-reporter=./test/cell-reporter.mjs'));
    lanes.push([id, expected, commands.flatMap((line) => line.match(/test\/[\w./-]+\.test\.cjs/g) || [])]);
  }
  return { files, lanes, references };
}

guardTests(defineGuard({
  name: 'test-layout',
  read, scan,
  control: () => ({ files: ['a', 'b'], lanes: [['suite', ['a', 'b'], ['a', 'a']]], references: [] }),
}));

test('nested tests enter discovery, including both shim oracles, without their fixtures', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'test');
  const files = ['node-shim-flat.test.cjs', 'shim/node-shim-nested.test.cjs', 'runtimes/tjs/deep.test.cjs'];
  for (const file of [...files, 'shim/fixtures/sample.test.cjs', 'shim/node_modules/pkg.test.cjs', '.cache/hide.test.cjs', 'shim/._bad.test.cjs']) {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, '');
  }
  for (const discover of [F.discover, discoverTestFiles, discoverTests]) {
    assert.deepEqual(discover(dir).sort(), files.map((f) => path.join(dir, f)).sort());
  }
  assert.deepEqual(G.shimOracleFiles(root), files.slice(0, 2).map((f) => 'test/' + f));
});

for (const id of ['node-shim-oracle', 'node-shim-oracle-darwin']) {
  test(id + ' includes nested shims and retains its glob exclusions', () => {
    const block = blocks().get(id);
    assert.ok(G.names(block, 'test/shim/node-shim-nested.test.cjs'));
    assert.ok(!G.names(block, 'test/shim/node-shim-tty-nested.test.cjs'));
    assert.ok(!G.names(block, 'test/shim/fixtures/node-shim-sample.test.cjs'));
  });
}

test('a stale BSD guest selector fails even when another job names the right file', () => {
  const ci = blocks();
  const job = 'bsd-x64-blink';
  ci.set(job, ci.get(job).replace(/fstat: \S+/, 'fstat: test/stale.test.cjs'));
  assert.ok(scan(read(ci)).findings.some((f) => f.includes('openbsd-x64-blink: extra test/stale.test.cjs')));
});

test('dropping a real forced Windows selection fails the same comparison', () => {
  const selected = F.forcedWin32Files(F.discover(__dirname)).map(relative);
  assert.ok(selected.length);
  assert.deepEqual(compare('forced', selected, selected.slice(1)), ['forced: missing ' + selected[0]]);
});
