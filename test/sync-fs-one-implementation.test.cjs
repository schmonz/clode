'use strict';
// Every call in the engine's synchronous fs binding (__tjs_fs_sync, src/mod_fs_sync.c) that libuv covers is libuv's,
// run with no callback, on every platform, with no per-platform branch: the calls node's fs makes (2026-12-08).
//
// HISTORY. This began as the realpath ratchet (test/sync-realpath-one-implementation.test.cjs). txiki-sync-fs.patch's
// realpath was realpath(3) on POSIX and _fullpath on Windows: string arithmetic, no existence check, no link or
// junction resolved, so on Windows (ci 48015686641) fs.realpathSync of a missing path answered a path where node
// throws ENOENT, and a link answered itself. txiki-sync-links.patch made it uv_fs_realpath. Then ci 48034772902
// (Windows suite, node-shim-differential, 298 findings) showed the same class across the rest of the binding: the
// CRT's open refused a directory (EACCES) where libuv opens one and the read fails EISDIR, unlink of a directory link
// failed, rmdir of a file said EINVAL, rename could not replace. txiki-sync-fs-libuv.patch moved open, read, write,
// close, rmdir, unlink, mkdir, access, chmod and rename to libuv, and the ratchet now covers the whole file.
// txiki-sync-copyfile-mkdtemp.patch added copyfile and mkdtemp (uv_fs_copyfile, uv_fs_mkdtemp), which node-shim had
// emulated in JS with the wrong errors (DIFF-COPYFILE, DIFF-MKDTEMP-ERROR); txiki-sync-fd-ops.patch added ftruncate,
// fchmod, fsync and fdatasync on a descriptor, which node-shim lacked, emulated by path or made no-ops (DIFF-FD-PRIMITIVES).
//
// THE RATCHET, on any host: the engine's final src/mod_fs_sync.c is rebuilt from the patches alone (txiki-sync-fs.patch
// creates the file, so every patch that touches it, applied in TXIKI_PATCH_ORDER, gives exactly what the build
// compiles). Every function the binding's table exports, and every helper they call (fss_*, throw_*), with each
// FSS_* macro expanded for each instantiation, must (code only; comments may name what was replaced):
//   - hold no preprocessor branch and name no platform (_WIN32, __APPLE__, _MSC_VER, ...);
//   - call no C library file function (open, read, pread, _lseeki64, unlink, rmdir, mkdir, _mkdir, rename, chmod,
//     access, stat, realpath, _fullpath, readlink, symlink, opendir, ...);
//   - reach libuv (a uv_fs_ call or a helper that makes one), unless NO_LIBUV_EQUIVALENT names why not;
//   - and the op's own libuv call is the one node makes (EXPECT_CALL).
// A function may keep a platform branch only if PLATFORM_BRANCH_ALLOWED lists it with the measured platform fact
// libuv does not cover. Today the list is empty. The mod-fs-sync-msvc fixup in scripts/build-tjs.cjs (MSVC header and
// type gaps, file scope) is outside every function and so outside this ratchet.
//
// The live rows (each call against host node) are test/node-shim-fs*.test.cjs and test/node-shim-differential.test.cjs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('./guard.cjs');

const REPO = path.join(__dirname, '..');
const PATCHES = path.join(REPO, 'spike/quickjs/patches');
const FILE = 'src/mod_fs_sync.c';

// function name -> the measured platform fact that keeps a branch in it. Each entry needs a fact libuv does not
// cover (a CI run or a box that measured it), not a preference.
const PLATFORM_BRANCH_ALLOWED = {};

// function name -> why it does not reach libuv. Only for an op libuv has no call for.
const NO_LIBUV_EQUIVALENT = {
  js_fss_strerror: 'the C library\'s own strerror(3) text is the point (rg prints it); libuv\'s uv_strerror is libuv\'s '
    + 'own table ("too many symbolic links encountered" where the libc says "Too many levels of symbolic links")',
};

