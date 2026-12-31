'use strict';
// libexec/clode-launch.cjs's baude shell prefix (BAUDE_SHELL_PREFIX, baudeShellPrefix): the script Claude Code runs
// its Bash tool's commands, hooks and stdio MCP servers through on the baude route, and how clode writes it. The
// script runs under every POSIX sh this host has (dash and the pdksh family stand in for NetBSD's and OpenBSD's
// /bin/sh); the shells it hands the command to are stand-ins that record what they were given, except in the
// end-to-end tests, which run a real bash or zsh against a stand-in snapshot. No upstream bytes: the command strings
// are the measured shapes (2.1.353, mock API, 2026-12-23), written out here.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { baudeShellPrefix, baudeShellPrefixPath, BAUDE_SHELL_PREFIX, BAUDE_PKILL_GUARD } = require('../../../libexec/clode-launch.cjs');

const M = ' 2>/dev/null || true && ';
const U = '{ \\builtin unalias grep; \\builtin unalias rg; \\builtin unalias find; \\builtin unset -f grep rg find; }'
  + ' >/dev/null 2>&1 || true && ';
// The shells' fixed -c script: the command itself travels in CLODE_BAUDE_COMMAND, so no shell's argv holds it.
const FIXED = 'eval "unset CLODE_BAUDE_COMMAND; $CLODE_BAUDE_COMMAND"';
// After U, a bash or zsh snapshot's command gets the pkill/pgrep guard.
const G = BAUDE_PKILL_GUARD;
const WARN = "clode: the Bash tool's command did not start with its shell snapshot; grep, rg and find may fail under baude\n";

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-shprefix-'))); }
const isExe = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };
// The interpreters the script is held to: the host's /bin/sh plus whichever POSIX shells are installed, each once
// (by its real file), each run by the path it was found at. A busybox is a multi-call binary: run by its own name it
// takes its first argument as the applet, so it runs as `busybox sh`, and a /bin/sh that is busybox is one of those.
const INTERPRETERS = (() => {
  const seen = new Map();
  for (const p of ['/bin/sh', '/bin/dash', '/usr/bin/dash', '/bin/bash', '/bin/ksh', '/opt/pkg/bin/mksh',
    '/opt/pkg/bin/oksh', '/opt/pkg/bin/pdksh', '/usr/bin/mksh', '/usr/bin/posh', '/bin/busybox'].filter(isExe)) {
    const real = fs.realpathSync(p);
    const busybox = path.basename(real) === 'busybox';
    const key = busybox ? 'busybox sh' : real;
    if (!seen.has(key)) seen.set(key, busybox && path.basename(p) === 'busybox' ? [p, 'sh'] : [p]);
  }
  return [...seen.values()];
})();
// A busybox built to prefer its own applets (Ubuntu's; not Alpine's or Debian's) runs its own sh for `sh`, whatever is
// on PATH, so the stand-in named sh is never asked. That is right for a user, and nothing here can record it.
const OWN_SH = (sh) => (sh.length > 1 && spawnSync(sh[0], ['sh', '-c', 'command -v sh'],
  { encoding: 'utf8', env: { PATH: '/bin:/usr/bin', HOME: '/nonexistent' } }).stdout.trim() === 'sh'
  ? 'this busybox runs its own sh, not the one on PATH' : false);
const NO_MODES = process.platform === 'win32' ? 'no POSIX modes; baude on Windows is plan 3' : false;
function which(name) {
  for (const d of (process.env.PATH || '').split(':')) if (d && isExe(path.join(d, name))) return path.join(d, name);
  return null;
}

// A dir of recording stand-ins: use printf's path because OpenBSD sh has no printf builtin and PATH is only this dir.
// Each writes its own path to $OUT.who, its arguments to $OUT.args (each followed by
// \001), and the command to $OUT: CLODE_BAUDE_COMMAND when it is set (a shell's), else its last argument (a user's
// prefix's); $OUT.env says which ("set" or "unset").
function standIns(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  for (const n of names) {
    fs.writeFileSync(path.join(dir, n), '#!/bin/sh\n/usr/bin/printf %s "$0" >"$OUT.who"; : >"$OUT.args"\n'
      + 'for a; do /usr/bin/printf \'%s\\001\' "$a" >>"$OUT.args"; last=$a; done\n'
      + 'if [ -n "${CLODE_BAUDE_COMMAND+x}" ]; then /usr/bin/printf %s "$CLODE_BAUDE_COMMAND" >"$OUT"; /usr/bin/printf set >"$OUT.env"\n'
      + 'else /usr/bin/printf %s "$last" >"$OUT"; /usr/bin/printf unset >"$OUT.env"; fi\n', { mode: 0o755 });
  }
}

