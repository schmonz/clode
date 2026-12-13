'use strict';
// The rg tables (RG-TEXT, RG-MAX-COUNT, the P6 and P8 printers, RG-NO-FOLLOW-ANY) were recorded from native on POSIX,
// where a walked path's joins are '/'. On Windows native joins them with '\' (RG-WALK-SEPARATOR: rg-native.cjs
// walkedSpelling), and quaude does as native does (Windows CI for ae59ef87: native's own rows print q/early\early.dat).
// That spelling is held byte-exact against live native by the rg-differential guard, which runs on Windows, so a
// table row there reads an answer with its separators as the table spells them: '\' as '/', and in --json output
// the escaped pair as '/'. A row whose recorded answer has a backslash of its own is compared as it is.
function asRecorded(got, want, { json = false, platform = process.platform } = {}) {
  if (platform !== 'win32' || typeof got !== 'string') return got;
  const sep = json ? '\\\\' : '\\';
  if (typeof want === 'string' && want.includes(sep)) return got;
  return got.split(sep).join('/');
}
module.exports = { asRecorded };
