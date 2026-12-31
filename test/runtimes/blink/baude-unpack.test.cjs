'use strict';
// baude-unpack.test.cjs — the C half of the one-file baude (blink/patches/0005-baude-payload.patch, blink/baude.c):
// a Blink that finds a valid trailer at the end of its own executable unpacks the payload once into
// ${XDG_CACHE_HOME}/clode/baude/<sha256>/ (claude and lib/ld-musl-x86_64.so.1: layout 2), verifies it, gives the
// cached claude a PT_INTERP naming that loader, and runs `blink -L <dir>/blink.log -C / <dir>/claude ARGS`: no
// overlay, so whatever the guest creates lands on the host.
// The file under test is written by libexec/baude-blobulate.cjs, so this also proves the two sides agree on the
// trailer. "claude" here is assembled at test time (test/fixtures/blink/hello.S unless a test says otherwise) and
// linked as upstream's is: dynamic, PT_INTERP /lib/ld-musl-x86_64.so.1, NEEDED libc.musl-x86_64.so.1 (linked against
// the real musl loader, whose SONAME that is). The NEEDED matters: it is what makes musl's loader read its own name
// at PT_INTERP's p_vaddr (see interp-points-at-cache).
// Gating is blink-build.test.cjs's: Linux x64 or arm64, or NetBSD x64 or arm64, or OpenBSD x64 (guests are x86-64; off x64 they are built with
// the cross compiler of test/lib/baude-guest.cjs, or taken prebuilt from BAUDE_GUESTS); online (it builds Blink) unless
// BLINK_BUILT names an already-built OUTDIR. Every run gets its own XDG_CACHE_HOME in a temp dir, so the real ~/.cache
// is never touched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hostWhy, compileGuest, renameLineRe } = require('../../lib/baude-guest.cjs');
const { LOADER_NAME, fixtureArgs } = require('../../lib/baude-fixtures.cjs');
const { blobulateBaude, readTrailer } = require('../../../libexec/baude-blobulate.cjs');

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts', 'build-blink.sh');

function why() {
  const host = hostWhy();
  if (host) return host;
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

// Builds the fixture `name` (test/lib/baude-fixtures.cjs) to `out`, linked as upstream's claude is (see the top) for the
// musl ones; or takes it from $BAUDE_GUESTS.
function link(name, out) {
  const loader = path.join(built().out, 'musl', 'lib', LOADER_NAME);
  compileGuest(fixtureArgs(name, out, loader), { name });
}

// An ELF64 little-endian file's PT_INTERP ({ phdr, offset, vaddr, filesz, memsz, name }) and PT_LOADs.
function elf(buf) {
  const phoff = Number(buf.readBigUInt64LE(0x20));
  const phnum = buf.readUInt16LE(0x38);
  let interp = null;
  const loads = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * 56;
    const h = { phdr: o, type: buf.readUInt32LE(o), offset: Number(buf.readBigUInt64LE(o + 8)),
      vaddr: Number(buf.readBigUInt64LE(o + 16)), filesz: Number(buf.readBigUInt64LE(o + 32)),
      memsz: Number(buf.readBigUInt64LE(o + 40)) };
    if (h.type === 1) loads.push(h);
    if (h.type === 3 && !interp) {
      interp = { ...h, name: buf.subarray(h.offset, h.offset + h.filesz).toString('latin1').replace(/\0+$/, '') };
    }
  }
  return { interp, loads };
}

// A fresh temp dir per test: the guest fixture (hello unless a test names another), the blobulated baude, the cache
// root (`opts.cache(d)`, if given, else <d>/cache), and `work`, an empty directory every run starts in (the user's
// project, as it were). `fixture`: the guest's name in test/lib/baude-fixtures.cjs. opts.mutate(buf): the linked program's
// bytes, changed.
async function setup(t, fixture = 'hello-musl', opts = {}) {
  const c = built();
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-case-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const hello = path.join(d, 'hello-x64');
  link(fixture, hello);
  if (opts.mutate) fs.writeFileSync(hello, opts.mutate(fs.readFileSync(hello)));
  const baude = path.join(d, 'baude');
  const { sha256 } = await blobulateBaude({
    blink: path.join(c.out, 'blink'), loader: path.join(c.out, 'musl', 'lib', LOADER_NAME),
    claude: hello, version: '0.0.0-test', out: baude,
  });
  const cache = opts.cache ? opts.cache(d) : path.join(d, 'cache');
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
test('blink.log goes into the unpack dir, never the directory baude starts in', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'logs-musl');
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
  assert.ok(fs.statSync(path.join(s.dir, 'lib', LOADER_NAME)).isFile());
  // claude is the payload's, but for the PT_INTERP edit: its p_offset and p_filesz, and what is appended.
  const orig = fs.readFileSync(s.hello);
  const got = fs.readFileSync(path.join(s.dir, 'claude'));
  const { phdr } = elf(orig).interp;
  const blank = (b) => { const c = Buffer.from(b.subarray(0, orig.length)); c.fill(0, phdr + 8, phdr + 16); c.fill(0, phdr + 32, phdr + 40); return c; };
  assert.deepStrictEqual(blank(got), blank(orig));
  // Arguments after the baude reach claude (hello's one-argument mode is the eventfd2 check).
  const e = s.run(['efd']);
  assert.strictEqual(e.stdout, 'efd ok\n', e.stderr);
  // The cache is private: its parents are created 0700, and nothing but the finished <sha256> dir is left.
  assert.strictEqual(fs.statSync(path.join(s.cache, 'clode')).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(path.join(s.cache, 'clode', 'baude')).mode & 0o777, 0o700);
  assert.deepStrictEqual(fs.readdirSync(path.join(s.cache, 'clode', 'baude')), [s.sha256]);
});

function memoryLog(s) {
  const log = fs.readFileSync(path.join(s.dir, 'blink.log'), 'utf8');
  const lines = log.split('\n').filter((line) => /memory: (direct|page table)/.test(line));
  assert.strictEqual(lines.length, 1, `wanted one memory choice: ${log.slice(0, 2000)}`);
  return lines[0];
}

test('baude: BAUDE_MEMORY=table runs with a page table and says so', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'logs-musl');
  const r = s.run([], { BAUDE_MEMORY: 'table' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'logged\n');
  assert.match(memoryLog(s), /memory: page table \(asked for\)/);
});

test('baude: BAUDE_MEMORY=direct runs with direct memory', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const r = s.run([], { BAUDE_MEMORY: 'direct' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'hello\n');
  const line = memoryLog(s);
  if (/memory: page table \((not possible|host pages are|.*mmap)/.test(line)) return t.skip(line);
  assert.match(line, /memory: direct$/);
});

test('baude: BAUDE_MEMORY=nonsense is refused', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const r = s.run([], { BAUDE_MEMORY: 'nonsense' });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /BAUDE_MEMORY/);
  assert.match(r.stderr, /direct/);
  assert.match(r.stderr, /table/);
});

