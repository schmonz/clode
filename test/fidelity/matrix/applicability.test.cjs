'use strict';
// applicability.test.cjs — not-a-target is DERIVED, never hand-listed. WHY these tests: a not-a-target
// cell leaves the denominator of the 100% claim, so every one must come from a fact the repo can show
// (a platform's own provider carve lacks the row; the pinned Node has no build for the platform), and a
// carve the generators cannot read must never be mistaken for a carve that lacks the row.
//
// The fixture tests feed buildNotTarget/unionRows fake FAMILY GENERATORS (carve text is a list of row ids)
// so the applicability logic is proven apart from the generators, which rows.test.cjs proves on their own.
// The live test runs the real generators over UPSTREAM_PIN's real provider of every first-ring platform.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildNotTarget, providerOf } = require('./applicability.cjs');
const { unionRows } = require('./rows/index.cjs');
const { FIRST_RING, secondRing } = require('./model.cjs');
const os = require('node:os');
const { macho, elf, BUILD } = require('./binary-fixtures.cjs');
const { nodeBinPath } = require('../../../libexec/clode-node.cjs');
const { upstreamPin } = require('../../../libexec/upstream-pin.cjs');

// A fake carve is its row ids, whitespace-separated; a family generator keeps its own prefix. The word
// BROKEN:<family> makes that family's generator report BROKEN instead.
const fake = (family) => (text) => text.includes(`BROKEN:${family}`)
  ? { rows: [], broken: [`cannot read the ${family} source`] }
  : { rows: text.split(/\s+/).filter((id) => id.startsWith(`${family}:`)), broken: [] };
const GENERATORS = { tool: fake('tool'), env: fake('env'), node: fake('node') };

const BOTH = 'tool:Read:print env:HOME node:fs.readFileSync';
const CARVES = {
  'darwin-arm64': BOTH,
  'linux-x64': BOTH,
  'linux-x64-musl': BOTH,
  'darwin-x64': BOTH,
  'win32-x64': `${BOTH} tool:PowerShell:print`,
};
// naude's engines, as synthetic headers: darwin Node needs macOS 13.5, linux Node asks for glibc's loader.
const ENGINES = fs.mkdtempSync(path.join(os.tmpdir(), 'applicability-engines-'));
const write = (name, buf) => { const p = path.join(ENGINES, name); fs.writeFileSync(p, buf); return p; };
const DARWIN_X64 = write('darwin-x64', macho({ cmds: [BUILD(13, 5)] }));
const DARWIN_X64_OLD = write('darwin-x64-old', macho({ cmds: [BUILD(10, 9)] }));
const LINUX_GLIBC = write('linux-glibc', elf([[3, '/lib64/ld-linux-x86-64.so.2']]));
const LINUX_STATIC = write('linux-static', elf([[1]]));
const engines = (over = {}) => (platform, arch) => {
  const e = { 'darwin-x64': DARWIN_X64, 'linux-x64': LINUX_GLIBC, ...over }[`${platform}-${arch}`];
  return e === undefined ? null : e;
};
test.after(() => fs.rmSync(ENGINES, { recursive: true, force: true }));
// providerFor's fallback lines, collected (the default log is stderr; a test's output stays clean).
const LOGGED = [];
const nt = ({ carvesByPlatform = CARVES, ...opts } = {}) => buildNotTarget({
  union: unionRows(carvesByPlatform, GENERATORS), engineFor: engines(), log: (m) => LOGGED.push(m), ...opts,
});

test('naude on netbsd-arm64 is not-a-target', () => {
  assert.equal(nt()('tool:Read:print', 'naude', 'netbsd-arm64'), 'naude does not run on netbsd-arm64');
  assert.equal(nt()('tool:Read:print', 'quaude', 'netbsd-arm64'), null, 'quaude runs there');
});

test('naude on darwin-x64-10.9 is not-a-target: older than its engine\'s macOS floor, read from the binary', () => {
  assert.equal(nt()('env:HOME', 'naude', 'darwin-x64-10.9'), 'naude does not run on darwin-x64-10.9');
  assert.equal(nt()('env:HOME', 'quaude', 'darwin-x64-10.9'), null);
  const old = nt({ engineFor: engines({ 'darwin-x64': DARWIN_X64_OLD }) });
  assert.equal(old('env:HOME', 'naude', 'darwin-x64-10.9'), null, 'an engine whose floor is 10.9 runs there');
  assert.equal(old.undecided('naude', 'darwin-x64-10.9'), null);
});

