'use strict';
require('./lib/suite-home.cjs').applySuiteHome();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('./guard.cjs');
const G = require('./ci-gates.cjs');
const F = require('./lib/forced-win32.cjs');
const discoverTests = require('./lib/discover-tests.cjs');
const { discoverTestFiles } = require('./lib/guards-population.cjs');
const { OVERRIDES } = require('./lib/file-watchdog.cjs');
const { SKIP_CLASSES } = require('./skip-classes.cjs');
const { NODE_API_PROVIDERS } = require('./fidelity/matrix/rows/node-api.cjs');
const { providerFiles } = require('./lib/ci-matrix-reports.cjs');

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

// Expand the two jobs' FILES assignments as data. Keep each glob and each
// literal separate, including overlaps. Never evaluate workflow shell text.
function shimSelections(block, files, darwin = false) {
  const login = 'test/e2e/borrowed-login.test.cjs';
  let excluded = false;
  const selected = [];
  const globs = [];
  for (const line of block.split('\n').map((s) => s.trim())) {
    if (!line.startsWith('FILES=')) continue;
    const loop = /^FILES=\$\(for f in ([\w.* /-]+); do if \[ -f "\$f" \]; then echo "\$f"; fi; done \| grep -vE "\$EXCLUDE"\)$/.exec(line);
    if (loop) {
      if (globs.length) throw new Error('second shim FILES assignment would overwrite previous selections');
      globs.push(...loop[1].split(/\s+/));
      continue;
    }
    if (!globs.length) throw new Error('shim FILES used before its glob assignment');
    const append = /^FILES="\$FILES ([\w. /-]+)"$/.exec(line);
    if (append) selected.push(...append[1].split(/\s+/));
    else if (line === 'FILES="$FILES $(node test/lib/platform-only.cjs darwin)"') {
      selected.push(...require('./lib/platform-only.cjs').filesOnlyOn('darwin'));
    } else if (line === `FILES=$(printf '%s\\n' $FILES | grep -vx '${login}')`) {
      const index = selected.indexOf(login);
      if (index < 0 || excluded) throw new Error('misplaced borrowed-login exclusion');
      selected.splice(index, 1);
      excluded = true;
    } else {
      throw new Error('unrecognised shim selection: ' + line);
    }
  }
  if (darwin && (!excluded || selected.includes(login))) throw new Error('missing borrowed-login exclusion');
  for (const glob of globs) {
    const root = /^(test\/(?:shim\/)?)node-shim-\*\.test\.cjs$/.exec(glob);
    if (!root) continue; // The glob roots comparison reports unknown tokens.
    selected.push(...files.filter((f) => f.startsWith(root[1] + 'node-shim-')
      && !f.slice(root[1].length).includes('/') && !/node-shim-tty|node-shim-agentic/.test(f)));
  }
  return { globs, selected: selected.filter((f) => /\/node-shim-[^/]*\.test\.cjs$/.test(f)) };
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
    const block = ci.get(id);
    const { globs, selected } = shimSelections(block, files, id.endsWith('-darwin'));
    lanes.push([id + ' glob roots', ['test/shim/node-shim-*.test.cjs'], globs]);
    const exclusions = [...block.matchAll(/^\s*EXCLUDE='([^']+)'/gm)].map((m) => m[1]);
    lanes.push([id + ' exclusions', ['node-shim-tty|node-shim-agentic'], exclusions]);
    const manifest = Object.keys(G.FILES).filter((f) => /\/node-shim-[^/]*\.test\.cjs$/.test(f) && G.FILES[f].jobs.includes(id));
    lanes.push([id, manifest, selected]);
    lanes.push([id + ' manifest', shims, manifest.filter((f) => !f.includes('node-shim-tty'))]);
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
  test(id + ' rejects a repeated shim glob and an extra named shim', () => {
    const ci = blocks();
    const block = ci.get(id);
    const named = G.shimOracleFiles(repo).find((f) => !f.includes('agentic'));
    const glob = path.posix.dirname(named) + '/node-shim-*.test.cjs';
    ci.set(id, block.replace(glob, glob + ' ' + glob));
    assert.ok(scan(read(ci)).findings.includes(id + ': extra ' + named));
    ci.set(id, block.replace('FILES="$FILES ', 'FILES="$FILES ' + named + ' '));
    assert.ok(scan(read(ci)).findings.includes(id + ': extra ' + named));
  });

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

test('an append before the shim glob assignment would be lost', () => {
  const block = blocks().get('node-shim-oracle');
  const append = block.split('\n').find(line => line.trim().startsWith('FILES="$FILES '));
  assert.ok(append);
  assert.throws(() => shimSelections(append + '\n' + block.replace(append, ''), []), /before.*assignment/);
});

test('Darwin platform discovery leaves nested fixtures out', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-discovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const part of ['nested', 'nested/fixtures']) {
    const dest = path.join(dir, 'test', part);
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'row.test.cjs'), "only" + "On('darwin', 'sample')");
  }
  assert.deepEqual(require('./lib/platform-only.cjs').filesOnlyOn('darwin', dir), ['test/nested/row.test.cjs']);
});

test('the Darwin list excludes borrowed login only after appending platform tests', () => {
  const block = blocks().get('node-shim-oracle-darwin');
  const filter = block.split('\n').find(line => line.includes('grep -vx') && line.includes('borrowed-login'));
  assert.ok(filter);
  const removed = block.replace(filter, '');
  const earlier = removed.replace('FILES="$FILES $(node', filter + '\nFILES="$FILES $(node');
  const stale = block.replace(filter, filter.replace('/e2e/', '/other/'));
  for (const bad of [removed, earlier, stale]) {
    assert.throws(() => shimSelections(bad, [], true), /borrowed-login/);
  }
});