test('baude: a memory limit too small for direct memory falls back', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.platform !== 'linux') return t.skip('ulimit -v check uses Linux /bin/sh');
  const s = await setup(t);
  const r = spawnSync('/bin/sh', ['-c', 'ulimit -v 20000000; exec "$1"', 'sh', s.baude], {
    encoding: 'utf8', timeout: 60000, cwd: s.work,
    env: { ...process.env, XDG_CACHE_HOME: s.cache, BAUDE_MEMORY: 'direct' },
  });
  assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n');
  assert.match(memoryLog(s), /memory: page table \(.*mmap/);
});

test('baude: the default is direct only on a proven host', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  // Exercise the host default even when the surrounding gate forces a mode.
  const r = s.run([], { BAUDE_MEMORY: undefined, BLINK_LIFT: undefined });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'hello\n');
  const line = memoryLog(s);
  const proven = (process.platform === 'linux' && process.arch === 'x64') ||
    (process.platform === 'netbsd' && process.arch === 'arm64');
  if (proven && !/memory: page table \((not possible|host pages are|.*mmap)/.test(line)) {
    assert.match(line, /memory: direct$/);
  } else {
    assert.match(line, /memory: page table \(/);
  }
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
  const good = fs.readFileSync(s.baude);
  const tr = readTrailer(new Uint8Array(good));
  // One byte inside claude: the trailer still parses, only the hash can tell. At 0, the ELF magic: the hash is
  // checked before claude is read as an ELF file (for its PT_INTERP), so that is a sha256 mismatch too.
  for (const at of [10, 0]) {
    const bytes = Buffer.from(good);
    bytes[tr.payloadOffset + tr.loaderLen + at] ^= 0xff;
    fs.writeFileSync(s.baude, bytes);
    const r = s.run();
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /^baude: sha256 mismatch/, `byte ${at}`);
    assert.strictEqual(r.stdout, '');
  }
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
test('short flags after the baude reach claude unchanged, Blink\'s own letters included', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'argv-musl');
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

// A12. An unpack dir is trusted only while it is whole: the marker written last reads as expected (it names layout 2
// and claude's size after the PT_INTERP edit), the loader has the trailer's size, and claude the edited size. A dir
// missing a part (a cache cleaner, a partial rm), or whose claude is not the edited one, is moved aside under the
// .tmp.<sha256>. prefix clode's prune clears, and unpacked again.
test('an unpack dir that lost a part is moved aside and unpacked again, never trusted', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  assert.strictEqual(s.run().stdout, 'hello\n');
  const tr = readTrailer(new Uint8Array(fs.readFileSync(s.baude)));
  const marker = path.join(s.dir, 'complete');
  const claude = path.join(s.dir, 'claude');
  const edited = fs.statSync(claude).size;
  assert.ok(edited > tr.claudeLen, 'the cached claude is the edited one, longer than the payload\'s');
  const interp = path.join(s.dir, 'lib', LOADER_NAME);
  const text = `BAUDE01 ${s.sha256} ${tr.loaderLen} ${tr.claudeLen} layout 2 claude ${edited} interp ${interp}\n`;
  assert.strictEqual(fs.readFileSync(marker, 'utf8'), text);
  const loader = path.join(s.dir, 'lib', LOADER_NAME);
  const damage = {
    'claude removed': () => fs.rmSync(claude),
    'claude truncated': () => fs.truncateSync(claude, 10),
    'claude truncated to the payload\'s size (the appended interpreter cut off)': () => fs.truncateSync(claude, tr.claudeLen),
    'claude replaced by the payload\'s, unedited (as plan 1 unpacked it)': () => fs.copyFileSync(s.hello, claude),
    'claude one byte longer': () => fs.appendFileSync(claude, 'x'),
    'loader removed': () => fs.rmSync(loader),
    'marker removed': () => fs.rmSync(marker),
    'marker rewritten': () => fs.writeFileSync(marker, 'BAUDE01 x 1 2\n'),
    'marker from plan 1 (no layout)': () => fs.writeFileSync(marker, `BAUDE01 ${s.sha256} ${tr.loaderLen} ${tr.claudeLen}\n`),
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
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), text);
    assert.strictEqual(fs.statSync(claude).size, edited);
    const again = s.run();
    assert.strictEqual(again.stderr, '', `${what}: the new unpack is trusted as it is`);
  }
});

// Plan 1's layout (root/lib/<loader> for the overlay, claude unedited, its marker or none) is never run. With nothing
// running from it, it is moved aside and unpacked again as layout 2 (plan1-layout-reunpacked). While a running baude
// of the same payload may be using it, moving it would take that session's overlay root away, so the run refuses
// instead and leaves it alone. The guest says "paused" and pauses with no argument (the running session), and says
// hello with one. A running baude tells it by the processes' /proc/<pid>/exe trailers. Where /proc/self/exe does not
// open (OpenBSD; NetBSD without procfs) that finds nothing, and rightly (plan 2e W8, not a bug): a plan-1 baude found
// its payload only through /proc/self/exe, so no plan-1 dir can be in use there, and the test, which makes one only by
// rewriting a current session's dir, would test a state that cannot occur.
// Turns s.dir into what plan 1 left: root/lib/<loader>, claude as in the payload, and plan 1's marker (or none).
function makePlan1(s, { marker = true } = {}) {
  const tr = readTrailer(new Uint8Array(fs.readFileSync(s.baude)));
  fs.mkdirSync(path.join(s.dir, 'root', 'lib'), { recursive: true, mode: 0o700 });
  fs.chmodSync(s.dir, 0o700);
  fs.copyFileSync(path.join(built().out, 'musl', 'lib', LOADER_NAME), path.join(s.dir, 'root', 'lib', LOADER_NAME));
  fs.rmSync(path.join(s.dir, 'lib'), { recursive: true, force: true });
  fs.rmSync(path.join(s.dir, 'claude'), { force: true });
  fs.copyFileSync(s.hello, path.join(s.dir, 'claude'));
  fs.rmSync(path.join(s.dir, 'complete'), { force: true });
  if (marker) fs.writeFileSync(path.join(s.dir, 'complete'), `BAUDE01 ${s.sha256} ${tr.loaderLen} ${tr.claudeLen}\n`);
}

