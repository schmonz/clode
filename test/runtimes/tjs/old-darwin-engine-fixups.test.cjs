'use strict';
// The old-darwin fixups the 2026-12-15 engine bump made necessary (scripts/build-tjs.cjs), RUN on the upstream text
// they rewrite.
//
// WHAT WAS WRONG. darwin-x64 (10.6 SDK), darwin-x86 and darwin-ppc (10.4u SDK) had not compiled on main since the bump
// to txiki.js v26.11.0: its libuv uses O_CLOEXEC (10.7+) and TASK_VM_INFO (10.9+, phys_footprint 10.11+) unguarded, and
// its new mod_tls.c uses static_assert, which the old <assert.h> does not define. No suite compiles against an SDK that
// old, so nothing but those legs could say so.
//
// WHAT THIS FILE HOLDS, on any host:
//   - each fixup applies to the upstream text, applies once, and refuses when that text has moved;
//   - with the modern macros present the preprocessed code is upstream's own, token for token;
//   - without O_CLOEXEC (undefined here, as the old SDKs leave it) both opens still return a CLOSE-ON-EXEC descriptor.
//     Defining O_CLOEXEC as 0 would compile too, and would leak every such descriptor into every child: that is the
//     mistake these rows are here to catch, so they ask the descriptor, not the source text.
// The legs' own compile is the only proof against the real SDKs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../../..');
const buildTjsSrc = fs.readFileSync(path.join(REPO, 'scripts/build-tjs.cjs'), 'utf8');
const CC = ['cc', 'clang', 'gcc'].find((c) => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0);
const ccSkip = CC ? false : 'no C compiler on PATH';
const posixCcSkip = process.platform === 'win32' ? 'FD_CLOEXEC is POSIX' : ccSkip;

// The upstream text each fixup rewrites, from the sources txiki.js v26.11.0 pins. OPEN_CLOEXEC is the whole function;
// the others are ABRIDGED BY HAND around the lines their fixup anchors on: MKSTEMP drops the template check, the
// cloexec_lock and the close path, RSS its comments, MOD_TLS nearly all of the file. So these rows cannot see upstream
// move an anchor: after a bump they stay green, and only a source phase (scripts/build-tjs.cjs --source-only), which
// runs the fixups on the real tree, refuses.
const OPEN_CLOEXEC = `int uv__open_cloexec(const char* path, int flags) {
  int fd;

  fd = open(path, flags | O_CLOEXEC);
  if (fd == -1)
    return UV__ERR(errno);

  return fd;
}
`;
const MKSTEMP = `static int uv__fs_mkstemp(uv_fs_t* req) {
  static uv_once_t once = UV_ONCE_INIT;
  int r;
  char* path;

  path = (char*) req->path;

  uv_once(&once, uv__mkostemp_initonce);
  if (uv__mkostemp != NULL) {
    r = uv__mkostemp(path, O_CLOEXEC);
    goto out;
  }

  r = mkstemp(path);

  if (r >= 0 && uv__cloexec(r, 1) != 0)
    abort();

out:
  if (r < 0)
    path[0] = '\\0';
  return r;
}
`;
const RSS = `int uv_resident_set_memory(size_t* rss) {
  mach_msg_type_number_t count;
  task_vm_info_data_t info;
  kern_return_t err;

  count = TASK_VM_INFO_REV1_COUNT;
  err = task_info(mach_task_self(),
                  TASK_VM_INFO,
                  (task_info_t) &info,
                  &count);
  (void) &err;
  assert(err == KERN_SUCCESS);
  *rss = info.phys_footprint;

  return 0;
}
`;
const MOD_TLS = `#include <assert.h>
#include <mbedtls/x509_crt.h>
#include <string.h>

#define TLS_WRITE_CHUNK (64 * 1024)
#define TLS_WRITE_BUDGET (256 * 1024)
static_assert(TLS_WRITE_BUDGET % TLS_WRITE_CHUNK == 0, "TLS_WRITE_BUDGET must be a multiple of TLS_WRITE_CHUNK");
`;
const CORE_C = 'deps/libuv/src/unix/core.c';
const FS_C = 'deps/libuv/src/unix/fs.c';
const DARWIN_C = 'deps/libuv/src/unix/darwin.c';
const TLS_C = 'src/mod_tls.c';
const DNSINFO_H = 'deps/c-ares/src/lib/thirdparty/apple/dnsinfo.h';
const DNSINFO = `#include <Availability.h>
#include <AvailabilityMacros.h>
void dns_configuration_free(void *config) __OSX_AVAILABLE_STARTING(__MAC_10_4,__IPHONE_2_0);
`;
const UPSTREAM = { [DNSINFO_H]: DNSINFO, [CORE_C]: OPEN_CLOEXEC, [FS_C]: MKSTEMP, [DARWIN_C]: RSS, [TLS_C]: MOD_TLS };

const FIXUPS = {
  fixupCaresAvailabilityOldDarwin: [DNSINFO_H],
  fixupLibuvOpenCloexecOldDarwin: [CORE_C, FS_C],
  fixupLibuvRssOldDarwin: [DARWIN_C],
  fixupTjsStaticAssertOldDarwin: [TLS_C],
};

