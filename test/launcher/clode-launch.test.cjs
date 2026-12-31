'use strict';
// libexec/clode-launch.cjs: choose, prepare and prune upstream versions for the launcher. Its default-inUse tests spawn a real sleep (Linux).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { versionsDir, selectVersion, prepare, launchEnv, pruneVersions, updateModeFor, baudeUnpackDir, sweepDeadPartials,
  FETCH_PARTIAL, psScan, runningProcs } = require('../../libexec/clode-launch.cjs');
const { readTrailer, blobulateBaude, hostTag } = require('../../libexec/baude-blobulate.cjs');
const { sleepCopy } = require('../lib/sleep-copy.cjs');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'clode-launch-')); }
function mk(dir, name, mode = 0o755, body = 'x') {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), body, { mode });
  fs.chmodSync(path.join(dir, name), mode);
}

// The baude route's files are checked by POSIX mode and owner, and Windows has neither (nor a baude route yet).
const NO_MODES = process.platform === 'win32' ? 'no POSIX modes; baude on Windows is plan 3' : false;

test('versionsDir: honors XDG_DATA_HOME, else $HOME/.local/share', () => {
  assert.strictEqual(versionsDir({ XDG_DATA_HOME: '/x' }), path.join('/x', 'claude', 'versions'));
  assert.strictEqual(versionsDir({ HOME: '/h' }), path.join('/h', '.local', 'share', 'claude', 'versions'));
});

test('selectVersion: newest wins, .tmp and non-executable files ignored', () => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.353']) mk(d, n);
  mk(d, '2.1.360.tmp');
  if (!NO_MODES) mk(d, '2.1.370', 0o644);  // Windows has no execute bit to go by
  const got = selectVersion(d);
  assert.deepStrictEqual(got, { version: '2.1.353', path: path.join(d, '2.1.353') });
  assert.strictEqual(selectVersion(path.join(d, 'missing')), null);
});

// A minimal ELF executable: the 64-byte header, one program header (PT_INTERP naming `interp`, or PT_LOAD when
// interp is null) and the interpreter string. Built byte by byte, as test/build/upstream-format.test.cjs builds its
// containers, so the check is tested against the wire format. The two interpreters are the ones measured on 2.1.353.
const MUSL = '/lib/ld-musl-x86_64.so.1';
const GLIBC = '/lib64/ld-linux-x86-64.so.2';
function elfExe(interp, { machine = 62, cls = 2 } = {}) {
  const str = interp == null ? Buffer.alloc(0) : Buffer.from(interp + '\0', 'latin1');
  const b = Buffer.alloc(64 + 56 + str.length, 0);
  b.set([0x7f, 0x45, 0x4c, 0x46, cls, 1, 1]);
  b.writeUInt16LE(2, 0x10); b.writeUInt16LE(machine, 0x12); b.writeUInt32LE(1, 0x14);
  b.writeBigUInt64LE(64n, 0x20);                         // e_phoff
  b.writeUInt16LE(64, 0x34); b.writeUInt16LE(56, 0x36); b.writeUInt16LE(1, 0x38);
  b.writeUInt32LE(interp == null ? 1 : 3, 64);           // p_type: PT_LOAD or PT_INTERP
  b.writeBigUInt64LE(120n, 64 + 8);                      // p_offset
  b.writeBigUInt64LE(BigInt(str.length), 64 + 32);       // p_filesz
  str.copy(b, 120);
  return b;
}

function baudeEnv() {
  const root = tmp();
  const env = { CLODE_STATE_ROOT: root };
  const inputs = { blink: path.join(root, 'blink'), loader: path.join(root, 'ld-musl') };
  fs.writeFileSync(inputs.blink, 'BLINK');
  fs.writeFileSync(inputs.loader, 'LOADER');
  return { root, env, inputs };
}

test('prepare: upstream returns the input path', async () => {
  const d = tmp(); mk(d, '2.1.353');
  assert.strictEqual(await prepare(path.join(d, '2.1.353'), 'upstream', {}), path.join(d, '2.1.353'));
});

test('prepare: baude blobulates once per version (second call writes nothing)', async () => {
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(MUSL));
  const { env, inputs } = baudeEnv();
  const out = await prepare(path.join(d, '2.1.353'), 'baude', env, inputs);
  assert.ok(out.endsWith(path.join('baude', '2.1.353')));
  assert.ok(readTrailer(new Uint8Array(fs.readFileSync(out))), 'output ends in a valid trailer');
  const before = fs.statSync(out);
  const again = await prepare(path.join(d, '2.1.353'), 'baude', env, inputs);
  assert.strictEqual(again, out);
  assert.strictEqual(fs.statSync(out).mtimeMs, before.mtimeMs);
  assert.strictEqual(fs.statSync(out).ino, before.ino);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(out)), ['2.1.353'], 'no temp files left');
});

// A new Blink (a fix in a patch, a new pin) must reach versions already blobulated: the baude is reused only while it
// begins with the Blink there now. Changed in size, or in content at the same size, it is blobulated again; the payload
// part is unchanged, so its unpack cache entry (keyed on the payload sha256) still serves it.
test('prepare: baude is blobulated again when Blink changes, and only then', async () => {
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(MUSL));
  const { env, inputs } = baudeEnv();
  const v = path.join(d, '2.1.353');
  const out = await prepare(v, 'baude', env, inputs);
  const first = readTrailer(new Uint8Array(fs.readFileSync(out)));
  for (const blink of ['BLINK, rebuilt longer', 'BLINX']) {
    fs.writeFileSync(inputs.blink, blink);
    const before = fs.statSync(out).ino;
    assert.strictEqual(await prepare(v, 'baude', env, inputs), out);
    const bytes = fs.readFileSync(out);
    assert.notStrictEqual(fs.statSync(out).ino, before, `rewritten for ${JSON.stringify(blink)}`);
    assert.strictEqual(bytes.subarray(0, blink.length).toString('latin1'), blink);
    const t = readTrailer(new Uint8Array(bytes));
    assert.strictEqual(t.payloadOffset, blink.length);
    assert.strictEqual(t.sha256, first.sha256, 'same payload');
    const again = fs.statSync(out).ino;
    await prepare(v, 'baude', env, inputs);
    assert.strictEqual(fs.statSync(out).ino, again, 'and not again while Blink stays the same');
  }
  // Something in baude/<version> that is not a baude at all (truncated, say) is made again too.
  fs.writeFileSync(out, 'not a baude', { mode: 0o755 });
  await prepare(v, 'baude', env, inputs);
  assert.ok(readTrailer(new Uint8Array(fs.readFileSync(out))), 'a baude again');
});