test('plan1-layout-reunpacked', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const bdir = path.join(s.cache, 'clode', 'baude');
  for (const marker of [true, false]) {
    fs.mkdirSync(s.dir, { recursive: true, mode: 0o700 });
    makePlan1(s, { marker });
    const r = s.run();
    assert.strictEqual(r.status, 0, `marker ${marker}: exited ${r.status}: ${r.stderr}`);
    assert.strictEqual(r.stdout, 'hello\n');
    assert.match(r.stderr, /the cache dir is from an older baude \(it has root\/\); unpacking it again/);
    assert.ok(!fs.existsSync(path.join(s.dir, 'root')), 'no root/ in the new unpack');
    assert.ok(fs.readFileSync(path.join(s.dir, 'complete'), 'utf8')
      .endsWith(` layout 2 claude ${fs.statSync(path.join(s.dir, 'claude')).size} `
        + `interp ${path.join(s.dir, 'lib', LOADER_NAME)}\n`));
    assert.strictEqual(elf(fs.readFileSync(path.join(s.dir, 'claude'))).interp.name, path.join(s.dir, 'lib', LOADER_NAME));
    // The old tree went aside whole, where clode's prune clears it; nothing of it is left in the unpack dir.
    const aside = fs.readdirSync(bdir).filter((n) => n.startsWith(`.tmp.${s.sha256}.`));
    assert.strictEqual(aside.length, 1);
    assert.ok(fs.existsSync(path.join(bdir, aside[0], 'incomplete', 'root', 'lib', LOADER_NAME)));
    fs.rmSync(path.join(bdir, aside[0]), { recursive: true });
    const again = s.run();
    assert.strictEqual(again.stdout, 'hello\n');
    assert.strictEqual(again.stderr, '', 'the new unpack is trusted as it is');
  }
});

// A running session of s.baude (its guest pause-musl): the guest says "paused" once Blink runs it from
// the dir (told by its stdout, so without /proc), then pauses. paused: { ok, out }; exited: its close.
function startSession(s) {
  const { spawn } = require('node:child_process');
  const session = spawn(s.baude, [], { stdio: ['ignore', 'pipe', 'ignore'], cwd: s.work,
    env: { ...process.env, XDG_CACHE_HOME: s.cache } });
  const exited = new Promise((r) => session.once('close', (code, signal) => r({ code, signal })));
  let out = '';
  const paused = new Promise((res) => {
    const timer = setTimeout(() => res({ ok: false, out }), 20000);
    session.stdout.on('data', (d) => {
      out += d;
      if (out.includes('paused\n')) { clearTimeout(timer); res({ ok: true, out }); }
    });
    session.once('close', () => { clearTimeout(timer); res({ ok: false, out }); });
  });
  return { session, paused, exited };
}

test('a plan-1 unpack dir a running session uses is refused, neither run nor moved aside', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (!HOST_PROC_EXE) {
    return t.skip('/proc/self/exe does not open on this host, so no plan-1 baude (which found itself only there) can '
      + 'run here, and no plan-1 dir can be in use');
  }
  const s = await setup(t, 'pause-musl');
  assert.strictEqual(s.run(['x']).stdout, 'hello\n');
  const { session, paused, exited } = startSession(s);
  const bdir = path.join(s.cache, 'clode', 'baude');
  try {
    // The guest says "paused" once Blink runs it from the unpack dir; only then is the dir made plan 1's.
    const p = await paused;
    assert.ok(p.ok, `the session runs from the unpack dir (its guest said ${JSON.stringify(p.out)})`);
    makePlan1(s);
    const r = s.run(['x']);
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(r.stdout, '', 'not run');
    assert.match(r.stderr, /from an older baude \(it has root\/\) and a running session uses it; end that session and run again/);
    assert.deepStrictEqual(fs.readdirSync(bdir).filter((n) => n.startsWith('.tmp.')), [], 'nothing moved aside');
    assert.ok(fs.existsSync(path.join(s.dir, 'root', 'lib', LOADER_NAME)), 'left as it was');
  } finally { session.kill(); await exited; }
  // Control: with nothing running from it, it is moved aside and unpacked again.
  const c = s.run(['x']);
  assert.strictEqual(c.stdout, 'hello\n');
  assert.match(c.stderr, /from an older baude \(it has root\/\); unpacking it again/);
  assert.ok(!fs.existsSync(path.join(s.dir, 'root')));
});

// The current layout's own move-asides (incomplete: part of the dir removed; elsewhere: the marker names another loader
// path, as when the cache is reached by another name) ask nobody whether a session runs from the dir: a session
// survives its dir being moved aside (its open files and mappings stay), and once the run that moved it has unpacked
// again, the session's paths name that unpack. The session this test pauses re-opens nothing. What this test does not
// cover: while that unpack runs, the final path does not exist (it is renamed into place, never half-built), so a
// session that re-opens or re-execs by path in that window fails (UNVERIFIED; the same on every host since the
// move-asides were added). This is why plan 2e's W8 (no /proc to tell plan-1 sessions by) is not a bug: the only check
// that needs /proc guards a layout no /proc-less host ever ran. MEASURED 2026-12-22 on linux-x64 and OpenBSD 8.0 amd64,
// with 0001-0026 and with 0001-0028 alike: this test passes (report-t2e4c-*.txt, fix round 1).
test('a running session\'s unpack dir set aside by another run (incomplete, or marked elsewhere) leaves it running',
  async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'pause-musl');
  assert.strictEqual(s.run(['x']).stdout, 'hello\n');
  const bdir = path.join(s.cache, 'clode', 'baude');
  const hurts = {
    incomplete: [() => fs.rmSync(path.join(s.dir, 'lib', LOADER_NAME)),
      /the cache dir was incomplete \(part of it was removed\); unpacking it again/],
    elsewhere: [() => {
      const m = path.join(s.dir, 'complete');
      const other = ` interp /elsewhere/lib/${LOADER_NAME}\n`;
      fs.writeFileSync(m, fs.readFileSync(m, 'utf8').replace(/ interp \S+\n$/, other));
    }, /the cache dir's marker does not name this loader path; unpacking it again/],
  };
  for (const [what, [hurt, said]] of Object.entries(hurts)) {
    const { session, paused, exited } = startSession(s);
    try {
      const p = await paused;
      assert.ok(p.ok, `${what}: the session runs from the unpack dir (its guest said ${JSON.stringify(p.out)})`);
      const ino = fs.statSync(s.dir).ino;
      hurt();
      const r = s.run(['x']);
      assert.strictEqual(r.status, 0, `${what}: exited ${r.status}: ${r.stderr}`);
      assert.strictEqual(r.stdout, 'hello\n', what);
      assert.match(r.stderr, said, what);
      assert.notStrictEqual(fs.statSync(s.dir).ino, ino, `${what}: the session's dir was moved aside`);
      assert.strictEqual(fs.readdirSync(bdir).filter((n) => n.startsWith(`.tmp.${s.sha256}.`)).length, 1, what);
      await new Promise((res) => setTimeout(res, 500));
      assert.strictEqual(session.exitCode, null, `${what}: the session runs on`);
      assert.strictEqual(session.signalCode, null, `${what}: the session runs on`);
      const again = s.run(['x']);
      assert.strictEqual(again.stdout, 'hello\n', `${what}: the session's path names a whole unpack again`);
      assert.strictEqual(again.stderr, '', `${what}: nothing to repair`);
    } finally { session.kill(); await exited; }
    for (const n of fs.readdirSync(bdir).filter((x) => x.startsWith('.tmp.'))) {
      fs.rmSync(path.join(bdir, n), { recursive: true });
    }
  }
});

