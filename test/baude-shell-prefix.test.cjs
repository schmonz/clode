'use strict';
// libexec/clode-launch.cjs's baude shell prefix (BAUDE_SHELL_PREFIX, baudeShellPrefix): the script Claude Code's Bash
// tool runs each command through on the baude route, and how clode writes it. The script runs under every POSIX sh
// this host has (dash and the pdksh family stand in for NetBSD's and OpenBSD's /bin/sh); the shells it hands the
// command to are stand-ins that record what they were given, except in the end-to-end tests, which run a real bash or
// zsh against a stand-in snapshot. No upstream bytes: the command strings are the measured shape, written out here.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { baudeShellPrefix, BAUDE_SHELL_PREFIX } = require('../libexec/clode-launch.cjs');

const M = ' 2>/dev/null || true && ';
const U = '{ \\builtin unset -f grep rg find; } >/dev/null 2>&1 || true && ';
const WARN = "clode: the Bash tool's command did not start with its shell snapshot; grep, rg and find may fail under baude\n";

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-shprefix-'))); }
const isExe = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };
// The interpreters the script is held to: the host's /bin/sh plus whichever POSIX shells are installed.
const INTERPRETERS = [...new Set(['/bin/sh', '/bin/dash', '/usr/bin/dash', '/bin/bash', '/bin/ksh', '/opt/pkg/bin/mksh',
  '/opt/pkg/bin/oksh', '/opt/pkg/bin/pdksh', '/usr/bin/mksh', '/usr/bin/posh', '/bin/busybox']
  .filter(isExe).map((p) => fs.realpathSync(p)))];
function which(name) {
  for (const d of (process.env.PATH || '').split(':')) if (d && isExe(path.join(d, name))) return path.join(d, name);
  return null;
}

// A dir of recording stand-ins: each writes its own path to $OUT.who, its argument count to $OUT.argc, and its last
// argument (the command, after -c) to $OUT.
function standIns(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  for (const n of names) {
    const p = path.join(dir, n);
    fs.writeFileSync(p, '#!/bin/sh\nprintf %s "$0" >"$OUT.who"; printf %s "$#" >"$OUT.argc"\n'
      + 'for a; do last=$a; done; printf %s "$last" >"$OUT"\n', { mode: 0o755 });
  }
}

function setup() {
  const root = tmp();
  const got = baudeShellPrefix({ CLODE_STATE_ROOT: root });
  assert.ok(got.path, got.refusal);
  const fake = path.join(root, 'fake');
  standIns(fake, ['bash', 'zsh', 'sh', 'userprefix']);
  return { root, script: got.path, fake, out: path.join(root, 'out') };
}

// Run the script under `sh` with `cmd` as its one argument; return what the stand-in got. SHELL is always set: bash,
// ksh and the rest set it themselves when it is unset (to the passwd shell, or /bin/sh), which would pick a real shell.
const NO_SHELL = '/nonexistent/no-such-shell';
function run(s, sh, cmd, env = {}) {
  for (const f of [s.out, s.out + '.who', s.out + '.argc']) fs.rmSync(f, { force: true });
  const r = spawnSync(sh, [s.script, cmd], { encoding: 'utf8',
    env: { PATH: `${s.fake}:/usr/bin:/bin`, OUT: s.out, SHELL: NO_SHELL, ...env } });
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
  return { status: r.status, stderr: r.stderr, cmd: read(s.out), who: read(s.out + '.who'), argc: read(s.out + '.argc') };
}

const SNAP = (shell, home = '/home/u') => `${home}/.claude/shell-snapshots/snapshot-${shell}-1766000000000-abc123.sh`;
const REST = '{ \\builtin shopt -u extglob 2>/dev/null || true; } && eval \'grep -rn "a\'"\'"\'b $x \\\\n" .\nfind . '
  + '-name "*.js" | head\' < /dev/null && pwd -P >| /tmp/claude-1a2b-cwd' + M + 'echo again';

test('the written script is the one clode carries, mode 0755', () => {
  const s = setup();
  assert.strictEqual(fs.readFileSync(s.script, 'utf8'), BAUDE_SHELL_PREFIX);
  assert.strictEqual(fs.statSync(s.script).mode & 0o777, 0o755);
  assert.ok(INTERPRETERS.length >= 1);
});