// Review round, Minor 1: the baude is tied to its inputs too, by size: a claude or loader replaced under the same
// name with a different size is blobulated again.
test('prepare: baude is blobulated again when its claude or loader input changes size, and only then', async () => {
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(MUSL));
  const { env, inputs } = baudeEnv();
  const v = path.join(d, '2.1.353');
  const out = await prepare(v, 'baude', env, inputs);
  let ino = fs.statSync(out).ino;
  await prepare(v, 'baude', env, inputs);
  assert.strictEqual(fs.statSync(out).ino, ino, 'control: unchanged inputs reuse it');
  for (const change of [() => fs.writeFileSync(v, Buffer.concat([elfExe(MUSL), Buffer.from('more')]), { mode: 0o755 }),
    () => fs.writeFileSync(inputs.loader, 'LOADER, a newer one')]) {
    change();
    await prepare(v, 'baude', env, inputs);
    const t = readTrailer(new Uint8Array(fs.readFileSync(out)));
    assert.notStrictEqual(fs.statSync(out).ino, ino, 'blobulated again');
    assert.deepStrictEqual([t.claudeLen, t.loaderLen], [fs.statSync(v).size, fs.statSync(inputs.loader).size]);
    ino = fs.statSync(out).ino;
  }
});

test('prepare: baude sweeps a blobulate temp a killed clode left (dead pid), keeping a live one\'s', async () => {
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(MUSL));
  const { root, env, inputs } = baudeEnv();
  const bd = path.join(root, 'share', 'clode', 'baude');
  const deadPid = require('node:child_process').spawnSync(process.execPath, ['-e', '0']).pid;
  const host = hostTag();
  mk(bd, `2.1.352.tmp.${host}.${deadPid}`, 0o600, 'HALF');
  mk(bd, `2.1.352.tmp.${host}.${process.ppid}`, 0o600, 'HALF');
  mk(bd, `2.1.352.tmp.other-host.${deadPid}`, 0o600, 'HALF');   // NFS: another host's pid means nothing here
  mk(bd, `2.1.351.tmp.${deadPid}`, 0o600, 'HALF');              // named before the host tag: swept too
  await prepare(path.join(d, '2.1.353'), 'baude', env, inputs);
  assert.deepStrictEqual(fs.readdirSync(bd).sort(),
    [`2.1.352.tmp.${host}.${process.ppid}`, '2.1.352.tmp.other-host.' + deadPid, '2.1.353'].sort());
});

test('prepare: baude with a missing Blink names the path', async () => {
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(MUSL));
  const { env } = baudeEnv();
  await assert.rejects(prepare(path.join(d, '2.1.353'), 'baude', env, { blink: '/nope/blink', loader: '/nope/ld' }), /\/nope\/blink/);
});

test('prepare: baude refuses any input but the linux-x64-musl build, naming what it found, writing nothing', async () => {
  const { root, env, inputs } = baudeEnv();
  const cases = [
    [elfExe(GLIBC), /2\.1\.353 is not upstream's linux-x64-musl build \(its ELF interpreter is \/lib64\/ld-linux-x86-64\.so\.2, the glibc build\).*clode update/],
    [elfExe('/usr/libexec/ld-elf.so.1'), /its ELF interpreter is \/usr\/libexec\/ld-elf\.so\.1\)/],
    [elfExe(null), /names no ELF interpreter \(a static build\)/],
    [elfExe(MUSL, { machine: 183 }), /ELF for machine 183 .*not 64-bit x86-64/],
    [Buffer.from('#!/bin/sh\necho hi\n'), /is not an ELF executable/],
  ];
  for (const [body, want] of cases) {
    const d = tmp(); mk(d, '2.1.353', 0o755, body);
    await assert.rejects(prepare(path.join(d, '2.1.353'), 'baude', env, inputs), want);
  }
  assert.ok(!fs.existsSync(path.join(root, 'share', 'clode', 'baude', '2.1.353')), 'nothing blobulated');
  // The upstream route runs whatever is there; the check is the baude route's.
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(GLIBC));
  assert.strictEqual(await prepare(path.join(d, '2.1.353'), 'upstream', env), path.join(d, '2.1.353'));
});

test('prepare: a baude blobulated from the glibc build before this check is refused too', async () => {
  const { root, env, inputs } = baudeEnv();
  const d = tmp(); mk(d, '2.1.353', 0o755, elfExe(GLIBC));
  mk(path.join(root, 'share', 'clode', 'baude'), '2.1.353');
  await assert.rejects(prepare(path.join(d, '2.1.353'), 'baude', env, inputs), /the glibc build/);
});

test('prepare: compat is not in the first release; unknown routes throw', async () => {
  const d = tmp(); mk(d, '2.1.353');
  await assert.rejects(prepare(path.join(d, '2.1.353'), 'compat', {}), /not in the first release/);
  await assert.rejects(prepare(path.join(d, '2.1.353'), 'bogus', {}), /unknown route/);
});

test('floor: preparing 2.1.200 throws the floor message, writing nothing', async () => {
  const d = tmp(); mk(d, '2.1.200');
  const { root, env, inputs } = baudeEnv();
  for (const route of ['upstream', 'baude']) {
    await assert.rejects(prepare(path.join(d, '2.1.200'), route, env, inputs), /2\.1\.208/);
  }
  assert.ok(!fs.existsSync(path.join(root, 'share', 'clode', 'baude')));
});

test('launchEnv: wrapper on linux not win32; DISABLE_UPDATES only in mode A (the baude route); input untouched', () => {
  const env = { A: '1' };
  const lin = launchEnv(env, { self: '/bin/clode', platform: 'linux', updateMode: 'B', route: 'upstream' });
  assert.strictEqual(lin.CLAUDE_CODE_PROCESS_WRAPPER, '/bin/clode');
  assert.strictEqual(lin.DISABLE_UPDATES, undefined);
  assert.strictEqual(lin.A, '1');
  const win = launchEnv(env, { self: 'c', platform: 'win32', updateMode: 'B', route: 'upstream' });
  assert.strictEqual(win.CLAUDE_CODE_PROCESS_WRAPPER, undefined);
  const prefix = () => ({ path: '/p/baude-shell-prefix' });
  assert.strictEqual(launchEnv(env, { self: 'c', platform: 'darwin', updateMode: 'A', route: 'baude', shellPrefix: prefix })
    .DISABLE_UPDATES, '1');
  assert.deepStrictEqual(env, { A: '1' });
  assert.strictEqual(updateModeFor('baude'), 'A');
  assert.strictEqual(updateModeFor('upstream'), 'B');
});

test('launchEnv: the baude route sets CLAUDE_CODE_SHELL_PREFIX to the written script and keeps a user\'s own', { skip: NO_MODES }, () => {
  const root = tmp();
  const base = { CLODE_STATE_ROOT: root };
  const script = path.join(root, 'share', 'clode', 'baude-shell', 'baude-shell-prefix');
  const opts = { self: 'c', platform: 'netbsd', updateMode: 'A', route: 'baude' };
  const pair = (e) => [e.CLAUDE_CODE_SHELL_PREFIX, e.CLODE_BAUDE_SHELL_SCRIPT, e.CLODE_BAUDE_USER_PREFIX];
  const b = launchEnv(base, opts);
  assert.deepStrictEqual(pair(b), [script, script, '']);
  assert.strictEqual(fs.statSync(script).mode & 0o777, 0o755);
  const u = launchEnv({ ...base, CLAUDE_CODE_SHELL_PREFIX: '/usr/local/bin/audit -v' }, opts);
  assert.deepStrictEqual(pair(u), [script, script, '/usr/local/bin/audit -v']);
  // A self-spawn's environment already carries the script (and the user's): left as it is, never chained to itself.
  assert.deepStrictEqual(launchEnv(u, opts), { ...u, CLAUDE_CODE_PROCESS_WRAPPER: 'c', DISABLE_UPDATES: '1' });
  // So does one that carries only this data dir's exact script (no pair).
  assert.deepStrictEqual(pair(launchEnv({ ...base, CLAUDE_CODE_SHELL_PREFIX: script }, opts)), [script, script, '']);
  // A user's own script that happens to be called baude-shell-prefix (here: an earlier clode's location) is the user's.
  const mine = path.join(root, 'share', 'clode', 'baude-shell-prefix');
  assert.deepStrictEqual(pair(launchEnv({ ...base, CLAUDE_CODE_SHELL_PREFIX: mine }, opts)), [script, script, mine]);
  // A stale CLODE_BAUDE_SHELL_SCRIPT that is not the prefix is ignored: the prefix is the user's.
  assert.deepStrictEqual(pair(launchEnv({ ...base, CLAUDE_CODE_SHELL_PREFIX: '/u', CLODE_BAUDE_SHELL_SCRIPT: '/x/s',
    CLODE_BAUDE_USER_PREFIX: '/old' }, opts)), [script, script, '/u']);
  // A stale CLODE_BAUDE_USER_PREFIX with no prefix now is dropped.
  assert.deepStrictEqual(pair(launchEnv({ ...base, CLODE_BAUDE_USER_PREFIX: '/old' }, opts)), [script, script, '']);
});

