'use strict';
// build-blink-script.test.cjs — the shell logic of scripts/build-blink.sh and scripts/fetch-musl-loader.sh, without
// building Blink: a fake `curl` serves archives made here, BLINK_PIN points at a PIN made here, and (for the signal
// cases) a fake `patch` blocks so there is something to interrupt. The real build is blink-build.test.cjs's.
//   - the musl loader comes from the first PIN source that downloads; a source that 404s is skipped, but a wrong
//     archive sha256, a missing member or a wrong loader sha256 is fatal (a different file, not a missing one);
//   - INT/TERM/HUP during the build exit 128+signum and leave no temp dir.
// The last case is online: the real PIN's fallback source (Alpine's minirootfs) still yields the pinned loader.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const BUILD = path.join(REPO, 'scripts', 'build-blink.sh');
const FETCH = path.join(REPO, 'scripts', 'fetch-musl-loader.sh');
const NO_POSIX = process.platform === 'win32' ? 'POSIX sh scripts; Windows is plan 3' : false;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// A temp dir with: bin/curl (serves $FAKE_CURL_DIR/<basename of the URL>, else exits 22 like curl -f on a 404),
// served/ (what it serves), a loader, and archives of it under two member names.
function scene(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-blink-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const bin = path.join(d, 'bin');
  const served = path.join(d, 'served');
  fs.mkdirSync(bin);
  fs.mkdirSync(served);
  fs.writeFileSync(path.join(bin, 'curl'), [
    '#!/bin/sh',
    'out=; url=',
    'while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2;; -*) shift;; *) url=$1; shift;; esac; done',
    'echo "$url" >>"$FAKE_CURL_DIR/../asked"',
    'f="$FAKE_CURL_DIR/${url##*/}"',
    '[ -f "$f" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }',
    'cp "$f" "$out"', '',
  ].join('\n'), { mode: 0o755 });
  const loader = Buffer.from('a musl loader, as far as this test knows\n');
  const root = path.join(d, 'root');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'ld-musl-x86_64.so.1'), loader);
  const tgz = (name, member) => {
    const r = spawnSync('tar', ['-czf', path.join(served, name), '-C', root, member], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    return sha(fs.readFileSync(path.join(served, name)));
  };
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_CURL_DIR: served, TMPDIR: d };
  const pin = (lines) => {
    const p = path.join(d, 'PIN');
    fs.writeFileSync(p, lines.join('\n') + '\n');
    env.BLINK_PIN = p;
  };
  const asked = () => {
    try { return fs.readFileSync(path.join(d, 'asked'), 'utf8').trim().split('\n'); } catch { return []; }
  };
  const leftovers = () => fs.readdirSync(d).filter((n) => /^(build-blink|fetch-musl)\./.test(n));
  return { d, bin, served, loader, tgz, env, pin, asked, leftovers };
}

function fetchLoader(s) {
  const dest = path.join(s.d, 'got-loader');
  const r = spawnSync('/bin/sh', [FETCH, dest], { encoding: 'utf8', env: s.env });
  return { ...r, dest };
}

test('the musl loader comes from the next source when the first one is gone', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const b = s.tgz('b.tar.gz', './lib/ld-musl-x86_64.so.1');
  s.pin([
    'musl-loader alpine gone 0000 https://example.invalid/a/gone.apk lib/ld-musl-x86_64.so.1',
    `musl-loader alpine fallback ${b} https://example.invalid/b/b.tar.gz ./lib/ld-musl-x86_64.so.1`,
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const r = fetchLoader(s);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(fs.readFileSync(r.dest), s.loader);
  assert.match(r.stderr, /fetch of https:\/\/example\.invalid\/a\/gone\.apk failed; trying the next/);
  assert.deepStrictEqual(s.asked(), ['https://example.invalid/a/gone.apk', 'https://example.invalid/b/b.tar.gz']);
  assert.deepStrictEqual(s.leftovers(), []);
});

test('the first source that downloads is the one used; later ones are not asked', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const a = s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
  s.pin([
    `musl-loader alpine first ${a} https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1`,
    'musl-loader alpine second 0000 https://example.invalid/b/b.tar.gz ./lib/ld-musl-x86_64.so.1',
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const r = fetchLoader(s);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(fs.readFileSync(r.dest), s.loader);
  assert.deepStrictEqual(s.asked(), ['https://example.invalid/a/a.apk']);
});

test('a source that downloads with the wrong sha256 is fatal, not skipped', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const b = s.tgz('b.tar.gz', './lib/ld-musl-x86_64.so.1');
  s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
  s.pin([
    `musl-loader alpine first ${'1'.repeat(64)} https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1`,
    `musl-loader alpine second ${b} https://example.invalid/b/b.tar.gz ./lib/ld-musl-x86_64.so.1`,
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const r = fetchLoader(s);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /first sha256 is [0-9a-f]{64}, pin is 1{64}/);
  assert.deepStrictEqual(s.asked(), ['https://example.invalid/a/a.apk']);
  assert.ok(!fs.existsSync(r.dest));
  assert.deepStrictEqual(s.leftovers(), []);
});

test('a loader whose own sha256 is not the pin is fatal, whichever archive it came in', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const a = s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
  s.pin([
    `musl-loader alpine first ${a} https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1`,
    `musl-loader-file ld-musl-x86_64.so.1 ${'2'.repeat(64)}`,
  ]);
  const r = fetchLoader(s);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /the loader in first has sha256 [0-9a-f]{64}, pin is 2{64}/);
  assert.ok(!fs.existsSync(r.dest));
});

