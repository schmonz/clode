'use strict';
// node-shim's ASYNC descriptor calls never block the event loop, as node's never do (2026-12-08).
//
// WHY. txiki-sync-fd-ops.patch gave the engine sync fsync/fdatasync/ftruncate/fchmod, and node-shim's async forms
// (FileHandle.sync/datasync/truncate/chmod/utimes, fs.fsync/fdatasync/ftruncate/fchmod/futimes) called them on the main
// thread, so each held the loop for as long as the disk took. 2.1.337 calls FileHandle.sync()/datasync() at ~21 sites,
// and on a loaded box a full suite (eng15, p94) saw `[Bootstrap] fetch failed: AxiosError: timeout of 5000ms exceeded`
// for the first time in ~25 runs. Node runs them on libuv's threadpool; txiki-async-fd-ops.patch gives the engine the
// same calls with a callback (__tjs_fs_async), and fs.cjs's fdAsync is the one way an async form reaches them.
//
// TWO CHECKS.
//   1. THE RATCHET (static, any host): in libexec/node-shim/modules/fs.cjs, no async function and no callback form of
//      a descriptor call may call a blocking descriptor call (FSS.fsync/fdatasync/ftruncate/fchmod/futime, or the
//      fsyncSync/fdatasyncSync/ftruncateSync/fchmodSync/futimesSync that wrap them); and fdAsync, the one sanctioned
//      route (its sync fallback is for an engine without __tjs_fs_async), must try __tjs_fs_async first.
//   2. THE LOOP STAYS LIVE (tjs): a timer already due when each async form starts fires BEFORE the form settles, under
//      node and under tjs + node-shim. libuv runs due timers before it polls for a threadpool completion, so a call
//      that went to the threadpool settles after the timer; one that ran on the main thread settled first. Its control
//      is that very blocking shape, run in the same fixture: an async function calling the engine's sync fsync settles
//      before the timer (and so does every async form here on the eng15 engine and shim, which this replaces).
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('./guard.cjs');
const { skipUnlessTjs, engineSpawn, LOADER } = require('./node-shim-helper.cjs');