test('launchEnv: a nested clode with another data dir keeps the outer user prefix; the outer script is not chained',
  { skip: process.platform === 'win32' ? 'it runs the prefix, a POSIX sh script; windows has no /bin/sh' : false }, () => {
    const parentRoot = tmp();
    const childRoot = tmp();
    const opts = { self: 'c', platform: process.platform, updateMode: 'A', route: 'baude' };
    // P: the user's prefix, a logger that records each run and then runs the command.
    const bin = tmp();
    const log = path.join(bin, 'p.log');
    mk(bin, 'p', 0o755, `#!/bin/sh\nprintf '%s\\n' "$0" >> '${log}'\nexec /bin/sh -c "$1"\n`);
    const P = path.join(bin, 'p');
    const parent = launchEnv({ CLODE_STATE_ROOT: parentRoot, CLAUDE_CODE_SHELL_PREFIX: P }, opts);
    const child = launchEnv({ ...parent, CLODE_STATE_ROOT: childRoot }, opts);
    const childScript = path.join(childRoot, 'share', 'clode', 'baude-shell', 'baude-shell-prefix');
    assert.deepStrictEqual([child.CLAUDE_CODE_SHELL_PREFIX, child.CLODE_BAUDE_SHELL_SCRIPT,
      child.CLODE_BAUDE_USER_PREFIX], [childScript, childScript, P]);
    // Run a hook-shaped command through the child's prefix as upstream would: P runs once, the parent's script never.
    const out = path.join(bin, 'ran');
    const r = spawnSync('/bin/sh', ['-c', `"$CLAUDE_CODE_SHELL_PREFIX" ': > ${out}'`],
      { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: bin, ...child } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(out));
    assert.strictEqual(fs.readFileSync(log, 'utf8'), P + '\n');
  });

test('launchEnv: another route undoes an inherited clode script (the user\'s prefix back), and leaves the rest alone',
  () => {
    const opts = { self: 'c', platform: 'linux', updateMode: 'B', route: 'upstream' };
    const inherited = { CLAUDE_CODE_SHELL_PREFIX: '/d/s', CLODE_BAUDE_SHELL_SCRIPT: '/d/s' };
    const a = launchEnv({ ...inherited, CLODE_BAUDE_USER_PREFIX: '/u -v' }, opts);
    assert.deepStrictEqual([a.CLAUDE_CODE_SHELL_PREFIX, a.CLODE_BAUDE_SHELL_SCRIPT, a.CLODE_BAUDE_USER_PREFIX],
      ['/u -v', undefined, undefined]);
    const n = launchEnv({ ...inherited, CLODE_BAUDE_USER_PREFIX: '' }, opts);
    for (const k of ['CLAUDE_CODE_SHELL_PREFIX', 'CLODE_BAUDE_SHELL_SCRIPT', 'CLODE_BAUDE_USER_PREFIX']) {
      assert.ok(!(k in n), k);
    }
    // Not clode's (the pair does not match): as it came.
    const asIs = { CLAUDE_CODE_SHELL_PREFIX: '/u', CLODE_BAUDE_SHELL_SCRIPT: '/d/s', CLODE_BAUDE_USER_PREFIX: '/x' };
    assert.deepStrictEqual(launchEnv(asIs, opts), { ...asIs, CLAUDE_CODE_PROCESS_WRAPPER: 'c' });
    assert.deepStrictEqual(launchEnv({ CLAUDE_CODE_SHELL_PREFIX: '/u' }, opts), { CLAUDE_CODE_SHELL_PREFIX: '/u',
      CLAUDE_CODE_PROCESS_WRAPPER: 'c' });
  });

test('launchEnv: a refused shell prefix is one stderr line; a user\'s prefix stays, an inherited script never does', () => {
  const lines = [];
  const stderr = { write: (s) => lines.push(s) };
  const why = '/d/baude-shell-prefix is writable by group or others (mode 775)';
  const opts = { self: 'c', platform: 'openbsd', updateMode: 'A', route: 'baude', stderr,
    shellPrefix: () => ({ path: '/d/baude-shell-prefix', refusal: why }) };
  const e = launchEnv({ CLAUDE_CODE_SHELL_PREFIX: '/u', CLODE_BAUDE_USER_PREFIX: '/stale' }, opts);
  assert.deepStrictEqual([e.CLAUDE_CODE_SHELL_PREFIX, e.CLODE_BAUDE_USER_PREFIX], ['/u', undefined]);
  assert.deepStrictEqual(lines.splice(0), [`clode: not setting CLAUDE_CODE_SHELL_PREFIX: ${why}; `
    + 'grep, rg and find in the Bash tool may fail under baude\n']);
  // A self-spawn or a nested clode whose environment names the script: the user's own prefix comes back, or none.
  const back = launchEnv({ CLAUDE_CODE_SHELL_PREFIX: '/d/baude-shell-prefix', CLODE_BAUDE_USER_PREFIX: '/u -v' }, opts);
  assert.deepStrictEqual([back.CLAUDE_CODE_SHELL_PREFIX, back.CLODE_BAUDE_USER_PREFIX], ['/u -v', undefined]);
  assert.deepStrictEqual(lines.splice(0), [`clode: not setting CLAUDE_CODE_SHELL_PREFIX: ${why}, and runs the Bash `
    + 'tool through /u -v again instead of /d/baude-shell-prefix; grep, rg and find in the Bash tool may fail under '
    + 'baude\n']);
  const gone = launchEnv({ CLAUDE_CODE_SHELL_PREFIX: '/d/baude-shell-prefix' }, opts);
  assert.ok(!('CLAUDE_CODE_SHELL_PREFIX' in gone) && !('CLODE_BAUDE_USER_PREFIX' in gone));
  assert.deepStrictEqual(lines.splice(0), [`clode: not setting CLAUDE_CODE_SHELL_PREFIX: ${why}, and removes the `
    + 'inherited /d/baude-shell-prefix; grep, rg and find in the Bash tool may fail under baude\n']);
});

