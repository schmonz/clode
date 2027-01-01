'use strict';
// baude-soak.online.test.cjs — plan 2a's reliability gate on linux-x64 and linux-arm64: real upstream Claude Code at baudePin(),
// blobulated into one baude file (test/lib/baude-online.cjs), run as `baude -p hello` BAUDE_SOAK_N times (default 100)
// through scripts/probe/baude-soak.sh. With no login, the expected result is exit 1 and "Not logged in" within 90 s; at
// least ceil(0.99 * N) runs must get it. The runs share one temp HOME and unpack cache, as one user's would, so only
// the first run unpacks. A hung run's whole tree is SIGKILLed by the harness (SIGTERM does not stop a hung Claude
// under Blink), and the harness itself is SIGKILLed if it overruns N runs' worth of time.
// Each run gets a different PAD length, so the soak covers 48 stack layouts (see RUNNER).
// Plan 2a Task 4's Blink patches (0007-0010) brought it from 61/100 to 100/100 (docs/baude-reliability.md, "Final
// soak"). Online, Linux x64 or arm64, like test/runtimes/blink/blink-claude.online.test.cjs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO, why, baudeFile, claudeEnv } = require('../../lib/baude-online.cjs');

const SOAK = path.join(REPO, 'scripts', 'probe', 'baude-soak.sh');
const LAYOUTS = 48;

// Whether a run hangs at startup is decided by the exact bytes of its environment and paths (docs/baude-reliability.md,
// hang-no-output: PAD lengths 11..26 hung 16/16 in one directory, the lengths around them did not). One fixed
// process.env would test one stack layout only: 100/100 hangs or none of that class. So each run gets
// PAD=<((run-1) mod 48) zeros>, three 16-byte alignment classes, as the doc's baseline did. The wrapper keeps each run's
// output (to tell a hang that printed nothing from one that hung after its answer), then prints it for the harness and
// exits with baude's status. It is baude's parent, so the harness's kill of a hung run's tree reaches baude.
const RUNNER = `#!/bin/sh
d=$1; shift
i=$(( $(cat "$d/ctr" 2>/dev/null || echo 0) + 1 )); echo "$i" >"$d/ctr"
k=$(( (i - 1) % ${LAYOUTS} )); PAD=$(printf "%0\${k}d" 0); [ "$k" = 0 ] && PAD=
export PAD
echo "$k" >"$d/runs/$i.pad"
"$@" >"$d/runs/$i.out" 2>&1
rc=$?
cat "$d/runs/$i.out"
exit $rc
`;

// One line per class, from the harness's TSV rows and each run's kept output.
function breakdown(rows, runs) {
  const count = {};
  const lines = [];
  for (const line of rows.split('\n').filter(Boolean)) {
    const [run, result, rc] = line.split('\t');
    const read = (ext) => { try { return fs.readFileSync(path.join(runs, `${run}.${ext}`), 'utf8'); } catch { return ''; } };
    const out = read('out');
    let cls = result;
    if (result === 'hang') cls = /Not logged in/.test(out) ? 'hang-after-output' : 'hang-no-output';
    else if (result === 'crash') {
      cls = /kind=invalid/.test(out) ? 'crash-panic-connecting-socket'
        : /Segmentation fault/.test(out) ? 'crash-segv'
          : `crash-rc${rc}`;
    }
    count[cls] = (count[cls] || 0) + 1;
    lines.push(`${line}\tpad=${read('pad').trim()}\t${cls}`);
  }
  const summary = Object.entries(count).sort().map(([k, v]) => `${k}=${v}`).join(' ');
  return `${summary}\nrun result rc seconds pad class\n${lines.join('\n')}`;
}

// Per-run seconds (the TSV's 4th column) as min, median and max, for the soak's record (plan 2c needs median and max).
function seconds(rows) {
  const s = rows.split('\n').filter(Boolean).map((l) => Number(l.split('\t')[3])).sort((a, b) => a - b);
  if (!s.length) return 'seconds: no rows';
  const mid = s.length >> 1;
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  return `seconds: n=${s.length} min=${s[0]} median=${median} max=${s[s.length - 1]}`;
}