const FS_CJS = path.join(__dirname, '..', 'libexec', 'node-shim', 'modules', 'fs.cjs');
const BLOCKING = /\bFSS\.(fsync|fdatasync|ftruncate|fchmod|futime)\s*\(|\b(fsyncSync|fdatasyncSync|ftruncateSync|fchmodSync|futimesSync)\s*\(/;
const CALLBACK_FORMS = ['fsync', 'fdatasync', 'ftruncate', 'fchmod', 'futimes'];

// PURE: the index just past the block that opens at SRC[i] === '{', skipping strings, template text and comments.
function blockEnd(src, i) {
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) return src.length; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return src.length;
}
// PURE: the body of the function whose head ends at SRC[i] (just past `=>` or the parameter list): a block, or an
// arrow's expression to the end of its line.
function bodyAt(src, i) {
  const m = /^\s*/.exec(src.slice(i));
  const j = i + m[0].length;
  if (src[j] === '{') return src.slice(j, blockEnd(src, j));
  const eol = src.indexOf('\n', j);
  return src.slice(j, eol < 0 ? src.length : eol);
}
// PURE: [name, body] of every async function in SRC (async methods, async arrows, async function declarations or
// expressions), and of every callback form of a descriptor call (`fsMod.<name> = ...`).
function regions(src) {
  const out = [];
  const code = src.replace(/\/\/.*$/gm, (c) => ' '.repeat(c.length));
  const lineOf = (i) => code.slice(0, i).split('\n').length;
  // async name(params) {   |   async function name(params) {   |   async (params) =>   |   async x =>
  for (const m of code.matchAll(/\basync\s+(?:function\s*\*?\s*(\w*)\s*\(|(\w+)\s*\(|\(|(\w+)\s*=>)/g)) {
    let i = m.index + m[0].length;
    if (m[3] === undefined) {
      // past the parameter list
      let depth = 1;
      for (; i < code.length && depth; i++) { if (code[i] === '(') depth++; else if (code[i] === ')') depth--; }
      const arrow = /^\s*=>/.exec(code.slice(i));
      if (arrow) i += arrow[0].length;
    }
    out.push([`async ${m[1] || m[2] || '(arrow)'} (line ${lineOf(m.index)})`, bodyAt(code, i)]);
  }
  for (const n of CALLBACK_FORMS) {
    for (const m of code.matchAll(new RegExp(`^fsMod\\.${n}\\s*=\\s*`, 'gm'))) {
      const i = m.index + m[0].length;
      const end = code.indexOf('\n}', i);
      const eol = code.indexOf('\n', i);
      const body = code.slice(i, (end >= 0 && code.slice(i, eol).includes('{') && !code.slice(i, eol).trim().endsWith(';')) ? end + 2 : eol);
      out.push([`fsMod.${n} (line ${lineOf(m.index)})`, body]);
    }
  }
  return out;
}
function scan({ src }) {
  const findings = [];
  let examined = 0;
  for (const [name, body] of regions(src)) {
    examined++;
    const b = BLOCKING.exec(body);
    if (b) findings.push(`fs.cjs ${name}: an async form calls ${b[0].replace(/\s*\($/, '')}(), which blocks the event loop; route it through fdAsync (the engine's __tjs_fs_async, libuv's threadpool), as node does`);
  }
  const fd = /\bfunction fdAsync\s*\([^)]*\)\s*/.exec(src);
  if (!fd) findings.push('fs.cjs: no fdAsync, the one route an async form takes to the threadpool');
  else {
    examined++;
    const body = src.slice(fd.index + fd[0].length, blockEnd(src, fd.index + fd[0].length));
    const first = body.search(/_FSA\b|__tjs_fs_async/);
    const fallback = body.search(/FD_SYNC_FALLBACK|BLOCKING_NEVER/);
    if (first < 0 || (fallback >= 0 && fallback < first)) findings.push('fs.cjs fdAsync: must try the engine\'s __tjs_fs_async before its sync fallback');
  }
  for (const n of CALLBACK_FORMS) if (!new RegExp(`^fsMod\\.${n}\\s*=`, 'm').test(src)) findings.push(`fs.cjs: fsMod.${n} (the callback form) is not defined where this ratchet looks`);
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'node-shim-async-fs-nonblocking',
  // fs.cjs's async functions and its descriptor callback forms, plus fdAsync: 60 on 2026-12-08
  floor: 55,
  read: () => ({ src: fs.readFileSync(FS_CJS, 'utf8') }),
  scan,
  // eng15's shapes, which held the loop: FileHandle.sync on the sync fsync, a callback fsync settling a sync call,
  // and fs.promises' futimes on futimesSync
  control: () => ({ src: `
function fdAsync(op, ...args) { return new Promise((r) => r(FD_SYNC_FALLBACK[op](...args))); }
function makeFileHandle(fd, p) {
  return {
    async sync() { if (_fdOps) FSS.fsync(fd); },
    async truncate(len = 0) {
      if (_fdOps) { FSS.ftruncate(fd, ftruncateLen(len)); return; }
    },
  };
}
fsMod.fsync = function fsync(fd, cb) {
  needCb(cb);
  settleFd(cb, () => fsyncSync(fd));
};
promises.futimes = async (fd, atime, mtime) => futimesSync(fd, atime, mtime);
${Array.from({ length: 100 }, (_, i) => `const f${i} = async () => 1;`).join('\n')}
` }),
}));

test('the ratchet\'s control names each blocking shape', () => {
  const ctl = scan({ src: `
function fdAsync(op) { return _FSA[op](); }
const h = { async sync() { FSS.fsync(fd); }, async chmod(m) { await fdAsync('fchmod', fd, m); } };
fsMod.fchmod = function fchmod(fd, mode, cb) {
  settleFd(cb, () => fchmodSync(fd, mode));
};
const f = async (fd) => futimesSync(fd, 1, 1);
` });
  assert.strictEqual(ctl.findings.filter((f) => /blocks the event loop/.test(f)).length, 3, ctl.findings.join('\n'));
});

// ---- the loop stays live ------------------------------------------------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-async-fd-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const fs = require('node:fs');
fs.writeFileSync('a.txt', 'hello world');
// A timer already due when START begins the call: libuv runs it before it polls for the call's threadpool completion.
function probe(start) {
  return new Promise((resolve) => {
    const order = [];
    const note = (what) => { order.push(what); if (order.length === 2) resolve(order); };
    setTimeout(() => note('timer'), 0);
    const until = Date.now() + 5;
    while (Date.now() < until) { /* the timer falls due */ }
    start((e) => note(e ? 'error ' + e.code : 'settled'));
  });
}
const viaPromise = (f) => (done) => { f().then(() => done(), done); };
(async () => {
  const out = {};
  const fh = await fs.promises.open('a.txt', 'r+');
  const fd = fs.openSync('a.txt', 'r+');
  const rows = {
    'FileHandle.sync': viaPromise(() => fh.sync()),
    'FileHandle.datasync': viaPromise(() => fh.datasync()),
    'FileHandle.truncate': viaPromise(() => fh.truncate(5)),
    'FileHandle.chmod': viaPromise(() => fh.chmod(0o644)),
    'FileHandle.utimes': viaPromise(() => fh.utimes(1000, 1000)),
    'fs.fsync': (done) => fs.fsync(fd, done),
    'fs.fdatasync': (done) => fs.fdatasync(fd, done),
    'fs.ftruncate': (done) => fs.ftruncate(fd, 3, done),
    'fs.fchmod': (done) => fs.fchmod(fd, 0o600, done),
    'fs.futimes': (done) => fs.futimes(fd, 2000, 2000, done),
  };
  for (const [k, start] of Object.entries(rows)) out[k] = await probe(start);
  // THE CONTROL: the shape that held the loop (an async function around the engine's sync fsync) settles first
  const sync = globalThis.__tjs_fs_sync;
  if (sync && typeof sync.fsync === 'function') out.control = await probe(viaPromise(async () => sync.fsync(fd)));
  await fh.close();
  fs.closeSync(fd);
  console.log('@@LIVE@@' + JSON.stringify(out));
})();
`);

function run(cmd, argv) {
  const cwd = fs.mkdtempSync(path.join(root, 'run-'));
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', timeout: 60000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('@@LIVE@@'));
  assert.ok(line, `no answer (status ${r.status}): ${r.stdout}${r.stderr}`);
  return JSON.parse(line.slice(8));
}

test('a timer already due fires before each async descriptor call settles, under node and under tjs (the loop is never held)', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = run(process.execPath, [FX]);
  const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
  const got = run(cmd, argv);
  for (const [k, order] of Object.entries(want)) assert.deepStrictEqual(order, ['timer', 'settled'], `node itself: ${k}`);
  assert.deepStrictEqual(got.control, ['settled', 'timer'], 'the control: a call made on the main thread settles before the due timer, so the probe can tell');
  delete got.control;
  assert.deepStrictEqual(got, want);
});
