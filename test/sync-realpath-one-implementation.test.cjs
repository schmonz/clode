'use strict';
// __tjs_fs_sync.realpath is libuv's uv_fs_realpath on every platform, with no per-platform branch (2026-12-08).
//
// WHAT WAS WRONG. txiki-sync-fs.patch's realpath was realpath(3) on POSIX and _fullpath on Windows: string arithmetic,
// no existence check, no link or junction resolved. On Windows (ci 48015686641, node-shim-differential and
// node-shim-fs-path-args) fs.realpathSync, fs.realpath and fs.promises.realpath of a missing path, a dangling link and
// a path under a file answered a path where node throws ENOENT, and a link answered itself where node answers its
// target. darwin and Linux could not see it: their branch was the real one.
//
// NOW: txiki-sync-links.patch replaces the function with uv_fs_realpath (synchronously, no callback), the call node's
// fs.realpathSync.native and fs.promises.realpath make, its errors through uv_to_errno and throw_errno like every other
// libuv-backed sync op.
//
// THE RATCHET, on any host: the engine's final src/mod_fs_sync.c is rebuilt from the patches alone (txiki-sync-fs.patch
// creates the file, so every patch that touches it, applied in TXIKI_PATCH_ORDER, gives exactly what the build
// compiles), and the realpath it ends with must call uv_fs_realpath and hold no #if, no _WIN32 and no _fullpath (code
// only; comments may name what it replaced). A per-platform realpath cannot come back without this failing on darwin.
// The live rows (realpathSync and .native of a link, a missing path, a dangling link, each against host node) are in
// test/node-shim-fs.test.cjs and test/node-shim-differential.test.cjs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('./guard.cjs');

const REPO = path.join(__dirname, '..');
const PATCHES = path.join(REPO, 'spike/quickjs/patches');
const FILE = 'src/mod_fs_sync.c';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-realpath-'));
  try {
    for (const p of touching) execFileSync('git', ['apply', `--include=${FILE}`, path.join(PATCHES, p)], { cwd: dir, stdio: 'pipe' });
    return { source: fs.readFileSync(path.join(dir, FILE), 'utf8'), patches: touching };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SIG = 'static JSValue js_fss_realpath(';
// PURE: the realpath function's code (signature to the first lone '}', comments dropped) and what it must be.
function scan({ source }) {
  const findings = [];
  let examined = 0;
  const i = source.indexOf(SIG);
  examined++;
  if (i < 0) return { findings: [`${FILE}: no ${SIG.trim()}`], examined };
  const end = source.indexOf('\n}\n', i);
  const code = source.slice(i, end < 0 ? undefined : end + 2).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const checks = [
    [/\buv_fs_realpath\(/.test(code), 'must call uv_fs_realpath'],
    [/\buv_fs_req_cleanup\(/.test(code), 'must clean up its uv_fs_t'],
    [/\buv_to_errno\(/.test(code), 'must report a libuv error through uv_to_errno, as the other libuv-backed sync ops do'],
    [!/^\s*#\s*(if|ifdef|ifndef|else|elif)\b/m.test(code), 'must have no preprocessor branch'],
    [!/_WIN32|__APPLE__|__linux__|__unix__/.test(code), 'must name no platform'],
    [!/\b_fullpath\(|[^_a-z]realpath\(/.test(code), 'must call neither _fullpath nor realpath(3) directly'],
  ];
  for (const [ok, what] of checks) {
    examined++;
    if (!ok) findings.push(`${FILE} js_fss_realpath (one implementation everywhere) ${what}`);
  }
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'sync-realpath-one-implementation',
  // the function found + six checks
  floor: 7,
  read: () => ({ source: finalSource().source }),
  scan,
  // txiki-sync-fs.patch's own realpath, the one ci 48015686641 caught
  control: () => ({ source: `${SIG}JSContext *ctx, JSValueConst t, int argc, JSValueConst *argv) {
    const char *path = JS_ToCString(ctx, argv[0]);
    if (!path) return JS_EXCEPTION;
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
` }),
}));

const test = require('node:test');
const assert = require('node:assert');
test('the rebuild of mod_fs_sync.c starts at txiki-sync-fs.patch and takes the patch that replaces realpath', () => {
  const { patches } = finalSource();
  assert.strictEqual(patches[0], 'txiki-sync-fs.patch', 'the patch that creates the file comes first');
  assert.ok(patches.includes('txiki-sync-links.patch'), 'txiki-sync-links.patch touches the file');
});
