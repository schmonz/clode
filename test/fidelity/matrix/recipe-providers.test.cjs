'use strict';
require('../../suite-home.cjs').applySuiteHome();
// The static map of which test reports which row (recipe-providers.cjs), held to what the matrix records when a provider runs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { reportedRows } = require('./recipe-providers.cjs');
const { readResults } = require('./report-cell.cjs');
const REPO = path.resolve(__dirname, '..', '..', '..');

const PROVIDER = (rows, call = `judgeCells({ rows: ${rows}, reference: 'upstream', referenceVersion: PIN, referenceOutput: 'a' }, { reference: () => {}, subject: () => {} });`) => `
const { judgeCells, guardCells } = require(${JSON.stringify(path.join(__dirname, 'differential.cjs'))});
const PIN = require(${JSON.stringify(path.join(REPO, 'test', 'provider-resolve.cjs'))}).pinnedVersion();
// judgeCells({ rows: ['recipe:A1'] }) in a comment reports nothing
const said = "judgeCells({ rows: ['recipe:B1'] })";
${call}
`;
const scan = (text) => reportedRows([{ file: 'test/x.test.cjs', text }]);
const ids = (r) => Object.keys(r.rows).sort();

test('the static map says exactly what the matrix records when the provider runs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-providers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const text = PROVIDER("['slash:/status', 'recipe:C5']");
  fs.writeFileSync(path.join(dir, 'x.test.cjs'), text);
  const r = spawnSync(process.execPath, [path.join(dir, 'x.test.cjs')], { encoding: 'utf8', env: { ...process.env, CLODE_MATRIX_OUT: path.join(dir, 'out') } });
  assert.strictEqual(r.status, 0, r.stderr);
  const recorded = [...new Set(readResults(path.join(dir, 'out')).map((x) => x.row))].sort();
  assert.deepStrictEqual(recorded, ['recipe:C5', 'slash:/status']);
  assert.deepStrictEqual(ids(scan(text)), recorded);
});

test('the static map follows a spec made by a function, and refuses rows it cannot read', () => {
  const made = scan(PROVIDER('', "const S = (n) => ({ subject: n, rows: ['recipe:D6'] });\nguardCells(S('naude'));"));
  assert.deepStrictEqual([ids(made), made.refused], [['recipe:D6'], []]);
  for (const call of ['judgeCells({ rows: ROWS });', 'judgeCells({ rows: [`recipe:${x}`] });', 'judgeCells({ rows: [...ROWS] });',
    'judgeCells(spec);', 'judgeCells({ subject: 1 });', 'judgeCells({ rows: [] });']) {
    const r = scan(PROVIDER('', call));
    assert.deepStrictEqual(ids(r), [], call);
    assert.strictEqual(r.refused.length, 1, call);
    assert.match(r.refused[0], /test\/x\.test\.cjs:\d+: .*string literals/, call);
  }
});
