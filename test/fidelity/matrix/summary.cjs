'use strict';
// summary.cjs — the fidelity matrix as a GitHub job summary (markdown), from gate.cjs's buildReport.
//
// WHY BESIDE formatReport. The text report is for a terminal and a log; the summary is what someone opening a CI run
// reads first: the percent per subject and platform, the counts, every red cell, and which jobs' results it was
// judged from (a job that uploaded none is visible here, not only as unmeasured cells). Both print the same report
// object, so they cannot disagree. A BROKEN generation shows as BROKEN with no percent anywhere: its rows are partial.
//
// GitHub drops a step's summary whole when it passes 1 MiB, so the lists that can grow (reds, orphans) are cut at a
// byte budget well under it, saying how many were left out and where the whole list is.
const { FIRST_RING, STATES } = require('./model.cjs');

const BUDGET = 512 * 1024;   // bytes, for the whole summary
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const pct = (x) => (x.of === 0 ? 'not a target' : `${x.percent.toFixed(1)}% (${x.green}/${x.of})`);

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

// report: buildReport's; sources: [{ name, records }], one per reporting job's artifact, or null.
function formatSummary(r, { sources = null, budget = BUDGET } = {}) {
  const S = [`## Fidelity matrix at upstream ${r.pin}`, ''];
  if (r.broken.length || r.namedBroken.length) {
    S.push('**BROKEN**: the matrix could not be computed, so there is no percent.', '',
      ...within([...r.broken, ...r.namedBroken].map((b) => `- ${cell(b)}`), budget / 4, 'faults'), '');
  }
  if (r.percent !== null && !r.namedBroken.length) {
    S.push(`**First ring: ${r.percent.toFixed(1)}%** (green + named, over every first-ring cell that is a target)`, '',
      table(['subject', 'all', ...FIRST_RING], Object.entries(r.bySubject).map(([s, v]) => (
        [s, pct(v), ...FIRST_RING.map((p) => pct(r.bySubjectPlatform[s][p]))]))), '',
      table(['first ring, by family', ...STATES], Object.entries(r.byFamily).sort().map(([f, c]) => [f, ...STATES.map((s) => c[s])])), '',
      `Both rings: ${STATES.map((s) => `${s} ${r.counts[s]}`).join(', ')}. ${r.rows} rows.`, '');
  }
  if (sources) {
    S.push('### Results by job', '', sources.length
      ? table(['artifact', 'records'], sources.map((x) => [cell(x.name), x.records]))
      : 'No job uploaded results: every cell is unmeasured.', '');
  }
  const cells = (list, line) => within(list.map(line), (budget - Buffer.byteLength(S.join('\n'))) / 3, 'cells');
  S.push(`### Red: ${r.red.length}`, '',
    ...cells(r.red, (x) => `- \`${x.cell}\` ${cell(x.sources.join(', '))}${x.named ? ` (not the divergence named on this cell: ${cell(x.named)})` : ''}`), '');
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
  return `${S.join('\n')}\n`;
}

module.exports = { formatSummary, BUDGET };