// The shipped function, cut out at its column-0 closing brace (its C strings hold unbalanced ones) and run.
function loadFixup(name) {
  const start = buildTjsSrc.indexOf(`\nfunction ${name}(dir) {\n`);
  assert.ok(start >= 0, `scripts/build-tjs.cjs defines no ${name}`);
  const body = buildTjsSrc.slice(start, buildTjsSrc.indexOf('\n}\n', start) + 3);
  const said = [];
  // eslint-disable-next-line no-new-func
  const fn = new Function('fs', 'path', 'console', `${body}\nreturn ${name};`)(fs, path, { log: (m) => said.push(m) });
  return { fn, said };
}
function tree(t, files = UPSTREAM) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-darwin-fixups-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
function patched(t, name) {
  const dir = tree(t);
  loadFixup(name).fn(dir);
  return Object.fromEntries(FIXUPS[name].map((rel) => [rel, read(dir, rel)]));
}

for (const [name, files] of Object.entries(FIXUPS)) {
  test(`${name}: applies to the pinned text, once, and is called by the source phase once`, (t) => {
    const dir = tree(t);
    const { fn, said } = loadFixup(name);
    fn(dir);
    const once = files.map((rel) => read(dir, rel));
    files.forEach((rel, i) => assert.notStrictEqual(once[i], UPSTREAM[rel], `${rel} is unchanged`));
    fn(dir);
    assert.deepStrictEqual(files.map((rel) => read(dir, rel)), once, 'a second run must change nothing');
    assert.match(said[0], /: applied$/);
    assert.match(said[1], /: already applied$/);
    assert.strictEqual(buildTjsSrc.split(`\n  ${name}(tjsDir);\n`).length - 1, 1, 'called once in the source phase');
  });

  for (const rel of files) {
    test(`${name}: refuses when ${rel} has moved under the pin`, (t) => {
      const dir = tree(t, { ...UPSTREAM, [rel]: 'int moved;\n' });
      assert.throws(() => loadFixup(name).fn(dir), /anchor not found/);
      for (const other of files) if (other !== rel) assert.strictEqual(read(dir, other), UPSTREAM[other], 'nothing half-applied');
    });
  }
}