// A7. Durability: each file and directory of an unpack is fsynced before the rename that makes it visible, and the
// parent after it (so a crash cannot leave a <sha256> dir naming files whose data never reached the disk). Observed
// with strace -y (which names each fd's path; aarch64 has no rename(2), so the rename arrives as renameat/renameat2), or
// on NetBSD and OpenBSD with ktrace (traceUnpack); skipped where neither is there.
// The unpack's fsync and rename calls, as strace -y prints them ("fsync(3</path>)", "rename(\"a\", \"b\")"): strace on
// Linux; ktrace -i -t cn on NetBSD and OpenBSD, whose kdump names a path only at its lookup (NAMI), so an fd is named by
// the path its open() looked up (baude.c opens everything it fsyncs by absolute path). null without either.
function traceUnpack(s) {
  const opts = { encoding: 'utf8', timeout: 60000, cwd: s.work, env: { ...process.env, XDG_CACHE_HOME: s.cache } };
  const log = path.join(s.d, 'trace.log');
  if (spawnSync('strace', ['-V']).status === 0) {
    const r = spawnSync('strace', ['-f', '-y', '-qq', '-e', 'trace=fsync,rename,renameat,renameat2', '-o', log, s.baude],
      opts);
    const calls = fs.readFileSync(log, 'utf8').split('\n').map((l) => l.replace(/^\d+\s+/, ''))
      .filter((l) => /^(fsync|rename(at2?)?)\(/.test(l));
    return { r, calls };
  }
  if (!['netbsd', 'openbsd'].includes(process.platform) || !fs.existsSync('/usr/bin/ktrace')) return null;
  const r = spawnSync('ktrace', ['-i', '-t', 'cn', '-f', log, s.baude], opts);
  // OpenBSD's kdump wraps a long NAMI string: a backslash ends the line, and the rest follows after a tab
  const kd = spawnSync('kdump', ['-f', log], { encoding: 'utf8', maxBuffer: 256 << 20 }).stdout.replace(/\\\n\t/g, '');
  // " PID [LID] COMMAND CALL|NAMI|RET text": NetBSD's kdump has a LID column, OpenBSD's not
  const calls = [];
  const fds = new Map();
  const pending = new Map(); // pid -> { call, names }
  for (const l of kd.split('\n')) {
    const m = /^\s*(\d+)\s+(?:\d+\s+)?\S+\s+(CALL|NAMI|RET)\s+(.*)$/.exec(l);
    if (!m) continue;
    const [, pid, kind, text] = m;
    if (kind === 'CALL') {
      const c = /^(\w+)\((.*)\)$/.exec(text);
      pending.set(pid, { call: c ? c[1] : '', args: c ? c[2] : '', names: [] });
      if (c && c[1] === 'fsync') calls.push(`fsync(${Number(c[2])}<${fds.get(`${pid}:${Number(c[2])}`) || '?'}>)`);
    } else if (kind === 'NAMI') {
      const p = pending.get(pid);
      const n = /^"(.*)"$/.exec(text);
      if (p && n) p.names.push(n[1]);
    } else {
      const p = pending.get(pid);
      const ret = /^(\w+)\s+(-?\d+)/.exec(text);
      if (!p || !ret || ret[1] !== p.call) continue;
      if (p.call === 'open' && Number(ret[2]) >= 0) fds.set(`${pid}:${ret[2]}`, p.names[0]);
      if (p.call === 'rename' && p.names.length === 2) calls.push(`rename("${p.names[0]}", "${p.names[1]}")`);
      pending.delete(pid);
    }
  }
  return { r, calls };
}

test('an unpack fsyncs its files and dirs before the rename, and the parent after', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const tr = traceUnpack(s);
  if (!tr) return t.skip('no strace (Linux) or ktrace (NetBSD, OpenBSD) here');
  const { r, calls } = tr;
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'hello\n');
  const at = (re) => { const i = calls.findIndex((l) => re.test(l)); assert.ok(i >= 0, `${re} in\n${calls.join('\n')}`); return i; };
  const bdir = path.join(s.cache, 'clode', 'baude').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tmp = `${bdir}/\\.tmp\\.${s.sha256}\\.\\w+`;
  const rename = at(renameLineRe(tmp, `${bdir}/${s.sha256}`));
  for (const p of ['/lib/ld-musl-x86_64\\.so\\.1', '/claude', '/complete', '/lib', '']) {
    assert.ok(at(new RegExp(`^fsync\\(\\d+<${tmp}${p}>\\)`)) < rename, `fsync of ${p || 'the temp dir'} before the rename`);
  }
  assert.ok(at(new RegExp(`^fsync\\(\\d+<${bdir}>\\)`)) > rename, 'the parent after');
});

// FINDING ITS OWN FILE (plan 2e Task 2; the rule is at the top of baude.c). /proc/self/exe first; where it does not
// open, argv[0]: absolute as is, containing a '/' against the start directory, a bare name searched on PATH as
// execvp searches it. The file found must be this program (its program headers are the running image's), else baude
// refuses with 127; found and this program but with no trailer, it is plain Blink.
//
// Where these run: with /proc/self/exe hidden for real, never by a knob. On a host where it does not open (OpenBSD;
// NetBSD without procfs mounted) the process runs directly; where it does (Linux; NetBSD with procfs) it runs in a
// chroot (needs root and chroot(8)) holding no /proc. Either way the test lays out a tree under a root dir R, and
// `at('/x')` is how the process names R/x (R/x directly, /x in the chroot). test/fixtures/argv0-exec.c, built with
// the host's cc, starts it in a given directory under a given argv[0].
const HOST_PROC_EXE = (() => {
  try { fs.accessSync('/proc/self/exe'); return true; } catch (_) { return false; }
})();
const ENOENT_TEXT = 'No such file or directory';  // strerror(ENOENT): glibc, NetBSD and OpenBSD alike
const ARGV0_EXEC = path.join(__dirname, '../..', 'fixtures', 'argv0-exec.c');