function setup() {
  const root = tmp();
  const got = baudeShellPrefix({ CLODE_STATE_ROOT: root });
  assert.ok(!got.refusal, got.refusal);
  const fake = path.join(root, 'fake');
  standIns(fake, ['bash', 'zsh', 'sh', 'userprefix']);
  return { root, script: got.path, fake, out: path.join(root, 'out') };
}

// Run the script under `sh` with `cmd` as its one argument; return what the stand-in got. SHELL is always set: bash,
// ksh and the rest set it themselves when it is unset (to the passwd shell, or /bin/sh), which would pick a real shell.
// The script uses only builtins, so PATH can be a stand-in dir alone. HOME is the test's own throwaway root: a child
// with no HOME would get the real one from the OS (suite-home-hermetic).
const NO_SHELL = '/nonexistent/no-such-shell';
function run(s, sh, cmd, env = {}) {
  for (const f of [s.out, s.out + '.who', s.out + '.args', s.out + '.env']) fs.rmSync(f, { force: true });
  const r = spawnSync(sh[0], [...sh.slice(1), s.script, cmd], { encoding: 'utf8',
    env: { PATH: s.fake, OUT: s.out, SHELL: NO_SHELL, HOME: s.root, ...env } });
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
  const args = read(s.out + '.args');
  return { status: r.status, stderr: r.stderr, cmd: read(s.out), who: read(s.out + '.who'), env: read(s.out + '.env'),
    args: args === null ? null : args.split('\x01').slice(0, -1) };
}
const fk = (s, n) => path.join(s.fake, n);

const SNAP = (shell, home = '/home/u') => `${home}/.claude/shell-snapshots/snapshot-${shell}-1766000000000-abc123.sh`;
const CWD = ' && pwd -P >| /tmp/claude-1a2b-cwd';
const REST = '{ \\builtin shopt -u extglob 2>/dev/null || true; } && eval \'grep -rn "a\'"\'"\'b $x \\\\n" .\nfind . '
  + '-name "*.js" | head\' < /dev/null' + CWD + M + 'echo again';
// A hook (run as `/bin/sh -c '<prefix> <hook>'`, so the hook's own text) and a stdio MCP server (its command line).
const HOOK = 'echo hook-ran "$PPID" >> /tmp/hook.out';
const MCP = "/bin/echo 'mcp hi' x";

test('the written script is the one clode carries, mode 0755, in a 0700 baude-shell/ of the data dir', { skip: NO_MODES }, () => {
  const s = setup();
  assert.strictEqual(s.script, path.join(s.root, 'share', 'clode', 'baude-shell', 'baude-shell-prefix'));
  assert.strictEqual(fs.readFileSync(s.script, 'utf8'), BAUDE_SHELL_PREFIX);
  assert.strictEqual(fs.statSync(s.script).mode & 0o777, 0o755);
  assert.strictEqual(fs.statSync(path.dirname(s.script)).mode & 0o777, 0o700);
  assert.ok(INTERPRETERS.length >= 1);
});