test('launchEnv: a user\'s prefix that is one file with " -" in its path is refused; the user\'s prefix stays', { skip: NO_MODES }, () => {
  const lines = [];
  const d = path.join(tmp(), 'a -b');
  mk(d, 'audit');
  const user = path.join(d, 'audit');
  const opts = { self: 'c', platform: 'netbsd', updateMode: 'A', route: 'baude', stderr: { write: (x) => lines.push(x) } };
  const e = launchEnv({ CLODE_STATE_ROOT: tmp(), CLAUDE_CODE_SHELL_PREFIX: user }, opts);
  assert.deepStrictEqual([e.CLAUDE_CODE_SHELL_PREFIX, e.CLODE_BAUDE_USER_PREFIX], [user, undefined]);
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /the user's CLAUDE_CODE_SHELL_PREFIX .*audit is a path containing " -"/);
  // A program and its options (no file by the whole name) is not refused.
  const ok = launchEnv({ CLODE_STATE_ROOT: tmp(), CLAUDE_CODE_SHELL_PREFIX: `${user} -v` }, opts);
  assert.strictEqual(ok.CLODE_BAUDE_USER_PREFIX, `${user} -v`);
  assert.strictEqual(lines.length, 1);
});

test('launchEnv: a real refusal (a data dir path with " -"), end to end through baudeShellPrefix', () => {
  const lines = [];
  const root = path.join(tmp(), 'x -y');
  const e = launchEnv({ CLODE_STATE_ROOT: root }, { self: 'c', platform: 'netbsd', updateMode: 'A', route: 'baude',
    stderr: { write: (s) => lines.push(s) } });
  assert.strictEqual(e.CLAUDE_CODE_SHELL_PREFIX, undefined);
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /contains " -", where Claude Code would split it/);
});

test('prune-keeps-running: oldest in use survives, only the second-oldest goes', () => {
  const d = tmp();
  const names = ['2.1.340', '2.1.345', '2.1.350', '2.1.353'];
  for (const n of names) mk(d, n);
  const removed = pruneVersions(d, { keep: [], inUse: (p) => p === path.join(d, '2.1.340'), env: { CLODE_STATE_ROOT: tmp() } });
  assert.deepStrictEqual(removed, [path.join(d, '2.1.345')]);
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['2.1.340', '2.1.350', '2.1.353']);
});

test('prune: keep list protects; the newest is never removed; a kept version is kept in the baude dir too', () => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const root = tmp();
  const env = { CLODE_STATE_ROOT: root };
  const bd = path.join(root, 'share', 'clode', 'baude');
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(bd, n);
  const removed = pruneVersions(d, { keep: ['2.1.340'], inUse: () => false, env });
  assert.deepStrictEqual(removed.sort(), [path.join(d, '2.1.345'), path.join(bd, '2.1.345')].sort());
  assert.ok(fs.existsSync(path.join(d, '2.1.353')) && fs.existsSync(path.join(bd, '2.1.353')));
  assert.ok(fs.existsSync(path.join(d, '2.1.340')), 'kept');
});

// ------------------------------------------------------------- the baude unpack cache ----
test('baudeUnpackDir: XDG_CACHE_HOME if absolute, else $HOME/.cache; none without either (as patch 0005)', () => {
  assert.strictEqual(baudeUnpackDir({ XDG_CACHE_HOME: '/c', HOME: '/h' }), path.join('/c', 'clode', 'baude'));
  assert.strictEqual(baudeUnpackDir({ XDG_CACHE_HOME: 'rel', HOME: '/h' }), path.join('/h', '.cache', 'clode', 'baude'));
  assert.strictEqual(baudeUnpackDir({ HOME: 'rel' }), null);
  assert.strictEqual(baudeUnpackDir({}), null);
});

// An injected scan's answer (runningProcs' shape): these paths run; these payloads are carried by a deleted baude.
function procs(paths, payloads = []) { return { runs: (p) => paths.includes(p), payloads: new Set(payloads) }; }

// Real (tiny) baudes for `versions`, each with its own payload, so each has its own sha256; and in the unpack cache a
// <sha256>/ for each (holding a file, as a real one holds claude and lib/) plus whatever `extra` names.
async function unpackScene(versions, extra = []) {
  const d = tmp();
  for (const n of versions) mk(d, n);
  const root = tmp();
  const cache = tmp();
  const env = { CLODE_STATE_ROOT: root, XDG_CACHE_HOME: cache };
  const bd = path.join(root, 'share', 'clode', 'baude');
  fs.mkdirSync(bd, { recursive: true });
  const blink = path.join(root, 'blink'); fs.writeFileSync(blink, 'BLINK');
  const loader = path.join(root, 'ld'); fs.writeFileSync(loader, 'LOADER');
  const sha = {};
  for (const n of versions) {
    const claude = path.join(root, 'claude-' + n); fs.writeFileSync(claude, 'CLAUDE ' + n);
    sha[n] = (await blobulateBaude({ blink, loader, claude, version: n, out: path.join(bd, n) })).sha256;
  }
  const uc = baudeUnpackDir(env);
  const unpacked = (name) => { mk(path.join(uc, name), 'claude'); return name; };
  for (const n of versions) unpacked(sha[n]);
  for (const e of extra) unpacked(typeof e === 'function' ? e(sha) : e);
  return { d, bd, uc, env, sha, left: () => fs.readdirSync(uc).sort() };
}

test('prune-unpack-cache: payloads no remaining baude names go, with unfinished unpacks nothing could be doing', async () => {
  const orphan = 'f'.repeat(64);
  const s = await unpackScene(['2.1.340', '2.1.345', '2.1.350', '2.1.353'], [
    orphan, `.tmp.${orphan}.aaaaaa`,
    (sha) => `.tmp.${sha['2.1.345']}.bbbbbb`,   // its baude is pruned now
    (sha) => `.tmp.${sha['2.1.350']}.cccccc`,   // its baude stays, but nothing runs it: a leftover from a signal
    (sha) => `.tmp.${sha['2.1.353']}.dddddd`,   // the baude being launched (keep): it may be unpacking right now
    'not-a-payload',
  ]);
  const removed = pruneVersions(s.d, { keep: ['2.1.353'], inUse: () => false, env: s.env });
  assert.deepStrictEqual(s.left(), [`.tmp.${s.sha['2.1.353']}.dddddd`, 'not-a-payload', s.sha['2.1.350'], s.sha['2.1.353']].sort());
  for (const n of [s.sha['2.1.340'], s.sha['2.1.345'], orphan]) assert.ok(removed.includes(path.join(s.uc, n)), n);
});

test('prune-unpack-cache: an unfinished unpack is kept while a baude naming it runs', async () => {
  const s = await unpackScene(['2.1.350', '2.1.353'], [(sha) => `.tmp.${sha['2.1.350']}.cccccc`]);
  const running = path.join(s.bd, '2.1.350');
  pruneVersions(s.d, { keep: [], inUse: (p) => p === running, env: s.env });
  assert.ok(s.left().includes(`.tmp.${s.sha['2.1.350']}.cccccc`));
});

