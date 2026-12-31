'use strict';
require('../../lib/suite-home.cjs').applySuiteHome();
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
const PIN = require(${JSON.stringify(path.join(REPO, 'test', 'lib', 'provider-resolve.cjs'))}).pinnedVersion();
// judgeCells({ rows: ['recipe:A1'] }) in a comment reports nothing
const said = "judgeCells({ rows: ['recipe:B1'] })";
${call}
`;
const scan = (text) => reportedRows([{ file: 'test/x.test.cjs', text }]);
const ids = (r) => Object.keys(r.rows).sort();
// The rows the matrix records when `text` runs as a test file.
const recordedBy = (t, text) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-providers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'x.test.cjs'), text);
  const r = spawnSync(process.execPath, [path.join(dir, 'x.test.cjs')], { encoding: 'utf8', env: { ...process.env, CLODE_MATRIX_OUT: path.join(dir, 'out') } });
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  return fs.existsSync(path.join(dir, 'out')) ? [...new Set(readResults(path.join(dir, 'out')).map((x) => x.row))].sort() : [];
};
const SPEC = (row) => `{ rows: ['${row}'], reference: 'upstream', referenceVersion: PIN, referenceOutput: 'a' }, { reference: () => {}, subject: () => {} }`;

test('the static map says exactly what the matrix records when the provider runs', (t) => {
  const text = PROVIDER("['slash:/status', 'recipe:C5']");
  const recorded = recordedBy(t, text);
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

test('a report made under another name, or not through judgeCells or guardCells, is a finding, never a miss', () => {
  for (const [call, why] of [
    ["const D = require('./matrix/differential.cjs');\nD.judgeCells({ rows: ['recipe:A1'] });", /judgeCells is used .*other than/],
    ["const D = require('./matrix/differential.cjs');\nconst f = D.guardCells;\nf({ rows: ['recipe:A1'] });", /guardCells is used/],
    ["const { judgeCells: j } = require('./matrix/differential.cjs');\nj({ rows: ['recipe:A1'] });", /judgeCells is used/],
    ["const f = judgeCells;\nf({ rows: ['recipe:A1'] });", /judgeCells is used/],
    ["[['recipe:A1']].map(judgeCells);", /judgeCells is used/],
    ["const { reportCell } = require('./matrix/report-cell.cjs');\nreportCell({ row: 'recipe:A1' });", /reportCell is used/],
    ["reportVerdict({ rows: ['recipe:A1'] }, 'match');", /reportVerdict is used/]]) {
    const r = scan(PROVIDER('', call));
    assert.deepStrictEqual(ids(r), [], call);
    assert.ok(r.refused.length >= 1, call);
    assert.match(r.refused[0], why, call);
    assert.match(r.refused[0], /^test\/x\.test\.cjs:\d+: /, call);
  }
  // Said in a comment, a string or a regular expression, the names are no report.
  assert.deepStrictEqual(scan("// D.judgeCells(x)\nconst s = 'D.judgeCells(x)', r = /D\\.judgeCells/;\n"), { rows: {}, refused: [], skipped: [] });
});

test('a row whose only report sits in an always-skipped test is not provided, as the matrix records nothing for it', (t) => {
  const T = "const test = require('node:test');\n";
  const call = (row) => `judgeCells(${SPEC(row)})`;
  const never = [
    `test.skip('x', () => { ${call('recipe:C5')}; });`,
    `test('x', { skip: true }, () => { ${call('recipe:C5')}; });`,
    `const WHY = 'deferred: ' + 'later';\ntest('x', { timeout: 1000, skip: WHY }, () => { ${call('recipe:C5')}; });`,
    `test.describe('x', { skip: 'not now' }, () => { test('y', () => { ${call('recipe:C5')}; }); });`,
    `test('x', async (t) => { await t.test('y', { skip: 1 }, () => { ${call('recipe:C5')}; }); });`];
  for (const body of never) {
    const text = PROVIDER('', T + body);
    const r = scan(text);
    assert.deepStrictEqual([ids(r), r.refused], [[], []], body);
    assert.strictEqual(r.skipped.length, 1, body);
    assert.match(r.skipped[0], /recipe:C5/, body);
  }
  const runs = [
    `test('x', { skip: false }, () => { ${call('recipe:C5')}; });`,
    `const SKIP = process.platform === 'no-such-os' && 'elsewhere';\ntest('x', { skip: SKIP }, () => { ${call('recipe:C5')}; });`,
    `test.todo('x', () => { ${call('recipe:C5')}; });`,
    `test.skip('x', () => { ${call('recipe:C5')}; });\ntest('y', () => { ${call('recipe:C5')}; });`];
  for (const body of runs) assert.deepStrictEqual(ids(scan(PROVIDER('', T + body))), ['recipe:C5'], body);
  // Held to what a run records: every fixture above.
  for (const body of [...never, ...runs]) {
    const text = PROVIDER('', T + body);
    assert.deepStrictEqual(recordedBy(t, text), ids(scan(text)), body);
  }
});
