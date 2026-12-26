'use strict';
require('../../suite-home.cjs').applySuiteHome();
// The fidelity ledger (floor.cjs), held to the matrix it is computed from: the same records in, the same cells out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const F = require('./floor.cjs');
const { aggregate, cellKey, FIRST_RING } = require('./model.cjs');
const { defineGuard, guardTests } = require('../../guard.cjs');
const { discoverFilesByExt } = require('../../source-scan.cjs');
const { publishedRunTargets } = require('../../../scripts/tjs-legs.mjs');
const REPO = path.resolve(__dirname, '..', '..', '..');
const SELF = 'test/fidelity/matrix/floor.test.cjs';

const NOW = { engine: 'e', quaude: 'q', drivers: 'd' };
const rec = (id, platform, o = {}) => ({ row: `recipe:${id}`, subject: 'quaude', platform, verdict: 'match', reference: 'upstream',
  identity: { ...NOW }, driverFiles: ['test/x.test.cjs'], date: '2026-12-26T00:00:00Z', source: 'ci:1:suite', ...o });
const FLOOR = ['A1', 'B1', 'B4', 'C1', 'D1', 'G7'];
const six = (platform, o) => FLOOR.map((id) => rec(id, platform, o));
const input = (results, named = {}) => ({ results, identityNow: NOW, named });
const at = (rt, results, named) => { const { tier, green, missing, red } = F.ledger(input(results, named)).find((r) => r.runTarget === rt); return { tier, green, missing, red }; };

test('the floor is six recipe rows, and each is a row of the matrix', () => {
  assert.deepStrictEqual(F.FLOOR_ROWS, FLOOR.map((id) => `recipe:${id}`));
  const golden = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, 'rows-golden.json'), 'utf8')).rows);
  for (const r of F.FLOOR_ROWS) assert.ok(golden.has(r), r);
});

test('every cell the ledger reads is the matrix\'s cell for the same records', () => {
  const results = [...six('darwin-arm64'), rec('A1', 'netbsd-arm64'), rec('B1', 'netbsd-arm64', { verdict: 'diverge' }),
    rec('C1', 'netbsd-arm64', { identity: { ...NOW, engine: 'old' } }), rec('D1', 'haiku-x64'), ...six('darwin-x64-10.9')];
  const m = aggregate({ rows: F.FLOOR_ROWS, platforms: [...new Set(publishedRunTargets().map(F.platformOf))], subjects: ['quaude'],
    results, identityNow: NOW, named: new Map(), notTarget: () => null });
  const rows = F.ledger(input(results));
  assert.deepStrictEqual(rows.map((r) => r.runTarget), publishedRunTargets());
  for (const r of rows) {
    const state = (row) => m.cells.get(cellKey({ row, subject: 'quaude', platform: F.platformOf(r.runTarget) })).state;
    assert.deepStrictEqual(r.green, F.FLOOR_ROWS.filter((x) => state(x) === 'green'), r.runTarget);
    assert.deepStrictEqual(r.red, F.FLOOR_ROWS.filter((x) => state(x) === 'red'), r.runTarget);
    assert.deepStrictEqual([...r.green, ...r.missing].sort(), [...F.FLOOR_ROWS].sort());
  }
});

test('tier 1 is all six green, computed: one missing, red, stale or merely named is tier 0', () => {
  assert.strictEqual(at('darwin-arm64', six('darwin-arm64')).tier, 1);
  const but = (o) => at('darwin-arm64', [...six('darwin-arm64').slice(1), ...(o ? [rec('A1', 'darwin-arm64', o)] : [])]);
  assert.deepStrictEqual(but(null), { tier: 0, green: F.FLOOR_ROWS.slice(1), missing: ['recipe:A1'], red: [] });
  assert.deepStrictEqual(but({ verdict: 'diverge' }).red, ['recipe:A1']);
  assert.strictEqual(but({ verdict: 'diverge' }).tier, 0);
  assert.strictEqual(but({ identity: { ...NOW, quaude: 'old' } }).tier, 0);
  const named = at('darwin-arm64', [...six('darwin-arm64').slice(1), rec('A1', 'darwin-arm64', { verdict: 'diverge', detail: 'known' })],
    { 'recipe:A1': { because: 'x', matches: 'known' } });
  assert.deepStrictEqual([named.tier, named.missing, named.red], [0, ['recipe:A1'], []]);
});

test('no evidence is inherited: another subject\'s, a sibling\'s and another host\'s rows count for nobody else', () => {
  assert.strictEqual(at('darwin-arm64', six('darwin-arm64', { subject: 'naude' })).tier, 0);
  const rows = F.ledger(input(six('cosmo-linux-x86-64')));
  assert.deepStrictEqual(rows.filter((r) => r.green.length).map((r) => [r.runTarget, r.tier]), [['cosmo-linux-x86-64', 1]]);
});

