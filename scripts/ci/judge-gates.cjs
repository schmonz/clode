#!/usr/bin/env node
'use strict';
// CI's gates-ran-in-ci verdict for ONE job, on records made HERE, before a push.
//
//   node scripts/ci/judge-gates.cjs <job-id> <records.jsonl | dir> ...
//
// The records are test/cell-reporter.mjs's (one JSON line per finished test), from a local run of that job's own file
// set: scripts/probe/linux-oracle.sh does node-shim-oracle in its container, scripts/probe/darwin-oracle.sh does
// node-shim-oracle-darwin on a Mac. The judgement is test/ci-gates.cjs's checkRan, the one the aggregator runs, with
// the manifest cut to this job.
//
// WHY (2026-12-07). CI 47742324164 went red on gates-ran-in-ci alone: two keychain rows SKIPPED in
// node-shim-oracle-darwin ("not a darwin carve", on a darwin carve the harness could no longer read). Here the same
// rows passed, because a bare local run resolved ~/.local/bin/claude (2.1.332), and the full suite never judges a skip.
// A skip is only red in the aggregator, so the aggregator's judgement has to be runnable here.
//
// Exit 1 on any DARK finding (a gate or accounted test that REPORTED skipped or failed): exactly what turns the
// aggregator red. What the local run never reached (UNOBSERVED: a step this script's caller does not reproduce) is
// listed, not counted.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const G = require('../../test/ci-gates.cjs');

function judge(jobId, recordPaths, { registry = G.loadRegistry() } = {}) {
  const job = G.MANIFEST.jobs.find((j) => j.id === jobId);
  if (!job) throw new Error(`no job ${jobId} in test/ci-gates.cjs's ci manifest (${G.MANIFEST.jobs.map((j) => j.id).join(', ')})`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-gates-'));
  try {
    const dir = path.join(root, `gates-ran-${jobId}`);
    fs.mkdirSync(dir);
    let n = 0;
    for (const p of recordPaths) {
      const files = fs.statSync(p).isDirectory()
        ? fs.readdirSync(p, { recursive: true }).filter((f) => String(f).endsWith('.jsonl')).map((f) => path.join(p, String(f)))
        : [p];
      for (const f of files) fs.copyFileSync(f, path.join(dir, `${n++}.jsonl`));
    }
    const manifest = { ...G.MANIFEST, jobs: [job] };
    // The job "concluded skipped": what is ABSENT from these records is a step not reproduced here (UNOBSERVED), while
    // a reported skip or failure stays DARK, as checkRan holds it.
    const needs = { [G.needKey(job, manifest)]: { result: 'skipped' } };
    const r = G.checkRan({ manifest, records: G.readRecords(root, [job]), registry, needs });
    const dark = r.findings.filter((f) => f.startsWith('DARK'));
    const unobserved = r.findings.filter((f) => f.startsWith('UNOBSERVED'));
    return { dark, unobserved, note: r.note };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

if (require.main === module) {
  const [jobId, ...paths] = process.argv.slice(2);
  if (!jobId || !paths.length) { console.error('usage: judge-gates.cjs <job-id> <records.jsonl | dir> ...'); process.exit(2); }
  const { dark, unobserved } = judge(jobId, paths);
  if (unobserved.length) {
    console.log(`judge-gates: ${unobserved.length} not reached here (a step this run does not reproduce; CI runs it):`);
    for (const f of unobserved) console.log(`  ${f.replace(/^UNOBSERVED \([^)]*\): /, '')}`);
  }
  for (const f of dark) console.log(f);
  console.log(`judge-gates: ${jobId}: ${dark.length ? `${dark.length} DARK — gates-ran-in-ci would be red` : 'no DARK finding'}`);
  process.exit(dark.length ? 1 : 0);
}

module.exports = { judge };
