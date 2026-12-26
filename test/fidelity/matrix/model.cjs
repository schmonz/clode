'use strict';
// model.cjs — the fidelity matrix's arithmetic: cell states, rings, staleness, the 100%.
//
// WHY A SEPARATE, PURE MODEL. Every provider writes the same Result record
//   { row, subject, platform, verdict: 'match'|'diverge',
//     reference: 'upstream'|'naude'|'node'|'engine-report'|'recorded:darwin-arm64',
//     identity: { engine, quaude, drivers }, driverFiles, date, source, detail? }
// and this file alone decides what those records MEAN. No I/O, no clocks: the same
// records plus the same identityNow always give the same matrix, so the gate (aggregate)
// can be proven on synthetic data.
//
// STATES. green = fresh match; red = fresh diverge (a fresh red beats a fresh green);
// unmeasured = no fresh record (staleness is identity-only, never time-based);
// named = a fresh divergence that IS a known one: a named entry { because, matches } and every fresh diverge's
//   detail matching `matches` (a divergence the entry does not describe stays red; a named cell with no fresh
//   diverge is judged as any other, so a named entry never counts a cell nobody measured);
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
function isStale(record, identityNow) {
  const id = record.identity || {};
  const now = typeof identityNow === 'function' ? identityNow(record) : identityNow;
  return Object.keys(now).some((k) => id[k] !== now[k]);
}

// ONE cell's records -> state. Never returns named / not-a-target (aggregate's business).
function judge(results, identityNow) {
  const fresh = results.filter((r) => !isStale(r, identityNow));
  return judgeFresh(fresh);
}
function judgeFresh(fresh) {
  const sources = [...new Set(fresh.map((r) => r.source))];
  if (fresh.some((r) => r.verdict === 'diverge')) return { state: 'red', sources };
  if (fresh.some((r) => r.verdict === 'match')) return { state: 'green', sources };
  return { state: 'unmeasured', sources: [] };
}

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
        const fresh = (byCell.get(k) || []).filter((r) => !isStale(r, identityNow));
        const j = judgeFresh(fresh);
        let cell;
        const nt = notTarget(row, subject, platform);
        const entry = named.has(k) ? named.get(k) : named.get(row);
        if (nt) cell = { state: 'not-a-target', sources: j.sources, reason: nt };
        else if (entry && j.state === 'red') {
          // NAMED ONLY WHEN THE DIVERGENCE IS THE NAMED ONE: every fresh diverge's detail matches the entry. Any
          // other divergence on the cell stays red, carrying the entry's reason so the reader sees both.
          const diverges = fresh.filter((r) => r.verdict === 'diverge');
          cell = diverges.every((r) => entry.matches.test(r.detail === undefined ? '' : String(r.detail)))
            ? { state: 'named', sources: j.sources, reason: entry.because }
            : { ...j, named: entry.because };
        } else cell = j;
        cells.set(k, cell);
        counts[cell.state]++;
        if (first.has(platform) && cell.state !== 'not-a-target') {
          den++;
          if (cell.state === 'green' || cell.state === 'named') num++;
        }
      }
    }
  }
  return { cells, counts, percent: den === 0 ? 0 : (num / den) * 100 };
}

module.exports = { STATES, SUBJECTS, FIRST_RING, secondRing, cellKey, isStale, judge, aggregate };