// The shared libraries and interpreter a host program needs (copied into the chroot).
function hostLibs(file) {
  const ldd = spawnSync('ldd', [file], { encoding: 'utf8' });
  assert.strictEqual(ldd.status, 0, ldd.stderr);
  // NetBSD's ldd starts with a "<path>:" line and never names the program's interpreter (/usr/libexec/ld.elf_so):
  // MEASURED 2026-12-21 as root on NetBSD 11.1 amd64 (t2d4), "ENOENT ... copyfile '.../baude:'". Linux's ldd lists it.
  const libs = new Set((ldd.stdout.match(/\/\S+/g) || []).filter((p) => !p.endsWith(':')));
  const { interp } = elf(fs.readFileSync(file));
  if (interp) libs.add(interp.name);
  return libs;
}

// R holds: /bin/baude (setup's), /plain/blink (the same build, no trailer), /guest/hello (hello-static: a guest plain
// Blink can run with no loader), /notes.txt, /work (empty: where runs start unless told), /home, and the cache under
// /cache. Returns null after t.skip when /proc/self/exe cannot be hidden here.
async function noProc(t, s) {
  let chroot = null;
  if (HOST_PROC_EXE) {
    if (process.getuid() !== 0) {
      t.skip('/proc/self/exe opens on this host: needs root, to run in a chroot without /proc');
      return null;
    }
    // chroot(8) lives in an sbin, which a test's PATH may leave out.
    chroot = spawnSync('/bin/sh', ['-c', 'PATH="$PATH:/usr/sbin:/sbin" command -v chroot'], { encoding: 'utf8' }).stdout.trim();
    if (!chroot) {
      t.skip('/proc/self/exe opens on this host, and there is no chroot(8) to run without it');
      return null;
    }
  }
  const root = path.join(s.d, 'root');
  const real = (v) => path.join(root, v);
  const at = (v) => (chroot ? v : real(v));
  for (const dir of ['bin', 'plain', 'guest', 'work', 'home']) fs.mkdirSync(real(dir), { recursive: true });
  const cc = spawnSync('cc', ['-o', real('argv0-exec'), ARGV0_EXEC], { encoding: 'utf8' });
  assert.strictEqual(cc.status, 0, `cc argv0-exec.c: ${cc.stderr}`);
  fs.copyFileSync(s.baude, real('bin/baude'));
  fs.chmodSync(real('bin/baude'), 0o755);
  fs.copyFileSync(path.join(built().out, 'blink'), real('plain/blink'));
  fs.chmodSync(real('plain/blink'), 0o755);
  link('hello-static', real('guest/hello'));
  fs.chmodSync(real('guest/hello'), 0o755);
  fs.writeFileSync(real('notes.txt'), 'not a program\n');
  fs.chmodSync(real('notes.txt'), 0o755);
  if (chroot) {
    for (const lib of new Set([...hostLibs(s.baude), ...hostLibs(real('argv0-exec'))])) {
      fs.mkdirSync(real(path.dirname(lib)), { recursive: true });
      fs.copyFileSync(lib, real(lib));
    }
    assert.ok(!fs.existsSync(real('proc')), 'the chroot has no /proc');
  }
  // argv0-exec CWD ARGV0 FILE ARGS. PATH defaults to a directory that does not exist, so no bare name is found by
  // accident; HOME and XDG_CACHE_HOME name R's.
  const run = (argv0, file, args = [], { cwd = at('/work'), env = {} } = {}) => {
    const argv = [cwd, argv0, file, ...args];
    const [cmd, cmdArgs] = chroot ? [chroot, [root, '/argv0-exec', ...argv]] : [real('argv0-exec'), argv];
    return spawnSync(cmd, cmdArgs, {
      encoding: 'utf8', timeout: 60000,
      env: { PATH: at('/nonexistent'), HOME: at('/home'), XDG_CACHE_HOME: at('/cache'), ...env },
    });
  };
  const unpacked = () => fs.existsSync(real(`cache/clode/baude/${s.sha256}`));
  return { root, real, at, run, unpacked, jail: !!chroot };
}

