'use strict';
// node-shim's path under a Cosmopolitan APE on a Windows kernel: process.platform is 'cosmopolitan' (posix path), and
// a drive-letter path in Windows' spelling is read in cosmo's (D:\a\b -> /D/a/b) wherever posix takes a path as given.
// WHY: the cosmo windows-latest smoke on 186e094c (CI 49291569579) passed `--out D:\a\_temp\quaude-smoke.exe`,
// path.resolve glued it onto the cwd, and the archive write failed EINVAL.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const PATH_MODULE = path.join(__dirname, '../..', 'libexec/node-shim/modules/path.cjs');

// Load a fresh copy of the shim's path as a process reporting `platform`, on a kernel whose uname says `sysname`
// (both read once, at load, as on a real engine); every global is put back before it returns.
function loadAs({ platform, sysname }) {
  const saved = { platform: Object.getOwnPropertyDescriptor(process, 'platform'), uname: globalThis.__tjs_uname };
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  globalThis.__tjs_uname = () => ({ sysname });
  delete require.cache[PATH_MODULE];
  try {
    return { p: require(PATH_MODULE) };
  } finally {
    Object.defineProperty(process, 'platform', saved.platform);
    if (saved.uname === undefined) delete globalThis.__tjs_uname; else globalThis.__tjs_uname = saved.uname;
    delete require.cache[PATH_MODULE];
  }
}

function withCwd(cwd, fn) {
  const real = process.cwd;
  process.cwd = () => cwd;
  try { return fn(); } finally { process.cwd = real; }
}

test('cosmo on Windows: a Windows-spelled absolute path resolves to itself in cosmo spelling, not onto the cwd', () => {
  const { p } = loadAs({ platform: 'cosmopolitan', sysname: 'Windows_NT' });
  withCwd('/D/a/clode/clode', () => {
    assert.strictEqual(p.resolve('D:\\a\\_temp\\quaude-smoke.exe'), '/D/a/_temp/quaude-smoke.exe');
    assert.strictEqual(p.resolve('D:/a/_temp/x'), '/D/a/_temp/x');
    assert.strictEqual(p.resolve('rel\\x'), '/D/a/clode/clode/rel\\x', 'only a drive-letter path is respelled');
    assert.strictEqual(p.isAbsolute('C:\\Users'), true);
    assert.strictEqual(p.isAbsolute('C:'), true);
  });
  // a Windows-spelled cwd is respelled too
  withCwd('D:\\a\\clode\\clode', () => assert.strictEqual(p.resolve('x'), '/D/a/clode/clode/x'));
});

test('cosmo on a POSIX kernel, and plain posix, take a drive-letter path as node posix does: relative', () => {
  for (const [platform, sysname] of [['cosmopolitan', 'Darwin'], ['cosmopolitan', 'Linux'], ['linux', 'Windows_NT']]) {
    const { p } = loadAs({ platform, sysname });
    withCwd('/w', () => {
      assert.strictEqual(p.resolve('D:\\a'), '/w/D:\\a', `${platform} on ${sysname}`);
      assert.strictEqual(p.isAbsolute('D:\\a'), false, `${platform} on ${sysname}`);
    });
  }
});
