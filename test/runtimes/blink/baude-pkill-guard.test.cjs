'use strict';
// What the baude prefix's pkill/pgrep guard (BAUDE_PKILL_GUARD, libexec/clode-launch.cjs) does, under every bash and
// zsh this host has. Most tests put stand-in pgrep and pkill first on PATH: the pgrep prints the pids a test names
// (so the self-match a NetBSD or busybox pgrep makes can be reproduced on any host) and records its arguments, and
// the pkill records its arguments and signals nothing. One test uses the host's real pgrep and pkill, on a sleep this
// test starts with a tag no other process carries, matched by an anchored pattern. Nothing here signals any process
// but this test's own.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { BAUDE_PKILL_GUARD } = require('../../../libexec/clode-launch.cjs');

const isExe = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };
const WIN = process.platform === 'win32';
// kind -> each one of it this host has (a Mac can have /bin/bash 3.2 and a newer one on PATH)
const shellsOf = (kind) => {
  const seen = new Map();
  for (const p of [`/bin/${kind}`, ...(process.env.PATH || '').split(':').map((d) => path.join(d, kind))].filter(isExe)) {
    const real = fs.realpathSync(p);
    if (!seen.has(real)) seen.set(real, p);
  }
  return [...seen.values()];
};
const SHELLS = { bash: WIN ? [] : shellsOf('bash'), zsh: WIN ? [] : shellsOf('zsh') };
// Every row is registered on every host under one name, and skipped by name where it cannot run: the name holds no path,
// so CI's rows agree on which test it is, and no stand-in exists that every job skips (test/skip-classes.cjs).
const skipOf = (kind) => (WIN ? 'the guard is bash and zsh text for baude, which does not run on Windows'
  : SHELLS[kind].length ? false : `no ${kind} on this host`);
// Every shell is tried, and one new error names each that failed: the spec reporter prints an error's stack and the TAP
// one its message, and only an error made with the names in its message holds them in both.
async function underEach(shells, fn) {
  const failed = [];
  for (const sh of shells) {
    try { await fn(sh); } catch (e) { failed.push(`${sh}: ${(e && e.stack) || e}`); }
  }
  if (failed.length) throw new Error(`failed under ${failed.length} of ${shells.length} shell(s)\n${failed.join('\n')}`);
}
function each(title, fn, kinds = ['bash', 'zsh']) {
  for (const kind of kinds) {
    test(`${kind}: ${title}`, { skip: skipOf(kind) }, async () => {
      await underEach(SHELLS[kind], fn);
    });
  }
}
const isBash = (sh) => path.basename(sh).startsWith('bash');

const dirs = [];
function tmp() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-pkguard-')));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// A stand-in dir: pgrep appends its argv to $STUB_PGLOG and prints $STUB_PIDS (one per line; rc 1 if empty), or
// $STUB_OUT with rc $STUB_RC; pkill appends its argv to $STUB_LOG.
function stubs(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nprintf "%s|" "$@" >> "$STUB_PGLOG"; echo >> "$STUB_PGLOG"\n'
    + 'if [ -n "${STUB_RC-}" ]; then [ -n "${STUB_OUT-}" ] && printf "%s\\n" "$STUB_OUT"; exit "$STUB_RC"; fi\n'
    + '[ -n "${STUB_PIDS-}" ] || exit 1\nfor p in $STUB_PIDS; do echo "$p"; done\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'pkill'),
    '#!/bin/sh\nprintf "%s|" "$@" >> "$STUB_LOG"; echo >> "$STUB_LOG"; exit 0\n', { mode: 0o755 });
  return bin;
}

