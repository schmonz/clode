'use strict';
// libexec/node-shim/internal/mkdirp.cjs: the walk behind recursive fs.mkdirSync, judged against node's mkdirp
// (src/node_file.cc MKDirpSync) with the filesystem faked, so the rows can make the answers no host gives on demand:
// Windows answers EACCES for `mkdir /C` under the cosmo .com (CI run 49200365040), where a POSIX host says EEXIST.
const test = require('node:test');
const assert = require('node:assert');
const { mkdirp } = require('../../libexec/node-shim/internal/mkdirp.cjs');

function fakeFs(dirs, errFor = () => null) {
  const made = [];
  return {
    made,
    fss: {
      mkdir(p) {
        const e = errFor(p);
        if (e) throw Object.assign(new Error(e), { code: e });
        if (dirs.has(p)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        dirs.add(p); made.push(p);
      },
      isDir: (p) => dirs.has(p),
    },
  };
}
const opts = { isWin: false, fail: (code) => Object.assign(new Error(code), { code }) };

test('an existing ancestor that answers EACCES is passed over, as node\'s mkdirp passes it (cosmo on Windows: mkdir /C)', () => {
  const { fss, made } = fakeFs(new Set(['/C', '/C/Users']), (p) => (p === '/C' ? 'EACCES' : null));
  assert.strictEqual(mkdirp(fss, '/C/Users/a/b', 0o777, opts), '/C/Users/a');
  assert.deepStrictEqual(made, ['/C/Users/a', '/C/Users/a/b']);
});

test('a path that does not exist and cannot be made still throws its own error', () => {
  const { fss } = fakeFs(new Set(['/r']), (p) => (p === '/r/locked' ? 'EACCES' : null));
  assert.throws(() => mkdirp(fss, '/r/locked/x', 0o777, opts), { code: 'EACCES' });
});

test('a file in the way is EEXIST at the leaf and ENOTDIR above it, as before', () => {
  const file = (p) => (p === '/r/f' ? 'EEXIST' : null);
  assert.throws(() => mkdirp(fakeFs(new Set(['/r']), file).fss, '/r/f', 0o777, opts), { code: 'EEXIST' });
  assert.throws(() => mkdirp(fakeFs(new Set(['/r']), file).fss, '/r/f/x', 0o777, opts), { code: 'ENOTDIR' });
});

test('nothing made answers undefined; a drive-rooted Windows path walks from its drive', () => {
  assert.strictEqual(mkdirp(fakeFs(new Set(['/a', '/a/b'])).fss, '/a/b', 0o777, opts), undefined);
  const { fss, made } = fakeFs(new Set(['C:\\x']));
  assert.strictEqual(mkdirp(fss, 'C:\\x\\y', 0o777, { ...opts, isWin: true }), 'C:\\x\\y');
  assert.deepStrictEqual(made, ['C:\\x\\y']);
});
