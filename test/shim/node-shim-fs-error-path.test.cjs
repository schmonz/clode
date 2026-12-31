'use strict';
// THE PATH AN fs ERROR NAMES, judged against node's own rule under win32, on any host.
//
// Windows CI 48034772902's differential found fs error rows that differ ONLY in the error's path (so its message):
// node said `ENOENT: no such file or directory, open 'D:\proc\self\cgroup'` where quaude echoed '/proc/self/cgroup',
// and quaude said `symlink '\\?\D:\x' -> '\\?\D:\y'` where node said 'D:\x' -> 'D:\y'. Node's rule (node v24.22.3):
// src/node_file.cc hands libuv each path through ToNamespacedPath (src/path.cc:282, the C++ twin of lib/path.js
// win32.toNamespacedPath), except symlink's target and mkdtemp's template; src/api/exceptions.cc UVException names
// the error's path and dest through StringFromPath, which on _WIN32 drops a leading `\\?\` (and `\\?\UNC\` to `\\`).
// internal/node-errors.cjs errorPath applies it, at the one place the shim builds fs errors (asNodeError, and fs.cjs's
// retold for the syscalls node names differently).
//
// THE ORACLE here is node's two functions, independently: toNamespacedPath is the shim's port of node's lib/path.js
// (test/shim/node-shim-path.test.cjs holds it to host node over 40,000 calls), loaded as win32 with a Windows cwd so its
// resolve reads a drive as node's does on Windows; StringFromPath is transcribed below from exceptions.cc. A handful
// of rows are also pinned literally, from what node printed on the CI runner.
//
// The guard's control is node-errors.cjs with errorPath reduced to the echo the shim had: the rows CI found go red.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { defineGuard, guardTests } = require('../guard.cjs');
const { hostEngineConstants, hostUvErrors, shimRequire } = require('../lib/fs-shim-sandbox.cjs');

const SHIM = path.join(__dirname, '../..', 'libexec', 'node-shim');
const NODE_ERRORS_SRC = fs.readFileSync(path.join(SHIM, 'internal', 'node-errors.cjs'), 'utf8');
const PATH_SRC = fs.readFileSync(path.join(SHIM, 'modules', 'path.cjs'), 'utf8');
const FS_SRC = fs.readFileSync(path.join(SHIM, 'modules', 'fs.cjs'), 'utf8');
const CWD = 'D:\\a\\work';   // a GitHub Windows runner's shape

