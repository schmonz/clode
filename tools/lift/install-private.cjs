'use strict';
// Assemble a trusted builder and its matching Linux or Darwin x64 CMake install.
// A build tree may also hold private guests. Never copy it recursively.
const fs = require('node:fs');
const path = require('node:path');

function install(builder, tools, dest, host = process.platform) {
  if (host !== 'linux' && host !== 'darwin') throw new Error('unsupported private builder host');
  const mac = host === 'darwin';
  function copy(from, to, executable) {
    if (!fs.lstatSync(from).isFile()) throw new Error('expected a regular file at ' + from);
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(to, executable ? 0o700 : 0o600);
  }
  fs.mkdirSync(dest, { mode: 0o700 });
  try {
    const programs = ['lift-tool', 'lift-runtime', mac ? 'clang22/bin/ld.lld' : 'ld.lld'];
    const resources = ['translator.manifest', 'share/remill/22/semantics/amd64.bc'];
    if (mac) resources.push('llvm22/lib/libLLVM.dylib', 'libcxx22/lib/libc++.1.dylib',
      'libcxx22/lib/libc++abi.1.dylib');
    else resources.push('lib/libLLVM.so.22.1', 'lib/libc++.so.1', 'lib/libc++abi.so.1');
    for (const file of [...programs, ...resources])
      copy(path.join(tools, file), path.join(dest, 'translator', file), programs.includes(file));
    copy(builder, path.join(dest, 'clode'), true);
  } catch (error) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { install };
if (require.main === module) {
  if (process.argv.length !== 5) throw new Error('usage: install-private.cjs BUILDER CMAKE_INSTALL NEW_DIRECTORY');
  install(...process.argv.slice(2));
}