for (const sh of INTERPRETERS) {
  const name = sh.join(' ');
  const ownSh = OWN_SH(sh);
  test(`${name}: a bash snapshot command gets the unalias/unset group after its first || true &&, the rest as it was`,
    () => {
      const s = setup();
      const head = `source ${SNAP('bash')}`;
      const r = run(s, sh, head + M + REST);
      assert.strictEqual(r.stderr, '');
      assert.strictEqual(r.cmd, head + M + U + G + REST);
      assert.strictEqual(r.who, fk(s, 'bash'));
      assert.deepStrictEqual([r.args, r.env], [['-c', FIXED], 'set']);
    });

  test(`${name}: snapshot paths with a space, quotes, globs, $, %, # and backslashes`, () => {
    const s = setup();
    for (const home of ['/home/a b', "/h/q'\\''uo", '/h/a*b', '/h/[x]', '/h/d$x', '/h/p%%c#d', '/h/b\\s', '/h/x -y']) {
      const head = `source '${SNAP('zsh', home)}'`;
      const r = run(s, sh, head + M + 'echo "$HOME"\necho \'$x\' \\' + CWD);
      assert.strictEqual(r.stderr, '', home);
      assert.strictEqual(r.cmd, head + M + U + G + 'echo "$HOME"\necho \'$x\' \\' + CWD, home);
      assert.strictEqual(r.who, fk(s, 'zsh'), home);
    }
  });

  test(`${name}: a Bash tool command without the snapshot is run unchanged by bash, with one line on stderr`, () => {
    const s = setup();
    for (const cmd of [`echo hi${CWD}`, `cd /x && source ${SNAP('bash')}${M}echo${CWD}`,
      `source /etc/profile${M}grep x${CWD}`, `source ${SNAP('bash')} && echo${CWD}`, `  source ${SNAP('bash')}${M}x${CWD}`]) {
      const r = run(s, sh, cmd);
      assert.strictEqual(r.stderr, WARN, cmd);
      assert.strictEqual(r.cmd, cmd, cmd);
      assert.strictEqual(r.who, fk(s, 'bash'), cmd);
      assert.deepStrictEqual(r.args, ['-c', FIXED], cmd);
    }
  });

  test(`${name}: a hook's or an MCP server's command is run unchanged and silently, as its shell's -c argument`, { skip: ownSh }, () => {
    const s = setup();
    for (const cmd of [HOOK, MCP, '', 'jq .x; exit 2']) {
      const r = run(s, sh, cmd);
      assert.strictEqual(r.stderr, '', cmd);
      assert.strictEqual(r.cmd, cmd, cmd);
      // Not carried in CLODE_BAUDE_COMMAND: the shell may run the server in its own place, and get its signals.
      assert.deepStrictEqual([r.args, r.env], [['-c', cmd], 'unset'], cmd);
    }
  });

  test(`${name}: the snapshot's shell from CLAUDE_CODE_SHELL, else SHELL, by basename, else on PATH`, () => {
    const s = setup();
    const other = path.join(s.root, 'other');
    standIns(other, ['bash', 'zsh', 'fish']);
    const cmd = `source ${SNAP('bash')}${M}echo`;
    const ob = path.join(other, 'bash');
    assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: ob, SHELL: '/nonexistent/bash' }).who, ob);
    assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: path.join(other, 'zsh'), SHELL: ob }).who, ob);
    assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: path.join(other, 'zsh'), SHELL: '/bin/zsh' }).who,
      fk(s, 'bash'));
    assert.strictEqual(run(s, sh, cmd, { SHELL: path.join(other, 'bashful') }).who, fk(s, 'bash'));
  });

  test(`${name}: a hook's or MCP server's command runs under sh (on PATH, else /bin/sh), as hooks do`, { skip: ownSh }, () => {
    const s = setup();
    const other = path.join(s.root, 'other');
    standIns(other, ['bash', 'zsh', 'sh']);
    const o = (n) => path.join(other, n);
    for (const cmd of [HOOK, MCP, '']) {
      assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: o('zsh'), SHELL: o('bash') }).who, fk(s, 'sh'), cmd);
      assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: o('sh'), SHELL: o('sh') }).who, fk(s, 'sh'), cmd);
    }
    const only = (names) => { const d = path.join(s.root, `only-${names.join('-')}`); standIns(d, names); return d; };
    const nosh = only(['bash', 'zsh']);
    // No sh on PATH: /bin/sh, the real one, runs the command.
    const marker = path.join(s.root, 'ran-by-bin-sh');
    const r = run(s, sh, `: > '${marker}'`, { PATH: nosh });
    assert.strictEqual(r.who, null);
    assert.ok(fs.existsSync(marker), r.stderr);
    // A bash snapshot with no bash anywhere: sh, rewritten, without the guard (its text is bash's and zsh's).
    const bashless = only(['zsh', 'sh']);
    const b = run(s, sh, `source ${SNAP('bash')}${M}echo`, { PATH: bashless });
    assert.deepStrictEqual([b.who, b.cmd], [path.join(bashless, 'sh'), `source ${SNAP('bash')}${M}${U}echo`]);
    // An unknown snapshot shell: sh, rewritten.
    const f = run(s, sh, `source ${SNAP('fish')}${M}echo`, { CLAUDE_CODE_SHELL: o('zsh') });
    assert.deepStrictEqual([f.who, f.cmd], [fk(s, 'sh'), `source ${SNAP('fish')}${M}${U}echo`]);
  });

  test(`${name}: a Bash tool command without the snapshot: CLAUDE_CODE_SHELL or SHELL if bash or zsh, else bash, `
    + 'zsh, sh', { skip: ownSh },
    () => {
      const s = setup();
      const other = path.join(s.root, 'other');
      standIns(other, ['bash', 'zsh', 'fish', 'tcsh']);
      const o = (n) => path.join(other, n);
      // The measured no-snapshot shape (2.1.353, an unwritable shell-snapshots dir), shortened.
      const cmd = '{ \\builtin shopt -u extglob failglob || \\builtin setopt NO_EXTENDED_GLOB; } >/dev/null 2>&1 '
        + `|| true && eval 'echo x' < /dev/null${CWD}`;
      const who = (env) => run(s, sh, cmd, env).who;
      assert.strictEqual(who({ CLAUDE_CODE_SHELL: o('zsh'), SHELL: o('bash') }), o('zsh'));
      assert.strictEqual(who({ CLAUDE_CODE_SHELL: o('fish'), SHELL: o('bash') }), o('bash'));
      assert.strictEqual(who({ CLAUDE_CODE_SHELL: o('fish'), SHELL: o('tcsh') }), fk(s, 'bash'));
      const only = (names) => { const d = path.join(s.root, `only-${names.join('-')}`); standIns(d, names); return d; };
      const z = only(['zsh', 'sh']);
      assert.strictEqual(who({ PATH: z, SHELL: o('fish') }), path.join(z, 'zsh'));
      const plain = only(['sh']);
      assert.strictEqual(who({ PATH: plain }), path.join(plain, 'sh'));
      assert.strictEqual(run(s, sh, cmd).cmd, cmd);
    });

  test(`${name}: a user's prefix gets the command as its one argument, split at its last " -" as upstream splits it`,
    () => {
      const s = setup();
      const head = `source ${SNAP('zsh')}`;
      const up = fk(s, 'userprefix');
      const r = run(s, sh, head + M + REST, { CLODE_BAUDE_USER_PREFIX: up });
      assert.strictEqual(r.who, up);
      // The user's prefix still gets the command as its argument (and the guard: the text is the snapshot's shell's).
      assert.deepStrictEqual([r.args, r.env], [[head + M + U + G + REST], 'unset']);
      const h = run(s, sh, HOOK, { CLODE_BAUDE_USER_PREFIX: up });
      assert.deepStrictEqual([h.who, h.args, h.stderr], [up, [HOOK], '']);
      assert.deepStrictEqual(run(s, sh, MCP, { CLODE_BAUDE_USER_PREFIX: `${up} -v` }).args, ['-v', MCP]);
      // Upstream splices the options into a shell line unquoted, so they are words.
      assert.deepStrictEqual(run(s, sh, MCP, { CLODE_BAUDE_USER_PREFIX: `${up} -o a  b` }).args, ['-o', 'a', 'b', MCP]);
      // From the LAST " -": `<up> -x -y` is the program `<up> -x` with -y, which is not there (as upstream fails).
      const two = run(s, sh, MCP, { CLODE_BAUDE_USER_PREFIX: `${up} -x -y` });
      assert.strictEqual(two.who, null);
      assert.notStrictEqual(two.status, 0);
      // A leading " -" is no split (upstream: lastIndexOf > 0).
      assert.strictEqual(run(s, sh, MCP, { CLODE_BAUDE_USER_PREFIX: ' -v' }).who, null);
      // This script as the user's prefix is not re-entered.
      assert.strictEqual(run(s, sh, head + M + 'echo', { CLODE_BAUDE_USER_PREFIX: s.script }).who, fk(s, 'zsh'));
    });
}

