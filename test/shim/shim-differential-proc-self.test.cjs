'use strict';
// /proc/self/<entry> describes the READER, and node and quaude are different readers (CI 45381323279: /proc/self/io was
// judged exactly and differed). Every entry a carve literal names is classified in table.cjs PROC_SELF; an 'own' entry is
// judged by type, a 'same' one exactly, and one not classified is a plan finding rather than a guess.
const test = require('node:test');
const assert = require('node:assert');
const { makePlan, misclassified } = require('../shim-differential/plan.cjs');
const T = require('../shim-differential/table.cjs');

const inv = (p) => ({ 'fs.readFileSync': { sites: 1, shapes: [{ args: [{ lit: p }, { lit: 'utf8' }], count: 1 }] } });
const caseFor = (plan, p) => plan.cases.find((c) => c.api === 'fs.readFileSync' && c.args[0] && c.args[0].abs === p);

test("a /proc/self entry that is the reader's own state is judged by type, the CI 45381323279 row", () => {
  const plan = makePlan({ inventory: inv('/proc/self/io'), values: {}, platform: 'linux' });
  assert.strictEqual(caseFor(plan, '/proc/self/io').post, 'typeof');
  assert.deepStrictEqual(plan.findings.filter((f) => f.includes('/proc/self')), []);
});

test('a /proc/self entry that is the same for both sides is still judged exactly', () => {
  const plan = makePlan({ inventory: inv('/proc/self/mountinfo'), values: {}, platform: 'linux' });
  assert.strictEqual(caseFor(plan, '/proc/self/mountinfo').post, T.DRIVERS['fs.readFileSync'].post);
});

test('an unclassified /proc/self entry is a plan finding naming it', () => {
  const plan = makePlan({ inventory: inv('/proc/self/oom_score'), values: {}, platform: 'linux' });
  assert.ok(plan.findings.some((f) => f.includes('/proc/self/oom_score') && f.includes('PROC_SELF')), plan.findings.join('\n'));
});

// The same rule for every other absolute path (table.cjs ABS_PATHS): a path whose answer moves between two reads is
// judged by type, and a path nobody has classified is a finding, not an exact comparison that happens to pass today.
test('every other absolute path is classified: volatile by type, unclassified a finding', () => {
  const vol = makePlan({ inventory: inv('/proc/stat'), values: {}, platform: 'linux' });
  assert.strictEqual(caseFor(vol, '/proc/stat').post, 'typeof');
  const none = makePlan({ inventory: inv('/proc/uptime'), values: {}, platform: 'linux' });
  assert.ok(none.findings.some((f) => f.includes('/proc/uptime') && f.includes('ABS_PATHS')), none.findings.join('\n'));
});

// A 'same' path is a claim, and node's own two runs test it on every run: when they disagree, the claim is wrong and
// is a finding, not a silent unjudgeable leaf (CI 48153459462: readdir("/proc") lists live pids and was 'same').
test("a 'same' path that node's own two runs answered differently is a finding naming its table entry", () => {
  const plan = makePlan({ inventory: inv('/etc/os-release'), values: {}, platform: 'linux' });
  const id = caseFor(plan, '/etc/os-release').id;
  const f = misclassified(plan.cases, { [id]: ['r.3'] });
  assert.strictEqual(f.length, 1);
  assert.match(f[0], /ABS_PATHS\['\/etc\/os-release'\] is 'same'/);
});

test('a moved access time, or a path already judged by type, is no finding', () => {
  const same = makePlan({ inventory: inv('/etc/os-release'), values: {}, platform: 'linux' });
  assert.deepStrictEqual(misclassified(same.cases, { [caseFor(same, '/etc/os-release').id]: ['r.atimeMs'] }), []);
  const vol = makePlan({ inventory: inv('/proc/stat'), values: {}, platform: 'linux' });
  assert.deepStrictEqual(misclassified(vol.cases, { [caseFor(vol, '/proc/stat').id]: ['r'] }), []);
});

test('/proc and /proc/self are the live process table and the reader: never judged exactly', () => {
  assert.strictEqual(T.ABS_PATHS['/proc'], 'volatile');
  assert.strictEqual(T.PROC_SELF[''], 'own');
});

// A device's identity is fixed but any process's write moves its times: 'times' judges everything else exactly, and a
// moved time is no finding for it, while any other moved leaf still is (the ratchet's first local run: /dev/null).
test("a 'times' path is judged without its times, and only a moved non-time leaf is a finding", () => {
  const ip = { 'fs.statSync': { sites: 1, shapes: [{ args: [{ lit: '/dev/null' }], count: 1 }] } };
  const plan = makePlan({ inventory: ip, values: {}, platform: 'linux' });
  const c = plan.cases.find((k) => k.api === 'fs.statSync' && k.args[0] && k.args[0].abs === '/dev/null');
  assert.strictEqual(T.ABS_PATHS['/dev/null'], 'times');
  assert.strictEqual(c.post, 'timeless');
  assert.deepStrictEqual(misclassified(plan.cases, { [c.id]: ['r.mtimeMs', 'r.ctime.Date', 'r.mtimeNs.bigint'] }), []);
  const f = misclassified(plan.cases, { [c.id]: ['r.mtimeMs', 'r.size'] });
  assert.strictEqual(f.length, 1);
  assert.match(f[0], /is 'times', but node's own two runs disagreed on r\.size:/);
});
