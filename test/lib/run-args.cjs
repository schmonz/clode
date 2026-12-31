'use strict';
// run-args.cjs — test/run.mjs's command line, parsed. PURE, so it is tested without starting a suite.
//
// --test-concurrency=N is node --test's own option, handed to both passes: how many test files run at once. Unset, node
// picks from the CPU count, which is right for a CI runner and wrong for a box other sessions share: this suite's files
// each spawn engines and built binaries, and on 2026-12-25 one default run put an 8-CPU Mac at a load over 200.
const USAGE = 'usage: node test/run.mjs [--online|--offline] [--test-concurrency=N] [test/<file>.test.cjs ...]';

// -> { online, nodeArgs, files } | { error }. Options come before the files; `nodeArgs` go to node --test as they are.
function parseRunArgs(argv) {
  const rest = [...argv];
  let mode = null;
  let nodeArgs = [];
  while (/^--/.test(rest[0] || '')) {
    const a = rest.shift();
    const m = /^--test-concurrency=([1-9]\d*)$/.exec(a);
    if (m) nodeArgs = [`--test-concurrency=${m[1]}`];
    else if ((a === '--online' || a === '--offline') && mode === null) mode = a;
    else return { error: USAGE };
  }
  return { online: mode === '--online', nodeArgs, files: rest };
}

module.exports = { USAGE, parseRunArgs };