// Run COMMAND under SHELL after the guard, as the prefix hands it over: the text in an env var, eval'd.
function run(shell, command, { dir, env = {}, pre = '', stub = true }) {
  const e = { HOME: dir, PATH: process.env.PATH, STUB_LOG: path.join(dir, 'pkill.log'),
    STUB_PGLOG: path.join(dir, 'pgrep.log'), ...env };
  if (stub) e.PATH = `${path.join(dir, 'bin')}:${e.PATH}`;
  e.GUARD_CMD = BAUDE_PKILL_GUARD + command;
  // Mac zsh reads /etc/zshenv, whose path_helper puts /usr/bin first again: the stand-ins go back in front.
  const front = stub ? `PATH=${path.join(dir, 'bin')}:$PATH\n` : '';
  const script = `${front}${pre}\neval "$GUARD_CMD"`;
  return spawnSync(shell, ['-c', script], { env: e, encoding: 'utf8', timeout: 30000 });
}
const readLog = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const log = (dir) => readLog(path.join(dir, 'pkill.log'));
const pglog = (dir) => readLog(path.join(dir, 'pgrep.log'));
// The pid of the process that runs the next command here: inside a pipeline's side, a ( ) or a & job that is a
// fork of the shell, not $$ and not an ancestor of $$.
const HERE_PID = '$(exec sh -c "echo \\$PPID")';

test('a row tries every shell, and its failure names each one that failed, in the message and the stack', async () => {
  const tried = [];
  const e = await underEach(['/x/bash', '/y/bash', '/z/bash'], (sh) => { tried.push(sh); if (sh !== '/y/bash') assert.fail('off'); })
    .then(() => null, (err) => err);
  assert.deepStrictEqual(tried, ['/x/bash', '/y/bash', '/z/bash']);
  for (const text of [e.message, e.stack]) {
    assert.match(text, /failed under 2 of 3 shell\(s\)\n\/x\/bash: AssertionError.*off/);
    assert.match(text, /\n\/z\/bash: AssertionError.*off/);
    assert.doesNotMatch(text, /\/y\/bash/);
  }
  await underEach(['/x/bash'], () => {});
});

each('the guard defines pkill and pgrep as functions', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'type pkill; type pgrep', { dir });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /pkill is a (shell )?function/);
  assert.match(r.stdout, /pgrep is a (shell )?function/);
  assert.strictEqual(r.stderr, '');
});

each('pkill whose match is only another process runs the host pkill unchanged', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'pkill -f "qq-pkguard x"; echo rc=$?', { dir, env: { STUB_PIDS: '999999' } });
  assert.match(r.stdout, /rc=0/);
  assert.strictEqual(log(dir), '-f|qq-pkguard x|\n');
  assert.strictEqual(r.stderr, '');
});

// Review I1: through \builtin, local is an ordinary command; an unquoted ${1-} in it split under zsh's SH_WORD_SPLIT
// (zsh never ran pkill) and in bash ("not a valid identifier").
for (const [label, pre, kinds] of [['default options', ''], ['SH_WORD_SPLIT', 'setopt SH_WORD_SPLIT', ['zsh']]]) {
  each(`a first argument with a space and a glob reaches the probe and pkill whole (${label})`, (sh) => {
    const dir = tmp(); stubs(dir);
    fs.writeFileSync(path.join(dir, 'server.jsx'), '');
    const r = run(sh, `cd ${dir} && pkill "my server.js*"; echo rc=$?`, { dir, pre, env: { STUB_PIDS: '999999' } });
    assert.deepStrictEqual([r.stdout, r.stderr], ['rc=0\n', '']);
    assert.strictEqual(pglog(dir), 'my server.js*|\n');
    assert.strictEqual(log(dir), 'my server.js*|\n');
  }, kinds);
}

each('a first-argument signal and later options reach the host pkill as given', (sh) => {
  const dir = tmp(); stubs(dir);
  run(sh, 'pkill -9 -f qq-a; pkill -KILL -x qq-b; pkill --signal TERM -x qq-c', { dir, env: { STUB_PIDS: '999999' } });
  assert.strictEqual(log(dir), '-9|-f|qq-a|\n-KILL|-x|qq-b|\n--signal|TERM|-x|qq-c|\n');
  assert.strictEqual(pglog(dir), '-f|qq-a|\n-x|qq-b|\n-x|qq-c|\n');
});

each('a signal later than first is the probe\'s too (the host decides); -- ends the option scan', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'pkill -f -9 qq-l; pkill -f -- -9; pkill -x -- -n --signal=1 -e', { dir, env: { STUB_PIDS: '999999' } });
  assert.strictEqual(r.stderr, '');
  assert.strictEqual(pglog(dir), '-f|-9|qq-l|\n-f|--|-9|\n-x|--|-n|--signal=1|-e|\n');
  assert.strictEqual(log(dir), '-f|-9|qq-l|\n-f|--|-9|\n-x|--|-n|--signal=1|-e|\n');
});