// A baude another clode started after this prune's first /proc scan is unpacking now: its .tmp must be judged on a
// scan made after the cache was listed, not on the one made for the versions prune. The scan is injected: the first
// answer (no baude running) predates the other clode's baude; the second sees it.
test('prune-unpack-cache: an unfinished unpack is judged on a scan made after the cache was listed', async () => {
  const s = await unpackScene(['2.1.340', '2.1.345', '2.1.350', '2.1.353'], [(sha) => `.tmp.${sha['2.1.350']}.cccccc`]);
  const running = fs.realpathSync(path.join(s.bd, '2.1.350'));
  const answers = [procs([]), procs([running])];
  let scans = 0;
  pruneVersions(s.d, { keep: ['2.1.353'], env: s.env, scan: () => answers[Math.min(scans++, 1)] });
  assert.strictEqual(scans, 2, 'once for the versions, once more for the unfinished unpacks');
  assert.ok(s.left().includes(`.tmp.${s.sha['2.1.350']}.cccccc`), 'kept: its baude runs now');
  // Control: when the later scan does not see it either, it goes.
  const c = await unpackScene(['2.1.340', '2.1.345', '2.1.350', '2.1.353'], [(sha) => `.tmp.${sha['2.1.350']}.cccccc`]);
  pruneVersions(c.d, { keep: ['2.1.353'], env: c.env, scan: () => procs([]) });
  assert.ok(!c.left().includes(`.tmp.${c.sha['2.1.350']}.cccccc`));
});

test('prune-unpack-cache: only real directories are removed, never through a symlink', async () => {
  const s = await unpackScene(['2.1.353']);
  const target = tmp(); mk(target, 'precious');
  fs.symlinkSync(target, path.join(s.uc, 'e'.repeat(64)));
  pruneVersions(s.d, { keep: [], inUse: () => false, env: s.env });
  assert.ok(fs.lstatSync(path.join(s.uc, 'e'.repeat(64))).isSymbolicLink(), 'the link is left alone');
  assert.ok(fs.existsSync(path.join(target, 'precious')));
});

test('prune-unpack-cache fails closed: a version in the baude dir that is not a readable baude removes nothing here', async () => {
  const orphan = 'f'.repeat(64);
  const s = await unpackScene(['2.1.353'], [orphan]);
  mk(s.bd, '2.1.352', 0o755, 'not a baude');
  assert.throws(() => pruneVersions(s.d, { keep: [], inUse: () => false, env: s.env }), /2\.1\.352 is not a readable baude/);
  assert.ok(s.left().includes(orphan));
});

// The default inUse is the only guard behind prune-keeps-running, so it runs for real: a copy of /bin/sleep lives at
// the OLDEST version path and is running while prune is asked to clear everything but the newest two.
const LINUX = process.platform === 'linux';
test('prune default inUse: a running old version survives (real /proc scan)', { skip: LINUX ? false : 'needs /proc (Linux)' }, async () => {
  const { spawn } = require('node:child_process');
  const d = tmp();
  for (const n of ['2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  sleepCopy(path.join(d, '2.1.340'));
  fs.chmodSync(path.join(d, '2.1.340'), 0o755);
  const child = spawn(path.join(d, '2.1.340'), ['60'], { stdio: 'ignore' });
  try {
    await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
    const removed = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() } });
    assert.deepStrictEqual(removed, [path.join(d, '2.1.345')]);
    assert.ok(fs.existsSync(path.join(d, '2.1.340')), 'the running version survives');
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
});

test('prune default inUse: after the process exits the old version is removable', { skip: LINUX ? false : 'needs /proc (Linux)' }, async () => {
  const { spawn } = require('node:child_process');
  const d = tmp();
  for (const n of ['2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  sleepCopy(path.join(d, '2.1.340'));
  fs.chmodSync(path.join(d, '2.1.340'), 0o755);
  const child = spawn(path.join(d, '2.1.340'), ['60'], { stdio: 'ignore' });
  await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
  child.kill(); await new Promise((r) => child.once('exit', r));
  const removed = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() } });
  assert.ok(removed.includes(path.join(d, '2.1.340')));
});

test('prune default inUse fails closed: an unreadable /proc removes nothing and says why', { skip: LINUX ? false : 'needs /proc (Linux)' }, (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const real = fs.readdirSync;
  const msgs = [];
  t.mock.method(fs, 'readdirSync', (p, ...r) => {
    if (p === '/proc') { const e = new Error('EIO: simulated'); e.code = 'EIO'; throw e; }
    return real(p, ...r);
  });
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const removed = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() } });
  t.mock.restoreAll();
  assert.deepStrictEqual(removed, []);
  assert.strictEqual(fs.readdirSync(d).length, 4);
  assert.match(msgs.join(''), /not pruning old versions: cannot tell which are running/);
});

// W2 (final review minor): the /proc scan reads every process's trailer through /proc/<pid>/exe. A read that fails
// after the open (EIO from a failing disk, say) still fails the prune closed, and the message names the process and
// the file, so the user can tell which one stops every prune on this host. (Linux, and NetBSD with procfs.)
const OWN_PROC_EXE = (() => {
  try { fs.statSync(`/proc/${process.pid}/exe`); return false; } catch { return 'no /proc/<pid>/exe here'; }
})();
test('prune default inUse fails closed on a trailer read error, naming the pid and the file', { skip: OWN_PROC_EXE }, (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const self = `/proc/${process.pid}/exe`;
  const fds = new Set();
  const realOpen = fs.openSync;
  const realRead = fs.readSync;
  t.mock.method(fs, 'openSync', (f, ...r) => { const fd = realOpen(f, ...r); if (f === self) fds.add(fd); return fd; });
  t.mock.method(fs, 'readSync', (fd, ...r) => {
    if (fds.has(fd)) { const e = new Error('EIO: i/o error, read'); e.code = 'EIO'; throw e; }
    return realRead(fd, ...r);
  });
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const removed = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() } });
  t.mock.restoreAll();
  assert.deepStrictEqual(removed, []);
  assert.strictEqual(fs.readdirSync(d).length, 4);
  assert.ok(fds.size > 0, 'the scan opened /proc/<pid>/exe of this process');
  assert.match(msgs.join(''), new RegExp(`not pruning old versions: cannot tell which are running \\(cannot read `
    + `the trailer of ${self}: EIO: i/o error, read\\)`));
});

// ------------------------------------------------------------- minors, wave B ----
test('prepare: a path not named for a version is refused by name, not with a bare TypeError', async () => {
  const d = tmp(); mk(d, 'claude-latest');
  await assert.rejects(prepare(path.join(d, 'claude-latest'), 'upstream', {}),
    (e) => !(e instanceof TypeError) && e.message.includes(path.join(d, 'claude-latest'))
      && /is not named for a Claude Code version/.test(e.message));
});

test('pruneVersions: the launch environment is required, never process.env by default', () => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350']) mk(d, n);
  assert.throws(() => pruneVersions(d, { inUse: () => false }), /needs the launch environment/);
  assert.strictEqual(fs.readdirSync(d).length, 3, 'nothing removed');
});