// The payload ran: hello's stdout, rc 0.
function ranPayload(r, what) {
  assert.strictEqual(r.status, 0, `${what}: exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n', `${what}: ${r.stderr}`);
}

const REFUSE_NONE = 'baude: cannot find this program\'s own file: /proc/self/exe does not open, and neither does argv[0]';
const REFUSE_OTHER = 'baude: refusing: /proc/self/exe does not open, and argv[0] names a file that is not this program';

test('argv0-relative', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const n = await noProc(t, s);
  if (!n) return;
  // ../bin/baude from /work names the baude only against the start directory.
  ranPayload(n.run('../bin/baude', n.at('/bin/baude')), '../bin/baude from /work');
  ranPayload(n.run('./baude', n.at('/bin/baude'), [], { cwd: n.at('/bin') }), './baude from /bin');
  ranPayload(n.run('bin/baude', n.at('/bin/baude'), [], { cwd: n.at('/') }), 'bin/baude from /');
  ranPayload(n.run(n.at('/bin/baude'), n.at('/bin/baude')), 'absolute');
  assert.ok(n.unpacked());
});

test('argv0-path-search', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const n = await noProc(t, s);
  if (!n) return;
  // As execvp: /p1 is empty, /p2's baude is not executable (skipped), /bin's is the one.
  fs.mkdirSync(n.real('p1'));
  fs.mkdirSync(n.real('p2'));
  fs.writeFileSync(n.real('p2/baude'), 'not executable\n', { mode: 0o644 });
  const PATH = [n.at('/nonexistent'), n.at('/p1'), n.at('/p2'), n.at('/bin')].join(':');
  ranPayload(n.run('baude', n.at('/bin/baude'), [], { env: { PATH } }), `baude on PATH=${PATH}`);
  // An empty entry is the start directory (POSIX's legacy zero-length prefix; execvp honors it), and a relative entry
  // is taken against the start directory: both as execvp does, so the file found is the one execvp ran.
  ranPayload(n.run('baude', n.at('/bin/baude'), [], { cwd: n.at('/bin'), env: { PATH: `${n.at('/p1')}::${n.at('/p2')}` } }),
    'empty PATH entry, from /bin');
  ranPayload(n.run('baude', n.at('/bin/baude'), [], { cwd: n.at('/work'), env: { PATH: '../p1:../bin' } }),
    'relative PATH entries, from /work');
});

test('argv0-symlink', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const n = await noProc(t, s);
  if (!n) return;
  fs.mkdirSync(n.real('l'));
  fs.symlinkSync(n.at('/bin/baude'), n.real('l/abs'));
  fs.symlinkSync('../bin/baude', n.real('l/rel'));
  ranPayload(n.run(n.at('/l/abs'), n.at('/l/abs')), 'absolute symlink, by absolute path');
  ranPayload(n.run('./rel', n.at('/l/rel'), [], { cwd: n.at('/l') }), 'relative symlink, by ./rel');
  ranPayload(n.run('rel', n.at('/l/rel'), [], { env: { PATH: n.at('/l') } }), 'relative symlink, on PATH');
});

test('argv0-wrong-file-refuses', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const n = await noProc(t, s);
  if (!n) return;
  const refused = (r, line, what) => {
    assert.strictEqual(r.stderr, `${line}\n`, what);
    assert.strictEqual(r.status, 127, what);
    assert.strictEqual(r.stdout, '', what);
  };
  // argv[0] names another program, an ELF that is not this one, or a file that is no program at all.
  const hello = n.at('/guest/hello');
  refused(n.run(hello, n.at('/bin/baude')), `${REFUSE_OTHER}: ${hello}`, 'another ELF');
  refused(n.run(n.at('/notes.txt'), n.at('/bin/baude')), `${REFUSE_OTHER}: ${n.at('/notes.txt')}`, 'a text file');
  // The first executable `baude` on PATH is what execvp would have run; it is not this program, so no further search.
  fs.mkdirSync(n.real('decoy'));
  fs.copyFileSync(n.real('guest/hello'), n.real('decoy/baude'));
  fs.chmodSync(n.real('decoy/baude'), 0o755);
  refused(n.run('baude', n.at('/bin/baude'), [], { env: { PATH: `${n.at('/decoy')}:${n.at('/bin')}` } }),
    `${REFUSE_OTHER}: ${n.at('/decoy/baude')}`, 'a decoy first on PATH');
  // argv[0] names nothing.
  refused(n.run('no-such-baude', n.at('/bin/baude')), `${REFUSE_NONE}: no-such-baude: ${ENOENT_TEXT}`,
    'a bare name on no PATH dir');
  refused(n.run('../missing/baude', n.at('/bin/baude')), `${REFUSE_NONE}: ../missing/baude: ${ENOENT_TEXT}`,
    'a relative path to nothing');
  refused(n.run('', n.at('/bin/baude')), `${REFUSE_NONE}: : ${ENOENT_TEXT}`, 'an empty argv[0]');
  assert.ok(!n.unpacked(), 'nothing unpacked');
  // Plain Blink is the other side of the rule: found and this program, with no trailer, it runs as plain Blink.
  ranPayload(n.run(n.at('/plain/blink'), n.at('/plain/blink'), [hello]), 'plain Blink by absolute path');
  ranPayload(n.run('./blink', n.at('/plain/blink'), [hello], { cwd: n.at('/plain') }), 'plain Blink by ./blink');
  ranPayload(n.run('blink', n.at('/plain/blink'), [hello], { env: { PATH: n.at('/plain') } }), 'plain Blink on PATH');
  // And plain Blink refuses the same wrong argv[0]s: it cannot tell either.
  refused(n.run(hello, n.at('/plain/blink'), [hello]), `${REFUSE_OTHER}: ${hello}`, 'plain Blink, another ELF');
  refused(n.run('blink', n.at('/plain/blink'), [hello]), `${REFUSE_NONE}: blink: ${ENOENT_TEXT}`,
    'plain Blink, not on PATH');
});

// THE LIMIT (recorded in baude.c's rule): without /proc, a copy of this same Blink build is this program as far as
// baude can tell (its program headers are the running image's; only the file behind them differs, and nothing but
// /proc names that file). So a baude whose argv[0] names a plain Blink of the same build runs as that plain Blink,
// and a plain Blink whose argv[0] names a baude of its build runs that baude's payload. clode never does either (it
// execs baude by its absolute path); this pins what happens if something does.
test('argv0 naming a copy of this same Blink build runs as that copy (the limit without /proc)', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const n = await noProc(t, s);
  if (!n) return;
  ranPayload(n.run(n.at('/plain/blink'), n.at('/bin/baude'), [n.at('/guest/hello')]), 'baude as plain Blink');
  assert.ok(!n.unpacked(), 'the payload was not unpacked');
  ranPayload(n.run(n.at('/bin/baude'), n.at('/plain/blink')), 'plain Blink as the baude');
  assert.ok(n.unpacked());
});

// Where /proc/self/exe opens, it is the answer and argv[0] is never read: a baude run under an argv[0] that names
// plain Blink (resolvable, this program's build, no trailer), or nothing at all, still runs its payload.
test('proc-preferred-when-present', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (!HOST_PROC_EXE) return t.skip('/proc/self/exe does not open on this host');
  const s = await setup(t);
  const env = { ...process.env, XDG_CACHE_HOME: s.cache };
  delete env.BLINK_LOG_FILENAME;
  for (const argv0 of [path.join(built().out, 'blink'), 'no-such-baude', s.hello]) {
    ranPayload(spawnSync(s.baude, [], { argv0, cwd: s.work, env, encoding: 'utf8', timeout: 60000 }), `argv[0] ${argv0}`);
  }
});

// Ordering: a relative argv[0] means the start directory, so it must be resolved before anything can chdir. Blink's
// main calls BaudeArgs first (before SetOverlays, which may chdir into an overlay root), BaudeArgs opens its own file
// (BaudeOpenSelf) before anything else, and baude.c never changes directory. Read from the patch, which is what the
// build applies.
test('argv0 is resolved against the start directory: nothing can chdir before baude opens itself', () => {
  const patch = fs.readFileSync(path.join(REPO, 'blink', 'patches', '0005-baude-payload.patch'), 'utf8');
  const file = (name) => {
    const m = patch.split(/^diff --git /m).find((p) => p.startsWith(`a/blink/${name} `));
    assert.ok(m, `the patch has blink/${name}`);
    return m;
  };
  const mainHunk = file('blink.c').split(/^@@ /m).find((h) => /^\+\s*BaudeArgs\(&argc, &argv\);$/m.test(h));
  assert.ok(mainHunk, 'blink.c calls BaudeArgs(&argc, &argv)');
  const afterMain = mainHunk.slice(mainHunk.indexOf('int main(int argc, char *argv[]) {'));
  const stmts = afterMain.split('\n').slice(1).map((l) => l.slice(1).trim()).filter((l) => l && !l.startsWith('//'));
  assert.strictEqual(stmts[0], 'BaudeArgs(&argc, &argv);', 'BaudeArgs is main\'s first statement');
  const baude = file('baude.c').split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n');
  assert.doesNotMatch(baude.replace(/\/\/.*$/gm, ''), /\bf?chdir\s*\(/, 'baude.c never changes directory');
  const body = baude.slice(baude.indexOf('\nvoid BaudeArgs(int *argc, char ***argv) {'));
  const calls = body.replace(/\/\/.*$/gm, '').split('\n').slice(2).filter((l) => !/^\s*#/.test(l)).join('\n').match(/\b[A-Za-z_]\w*\s*\(/g) || [];
  const first = calls.map((c) => c.replace(/\s*\($/, '')).find((c) => !['sizeof', 'if', 'for', 'while', 'return'].includes(c));
  assert.strictEqual(first, 'BaudeOpenSelf', 'BaudeArgs opens its own file before it calls anything else');
});

// Plan 2a, no overlay. What is left in an unpack dir after a run: the loader, claude, the marker, and perhaps Blink's
// log. Never root/ (plan 1's overlay layer) or anything a guest created.
function unpackTree(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      out.push(e.isDirectory() ? `${r}/` : r);
      if (e.isDirectory()) walk(r);
    }
  };
  walk('');
  return out.filter((n) => n !== 'blink.log').sort();
}
const UNPACK_TREE = ['claude', 'complete', 'lib/', `lib/${LOADER_NAME}`];

test('interp-points-at-cache', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  const r = s.run();
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n');
  const orig = elf(fs.readFileSync(s.hello));
  const got = elf(fs.readFileSync(path.join(s.dir, 'claude')));
  assert.strictEqual(orig.interp.name, `/lib/${LOADER_NAME}`, 'control: linked as upstream is');
  assert.strictEqual(got.interp.name, path.join(s.dir, 'lib', LOADER_NAME));
  assert.strictEqual(got.interp.filesz, got.interp.name.length + 1);
  // p_vaddr (and p_memsz) still name the old string, inside a PT_LOAD: musl's loader reads its own name there (and
  // strcmps it against each NEEDED). MEASURED: moved to a page past the last PT_LOAD, this fixture SIGSEGVs in musl.
  assert.strictEqual(got.interp.vaddr, orig.interp.vaddr);
  assert.strictEqual(got.interp.memsz, orig.interp.memsz);
  assert.ok(got.loads.some((l) => l.vaddr <= got.interp.vaddr && got.interp.vaddr + got.interp.memsz <= l.vaddr + l.filesz),
    'PT_INTERP\'s p_vaddr lies in a PT_LOAD');
});

test('long-cache-path-appends-interp', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'hello-musl', { cache: (d) => path.join(d, 'c'.repeat(60), 'd'.repeat(60)) });
  assert.ok(s.cache.length >= 120, `XDG_CACHE_HOME is ${s.cache.length} characters`);
  const r = s.run();
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n');
  const size = fs.statSync(s.hello).size;
  const { interp } = elf(fs.readFileSync(path.join(s.dir, 'claude')));
  assert.strictEqual(interp.name, path.join(s.dir, 'lib', LOADER_NAME));
  assert.ok(interp.offset >= size, `PT_INTERP at ${interp.offset}, past the payload's ${size} bytes`);
  assert.strictEqual(interp.offset % 8, 0);
  assert.strictEqual(fs.statSync(path.join(s.dir, 'claude')).size, interp.offset + interp.filesz);
});

