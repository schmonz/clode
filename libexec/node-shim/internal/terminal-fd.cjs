'use strict';
// isTerminal detection (found empirically, not in the original design):
// merely READING tjs.stdout.isTerminal / tjs.stderr.isTerminal / tjs.stdin.
// isTerminal lazily constructs tjs's async libuv-backed stream wrapper for
// that fd, which as a side effect puts the underlying fd into O_NONBLOCK.
// That breaks the writeSyncFd short-write-loop's blocking assumption for the
// (far more common) non-TTY case — a large payload over a pipe whose kernel
// buffer fills mid-write then throws EUNKNOWN instead of blocking. Confirmed
// via a minimal repro: `void tjs.stdout;` alone, with no other change, makes
// a >64KB process.stdout.write over a pipe fail the same way.
// __tjs_fs_sync.fstat(fd) is a plain synchronous stat(2)/fstat(2) call with
// no such side effect, so decide terminal-ness from the raw POSIX mode bits
// (S_ISCHR) instead. Only once we already know fd IS a real terminal should
// callers touch tjs.stdout/tjs.stderr/tjs.stdin (e.g. inside tty.WriteStream,
// for width/height, or tty.ReadStream, for the keystroke pump).
//
// Shared by modules/process.cjs (stdout/stderr/stdin construction) and
// modules/tty.cjs (isatty) so this mode-bit logic lives in exactly one place
// — see the tty.cjs regression this fixed: isatty(fd) used to read
// tjs.stdin/stdout/stderr directly, which flipped fd 1 to O_NONBLOCK as a
// side effect of merely being CALLED (e.g. by chalk/supports-color at module
// load on the -p path), corrupting later large writes on that same fd.
//
// A TERMINAL IS WHAT LIBUV SAYS IT IS (2026-12-12). S_ISCHR is true for every character device, /dev/null too, so
// tty.isatty(0) answered true with stdin from /dev/null and process.stdin became a terminal stream over it
// (DIFF-ISATTY-DEVNULL). node decides with uv_guess_handle(fd) == UV_TTY (tty_wrap.cc IsTTY); the engine's
// __tjs_guess_handle (txiki-guess-handle-global.patch) is that call, and it has no O_NONBLOCK side effect either. An
// engine without it keeps the fstat answer, which is wrong only for a character device that is not a terminal, and
// that case alone is logged (CLODE_ENGINE_FLOOR_LOG), so the build host's pipes log nothing.
const S_IFMT = 0o170000;
const S_IFCHR = 0o020000;
function isTerminalFd(fd) {
  if (!Number.isInteger(fd) || fd < 0 || fd > 2147483647) return false;
  const guess = globalThis.__tjs_guess_handle;
  if (typeof guess === 'function') return guess(fd) === 'tty';
  let chr;
  try { chr = (globalThis.__tjs_fs_sync.fstat(fd).mode & S_IFMT) === S_IFCHR; } catch { return false; }
  if (chr) {
    require('./engine-floor-log.cjs').engineFloorLog(`node-shim: this engine has no __tjs_guess_handle (it predates `
      + `txiki-guess-handle-global.patch), so fd ${fd}, a character device, is taken for a terminal without libuv's word`);
  }
  return chr;
}
module.exports = { isTerminalFd, S_IFMT, S_IFCHR };