test('an archive without the named member is fatal', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const a = s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
  s.pin([
    `musl-loader alpine first ${a} https://example.invalid/a/a.apk lib/nope.so`,
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const r = fetchLoader(s);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /first has no lib\/nope\.so/);
});

test('when no source downloads, it says so and fails', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  s.pin([
    'musl-loader alpine a 0000 https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1',
    'musl-loader alpine b 0000 https://example.invalid/b/b.tar.gz ./lib/ld-musl-x86_64.so.1',
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const r = fetchLoader(s);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /no musl-loader source in .* could be downloaded/);
  assert.strictEqual(s.asked().length, 2);
});

// build-blink.sh, stopped mid-build. BLINK_SRC is an empty directory, so nothing is fetched; the fake `patch` writes
// a marker and then blocks, which is where the signal lands. The script runs in its own process group (detached), and
// the signal goes to that group only, never to this test's (the fake patch must die too, or the shell waits for it).
for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  test(`build-blink.sh stopped by ${sig} exits ${code} and leaves no temp dir`, { skip: NO_POSIX }, async (t) => {
    const s = scene(t);
    const a = s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
    s.pin([
      'blink 0 0000000000000000000000000000000000000000 2026-12-19',
      `musl-loader alpine first ${a} https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1`,
      `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
    ]);
    const src = path.join(s.d, 'src');
    fs.mkdirSync(src);
    const marker = path.join(s.d, 'patching');
    fs.writeFileSync(path.join(s.bin, 'patch'), `#!/bin/sh\n: >"${marker}"\nexec sleep 60\n`, { mode: 0o755 });
    const child = spawn('/bin/sh', [BUILD, path.join(s.d, 'out')], {
      env: { ...s.env, BLINK_SRC: src }, detached: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (b) => { stderr += b; });
    // 'close', not 'exit': stderr is collected, and 'exit' can fire before it is all read.
    const exited = new Promise((resolve) => child.on('close', (c, sg) => resolve({ c, sg })));
    for (let i = 0; i < 200 && !fs.existsSync(marker); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(marker), `the build never reached a patch: ${stderr}`);
    assert.strictEqual(s.leftovers().length, 1, 'the build has its temp dir while it runs');
    process.kill(-child.pid, sig);
    const { c, sg } = await exited;
    assert.strictEqual(sg, null, `the shell died of ${sg} instead of exiting: ${stderr}`);
    assert.strictEqual(c, code, stderr);
    assert.deepStrictEqual(s.leftovers(), []);
    assert.ok(!fs.existsSync(path.join(s.d, 'out', 'blink')));
  });
}

// GNU make: Blink's Makefile is GNU make's (BSD make stops at its first `ifneq`; measured on NetBSD 11, plan 2b spike).
// `make` is used when `make --version` says GNU Make, else `gmake`; with neither, the script fails before fetching
// anything, by name. The build itself runs on stubs: BLINK_SRC holds a `configure` that does nothing, `patch` takes
// each patch and does nothing, and the chosen make records its argv and makes o//blink/blink.
function makeStub(bin, name, version) {
  fs.writeFileSync(path.join(bin, name), [
    '#!/bin/sh',
    `[ "$1" = --version ] && { echo "${version}"; exit 0; }`,
    `echo "$*" >>"$FAKE_CURL_DIR/../${name}-built"`,
    'mkdir -p o/blink && printf "#!/bin/sh\\n" >o/blink/blink && chmod 755 o/blink/blink', '',
  ].join('\n'), { mode: 0o755 });
}

test('picks gmake when make is not GNU', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const a = s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
  s.pin([
    'blink 0 0000000000000000000000000000000000000000 2026-12-19',
    `musl-loader alpine first ${a} https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1`,
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const src = path.join(s.d, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'configure'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(s.bin, 'patch'), '#!/bin/sh\ncat >/dev/null\n', { mode: 0o755 });
  makeStub(s.bin, 'make', 'BSD make');
  makeStub(s.bin, 'gmake', 'GNU Make 4.4.1');
  const out = path.join(s.d, 'out');
  const r = spawnSync('/bin/sh', [BUILD, out], { encoding: 'utf8', env: { ...s.env, BLINK_SRC: src } });
  assert.strictEqual(r.status, 0, r.stderr);
  const built = (n) => { try { return fs.readFileSync(path.join(s.d, `${n}-built`), 'utf8'); } catch { return ''; } };
  assert.match(built('gmake'), /^-j\d+ o\/\/blink\/blink\n$/, 'gmake built Blink');
  assert.strictEqual(built('make'), '', 'BSD make was not asked to build');
  assert.ok(fs.statSync(path.join(out, 'blink')).isFile());
  assert.deepStrictEqual(s.leftovers(), []);
});

test('fails naming GNU make when none is found', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  // A PATH with no GNU make on it: a BSD `make`, no `gmake`, and only what the script needs before it looks.
  makeStub(s.bin, 'make', 'BSD make');
  for (const tool of ['dirname']) {
    const real = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    fs.symlinkSync(real, path.join(s.bin, tool));
  }
  const r = spawnSync('/bin/sh', [BUILD, path.join(s.d, 'out')], { encoding: 'utf8', env: { ...s.env, PATH: s.bin } });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /^build-blink: GNU make is needed, and neither make nor gmake is GNU Make$/m);
  assert.deepStrictEqual(s.asked(), [], 'it fails before fetching anything');
  assert.deepStrictEqual(s.leftovers(), []);
});

// BLINK_JIT_MEMORY_SIZE (tests only, patch 0014's knob) reaches make as TARGET_ARCH, which Blink's Makefile passes to
// every compile; without it make gets nothing extra; a value that is not a number fails before anything is fetched.
test('BLINK_JIT_MEMORY_SIZE reaches the compiles as a define, and only a number is taken', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const a = s.tgz('a.apk', 'lib/ld-musl-x86_64.so.1');
  s.pin([
    'blink 0 0000000000000000000000000000000000000000 2026-12-19',
    `musl-loader alpine first ${a} https://example.invalid/a/a.apk lib/ld-musl-x86_64.so.1`,
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  const src = path.join(s.d, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'configure'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(s.bin, 'patch'), '#!/bin/sh\ncat >/dev/null\n', { mode: 0o755 });
  makeStub(s.bin, 'make', 'GNU Make 4.3');
  const built = path.join(s.d, 'make-built');
  const build = (size) => spawnSync('/bin/sh', [BUILD, path.join(s.d, 'out')], {
    encoding: 'utf8', env: { ...s.env, BLINK_SRC: src, ...(size === undefined ? {} : { BLINK_JIT_MEMORY_SIZE: size }) },
  });
  let r = build('8126464');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /^build-blink: TEST BUILD: JIT memory 8126464 bytes$/m);
  assert.strictEqual(fs.readFileSync(path.join(s.d, 'out', 'jit-memory-size'), 'utf8'), '8126464\n');
  fs.rmSync(path.join(s.d, 'out'), { recursive: true });
  assert.match(fs.readFileSync(built, 'utf8'),
    /^-j\d+ TARGET_ARCH=-DBLINK_JIT_MEMORY_SIZE=8126464 o\/\/blink\/blink\n$/);
  fs.rmSync(built);
  r = build(undefined);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(built, 'utf8'), /^-j\d+ o\/\/blink\/blink\n$/);
  assert.ok(!/TEST BUILD/.test(r.stderr), 'a normal build says nothing of a test build');
  assert.ok(!fs.existsSync(path.join(s.d, 'out', 'jit-memory-size')), 'and leaves no marker');
  fs.rmSync(built);
  const asked = s.asked().length;
  // Only a positive decimal multiple of 262144 (kJitBlockSize), with no leading zero ("010" would be octal, "0" turns
  // the JIT off, a non-multiple wastes the tail).
  for (const bad of ['8M', '0', '010', '8126465', '262143', '-262144', '00262144',
    // 2^63 and 2^64 are multiples of 262144 that wrap in shell arithmetic (to a negative, to 0): capped by length.
    '9223372036854775808', '18446744073709551616', '1000000000000000000000000000000']) {
    r = build(bad);
    assert.notStrictEqual(r.status, 0, bad);
    assert.match(r.stderr, new RegExp('^build-blink: BLINK_JIT_MEMORY_SIZE must be a positive multiple of 262144 '
      + 'bytes, ' + 'in decimal with no leading zero and at most 12 digits, not ', 'm'), bad);
    assert.strictEqual(s.asked().length, asked, `${bad}: it fails before fetching anything`);
    assert.ok(!fs.existsSync(built), 'make never ran');
  }
  assert.deepStrictEqual(s.leftovers(), []);
});