for (const sh of INTERPRETERS) {
  test(`${sh}: a bash snapshot command gets the unset group after its first || true &&, the rest byte for byte`, () => {
    const s = setup();
    const head = `source ${SNAP('bash')}`;
    const r = run(s, sh, head + M + REST);
    assert.strictEqual(r.stderr, '');
    assert.strictEqual(r.cmd, head + M + U + REST);
    assert.strictEqual(r.who, path.join(s.fake, 'bash'));
    assert.strictEqual(r.argc, '2');
  });

  test(`${sh}: a zsh snapshot behind a quoted path with a space runs zsh`, () => {
    const s = setup();
    const head = `source '${SNAP('zsh', '/home/a b')}'`;
    const r = run(s, sh, head + M + 'echo "$HOME"\necho \'$x\' \\');
    assert.strictEqual(r.stderr, '');
    assert.strictEqual(r.cmd, head + M + U + 'echo "$HOME"\necho \'$x\' \\');
    assert.strictEqual(r.who, path.join(s.fake, 'zsh'));
  });

  test(`${sh}: a command that does not start with the snapshot is run unchanged, by sh, with one line on stderr`, () => {
    const s = setup();
    for (const cmd of ['echo hi', `cd /x && source ${SNAP('bash')}${M}echo`, `source /etc/profile${M}grep x`,
      `source ${SNAP('bash')} && echo`, `  source ${SNAP('bash')}${M}echo`, '']) {
      const r = run(s, sh, cmd);
      assert.strictEqual(r.stderr, WARN, cmd);
      assert.strictEqual(r.cmd, cmd, cmd);
      assert.strictEqual(r.who, path.join(s.fake, 'sh'), cmd);
    }
  });

  test(`${sh}: an unknown snapshot shell runs sh, rewritten`, () => {
    const s = setup();
    const head = `source ${SNAP('fish')}`;
    const r = run(s, sh, head + M + 'echo');
    assert.strictEqual(r.cmd, head + M + U + 'echo');
    assert.strictEqual(r.who, path.join(s.fake, 'sh'));
  });

  test(`${sh}: the shell is CLAUDE_CODE_SHELL, else SHELL, when its basename is the snapshot's, else the name on PATH`, () => {
    const s = setup();
    const other = path.join(s.root, 'other');
    standIns(other, ['bash', 'zsh']);
    const cmd = `source ${SNAP('bash')}${M}echo`;
    const ob = path.join(other, 'bash');
    assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: ob, SHELL: '/nonexistent/bash' }).who, ob);
    assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: path.join(other, 'zsh'), SHELL: ob }).who, ob);
    assert.strictEqual(run(s, sh, cmd, { CLAUDE_CODE_SHELL: path.join(other, 'zsh'), SHELL: '/bin/zsh' }).who, path.join(s.fake, 'bash'));
    assert.strictEqual(run(s, sh, cmd, { SHELL: path.join(other, 'bashful') }).who, path.join(s.fake, 'bash'));
  });

  test(`${sh}: a user's prefix gets the rewritten command as its one argument; one that is this script is not re-entered`,
    () => {
      const s = setup();
      const head = `source ${SNAP('zsh')}`;
      const up = path.join(s.fake, 'userprefix');
      const r = run(s, sh, head + M + REST, { CLODE_USER_SHELL_PREFIX: up });
      assert.strictEqual(r.who, up);
      assert.strictEqual(r.argc, '1');
      assert.strictEqual(r.cmd, head + M + U + REST);
      const n = run(s, sh, 'echo x', { CLODE_USER_SHELL_PREFIX: up });
      assert.strictEqual(n.who, up);
      assert.strictEqual(n.cmd, 'echo x');
      assert.strictEqual(n.stderr, WARN);
      const self = run(s, sh, head + M + 'echo', { CLODE_USER_SHELL_PREFIX: s.script });
      assert.strictEqual(self.who, path.join(s.fake, 'zsh'));
    });
}

