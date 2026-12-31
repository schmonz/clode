'use strict';
// The engine's synchronous fs errors, as node reports them (grep-native Task 10c fix round, review I-1).
//
// The engine's sync binding (txiki-sync-fs.patch, throw_errno) names only a dozen errnos and calls every
// other one EUNKNOWN, with the message `EUNKNOWN, write ''`. EPIPE is one of those others: a write into a
// pipe whose reader went away (`rg … | head -1`) threw EUNKNOWN, so nothing in the shim could tell a closed
// reader from a real failure, and the rg command printed a stack trace where native rg ends quietly. The
// errno itself was always there (e.errno, positive). Node reports `{ code: 'EPIPE', errno: -32, syscall:
// 'write', message: 'EPIPE: broken pipe, write' }` (and `open '/x'`, `rename 'a' -> 'b'` for path calls),
// so every engine error the shim hands on is reshaped HERE, once, from the engine's own facts: the name
// from the engine's errno table (engine-constants.cjs, the headers the engine was built against; never a
// table of ours) and the text from libuv's (what `new tjs.Error(-errno)` carries: node's own source).
// test/shim/node-shim-fs-errno.test.cjs judges the shapes against host node.
//
// WINDOWS (measured 2026-12-08, ci 47978115857): the engine's errno there is the CRT's, while node reports
// libuv's own codes (UV_ENOENT is -4058, not -2). The NAME is right everywhere (the engine's table is the
// platform's), so the number and text are looked up by name in libuv's own table (internal/uv-errors.cjs);
// on POSIX that is -errno and the same text, as before. A name libuv has no entry for keeps -errno.
const { uvErrorByName } = require('./uv-errors.cjs');
let names = null;
function errnoName(n) {
  if (!names) {
    names = new Map();
    for (const [k, v] of Object.entries(require('./engine-constants.cjs').errno || {})) if (!names.has(v)) names.set(v, k);
  }
  return names.get(n);
}
function uvText(n, name) {
  try {
    const t = new tjs.Error(-n);
    if (t.code === name) return String(t.message).replace(/^[A-Z0-9_]+: /, '');
  } catch { /* no tjs.Error here */ }
  return null;
}
// The two-path calls node spells `'src' -> 'dest'`.
const TWO_PATHS = new Set(['rename', 'symlink', 'link', 'copyfile']);
const ENGINE_MESSAGE = /^[A-Z0-9_]+, [a-z_]+ '([\s\S]*)'$/;

// THE PATH AN fs ERROR NAMES, as node names it (Windows CI 48034772902: node said
// `ENOENT: ..., open 'D:\proc\self\cgroup'` where the shim echoed '/proc/self/cgroup', and the shim said
// `symlink '\\?\D:\x'` where node said 'D:\x'). Node's rule is two steps, both in node v24.22.3's C++:
//   1. src/node_file.cc hands libuv every path argument through ToNamespacedPath (src/path.cc:282): on win32 the path
//      is RESOLVED against the cwd and, when that gives a drive root `X:\` or a UNC root `\\server\share`,
//      prefixed `\\?\` or `\\?\UNC\`; any other resolved form is kept resolved. path.win32.toNamespacedPath
//      (lib/path.js, ported in modules/path.cjs) is the same function. Off win32 it is a no-op.
//      Two arguments are NOT namespaced there: symlink's target (node_file.cc Symlink, line 1343; lib/fs.js
//      prepares it with internal/fs/utils.js preprocessSymlinkDestination, line 360, which fs.cjs's symlinkAs mirrors) and
//      mkdtemp's template (node_file.cc Mkdtemp, line 3472: prefix + 'XXXXXX', as given).
//   2. src/api/exceptions.cc UVException (line 111) builds the error's path, dest and message through
//      StringFromPath (line 25), which on _WIN32 strips a leading `\\?\UNC\` to `\\` and a leading `\\?\`
//      to nothing. So the error names the RESOLVED path without its long-path prefix.
// On POSIX both steps are the identity: node echoes the caller's path, and so does this.
function stringFromPath(p) {   // src/api/exceptions.cc StringFromPath, its _WIN32 half
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}
// `namespaced`: false for the two arguments node hands libuv as they are (symlink's target, mkdtemp's template).
function errorPath(p, namespaced = true) {
  if (typeof p !== 'string' || !(globalThis.process && process.platform === 'win32')) return p;
  // path.win32 explicitly, never the path module's default (fs.cjs's symlinkAs says why); required here, not at load,
  // since modules/path.cjs requires this file
  return stringFromPath(namespaced ? require('node:path').win32.toNamespacedPath(p) : p);
}