test('sweepDeadPartials: a temp that cannot be removed is skipped with a note, and the sweep goes on', (t) => {
  const d = tmp();
  const host = hostTag();
  const dead = require('node:child_process').spawnSync(process.execPath, ['-e', '0']).pid;
  const stuck = path.join(d, `.2.1.351.clode-partial.${host}.${dead}`);
  const gone = path.join(d, `.2.1.352.clode-partial.${host}.${dead}`);
  for (const p of [stuck, gone]) fs.writeFileSync(p, 'PARTIAL');
  const realRm = fs.rmSync;
  t.mock.method(fs, 'rmSync', (p, ...r) => {
    if (p === stuck) { const e = new Error('EACCES: simulated'); e.code = 'EACCES'; throw e; }
    return realRm(p, ...r);
  });
  let said = '';
  const removed = sweepDeadPartials(d, FETCH_PARTIAL, { stderr: { write: (m) => { said += m; } } });
  t.mock.restoreAll();
  assert.deepStrictEqual(removed, [gone]);
  assert.ok(fs.existsSync(stuck));
  assert.match(said, new RegExp(`leaving ${stuck.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*EACCES: simulated`));
});

test('psScan: a path runs when a command line is it, alone or with arguments; a longer name is not it', () => {
  const text = '    1 /sbin/launchd\n  412 /h/v/2.1.353 --resume\n  413 /h/v/2.1.34\n  414 /h/with space/2.1.340 x\n';
  const p = psScan(text);
  assert.ok(p.runs('/h/v/2.1.353'));
  assert.ok(p.runs('/h/v/2.1.34'));
  assert.ok(p.runs('/h/with space/2.1.340'));
  assert.ok(!p.runs('/h/v/2.1.3'), 'a prefix of a running path is not running');
  assert.ok(!p.runs('/h/v/2.1.35'));
  assert.deepStrictEqual([...p.payloads], []);
  assert.throws(() => psScan(''), /ps listed no processes/);
});

test('runningProcs off Linux asks ps, and a failing ps fails the prune closed', (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const running = runningProcs('freebsd', { ps: () => `  9 ${path.join(d, '2.1.340')} -p hi\n`, hasProc: () => false });
  assert.ok(running.runs(path.join(d, '2.1.340')));
  const removed = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() }, scan: () => running });
  assert.deepStrictEqual(removed, [path.join(d, '2.1.345')], 'the running 2.1.340 survives');
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const none = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() },
    scan: () => runningProcs('netbsd', { ps: () => { throw new Error('ps -axww exited 1: simulated'); }, hasProc: () => false }) });
  t.mock.restoreAll();
  assert.deepStrictEqual(none, []);
  assert.ok(fs.existsSync(path.join(d, '2.1.340')));
  assert.match(msgs.join(''), /not pruning old versions: cannot tell which are running \(ps -axww exited 1: simulated\)/);
});

// Plan 2e Task 5: a baude started by a bare name on PATH, by ./relative path or through a symlink (all of which patch
// 0005 runs) has a command line that is not its file's path, so ps alone does not see it running, and prune could
// remove it and its unpacked payload. On OpenBSD, fstat(1)'s `text` rows (the executable each process runs, by inode)
// say it runs whatever its argv[0]. The row shape is OpenBSD 8.0's, measured (report-t2e5-ob-amd64.txt). NetBSD with
// procfs mounted reads /proc/<pid>/exe instead (as Linux does); NetBSD without it, the other BSDs and macOS stay with
// ps alone (NetBSD 11.1's fstat has no text rows, and node there aborts spawning it).
const FSTAT_HEAD = 'USER     CMD          PID   FD MOUNT        INUM  MODE          R/W    SZ|DV\n';
const fstatRow = (ino, fd = 'text', pid = 96824) => `u        2.1.340    ${pid} ${fd} /tmp       ${ino}  -r-xr-xr-x      r   157888\n`;
// fstat always lists the process asking: node's own text row (its inode does not matter here).
const FSTAT_SELF = fstatRow(1, 'text', process.pid);

test('runningProcs on OpenBSD: a file some process runs by another argv[0] (fstat text row, same inode) runs', () => {
  const d = tmp();
  mk(d, '2.1.340');
  mk(d, '2.1.345');
  const exe = path.join(d, '2.1.340');
  const ino = String(fs.statSync(exe).ino);
  const p = runningProcs('openbsd', { hasProc: () => false, ps: () => '  9 ./2.1.340 -p hi\n', fstat: () => FSTAT_HEAD + FSTAT_SELF + fstatRow(ino) });
  assert.ok(p.runs(exe), 'the ./relative launch is seen by its inode');
  assert.ok(!p.runs(path.join(d, '2.1.345')), 'another file is not');
  assert.ok(!p.runs(path.join(d, 'missing')), 'a path that does not exist is not');
  const open = runningProcs('openbsd', { hasProc: () => false, ps: () => '  9 sh\n', fstat: () => FSTAT_HEAD + FSTAT_SELF + fstatRow(ino, '3') });
  assert.ok(!open.runs(exe), 'a file merely open (fd 3, not text) is not running');
  for (const platform of ['netbsd', 'freebsd', 'darwin']) {
    const none = runningProcs(platform, { hasProc: () => false, ps: () => '  9 ./2.1.340\n',
      fstat: () => { throw new Error('fstat asked'); } });
    assert.ok(!none.runs(exe), `${platform}: ps alone, fstat not asked`);
  }
});

// W2: the text rows read from the right, as OpenBSD 8.0 prints them (baude-arm64-drop/openbsd/tw2/ob-fstat-layout.txt):
// a mount point with a space (mount_mfs on "/mnt/a b"), a CMD with a space, and a CMD wider than its column (comm is
// not cut to 10, USER is cut to 8). These rows are copied from that output, with the inode changed.
test('runningProcs on OpenBSD: a text row on a mount point with a space, or with a wide CMD, is read', () => {
  const d = tmp();
  mk(d, '2.1.340');
  mk(d, '2.1.345');
  const ino = (n) => String(fs.statSync(path.join(d, n)).ino);
  const rows = `root     sl eep x   54577 text /mnt/a b  ${ino('2.1.340')}  -rwxr-xr-x      r   157888\n`
    + `averyver sleepcopyname_more_than 33453 text /mnt/a b  ${ino('2.1.345')}  -rwxr-xr-x      r   157888\n`
    + `root     sl eep x   54577   wd /mnt/a b        2  drwxr-xr-x      r      512\n`
    + `root     sl eep x   54577    1 pipe 0xfffff2816278cdb8 state: \n`;
  const p = runningProcs('openbsd', { hasProc: () => false, ps: () => '  9 sh\n', fstat: () => FSTAT_HEAD + FSTAT_SELF + rows });
  assert.ok(p.runs(path.join(d, '2.1.340')), 'the row on "/mnt/a b" is read');
  assert.ok(p.runs(path.join(d, '2.1.345')), 'the row with the wide CMD is read');
});

// W2b: a process running an executable that has since been deleted gets a `*` after its INUM, as OpenBSD 8.0 prints it
// (baude-arm64-drop/openbsd/tw2/ob-amd64/w2b-1, a copy of /bin/sleep run then removed; the row is copied from there).
// That row is read, not refused: an upgrade that replaces a running binary would otherwise stop every prune.
test('runningProcs on OpenBSD: a text row whose INUM ends in * (a deleted executable) is read', () => {
  const d = tmp();
  mk(d, '2.1.340');
  const ino = String(fs.statSync(path.join(d, '2.1.340')).ino);
  const deleted = 'schmonz  delsleep   34970 text /home     1530665* -r-xr-xr-x      r   157888\n';
  const p = runningProcs('openbsd', { hasProc: () => false, ps: () => '  9 sh\n',
    fstat: () => FSTAT_HEAD + FSTAT_SELF + deleted + fstatRow(ino, 'text', 4242) });
  assert.ok(p.runs(path.join(d, '2.1.340')), 'the rows after it are still read');
});