// End to end: a real shell sources a stand-in snapshot whose grep, rg and find are functions (or, for rg, an alias,
// the writer's variant with no argv0) that fail the way the x86-64 claude fails on a foreign host (rc 126), and the
// Bash tool's command then runs grep and find, and rg as the alias would have it.
for (const shell of ['bash', 'zsh']) {
  const real = which(shell);
  test(`end to end under a real ${shell}: after the snapshot, grep, find and an aliased rg are not the shadows`,
    { skip: real ? false : `no ${shell} on this host` }, () => {
      const s = setup();
      const snapDir = path.join(s.root, 'home', '.claude', 'shell-snapshots');
      fs.mkdirSync(snapDir, { recursive: true });
      const snap = path.join(snapDir, `snapshot-${shell}-1-x.sh`);
      fs.writeFileSync(snap, [shell === 'bash' ? 'shopt -s expand_aliases' : ':',
        'grep() { echo shadow-grep >&2; return 126; }', 'find() { echo shadow-find >&2; return 126; }',
        "alias rg='echo shadow-rg >&2; return 126 2>/dev/null || false'", 'snapped=yes', ''].join('\n'));
      const work = path.join(s.root, 'work');
      fs.mkdirSync(work);
      fs.writeFileSync(path.join(work, 'f.txt'), 'hello\n');
      const cmd = `source ${snap}${M}eval 'cd ${work} && echo "snapped=$snapped" && grep -c hello f.txt `
        + '&& find . -name f.txt && { rg -q x 2>/dev/null; echo "rg=$?"; }\'' + ` && pwd -P >| ${s.root}/claude-1-cwd`;
      const r = spawnSync('/bin/sh', [s.script, cmd], { encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', CLAUDE_CODE_SHELL: real, HOME: path.join(s.root, 'home') } });
      assert.strictEqual(r.stderr, '');
      // rg is the host's (absent from /usr/bin:/bin here: 127; a host rg finding nothing: 1), never the alias.
      assert.match(r.stdout, /^snapped=yes\n1\n\.\/f\.txt\nrg=(1|127)\n$/);
      assert.strictEqual(r.status, 0);
      const before = spawnSync(real, ['-c', cmd], { encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: path.join(s.root, 'home') } });
      assert.strictEqual(before.status, 126, 'without the prefix the stand-in shadow answers');
    });
}

test('baudeShellPrefix: written once; rewritten through a rename when its bytes or mode differ; no temp left', { skip: NO_MODES }, () => {
  const root = tmp();
  const env = { CLODE_STATE_ROOT: root };
  const p = baudeShellPrefix(env).path;
  assert.strictEqual(p, baudeShellPrefixPath(env));
  const ino = fs.statSync(p).ino;
  assert.deepStrictEqual(baudeShellPrefix(env), { path: p });
  assert.strictEqual(fs.statSync(p).ino, ino, 'same bytes: not rewritten');
  fs.writeFileSync(p, '#!/bin/sh\nexec "$@"\n');
  assert.deepStrictEqual(baudeShellPrefix(env), { path: p });
  assert.strictEqual(fs.readFileSync(p, 'utf8'), BAUDE_SHELL_PREFIX);
  assert.notStrictEqual(fs.statSync(p).ino, ino, 'replaced by a rename, not written in place');
  fs.chmodSync(p, 0o644);
  baudeShellPrefix(env);
  assert.strictEqual(fs.statSync(p).mode & 0o777, 0o755);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(p)), ['baude-shell-prefix']);
});