// Online: the real PIN's later sources, each alone, still give the pinned loader. The first (main/ apk) is the one
// expected to go away; this proves what replaces it works today.
test('the real PIN: every fallback musl-loader source yields the pinned loader', { skip: NO_POSIX }, (t) => {
  if (process.env.CLODE_OFFLINE === '1') return t.skip('CLODE_OFFLINE=1: fetches ~4 MB from Alpine');
  const real = fs.readFileSync(path.join(REPO, 'blink', 'PIN'), 'utf8').split('\n');
  const sources = real.filter((l) => l.startsWith('musl-loader '));
  const file = real.filter((l) => l.startsWith('musl-loader-file '));
  assert.ok(sources.length >= 2, 'the PIN names a fallback source');
  assert.strictEqual(file.length, 1);
  const pinned = file[0].split(/\s+/)[2];
  for (const line of sources.slice(1)) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-musl-fallback-'));
    try {
      fs.writeFileSync(path.join(d, 'PIN'), `${line}\n${file[0]}\n`);
      const dest = path.join(d, 'loader');
      const r = spawnSync('/bin/sh', [FETCH, dest], {
        encoding: 'utf8', env: { ...process.env, BLINK_PIN: path.join(d, 'PIN'), TMPDIR: d },
      });
      assert.strictEqual(r.status, 0, `${line}\n${r.stderr}`);
      assert.strictEqual(sha(fs.readFileSync(dest)), pinned);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  }
});