// W2b: a row whose FD column is `text` but whose tail is not MOUNT INUM MODE R/W SZ (a layout change, a field left
// empty) cannot be read for its inode, so whose file it runs is unknown: the prune fails closed rather than skip it.
test('runningProcs on OpenBSD: a text row that cannot be read fails the prune closed', (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const ino = String(fs.statSync(path.join(d, '2.1.340')).ino);
  const odd = `u        2.1.340      777 text /tmp       ${ino}  -r-xr-xr-x\n`; // no R/W, no SZ
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const none = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() }, scan: () => runningProcs('openbsd',
    { hasProc: () => false, ps: () => '  1 init\n', fstat: () => FSTAT_HEAD + FSTAT_SELF + odd }) });
  t.mock.restoreAll();
  assert.deepStrictEqual(none, []);
  assert.ok(fs.existsSync(path.join(d, '2.1.340')));
  assert.match(msgs.join(''), /cannot tell which are running \(fstat printed a text row it cannot read: .*777 text/);
});

test('runningProcs on OpenBSD: a failing fstat fails the prune closed', (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const none = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() }, scan: () => runningProcs('openbsd',
    { hasProc: () => false, ps: () => '  1 init\n', fstat: () => { throw new Error('fstat exited 1: simulated'); } }) });
  t.mock.restoreAll();
  assert.deepStrictEqual(none, []);
  assert.ok(fs.existsSync(path.join(d, '2.1.340')));
  assert.match(msgs.join(''), /not pruning old versions: cannot tell which are running \(fstat exited 1: simulated\)/);
});

// Fix round 1: an fstat that runs but lists no text row for its asker (`fstat -u USER` on OpenBSD did exactly that) is a
// broken view, not "nothing runs": the prune fails closed, as psScan does for an empty ps.
test('runningProcs on OpenBSD: an fstat with no text row for this process fails the prune closed', (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const ino = String(fs.statSync(path.join(d, '2.1.340')).ino);
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const none = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() }, scan: () => runningProcs('openbsd',
    { hasProc: () => false, ps: () => '  1 init\n', fstat: () => FSTAT_HEAD + fstatRow(ino, 'wd') }) });
  t.mock.restoreAll();
  assert.deepStrictEqual(none, []);
  assert.match(msgs.join(''), /cannot tell which are running \(fstat listed no text row for this process, pid \d+ \(not even itself\)\)/);
});

// Fix round 1: wherever this process's /proc/<pid>/exe opens (Linux; NetBSD with procfs) the scan reads /proc, and a
// scan that does not see this process is a broken view, not "nothing runs".
const NO_PROC_EXE = (() => { try { fs.statSync(`/proc/${process.pid}/exe`); return false; } catch { return 'no /proc/<pid>/exe here'; } })();
test('runningProcs: a /proc scan that does not list this process fails the prune closed', { skip: NO_PROC_EXE }, (t) => {
  const d = tmp();
  for (const n of ['2.1.340', '2.1.345', '2.1.350', '2.1.353']) mk(d, n);
  const real = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (p, ...rest) => (p === '/proc'
    ? real(p, ...rest).filter((n) => n !== String(process.pid)) : real(p, ...rest)));
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  const none = pruneVersions(d, { env: { CLODE_STATE_ROOT: tmp() } });
  t.mock.restoreAll();
  assert.deepStrictEqual(none, []);
  assert.match(msgs.join(''), /cannot tell which are running \(the \/proc scan did not see this process \(not even itself\)\)/);
});

// Fix round 1, the case that matters: an OLD baude (not among the newest two) started by hand by ./name, by bare name
// on PATH, or through a symlink, keeps its file and its unpacked payload while it runs, through a prune with the real
// scan. A copy of sleep blobulated as a baude runs as sleep. Where the host gives no argv-independent view (macOS, a
// BSD with neither /proc/<pid>/exe nor OpenBSD's fstat) this is a known gap (clode-launch.cjs runningProcs).
const NO_ARGV_FREE_VIEW = process.platform === 'win32' ? 'no ps'
  : (!NO_PROC_EXE || process.platform === 'openbsd' ? false : 'no /proc/<pid>/exe and not OpenBSD: ps only, a known gap');
test('prune-unpack-cache: an old baude run by ./name, bare name or symlink keeps its file and payload (real scan)', { skip: NO_ARGV_FREE_VIEW }, async () => {
  const { spawn } = require('node:child_process');
  const s = await unpackScene(['2.1.350', '2.1.353']);
  const blink = path.join(tmp(), 'sleep'); sleepCopy(blink);
  const claude = path.join(tmp(), 'claude'); fs.writeFileSync(claude, 'CLAUDE 2.1.340');
  const loader = path.join(tmp(), 'ld'); fs.writeFileSync(loader, 'LOADER');
  const out = path.join(s.bd, '2.1.340');
  const { sha256 } = await blobulateBaude({ blink, loader, claude, version: '2.1.340', out });
  fs.chmodSync(out, 0o755);
  mk(path.join(s.uc, sha256), 'claude');
  const link = path.join(tmp(), 'claude-link');
  fs.symlinkSync(out, link);
  const ways = [['./2.1.340', { cwd: s.bd }], ['2.1.340', { env: { ...process.env, PATH: `${s.bd}:${process.env.PATH}` } }],
    [link, {}]];
  for (const [file, opts] of ways) {
    const child = spawn(file, ['60'], { stdio: 'ignore', ...opts });
    try {
      await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
      pruneVersions(s.d, { keep: [], env: s.env });
      assert.ok(fs.existsSync(out), `the running baude's file survives (started as ${file})`);
      assert.ok(s.left().includes(sha256), `its unpacked payload survives (started as ${file})`);
    } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
  }
  pruneVersions(s.d, { keep: [], env: s.env });
  assert.ok(!fs.existsSync(out) && !s.left().includes(sha256), 'control: both go once it has exited');
});

// The real ps and fstat on OpenBSD: a copy of sleep started as ./2.1.340 from its own dir, and by bare name on PATH, is
// seen running by its absolute path. (Linux reads /proc/<pid>/exe instead; elsewhere this is a known gap, above.)
const NOT_OPENBSD = process.platform === 'openbsd' ? false : 'OpenBSD only: fstat text rows';
test('runningProcs with the real ps and fstat sees a copy of sleep started as ./name and by bare name', { skip: NOT_OPENBSD }, async () => {
  const { spawn } = require('node:child_process');
  const d = tmp();
  const exe = path.join(d, '2.1.340');
  sleepCopy(exe);
  fs.chmodSync(exe, 0o755);
  for (const [file, opts] of [['./2.1.340', { cwd: d }], ['2.1.340', { env: { ...process.env, PATH: `${d}:${process.env.PATH}` } }]]) {
    const child = spawn(file, ['60'], { stdio: 'ignore', ...opts });
    try {
      await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
      assert.ok(runningProcs(process.platform).runs(exe), `seen when started as ${file}`);
    } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
  }
});