test('baudeShellPrefix: refusals, each naming the path; a refused file is left alone', { skip: NO_MODES }, () => {
  const root = tmp();
  const env = { CLODE_STATE_ROOT: root };
  const p = baudeShellPrefix(env).path;
  const sub = path.dirname(p);
  const data = path.dirname(sub);
  const refusal = (o) => { const g = baudeShellPrefix(env, o); assert.strictEqual(g.path, p); return g.refusal; };
  fs.chmodSync(p, 0o775);
  assert.match(refusal(), /baude-shell-prefix is writable by group or others \(mode 775\)/);
  assert.strictEqual(fs.statSync(p).mode & 0o777, 0o775);
  fs.chmodSync(p, 0o755);
  fs.chmodSync(sub, 0o750);
  assert.match(refusal(), /baude-shell is open to group or others \(mode 750, not 700\)/);
  fs.chmodSync(sub, 0o700);
  fs.chmodSync(data, 0o757);
  assert.match(refusal(), /clode is writable by every user \(mode 757\)/);
  fs.chmodSync(data, 0o775);
  assert.strictEqual(refusal(), undefined, 'a group-writable data dir is accepted (user-private groups)');
  fs.chmodSync(data, 0o755);
  const uid = process.getuid();
  assert.match(refusal({ uid: uid + 1 }), new RegExp(`clode is owned by uid ${uid}, not ${uid + 1}`));
  fs.rmSync(p);
  fs.symlinkSync('/bin/sh', p);
  assert.match(refusal(), /baude-shell-prefix is not a regular file/);
  assert.strictEqual(fs.readlinkSync(p), '/bin/sh');
  fs.rmSync(sub, { recursive: true });
  fs.symlinkSync(tmp(), sub);
  assert.match(refusal(), /baude-shell is not a directory/);
});

test('baudeShellPrefix: a path with " -" in it is refused (Claude Code would split it), and nothing is written', () => {
  const root = path.join(tmp(), 'a -b');
  const g = baudeShellPrefix({ CLODE_STATE_ROOT: root });
  assert.match(g.refusal, /contains " -", where Claude Code would split it into a program and its options/);
  assert.ok(!fs.existsSync(root));
});

test('baudeShellPrefix: an unwritable data dir is a refusal, not a throw', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'share'), 'not a dir');
  assert.match(baudeShellPrefix({ CLODE_STATE_ROOT: root }).refusal, /could not be written/);
});