test('baude-soak-p-hello', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const n = Number(process.env.BAUDE_SOAK_N || 100);
  assert.ok(Number.isInteger(n) && n > 0, `BAUDE_SOAK_N must be a positive integer, not ${process.env.BAUDE_SOAK_N}`);
  const limit = Number(process.env.BAUDE_SOAK_LIMIT || 90); // seconds a run may take; a slow host needs more
  assert.ok(Number.isInteger(limit) && limit > 0, `BAUDE_SOAK_LIMIT must be a positive integer, not ${process.env.BAUDE_SOAK_LIMIT}`);
  const library = process.env.LIFT_SOAK_LIBRARY;
  const expected = process.env.LIFT_SOAK_EXPECTED;
  if (library !== undefined || expected !== undefined) {
    assert.ok(library && path.isAbsolute(library) && fs.lstatSync(library).isFile());
    assert.match(expected, /^[a-f0-9]{64}(:[a-f0-9]{64}){2}$/);
  }
  const { baude } = await baudeFile();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-soak-'));
  try {
    const proj = path.join(dir, 'proj');
    const runs = path.join(dir, 'runs');
    fs.mkdirSync(proj);
    fs.mkdirSync(runs);
    const runner = path.join(dir, 'run-padded.sh');
    const env = claudeEnv(dir);
    if (library) {
      env.BLINK_LIFT = library;
      env.BLINK_LIFT_TRACE = 'first';
      env.BLINK_LIFT_EXPECTED = expected;
      env.BAUDE_MEMORY = 'table';
      delete env.LIFT_SOAK_LIBRARY;
      delete env.LIFT_SOAK_EXPECTED;
    }
    fs.writeFileSync(runner, library ? RUNNER.replace('export PAD',
      'export PAD\nexport BLINK_LOG_FILENAME="$d/runs/$(printf "%010d" "$i").log"') : RUNNER);
    const tsv = path.join(dir, 'soak.tsv');
    const r = spawnSync('/bin/sh', [SOAK, '-n', String(n), '-t', String(limit), '-e', '1', '-m', 'Not logged in', '-o', tsv,
      '--', '/bin/sh', runner, dir, baude, '-p', 'hello'],
    { encoding: 'utf8', cwd: proj, env, timeout: n * (limit + 30) * 1000, killSignal: 'SIGKILL' });
    const m = /soak: N=(\d+) ok=(\d+) crash=(\d+) hang=(\d+) wrong=(\d+)/.exec(r.stdout);
    assert.ok(m, `baude-soak.sh printed no summary (exit ${r.status}, signal ${r.signal}): ${r.stdout}${r.stderr}`);
    t.diagnostic(m[0]);
    const rows = fs.readFileSync(tsv, 'utf8');
    t.diagnostic(seconds(rows));
    assert.strictEqual(Number(m[1]), n, `the soak ran ${m[1]} of ${n}:\n${breakdown(rows, runs)}`);
    if (library) {
      const { checkSoak } = require('../../../tools/lift/check.cjs');
      const { read } = require('../../../tools/lift/record.cjs');
      for (let i = 1; i <= n; i++)
        checkSoak(read(path.join(runs, String(i).padStart(10, '0') + '.log'), 16 * 1024 * 1024).toString(), library, 'run ' + i);
      t.diagnostic('translation selection and progress verified in ' + n + ' runs');
    }
    const need = Math.ceil(0.99 * n);
    assert.ok(Number(m[2]) >= need, `${m[0]}: ${m[2]} ok, the gate needs ${need}. Runs sweep ${LAYOUTS} env layouts `
      + `(PAD); a hang-no-output that repeats at the same pad is the layout-decided hang, not a new regression.\n`
      + breakdown(rows, runs));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
