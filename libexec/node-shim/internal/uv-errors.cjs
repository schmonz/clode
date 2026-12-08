'use strict';
// libuv's error table, from THIS engine's libuv: what node's util.getSystemErrorMap() answers, number -> [name, text].
//
// WHY. An engine error carries the platform's errno (the CRT's on Windows), and node reports libuv's: the same number
// on POSIX (UV_ENOENT is -ENOENT) but libuv's own on Windows (UV_ENOENT is -4058 where the CRT's ENOENT is 2). Every
// sync fs error the shim reshaped on Windows said errno -2 and "unknown error" where node says -4058 and "no such
// file or directory" (ci 47978115857: ~400 rows of node-shim-differential, Bun.file, rg's error text). Looked up by
// NAME, which the engine's errno table gets right everywhere, the number and text are libuv's on every platform.
//
// NO TABLE. txiki's tjs.Error sets .code from uv_err_name and .message from uv_strerror (src/error.c), the map node
// reads, compiled against the headers this engine was built with; the same source util.getSystemErrorName uses.
// libuv's codes run to UV_EOF, -4095, on every platform. Built once, on first use (~20 ms under tjs).
const MOST_NEGATIVE = 4100;
let map = null;
function uvErrorMap() {
  if (map) return map;
  const UvError = globalThis.tjs && globalThis.tjs.Error;
  if (typeof UvError !== 'function') {
    throw new Error('node-shim: libuv\'s error map needs the engine\'s own uv_err_name (exposed as tjs.Error), and this '
      + 'engine does not provide it. Rebuild the engine from current sources; refusing to guess an errno table.');
  }
  const out = new Map();
  for (let n = 1; n <= MOST_NEGATIVE; n++) {
    const e = new UvError(-n);
    const name = String(e.code);
    if (name.startsWith('Unknown system error')) continue;
    const m = /^[A-Z0-9_]+: ([\s\S]*)$/.exec(String(e.message));
    out.set(-n, [name, m ? m[1] : String(e.message)]);
  }
  map = out;
  return map;
}
let byName = null;
// { errno, text } for a libuv error name, or null when libuv has no such name (EWOULDBLOCK, EOPNOTSUPP on darwin).
function uvErrorByName(name) {
  if (!byName) {
    byName = new Map();
    for (const [errno, [nm, text]] of uvErrorMap()) if (!byName.has(nm)) byName.set(nm, { errno, text });
  }
  return byName.get(name) || null;
}
module.exports = { uvErrorMap, uvErrorByName };