// The other branch: a name that fits the PT_INTERP segment's p_filesz goes in place, NUL-padded, and the file keeps
// its size. (Upstream's slot is 25 bytes, so this never happens to it; the fixture's is 401.)
test('interp-in-place-when-it-fits', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'hello-musl-longinterp');
  const r = s.run();
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n');
  const before = fs.readFileSync(s.hello);
  const after = fs.readFileSync(path.join(s.dir, 'claude'));
  const was = elf(before).interp;
  const { interp } = elf(after);
  assert.strictEqual(interp.name, path.join(s.dir, 'lib', LOADER_NAME));
  assert.strictEqual(after.length, before.length);
  assert.deepStrictEqual({ ...interp, name: 0 }, { ...was, name: 0 }, 'the header is unchanged');
  assert.ok(after.subarray(interp.offset + interp.name.length, interp.offset + interp.filesz).every((b) => b === 0),
    'NUL-padded to the end of the slot');
});

test('no-layer-dir', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  assert.strictEqual(s.run().stdout, 'hello\n');
  assert.ok(!fs.existsSync(path.join(s.dir, 'root')));
  assert.deepStrictEqual(unpackTree(s.dir), UNPACK_TREE);
});

// A payload claude that is not what the edit needs is refused by name: after the sha256 check (it matches here: these
// bytes are what was blobulated), and with nothing left in the cache.
test('refuses a payload claude it cannot give a PT_INTERP', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const cases = [
    ['static', { fixture: 'hello-static' }, /has no PT_INTERP \(it is not dynamically linked\)/],
    ['not ELF', { mutate: (b) => { b[0] = 0; return b; } }, /is not an ELF file/],
    ['ELFCLASS32', { mutate: (b) => { b[4] = 1; return b; } }, /is not a 64-bit ELF file \(ELFCLASS64\)/],
    ['big-endian', { mutate: (b) => { b[5] = 2; return b; } }, /is not a little-endian ELF file \(ELFDATA2LSB\)/],
  ];
  for (const [what, opts, want] of cases) {
    const s = await setup(t, opts.fixture, opts);
    const r = s.run();
    assert.notStrictEqual(r.status, 0, what);
    assert.strictEqual(r.stdout, '', what);
    assert.match(r.stderr, new RegExp(`^baude: the payload's claude ${want.source}; refusing to run it$`, 'm'), what);
    assert.deepStrictEqual(fs.readdirSync(path.join(s.cache, 'clode', 'baude')), [], `${what}: nothing left`);
  }
});

// The guest for creates-land-on-host: execve(argv[1], &argv[1], envp), else exit 127.
// A guest shell: Alpine's busybox, pinned in blink/PIN (test-busybox lines) and fetched by
// scripts/build/fetch-musl-loader.sh, the script that fetches the musl loader, over a PIN of those lines as musl-loader ones.
// Dynamic, so it is run as `<musl loader> <busybox> sh -c ...`: its own PT_INTERP names /lib/ld-musl-x86_64.so.1,
// which a glibc host has not got. Online (it downloads the 3.7 MB minirootfs).
let busyboxPath = null;
function busybox() {
  if (busyboxPath) return busyboxPath;
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-busybox-'));
  process.on('exit', () => fs.rmSync(d, { recursive: true, force: true }));
  const pin = fs.readFileSync(path.join(REPO, 'blink', 'PIN'), 'utf8').split('\n')
    .filter((l) => /^test-busybox(-file)? /.test(l)).map((l) => l.replace(/^test-busybox/, 'musl-loader'));
  assert.ok(pin.length >= 2, 'blink/PIN has test-busybox and test-busybox-file lines');
  fs.writeFileSync(path.join(d, 'PIN'), `${pin.join('\n')}\n`);
  const out = path.join(d, 'busybox');
  const r = spawnSync('/bin/sh', [path.join(REPO, 'scripts', 'build', 'fetch-musl-loader.sh'), out],
    { encoding: 'utf8', env: { ...process.env, BLINK_PIN: path.join(d, 'PIN'), TMPDIR: d } });
  assert.strictEqual(r.status, 0, `fetching busybox: ${r.stderr}`);
  fs.chmodSync(out, 0o755);
  busyboxPath = out;
  return out;
}