// Review I2: the protected process must be the one RUNNING the function. Each form records, from inside the fork
// that runs pkill, that fork's own pid, and the stand-in pgrep names it (not $$, which the walk from $$ protects
// anyway). Without the `me` half of the walk these pass through to the host pkill.
each('pkill matching the process running it is refused, from a pipeline, a subshell and &', (sh) => {
  const dir = tmp(); stubs(dir);
  const forms = [
    `true | { export STUB_PIDS="${HERE_PID} 999999"; pkill -f qq-p; echo rc=$?; }`,
    `( export STUB_PIDS="${HERE_PID} 999999"; pkill -f qq-p; echo rc=$? )`,
    `{ export STUB_PIDS="${HERE_PID} 999999"; pkill -f qq-p; echo rc=$?; } & wait $!`,
    'export STUB_PIDS="$$ 999999"; pkill -f qq-p; echo rc=$?',
  ];
  for (const f of forms) {
    const r = run(sh, f, { dir });
    assert.match(r.stdout, /rc=1/, `${f}: ${r.stdout} ${r.stderr}`);
    assert.match(r.stderr, /clode refused this pkill: the pattern also matches the Claude Code session/, f);
  }
  assert.strictEqual(log(dir), '');
});

each('pgrep drops the process running it, through a pipeline and a subshell', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, `{ export STUB_PIDS="${HERE_PID} 999999"; pgrep -f qq; echo rc=$?; } | cat; `
    + `( export STUB_PIDS="${HERE_PID}"; pgrep -f qq; echo rc=$? )`, { dir });
  assert.strictEqual(r.stdout, '999999\nrc=0\nrc=1\n', r.stderr);
});

// Review I3: with -n the probe would see one pid, the newest; it must see every match.
each('pkill -n and -o: the probe sees every match, and a protected one refuses', (sh) => {
  const dir = tmp(); stubs(dir);
  // The newest match is this command's own shell ($$, listed last): refused, though another process matches.
  const r = run(sh, 'export STUB_PIDS="999999 $$"; pkill -n -f qq-n; echo rc=$?; pkill -fn qq-n; echo rc=$?',
    { dir });
  assert.strictEqual(r.stdout, 'rc=1\nrc=1\n', r.stderr);
  assert.match(r.stderr, /the pattern also matches/);
  assert.strictEqual(log(dir), '');
  assert.strictEqual(pglog(dir), '-f|qq-n|\n-f|qq-n|\n');
  // No protected match: the host pkill gets -n and -o as given; --newest and a flag cluster lose only n and o.
  const ok = run(sh, 'pkill -n -f qq-n; pkill -o qq-o; pkill -nf qq-n; pkill -xon qq-x; pkill --newest -f qq; '
    + 'pkill -nf -- -o', { dir, env: { STUB_PIDS: '999999' } });
  assert.strictEqual(ok.stderr, '');
  assert.strictEqual(pglog(dir), '-f|qq-n|\n-f|qq-n|\n-f|qq-n|\nqq-o|\n-f|qq-n|\n-x|qq-x|\n-f|qq|\n-f|--|-o|\n');
  assert.strictEqual(log(dir), '-n|-f|qq-n|\n-o|qq-o|\n-nf|qq-n|\n-xon|qq-x|\n--newest|-f|qq|\n-nf|--|-o|\n');
  // n or o next to a letter that may be an option's value: refused, not guessed.
  const v = run(sh, 'pkill -unobody qq; echo rc=$?', { dir, env: { STUB_PIDS: '999999' } });
  assert.strictEqual(v.stdout, 'rc=1\n');
  assert.match(v.stderr, /with -c, -d or -q, with -n or -o next to the value of an option/);
});

