'use strict';
// RECIPE F3. Identical frames alone cannot establish that a menu ever opened,
// or that Esc removed it. Use the same script and cell comparison as the
// session guard, with positive evidence for each transition on the pin.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cloneFrame, judgeSessions, rowText, syntheticSession } = require('../lib/frame-diff.cjs');
const { captureSessions } = require('../lib/frame-oracle.cjs');
const { liveFrameGate, quaudeBesideNative } = require('../lib/live-frame-gate.cjs');
const { SESSIONS } = require('./sessions.cjs');
const menu = SESSIONS['slash-menu'];
const selections = { open: '❯ /add-dir', filter: '❯ /help', reopen: '❯ /add-dir' };

function checkMenu(ref, sub) {
  const result = judgeSessions({ session: 'F3', a: ref, b: sub, mustShow: menu.mustShow,
    sides: [{ who: 'native', native: true }, { who: 'quaude' }], differs: 'quaude repainted differently' });
  assert.equal(result.findings.length, 0, result.findings.join('\n'));

  // Every cell and step already agrees. Verify the transitions on native:
  // Esc keeps the typed prompt and clears the menu above its top rule.
  assert.deepEqual(ref.frames.map(f => f.label), ['boot', 'open', 'filter', 'dismiss', 'clear', 'reopen', 'dismiss again']);
  const lines = Object.fromEntries(ref.frames.map(({ label, frame }) => [label, frame.cells.map((_, y) => rowText(frame, y))]));
  function selectionRow(step) {
    const start = lines[step].findIndex(line => line.includes(selections[step]));
    assert.ok(start >= 0, `${step}: native never showed ${selections[step]}`);
    return start;
  }
  function erased(label, input, start) {
    const prompt = lines[label].indexOf('❯\u00a0' + input);
    assert.ok(prompt > start + 1, `${label}: missing prompt with ${input} below the menu`);
    for (let y = start; y < prompt - 1; y++) {
      assert.equal(lines.boot[y], '', `boot: row ${y} was not clear before opening`);
      assert.equal(lines[label][y], '', `${label}: stale text on row ${y}`);
    }
  }
  erased('dismiss', '/he', Math.min(selectionRow('open'), selectionRow('filter')));
  erased('dismiss again', '/', selectionRow('reopen'));
  return result.examined;
}

test('F3 erases the slash menu on Esc like native, including after filtering', async t => {
  const gate = liveFrameGate({ session: true });
  if (gate.skip) return t.skip(gate.skip);
  const q = quaudeBesideNative(gate.native);
  if (q.skip) return t.skip(q.skip);
  // Hold the shared script's open steps until the selection itself is visible.
  // Esc preserves the typed text, so the prompt alone cannot prove a close.
  const script = menu.script.map(step => selections[step.label] ? { ...step, until: selections[step.label] } : step);
  const { ref, sub } = await captureSessions({ ...menu, script, ref: gate.native, sub: q.quaude });
  const examined = checkMenu(ref, sub);
  t.diagnostic(`${q.version}, ${ref.frames.length} settled frames, ${examined} painted cells`);
});

function cleanTrace() {
  const s = syntheticSession(7, { rows: 12, cols: 40, painted: 40 });
  function paint(i, label, input, selection) {
    const f = s.frames[i];
    f.label = label;
    const put = (row, text) => Array.from(text).forEach((c, x) => { f.frame.cells[row][x].c = c; });
    put(10, '❯\u00a0' + input);
    if (selection) put(6, '  ❯ ' + selection);
  }
  paint(0, 'boot', '');
  paint(1, 'open', '/', '/add-dir');
  paint(2, 'filter', '/he', '/help');
  paint(3, 'dismiss', '/he');
  paint(4, 'clear', '');
  paint(5, 'reopen', '/', '/add-dir');
  paint(6, 'dismiss again', '/');
  return s;
}

test('F3 accepts a settled menu that closes cleanly twice', () => {
  const ref = cleanTrace();
  checkMenu(ref, cloneFrame(ref));
});

test('F3 names the residual cell even when the next repaint erases the obsolete line', () => {
  const ref = cleanTrace(), sub = cloneFrame(ref);
  sub.frames[3].frame.cells[6] = sub.frames[2].frame.cells[6];
  assert.throws(() => checkMenu(ref, sub), /step "dismiss".*row 6 .*\[glyph\] col 2/s);
});

test('F3 rejects identical traces where the slash appeared but the menu never opened', () => {
  const ref = cleanTrace();
  for (const i of [1, 2, 5]) ref.frames[i].frame.cells[6] = ref.frames[0].frame.cells[6];
  assert.throws(() => checkMenu(ref, cloneFrame(ref)), /open.*\/add-dir/);
});

test('F3 rejects a menu that stays open on both sides after Esc', () => {
  const ref = cleanTrace();
  ref.frames[6].frame.cells[6] = ref.frames[5].frame.cells[6];
  assert.throws(() => checkMenu(ref, cloneFrame(ref)), /dismiss again.*row 6/);
});