// A host whose base has no sha256sum and no shasum (OpenBSD, NetBSD): PATH holds only the tools the script needs, the
// fake curl, and ONE stub hasher in that platform's output format (a node script, so the digest is real). MEASURED
// OpenBSD 7.x (plan 2e task 1): `shasum: not found`; base has `sha256`. OpenBSD `sha256 -q F` prints the bare digest,
// `sha256 F` prints `SHA256 (F) = <digest>`; NetBSD has `cksum -a sha256 F` -> `SHA256 (F) = <digest>`.
function restrictedPath(s, name, quiet) {
  const tools = path.join(s.d, 'tools');
  fs.mkdirSync(tools);
  for (const t of ['awk', 'cut', 'mktemp', 'tar', 'gzip', 'rm', 'mkdir', 'cp', 'dirname', 'cat', 'sed', 'tr', 'head', 'grep']) {
    const r = spawnSync('/bin/sh', ['-c', `command -v ${t}`], { encoding: 'utf8' });
    const p = r.stdout.trim();
    if (p.startsWith('/')) fs.symlinkSync(p, path.join(tools, t));
  }
  fs.symlinkSync(path.join(s.bin, 'curl'), path.join(tools, 'curl'));
  const stub = [
    `#!${process.execPath}`,
    "const fs = require('fs'), c = require('crypto');",
    'const a = process.argv.slice(2);',
    quiet
      ? "const q = a.includes('-q'); const f = a.filter((x) => !x.startsWith('-')).pop();"
      : "if (a[0] !== '-a' || a[1] !== 'sha256') { console.error('cksum: bad args'); process.exit(1); } const q = false; const f = a[2];",
    "const h = c.createHash('sha256').update(fs.readFileSync(f)).digest('hex');",
    'console.log(q ? h : `SHA256 (${f}) = ${h}`);', '',
  ].join('\n');
  fs.writeFileSync(path.join(tools, name), stub, { mode: 0o755 });
  return tools;
}

for (const [label, name, quiet] of [['OpenBSD (sha256 -q)', 'sha256', true], ['NetBSD (cksum -a sha256)', 'cksum', false]]) {
  test(`the musl loader hash works with only ${label} on PATH`, { skip: NO_POSIX }, (t) => {
    const s = scene(t);
    const a = s.tgz('a.tar.gz', './lib/ld-musl-x86_64.so.1');
    s.pin([
      `musl-loader alpine a ${a} https://example.invalid/a/a.tar.gz ./lib/ld-musl-x86_64.so.1`,
      `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
    ]);
    s.env.PATH = restrictedPath(s, name, quiet);
    const r = fetchLoader(s);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(fs.readFileSync(r.dest), s.loader);
  });
}

test('the musl loader fetch with no sha256 tool at all says so, rather than comparing an empty digest', { skip: NO_POSIX }, (t) => {
  const s = scene(t);
  const a = s.tgz('a.tar.gz', './lib/ld-musl-x86_64.so.1');
  s.pin([
    `musl-loader alpine a ${a} https://example.invalid/a/a.tar.gz ./lib/ld-musl-x86_64.so.1`,
    `musl-loader-file ld-musl-x86_64.so.1 ${sha(s.loader)}`,
  ]);
  s.env.PATH = restrictedPath(s, 'unrelated', true);
  const r = fetchLoader(s);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /no sha256 tool/);
});