// Re-review N1: procps takes an abbreviated long option (--new for --newest), so the probe could not strip it.
// A long option the guard does not know by its full name is refused; the full names it passes still pass.
each('pkill with an abbreviated or unknown long option is refused before any pgrep runs', (sh) => {
  const dir = tmp(); stubs(dir);
  for (const f of ['pkill --new -f qq', 'pkill --old qq', 'pkill --n qq', 'pkill --newe=1 qq', 'pkill --sig=9 qq',
    'pkill --coun qq', 'pkill --quie qq', 'pkill --frobnicate qq']) {
    const r = run(sh, `${f}; echo rc=$?`, { dir, env: { STUB_PIDS: '999999' } });
    assert.strictEqual(r.stdout, 'rc=1\n', f);
    assert.match(r.stderr, /or with a long option it does not know by its full name/, f);
  }
  assert.strictEqual(pglog(dir), '');
  assert.strictEqual(log(dir), '');
  const ok = run(sh, 'pkill --ns 1 -f qq; pkill --older=5 --full qq; pkill --exact --parent=7 qq',
    { dir, env: { STUB_PIDS: '999999' } });
  assert.strictEqual(ok.stderr, '');
  assert.strictEqual(pglog(dir), '--ns|1|-f|qq|\n--older=5|--full|qq|\n--exact|--parent=7|qq|\n');
  assert.strictEqual(log(dir), '--ns|1|-f|qq|\n--older=5|--full|qq|\n--exact|--parent=7|qq|\n');
});

each('pkill matching CLAUDE_PID is refused, and the message names no pid', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'pkill -f qq-c; echo rc=$?', { dir, env: { STUB_PIDS: '424242', CLAUDE_PID: '424242' } });
  assert.match(r.stdout, /rc=1/);
  assert.match(r.stderr, /refused/);
  assert.doesNotMatch(r.stderr, /424242/);
  assert.strictEqual(log(dir), '');
});

each('pkill -c, -q and --count are refused as uncheckable', (sh) => {
  const dir = tmp(); stubs(dir);
  for (const f of ['pkill -c qq-x', 'pkill -fq qq-x', 'pkill --count qq-x']) {
    const r = run(sh, `${f}; echo rc=$?`, { dir, env: { STUB_PIDS: '999999' } });
    assert.match(r.stdout, /rc=1/, f);
    assert.match(r.stderr, /cannot check that the pattern spares/, f);
  }
  assert.strictEqual(log(dir), '');
});

each('--help, -V and a bare pkill: the refusal says what happened', (sh) => {
  const dir = tmp(); stubs(dir);
  // A usage error (Mac, NetBSD: rc 2, usage on stderr).
  const u = run(sh, 'pkill; echo rc=$?', { dir, env: { STUB_RC: '2', STUB_OUT: '' } });
  assert.strictEqual(u.stdout, 'rc=1\n');
  assert.match(u.stderr, /pgrep could not check these arguments \(it said why, above\)/);
  assert.doesNotMatch(u.stderr, /Drop/);
  // Help or a version on stdout, rc 0 (procps), or any answer not one pid per line: not shown (re-review N2),
  // only why nothing was signalled.
  const h = run(sh, 'pkill --help; echo rc=$?', { dir, env: { STUB_RC: '0', STUB_OUT: 'Usage:\n pgrep [options]' } });
  assert.strictEqual(h.stdout, 'rc=1\n');
  assert.match(h.stderr, /pgrep did not answer one process per line for these arguments, so nothing was signalled/);
  assert.doesNotMatch(h.stderr, /above/);
  assert.strictEqual(log(dir), '');
});

// Re-review N2: a listing whose later line is not a pid (args holding a newline) names the session's pid in its
// first line; the refusal must not print it.
each('pkill whose probe answer has an odd line prints none of it', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'pkill -l qq; echo rc=$?',
    { dir, env: { STUB_RC: '0', STUB_OUT: '424242 sleep qq\nsecond line', CLAUDE_PID: '424242' } });
  assert.strictEqual(r.stdout, 'rc=1\n');
  assert.doesNotMatch(r.stdout + r.stderr, /424242/);
  assert.match(r.stderr, /did not answer one process per line/);
  assert.strictEqual(log(dir), '');
});

// Re-review N3: rc 0 with nothing on stdout gets a message of its own, which points at nothing above.
each('pkill whose probe says rc 0 but names no process is refused with a message that fits', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'pkill -f qq; echo rc=$?', { dir, env: { STUB_RC: '0', STUB_OUT: '' } });
  assert.strictEqual(r.stdout, 'rc=1\n');
  assert.match(r.stderr, /pgrep reported a match for these arguments but named no process, so nothing was signalled/);
  assert.doesNotMatch(r.stderr, /above/);
  assert.strictEqual(log(dir), '');
});

