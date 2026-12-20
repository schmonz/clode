'use strict';
// baude-guest.cjs — what the Blink and baude tests share about the host: which hosts they run on, and how they build
// their x86-64 guest fixtures. The guests are x86-64 programs that run under Blink, on any Linux host. Blink itself is
// built for the host (so the tests run on linux-x64 and linux-arm64 alike, and skip only off Linux); the guests are
// not host programs, so on a host that is not x64 they need an x86-64 cross compiler.
const { spawnSync } = require('node:child_process');

const CROSS_CC = 'x86_64-linux-gnu-gcc';
const CROSS_PACKAGES = 'gcc-x86-64-linux-gnu and libc6-dev-amd64-cross (Ubuntu/Debian; -static needs the latter)';

// Why the Blink/baude tests cannot run on this host, or null: they run on Linux, x64 or arm64.
function hostWhy(platform = process.platform, arch = process.arch) {
  if (platform !== 'linux' || (arch !== 'x64' && arch !== 'arm64')) {
    return `needs a Linux x64 or arm64 host (this is ${platform}-${arch})`;
  }
  return null;
}

// The C compiler that makes x86-64 guests: the host's cc on an x64 host, the x86-64 cross compiler anywhere else.
function guestCc(arch = process.arch) {
  return arch === 'x64' ? 'cc' : CROSS_CC;
}

// Compiles/links a guest with `args`. A host that is not x64 and lacks the cross compiler FAILS (never skips: a gate
// host that skips proves nothing), naming the packages. `spawn` and `arch` are injectable for the unit test.
function compileGuest(args, { arch = process.arch, spawn = spawnSync } = {}) {
  const cc = guestCc(arch);
  const r = spawn(cc, args, { encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') {
    throw new Error(`${cc} not found: guests are x86-64 programs, and on a ${arch} host they need an x86-64 cross `
      + `compiler. Install ${CROSS_PACKAGES}.`);
  }
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const e = new Error(`${cc} failed (${r.status}):\n${r.stderr}${arch === 'x64' ? '' : `\n(guests need ${CROSS_PACKAGES})`}`);
    // Only an x64 host may skip for want of a static libc (it is the host's own); off x64 that is the cross package
    // missing, which fails.
    e.staticLibcMissing = arch === 'x64' && /cannot find -l/.test(r.stderr);
    throw e;
  }
  return r;
}

// The strace line (strace -y, trace=rename,renameat,renameat2) for a rename of TMP to FINAL, both regex source. x64 has
// rename(2); aarch64 has only renameat2, whose -y form names the cwd fd: renameat2(AT_FDCWD</dir>, "A", AT_FDCWD</dir>, "B", F).
function renameLineRe(tmp, final) {
  const dirfd = 'AT_FDCWD(?:<[^>]*>)?, ';
  return new RegExp(`^rename(?:at2?)?\\((?:${dirfd})?"${tmp}", (?:${dirfd})?"${final}"(?:, \\w+)?\\)`);
}

module.exports = { renameLineRe, hostWhy, guestCc, compileGuest, CROSS_CC, CROSS_PACKAGES };
