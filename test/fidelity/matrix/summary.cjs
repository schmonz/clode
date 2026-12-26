'use strict';
// summary.cjs — the fidelity matrix as a GitHub job summary (markdown), from gate.cjs's buildReport.
//
// WHY BESIDE formatReport. The text report is for a terminal and a log; the summary is what someone opening a CI run
// reads first: the percent per subject and platform, the counts, every red cell, and which jobs' results it was
// judged from (one that uploaded nothing is named MISSING), what the baseline was held to, and what the percent does not
// say: the named divergences it counts, the matches held back, the pending entries and the known gaps. Both print the same report
// object, so they cannot disagree. A BROKEN generation shows as BROKEN with no percent anywhere: its rows are partial.
//
// GitHub drops a step's summary whole when it passes 1 MiB, so the lists that can grow (reds, orphans) are cut at a
// byte budget well under it, saying how many were left out and where the whole list is.
const { FIRST_RING, STATES, percentText } = require('./model.cjs');

const BUDGET = 512 * 1024;   // bytes, for the whole summary
const RESERVE = 8 * 1024;    // of it, for the headings and the known gaps after the lists
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const pct = (x) => (x.of === 0 ? 'not a target' : `${percentText(x.green, x.of)} (${x.green}/${x.of})`);

function table(head, rows) {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

// `lines` cut to `room` bytes, the cut said.
function within(lines, room, what) {
  const out = [];
  let used = 0;
  for (const l of lines) {
    used += Buffer.byteLength(l) + 1;
    if (used > room) {
      out.push(`- ... and ${lines.length - out.length} more ${what}: the whole list is in this step's log`);
      break;
    }
    out.push(l);
  }
  return out;
}

// report: buildReport's; sources: [{ name, records }], one per artifact that arrived, or null; missing: the names of those
// that should have and did not; onlyGrows: what fidelity-matrix-only-grows compared with (its note, its skip or why it
// failed), or null; annotations: checkRatchet's (baseline cells stale or unmeasured).
function formatSummary(r, { sources = null, missing = [], onlyGrows = null, annotations = [], budget = BUDGET } = {}) {
  const S = [`## Fidelity matrix at upstream ${r.pin}`, ''];
  if (r.broken.length || r.namedBroken.length) {
    S.push('**BROKEN**: the matrix could not be computed, so there is no percent.', '',
      ...within([...r.broken, ...r.namedBroken].map((b) => `- ${cell(b)}`), budget / 4, 'faults'), '');
  }
  if (r.percent !== null && !r.namedBroken.length) {
    S.push(`**First ring: ${percentText(r.first.green, r.first.of)}** (green + named, over every first-ring cell that is a target)`, '',
      table(['subject', 'all', ...FIRST_RING], Object.entries(r.bySubject).map(([s, v]) => (
        [s, pct(v), ...FIRST_RING.map((p) => pct(r.bySubjectPlatform[s][p]))]))), '',
      table(['first ring, by family', ...STATES], Object.entries(r.byFamily).sort().map(([f, c]) => [f, ...STATES.map((s) => c[s])])), '',
      `Both rings: ${STATES.map((s) => `${s} ${r.counts[s]}`).join(', ')}. ${r.rows} rows.`, '');
  }
  if (r.unprotected) S.push(`**${cell(r.unprotected)}**`, '');
  if (sources) {
    S.push('### Results by job', '');
    if (!sources.length) S.push('No job uploaded results: every cell is unmeasured.', '');
    const all = [...sources.map((x) => [cell(x.name), x.records]), ...missing.map((n) => [cell(n), '**MISSING**: no artifact arrived'])];
    if (all.length) S.push(table(['artifact', 'records'], all), '');
  }
  if (onlyGrows) S.push('### Baseline and rows only grow', '', cell(onlyGrows), '');
  const cells = (list, line) => within(list.map(line), (budget - RESERVE - Buffer.byteLength(S.join('\n'))) / 3, 'cells');
  if (annotations.length) S.push(`### Baseline cells not judged green or red: ${annotations.length}`, '', ...cells(annotations, (a) => `- ${cell(a)}`), '');
  S.push(`### Red: ${r.red.length}`, '',
    ...cells(r.red, (x) => `- \`${x.cell}\` ${cell(x.sources.join(', '))}${x.named ? ` (not the divergence named on this cell: ${cell(x.named)})` : ''}${x.detail === undefined ? '' : `: ${cell(x.detail)}`}`), '');
  if (r.held.length) S.push(`### Matches held back (a call of theirs was never judged): ${r.held.length}`, '', ...cells(r.held, (x) => `- \`${x.cell}\`: ${cell(x.because)}`), '');
  if (r.named.length) S.push(`### Named divergences (counted in the percent): ${r.named.length}`, '', ...cells(r.named, (x) => `- \`${x.cell}\`: ${cell(x.because)}`), '');
  if (r.pending.length) S.push(`### Named, pending a provider (counted for nothing): ${r.pending.length}`, '', ...cells(r.pending, (x) => `- \`${x.key}\`: ${cell(x.because)}`), '');
  if (r.stale.length) {
    S.push(`### Stale (recorded on another tree, so unmeasured): ${r.stale.length}`, '',
      ...cells(r.staleGroups, (g) => `- ${cell(g.group.split('|').join(', '))}: ${g.cells}`), '');
  }
  if (r.orphans.length) {
    S.push(`### Records matching no cell: ${r.orphans.length}`, '', ...cells(r.orphans, (o) => `- \`${o.cell}\`: ${o.records}`), '');
  }
  if (r.undecided.length) {
    S.push(`### Undecided (kept as targets): ${r.undecided.length}`, '',
      ...cells(r.undecided, (u) => `- ${u.subject} on ${u.platform}: ${cell(u.reason)}`), '');
  }
  S.push('### Known gaps (behaviours no row covers)', '', ...r.knownGaps.map((g) => `- ${cell(g)}`), '');
  return `${S.join('\n')}\n`;
}

module.exports = { formatSummary, BUDGET };
