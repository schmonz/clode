'use strict';
// mkdirp — the walk behind fs.mkdirSync(p, { recursive: true }), with the filesystem handed in so a row can make any
// answer the engine might give (test/shim/node-shim-mkdirp.test.cjs).
//
// AN EXISTING DIRECTORY IS PASSED OVER WHATEVER ERROR MAKING IT AGAIN RETURNS, as node's mkdirp does
// (src/node_file.cc MKDirpSync: on any error but ENOENT it stats the path and carries on when it is a directory).
// Only EEXIST was passed over until 2026-12-14, and the cosmo .com quaude on windows-latest died on its first build:
// it reports a POSIX platform, so the walk began at the root and asked to make `/C` (cosmo's name for drive C:),
// which Windows answers EACCES (CI run 49200365040: `EACCES: permission denied, mkdir '/C'`).
//
// fss: { mkdir(path, mode), isDir(path) -> boolean (false when it cannot be stat'd) };
// fail(code, path): the error to throw for a path that exists as something other than a directory.
// Returns the first directory made, in resolved form, or undefined when every directory already existed.
function mkdirp(fss, abs, mode, { isWin, fail }) {
  const sep = isWin ? '\\' : '/';
  const segs = abs.split(/[\\/]/).filter(Boolean);
  // The root: '' (posix/rooted) or a drive like 'C:' (win).
  let cur = /^[\\/]/.test(abs) ? '' : segs.shift();
  let first;
  for (let i = 0; i < segs.length; i++) {
    cur += sep + segs[i];
    try {
      fss.mkdir(cur, mode);
      if (first === undefined) first = cur;
    } catch (e) {
      if (fss.isDir(cur)) continue;
      if (e.code !== 'EEXIST') throw e;
      throw fail(i === segs.length - 1 ? 'EEXIST' : 'ENOTDIR');
    }
  }
  return first;
}

module.exports = { mkdirp };