// Plan 1's blocker, its two-command repro: under the overlay, `mkdir -p` of a directory the host already has made a
// copy of it in the overlay root, and the file after it landed there. Now the guest's creates, under /tmp and under
// $HOME, land on the host, and the unpack dir gains nothing.
test('creates-land-on-host', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.env.CLODE_OFFLINE === '1') {
    return t.skip('CLODE_OFFLINE=1: the guest shell (busybox) is downloaded; run with `node test/run.mjs --online`');
  }
  const bb = busybox();
  const s = await setup(t, 'exec-musl');
  const T = path.join(s.d, 'host');
  const home = path.join(s.d, 'home');
  fs.mkdirSync(T);
  fs.mkdirSync(home);
  const loader = path.join(built().out, 'musl', 'lib', LOADER_NAME);
  const r = s.run([loader, bb, 'sh', '-c',
    `mkdir -p ${T}/existing; echo hi > ${T}/existing/f; mkdir -p "$HOME/.claude"; echo hi > "$HOME/.claude.json"`],
  { HOME: home });
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(fs.readFileSync(path.join(T, 'existing', 'f'), 'utf8'), 'hi\n', 'on the host, under /tmp');
  assert.ok(fs.statSync(path.join(home, '.claude')).isDirectory(), 'on the host, under $HOME');
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'), 'hi\n');
  assert.deepStrictEqual(unpackTree(s.dir), UNPACK_TREE, 'nothing new under the unpack dir');
  assert.deepStrictEqual(fs.readdirSync(s.work), []);
});

// Review focus 4. A crash under baude leaves no core file: an aborting claude dumps ~80 MB of upstream's bytes into
// the user's project (measured on NetBSD 11, plan 2b spike), so baude sets RLIMIT_CORE to 0 (soft and hard) before
// the guest runs. The guest reports the limit it sees (getrlimit(RLIMIT_CORE)), then kill(getpid(), SIGSEGV). Run
// from a temp dir (s.work), under `ulimit -c unlimited`, so a core, were one dumped, would land there and nowhere else.
// Files named as a core is on Linux (core, core.<pid>) or NetBSD (<prog>.core), anywhere under dir.
function cores(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (/^core(\.\d+)?$|\.core$/.test(e.name)) out.push(path.join(d, e.name));
    }
  };
  walk(dir);
  return out;
}

test('no core file after a guest crash', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'crash-musl');
  const r = spawnSync('/bin/sh', ['-c', 'ulimit -c unlimited || exit 99; exec "$0"', s.baude], {
    encoding: 'utf8', timeout: 60000, cwd: s.work, env: { ...process.env, XDG_CACHE_HOME: s.cache },
  });
  if (r.status === 99) return t.skip(`cannot raise the core limit here: ${r.stderr}`);
  assert.strictEqual(r.signal, 'SIGSEGV', `the guest crashed: status ${r.status}, ${r.stdout}${r.stderr}`);
  assert.deepStrictEqual(cores(s.work), [], 'no core in the start directory');
  assert.deepStrictEqual(cores(s.cache), [], 'no core in the cache');
  assert.strictEqual(r.stdout, 'core 0\n', 'the guest runs with RLIMIT_CORE 0');
});

// The cache base is realpath'd before <base>/clode/baude/<sha256>/ is built from it, so claude's PT_INTERP names the
// real path, not the symlink XDG_CACHE_HOME went through.
test('cache base is realpath\'d', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t, 'hello-musl', {
    cache: (d) => {
      fs.mkdirSync(path.join(d, 'real-cache'), { mode: 0o700 });
      fs.symlinkSync(path.join(d, 'real-cache'), path.join(d, 'cache-link'));
      return path.join(d, 'cache-link');
    },
  });
  const r = s.run();
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'hello\n');
  const real = path.join(fs.realpathSync(s.d), 'real-cache', 'clode', 'baude', s.sha256);
  assert.strictEqual(elf(fs.readFileSync(path.join(real, 'claude'))).interp.name, path.join(real, 'lib', LOADER_NAME));
});

// The marker records the PT_INTERP path the unpack wrote. One that names another path (the cache was moved, or made
// under another name for it), or that names none (plan 2a's layout-2 marker), is not trusted: the dir is moved aside
// and unpacked again, and the run succeeds.
test('marker with a different interp path is re-unpacked', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const s = await setup(t);
  assert.strictEqual(s.run().stdout, 'hello\n');
  const marker = path.join(s.dir, 'complete');
  const text = fs.readFileSync(marker, 'utf8');
  const interp = path.join(s.dir, 'lib', LOADER_NAME);
  assert.ok(text.endsWith(` interp ${interp}\n`), `the marker records the interp: ${text}`);
  const bdir = path.join(s.cache, 'clode', 'baude');
  const hurts = {
    'interp edited': text.replace(` interp ${interp}\n`, ` interp /elsewhere/lib/${LOADER_NAME}\n`),
    'no interp field (plan 2a)': text.replace(` interp ${interp}\n`, '\n'),
  };
  for (const [what, bad] of Object.entries(hurts)) {
    fs.writeFileSync(marker, bad);
    const r = s.run();
    assert.strictEqual(r.status, 0, `${what}: exited ${r.status}: ${r.stderr}`);
    assert.strictEqual(r.stdout, 'hello\n', what);
    assert.match(r.stderr, /the cache dir's marker does not name this loader path; unpacking it again/, what);
    const aside = fs.readdirSync(bdir).filter((n) => n.startsWith(`.tmp.${s.sha256}.`));
    assert.strictEqual(aside.length, 1, `${what}: moved aside once`);
    fs.rmSync(path.join(bdir, aside[0]), { recursive: true });
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), text, `${what}: unpacked again`);
    assert.strictEqual(elf(fs.readFileSync(path.join(s.dir, 'claude'))).interp.name, interp);
    assert.strictEqual(s.run().stderr, '', `${what}: the new unpack is trusted as it is`);
  }
});
