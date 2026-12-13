'use strict';
// The rg tables (RG-TEXT, RG-MAX-COUNT, the P6 and P8 printers, RG-NO-FOLLOW-ANY) were recorded from native on POSIX,
// where a walked path's joins are '/'. On Windows native joins them with '\' (RG-WALK-SEPARATOR: rg-native.cjs
// walkedSpelling), and quaude does as native does (Windows CI for ae59ef87: native's own rows print q/early\early.dat).
// That spelling is held byte-exact against live native by the rg-differential guard, which runs on Windows, so a
// table row there reads an answer with its separators as the table spells them: '\' as '/', and in --json output
// the escaped pair as '/'. Two things follow from the spelling and are read back with it:
//   - a recorded answer with a backslash of its own (RG-BINARY-QUIT's `found "\0" byte`, Windows CI for 2e1b1e3f)
//     keeps it: there only a separator BETWEEN two name characters reads as '/' (and an answer the recorded one
//     already is, a separator-like backslash and all, is taken as it is);
//   - --json counts the bytes it printed, and the escaped pair is one byte more than '/' each time (476 vs 473 for
//     a.txt's three records, same CI): each file's end record, and the summary, count as the recorded spelling would.
const NAME = '[A-Za-z0-9_.~-]';

function respell(text, sep, onlyBetweenNames) {
  let n = 0;
  const esc = sep.replace(/\\/g, '\\\\');
  const re = onlyBetweenNames ? new RegExp(`(?<=${NAME})${esc}(?=${NAME})`, 'g') : new RegExp(esc, 'g');
  const out = text.replace(re, () => { n++; return '/'; });
  return { out, n };
}

// PURE. --json, line by line: a file's bytes_printed (its end record) counts the records printed since its begin, the
// summary's counts them all.
// Only a "path" field holds a walked path: a line's text is the file's own bytes, and `b\c` there is escaped as the
// same pair a separator is (RG-JSON-ESCAPE, Windows CI for ba718460), so it is never respelled.
const PATH_FIELD = /("path":\{"text":")((?:[^"\\]|\\.)*)"/g;
function respellJson(got) {
  let sinceBegin = 0;
  let total = 0;
  return got.split('\n').map((line) => {
    let n = 0;
    const out = line.replace(PATH_FIELD, (_, head, text) => {
      const r = respell(text, '\\\\', false);
      n += r.n;
      return `${head}${r.out}"`;
    });
    const type = /^\{"type":"(\w+)"/.exec(out)?.[1] ?? (/"type":"summary"\}$/.test(out) ? 'summary' : '');
    if (type === 'begin') sinceBegin = 0;
    const less = (s, by) => s.replace(/"bytes_printed":(\d+)/, (_, b) => `"bytes_printed":${Number(b) - by}`);
    if (type === 'end') { const fixed = less(out, sinceBegin); total += sinceBegin; sinceBegin = 0; return fixed; }
    if (type === 'summary') return less(out, total);
    sinceBegin += n;
    return out;
  }).join('\n');
}

function asRecorded(got, want, { json = false, platform = process.platform } = {}) {
  if (platform !== 'win32' || typeof got !== 'string') return got;
  const sep = json ? '\\\\' : '\\';
  const read = (between) => (json ? respellJson(got) : respell(got, sep, between).out);
  // as it is, every separator, or only those between names: whichever is the recorded answer, else the likeliest
  const ownBackslash = typeof want === 'string' && want.includes(sep);
  const tries = [got, read(false), read(true)];
  return tries.find((t) => t === want) ?? (ownBackslash ? read(true) : read(false));
}
module.exports = { asRecorded };