// End to end: a real shell sources a stand-in snapshot whose grep, rg and find are functions that fail the way the
// x86-64 claude fails on a foreign host (rc 126), and the Bash tool's command then runs grep and find.
for (const shell of ['bash', 'zsh']) {
  const real = which(shell);
  test(`end to end under a real ${shell}: after the snapshot, grep and find are the host's own`, { skip: !real }, () => {
    const s = setup();
    const snapDir = path.join(s.root, 'home', '.claude', 'shell-snapshots');
    fs.mkdirSync(snapDir, { recursive: true });
    const snap = path.join(snapDir, `snapshot-${shell}-1-x.sh`);
    fs.writeFileSync(snap, ['grep() { echo shadow-grep >&2; return 126; }', 'find() { echo shadow-find >&2; return 126; }',
      'rg() { echo shadow-rg >&2; return 126; }', 'snapped=yes', ''].join('\n'));
    const work = path.join(s.root, 'work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'f.txt'), 'hello\n');
    const cmd = `source ${snap}${M}eval 'cd ${work} && echo "snapped=$snapped" && grep -c hello f.txt && find . -name f.txt'`;
    const r = spawnSync('/bin/sh', [s.script, cmd], { encoding: 'utf8',
      env: { PATH: process.env.PATH, CLAUDE_CODE_SHELL: real, HOME: path.join(s.root, 'home') } });
    assert.strictEqual(r.stderr, '');
    assert.strictEqual(r.stdout, 'snapped=yes\n1\n./f.txt\n');
    assert.strictEqual(r.status, 0);
    const before = spawnSync(real, ['-c', cmd], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.strictEqual(before.status, 126, 'without the prefix the stand-in shadow answers');
  });
}

test('baudeShellPrefix: written once; rewritten through a rename when its bytes or mode differ; no temp left', () => {
  const root = tmp();
  const env = { CLODE_STATE_ROOT: root };
  const p = baudeShellPrefix(env).path;
  const ino = fs.statSync(p).ino;
  assert.strictEqual(baudeShellPrefix(env).path, p);
  assert.strictEqual(fs.statSync(p).ino, ino, 'same bytes: not rewritten');
  fs.writeFileSync(p, '#!/bin/sh\nexec "$@"\n');
  assert.strictEqual(baudeShellPrefix(env).path, p);
  assert.strictEqual(fs.readFileSync(p, 'utf8'), BAUDE_SHELL_PREFIX);
  assert.notStrictEqual(fs.statSync(p).ino, ino, 'replaced by a rename, not written in place');
  fs.chmodSync(p, 0o644);
  baudeShellPrefix(env);
  assert.strictEqual(fs.statSync(p).mode & 0o777, 0o755);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(p)), ['baude-shell-prefix']);
});

test('baudeShellPrefix: refuses a dir or file open to group or others, another uid\'s, or a file that is not a file', () => {
  const root = tmp();
  const env = { CLODE_STATE_ROOT: root };
  const p = baudeShellPrefix(env).path;
  const dir = path.dirname(p);
  fs.chmodSync(p, 0o775);
  assert.match(baudeShellPrefix(env).refusal, /baude-shell-prefix is writable by group or others \(mode 775\)/);
  assert.strictEqual(fs.statSync(p).mode & 0o777, 0o775, 'a refused file is left alone');
  fs.chmodSync(p, 0o755);
  fs.chmodSync(dir, 0o757);
  assert.match(baudeShellPrefix(env).refusal, /clode is writable by group or others \(mode 757\)/);
  fs.chmodSync(dir, 0o755);
  const uid = process.getuid();
  assert.match(baudeShellPrefix(env, { uid: uid + 1 }).refusal, new RegExp(`owned by uid ${uid}, not ${uid + 1}`));
  fs.rmSync(p);
  fs.symlinkSync('/bin/sh', p);
  assert.match(baudeShellPrefix(env).refusal, /baude-shell-prefix is not a regular file/);
  assert.strictEqual(fs.readlinkSync(p), '/bin/sh');
});

test('baudeShellPrefix: an unwritable data dir is a refusal, not a throw', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'share'), 'not a dir');
  assert.match(baudeShellPrefix({ CLODE_STATE_ROOT: root }).refusal, /could not be written/);
});