// exported op -> the libuv call node makes for it (each must appear in that op's code).
const EXPECT_CALL = {
  js_fss_open: 'uv_fs_open', js_fss_read: 'uv_fs_read', js_fss_write: 'uv_fs_write', js_fss_close: 'uv_fs_close',
  js_fss_stat: 'uv_fs_stat', js_fss_lstat: 'uv_fs_lstat', js_fss_fstat: 'uv_fs_fstat',
  js_fss_realpath: 'uv_fs_realpath', js_fss_readlink: 'uv_fs_readlink', js_fss_readdir: 'uv_fs_scandir',
  js_fss_mkdir: 'uv_fs_mkdir', js_fss_rmdir: 'uv_fs_rmdir', js_fss_unlink: 'uv_fs_unlink', js_fss_rename: 'uv_fs_rename',
  js_fss_access: 'uv_fs_access', js_fss_symlink: 'uv_fs_symlink', js_fss_chmod: 'uv_fs_chmod',
  js_fss_utime: 'uv_fs_utime', js_fss_lutime: 'uv_fs_lutime', js_fss_futime: 'uv_fs_futime',
  js_fss_chown: 'uv_fs_chown', js_fss_lchown: 'uv_fs_lchown', js_fss_fchown: 'uv_fs_fchown',
  js_fss_link: 'uv_fs_link', js_fss_statfs: 'uv_fs_statfs',
  js_fss_copyfile: 'uv_fs_copyfile', js_fss_mkdtemp: 'uv_fs_mkdtemp',
  js_fss_ftruncate: 'uv_fs_ftruncate', js_fss_fchmod: 'uv_fs_fchmod', js_fss_fsync: 'uv_fs_fsync',
  js_fss_fdatasync: 'uv_fs_fdatasync',
  // __tjs_fs_async (txiki-async-fd-ops.patch): the same calls with a callback, on libuv's threadpool
  js_fssa_fsync: 'uv_fs_fsync', js_fssa_fdatasync: 'uv_fs_fdatasync', js_fssa_ftruncate: 'uv_fs_ftruncate',
  js_fssa_fchmod: 'uv_fs_fchmod', js_fssa_futime: 'uv_fs_futime',
};

