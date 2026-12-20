'use strict';
// baude-unpack.test.cjs — the C half of the one-file baude (blink/patches/0005-baude-payload.patch, blink/baude.c):
// a Blink that finds a valid trailer at the end of its own executable unpacks the payload once into
// ${XDG_CACHE_HOME}/clode/baude/<sha256>/, verifies it, and runs `blink -m -L <dir>/blink.log -C <dir>/root:
// <dir>/claude ARGS`.
// The file under test is written by libexec/baude-blobulate.cjs, so this also proves the two sides agree on the
// trailer. "claude" here is hello-x64-static, assembled at test time from test/fixtures/blink/hello.S.
// Gating is blink-build.test.cjs's: Linux x64 only; online (it builds Blink) unless BLINK_BUILT names an
// already-built OUTDIR. Every run gets its own XDG_CACHE_HOME in a temp dir, so the real ~/.cache is never touched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { blobulateBaude, readTrailer } = require('../libexec/baude-blobulate.cjs');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'build-blink.sh');
const HELLO_S = path.join(__dirname, 'fixtures', 'blink', 'hello.S');

function why() {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    return `needs a Linux x64 host (this is ${process.platform}-${process.arch})`;
  }
  if (!process.env.BLINK_BUILT && process.env.CLODE_OFFLINE === '1') {
    return 'CLODE_OFFLINE=1 — the build fetches Blink and the musl apk; run with `node test/run.mjs --online`, '
      + 'or set BLINK_BUILT to an already-built OUTDIR';
  }
  return null;
}

