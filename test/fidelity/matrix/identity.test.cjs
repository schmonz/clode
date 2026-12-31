'use strict';
// identity.test.cjs — WHAT MAKES A RECORDED CELL STALE, on the real tree.
//
// WHY. A box CI cannot drive (NetBSD, Mavericks, the user's own Mac) records its cells once, and they count until their
// identity moves (model.cjs isStale). So the identity must move for everything the measured product is made of, or a green
// outlives the thing it measured (a dependency bump that automerges is such a change), and must NOT move for the matrix's
// own ledger: blessing a green, naming a divergence or adding a row would stale the very cells it is about.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../../../scripts/lib/evidence-inputs.cjs');
const { identityOfRecord } = require('./gate.cjs');
const { isStale } = require('./model.cjs');
const { pinnedNode, LEDGER_FILES } = require('./ledger-files.cjs');
const { reportCell, readResults } = require('./report-cell.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-identity-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// A tree with a one-line stand-in for every input a subject declares, so that one of them can be edited.
function treeOf(t, inputs) {
  const root = tmp(t);
  for (const f of inputs) {
    const p = path.join(root, ...(f === 'libexec' ? 'libexec/x.cjs' : f).split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'before\n');
  }
  return root;
}

test('every manifest and lock a quaude is built from moves its identity: deps/claude is embedded, deps/clode compiles it', (t) => {
  const inputs = E.SUBJECT_INPUTS.quaude;
  const root = treeOf(t, inputs);
  for (const f of ['deps/claude/package.json', 'deps/claude/package-lock.json', 'deps/clode/package.json', 'deps/clode/package-lock.json']) {
    assert.ok(fs.existsSync(path.join(REPO, f)), `${f} is in the tree`);
    const before = E.treeHash(root, inputs);
    fs.writeFileSync(path.join(root, f), 'after\n');
    assert.notEqual(E.treeHash(root, inputs), before, `${f} changed, and the identity did not`);
  }
});

test('the identity is of the record\'s own subject: what only naude is made of stales no quaude cell', () => {
  const q = E.evidenceInputs(REPO, [], 'quaude'), n = E.evidenceInputs(REPO, [], 'naude');
  assert.deepEqual(Object.keys(q), ['engine', 'quaude', 'drivers']);
  assert.deepEqual(Object.keys(n), ['engine', 'naude', 'drivers']);
  assert.deepEqual(E.evidenceInputs(REPO, []), q, 'quaude by default');
  for (const f of ['scripts/build-naude.mjs', 'deps/clode/node-pin.json']) {
    assert.ok(E.SUBJECT_INPUTS.naude.includes(f) && !E.SUBJECT_INPUTS.quaude.includes(f), f);
  }
  for (const f of E.SUBJECT_INPUTS.quaude) assert.ok(E.SUBJECT_INPUTS.naude.includes(f), `naude bakes in ${f} too`);
  assert.throws(() => E.evidenceInputs(REPO, [], 'baude'), /no inputs are declared for the subject baude/);
  assert.equal(isStale({ subject: 'baude', driverFiles: ['test/fidelity/webfetch.test.cjs'], identity: {} }, identityOfRecord()), true, 'a record of one is never fresh');
});

// Every test that reports a cell (test/lib/ci-matrix-reports.cjs derives them), not a list of the ones known today.
test('no provider\'s driver closure holds the matrix\'s own ledger, so blessing or naming a cell stales none', () => {
  const { providerFiles } = require('../../lib/ci-matrix-reports.cjs');
  const files = providerFiles();
  assert.ok(files.length >= 14, files.join(', '));
  const ledger = LEDGER_FILES.map((p) => path.relative(REPO, p).split(path.sep).join('/'));
  assert.deepEqual([...ledger].sort(), ['.tool-versions', 'test/fidelity/RECIPE.md', 'test/fidelity/matrix/baseline.json',
    'test/fidelity/matrix/carve-absences.json', 'test/fidelity/matrix/named.json', 'test/fidelity/matrix/rows-golden.json']);
  ledger.push('BACKLOG.md');   // edited daily, and it decides no cell
  for (const f of ledger) assert.ok(fs.existsSync(path.join(REPO, f)), f);
  const held = files.flatMap((f) => E.requireClosure(REPO, [f]).filter((x) => ledger.includes(x)).map((x) => `${f} holds ${x}`));
  assert.deepEqual(held, []);
});

test('a node bump stales the rows judged against node itself, and no other', (t) => {
  const dir = tmp(t);
  const prev = process.env.CLODE_MATRIX_OUT;
  process.env.CLODE_MATRIX_OUT = dir;
  t.after(() => { if (prev === undefined) delete process.env.CLODE_MATRIX_OUT; else process.env.CLODE_MATRIX_OUT = prev; });
  const cell = { subject: 'quaude', platform: 'netbsd-arm64', verdict: 'match', referenceOutput: null, driverFiles: ['test/shim/shim-surface.test.cjs'] };
  reportCell({ ...cell, row: 'node:fs.stat', reference: 'node' });
  reportCell({ ...cell, row: 'tool:Read:print', reference: 'upstream' });
  const [api, tool] = readResults(dir);
  assert.equal(api.identity.node, pinnedNode(), 'the node this tree asks for');
  assert.equal(api.node, process.version, 'and the one that ran, which a rig may have another of');
  assert.equal('node' in tool.identity || 'node' in tool, false);
  const at = (node) => identityOfRecord(REPO, { node: () => node });
  assert.deepEqual([api, tool].map((r) => isStale(r, at(pinnedNode()))), [false, false]);
  assert.deepEqual([api, tool].map((r) => isStale(r, at('99.0.0'))), [true, false]);
});
