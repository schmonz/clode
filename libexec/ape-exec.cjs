'use strict';
// ape-exec — how to spawn a binary that may be a Cosmopolitan APE (Actually Portable Executable). ONE copy: the
// builder (libexec/clode-build.cjs), the test harness (test/lib/node-shim-helper.cjs, test/lib/e2e-pty.cjs) and the scripts
// CI runs against a built quaude (scripts/probe/mcp-transport-probe.mjs, scripts/probe/rg-inventory.mjs) all ask it, and
// test/launcher/ape-exec.test.cjs holds every script a CI smoke hands the built binary to using it. The two smoke scripts had
// no copy, so the first cosmo .com smoke on macos-latest died `spawn ENOEXEC` (CI run 49200365040, 2026-12-14).
// CommonJS with no `import.meta`: clode-build.cjs runs under tjs.
const fs = require('node:fs');

// A Cosmopolitan APE starts with the DOS 'MZ' magic and cannot be
// execve'd on non-Windows hosts — it must run via the ENOEXEC shell trampoline
// (`/bin/sh -c '"$@"' sh <ape> …`). Detect it so the agentic harness can drive a
// cosmo engine the same way e2e-pty.cjs's apeCmd() drives the interactive one.
//
// CAVEAT this detector does NOT resolve: 'MZ' is also the first two bytes of
// every plain Windows PE (a cosmo APE *is* a valid PE — that's the whole trick
// that lets it boot natively on Windows; a non-cosmo tjs.exe built by MSVC/MinGW
// is just an ordinary PE with the same two bytes). So `isApeFile` alone cannot
// tell "cosmo APE" from "plain Windows PE" — it can only tell "MZ-headed" from
// not. Distinguishing the two for real means walking the PE header to the cosmo
// shell-script prologue (`MZqFpD`) or checking for the appended zip trailer;
// not worth it here because `wantsTrampoline` below never needs that finer
// answer — see the comment there.
function isApeFile(bin) {
  try {
    const fd = fs.openSync(bin, 'r');
    const b = Buffer.alloc(2);
    fs.readSync(fd, b, 0, 2, 0);
    fs.closeSync(fd);
    return b[0] === 0x4d && b[1] === 0x5a; // 'MZ'
  } catch { return false; }
}

// Pure decision function, deliberately separated from tjsPath()/fs access so it
// can be unit-tested on every platform (see node-shim-helper.test.cjs) without
// needing a real Windows host or a real APE binary to fake out.
//
// WHY the trampoline exists at all (POSIX): a Cosmopolitan APE is an MZ-headed
// polyglot. The POSIX kernel's execve() looks at the MZ header, doesn't
// recognize it as ELF/Mach-O, and refuses with ENOEXEC — so on Linux/macOS/BSD
// the only way to run it is through `/bin/sh`, which has its own ENOEXEC
// fallback that recognizes the cosmo shell-script prologue and re-execs it
// correctly.
//
// WHY it must NOT be used on win32: on Windows, an MZ-headed file is not a
// foreign polyglot to route around — it *is* the native executable format.
// CreateProcess loads it directly as a PE, no trampoline needed, and Windows
// has no `/bin/sh` to spawn one through anyway. Naively gating only on
// `isApeFile()` (as the code did before this fix) treats "starts with MZ" as
// "needs the shell trampoline" — true on POSIX, but every ordinary tjs.exe
// (cosmo APE or plain PE, doesn't matter) is *also* MZ-headed on Windows. That
// misdetection is exactly what broke CI run 30675029624: `windows-x64-tests`
// and `windows-arm64-tests` failed both agentic Bash/Edit round-trip rows with
// `Error: spawn /bin/sh ENOENT`, because the harness tried to shell out to a
// path that doesn't exist on Windows. Gating on platform (not refining
// isApeFile's magic-number check) is the fix: it's a one-line, impossible-to-
// misread condition, and it's correct regardless of which detector produced
// `isApe` — even a hypothetical byte-perfect cosmo-vs-PE detector would still
// need this platform check, since a *genuine* cosmo APE run on Windows still
// wants direct PE execution, not the shell trampoline.
function wantsTrampoline(platform, isApe) {
  return platform !== 'win32' && isApe;
}

// The OS this process really runs on, for the one question asked here: can it execve an MZ file directly? Under node
// and a native engine that is process.platform. Under the cosmo .com it is NOT: process.platform is the build's name,
// and the same file runs on Windows too, where /bin/sh does not exist (`spawn /bin/sh ENOTDIR`, the cosmo clode on
// windows-latest, CI run 49213573780, 2026-12-14). The engine's uname (libuv's uv_os_uname, txiki-uname-global.patch)
// is the running kernel's, so a Windows sysname answers win32 whatever the build calls itself.
function hostPlatform(proc = process, uname = globalThis.__tjs_uname) {
  if (proc.platform === 'win32') return 'win32';
  try {
    const u = typeof uname === 'function' ? uname() : null;
    if (u && /windows/i.test(String(u.sysname || ''))) return 'win32';
  } catch { /* an engine without the global: process.platform is all there is */ }
  return proc.platform;
}

// The argv to spawn `cmd` (an array: [binary, ...args]) with: unchanged, or through the POSIX shell's ENOEXEC
// fallback for an APE. `platform` is injectable so a row can pin the win32 answer on any host.
function apeCmd(cmd, platform = hostPlatform()) {
  if (!Array.isArray(cmd) || cmd.length === 0) return cmd;
  if (!wantsTrampoline(platform, isApeFile(cmd[0]))) return cmd;
  return ['/bin/sh', '-c', '"$@"', 'sh', ...cmd];
}

module.exports = { isApeFile, wantsTrampoline, apeCmd, hostPlatform };
