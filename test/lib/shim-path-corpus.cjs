'use strict';
// THE PATH CORPUS: every member of node:path, posix AND win32, driven over a generated set of inputs, so the shim's
// path (libexec/node-shim/modules/path.cjs, a port of node's lib/path.js) can be judged against host node's on
// EITHER platform's rules from ANY host: host node carries both path.posix and path.win32.
//
// run(path) answers one outcome per call, in a fixed order; calls(path) names them. Plain JS on purpose: the same
// file runs in host node and under the tjs engine through the shim loader (test/shim/node-shim-path.test.cjs does both).
//
// The class this holds: the shim's path disagreeing with node's. Windows CI 48015686641 found the hand-written
// approximation this replaced wrong on a trailing separator (join, normalize), node's drive-like-first-segment guard
// (join('file:///x', '.git')), parse of '', '.', 'a' and '..', and 31 resolve inputs. Each of those is in here.

const { SAMPLES } = require('../shim-differential/table.cjs');

// Segments: the differential table's path strings and suffixes, then the separators, roots and names both
// platforms' rules turn on (drive, drive-relative, UNC, device namespaces, reserved names, dots).
const TABLE_STRS = SAMPLES.pathstr.map((s) => s.v);
const TABLE_EXTS = SAMPLES.ext.map((s) => s.v);
const EXTRA = [
  '/', '\\', 'a/', 'a\\', '/a/b/', 'C:', 'C:\\', 'c:/x', 'C:foo', 'c:', 'C:/', 'C:\\..\\..', 'C:\\a\\b\\',
  '\\\\server\\share\\', '//server/share', '\\\\server\\share', '\\\\server', '//server/', '///a', '\\\\?\\C:\\a',
  '\\\\?\\UNC\\s\\h', '\\\\.\\pipe\\x', '\\\\.\\', 'file:///x', '.hidden', 'a.b.c', '..a', 'a..', '...', 'file.',
  '.a.b', 'a/./b/../c', '/a/b/../../..', 'a\\b/c', 'a:b', 'CON', 'COM1:', 'NUL.txt', 'LPT1:x', 'a b', 'u/\u00fc.e',
  '../..', './', '.\\', 'a//', '/a//b//', 'x/..', '..\\a',
];
const SEGS = [...new Set([...TABLE_STRS, ...EXTRA])];
// The triples run over a smaller set (the cube of SEGS is ~300k calls): one of each shape.
const SEG3 = ['', '.', '..', '/', '\\', 'a', 'a/', 'b\\', '/a/b/', 'C:', 'C:\\', 'c:/x', '\\\\server\\share\\',
  '//server/share', 'file:///x', '.hidden', 'x.tar.gz'];
const SUFFIXES = [...new Set([...TABLE_EXTS, undefined, 'a', '.', 'b', 'c', '.c', 'x.tar.gz', '\\', '/', 'b/'])];
const FORMATS = [
  {}, { base: 'x' }, { name: 'x', ext: 'js' }, { name: 'x', ext: '.js' }, { root: '/', base: 'x' },
  { root: '/', dir: '/', base: 'x' }, { dir: 'a', base: 'x' }, { dir: 'a', name: 'x', ext: '.y' },
  { root: 'C:\\', name: 'x' }, { root: 'C:\\', dir: 'C:\\a', base: 'b' }, { dir: 'C:\\', base: 'b' },
  { root: '\\\\s\\h\\', base: 'f' }, { base: '', name: '', ext: '' }, { ext: '.' }, { name: '.', ext: '.' },
  { dir: '/a', root: '/b', base: 'c' }, { root: '/', dir: '', base: '' },
];
// Non-strings, each where node checks: the outcome is node's error, word for word.
const BAD = [undefined, null, 1, {}, ['a'], true];

function calls() {
  const out = [];
  const one = ['normalize', 'isAbsolute', 'dirname', 'basename', 'extname', 'parse', 'toNamespacedPath', 'resolve', 'join'];
  for (const flavour of ['posix', 'win32']) {
    for (const f of one) for (const s of SEGS) out.push([flavour, f, [s]]);
    for (const s of SEGS) for (const x of SUFFIXES) out.push([flavour, 'basename', [s, x]]);
    for (const f of ['join', 'resolve', 'relative']) for (const a of SEGS) for (const b of SEGS) out.push([flavour, f, [a, b]]);
    for (const f of ['join', 'resolve']) for (const a of SEG3) for (const b of SEG3) for (const c of SEG3) out.push([flavour, f, [a, b, c]]);
    out.push([flavour, 'join', []], [flavour, 'resolve', []]);
    for (const o of FORMATS) out.push([flavour, 'format', [o]]);
    for (const s of SEGS) out.push([flavour, 'format', [{ dir: s, base: 'f' }]]);
    for (const v of BAD) {
      for (const f of one) out.push([flavour, f, [v]]);
      out.push([flavour, 'basename', ['a', v]], [flavour, 'join', ['a', v]], [flavour, 'resolve', ['/a', v]],
        [flavour, 'relative', [v, 'a']], [flavour, 'relative', ['a', v]], [flavour, 'format', [v]]);
    }
    out.push([flavour, 'sep', null], [flavour, 'delimiter', null]);
  }
  return out;
}

function outcome(path, [flavour, f, args]) {
  const p = path[flavour];
  if (args === null) return ['value', p[f]];
  try {
    const v = p[f](...args);
    return ['ok', v === undefined ? '<undefined>' : v];
  } catch (e) {
    return ['throw', e && e.code, e && e.message];
  }
}

function run(path) {
  const all = calls().map((c) => outcome(path, c));
  // The cross-links and the members, as node lays them out (order included: Object.keys is what a caller sees).
  for (const flavour of ['posix', 'win32']) {
    const p = path[flavour];
    all.push(['shape', flavour, Object.keys(p).join(','), p.posix === path.posix, p.win32 === path.win32,
      p._makeLong === p.toNamespacedPath]);
  }
  return all;
}

module.exports = { calls, run, SEGS, SEG3, SUFFIXES };
