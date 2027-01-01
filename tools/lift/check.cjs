'use strict';
// Private smoke comparison for a locally produced, verified library.
// Never load third-party libraries to evaluate a map.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { read, withBaude, workload } = require('./record.cjs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function checkSelection(log, lib, label = 'soak', automatic = false) {
  const lines = log.split('\n');
  const memory = lines.filter(l => / memory: (direct|page table)/.test(l));
  const selection = lines.filter(l => l.includes(' lift: '));
  const mismatch = () => { throw new Error(label + ' selection mismatch'); };
  const reason = automatic ? 'page-table library' : 'asked for';
  if (memory.length !== 1 || !memory[0].endsWith(' memory: page table (' + reason + ')')) mismatch();
  if (lib === null) {
    if (selection.length) mismatch();
    return;
  }
  // Exec calls LiftLoad again. A forked process can share the log.
  if (!selection.length) mismatch();
  const seen = new Set();
  for (const line of selection) {
    const match = /:blink\/lift\.c:\d+:([1-9]\d*) lift: using (.*)$/.exec(line);
    if (!match || match.index > line.indexOf(' lift: ') ||
        match[2] !== lib || seen.has(match[1])) mismatch();
    seen.add(match[1]);
  }
  return seen.values().next().value;
}

// A child may also accept the library. Only the first accepting thread
// can satisfy the prompt gate, and a same-PC handoff makes no progress.
function checkSoak(log, lib, label, automatic = false) {
  const initial = checkSelection(log, lib, label, automatic);
  const pc = '(0|[1-9a-f][0-9a-f]{0,15})';
  const step = new RegExp('^I[0-9T:.-]*:blink/lift\\.c:[0-9]+:' + initial + ' lift-trace: ' + pc + ' ' + pc + '$');
  let loaded = false;
  for (const line of log.split('\n')) {
    if (line.includes(' lift: using ')) loaded = true;
    const match = loaded && step.exec(line);
    if (match && match[1] !== match[2]) return initial;
  }
  throw new Error(label + ' missing translated progress');
}

function checkLaunch(log, lib, label) {
  const initial = checkSoak(log, lib, label, true);
  const timing = new RegExp('^I[0-9T:.-]*:blink/lift\\.c:[0-9]+:' + initial +
    ' lift-time: .* id_cache=(off|miss|hit|bypass) ', 'm').exec(log);
  if (!timing) throw new Error(label + ' missing initial translation timing');
  return timing[1];
}

async function compare(build, file, digest, version, list, manifest, library, run = spawnSync) {
  const map = read(list, 3 * 1024 * 1024);
  if (!map.toString('utf8').startsWith(digest + '\nfunctions-v1\n'))
    throw new Error('unexpected guest map');
  const expected = [digest, sha(map), sha(read(manifest, 65536))].join(':');
  const lib = path.resolve(library);
  return withBaude(build, file, digest, version, (root, out) => {
    const rows = [];
    for (const name of ['version', 'prompt']) {
      let baseline;
      for (const mode of ['plain', 'translated']) {
        const cwd = path.join(root, name + '-' + mode);
        fs.mkdirSync(cwd, { mode: 0o700 });
        const plain = mode === 'plain';
        const start = performance.now();
        const result = workload(run, out, version, name, cwd, plain ? {} :
          { BLINK_LIFT: lib, BLINK_LIFT_EXPECTED: expected });
        const ms = Math.round(performance.now() - start);
        checkSelection(read(path.join(cwd, 'blink.log'), 16 * 1024 * 1024).toString(),
          plain ? null : lib, name + ' ' + mode);
        if (plain) baseline = result;
        else if (baseline.stdout !== result.stdout || baseline.stderr !== result.stderr)
          throw new Error(name + ' output differs');
        rows.push({ name, mode, ms });
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    }
    return rows;
  });
}

module.exports = { compare, checkSelection, checkSoak, checkLaunch };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 7) {
    console.error('usage: node check.cjs BLINK_BUILT GUEST SHA256 VERSION MAP MANIFEST LIBRARY');
    process.exitCode = 1;
  } else compare(...args).then(rows => console.log(JSON.stringify(rows))).catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