// The real ps, on any POSIX host (it is asked for 'freebsd' to take the ps branch here; on NetBSD 11.1 this failed with
// 'ps listed no processes' until ps got two -o options, plan 2e Task 5): a copy of sleep run from a
// path with a space in it is seen running, by that path.
test('runningProcs with the real ps sees a running copy of sleep by its path', { skip: process.platform === 'win32' ? 'no ps' : false }, async () => {
  const { spawn } = require('node:child_process');
  const d = path.join(tmp(), 'with space');
  fs.mkdirSync(d);
  const exe = path.join(d, '2.1.340');
  sleepCopy(exe);
  fs.chmodSync(exe, 0o755);
  const child = spawn(exe, ['60'], { stdio: 'ignore' });
  try {
    await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
    const p = runningProcs('freebsd', { hasProc: () => false });
    assert.ok(p.runs(exe), 'seen by its path');
    assert.ok(!p.runs(path.join(d, '2.1.34')));
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
});

// W2: ps is run as /bin/ps, as fstat is /usr/bin/fstat: what they list decides what a prune may delete, and only the
// base system's were measured. A `ps` earlier on PATH (here one that lists a process that is not running) is not asked.
test('runningProcs runs /bin/ps, not a ps found on PATH', { skip: fs.existsSync('/bin/ps') ? false : 'no /bin/ps' }, () => {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'ps'), '#!/bin/sh\necho "  1 /nowhere/2.1.340"\n', { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    const p = runningProcs('freebsd', { hasProc: () => false });
    assert.ok(!p.runs('/nowhere/2.1.340'), 'the PATH ps was not the one asked');
  } finally { process.env.PATH = saved; }
});

test('prune: a baude dir entry that is not a readable baude is reported as that, not as "cannot tell which are running"', async (t) => {
  const s = await unpackScene(['2.1.353'], ['f'.repeat(64)]);
  mk(s.bd, '2.1.352', 0o755, 'not a baude');
  const msgs = [];
  t.mock.method(process.stderr, 'write', (m) => { msgs.push(String(m)); return true; });
  let err = null;
  try { pruneVersions(s.d, { keep: [], env: s.env, scan: () => procs([]) }); } catch (e) { err = e; }
  t.mock.restoreAll();
  assert.ok(err, 'it throws');
  assert.match(err.message, /not pruning the baude unpack cache: .*2\.1\.352 is not a readable baude/);
  assert.doesNotMatch(err.message + msgs.join(''), /cannot tell which are running/);
  assert.ok(s.left().includes('f'.repeat(64)), 'nothing removed from the cache');
});

test('prune-unpack-cache: a payload a running process carries is kept although its baude file is gone (injected)', async () => {
  const s = await unpackScene(['2.1.350', '2.1.353']);
  const sha = s.sha['2.1.350'];
  fs.rmSync(path.join(s.bd, '2.1.350'));
  pruneVersions(s.d, { keep: [], env: s.env, scan: () => procs([], [sha]) });
  assert.ok(s.left().includes(sha), 'kept: a session still runs from it');
  pruneVersions(s.d, { keep: [], env: s.env, scan: () => procs([]) });
  assert.ok(!s.left().includes(sha), 'control: once nothing carries it, it goes');
});

// The same for real: a baude whose "Blink" is a copy of sleep (an ELF runs with the payload and trailer appended),
// running, then its file deleted by hand. /proc/<pid>/exe still opens it, and its trailer names the payload.
test('prune-unpack-cache: a running baude deleted by hand keeps its payload (real /proc scan)', { skip: LINUX ? false : 'needs /proc (Linux)' }, async () => {
  const { spawn } = require('node:child_process');
  const s = await unpackScene(['2.1.353']);
  const blink = path.join(tmp(), 'sleep'); sleepCopy(blink);
  const claude = path.join(tmp(), 'claude'); fs.writeFileSync(claude, 'CLAUDE 2.1.350');
  const loader = path.join(tmp(), 'ld'); fs.writeFileSync(loader, 'LOADER');
  const out = path.join(s.bd, '2.1.350');
  const { sha256 } = await blobulateBaude({ blink, loader, claude, version: '2.1.350', out });
  mk(path.join(s.uc, sha256), 'claude');
  const child = spawn(out, ['60'], { stdio: 'ignore' });
  try {
    await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
    fs.rmSync(out);
    pruneVersions(s.d, { keep: [], env: s.env });
    assert.ok(s.left().includes(sha256), 'kept while the deleted baude runs');
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
  pruneVersions(s.d, { keep: [], env: s.env });
  assert.ok(!s.left().includes(sha256), 'control: removed once it has exited');
});

// The same, but the running baude's file is moved out of clode's baude dir rather than deleted. Linux's link text then
// names the new place, with no " (deleted)" suffix, so no text of the link says the baude dir lost it: only reading
// the trailer of the file the process runs does.
test('prune-unpack-cache: a running baude moved out of the baude dir keeps its payload (real /proc scan)', { skip: LINUX ? false : 'needs /proc (Linux)' }, async () => {
  const { spawn } = require('node:child_process');
  const s = await unpackScene(['2.1.353']);
  const blink = path.join(tmp(), 'sleep'); sleepCopy(blink);
  const claude = path.join(tmp(), 'claude'); fs.writeFileSync(claude, 'CLAUDE 2.1.350');
  const loader = path.join(tmp(), 'ld'); fs.writeFileSync(loader, 'LOADER');
  const out = path.join(s.bd, '2.1.350');
  const { sha256 } = await blobulateBaude({ blink, loader, claude, version: '2.1.350', out });
  mk(path.join(s.uc, sha256), 'claude');
  const moved = path.join(path.dirname(s.bd), 'moved-baude');
  const child = spawn(out, ['60'], { stdio: 'ignore' });
  try {
    await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej); });
    fs.renameSync(out, moved);
    assert.strictEqual(fs.readlinkSync(`/proc/${child.pid}/exe`), fs.realpathSync(moved), 'the link names the new place');
    pruneVersions(s.d, { keep: [], env: s.env });
    assert.ok(s.left().includes(sha256), 'kept while the moved baude runs');
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); }
  pruneVersions(s.d, { keep: [], env: s.env });
  assert.ok(!s.left().includes(sha256), 'control: removed once it has exited');
});

test('prepare verifies equal-size guest and loader replacements for a translated checkout', async () => {
  const d = tmp();
  mk(d, '2.1.353', 0o755, elfExe(MUSL));
  const v = path.join(d, '2.1.353');
  const { env, inputs } = baudeEnv();
  const run = () => prepare(v, 'baude', env, { ...inputs, verifyPayload: true });
  const out = await run();
  const original = fs.statSync(out).ino;
  await run();
  assert.equal(fs.statSync(out).ino, original);
  for (const input of [v, inputs.loader]) {
    const bytes = fs.readFileSync(input);
    bytes[input === v ? 9 : 0] ^= 1;
    fs.writeFileSync(input, bytes);
    const before = readTrailer(fs.readFileSync(out));
    await run();
    assert.notEqual(readTrailer(fs.readFileSync(out)).sha256, before.sha256);
  }
});