// A CommonJS source run in a fresh vm context whose process is `platform` with a Windows-shaped cwd.
function loadIn(sandbox, src, req, filename) {
  const m = { exports: {} };
  vm.runInContext(`(function (module, exports, require) {\n${src}\n})`, sandbox, { filename })(m, m.exports, req);
  return m.exports;
}
function context(platform) {
  const sandbox = { console, Buffer, process: { platform, pid: 4242, env: {}, cwd: () => CWD } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}
// node-errors.cjs (the source given) and the shim's path.cjs, together, as `platform`.
function loadErrors(nodeErrorsSrc, platform) {
  const sandbox = context(platform);
  let pathMod = null;
  const errors = { exports: {} };
  const consts = hostEngineConstants();
  const uv = hostUvErrors();
  const req = (id) => {
    if (/^(node:)?path$/.test(id)) return pathMod;
    if (/engine-constants\.cjs$/.test(id)) return consts;
    if (/uv-errors\.cjs$/.test(id)) return uv;
    if (/node-errors\.cjs$/.test(id)) return errors.exports;
    throw new Error(`unexpected require ${id}`);
  };
  errors.exports = loadIn(sandbox, nodeErrorsSrc, req, 'node-errors.cjs');
  pathMod = loadIn(sandbox, PATH_SRC, req, 'path.cjs');
  return { errors: errors.exports, path: pathMod };
}

// src/api/exceptions.cc StringFromPath, the _WIN32 half (node v24.22.3, line 25).
function stringFromPath(p) {
  if (p.startsWith('\\\\?\\UNC\\')) return '\\\\' + p.slice('\\\\?\\UNC\\'.length);
  if (p.startsWith('\\\\?\\')) return p.slice('\\\\?\\'.length);
  return p;
}

// path shapes: posix-absolute, relative (both separators), drive, drive-relative, UNC, already-long, device
const SHAPES = ['/proc/self/cgroup', '/dev/null', 'a\\b', 'a/b', '..\\x', 'C:\\x\\y', 'D:rel', '\\\\srv\\share\\x',
  '\\\\?\\D:\\x', '\\\\?\\UNC\\srv\\share\\x', '\\\\.\\pipe\\p'];
// single-path syscalls the shim's errors carry, the two-path ones, and the two node does not namespace
const ONE = ['open', 'stat', 'lstat', 'access', 'scandir', 'readlink', 'unlink', 'rmdir', 'mkdir', 'chmod', 'realpath', 'utime', 'opendir'];
const TWO = ['rename', 'link', 'copyfile', 'symlink'];

// node's error, from node's rule: path (and dest) as UVException names them, and the message they make.
function nodeSays(W, syscall, a, b) {
  const ns = (p, yes = true) => stringFromPath(yes ? W.toNamespacedPath(p) : p);
  if (b === undefined) {
    const p = ns(a, syscall !== 'mkdtemp');
    return { path: p, message: `ENOENT: no such file or directory, ${syscall} '${p}'` };
  }
  const p = ns(a, syscall !== 'symlink');
  const d = ns(b);
  return { path: p, dest: d, message: `ENOENT: no such file or directory, ${syscall} '${p}' -> '${d}'` };
}
// The shim's error for the same call: an engine error (its own `ENOENT, op 'p'` shape) through asNodeError.
function shimSays(errors, syscall, a, b) {
  const engine = Object.assign(new Error(`ENOENT, ${syscall} '${a}'`), { code: 'ENOENT', errno: os.constants.errno.ENOENT, syscall });
  const e = errors.asNodeError(engine, syscall, b === undefined ? [a] : [a, b]);
  return b === undefined ? { path: e.path, message: e.message } : { path: e.path, dest: e.dest, message: e.message };
}

function rows() {
  const out = [];
  for (const s of [...ONE, 'mkdtemp']) for (const a of SHAPES) out.push([s, a]);
  for (const s of TWO) for (const a of SHAPES) for (const b of ['/x/y', 'C:\\l', 'rel\\l']) out.push([s, a, b]);
  return out;
}

// PURE: the shim's error path for every row, under win32, against node's rule.
function scan({ nodeErrorsSrc }) {
  const { errors, path: P } = loadErrors(nodeErrorsSrc, 'win32');
  const findings = [];
  const table = rows();
  for (const [s, a, b] of table) {
    const want = nodeSays(P.win32, s, a, b);
    const got = shimSays(errors, s, a, b);
    if (JSON.stringify(got) !== JSON.stringify(want)) findings.push(`${s}(${JSON.stringify(a)}${b === undefined ? '' : `, ${JSON.stringify(b)}`}): shim ${JSON.stringify(got)}, node ${JSON.stringify(want)}`);
  }
  return { findings, examined: table.length, note: `${table.length} fs error rows (syscall x path shape) under win32, cwd ${CWD}` };
}

const ECHO = 'function errorPath(p, namespaced = true) {';
const guard = defineGuard({
  name: 'node-shim-fs-error-path-win32',
  read: () => ({ nodeErrorsSrc: NODE_ERRORS_SRC }),
  scan,
  floor: rows().length,
  // the shim before this rule: every error echoed the caller's path (or the shim's own namespaced one)
  control: () => {
    if (!NODE_ERRORS_SRC.includes(ECHO)) throw new Error('control: errorPath has moved; re-model the echo');
    return { nodeErrorsSrc: NODE_ERRORS_SRC.replace(ECHO, `${ECHO} return p;`) };
  },
});
guardTests(guard);

// The control fails exactly where node's rule and the echo part: every row naming a posix-absolute or relative path
// (CI's `D:\proc\...` rows), a long `\\?\` one (CI's symlink rows), and never a plain drive path (why it hid).
test('the echo fails the posix-absolute, relative and long-path rows, and passes the plain drive path', () => {
  const f = scan(guard.control()).findings;
  for (const shape of ['/proc/self/cgroup', 'a\\b', 'a/b', '\\\\?\\D:\\x', '\\\\?\\UNC\\srv\\share\\x']) {
    assert.ok(f.some((x) => x.startsWith(`open(${JSON.stringify(shape)})`)), `open(${shape}) did not fail the echo`);
  }
  assert.ok(!f.some((x) => x.startsWith('open("C:\\\\x\\\\y")')), 'a plain drive path is the same either way');
  assert.ok(f.some((x) => x.startsWith('symlink("a\\\\b", "/x/y")')), 'symlink dest is namespaced');
});

// What node printed on the runner (cwd on D:), pinned literally so the oracle above is not only self-consistent.
test('win32: the error paths node printed on Windows CI, literally', () => {
  const { errors } = loadErrors(NODE_ERRORS_SRC, 'win32');
  const one = (s, p) => shimSays(errors, s, p);
  assert.deepStrictEqual(one('open', '/proc/self/cgroup'),
    { path: 'D:\\proc\\self\\cgroup', message: "ENOENT: no such file or directory, open 'D:\\proc\\self\\cgroup'" });
  assert.strictEqual(one('access', '/dev/null').path, 'D:\\dev\\null');
  assert.strictEqual(one('scandir', '/proc').path, 'D:\\proc');
  assert.strictEqual(one('stat', 'a\\b').path, 'D:\\a\\work\\a\\b');
  assert.strictEqual(one('stat', '\\\\srv\\share\\x').path, '\\\\srv\\share\\x');
  assert.strictEqual(one('stat', '\\\\.\\pipe\\p').path, '\\\\.\\pipe\\p');
  assert.strictEqual(one('mkdtemp', 'rel\\tmp-XXXXXX').path, 'rel\\tmp-XXXXXX', 'mkdtemp\'s template is not namespaced');
  // fs.symlinkSync('/dev/null', <dir>): symlinkAs hands the engine node's preprocessed (long) target and link
  const sym = shimSays(errors, 'symlink', '\\\\?\\D:\\dev\\null', '\\\\?\\D:\\case\\dir');
  assert.deepStrictEqual([sym.path, sym.dest], ['D:\\dev\\null', 'D:\\case\\dir']);
  // a relative target node leaves as it is (only '/' turned to '\')
  assert.strictEqual(shimSays(errors, 'symlink', '..\\x', 'D:\\case\\e').path, '..\\x');
});

// POSIX: node echoes the caller's path, every shape, and so does the shim.
test('posix: every error path is the caller\'s, unchanged', () => {
  for (const platform of ['darwin', 'linux', 'netbsd']) {
    const { errors } = loadErrors(NODE_ERRORS_SRC, platform);
    for (const [s, a, b] of rows()) {
      const got = shimSays(errors, s, a, b);
      assert.strictEqual(got.path, a, `${platform} ${s}(${a})`);
      if (b !== undefined) assert.strictEqual(got.dest, b, `${platform} ${s}(${a}, ${b})`);
    }
  }
});

// The oracle's toNamespacedPath against host node's, where the answer does not depend on the cwd (a drive or UNC
// root): host node carries path.win32 on every host.
test('the oracle: the shim\'s win32.toNamespacedPath is host node\'s on cwd-free shapes', () => {
  const { path: P } = loadErrors(NODE_ERRORS_SRC, 'win32');
  for (const p of ['C:\\x\\y', 'C:/x/y', '\\\\srv\\share\\x', '\\\\?\\D:\\x', '\\\\?\\UNC\\srv\\share\\x', '\\\\.\\pipe\\p', 'C:\\a\\..\\b']) {
    assert.strictEqual(P.win32.toNamespacedPath(p), path.win32.toNamespacedPath(p), p);
  }
});

// End to end through fs.cjs, loaded as win32 over a stand-in engine that throws ENOENT the engine's way: the
// funnel (accessSync, statSync: asNodeError) and the retold syscalls (readdirSync: scandir) alike.
test('win32: fs.cjs names node\'s path in accessSync, statSync and readdirSync errors', () => {
  const sandbox = context('win32');
  const enoent = (op, p) => Object.assign(new Error(`ENOENT, ${op} '${p}'`), { code: 'ENOENT', errno: os.constants.errno.ENOENT, syscall: op });
  const fss = {};
  for (const op of ['access', 'stat', 'lstat', 'readdir', 'open', 'realpath']) fss[op] = (p) => { throw enoent(op, p); };
  Object.assign(sandbox, {
    module: { exports: {} }, exports: {}, TextDecoder, TextEncoder, queueMicrotask,
    __tjs_fs_sync: fss, navigator: { platform: 'Win32' }, tjs: { env: {} },
  });
  const { path: P } = loadErrors(NODE_ERRORS_SRC, 'win32');
  const base = shimRequire(sandbox, undefined, P);
  const req = (id) => {
    if (/^(node:)?path$/.test(String(id))) return P;
    if (/engine-floor-log\.cjs$/.test(String(id))) return { engineFloorLog: () => {} };
    return base(id);
  };
  sandbox.require = req;
  vm.runInContext(`(function (module, exports, require) {\n${FS_SRC}\n})(module, exports, require);`, sandbox, { filename: 'fs.cjs' });
  const shim = sandbox.module.exports;
  const thrown = (f) => { try { f(); return null; } catch (e) { return e; } };
  for (const [what, call, want] of [
    ['accessSync', () => shim.accessSync('/dev/null'), 'D:\\dev\\null'],
    ['statSync', () => shim.statSync('/run/.containerenv'), 'D:\\run\\.containerenv'],
    ['readdirSync', () => shim.readdirSync('/proc'), 'D:\\proc'],
  ]) {
    const e = thrown(call);
    assert.ok(e && e.code === 'ENOENT', `${what}: ${e && e.message}`);
    assert.strictEqual(e.path, want, what);
    assert.ok(e.message.endsWith(` '${want}'`), `${what}: ${e.message}`);
  }
});

// Recursive mkdir's answer on win32 is node's mkdirp's: the first directory it made, as toNamespacedPath gave it to
// libuv, resolved and `\\?\`-prefixed, for a relative path too (Windows CI 48153459462: node '\\?\<case>\new',
// the shim 'new' or '<case>\new'). Over a stand-in engine whose mkdir makes the directories it is asked for.
const winErr = (code, op, p) => Object.assign(new Error(`${code}, ${op} '${p}'`), { code, errno: os.constants.errno[code], syscall: op });
// The shim's fs, loaded as win32 (cwd D:\\a\\work) over a stand-in engine `fss`.
function win32Shim(fss) {
  const sandbox = context('win32');
  Object.assign(sandbox, {
    module: { exports: {} }, exports: {}, TextDecoder, TextEncoder, queueMicrotask,
    __tjs_fs_sync: fss, navigator: { platform: 'Win32' }, tjs: { env: {} },
  });
  const { path: P } = loadErrors(NODE_ERRORS_SRC, 'win32');
  const base = shimRequire(sandbox, undefined, P);
  sandbox.require = (id) => {
    if (/^(node:)?path$/.test(String(id))) return P;
    if (/engine-floor-log\.cjs$/.test(String(id))) return { engineFloorLog: () => {} };
    return base(id);
  };
  vm.runInContext(`(function (module, exports, require) {\n${FS_SRC}\n})(module, exports, require);`, sandbox, { filename: 'fs.cjs' });
  return sandbox.module.exports;
}

test('win32: a recursive mkdirSync answers the first directory it made, namespaced, as node does', () => {
  const made = new Set(['D:\\', 'D:\\a', 'D:\\a\\work']);
  const shim = win32Shim({
    mkdir: (p) => { if (made.has(p)) throw winErr('EEXIST', 'mkdir', p); made.add(p); },
    stat: (p) => { if (!made.has(p)) throw winErr('ENOENT', 'stat', p); return { mode: 0o40755 }; },
  });
  assert.strictEqual(shim.mkdirSync('new/sub', { recursive: true }), '\\\\?\\D:\\a\\work\\new');
  assert.strictEqual(shim.mkdirSync('D:\\a\\work\\other', { recursive: true }), '\\\\?\\D:\\a\\work\\other');
  assert.strictEqual(shim.mkdirSync('new/sub', { recursive: true }), undefined);
});

// cpSync of a directory without { recursive } names the source as node's C++ was handed it: on win32
// toNamespacedPath(src), resolved, one backslash after, for 's' and 's/' alike (Windows CI 48207851039: node
// '\\?\<case>\s\', the shim 's\').
test('win32: cpSync of a directory without recursive names the source namespaced, as node does', () => {
  const dirs = new Set(['D:\\a\\work\\s', 's', 's/']);
  const st = (p) => { if (!dirs.has(p)) throw winErr('ENOENT', 'stat', p); return { mode: 0o40755, isDirectory: () => true }; };
  const shim = win32Shim({ stat: st, lstat: st });
  for (const src of ['s', 's/']) {
    assert.throws(() => shim.cpSync(src, 'u'), (e) => e.code === 'ERR_FS_EISDIR'
      && e.message === 'Recursive option not enabled, cannot copy a directory: \\\\?\\D:\\a\\work\\s\\', src);
  }
});

// An exclusive create on win32 is the kernel's answer whatever lstat finds: CreateFile CREATE_NEW creates through a
// dangling link, so the shim asks the engine's 'x' open rather than refusing from its own lstat (Windows CI
// 48207851039: node 'opened' a dangling link with 'wx' where the shim said EEXIST).
test('win32: an exclusive create at a link asks the kernel, as node does', () => {
  const opened = [];
  const link = { mode: 0o120777, isSymbolicLink: () => true };
  const shim = win32Shim({
    openFlags: 'rwax+n',
    lstat: (p) => { if (/dangling$/.test(p)) return link; throw winErr('ENOENT', 'lstat', p); },
    stat: (p) => { throw winErr('ENOENT', 'stat', p); },
    open: (p, f) => { opened.push(f); return 7; },
    fstat: () => ({ mode: 0o100666 }),
    close: () => {},
  });
  assert.strictEqual(shim.openSync('dangling', 'wx'), 7);
  assert.deepStrictEqual(opened, ['wx']);
});
