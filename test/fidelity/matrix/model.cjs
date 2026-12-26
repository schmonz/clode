'use strict';
// model.cjs — the fidelity matrix's arithmetic: cell states, rings, staleness, the 100%.
//
// WHY A SEPARATE, PURE MODEL. Every provider writes the same Result record
//   { row, subject, platform, verdict: 'match'|'diverge',
//     reference: 'upstream'|'naude'|'node'|'engine-report'|'recorded:darwin-arm64',
//     identity: { engine, <subject>, drivers, node?, reference? }, driverFiles, date, source, detail?, failed? }
// and this file alone decides what those records MEAN. No clocks, and no I/O but secondRing's
// load of the leg manifest: the same records plus the same identityNow always give the same
// matrix, so the gate (aggregate) can be proven on synthetic data.
//
// STATES. green = fresh match; red = fresh diverge (a fresh red beats a fresh green);
// unmeasured = no fresh record (staleness is identity-only, never time-based);
// named = a fresh divergence that IS a known one: a named entry { because, matches } and every fresh diverge's
//   detail matching `matches` (a divergence the entry does not describe stays red; a named cell with no fresh
//   diverge is judged as any other, so a named entry never counts a cell nobody measured). A record that says `failed`
//   is a failure of the test that wrote it and is never named, whatever its words;
// not-a-target = the subject cannot run there / carve says the row does not apply.
// 100% = (green + named) / (all cells - not-a-target), FIRST RING ONLY.
const STATES = ['green', 'red', 'unmeasured', 'named', 'not-a-target'];
const SUBJECTS = ['quaude', 'naude'];
// Platform ids (not run-target ids): linux-x64-glibc and darwin-x64-10.9 (Mavericks, real
// hardware) are not in publishedRunTargets().
const FIRST_RING = ['darwin-arm64', 'linux-x64-glibc', 'linux-x64-musl', 'windows-amd64',
  'netbsd-arm64', 'darwin-x64-10.9'];
// Mavericks is the darwin-x64 run-target, so that run-target is covered by the first ring.
const FIRST_RING_RUN_TARGET_ALIASES = ['darwin-x64'];

// require(esm) on purpose: keeps every model function synchronous (controller ruling).
function secondRing() {
  const { publishedRunTargets } = require('../../../scripts/tjs-legs.mjs');
  const first = new Set([...FIRST_RING, ...FIRST_RING_RUN_TARGET_ALIASES]);
  return publishedRunTargets().filter((id) => !first.has(id));
}

function cellKey({ row, subject, platform }) {
  return `${row}|${subject}|${platform}`;
}

// identityNow is the tree's identity, or a function of the record giving it: a record's `drivers` hash is of the
// test that wrote it (its driverFiles), so the gate recomputes each record's identity on the tree it judges.
// An empty identityNow would find nothing stale at all, so it is refused.
function isStale(record, identityNow) {
  const id = record.identity || {};
  const now = typeof identityNow === 'function' ? identityNow(record) : identityNow;
  if (!now || !Object.keys(now).length) throw new Error(`model: no identity to hold the record of ${record.row} to, so nothing could be stale`);
  return Object.keys(now).some((k) => id[k] !== now[k]);
}

// WHAT A MATCH STANDS ON. A row's match speaks only for the calls that were judged, so a match is held back while something
// of the same row, subject and platform was owed a judgement and never got one (`owed`: report-cell.cjs readMarks, and
// what a rig finds missing). One rule for CI and the rigs. A diverge is never held back: it was observed.
//   an owed entry { platform, file, subject?, row | family | whole, call?, mode? }: `row` one call of it; `family` a provider
//   that says only what is missing, so any row of the family; `whole` a process that never ended by itself, so any match
//   its file gave.
// -> { kept, held: [{ record, because }] }
function owes(o, r) {
  if (o.platform !== r.platform || (o.subject && o.subject !== r.subject)) return false;
  if (o.row) return o.row === r.row;
  if (o.family) return r.row.startsWith(o.family);
  return !!o.whole && (r.driverFiles || []).includes(o.file);
}
const oweText = (o) => (o.row ? `${o.call}${o.mode ? ` (${o.mode})` : ''} of ${o.file} was never judged`
  : `${o.file} never finished${o.family ? ` judging the ${o.family}* rows` : ''}`);
function standing(results, owed) {
  const kept = [], held = [];
  for (const record of results) {
    const o = record.verdict === 'match' ? owed.find((x) => owes(x, record)) : undefined;
    if (o) held.push({ record, because: oweText(o) }); else kept.push(record);
  }
  return { kept, held };
}

// ONE cell's records -> its state (never not-a-target: that is aggregate's to know).
function judge(results, identityNow, entry) {
  return judgeFresh(results.filter((r) => !isStale(r, identityNow)), entry);
}
// `entry`: the cell's named entry, if it has one. NAMED ONLY WHEN THE DIVERGENCE IS THE NAMED ONE: every fresh diverge's
// detail matches the entry, and none is a failure. Any other divergence on the cell stays red, carrying the entry's
// reason so the reader sees both.
function judgeFresh(fresh, entry) {
  const sources = [...new Set(fresh.map((r) => r.source))];
  const diverges = fresh.filter((r) => r.verdict === 'diverge');
  if (diverges.length) {
    const undescribed = entry ? diverges.filter((r) => r.failed || !entry.matches.test(r.detail === undefined ? '' : String(r.detail))) : diverges;
    if (!undescribed.length) return { state: 'named', sources, reason: entry.because };
    const said = undescribed.find((r) => r.detail !== undefined);   // what makes it red, not what the entry explains
    return { state: 'red', sources, ...(said ? { detail: String(said.detail) } : {}), ...(entry ? { named: entry.because } : {}) };
  }
  if (fresh.some((r) => r.verdict === 'match')) return { state: 'green', sources };
  return { state: 'unmeasured', sources: [] };
}
const entryFor = (named, { row, subject, platform }) => named.get(cellKey({ row, subject, platform })) || named.get(row);

function aggregate({ rows, platforms, subjects, results, identityNow, named, notTarget }) {
  const byCell = new Map();
  for (const r of results) {
    const k = cellKey(r);
    if (!byCell.has(k)) byCell.set(k, []);
    byCell.get(k).push(r);
  }
  const first = new Set(FIRST_RING);
  const cells = new Map();
  const counts = Object.fromEntries(STATES.map((s) => [s, 0]));
  let num = 0;
  let den = 0;
  for (const row of rows) {
    for (const subject of subjects) {
      for (const platform of platforms) {
        const k = cellKey({ row, subject, platform });
        const nt = notTarget(row, subject, platform);
        const j = judge(byCell.get(k) || [], identityNow, entryFor(named, { row, subject, platform }));
        const cell = nt ? { state: 'not-a-target', sources: j.sources, reason: nt } : j;
        cells.set(k, cell);
        counts[cell.state]++;
        if (first.has(platform) && cell.state !== 'not-a-target') {
          den++;
          if (cell.state === 'green' || cell.state === 'named') num++;
        }
      }
    }
  }
  return { cells, counts, num, den, percent: den === 0 ? 0 : (num / den) * 100 };
}

// The percent in words, one decimal, rounded DOWN: 100.0 only when not one cell is missing.
const percentText = (num, den) => `${(den === 0 ? 0 : Math.floor((num * 1000) / den) / 10).toFixed(1)}%`;

module.exports = { STATES, SUBJECTS, FIRST_RING, secondRing, cellKey, isStale, standing, oweText, judge, entryFor, aggregate, percentText };
