'use strict';
// applicability.test.cjs — not-a-target is DERIVED, never hand-listed. WHY these tests: a not-a-target
// cell leaves the denominator of the 100% claim, so every one must come from a fact the repo can show
// (a platform's own provider carve lacks the row; the pinned Node has no build for the platform), and a
// carve the generators cannot read must never be mistaken for a carve that lacks the row.
//
// The fixture tests feed buildNotTarget/unionRows fake FAMILY GENERATORS (carve text is a list of row ids)
// so the applicability logic is proven apart from the generators, which rows.test.cjs proves on their own.
// The live test runs the real generators over the real 2.1.337 provider of every first-ring platform.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildNotTarget, providerOf } = require('./applicability.cjs');
const { unionRows } = require('./rows/index.cjs');
const { FIRST_RING, secondRing } = require('./model.cjs');

// A fake carve is its row ids, whitespace-separated; a family generator keeps its own prefix. The word
// BROKEN:<family> makes that family's generator report BROKEN instead.
const fake = (family) => (text) => text.includes(`BROKEN:${family}`)
  ? { rows: [], broken: [`cannot read the ${family} source`] }
  : { rows: text.split(/\s+/).filter((id) => id.startsWith(`${family}:`)), broken: [] };
const GENERATORS = { tool: fake('tool'), env: fake('env') };

const BOTH = 'tool:Read:print env:HOME';
const CARVES = {
  'darwin-arm64': BOTH,
  'linux-x64': BOTH,
  'linux-x64-musl': BOTH,
  'win32-x64': `${BOTH} tool:PowerShell:print`,
};
const nt = (opts = {}) => buildNotTarget({ carvesByPlatform: CARVES, naudeMacosMin: '13.5', generators: GENERATORS, ...opts });

test('naude on netbsd-arm64 is not-a-target', () => {
  assert.equal(nt()('tool:Read:print', 'naude', 'netbsd-arm64'), 'naude does not run on netbsd-arm64');
  assert.equal(nt()('tool:Read:print', 'quaude', 'netbsd-arm64'), null, 'quaude runs there');
});

test('naude on darwin-x64-10.9 is not-a-target: older than the pinned Node\'s macOS floor', () => {
  assert.equal(nt()('env:HOME', 'naude', 'darwin-x64-10.9'), 'naude does not run on darwin-x64-10.9');
  assert.equal(nt({ naudeMacosMin: '10.9' })('env:HOME', 'naude', 'darwin-x64-10.9'), null, 'at the floor it runs');
  assert.throws(() => nt({ naudeMacosMin: undefined })('env:HOME', 'naude', 'darwin-x64-10.9'), /naudeMacosMin/,
    'a versioned macOS platform with no measured Node floor is undecidable, said loudly');
});

test('naude on every second-ring id with no pinned Node build is not-a-target', () => {
  const f = nt();
  const second = secondRing();
  for (const p of second) {
    const has = ['windows-arm64', 'linux-arm64-musl'].includes(p); // the pin's darwin/linux/win32 x64+arm64
    assert.equal(f('env:HOME', 'naude', p), has ? null : `naude does not run on ${p}`, p);
  }
  assert.ok(second.includes('netbsd-amd64') && second.includes('cosmo-linux-x86-64'));
});

test('a tool missing from the win32 carve fixture is not-a-target on windows-amd64 only', () => {
  const carves = { ...CARVES, 'win32-x64': 'env:HOME' };
  const f = nt({ carvesByPlatform: carves });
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
  assert.equal(g('tool:PowerShell:print', 'quaude', 'darwin-x64-10.9'), 'absent from the darwin-arm64 carve');
});

test('a row present everywhere is never not-a-target (for a subject that runs there)', () => {
  const f = nt();
  for (const p of [...FIRST_RING, ...secondRing()]) {
    assert.equal(f('tool:Read:print', 'quaude', p), null, p);
    assert.equal(f('recipe:A1', 'quaude', p), null, 'a non-carve family is never absent from a carve');
  }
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
  assert.equal(providerOf('darwin-x64-10.9', avail, log), 'darwin-arm64', 'arch is don\'t-care for the carve');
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
// so the musl one lives under a second HOME). Skips unless all four are present.
const STORE = (home) => path.join(home, '.local', 'share', 'clode', 'providers', '2.1.337');
function liveProviders() {
  const home = process.env.CLODE_MATRIX_PROVIDER_HOME;
  const musl = process.env.CLODE_MATRIX_PROVIDER_HOME_MUSL;
  if (!home || !musl) return null;
  const bins = {
    'darwin-arm64': path.join(STORE(home), 'macos-arm64', 'claude'),
    'linux-x64': path.join(STORE(home), 'linux-amd64', 'claude'),
    'linux-x64-musl': path.join(STORE(musl), 'linux-amd64', 'claude'),
    'win32-x64': path.join(STORE(home), 'windows-amd64', 'claude'),
  };
  return Object.values(bins).every((b) => fs.existsSync(b)) ? bins : null;
}

test('live: the union over every first-ring provider carve is a superset of the darwin-arm64 rows', (t) => {
  const bins = liveProviders();
  if (bins === null) {
    t.skip('set CLODE_MATRIX_PROVIDER_HOME (+ _MUSL) to scratch HOMEs holding the 2.1.337 providers');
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
  const f = buildNotTarget({ carvesByPlatform: carves, naudeMacosMin: '13.5', log: (m) => logs.push(m) });
  for (const p of FIRST_RING) t.diagnostic(`${p} -> ${providerOf(p, Object.keys(carves), () => {})}`);
  assert.equal(f('tool:Read:print', 'quaude', 'windows-amd64'), null);
});
