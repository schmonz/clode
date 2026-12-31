'use strict';
// PURE: the differential's verdict (test/shim/node-shim-differential.test.cjs), twice over from ONE reading of the runs:
//   judge()     every finding the gate fails on, and `apis`, the same facts filed under the API they are about;
//   apiCells()  that filing -> one fidelity-matrix cell per API (Task 7c), or the reason it has none.
//
// ONE READING, because a cell must never read match while the gate fails for its API: each finding is filed as it is
// made. An API's record is
//   { cases, equal, shape, differ: [{ id, line, causes, unexpected }], stale: [text], blind: [why], cut: why|null,
//     unjudged, capped, truncated }
// and becomes a cell by these rules, in order:
//   cut      its run was cut by the harness's timeout: no cell;
//   differ   any case differing: diverge. A KNOWN divergence too: the list says what is known, not what is intended;
//   blind    something the gate fails on kept the API from being judged (node wrote no result, the plan has a hole, the
//            executor died earlier): no cell;
//   stale    a listed divergence that no longer diverges fails the gate for this API, so the cell is red with it, and
//            says why (the list, not the shim, is what needs the edit);
//   nothing equal: every case was one node itself moved on: no cell;
//   shape    every equal case compared only what kind of answer it was (compare.cjs isShapeLeaf): no cell, and named
//            apart (`shapeOnly`), because a driver that reads the answer is what it needs;
//   else     match.
// A finding nobody can file under an API makes EVERY API blind (fail closed): the gate is red for a reason that may be
// any of theirs.
const { compareRuns } = require('./compare.cjs');
const known = require('./known.cjs');
const { misclassified } = require('./plan.cjs');