test('a run-target reads its own platform\'s cells: darwin-x64 is measured on Mavericks, every other by its own name', () => {
  for (const rt of publishedRunTargets()) assert.strictEqual(F.platformOf(rt), rt === 'darwin-x64' ? 'darwin-x64-10.9' : rt);
  assert.ok(FIRST_RING.includes(F.platformOf('darwin-x64')));
  assert.strictEqual(at('darwin-x64', six('darwin-x64-10.9')).tier, 1);
});

// What the tree's committed records support today: no provider reports a floor row yet (audit.test.cjs UNREPORTED), so
// no run-target has one green. A recording that changes this is a change someone means, and edits it here.
test('the committed records alone put every run-target at tier 0, with no floor row green', () => {
  const rows = F.ledger(F.ledgerInputs({ resultsDir: null }));
  assert.ok(rows.length >= 47, `${rows.length} run-targets`);
  assert.deepStrictEqual(rows.filter((r) => r.tier !== 0 || r.green.length || r.red.length), []);
});

test('the report prints what the ledger computed, from the matrix\'s results, and always exits 0', (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'floor-ledger-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { identityFor } = require('./report-cell.cjs');
  const identity = identityFor(['test/fidelity/slash-command-diff.test.cjs']);
  fs.writeFileSync(path.join(dir, 'x.jsonl'), `${FLOOR.slice(0, 5).map((id) => JSON.stringify(rec(id, 'freebsd-amd64', { identity, driverFiles: ['test/fidelity/slash-command-diff.test.cjs'] }))).join('\n')}\n`);
  const run = (d) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'fidelity-ledger.mjs')], { encoding: 'utf8',
    env: { ...process.env, CLODE_MATRIX_RESULTS: d } });
  const r = run(dir);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ {2}freebsd-amd64 +floor 5\/6 \(A1,B1,B4,C1,D1\) {2}missing G7$/m);
  assert.match(r.stdout, /^0 of \d+ run-targets are tier 1 or better\.$/m);
  assert.match(r.stdout, /^1 of \d+ run-targets have any floor row green/m);
  const none = run('');
  assert.strictEqual(none.status, 0, none.stderr);
  assert.match(none.stdout, /CLODE_MATRIX_RESULTS/, 'without collected results it says the records it lacks');
});

// RESULTS.md is the hand-written ledger this replaced. It is kept for what it says of the past, so nothing may add to it
// or read it: a row typed there would be a result the matrix does not have. (A `'<path>': <n>` table that counts a word
// in tracked files reads no result.)
const FROZEN_BODY = 'c3aae1057915e8709c203b50a294221e7bd9f836233b77ab92a0a5b7a79b8c43';
const MAY_NAME_IT = {
  'scripts/tjs-legs.mjs': 'the old ledger functions, which nothing calls',
};
guardTests(defineGuard({
  name: 'results-md-is-frozen',
  floor: 500,
  read: () => ({ text: fs.readFileSync(path.join(REPO, 'test/fidelity/RESULTS.md'), 'utf8'),
    sources: ['scripts', 'test', 'libexec'].flatMap((d) => discoverFilesByExt(path.join(REPO, d), ['.cjs', '.mjs', '.js']))
      .map((f) => ({ file: path.relative(REPO, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') })) }),
  scan: ({ text, sources }) => {
    const findings = [];
    const at = text.indexOf('\nDated rows from');
    if (!/FROZEN 2026-12-26[\s\S]*fidelity[\s>]+matrix[\s\S]*node scripts\/fidelity-matrix\.mjs/.test(text.slice(0, Math.max(at, 0)))) {
      findings.push('RESULTS.md no longer opens by saying it is frozen and that the fidelity matrix has the results');
    }
    if (crypto.createHash('sha256').update(text.slice(Math.max(at, 0))).digest('hex') !== FROZEN_BODY) {
      findings.push('RESULTS.md changed below its header: it is frozen. A result is a cell a test reports (test/fidelity/PLATFORMS.md, Result recording)');
    }
    for (const s of sources) {
      if (s.file !== SELF && !MAY_NAME_IT[s.file] && /['"`][^'"`\n]*\bRESULTS\.md['"`](?!: \d)/.test(s.text)) findings.push(`${s.file} names RESULTS.md as a path: it is frozen, read the matrix (test/fidelity/matrix/floor.cjs)`);
    }
    return { findings, examined: sources.length };
  },
  control: () => ({ text: '# Fidelity Results\n\nDated rows from\n| 2027-01-01 | darwin-arm64 | A1 | quaude | 1 | pass | typed |\n',
    sources: [{ file: 'scripts/x.mjs', text: "readFileSync('test/fidelity/RESULTS.md')" }] }),
}));