const PLATFORM = /\b(_WIN32|_WIN64|_MSC_VER|__MINGW32__|__MINGW64__|__CYGWIN__|__APPLE__|__MACH__|__linux__|__unix__|__NetBSD__|__FreeBSD__|__OpenBSD__|__DragonFly__|__HAIKU__|__sun|__COSMOPOLITAN__)\b/;
const PREPROC_BRANCH = /^\s*#\s*(if|ifdef|ifndef|else|elif)\b/m;
const CRT_CALL = /(?<![\w.>])(open|_wopen|_open|read|_read|pread|write|_write|pwrite|close|_close|lseek|_lseek|_lseeki64|unlink|_unlink|_wunlink|rmdir|_rmdir|mkdir|_mkdir|rename|_wrename|chmod|_chmod|fchmod|access|_access|stat|lstat|fstat|_stat64|realpath|_fullpath|readlink|symlink|link|opendir|readdir|closedir|scandir|FindFirstFileA?W?|utime|utimes|futimes|chown|lchown|fchown|statfs|statvfs|truncate|ftruncate|fsync|fdatasync|mkdtemp|mkstemp|copyfile|CreateFileA?W?)\s*\(/;

// TXIKI_PATCH_ORDER, read from scripts/build-tjs.cjs (a script, not a module): the array literal's quoted names.
function patchOrder() {
  const src = fs.readFileSync(path.join(REPO, 'scripts/build-tjs.cjs'), 'utf8');
  const m = src.match(/const TXIKI_PATCH_ORDER = \[([\s\S]*?)\n\];/);
  if (!m) throw new Error('scripts/build-tjs.cjs: TXIKI_PATCH_ORDER not found');
  return [...m[1].matchAll(/^\s*'([^']+\.patch)',/gm)].map((x) => x[1]);
}

// The engine's final mod_fs_sync.c: every patch in the order that touches it, applied with git apply (which needs no
// repository) to an empty directory, that file alone.
function finalSource() {
  const touching = patchOrder().filter((p) => fs.readFileSync(path.join(PATCHES, p), 'utf8').includes(`\n+++ b/${FILE}\n`));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-fs-one-'));
  try {
    // core.autocrlf=false: outside a repo git apply follows the global config, and windows-latest's is true, so the
    // rebuilt file came back CRLF and every function ran to the end of the file (ci 48045650444, windows suite row).
    for (const p of touching) execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', `--include=${FILE}`, path.join(PATCHES, p)], { cwd: dir, stdio: 'pipe' });
    const source = fs.readFileSync(path.join(dir, FILE), 'utf8');
    if (source.includes('\r')) throw new Error(`${FILE} rebuilt with CR line endings: the function split below needs LF`);
    return { source, patches: touching };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// PURE: name -> code of every function in SOURCE: plain `static T name(` definitions (to the first lone '}'), and
// one per FSS_* macro instantiation `MACRO(name, CALL)`, the macro's body with NAME and CALL substituted.
function functions(source) {
  const code = stripComments(source);
  const out = new Map();
  for (const m of code.matchAll(/^static [\w\s*]*?\b(\w+)\s*\([^;{]*\)\s*\{/gm)) {
    const end = code.indexOf('\n}\n', m.index);
    if (end < 0) throw new Error(`${m[1]}: no closing '}' line, so its body cannot be told from the rest of the file`);
    out.set(m[1], code.slice(m.index, end + 2));
  }
  const macros = new Map();
  for (const m of code.matchAll(/^#define (FSS_\w+)\((\w+), (\w+)\)\s*\\\n((?:.*\\\n)*.*\n)/gm)) {
    macros.set(m[1], { params: [m[2], m[3]], body: m[4].replace(/\\\n/g, '\n') });
  }
  for (const m of code.matchAll(/^(FSS_\w+)\((\w+), (.+)\)\s*$/gm)) {
    const mac = macros.get(m[1]);
    if (!mac) continue;
    const [pName, pCall] = mac.params;
    const body = mac.body
      .replace(new RegExp(`##${pName}\\b`, 'g'), m[2])
      .replace(new RegExp(`#${pName}\\b`, 'g'), JSON.stringify(m[2]))
      .replace(new RegExp(`\\b${pCall}\\b`, 'g'), m[3]);
    out.set(`js_fss_${m[2]}`, `/* ${m[1]}(${m[2]}, ${m[3]}) */\n${body}`);
  }
  return out;
}

// PURE: the exported table's C functions.
function exported(source) {
  return [...stripComments(source).matchAll(/JS_CFUNC_DEF\("\w+", \d+, (\w+)\)/g)].map((m) => m[1]);
}

function scan({ source }) {
  const findings = [];
  let examined = 0;
  const fns = functions(source);
  const ex = exported(source);
  examined++;
  if (ex.length === 0) findings.push(`${FILE}: no JS_CFUNC_DEF table found`);
  // the exported functions plus every helper (fss_*, throw_*) any function here calls
  const helpers = [...fns.keys()].filter((n) => /^(fss_|throw_)/.test(n));
  const names = [...new Set([...ex, ...helpers])];
  const reachesUv = (n, seen = new Set()) => {
    const c = fns.get(n);
    if (!c || seen.has(n)) return false;
    seen.add(n);
    if (/\buv_fs_\w+\(/.test(c)) return true;
    return helpers.some((h) => h !== n && new RegExp(`\\b${h}\\(`).test(c) && reachesUv(h, seen));
  };
  for (const n of names) {
    const c = fns.get(n);
    examined++;
    if (!c) { findings.push(`${FILE}: ${n} is exported but no definition (or macro instantiation) was found to scan`); continue; }
    if (!PLATFORM_BRANCH_ALLOWED[n]) {
      if (PREPROC_BRANCH.test(c)) findings.push(`${FILE} ${n}: a preprocessor branch (one implementation everywhere; PLATFORM_BRANCH_ALLOWED takes a measured fact)`);
      const p = c.match(PLATFORM);
      if (p) findings.push(`${FILE} ${n}: names the platform ${p[1]}`);
    }
    const crt = c.match(CRT_CALL);
    if (crt) findings.push(`${FILE} ${n}: calls the C library's ${crt[1]}() where libuv's uv_fs_ call is node's`);
    if (ex.includes(n) && !NO_LIBUV_EQUIVALENT[n] && !reachesUv(n)) findings.push(`${FILE} ${n}: reaches no uv_fs_ call`);
    if (EXPECT_CALL[n]) {
      examined++;
      if (!new RegExp(`\\b${EXPECT_CALL[n]}\\(`).test(c)) findings.push(`${FILE} ${n}: must call ${EXPECT_CALL[n]}, the call node makes`);
    }
  }
  for (const n of Object.keys(EXPECT_CALL)) {
    if (!ex.includes(n)) findings.push(`${FILE}: ${n} is no longer exported; EXPECT_CALL names it (drop the entry deliberately)`);
  }
  for (const n of Object.keys(PLATFORM_BRANCH_ALLOWED)) {
    if (!fns.has(n)) findings.push(`PLATFORM_BRANCH_ALLOWED names ${n}, which no longer exists: drop the entry`);
  }
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'sync-fs-one-implementation',
  // the tables, 37 exported functions and 9 helpers (throw_errno_as, throw_uv, fss_stat_result, fss_uv_done,
  // fss_readdir_dir_order, fss_uv_error, fss_async_cb, fss_async_start, fss_async_new) each scanned, 36 of them with an
  // EXPECT_CALL (2026-12-08: copyfile and mkdtemp joined, txiki-sync-copyfile-mkdtemp.patch, then ftruncate, fchmod,
  // fsync and fdatasync, txiki-sync-fd-ops.patch, then their async twins and futime's, txiki-async-fd-ops.patch); a
  // function dropped from the table lowers this and must be lowered here on purpose
  floor: 1 + 46 + 36,
  read: () => ({ source: finalSource().source }),
  scan,
  // mod_fs_sync.c's CRT calls as txiki-sync-fs.patch and txiki-sync-open-excl.patch left them (abridged), the ones
  // ci 48034772902 caught on Windows, and txiki-sync-fs.patch's realpath, the one ci 48015686641 caught
  control: () => ({ source: `static JSValue throw_errno(JSContext *ctx, const char *op, const char *path) {
    int e = errno;
    return JS_Throw(ctx, JS_NewError(ctx));
}

static JSValue js_fss_open(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    const char *path = JS_ToCString(ctx, argv[0]);
    int oflags = O_RDONLY;
    oflags |= O_CLOEXEC;
#if defined(_WIN32)
    oflags |= O_BINARY;   /* mingw defaults to text mode; force byte-exact I/O */
#ifdef _O_NOINHERIT
    oflags |= _O_NOINHERIT;
#endif
#endif
    int fd = open(path, oflags, 0666);
    JSValue ret = (fd < 0) ? throw_errno(ctx, "open", path) : JS_NewInt32(ctx, fd);
    JS_FreeCString(ctx, path);
    return ret;
}

static JSValue js_fss_read(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    int fd; int64_t len, pos;
    uint8_t *buf = js_malloc(ctx, len ? len : 1);
#if defined(_WIN32)
    ssize_t n;
    if (pos >= 0) {
        __int64 prev = _lseeki64(fd, 0, SEEK_CUR);
        _lseeki64(fd, (__int64)pos, SEEK_SET);
        n = _read(fd, buf, (unsigned)len);
        if (prev >= 0) _lseeki64(fd, prev, SEEK_SET);
    } else {
        n = _read(fd, buf, (unsigned)len);
    }
#else
    ssize_t n = (pos >= 0) ? pread(fd, buf, len, (off_t)pos) : read(fd, buf, len);
#endif
    return JS_NewArrayBufferCopy(ctx, buf, n);
}

static JSValue js_fss_realpath(JSContext *ctx, JSValueConst t, int argc, JSValueConst *argv) {
    const char *path = JS_ToCString(ctx, argv[0]);
    char buf[PATH_MAX];
#if defined(_WIN32)
    char *r = _fullpath(buf, path, sizeof(buf));
#else
    char *r = realpath(path, buf);
#endif
    JSValue ret = r ? JS_NewString(ctx, buf) : throw_errno(ctx, "realpath", path);
    JS_FreeCString(ctx, path);
    return ret;
}

#define FSS_1PATH(NAME, EXPR)                                                            \\
static JSValue js_fss_##NAME(JSContext *ctx, JSValueConst t, int argc, JSValueConst *argv) { \\
    const char *p = JS_ToCString(ctx, argv[0]);                                          \\
    if (!p) return JS_EXCEPTION;                                                         \\
    JSValue ret = ((EXPR) < 0) ? throw_errno(ctx, #NAME, p) : JS_UNDEFINED;              \\
    JS_FreeCString(ctx, p);                                                              \\
    return ret;                                                                          \\
}
FSS_1PATH(rmdir, rmdir(p))
FSS_1PATH(unlink, unlink(p))

#if defined(_WIN32)
static JSValue js_fss_mkdir(JSContext *ctx, JSValueConst t, int argc, JSValueConst *argv) {
    const char *p = JS_ToCString(ctx, argv[0]); int m;
    JSValue ret = (_mkdir(p) < 0) ? throw_errno(ctx, "mkdir", p) : JS_UNDEFINED;
    JS_FreeCString(ctx, p);
    return ret;
}
#endif

static const JSCFunctionListEntry fss_funcs[] = {
    JS_CFUNC_DEF("open", 2, js_fss_open),
    JS_CFUNC_DEF("read", 3, js_fss_read),
    JS_CFUNC_DEF("realpath", 1, js_fss_realpath),
    JS_CFUNC_DEF("mkdir", 2, js_fss_mkdir),
    JS_CFUNC_DEF("rmdir", 1, js_fss_rmdir),
    JS_CFUNC_DEF("unlink", 1, js_fss_unlink),
};
` }),
}));

const test = require('node:test');
const assert = require('node:assert');
test('the rebuild of mod_fs_sync.c starts at txiki-sync-fs.patch, moves the rest to libuv, and ends with copyfile/mkdtemp and the fd calls', () => {
  const { patches } = finalSource();
  assert.strictEqual(patches[0], 'txiki-sync-fs.patch', 'the patch that creates the file comes first');
  assert.ok(patches.includes('txiki-sync-links.patch'), 'txiki-sync-links.patch (realpath, readlink, symlink) touches the file');
  assert.deepStrictEqual(patches.slice(-4), ['txiki-sync-fs-libuv.patch', 'txiki-sync-copyfile-mkdtemp.patch', 'txiki-sync-fd-ops.patch', 'txiki-async-fd-ops.patch'],
    'txiki-sync-fs-libuv.patch moves the rest to libuv; copyfile/mkdtemp, the fd calls, then their async twins are the last to touch it');
});

test('a macro instantiation is scanned with its call substituted, so a CRT call passed as a macro argument is caught', () => {
  const src = `#define FSS_X(NAME, CALL)                       \\
static JSValue js_fss_##NAME(JSContext *ctx) {     \\
    int r = CALL(p);                               \\
    return r;                                      \\
}
FSS_X(unlink, unlink)
static const JSCFunctionListEntry fss_funcs[] = {
    JS_CFUNC_DEF("unlink", 1, js_fss_unlink),
};
`;
  const { findings } = scan({ source: src });
  assert.ok(findings.some((f) => /js_fss_unlink: calls the C library's unlink\(\)/.test(f)), JSON.stringify(findings));
  assert.ok(findings.some((f) => /js_fss_unlink: must call uv_fs_unlink/.test(f)), JSON.stringify(findings));
});