test('naude\'s engine absent from the box: undecided (a target, so unmeasured), with the reason', () => {
  const f = nt({ engineFor: engines({ 'darwin-x64': null, 'linux-x64': null }) });
  for (const p of ['darwin-x64-10.9', 'linux-x64-musl', 'linux-x64-glibc']) {
    assert.equal(f('env:HOME', 'naude', p), null, p);
    assert.match(f.undecided('naude', p), /naude's engine \(the pinned Node (darwin|linux)-x64\) is not on this box/, p);
  }
  assert.equal(f.undecided('naude', 'darwin-arm64'), null, 'an unversioned platform needs no engine read');
  assert.equal(f.undecided('naude', 'netbsd-arm64'), null, 'decided: no Node there at all');
  assert.equal(f.undecided('quaude', 'darwin-x64-10.9'), null);
  assert.equal(f('tool:PowerShell:print', 'naude', 'darwin-x64-10.9'), 'absent from the darwin-x64 carve',
    'carve absence still decides while naude is undecided');
});

test('naude on linux-x64-musl: its engine\'s PT_INTERP decides (glibc\'s loader is not on musl)', () => {
  assert.equal(nt()('env:HOME', 'naude', 'linux-x64-musl'), 'naude does not run on linux-x64-musl');
  assert.equal(nt()('env:HOME', 'naude', 'linux-x64-glibc'), null);
  const stat = nt({ engineFor: engines({ 'linux-x64': LINUX_STATIC }) });
  assert.equal(stat('env:HOME', 'naude', 'linux-x64-musl'), null, 'a static engine needs no loader');
});

test('naude on every second-ring id with no pinned Node build is not-a-target', () => {
  const f = nt();
  const second = secondRing();
  for (const p of second) {
    // The pin's darwin/linux/win32 x64+arm64; linux-arm64-musl's engine is not in the fixture, so undecided.
    const has = ['windows-arm64', 'linux-arm64-musl'].includes(p);
    assert.equal(f('env:HOME', 'naude', p), has ? null : `naude does not run on ${p}`, p);
  }
  assert.ok(second.includes('netbsd-amd64') && second.includes('cosmo-linux-x86-64'));
});

test('a tool missing from the win32 carve fixture is not-a-target on windows-amd64 only', () => {
  const carves = { ...CARVES, 'win32-x64': 'env:HOME' };
  // A static linux engine, so naude runs on every platform here and only the carve decides.
  const f = nt({ carvesByPlatform: carves, engineFor: engines({ 'linux-x64': LINUX_STATIC }) });
  for (const subject of ['quaude', 'naude']) {
    assert.equal(f('tool:Read:print', subject, 'windows-amd64'), 'absent from the win32-x64 carve');
    for (const p of ['darwin-arm64', 'linux-x64-glibc', 'linux-x64-musl']) assert.equal(f('tool:Read:print', subject, p), null, p);
  }
  // A win32-only row is absent from every other platform's carve, each naming its own provider.
  const g = nt();
  assert.equal(g('tool:PowerShell:print', 'quaude', 'windows-amd64'), null);
  assert.equal(g('tool:PowerShell:print', 'quaude', 'linux-x64-musl'), 'absent from the linux-x64-musl carve');
  assert.equal(g('tool:PowerShell:print', 'quaude', 'linux-x64-glibc'), 'absent from the linux-x64 carve');
  assert.equal(g('tool:PowerShell:print', 'quaude', 'netbsd-arm64'), 'absent from the linux-x64 carve', 'netbsd falls back to linux-x64');
  assert.equal(g('tool:PowerShell:print', 'quaude', 'darwin-x64-10.9'), 'absent from the darwin-x64 carve');
});

test('a row present everywhere is never not-a-target (for a subject that runs there)', () => {
  const f = nt();
  for (const p of [...FIRST_RING, ...secondRing()]) {
    assert.equal(f('tool:Read:print', 'quaude', p), null, p);
    assert.equal(f('recipe:A1', 'quaude', p), null, 'a non-carve family is never absent from a carve');
  }
});

test('an OS upstream builds whose carve is not on hand is undecided, never judged by another OS\'s carve', () => {
  // The review's two repros: no win32 carve, and no darwin carve; linux-x64 must not stand in for either.
  const noWin = nt({ carvesByPlatform: { 'darwin-arm64': 'env:HOME env:WINDIR', 'linux-x64': 'env:HOME' } });
  assert.equal(noWin('env:WINDIR', 'quaude', 'windows-amd64'), null);
  assert.equal(noWin.undecided('quaude', 'windows-amd64'), 'the win32 carve is not on hand');
  assert.equal(noWin('env:WINDIR', 'quaude', 'netbsd-arm64'), 'absent from the linux-x64 carve',
    'netbsd has no upstream build: the linux-x64 fallback is the policy');
  assert.equal(noWin.undecided('quaude', 'netbsd-arm64'), null);
  const noMac = nt({ carvesByPlatform: { 'linux-x64': 'env:HOME', 'win32-x64': 'env:HOME env:X' } });
  for (const p of ['darwin-arm64', 'darwin-x64-10.9']) {
    assert.equal(noMac('env:X', 'quaude', p), null, p);
    assert.equal(noMac.undecided('quaude', p), 'the darwin carve is not on hand', p);
  }
  assert.equal(noMac('env:X', 'quaude', 'linux-x64-glibc'), 'absent from the linux-x64 carve');
  assert.match(noMac.undecided('naude', 'darwin-x64-10.9') || '', /^the darwin carve is not on hand$/,
    'naude decided (the engine says 13.5), the carve undecided');
});

test('the default log is not silent: providerFor\'s fallback reaches stderr', () => {
  const writes = [];
  const orig = process.stderr.write;
  process.stderr.write = (m) => { writes.push(String(m)); return true; };
  try {
    buildNotTarget({ union: unionRows(CARVES, GENERATORS), engineFor: engines() })('env:HOME', 'quaude', 'netbsd-arm64');
  } finally { process.stderr.write = orig; }
  assert.match(writes.join(''), /no upstream provider for netbsd-arm64; carving linux-x64/);
});

test('a family BROKEN on a platform\'s carve claims nothing absent there', () => {
  const f = nt({ carvesByPlatform: { ...CARVES, 'win32-x64': 'env:HOME BROKEN:tool' } });
  assert.equal(f('tool:Read:print', 'quaude', 'windows-amd64'), null, 'unreadable is not absent');
  assert.equal(f('env:PATH', 'quaude', 'windows-amd64'), 'absent from the win32-x64 carve', 'the readable family still decides');
});

test('providerOf asks providerFor of the carves on hand, and logs a fallback', () => {
  const avail = Object.keys(CARVES);
  const logs = [];
  const log = (m) => logs.push(m);
  assert.equal(providerOf('darwin-arm64', avail, log), 'darwin-arm64');
  assert.equal(providerOf('linux-x64-glibc', avail, log), 'linux-x64');
  assert.equal(providerOf('linux-x64-musl', avail, log), 'linux-x64-musl');
  assert.equal(providerOf('windows-amd64', avail, log), 'win32-x64');
  assert.equal(providerOf('darwin-x64-10.9', avail, log), 'darwin-x64', 'upstream publishes darwin-x64');
  assert.equal(providerOf('darwin-x64-10.9', avail.filter((p) => p !== 'darwin-x64'), log), 'darwin-arm64',
    'without it, the same-OS carve (arch is don\'t-care)');
  assert.deepEqual(logs, []);
  assert.equal(providerOf('netbsd-arm64', avail, log), 'linux-x64');
  assert.match(logs.join('\n'), /no upstream provider for netbsd-arm64/);
});

test('unionRows: the union, per-platform sets, and every BROKEN named by platform and family', () => {
  const u = unionRows({ a: 'tool:X env:A', b: 'tool:X env:B BROKEN:tool' }, GENERATORS);
  assert.deepEqual(u.rows, ['env:A', 'env:B', 'tool:X']);
  assert.deepEqual([...u.byPlatform.b].sort(), ['env:B']);
  assert.deepEqual(u.broken, ['b: tool: cannot read the tool source']);
  assert.deepEqual([...u.brokenByPlatform.b], ['tool']);
  assert.deepEqual([...u.brokenByPlatform.a], []);
});

// LIVE: every first-ring provider carve at the pin, as `clode fetch claude` stores them under the scratch
// HOME (CLODE_FETCH_PLATFORM chose each; the store keys linux-x64 and linux-x64-musl both `linux-amd64`,
// so the musl one lives under a second HOME). Skips unless all five are present.
const PIN = upstreamPin(path.resolve(__dirname, '..', '..', '..'));
const STORE = (home) => path.join(home, '.local', 'share', 'clode', 'providers', PIN);
function liveProviders() {
  const home = process.env.CLODE_MATRIX_PROVIDER_HOME;
  const musl = process.env.CLODE_MATRIX_PROVIDER_HOME_MUSL;
  if (!home || !musl) return null;
  const bins = {
    'darwin-arm64': path.join(STORE(home), 'macos-arm64', 'claude'),
    'linux-x64': path.join(STORE(home), 'linux-amd64', 'claude'),
    'linux-x64-musl': path.join(STORE(musl), 'linux-amd64', 'claude'),
    'win32-x64': path.join(STORE(home), 'windows-amd64', 'claude'),
    'darwin-x64': path.join(STORE(home), 'macos-amd64', 'claude'),
  };
  return Object.values(bins).every((b) => fs.existsSync(b)) ? bins : null;
}

test('live: the union over every first-ring provider carve is a superset of the darwin-arm64 rows', (t) => {
  const bins = liveProviders();
  if (bins === null) {
    t.skip(`set CLODE_MATRIX_PROVIDER_HOME (+ _MUSL) to scratch HOMEs holding the ${PIN} providers`);
    return;
  }
  const { carveTextFor } = require('./rows/tools.cjs');
  const carves = Object.fromEntries(Object.entries(bins).map(([p, b]) => [p, carveTextFor(b)]));
  const u = unionRows(carves);
  assert.deepEqual(u.broken, [], 'no generator is BROKEN on any first-ring carve');
  const union = new Set(u.rows);
  for (const id of u.byPlatform['darwin-arm64']) assert.ok(union.has(id), id);
  for (const [p, set] of Object.entries(u.byPlatform)) {
    const fam = {};
    for (const id of set) { const f = id.split(':')[0]; fam[f] = (fam[f] || 0) + 1; }
    const only = [...set].filter((id) => Object.entries(u.byPlatform).every(([q, s]) => q === p || !s.has(id)));
    t.diagnostic(`${p}: ${JSON.stringify(fam)}; only here: ${only.length} ${only.join(' ')}`);
  }
  t.diagnostic(`union: ${u.rows.length} rows`);
  const logs = [];
  const f = buildNotTarget({ union: u, env: { HOME: process.env.CLODE_MATRIX_PROVIDER_HOME }, log: (m) => logs.push(m) });
  for (const p of FIRST_RING) {
    t.diagnostic(`${p} -> ${providerOf(p, Object.keys(carves), () => {})} carve; naude: ${f('tool:Read:print', 'naude', p) || f.undecided('naude', p) || 'a target'}`);
    assert.equal(f.undecided('quaude', p), null, `${p}: every first-ring carve is on hand`);
  }
  t.diagnostic(`providerFor logged: ${logs.join(' | ')}`);
  assert.equal(f('tool:Read:print', 'quaude', 'windows-amd64'), null);
});

test('the node family is not a target for naude, which runs Node\'s own built-ins; nobody else\'s cells move', () => {
  const f = nt();
  const R = 'node:fs.readFileSync';
  for (const p of ['darwin-arm64', 'linux-x64-glibc', 'windows-amd64']) {
    assert.equal(f(R, 'naude', p), 'naude runs Node\'s own built-ins', p);
    assert.equal(f(R, 'quaude', p), null, `${p}: quaude's shim is judged against Node`);
    assert.equal(f(R, 'baude', p), null, `${p}: a later subject is untouched`);
    assert.equal(f('env:HOME', 'naude', p), null, `${p}: only the node family`);
  }
  // Where naude does not run at all, the older reason still wins.
  for (const p of ['netbsd-arm64', 'darwin-x64-10.9', 'linux-x64-musl']) assert.equal(f(R, 'naude', p), `naude does not run on ${p}`, p);
  // It needs no carve and no binary: undecided is unaffected, and the rule holds with naude's engine off the box.
  const bare = nt({ engineFor: engines({ 'darwin-x64': null, 'linux-x64': null }) });
  assert.equal(bare(R, 'naude', 'darwin-arm64'), 'naude runs Node\'s own built-ins');
  assert.match(bare.undecided('naude', 'linux-x64-glibc'), /not on this box/);
  // Even a node row the platform's carve lacks says why it is not a target the same way (the fact, not the carve).
  assert.equal(nt({ carvesByPlatform: { ...CARVES, 'win32-x64': 'env:HOME' } })(R, 'naude', 'windows-amd64'), 'naude runs Node\'s own built-ins');
});