each('pkill with no match runs nothing and says nothing (rc 1)', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'pkill -f qq-none; echo rc=$?', { dir, env: { STUB_PIDS: '' } });
  assert.deepStrictEqual([r.stdout, r.stderr], ['rc=1\n', '']);
  assert.strictEqual(log(dir), '');
});

each('pgrep drops the shell running it and CLAUDE_PID, through a pipeline too', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'export STUB_PIDS="$$ 424242 999999"; pgrep -f qq; echo rc=$?; pgrep -f qq | cat',
    { dir, env: { CLAUDE_PID: '424242' } });
  assert.strictEqual(r.stdout, '999999\nrc=0\n999999\n', r.stderr);
});

each('pgrep whose only matches are protected answers rc 1 and prints nothing', (sh) => {
  const dir = tmp(); stubs(dir);
  const r = run(sh, 'export STUB_PIDS="$$"; pgrep -f qq; echo rc=$?', { dir });
  assert.strictEqual(r.stdout, 'rc=1\n', r.stderr);
});

each('an alias of pkill or pgrep does not stop the guard being defined', (sh) => {
  const dir = tmp(); stubs(dir);
  const pre = isBash(sh) ? 'shopt -s expand_aliases; alias pkill="echo A"; alias pgrep="echo B"'
    : 'alias pkill="echo A"; alias pgrep="echo B"';
  const r = run(sh, 'type pkill; type pgrep', { dir, pre });
  assert.match(r.stdout, /pkill is a (shell )?function/, r.stderr);
  assert.match(r.stdout, /pgrep is a (shell )?function/, r.stderr);
});

// bash: a readonly pkill. zsh has no readonly functions (typeset -r functions does not stop a definition,
// MEASURED by the review); disabling the reserved word `function` does.
each('a guard that cannot be defined says so on stderr, and the command still runs', (sh) => {
  const dir = tmp(); stubs(dir);
  const pre = isBash(sh) ? 'pkill() { :; }; readonly -f pkill' : 'disable -r function';
  const r = run(sh, 'echo ran', { dir, pre });
  assert.match(r.stdout, /ran/);
  assert.match(r.stderr, /pkill\/pgrep guard could not be defined/);
});

each('strict snapshot options (set -eu, pipefail) do not break the guard', (sh) => {
  const dir = tmp(); stubs(dir);
  const pre = isBash(sh) ? 'set -eu -o pipefail' : 'set -eu; setopt SH_WORD_SPLIT NO_UNSET; setopt PIPE_FAIL 2>/dev/null || true';
  const r = run(sh, 'export STUB_PIDS="999999"; pkill -f qq-s; pgrep -f qq-s; echo done', { dir, pre });
  assert.match(r.stdout, /999999\ndone/, r.stderr);
  assert.strictEqual(log(dir), '-f|qq-s|\n');
});

each('with the host\'s own pgrep and pkill, a tagged sleep is found and killed and the shell survives', async (sh) => {
  const dir = tmp();
  const tag = String(7000000 + (process.pid % 1000000) + Math.floor(Math.random() * 1000));
  const pat = `^sleep ${tag}$`;
  const sysEnv = { HOME: dir, PATH: process.env.PATH };
  const child = spawn('sleep', [tag], { stdio: 'ignore', env: sysEnv });
  try {
    // Wait until the host's pgrep sees it (at most 5 s).
    for (let i = 0; i < 100; i++) {
      if (spawnSync('pgrep', ['-f', pat], { env: sysEnv }).status === 0) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    const r = run(sh, `pgrep -f "${pat}"; pkill -f "${pat}"; echo rc=$?; echo survived`, { dir, stub: false });
    assert.match(r.stdout, new RegExp(`^${child.pid}\\n`), r.stderr);
    assert.match(r.stdout, /rc=0\nsurvived/, r.stderr);
    const code = await new Promise((res) => {
      if (child.exitCode !== null || child.signalCode !== null) res(child.signalCode); else child.on('exit', (c, s) => res(s));
    });
    assert.strictEqual(code, 'SIGTERM');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});