// NODE'S SystemError (lib/internal/errors.js: class SystemError, makeSystemErrorWithCode), as host node 24 builds one
// (measured 2026-12-08 on darwin, fs.rmSync/cpSync/os.getPriority): the message `<prefix>: <syscall> returned <code>
// (<info.message>)`, then ` <path>` and ` => <dest>` when given; an own non-enumerable name 'SystemError' and
// toString `SystemError [<key>]: <message>`; enumerable code (the ERR_ key), a read-only info (the context, in the
// caller's key order, which node's call sites differ in), and errno/syscall/path/dest as accessors onto info. Its
// constructor is NodeError, under SystemError, under Error; the rm validation's errors are one class further down
// (node's HideStackFramesError variant, also named SystemError), so `hidden` picks that.
// Until 2026-12-08 each site hand-built an Error with name 'SystemError' (no info, no accessors, constructor Error):
// Windows CI 48153459462 judged fs.rmSync's and fs.promises.rm's constructor 14 times.
class SystemError extends Error {
  toString() { return `${this.name} [${this.code}]: ${this.message}`; }
}
class NodeError extends SystemError {}
const HiddenNodeError = { SystemError: class extends NodeError {} }.SystemError;
const SYSTEM_ERROR_PREFIX = {
  ERR_FS_EISDIR: 'Path is a directory',
  ERR_FS_CP_EEXIST: 'Target already exists',
  ERR_SYSTEM_ERROR: 'A system error occurred',
};
function systemError(key, ctx, { hidden = false } = {}) {
  let message = `${SYSTEM_ERROR_PREFIX[key]}: ${ctx.syscall} returned ${ctx.code} (${ctx.message})`;
  if (ctx.path !== undefined) message += ` ${ctx.path}`;
  if (ctx.dest !== undefined) message += ` => ${ctx.dest}`;
  const e = new (hidden ? HiddenNodeError : NodeError)(message);
  Object.defineProperty(e, 'code', { value: key, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(e, 'name', { value: 'SystemError', writable: true, enumerable: false, configurable: true });
  Object.defineProperty(e, 'info', { value: ctx, writable: false, enumerable: true, configurable: true });
  for (const k of ['errno', 'syscall', 'path', 'dest']) {
    if (ctx[k] === undefined) continue;
    Object.defineProperty(e, k, { get() { return ctx[k]; }, set(v) { ctx[k] = v; }, enumerable: true, configurable: true });
  }
  return e;
}

// Reshape one engine error in place (and return it). An error the engine did not throw (no positive errno
// and syscall) is returned untouched. `args`: the call's arguments, for the paths node names.
function asNodeError(e, op, args) {
  if (!e || typeof e.errno !== 'number' || e.errno <= 0 || typeof e.syscall !== 'string') return e;
  const n = e.errno;
  const name = errnoName(n) || (e.code !== 'EUNKNOWN' ? e.code : `Unknown system error -${n}`);
  let uv = null;
  try { uv = uvErrorByName(name); } catch { /* an engine with no tjs.Error: the error being reshaped is the news, not this */ }
  const text = (uv && uv.text) || uvText(n, name) || 'unknown error';
  const syscall = e.syscall || op;
  let where = '';
  const a = args || [];
  if (TWO_PATHS.has(syscall) && typeof a[0] === 'string' && typeof a[1] === 'string') {
    e.path = errorPath(a[0], syscall !== 'symlink'); e.dest = errorPath(a[1]);
    where = ` '${e.path}' -> '${e.dest}'`;
  } else {
    const m = ENGINE_MESSAGE.exec(String(e.message || ''));
    if (m && m[1] !== '') { e.path = errorPath(m[1], syscall !== 'mkdtemp'); where = ` '${e.path}'`; }
  }
  e.code = name;
  e.errno = uv ? uv.errno : -n; // uv-fallback: a name libuv's table lacks keeps the engine's -errno
  e.message = `${name}: ${text}, ${syscall}${where}`;
  return e;
}

// The engine's sync binding with every function's errors reshaped (an object inheriting the binding, so
// anything else on it reads through).
function nodeErrorsFss(raw) {
  if (!raw) return raw;
  const out = Object.create(raw);
  for (const op of Object.getOwnPropertyNames(raw)) {
    const fn = raw[op];
    if (typeof fn !== 'function') continue;
    out[op] = function (...a) {
      try { return fn.apply(raw, a); } catch (e) { throw asNodeError(e, op, a); }
    };
  }
  return out;
}

// node's ERR_INVALID_ARG_TYPE, worded as node's determineSpecificType words what it received
// (lib/internal/errors.js; measured against node 24.21.0, 2026-11-21): `Received null`,
// `Received function f`, `Received an instance of DataView`, `Received type string ('x')` (a
// string past 28 characters cut to 25 and '...').
function received(v) {
  if (v === null || v === undefined) return ` Received ${v}`;
  if (typeof v === 'function') return ` Received function ${v.name}`;   // node's own trailing space when anonymous
  if (typeof v === 'object') {
    const name = v.constructor && v.constructor.name;
    return name ? ` Received an instance of ${name}` : ' Received an instance of Object';
  }
  let shown = typeof v === 'string' ? `'${v.length > 28 ? v.slice(0, 25) + '...' : v}'` : String(v);
  if (typeof v === 'bigint') shown += 'n';
  return ` Received type ${typeof v} (${shown})`;
}
function invalidArgType(what, v) {
  return Object.assign(new TypeError(`${what}.${received(v)}`), { code: 'ERR_INVALID_ARG_TYPE' });
}
// node's getValidatedFd (validateInt32(fd, 'fd', 0)).
function validatedFd(fd) {
  // node 24 words an anonymous function here with no trailing space ("Received function"), unlike
  // the buffer validators' "Received function " (both measured under 24.21.0, 2026-11-21)
  if (typeof fd !== 'number') {
    const e = invalidArgType('The "fd" argument must be of type number', fd);
    e.message = e.message.replace(/ $/, '');
    throw e;
  }
  if (!Number.isInteger(fd)) {
    throw Object.assign(new RangeError(`The value of "fd" is out of range. It must be an integer. Received ${fd}`), { code: 'ERR_OUT_OF_RANGE' });
  }
  if (fd < 0 || fd > 2147483647) {
    throw Object.assign(new RangeError(`The value of "fd" is out of range. It must be >= 0 && <= 2147483647. Received ${fd}`), { code: 'ERR_OUT_OF_RANGE' });
  }
  return fd;
}

module.exports = { systemError, SystemError, NodeError, asNodeError, errorPath, nodeErrorsFss, errnoName, received, invalidArgType, validatedFd };
