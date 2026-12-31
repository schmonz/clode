'use strict';
// baude-guest.cjs — what the Blink and baude tests share about the host: which hosts they run on, and how they build
// their x86-64 guest fixtures. The guests are x86-64 programs that run under Blink. Blink itself is built for the
// host (so the tests run on linux-x64, linux-arm64, netbsd-x64, netbsd-arm64 and openbsd-x64 alike, and skip anywhere else); the guests are
// not host programs, so a host that is not linux-x64 needs an x86-64 cross compiler, or else guests prebuilt on a Linux
// host (BAUDE_GUESTS, made by test/lib/build-guests.cjs; NetBSD and OpenBSD have no such compiler).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CROSS_CC = 'x86_64-linux-gnu-gcc';
const CROSS_PACKAGES = 'gcc-x86-64-linux-gnu and libc6-dev-amd64-cross (Ubuntu/Debian; -static needs the latter)';

// Why the Blink/baude tests cannot run on this host, or null: they run on Linux, x64 or arm64, on NetBSD, x64 or arm64, and on OpenBSD x64.
function hostWhy(platform = process.platform, arch = process.arch) {
  const ok = (platform === 'linux' && (arch === 'x64' || arch === 'arm64'))
    || (platform === 'netbsd' && (arch === 'x64' || arch === 'arm64'))
    || (platform === 'openbsd' && arch === 'x64');
  return ok ? null : `needs a Linux x64 or arm64 host, or NetBSD x64 or arm64, or OpenBSD x64 (this is ${platform}-${arch})`;
}

// The C compiler that makes x86-64 guests: the host's cc on a linux-x64 host, the x86-64 cross compiler anywhere else.
// NetBSD and OpenBSD x64's cc makes NetBSD and OpenBSD binaries, not x86-64 Linux guests, so there the guests come from BAUDE_GUESTS.
function guestCc(arch = process.arch, platform = process.platform) {
  return arch === 'x64' && platform === 'linux' ? 'cc' : CROSS_CC;
}

// The "-o" operand of a compiler command line, or null.
function outputOf(args) {
  const i = args.lastIndexOf('-o');
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

// Compiles/links a guest with `args` (the output is its -o). `name` is its entry in test/lib/baude-fixtures.cjs.
// Where the compiler is not installed (ENOENT), a prebuilt guest takes its place: $BAUDE_GUESTS/<name>, copied to the
// -o path. With neither, or with the file missing, it FAILS (never skips: a gate host that skips proves nothing),
// naming both routes. `spawn`, `arch`, `platform` and `env` are injectable for the unit test.
function compileGuest(args, { name, arch = process.arch, platform = process.platform, spawn = spawnSync, env = process.env } = {}) {
  const cc = guestCc(arch, platform);
  const r = spawn(cc, args, { encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') {
    const dir = env.BAUDE_GUESTS;
    const out = outputOf(args);
    const prebuilt = dir && name ? path.join(dir, name) : null;
    if (prebuilt && out && fs.existsSync(prebuilt)) {
      fs.copyFileSync(prebuilt, out);
      fs.chmodSync(out, 0o755);
      return { status: 0, stdout: '', stderr: '' };
    }
    throw new Error(`${cc} not found: guests are x86-64 programs, and on a ${platform}-${arch} host they need an x86-64 cross `
      + `compiler (install ${CROSS_PACKAGES}), or guests prebuilt on a Linux host: `
      + `run \`node test/lib/build-guests.cjs <dir>\` `
      + `there and set BAUDE_GUESTS=<dir>. `
      + (prebuilt ? `BAUDE_GUESTS is set but ${prebuilt} does not exist.`
        : `BAUDE_GUESTS is ${dir ? 'set but the fixture has no name' : 'not set'}.`));
  }
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const e = new Error(`${cc} failed (${r.status}):\n${r.stderr}${cc === 'cc' ? '' : `\n(guests need ${CROSS_PACKAGES})`}`);
    // Only a linux-x64 host may skip for want of a static libc (it is the host's own); off x64 that is the cross package
    // missing, which fails.
    e.staticLibcMissing = cc === 'cc' && /cannot find -l/.test(r.stderr);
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
