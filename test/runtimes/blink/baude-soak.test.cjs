'use strict';
// baude-soak.test.cjs — scripts/probe/baude-soak.sh, the harness that counts how often a command (Claude Code under
// Blink, later) comes back as expected, crashes, hangs or gives the wrong answer. Driven here by stub commands:
//   - ok / crash / wrong classification, from the exit code and the combined-output regex;
//   - a hang (the timeout) is killed as a whole process group, rc 137, and no descendant survives;
//   - the script is POSIX sh: it parses under `sh -n`, and under dash when dash is there.
// POSIX shell, kill and ps are the subject, so the whole file is skipped on Windows (plan 3).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../../..');
const SOAK = path.join(REPO, 'scripts', 'probe', 'baude-soak.sh');
const NO_POSIX = process.platform === 'win32' ? 'POSIX sh, kill and ps; Windows is plan 3' : false;
// baude-soak.sh sweeps no orphans on macOS (not a soak host; a sweep there is unexercised), so the sweep tests skip.
const NO_SWEEP = NO_POSIX || (process.platform === 'darwin' ? 'baude-soak.sh does not sweep orphans on macOS' : false);

function scene(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-soak-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

// Run in the scene, not the checkout: a stub that kills itself with SIGSEGV dumps core in its cwd (core_pattern
// `core` in baude-dev), and the full suite fails a run that writes into the checkout ("created core").
function soak(d, args, cmd) {
  const out = path.join(d, 'out.tsv');
  const r = spawnSync('sh', [SOAK, ...args, '-o', out, '--', ...cmd], { encoding: 'utf8', timeout: 60000, cwd: d });
  const rows = fs.existsSync(out)
    ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t')) : [];
  return { r, rows };
}

const have = (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0;

test('classifies-ok: expected rc and regex, every run', { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  const { r, rows } = soak(d, ['-n', '3', '-t', '20', '-e', '1', '-m', 'Not logged in'],
    ['sh', '-c', 'echo Not logged in; exit 1']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^soak: N=3 ok=3 crash=0 hang=0 wrong=0$/m);
  assert.deepStrictEqual(rows.map((x) => [x[0], x[1], x[2]]), [['1', 'ok', '1'], ['2', 'ok', '1'], ['3', 'ok', '1']]);
  assert.ok(rows.every((x) => /^\d+$/.test(x[3])), 'seconds is a whole number');
});

test('classifies-crash: death by signal is crash, rc 128+signum', { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  const { r, rows } = soak(d, ['-n', '2', '-t', '20'], ['sh', '-c', 'kill -SEGV $$']);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /^soak: N=2 ok=0 crash=2 hang=0 wrong=0$/m);
  assert.deepStrictEqual(rows.map((x) => [x[1], x[2]]), [['crash', '139'], ['crash', '139']]);
});

test('classifies-wrong: right rc without the regex, and the wrong rc with it', { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  let g = soak(d, ['-n', '1', '-t', '20', '-e', '1', '-m', 'Not logged in'], ['sh', '-c', 'echo hello; exit 1']);
  assert.strictEqual(g.r.status, 1);
  assert.match(g.r.stdout, /^soak: N=1 ok=0 crash=0 hang=0 wrong=1$/m);
  assert.deepStrictEqual(g.rows.map((x) => [x[1], x[2]]), [['wrong', '1']]);
  g = soak(d, ['-n', '1', '-t', '20', '-e', '1', '-m', 'Not logged in'], ['sh', '-c', 'echo Not logged in; exit 0']);
  assert.strictEqual(g.r.status, 1);
  assert.deepStrictEqual(g.rows.map((x) => [x[1], x[2]]), [['wrong', '0']]);
});

test('the regex sees stderr as well as stdout', { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  const { r } = soak(d, ['-n', '1', '-t', '20', '-e', '1', '-m', 'Not logged in'],
    ['sh', '-c', 'echo Not logged in >&2; exit 1']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('classifies-hang-and-kills-tree: timeout kills the whole group, rc 137, no survivors', { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  const marker = 'soakmarker' + crypto.randomBytes(6).toString('hex');
  // A grandchild shell (argv carries the marker) that outlives its parent unless the whole group is killed.
  const stub = path.join(d, 'stub.sh');
  fs.writeFileSync(stub, [
    '#!/bin/sh',
    `sh -c 'sleep 300; : ${marker}' &`,
    `sh -c 'sleep 300; : ${marker}-2' &`,
    'sleep 300', '',
  ].join('\n'));
  const t0 = Date.now();
  const { r, rows } = soak(d, ['-n', '1', '-t', '2'], ['sh', stub]);
  const took = Date.now() - t0;
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /^soak: N=1 ok=0 crash=0 hang=1 wrong=0$/m);
  assert.deepStrictEqual(rows.map((x) => [x[1], x[2]]), [['hang', '137']]);
  assert.ok(took < 30000, `the run was cut at the timeout, not at the stub's own end (${took} ms)`);
  const ps = spawnSync('ps', ['-ax', '-o', 'args='], { encoding: 'utf8' });
  const left = ps.stdout.split('\n').filter((l) => l.includes(marker));
  assert.deepStrictEqual(left, [], 'no process with the stub marker survives');
});

// NetBSD (measured 2026-12-20, report-t2-diag.txt): `sh -c 'exec sleep 30'` makes the command itself the sleep; the
// watcher STOPs it, a `set -m` shell's `wait` returns on the stop, and the parent then killed the watcher before the
// watcher's KILL ran, leaving the sleep STOPped under init. Whatever the shell, a hung command must be dead afterwards:
// neither running nor stopped. (Not provably the same ordering on Linux; this pins the outcome, and a stopped
// leftover shows as state T.)
test('classifies-hang-and-kills-tree: a self-exec\'ing command is dead, not stopped, after a hang',
  { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  const secs = String(40000 + crypto.randomBytes(2).readUInt16BE(0) % 9000);
  for (const [what, cmd] of [['exec', ['sh', '-c', `exec sleep ${secs}`]], ['plain', ['sleep', secs]]]) {
    const { r, rows } = soak(d, ['-n', '2', '-t', '1'], cmd);
    assert.match(r.stdout, /^soak: N=2 ok=0 crash=0 hang=2 wrong=0$/m, what);
    assert.deepStrictEqual(rows.map((x) => [x[1], x[2]]), [['hang', '137'], ['hang', '137']], what);
    const ps = spawnSync('ps', ['-ax', '-o', 'stat=', '-o', 'args='], { encoding: 'utf8' });
    const left = ps.stdout.split('\n').filter((l) => l.includes(`sleep ${secs}`));
    assert.deepStrictEqual(left, [], `${what}: no sleep ${secs} survives, running or stopped`);
  }
});

// Per-run seconds come from a monotonic clock where the host has one (/proc/uptime: Linux, and NetBSD's procfs), so a
// wall-clock step during a run is not the run's time; the plan-2b linux-x64 re-soak printed -4 s from `date +%s`. A
// stub `date` on PATH steps the wall clock an hour per call, back and then forward. Never negative anywhere; on a host
// with /proc/uptime the step does not show at all.
test('seconds: a wall-clock step is never a negative or hour-long run', { skip: NO_POSIX }, (t) => {
  const d = scene(t);
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  const uptime = (() => { try { fs.readFileSync('/proc/uptime'); return true; } catch { return false; } })();
  for (const [what, step] of [['back', -3600], ['forward', 3600]]) {
    fs.writeFileSync(path.join(bin, 'date'), [
      '#!/bin/sh',
      `n=$(cat "${d}/calls" 2>/dev/null || echo 0); echo $((n + 1)) >"${d}/calls"`,
      `echo $((1000000 + n * (${step})))`, ''].join('\n'), { mode: 0o755 });
    fs.rmSync(path.join(d, 'calls'), { force: true });
    const out = path.join(d, 'out.tsv');
    const r = spawnSync('sh', [SOAK, '-n', '2', '-t', '20', '-o', out, '--', 'true'],
      { encoding: 'utf8', timeout: 60000, cwd: d, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const rows = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
    assert.match(r.stdout, /^soak: N=2 ok=2 crash=0 hang=0 wrong=0$/m, `${what}: ${r.stdout}${r.stderr}`);
    const secs = rows.map((x) => x[3]);
    assert.ok(secs.every((x) => /^\d+$/.test(x)), `${what}: seconds are whole and never negative: ${secs}`);
    if (uptime) assert.ok(secs.every((x) => Number(x) < 60), `${what}: /proc/uptime, not the stepped date: ${secs}`);
  }
});

function leftovers(marker, secs) {
  const ps = spawnSync('ps', ['-ax', '-o', 'stat=', '-o', 'args='], { encoding: 'utf8' });
  return ps.stdout.split('\n').filter((l) => (l.includes(marker) || l.includes(`sleep ${secs}`)) && !/^\s*Z/.test(l));
}

// A run's orphans are swept after every run, not only after a hang: CMD runs with BAUDE_SOAK_RUN=<unique per run> in
// its environment, and every process that still carries it after the run is killed. Process groups are not used
// (NetBSD's sh gives none without a tty). The sleeper here is double-forked: reparented away before CMD exits, so no
// walk from CMD's pid can reach it.
test('orphans: a command that double-forks a sleeper leaves nothing behind, whatever its result',
  { skip: NO_SWEEP }, (t) => {
  const d = scene(t);
  const secs = String(41000 + crypto.randomBytes(2).readUInt16BE(0) % 9000);
  for (const [what, end, res, rc] of [['ok', 'exit 0', 'ok', '0'], ['crash', 'kill -SEGV $$', 'crash', '139'],
    ['wrong', 'exit 3', 'wrong', '3']]) {
    const marker = 'orphanmarker' + crypto.randomBytes(6).toString('hex');
    const { rows } = soak(d, ['-n', '1', '-t', '20'],
      ['sh', '-c', `( sh -c 'sleep ${secs}; : ${marker}' & ) ; sleep 1; ${end}`]);
    assert.deepStrictEqual(rows.map((x) => [x[1], x[2]]), [[res, rc]], what);
    assert.deepStrictEqual(leftovers(marker, secs), [], `${what}: no double-forked sleeper survives the run`);
  }
});

// The sweep kills only the run's own processes: not one carrying another run's marker, not one without any.
test('orphans: the sweep spares processes outside the run', { skip: NO_SWEEP }, (t) => {
  const d = scene(t);
  const { spawn } = require('node:child_process');
  const secs = String(51000 + crypto.randomBytes(2).readUInt16BE(0) % 9000);
  const kids = [{ BAUDE_SOAK_RUN: 'baude-soak.XXXXXX-000001' }, {}].map((extra) => {
    const k = spawn('sleep', [secs], { detached: true, stdio: 'ignore', env: { ...process.env, ...extra } });
    k.unref();
    return k;
  });
  t.after(() => kids.forEach((k) => { try { process.kill(k.pid, 'SIGKILL'); } catch { /* gone */ } }));
  const { rows } = soak(d, ['-n', '2', '-t', '20'], ['sh', '-c', '( sleep 300 & ) ; exit 0']);
  assert.deepStrictEqual(rows.map((x) => x[1]), ['ok', 'ok']);
  for (const k of kids) assert.doesNotThrow(() => process.kill(k.pid, 0), `pid ${k.pid} outside the soak is alive`);
});

test('posix-only: parses under sh -n, and under dash when present', { skip: NO_POSIX }, () => {
  assert.strictEqual(spawnSync('sh', ['-n', SOAK]).status, 0);
  if (have('dash')) assert.strictEqual(spawnSync('dash', ['-n', SOAK]).status, 0);
  if (have('checkbashisms')) assert.strictEqual(spawnSync('checkbashisms', [SOAK]).status, 0);
  const src = fs.readFileSync(SOAK, 'utf8');
  assert.ok(!/\btimeout\b\s+\d|\bsetsid\b|\[\[|\bdeclare\b|\blocal -a\b/.test(src.replace(/^\s*#.*$/gm, '')),
    'no timeout(1), setsid, [[ or arrays');
  assert.ok(src.startsWith('#!/bin/sh'));
});