let ctx = null;
function built() {
  if (ctx) return ctx;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-unpack-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  let out = process.env.BLINK_BUILT;
  if (!out) {
    out = path.join(tmp, 'b');
    const r = spawnSync('/bin/sh', [SCRIPT, out], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `build-blink.sh exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  }
  ctx = { out };
  return ctx;
}

// A fresh temp dir per test: the hello fixture (or the program assembled from `src`), the blobulated baude, the cache
// root, and `work`, an empty directory every run starts in (the user's project, as it were).
async function setup(t, src = HELLO_S) {
  const c = built();
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-case-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const hello = path.join(d, 'hello-x64-static');
  const cc = spawnSync('cc', ['-nostdlib', '-static', '-o', hello, src], { encoding: 'utf8' });
  assert.strictEqual(cc.status, 0, `cc failed:\n${cc.stderr}`);
  const baude = path.join(d, 'baude');
  const { sha256 } = await blobulateBaude({
    blink: path.join(c.out, 'blink'), loader: path.join(c.out, 'musl', 'lib', 'ld-musl-x86_64.so.1'),
    claude: hello, version: '0.0.0-test', out: baude,
  });
  const cache = path.join(d, 'cache');
  const work = path.join(d, 'work');
  fs.mkdirSync(work);
  const env = { ...process.env, XDG_CACHE_HOME: cache };
  delete env.BLINK_LOG_FILENAME;
  const run = (args = [], extra = {}) => spawnSync(baude, args, {
    encoding: 'utf8', timeout: 60000, cwd: work, env: { ...env, ...extra },
  });
  return { d, hello, baude, sha256, cache, work, dir: path.join(cache, 'clode', 'baude', sha256), run };
}

// A program that makes Blink log, as Claude does at once (prctl, mprotect, statx): statx (0x14c) is a syscall
// Blink does not have ("missing syscall 0x14c"); then it writes "logged\n" and exits 0.
const LOGS_S = `
    .globl _start
    .text
_start:
    movl $0x14c, %eax
    syscall
    movl $1, %eax
    movl $1, %edi
    leaq msg(%rip), %rsi
    movl $7, %edx
    syscall
    movl $60, %eax
    xorl %edi, %edi
    syscall
    .data
msg: .ascii "logged\\n"
`;

test('blink.log goes into the unpack dir, never the directory baude starts in', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-logs-')), 'logs.S');
  t.after(() => fs.rmSync(path.dirname(src), { recursive: true, force: true }));
  fs.writeFileSync(src, LOGS_S);
  const s = await setup(t, src);
  const r = s.run();
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'logged\n');
  assert.deepStrictEqual(fs.readdirSync(s.work), [], 'the start directory stays clean');
  assert.match(fs.readFileSync(path.join(s.dir, 'blink.log'), 'utf8'), /missing syscall 0x14c/);
  // BLINK_LOG_FILENAME still wins.
  const mine = path.join(s.d, 'mine.log');
  fs.rmSync(path.join(s.dir, 'blink.log'));
  const m = s.run([], { BLINK_LOG_FILENAME: mine });
  assert.strictEqual(m.stdout, 'logged\n', m.stderr);
  assert.match(fs.readFileSync(mine, 'utf8'), /missing syscall 0x14c/);
  assert.ok(!fs.existsSync(path.join(s.dir, 'blink.log')), 'no -L was added');
  assert.deepStrictEqual(fs.readdirSync(s.work), []);
});

test('unpacks-and-runs', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const r = s.run();
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n');
  assert.ok(fs.statSync(path.join(s.dir, 'claude')).isFile());
  assert.ok(fs.statSync(path.join(s.dir, 'root', 'lib', 'ld-musl-x86_64.so.1')).isFile());
  assert.deepStrictEqual(fs.readFileSync(path.join(s.dir, 'claude')), fs.readFileSync(s.hello));
  // Arguments after the baude reach claude (hello's one-argument mode is the eventfd2 check).
  const e = s.run(['efd']);
  assert.strictEqual(e.stdout, 'efd ok\n', e.stderr);
  // The cache is private: its parents are created 0700, and nothing but the finished <sha256> dir is left.
  assert.strictEqual(fs.statSync(path.join(s.cache, 'clode')).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(path.join(s.cache, 'clode', 'baude')).mode & 0o777, 0o700);
  assert.deepStrictEqual(fs.readdirSync(path.join(s.cache, 'clode', 'baude')), [s.sha256]);
});

test('second-run-uses-cache', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  assert.strictEqual(s.run().stdout, 'hello\n');
  const before = fs.statSync(s.dir).mtimeMs;
  const claudeBefore = fs.statSync(path.join(s.dir, 'claude')).mtimeMs;
  fs.rmSync(s.hello);
  await new Promise((r) => setTimeout(r, 1100));  // so a rewrite would show in a coarse-grained mtime
  const r = s.run();
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'hello\n');
  assert.strictEqual(fs.statSync(s.dir).mtimeMs, before);
  assert.strictEqual(fs.statSync(path.join(s.dir, 'claude')).mtimeMs, claudeBefore);
});

test('refuses-corrupt-payload', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const bytes = fs.readFileSync(s.baude);
  const tr = readTrailer(new Uint8Array(bytes));
  // One byte inside claude: the trailer still parses, only the hash can tell.
  bytes[tr.payloadOffset + tr.loaderLen + 10] ^= 0xff;
  fs.writeFileSync(s.baude, bytes);
  const r = s.run();
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /sha256 mismatch/);
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(fs.existsSync(s.dir), false);
  // No half-unpacked temp dir is left behind either.
  assert.deepStrictEqual(fs.readdirSync(path.join(s.cache, 'clode', 'baude')), []);
});

test('truncated-file', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const bytes = fs.readFileSync(s.baude);
  fs.writeFileSync(s.baude, bytes.subarray(0, bytes.length - 1024));
  const r = s.run();
  // Plain Blink with no PROG: its usage on stderr, its usage exit code.
  assert.strictEqual(r.status, 48, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^Usage: .*PROG \[ARGS\.\.\.\]/m);
  assert.strictEqual(fs.existsSync(path.join(s.cache, 'clode')), false);
});

test('refuses a cache dir another user owns', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.getuid() !== 0) return t.skip('needs root to give the cache dir to another uid');
  const s = await setup(t);
  fs.mkdirSync(path.join(s.cache, 'clode', 'baude'), { recursive: true, mode: 0o700 });
  fs.chownSync(path.join(s.cache, 'clode', 'baude'), 65534, 65534);
  const r = s.run();
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /not owned by uid 0/);
  assert.strictEqual(r.stdout, '');
});

test('refuses a cache dir that is a symlink', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const elsewhere = path.join(s.d, 'elsewhere');
  fs.mkdirSync(elsewhere, { mode: 0o700 });
  fs.mkdirSync(path.join(s.cache, 'clode'), { recursive: true, mode: 0o700 });
  fs.symlinkSync(elsewhere, path.join(s.cache, 'clode', 'baude'));
  const r = s.run();
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /not a directory/);
  assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
});

// A10. Claude's short flags share letters with Blink's options (-m, -L, -C, -s ...). Patch 0005 puts its own options
// before <dir>/claude, and everything the user typed after it; Blink's option parsing must stop at the program, so
// every argument reaches the guest unchanged, in order. The guest here prints each of its arguments on its own line.
const ARGV_S = `
    .globl _start
    .text
_start:
    movq (%rsp), %r12          /* argc */
    leaq 8(%rsp), %r13         /* argv */
    movq $1, %r14
next:
    cmpq %r12, %r14
    jge done
    movq (%r13,%r14,8), %rsi
    xorl %edx, %edx
len:
    cmpb $0, (%rsi,%rdx)
    je write
    incq %rdx
    jmp len
write:
    movl $1, %eax
    movl $1, %edi
    syscall
    pushq $10
    movl $1, %eax
    movl $1, %edi
    movq %rsp, %rsi
    movl $1, %edx
    syscall
    popq %rax
    incq %r14
    jmp next
done:
    movl $60, %eax
    xorl %edi, %edi
    syscall
`;

test('short flags after the baude reach claude unchanged, Blink\'s own letters included', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-argv-')), 'argv.S');
  t.after(() => fs.rmSync(path.dirname(src), { recursive: true, force: true }));
  fs.writeFileSync(src, ARGV_S);
  const s = await setup(t, src);
  const args = ['-p', '-c', 'say hi', '-m', '-L', 'x.log', '-C', 'y:', '-s', '--', '-h', 'with space', ''];
  const r = s.run(args);
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, args.map((a) => `${a}\n`).join(''));
  assert.deepStrictEqual(fs.readdirSync(s.work), [], 'and -L x.log was not taken as Blink\'s');
});

// A6. A cache dir another user could write to is refused (they could rename our payload away and put theirs in its
// place), as the levels differ: an unpack dir (<sha256>/) writable by group or others is refused; clode/baude/, the
// unpacker's own, is made 0700; clode/ and the cache root, which clode's JS shares, are refused only when everyone may
// write them without the sticky bit. 0700 is the control: the other tests run with exactly that.
test('refuses a cache dir writable by group or others', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  assert.strictEqual(s.run().stdout, 'hello\n', 'control: 0700 dirs are used');
  const clode = path.join(s.cache, 'clode');
  const bdir = path.join(clode, 'baude');
  for (const [dir, mode, want] of [[clode, 0o702, 'writable by others without the sticky bit'],
    [s.cache, 0o702, 'writable by others without the sticky bit'], [s.dir, 0o720, 'writable by group or others'],
    [s.dir, 0o702, 'writable by group or others']]) {
    fs.chmodSync(dir, mode);
    const r = s.run();
    assert.notStrictEqual(r.status, 0, `${dir} ${mode.toString(8)}`);
    assert.match(r.stderr, new RegExp(`${want} \\(mode ${mode.toString(8)}\\): ${dir}`));
    assert.strictEqual(r.stdout, '');
    fs.chmodSync(dir, 0o700);
  }
  // Allowed: group write on clode/ and the cache root (a user-private-group umask), world write with the sticky bit.
  for (const [dir, mode] of [[clode, 0o775], [s.cache, 0o775], [clode, 0o1777]]) {
    fs.chmodSync(dir, mode);
    const r = s.run();
    assert.strictEqual(r.stdout, 'hello\n', `${dir} ${mode.toString(8)}: ${r.stderr}`);
    fs.chmodSync(dir, 0o700);
  }
  // clode/baude/ is the unpacker's own: tightened to 0700, not refused.
  for (const mode of [0o775, 0o702]) {
    fs.chmodSync(bdir, mode);
    const r = s.run();
    assert.strictEqual(r.stdout, 'hello\n', `baude/ ${mode.toString(8)}: ${r.stderr}`);
    assert.strictEqual(fs.statSync(bdir).mode & 0o7777, 0o700, 'made 0700');
  }
  assert.strictEqual(s.run().stdout, 'hello\n', 'and used again once it is 0700');
});

// Review round, Important 1: clode's own JS makes ${XDG_CACHE_HOME}/clode with mkdir -p under the umask, which under a
// user-private-group umask (002) is 0775. baude must run there, as it did before A6.
test('runs where clode\'s JS made the cache dirs under umask 002 (0775)', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const old = process.umask(0o002);
  try { fs.mkdirSync(path.join(s.cache, 'clode', 'baude'), { recursive: true }); } finally { process.umask(old); }
  assert.strictEqual(fs.statSync(path.join(s.cache, 'clode')).mode & 0o777, 0o775, 'as the JS leaves it');
  const r = s.run();
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'hello\n');
  assert.strictEqual(fs.statSync(path.join(s.cache, 'clode', 'baude')).mode & 0o777, 0o700);
});

// A12. An unpack dir is trusted only while it is whole: the marker written last reads as expected, and claude and the
// loader have the trailer's sizes. A dir missing a part (a cache cleaner, a partial rm) is moved aside under the
// .tmp.<sha256>. prefix clode's prune clears, and unpacked again; a dir from before the marker existed is too.
test('an unpack dir that lost a part is moved aside and unpacked again, never trusted', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  assert.strictEqual(s.run().stdout, 'hello\n');
  const tr = readTrailer(new Uint8Array(fs.readFileSync(s.baude)));
  const marker = path.join(s.dir, 'complete');
  assert.strictEqual(fs.readFileSync(marker, 'utf8'), `BAUDE01 ${s.sha256} ${tr.loaderLen} ${tr.claudeLen}\n`);
  const loader = path.join(s.dir, 'root', 'lib', 'ld-musl-x86_64.so.1');
  const damage = {
    'claude removed': () => fs.rmSync(path.join(s.dir, 'claude')),
    'claude truncated': () => fs.truncateSync(path.join(s.dir, 'claude'), 10),
    'loader removed': () => fs.rmSync(loader),
    'marker removed (as a dir unpacked before the marker existed)': () => fs.rmSync(marker),
    'marker rewritten': () => fs.writeFileSync(marker, 'BAUDE01 x 1 2\n'),
  };
  const bdir = path.join(s.cache, 'clode', 'baude');
  for (const [what, hurt] of Object.entries(damage)) {
    hurt();
    const r = s.run();
    assert.strictEqual(r.status, 0, `${what}: exited ${r.status}: ${r.stderr}`);
    assert.strictEqual(r.stdout, 'hello\n', what);
    assert.match(r.stderr, /the cache dir was incomplete .*unpacking it again/, what);
    const aside = fs.readdirSync(bdir).filter((n) => n.startsWith(`.tmp.${s.sha256}.`));
    assert.strictEqual(aside.length, 1, `${what}: moved aside once`);
    assert.deepStrictEqual(fs.readdirSync(path.join(bdir, aside[0])), ['incomplete']);
    fs.rmSync(path.join(bdir, aside[0]), { recursive: true });
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), `BAUDE01 ${s.sha256} ${tr.loaderLen} ${tr.claudeLen}\n`);
    const again = s.run();
    assert.strictEqual(again.stderr, '', `${what}: the new unpack is trusted as it is`);
  }
});

// Review round, Minor 3: an unpack from before the marker existed is moved aside, except while a running baude of the
// same payload may be using it (moving it would take that session's overlay root away). The guest pauses with no
// argument (the running session) and says hello with one.
const PAUSE_S = `
    .globl _start
    .text
_start:
    cmpq $2, (%rsp)
    jge  hi
    movl $34, %eax
    syscall
hi:
    movl $1, %eax
    movl $1, %edi
    leaq msg(%rip), %rsi
    movl $6, %edx
    syscall
    movl $60, %eax
    xorl %edi, %edi
    syscall
    .data
msg: .ascii "hello\\n"
`;
test('a pre-marker unpack dir a running session uses is used as it is, not moved aside', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-pause-')), 'pause.S');
  t.after(() => fs.rmSync(path.dirname(src), { recursive: true, force: true }));
  fs.writeFileSync(src, PAUSE_S);
  const s = await setup(t, src);
  assert.strictEqual(s.run(['x']).stdout, 'hello\n');
  const marker = path.join(s.dir, 'complete');
  const { spawn } = require('node:child_process');
  const session = spawn(s.baude, [], { stdio: 'ignore', cwd: s.work, env: { ...process.env, XDG_CACHE_HOME: s.cache } });
  const exited = new Promise((r) => session.once('close', r));
  try {
    await new Promise((res, rej) => { session.once('spawn', res); session.once('error', rej); });
    // Running from the unpack dir once Blink has mapped claude from it; only then is it made pre-marker.
    const maps = `/proc/${session.pid}/maps`;
    for (let i = 0; i < 200 && !fs.readFileSync(maps, 'utf8').includes(path.join(s.dir, 'claude')); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(fs.readFileSync(maps, 'utf8').includes(path.join(s.dir, 'claude')), 'the session runs from the unpack dir');
    fs.rmSync(marker);   // as an unpack from before the marker existed
    const bdir = path.join(s.cache, 'clode', 'baude');
    const r = s.run(['x']);
    assert.strictEqual(r.stdout, 'hello\n', r.stderr);
    assert.match(r.stderr, /from an older baude and a running session uses it; using it as it is/);
    assert.deepStrictEqual(fs.readdirSync(bdir).filter((n) => n.startsWith('.tmp.')), [], 'nothing moved aside');
    assert.ok(!fs.existsSync(marker), 'left as it was');
  } finally { session.kill(); await exited; }
  // Control: with nothing running from it, it is moved aside and unpacked again.
  const c = s.run(['x']);
  assert.strictEqual(c.stdout, 'hello\n');
  assert.match(c.stderr, /the cache dir was incomplete .*unpacking it again/);
  assert.ok(fs.existsSync(marker));
});

// A7. Durability: each file and directory of an unpack is fsynced before the rename that makes it visible, and the
// parent after it (so a crash cannot leave a <sha256> dir naming files whose data never reached the disk). Observed
// with strace -y (which names each fd's path); skipped where strace is not installed.
test('an unpack fsyncs its files and dirs before the rename, and the parent after', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (spawnSync('strace', ['-V']).status !== 0) return t.skip('strace is not installed');
  const s = await setup(t);
  const log = path.join(s.d, 'strace.log');
  const r = spawnSync('strace', ['-f', '-y', '-qq', '-e', 'trace=fsync,rename', '-o', log, s.baude], {
    encoding: 'utf8', timeout: 60000, cwd: s.work, env: { ...process.env, XDG_CACHE_HOME: s.cache },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'hello\n');
  const calls = fs.readFileSync(log, 'utf8').split('\n').map((l) => l.replace(/^\d+\s+/, ''))
    .filter((l) => /^(fsync|rename)\(/.test(l));
  const at = (re) => { const i = calls.findIndex((l) => re.test(l)); assert.ok(i >= 0, `${re} in\n${calls.join('\n')}`); return i; };
  const bdir = path.join(s.cache, 'clode', 'baude').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tmp = `${bdir}/\\.tmp\\.${s.sha256}\\.\\w+`;
  const rename = at(new RegExp(`^rename\\("${tmp}", "${bdir}/${s.sha256}"\\)`));
  for (const p of ['/root/lib/ld-musl-x86_64\\.so\\.1', '/claude', '/complete', '/root/lib', '/root', '']) {
    assert.ok(at(new RegExp(`^fsync\\(\\d+<${tmp}${p}>\\)`)) < rename, `fsync of ${p || 'the temp dir'} before the rename`);
  }
  assert.ok(at(new RegExp(`^fsync\\(\\d+<${bdir}>\\)`)) > rename, 'the parent after');
});

// A9. Without /proc a baude cannot see its own bytes, so it is plain Blink; it says why on stderr instead of quietly
// reading claude's arguments as Blink's. Run in a chroot that has the baude and its shared libraries but no /proc.
test('without /proc it says why it is running as plain Blink', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.getuid() !== 0) return t.skip('needs root for chroot');
  const s = await setup(t);
  const jail = path.join(s.d, 'jail');
  fs.mkdirSync(jail);
  fs.copyFileSync(s.baude, path.join(jail, 'baude'));
  fs.chmodSync(path.join(jail, 'baude'), 0o755);
  const ldd = spawnSync('ldd', [s.baude], { encoding: 'utf8' });
  assert.strictEqual(ldd.status, 0, ldd.stderr);
  for (const lib of ldd.stdout.match(/\/\S+/g) || []) {
    fs.mkdirSync(path.join(jail, path.dirname(lib)), { recursive: true });
    fs.copyFileSync(lib, path.join(jail, lib));
  }
  // Looked up here: the child's env has no useful PATH, and spawnSync searches that one. Its HOME and
  // XDG_CACHE_HOME are paths inside the jail, so nothing outside it is named.
  const chroot = spawnSync('/bin/sh', ['-c', 'command -v chroot'], { encoding: 'utf8' }).stdout.trim();
  if (!chroot) return t.skip('no chroot(8)');
  const r = spawnSync(chroot, [jail, '/baude', '--version'], {
    encoding: 'utf8', timeout: 60000, env: { PATH: '/', HOME: '/home', XDG_CACHE_HOME: '/cache' },
  });
  if (/Operation not permitted/.test(r.stderr) && !/baude:/.test(r.stderr)) return t.skip(`chroot refused: ${r.stderr}`);
  assert.match(r.stderr, /^baude: cannot open \/proc\/self\/exe, so a payload cannot be looked for; running as plain Blink: \/proc\/self\/exe: No such file or directory$/m);
  assert.notStrictEqual(r.status, 0);
  assert.ok(!fs.existsSync(path.join(jail, 'cache')), 'nothing unpacked');
});