// Preprocessed tokens, #include lines dropped (the point is the guards, and the headers are not here).
function tokens(t, text, flags) {
  const f = path.join(tree(t, { 'x.c': text.replace(/^#include.*$/gm, '') }), 'x.c');
  const r = spawnSync(CC, ['-E', '-P', ...flags, f], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.replace(/\s+/g, ' ').trim();
}
const MIN = (v) => ['-U__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__', `-D__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__=${v}`];
const VM_INFO = '-DTASK_VM_INFO_REV1_COUNT=TASK_VM_INFO_REV1_COUNT';

test('where the SDK and floor have the modern API, the code compiled is upstream\'s own', { skip: ccSkip }, (t) => {
  const modern = {
    fixupLibuvOpenCloexecOldDarwin: [['-DO_CLOEXEC=O_CLOEXEC']],
    fixupLibuvRssOldDarwin: [[VM_INFO, ...MIN(110000)], [VM_INFO, ...MIN(101100)]],
    fixupTjsStaticAssertOldDarwin: [['-D__APPLE__', '-Dstatic_assert=static_assert'], ['-U__APPLE__']],
  };
  for (const [name, flagSets] of Object.entries(modern)) {
    for (const [rel, text] of Object.entries(patched(t, name))) {
      for (const flags of flagSets) {
        assert.strictEqual(tokens(t, text, flags), tokens(t, UPSTREAM[rel], flags), `${rel} under ${flags.join(' ')}`);
      }
    }
  }
});

test('resident set: an SDK without TASK_VM_INFO, or a floor below 10.11, asks TASK_BASIC_INFO', { skip: ccSkip }, (t) => {
  const text = patched(t, 'fixupLibuvRssOldDarwin')[DARWIN_C];
  for (const flags of [['-UTASK_VM_INFO_REV1_COUNT', ...MIN(1060)], [VM_INFO, ...MIN(1090)], [VM_INFO, ...MIN(101000)]]) {
    const out = tokens(t, text, flags);
    assert.match(out, /task_basic_info_data_t info;.*count = TASK_BASIC_INFO_COUNT;.* TASK_BASIC_INFO, .*\*rss = info\.resident_size;/);
    assert.doesNotMatch(out, /TASK_VM_INFO|task_vm_info|phys_footprint/);
  }
});

// Compile the patched function with O_CLOEXEC taken away and ask the descriptor it returns.
function cloexecOf(t, fn, call) {
  const dir = tree(t, {
    'x.c': `#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#undef O_CLOEXEC
#define UV__ERR(x) (-(x))
#define UV_ONCE_INIT 0
typedef int uv_once_t;
typedef struct { const char* path; } uv_fs_t;
/* argv[2], when given, is the errno the F_SETFD fails with; marked is the descriptor it was asked to mark. */
int fcntl_errno, marked = -1;
int uv__cloexec(int fd, int set) {
  marked = fd;
  if (fcntl_errno) return -fcntl_errno;
  return fcntl(fd, F_SETFD, set ? FD_CLOEXEC : 0) ? -errno : 0;
}
int uv__close(int fd) { return close(fd); }
/* A C library with mkostemp under an SDK without O_CLOEXEC (the 10.6 build on a current macOS): there is no flag to
 * hand it, so calling it is the leak. */
int leaky_mkostemp(char* path, int flags) { (void) flags; return mkstemp(path); }
int (*uv__mkostemp)(char*, int);
void uv__mkostemp_initonce(void) { uv__mkostemp = leaky_mkostemp; }
void uv_once(uv_once_t* o, void (*cb)(void)) { (void) o; cb(); }
${fn}
int main(int argc, char** argv) {
  int fd;
  if (argc > 2) fcntl_errno = atoi(argv[2]);
  fd = ${call};
  if (fcntl_errno) { printf("returned %d, descriptor %s", fd, fcntl(marked, F_GETFD) == -1 ? "closed" : "LEFT OPEN"); return 0; }
  if (fd < 0) { printf("open failed %d", fd); return 0; }
  printf("%s", fcntl(fd, F_GETFD) & FD_CLOEXEC ? "cloexec" : "INHERITED");
  return 0;
}
`,
  });
  const exe = path.join(dir, 'x');
  const cc = spawnSync(CC, ['-o', exe, path.join(dir, 'x.c')], { encoding: 'utf8' });
  assert.strictEqual(cc.status, 0, cc.stderr);
  return (...args) => spawnSync(exe, args.map(String), { encoding: 'utf8' }).stdout;
}

test('without O_CLOEXEC, uv__open_cloexec still returns a close-on-exec descriptor', { skip: posixCcSkip }, (t) => {
  const run = cloexecOf(t, patched(t, 'fixupLibuvOpenCloexecOldDarwin')[CORE_C], 'uv__open_cloexec(argv[1], O_RDONLY)');
  assert.strictEqual(run(__filename), 'cloexec');
  assert.strictEqual(run(path.join(__dirname, 'no-such-file')), `open failed -${os.constants.errno.ENOENT}`);
  // The mark refused: its errno, never 0 (a caller would take fd 0 for the file), and no descriptor left behind.
  const { EPERM } = os.constants.errno;
  assert.strictEqual(run(__filename, EPERM), `returned -${EPERM}, descriptor closed`);
});

test('without O_CLOEXEC, uv__fs_mkstemp still returns a close-on-exec descriptor', { skip: posixCcSkip }, (t) => {
  const run = cloexecOf(t, `${patched(t, 'fixupLibuvOpenCloexecOldDarwin')[FS_C]}
int temp(char* path) { uv_fs_t req; req.path = path; return uv__fs_mkstemp(&req); }`, 'temp(argv[1])');
  assert.strictEqual(run(path.join(tree(t, {}), 'XXXXXX')), 'cloexec');
});

test('static_assert is kept as a check, not dropped, where <assert.h> has no such macro', { skip: ccSkip }, (t) => {
  const text = patched(t, 'fixupTjsStaticAssertOldDarwin')[TLS_C].replace(/^#include.*$/gm, '');
  const compile = (src) => spawnSync(CC, ['-U__APPLE__', '-D__APPLE__=1', '-Ustatic_assert', '-c',
    '-o', path.join(tree(t, {}), 'x.o'), path.join(tree(t, { 'x.c': src }), 'x.c')], { encoding: 'utf8' });
  const good = compile(text);
  assert.strictEqual(good.status, 0, good.stderr);
  const bad = compile(text.replace('(64 * 1024)', '(60 * 1024)'));
  assert.notStrictEqual(bad.status, 0, 'a budget that is not a multiple must not compile');
  assert.match(bad.stderr, /TLS_WRITE_BUDGET must be a multiple/);
});

test('c-ares dnsinfo compiles on Tiger and keeps SDK availability annotations when supplied', { skip: ccSkip }, (t) => {
  const header = patched(t, 'fixupCaresAvailabilityOldDarwin')[DNSINFO_H];
  const dir = tree(t, { 'dnsinfo.h': header, 'AvailabilityMacros.h': '#define MAC_OS_X_VERSION_MIN_REQUIRED 1040\n' });
  const compile = () => {
    const source = `#include "dnsinfo.h"
void (*check)(void *) = dns_configuration_free;
`;
    return spawnSync(CC, ['-nostdinc', '-I.', '-fsyntax-only', '-Werror=deprecated-declarations', '-x', 'c', '-'],
      { cwd: dir, input: source, encoding: 'utf8' });
  };
  const tiger = compile();
  assert.strictEqual(tiger.status, 0, tiger.stderr);
  // Make the SDK annotation observable even with the same 10.4 deployment target.
  fs.writeFileSync(path.join(dir, 'Availability.h'),
    '#define __OSX_AVAILABLE_STARTING(mac, ios) __attribute__((deprecated))\n');
  const newer = compile();
  assert.notStrictEqual(newer.status, 0);
  assert.match(newer.stderr, /dns_configuration_free.*deprecated/);
});
