// A node:test reporter that writes what a CI job's tests did, one JSON line per test: the record
// test/build-gates/tool-coverage-gates.test.cjs reads (CLODE_CELL_JOB=<job> CLODE_CELL_RAN=<dir>)
// to say which tool x mode x engine cells that job actually drove. A cell is driven only where a
// job runs its driver's test AND the test passes; a test that merely exists, or skips, drives
// nothing (observability plan Task 1).
//
// Used beside the human-readable reporter, never instead of it:
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=./test/cell-reporter.mjs --test-reporter-destination="$CELLS/<step>.jsonl" FILES
//
// One line per finished test: { type: 'test:pass' | 'test:fail', file, line, name, nesting, platform, arch,
// skip?, todo? }. `line` is the line of the test(...) call, which is how the gate names a test;
// `skip`/`todo` carry the reason (node:test reports a skipped test as test:pass).
// A skip saying "no runnable native" carries `nativeAt`: the native this job could in fact run (provider-resolve's
// runnableNative, asked once, only when such a skip happens), or null. gates-ran-in-ci reports one with a nativeAt.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let nativeAt;
function nativeHere() {
  if (nativeAt === undefined) {
    try { nativeAt = require('./lib/provider-resolve.cjs').runnableNative() || null; } catch { nativeAt = null; }
  }
  return nativeAt;
}
export default async function* cellReporter(source) {
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const d = event.data || {};
    const rec = { type: event.type, file: d.file, line: d.line, name: d.name, nesting: d.nesting,
      platform: process.platform, arch: process.arch };
    if (d.skip !== undefined) rec.skip = d.skip === true ? '' : String(d.skip);
    if (d.todo !== undefined) rec.todo = d.todo === true ? '' : String(d.todo);
    if (rec.skip && require('./lib/provider-resolve.cjs').NATIVE_ABSENT_SKIP.test(rec.skip)) rec.nativeAt = nativeHere();
    yield `${JSON.stringify(rec)}\n`;
  }
}