// `fs.rmSync(<file>, ...)`, `fs.promises (value)`, `fs.statSync: the carve ...` -> the API each is about, or null.
function apiOf(text) {
  const m = /^((?:node:)?[a-z_][a-z0-9_/]*\.[A-Za-z_$][\w$]*)(?=[(: ])/.exec(text);
  return m ? m[1] : null;
}

const oracleGaveNoAnswer = (x) => !x || !!(x.r && typeof x.r === 'object' && ('harness' in x.r || (x.r.error && x.r.error.code === 'DIFF_TIMEOUT')));

// plan findings + the three runs -> findings, by API too. `known` is known.cjs (its exact pairs).
function judge({ plan, runs, known: K = known, platform = process.platform }) {
  const findings = [];
  const apis = {};
  const file = (api) => (apis[api] = apis[api] || { cases: 0, equal: 0, shape: 0, differ: [], stale: [], blind: [], cut: null, unjudged: 0, capped: 0, truncated: 0 });
  for (const c of plan.cases) file(c.api).cases++;
  for (const x of plan.capped || []) file(x.api).capped = x.left;
  for (const x of plan.truncated || []) file(x.api).truncated = x.shapes;
  const everyApi = (why) => { for (const a of Object.values(apis)) a.blind.push(why); };
  // a finding about the instrument (a hole in the plan or its table), not about quaude's answer
  const instrument = (text) => {
    findings.push(text);
    const api = apiOf(text);
    if (api) file(api).blind.push(text); else everyApi(text);
  };
  plan.findings.forEach(instrument);
  for (const [tag, r] of Object.entries(runs)) {
    if (tag === 'fifo') continue;
    if (!r.done) {
      findings.push(`${tag === 'ours' ? 'quaude' : `node (${tag})`}'s executor did not finish (exit ${r.code}${r.signal ? `, ${r.signal}` : ''}${r.error ? `, ${r.error}` : ''}): ${String(r.stderr).slice(0, 400)}`);
    }
  }
  if (runs.fifo === false && process.platform !== 'win32') {
    const why = 'no FIFO fixture (mkfifo failed): isFIFO is not judged';
    findings.push(why);
    for (const c of plan.cases) if (/"fifo/.test(JSON.stringify(c.args || []))) file(c.api).blind.push(why);
  }
  const c = compareRuns({ cases: plan.cases, node1: runs.node1.results, ours: runs.ours.results, node2: runs.node2.results });
  findings.push(...c.missing);

  // each case's outcome, in plan order: the executor runs them in that order, so the first one quaude wrote no result
  // for is the one it died at, and the ones after it never ran
  let died = false;
  const oursRan = Object.keys(runs.ours.results).length > 0;
  for (const k of plan.cases) {
    const a = file(k.api);
    const [n1, n2, q] = [runs.node1, runs.node2, runs.ours].map((r) => r.results[k.id]);
    if (!n1 || !n2) {
      const why = `${k.id}: the oracle wrote no result`;
      if ((!n1 && runs.node1.timedOut) || (!n2 && runs.node2.timedOut)) a.cut = why; else a.blind.push(why);
    } else if (!q) {
      if (runs.ours.timedOut) a.cut = `${k.id}: quaude's run was cut by the harness's timeout`;
      else if (oursRan && !died) a.differ.push({ id: k.id, line: "quaude's executor died at this case", causes: [], unexpected: true });
      else a.blind.push(`${k.id}: quaude's executor ${oursRan ? 'died before this case' : 'never ran a case'}`);
      died = true;
    } else if (oracleGaveNoAnswer(n1) || oracleGaveNoAnswer(n2)) {
      // node's own answer was the harness's: nothing about the API was read. Common to every run (a mode-0 file the
      // snapshot cannot open), so it is a case not judged, not a finding.
      a.unjudged++;
    } else if (!c.divergences[k.id]) {
      if (c.held[k.id] > 0) { a.equal++; if (!c.valued[k.id]) a.shape++; } else a.unjudged++;
    }
  }

  const apiById = new Map(plan.cases.map((k) => [k.id, k.api]));
  const seen = new Set();
  let tolerated = 0;
  for (const [id, lines] of Object.entries(c.divergences)) {
    const causes = new Set();
    const unexplained = lines.filter((l) => {
      const leaf = K.leafOf(l);
      const k = leaf !== null && K.knownPair(id, leaf, platform);
      if (k) { seen.add(`${id}\u0000${leaf}`); causes.add(k.cause); tolerated++; }
      return !k;
    });
    if (unexplained.length) findings.push(`${id}\n      ${unexplained.slice(0, 8).join('\n      ')}${unexplained.length > 8 ? `\n      (+${unexplained.length - 8} more)` : ''}`);
    if (!runs.ours.results[id]) continue;   // filed above, as the death or the cut it is
    const a = file(apiById.get(id));
    if (oracleGaveNoAnswer(runs.node1.results[id]) || oracleGaveNoAnswer(runs.node2.results[id])) a.blind.push(`${id}: node gave the harness no answer to judge quaude's by`);
    else a.differ.push({ id, line: (unexplained[0] || lines[0]), causes: [...causes], unexpected: unexplained.length > 0 });
  }
  // a listed pair that no longer diverges (and that node held still for) is a finding: fixed things
  // leave known-divergences.json in the commit that fixes them
  const stale = K.pairsOn(platform).filter((p) => !seen.has(`${p.id}\u0000${p.leaf}`) && !(c.unjudgeable[p.id] || []).includes(p.leaf));
  const byCause = {};
  for (const p of stale) {
    (byCause[p.cause] = byCause[p.cause] || []).push(`${p.id} ${p.leaf}`);
    const api = apiById.get(p.id) || apiOf(p.id);
    if (api) file(api).stale.push(`${p.id} ${p.leaf} (${p.cause})`);
  }
  for (const [cause, ps] of Object.entries(byCause)) {
    findings.push(`${ps.length} field(s) listed under ${cause} no longer diverge: drop them from test/shim-differential/known-divergences.json (freeze.cjs), and the cause's BACKLOG.md line if none is left: ${ps.slice(0, 6).join('; ')}${ps.length > 6 ? ' ...' : ''}`);
  }
  misclassified(plan.cases, c.unjudgeable).forEach(instrument);
  return { findings, examined: c.compared, unjudgeable: c.unjudgeable, divergent: Object.keys(c.divergences).length, tolerated, apis,
    uncovered: plan.uncovered };
}

const list = (xs, n) => `${xs.slice(0, n).join('; ')}${xs.length > n ? `; +${xs.length - n} more` : ''}`;

// judge()'s record of one API -> { verdict, detail, failed } or { why } (no cell). `failed`: the gate fails for it.
function cellOf(a) {
  const judged = a.equal + a.differ.length;
  if (a.differ.length) {
    const causes = [...new Set(a.differ.flatMap((d) => d.causes))].sort();
    const unexpected = a.differ.filter((d) => d.unexpected);
    return { verdict: 'diverge', failed: unexpected.length > 0 || a.stale.length > 0,
      detail: `${a.differ.length} of ${judged} judged case(s) differ from node (`
        + `${[causes.length ? `known: ${causes.join(', ')}` : '', unexpected.length ? `${unexpected.length} NOT known` : ''].filter(Boolean).join('; ')}): `
        + list([...unexpected, ...a.differ.filter((d) => !d.unexpected)].map((d) => `${d.id} ${d.line}`), 6) };
  }
  if (a.cut) return { why: `cut: ${a.cut}` };   // after the differences seen before it: a cut case withholds a match, never those
  if (!a.cases) return { why: 'no case ran on this platform' };
  if (a.blind.length) return { why: a.blind[0] };
  if (a.stale.length) {
    return { verdict: 'diverge', failed: true,
      detail: `${a.stale.length} listed divergence(s) no longer diverge, which fails the differential for this API until `
        + `known-divergences.json drops them: ${list(a.stale, 4)}` };
  }
  if (!a.equal) return { why: `none of its ${a.cases} case(s) could be judged: node's own two runs disagreed on them, or gave the harness no answer` };
  if (a.shape === a.equal) return { shapeOnly: true, why: `shape only: its ${a.equal} equal case(s) compare a type, a sign or member names, never the answer` };
  const limits = [a.shape && `${a.shape} by type, sign or member names only`, a.unjudged && `${a.unjudged} more not judgeable`,
    a.capped && `the plan's cap left out ${a.capped} more`, a.truncated && `${a.truncated} call shape(s) cut to the driver's argument count`].filter(Boolean);
  return { verdict: 'match', failed: false, detail: `${a.equal} case(s) equal${limits.length ? ` (${limits.join('; ')})` : ''}` };
}

// -> { cells: { api: { verdict, detail, failed } }, silent: { api: why }, shapeOnly: [api] (silent too) }: every API judged, uncovered or planned is in
// exactly one of cells and silent.
function apiCells({ apis, uncovered = [] }) {
  const cells = {};
  const silent = {};
  const shapeOnly = [];
  for (const [api, a] of Object.entries(apis)) {
    const c = cellOf(a);
    if (c.why) { silent[api] = c.why; if (c.shapeOnly) shapeOnly.push(api); } else cells[api] = c;
  }
  for (const api of uncovered) if (!cells[api]) silent[api] = 'UNCOVERED (test/shim-differential/table.cjs says why)';
  return { cells, silent, shapeOnly };
}

module.exports = { judge, apiCells, apiOf };
