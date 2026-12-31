'use strict';
require('../../lib/suite-home.cjs');
// REGEXP-V-FLAG (engine/patches/quickjs-ng-regexp-v-flag.patch): the engine compiles and matches
// `v` (unicodeSets) regexes as node does.
//
// WHY IT MATTERS. Before the patch QuickJS-ng's `v` flag was "non-unicode mode plus some extra syntax
// errors": libregexp kept is_unicode false under `v`, so `\u{61}` was Annex B text, `\p{L}` the literal
// characters p, {, L, }, `.` split astral characters, and set operations, nested classes, `\q{}` and
// properties of strings were never parsed. Upstream 2.1.337 (the fidelity target) ships
// `/^(?:\p{RGI_Emoji}|\p{Emoji_Presentation}<U+FE0F>)$/v` and `/^\p{RGI_Emoji}$/v`; under tjs both matched
// no emoji and DID match the literal text `p{RGI_Emoji}`. string-width 9.0.0 writes its tables as `v`
// regexes and threw "invalid class range" at load (BACKLOG.md, "string-width 9 does not load under tjs").
//
// HOW. One corpus of [label, source, flags, inputs] rows runs under tjs and under host node, and the two
// answers must be equal: compile or SyntaxError, and per input exec's whole answer (match, index, groups,
// indices), and for global rows match, matchAll, replace and split (which step over empty matches by
// code point under `v`, as under `u`). Then sweeps over the emoji property-of-strings members, compared
// as sets, and a `v` literal through serialize/deserialize/evalBytecode (the path a built quaude takes).
//
// UNICODE VERSION. The engine's tables are generated from Unicode 17.0.0 (UCD and emoji 17.0;
// libunicode-table.h, unicode_download.sh). The sweeps compare property data, so they run only when host
// node reports the same Unicode version and skip by name, saying which versions differ, when it does not.
// The corpus rows use characters both versions have agreed on for years.
//
// Before the patch (the engine built without it, 2026-12-12) the corpus differs from node in most rows;
// see the commit that added this file for the counts.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { engineSpawn, skipUnlessTjs } = require('../../lib/node-shim-helper.cjs');

const ENGINE_UNICODE = '17.0';

function run(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
  assert.strictEqual(r.status, 0, `${cmd} exited ${r.status}: ${r.stderr}`);
  const line = r.stdout.trim().split('\n').pop();
  return JSON.parse(line);
}
const underTjs = (fn) => run(...engineSpawn(['eval', `(${fn})()`]));
const underNode = (fn) => run(process.execPath, ['-e', `(${fn})()`]);

// Runs in BOTH engines: no closure over this file, every string built from code points (never a `\u`
// escape of four hex digits in this file's text: see test/ci/source-invisible-chars.test.cjs).
function corpusProbe() {
  const cp = (...a) => String.fromCodePoint(...a);
  const ZWJ = cp(0x200d), VS16 = cp(0xfe0f);
  const E = {
    grinning: cp(0x1f600),
    family: [0x1f468, 0x1f469, 0x1f467, 0x1f466].map((c) => cp(c)).join(ZWJ),
    keycap1: cp(0x31, 0xfe0f, 0x20e3),
    keycapBare: cp(0x31, 0x20e3),
    flagUS: cp(0x1f1fa, 0x1f1f8),
    flagBogus: cp(0x1f1fa, 0x1f1fa),
    scotland: cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f),
    heartVS16: cp(0x2764, 0xfe0f),
    heartBare: cp(0x2764),
    thumbsTone: cp(0x1f44d, 0x1f3fd),
    redHairTone: cp(0x1f469, 0x1f3fe, 0x200d, 0x1f9b0),
    kissTones: cp(0x1f9d1, 0x1f3fb, 0x200d, 0x2764, 0xfe0f, 0x200d, 0x1f48b, 0x200d, 0x1f9d1, 0x1f3fc),
    rainbowFlag: cp(0x1f3f3, 0xfe0f, 0x200d, 0x1f308),
    watchVS16: cp(0x231a, 0xfe0f),
    watchVS15: cp(0x231a, 0xfe0e),
    strayTone: cp(0x1f3fd),
    plain: 'abc',
    literal: 'p{RGI_Emoji}',
    empty: '',
  };
  const emoji = Object.values(E);
  const astral = cp(0x1f600) + 'a' + cp(0x10400) + cp(0x1d306);
  const lone = 'x' + String.fromCharCode(0xd83d) + 'y' + String.fromCharCode(0xde00);
  const rows = [
    // upstream 2.1.337's two v regexes (the first carries a literal U+FE0F, as the bundle's text does)
    ['337 emoji-or-presentation', '^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}' + VS16 + ')$', 'v', emoji],
    ['337 emoji-or-presentation escaped', '^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}\\u{FE0F})$', 'v', emoji],
    ['337 rgi-emoji', '^\\p{RGI_Emoji}$', 'v', emoji],
    ['rgi-emoji unanchored g', '\\p{RGI_Emoji}', 'gv', [emoji.join(' '), 'a' + E.family + E.grinning + 'b']],
    // every property of strings, alone and in a class
    ['basic emoji', '^\\p{Basic_Emoji}$', 'v', emoji],
    ['keycap', '^\\p{Emoji_Keycap_Sequence}$', 'v', emoji],
    ['modifier seq', '^\\p{RGI_Emoji_Modifier_Sequence}$', 'v', emoji],
    ['flag seq', '^\\p{RGI_Emoji_Flag_Sequence}$', 'v', emoji],
    ['tag seq', '^\\p{RGI_Emoji_Tag_Sequence}$', 'v', emoji],
    ['zwj seq', '^\\p{RGI_Emoji_ZWJ_Sequence}$', 'v', emoji],
    ['rgi in class', '^[\\p{RGI_Emoji}a-c]+$', 'v', emoji],
    ['rgi minus q', '^[\\p{RGI_Emoji}--\\q{' + E.grinning + '|' + E.family + '}]$', 'v', emoji],
    ['rgi and flags', '^[\\p{RGI_Emoji}&&\\p{RGI_Emoji_Flag_Sequence}]$', 'v', emoji],
    ['rgi captures', '(\\p{RGI_Emoji})(.)', 'v', [E.family + 'z', E.heartVS16 + 'x', E.keycap1 + '!']],
    ['rgi in lookbehind', '(?<=\\p{RGI_Emoji})x', 'gv', [E.family + 'x' + E.grinning + 'x', 'ax']],
    ['rgi lookbehind class', '(?<=[\\p{RGI_Emoji}--\\q{' + E.grinning + '}])x', 'gv', [E.family + 'x' + E.grinning + 'x']],
    ['rgi case-insensitive', '^\\p{RGI_Emoji}$', 'vi', emoji],
    // everything `u` does: code point escapes, astral dot, surrogate pairs whole
    ['codepoint range', '[\\u{61}-z]+', 'v', ['xyzabc', 'ABC', '`{']],
    ['printable ascii', '[\\u{20}-\\u{7E}]+', 'gv', ['hi there~' + cp(0x7f) + 'x', astral]],
    ['codepoint escape', '\\u{1F600}', 'v', [astral, 'u{1F600}']],
    ['astral dot', '^.$', 'v', [cp(0x1f600), 'ab', cp(0x10400)]],
    ['astral dot g', '.', 'gv', [astral]],
    ['negated class astral', '^[^a]$', 'v', [cp(0x1f600), 'a']],
    ['trail surrogate alone', '\\u{DE00}', 'v', [cp(0x1f600), lone]],
    ['lead surrogate escape', '\\uD83D', 'v', [cp(0x1f600), lone]],
    ['pair escape', '^\\uD83D\\uDE00$', 'v', [cp(0x1f600)]],
    ['astral literal class', '[' + cp(0x1f600) + cp(0x1f601) + ']', 'gv', [astral + cp(0x1f601)]],
    ['astral range', '[' + cp(0x1f600) + '-' + cp(0x1f64f) + ']+', 'v', [astral, cp(0x1f64f, 0x1f650)]],
    ['property', '\\p{L}+', 'gv', ['abc ' + cp(0x10400, 0x3b1) + ' 9']],
    ['negated property', '\\P{L}+', 'gv', ['abc 123' + cp(0x1d306)]],
    ['script', '\\p{Script=Greek}+', 'v', ['abc' + cp(0x3b1, 0x3b2) + 'd']],
    ['script ext', '\\p{scx=Hira}', 'v', [cp(0x30fc), 'a']],
    ['general category', '\\p{gc=Lu}+', 'v', ['abCDe']],
    ['property ci', '\\p{Lu}', 'vi', ['a', '1', 'K']],
    ['negated property ci', '\\P{Lu}', 'vi', ['a', 'A', '1']],
    ['class of negated property ci', '[^\\P{Lu}]', 'vi', ['a', 'A', '1']],
    ['word ci kelvin', '\\w', 'vi', [cp(0x212a), cp(0x17f), '!']],
    ['word boundary ci', '\\bk', 'gvi', [cp(0x212a) + 'k ' + 'k']],
    ['dotall', '^.+$', 'sv', ['a\nb']],
    ['multiline', '^b', 'mv', ['a\nb']],
    ['sticky', 'a', 'yv', ['ba', 'ab']],
    ['indices', '(?<x>\\p{RGI_Emoji})(b)', 'dv', ['a' + E.family + 'b']],
    ['named groups', '(?<e>\\p{RGI_Emoji})|(?<w>\\w+)', 'gv', [E.flagUS + 'abc']],
    ['backreference', '(\\p{RGI_Emoji})\\1', 'v', [E.family + E.family, E.family + E.grinning]],
    ['ci backreference', '(\\w)\\1', 'vi', ['aA', 'ab']],
    ['quantified rgi', '^\\p{RGI_Emoji}{2,3}$', 'v', [E.family + E.grinning, E.family, E.flagUS + E.flagUS + E.flagUS + E.flagUS]],
    ['lazy rgi', '\\p{RGI_Emoji}+?', 'v', [E.family + E.grinning]],
    ['empty g astral', '(?:)', 'gv', [astral, '']],
    ['empty-capable g', 'a*', 'gv', [cp(0x1f600) + 'aa' + cp(0x1f600)]],
    ['lone surrogates g', '.', 'gv', [lone]],
    // set operations
    ['subtraction', '[\\p{L}--[a-z]]+', 'v', ['abcDEF', cp(0x3b1)]],
    ['subtraction chain', '[\\p{ASCII}--\\p{L}--\\d]+', 'gv', ['ab 12!? cd']],
    ['intersection', '[[a-z]&&[aeiou]]+', 'v', ['xaei', 'bcd']],
    ['intersection chain', '[\\p{L}&&\\p{ASCII}&&[^a]]+', 'gv', ['abc' + cp(0x3b1) + 'd']],
    ['intersection property', '[\\p{L}&&[A-Z]]+', 'v', ['abCD']],
    ['subtract astral range', '[\\p{Emoji_Presentation}--[\\u{10000}-\\u{10FFFF}]]', 'gv', [E.watchVS16 + E.grinning + cp(0x23e9)]],
    ['subtract nested negation', '[\\w--[^a-c]]+', 'v', ['xabcx']],
    ['subtract ci', '[\\p{Lu}--K]', 'gvi', ['kKa' + cp(0x212a)]],
    ['intersection ci', '[[a-z]&&[K]]', 'vi', ['k', 'K', cp(0x212a), 'x']],
    ['subtract string', '^[\\q{abc|d}--\\q{d}]$', 'v', ['abc', 'd']],
    ['intersect strings', '^[\\q{ab|cd}&&\\q{cd|ef}]$', 'v', ['ab', 'cd', 'ef']],
    // nested classes
    ['nested union', '[[a-z][0-9]]+', 'v', ['ab12-x']],
    ['nested negated', '[^[a-z]]+', 'v', ['abc123']],
    ['negated nested', '[[^a-z]&&\\p{ASCII}]+', 'v', ['ab12' + cp(0x3b1)]],
    ['deep nesting', '[[[[a]]]b]+', 'v', ['abba']],
    ['empty nested', '[[]a]', 'v', ['a', 'b']],
    ['empty class', '[]', 'v', ['a', '']],
    ['negated empty class', '^[^]$', 'v', [cp(0x1f600), '\n']],
    ['nested with property', '[\\p{Nd}[x-z]]+', 'v', ['1x2y3a']],
    // \q{}
    ['q longest first', '[\\q{abc|ab|a}]', 'gv', ['abcabaxa']],
    ['q with chars', '[\\q{abc}x]', 'gv', ['xabcab']],
    ['q empty string', '^[\\q{}]$', 'v', ['', 'a']],
    ['q empty alternative', '^[\\q{|ab}]c$', 'v', ['c', 'abc', 'ac']],
    ['q escaped bar', '[\\q{a\\|b}]', 'v', ['a|b', 'ab']],
    ['q single char', '[\\q{a}b]+', 'v', ['abab']],
    ['q astral', '[\\q{' + cp(0x1f600) + 'x}]', 'v', [cp(0x1f600) + 'x', cp(0x1f600)]],
    ['q escapes', '[\\q{\\u{61}\\x62\\n}]', 'v', ['ab\n']],
    ['q ci', '[\\q{AB}]', 'vi', ['ab', 'Ab', 'a']],
    ['q in lookbehind', '(?<=[\\q{ab|}])c', 'gv', ['abc', 'c', 'xbc']],
    ['q quantified', '^[\\q{ab|c}]{2}$', 'v', ['abc', 'cab', 'abab', 'ac']],
    ['q reserved punct', '[\\q{\\&\\-}]', 'v', ['&-', '&']],
    // escapes that are valid only inside a v class
    ['escaped reserved', '[\\&\\-\\!\\#\\%\\,\\:\\;\\<\\=\\>\\@\\`\\~]+', 'v', ['&-!#%,:;<=>@`~']],
    ['escaped syntax', '[\\(\\)\\[\\]\\{\\}\\/\\-\\|]+', 'v', ['()[]{}/-|']],
    ['dash dash amp outside', '-&&', 'v', ['-&&']],
    ['single punct', '[&!#]+', 'v', ['&!#x']],
    // string-width 9.0.0's v regexes (index.js), with its prependedConcatenationMarks inlined
    ['sw nonAsciiOrControl', '[^\\u{20}-\\u{7E}]', 'v', ['abc', 'a' + cp(0x7f), 'a' + cp(0xe9)]],
    ['sw prependedConcatenationMarks', '^[\\u{600}-\\u{605}\\u{6DD}\\u{890}\\u{891}\\u{8E2}\\u{110BD}\\u{110CD}]+', 'v', [cp(0x600, 0x601) + '1', 'a']],
    ['sw visibleCharacter', '[^\\p{Default_Ignorable_Code_Point}\\p{Control}\\p{Enclosing_Mark}\\p{Nonspacing_Mark}[\\p{Format}--[\\u{600}-\\u{605}\\u{6DD}\\u{890}\\u{891}\\u{8E2}\\u{110BD}\\u{110CD}]]]', 'v', ['t', cp(0x200b), cp(0x600), cp(0x301), cp(0xad) + 'x', '\t']],
    ['sw emojiPrefix', '^(?:\\p{RGI_Emoji}|\\p{Regional_Indicator}{1,2}|[\\d#*]\\u{FE0F})', 'v', emoji.concat([cp(0x23, 0xfe0f), cp(0x1f1e6)])],
    ['sw textPresentationEmoji', '^[\\p{Emoji_Presentation}--[\\u{10000}-\\u{10FFFF}]]\\u{FE0E}', 'v', [E.watchVS15, E.watchVS16, cp(0x1f600, 0xfe0e)]],
    ['sw modifier', '(?<![\\p{Emoji_Modifier_Base}\\u{200D}])\\p{Emoji_Modifier}', 'gv', [E.thumbsTone + E.strayTone + 'a' + E.strayTone, ZWJ + E.strayTone]],
    ['sw emojiZwjSequence', '\\u{200D}\\p{Extended_Pictographic}', 'v', [E.family, 'a' + ZWJ + 'b']],
    ['sw fast path', '[^\\u{20}-\\u{7E}\\u{4E00}-\\u{9FFF}\\u{AC00}-\\u{D7A3}]', 'v', ['ab' + cp(0x4e00), 'a' + cp(0xe9)]],
    ['sw printable g', '[\\u{20}-\\u{7E}]', 'gv', ['ab ' + cp(0x4e00)]],
    ['sw kirat rai', '(?<=[\\u{16D63}-\\u{16D6A}])[\\u{16D63}-\\u{16D6A}]+', 'gv', [cp(0x16d63, 0x16d64, 0x16d65) + 'a']],
    // patterns `v` must refuse
    ...[
      '[a-]', '[-a]', '[(]', '[)]', '[[]', '[{]', '[}]', '[/]', '[|]', '[a&&&b]', '[&&a]', '[a&&]', '[a--]',
      '[--a]', '[a--b&&c]', '[a&&b--c]', '[a-z--b]', '[a--b-c]', '[!!]', '[##]', '[a$$]', '[%%]', '[**]',
      '[++]', '[,,]', '[..]', '[::]', '[;;]', '[<<]', '[==]', '[>>]', '[??]', '[@@]', '[^^^]', '[``]', '[~~]',
      '\\q{a}', '[^\\q{ab}]', '[^\\p{RGI_Emoji}]', '\\P{RGI_Emoji}', '[\\P{RGI_Emoji}]', '[\\q{a(}]',
      '[\\q{a-b}]', '[\\q{&&}]', '[\\q{a', '\\-', '\\&', '\\!', '\\~', '[\\d-z]', '[\\w-a]', '\\p{Basic_Emoji1}',
      '\\p{RGI_Emoji_Modifier_Sequence=x}', '\\p{Script=RGI_Emoji}', '\\u{110000}', '\\c0', '[\\c_]', '\\z',
      '{', '}', ']', 'a{', '(?<a>.)\\k<b>', '\\1(a', '[z-a]', '[\\q{b}-a]', '[a-\\q{b}]', '(?=a)*',
      '\\p{Lu', '\\p', '[\\p{L}--]', '[]]', '[a]]', '[[a]&&]',
    ].map((src) => ['refuse ' + src, src, 'v', ['a']]),
    // the same patch moves case folding of a class into its parts (Bellard's "corner cases of case
    // insensitive matching"); these u and legacy rows hold it to node outside v too
    ...[['\\p{Lu}', 'iu'], ['[\\p{Lu}]', 'iu'], ['\\P{Lu}', 'iu'], ['[^\\P{Lu}]', 'iu'], ['[^\\p{Lu}]', 'iu'],
      ['\\w', 'iu'], ['\\W', 'iu'], ['[\\W]', 'iu'], ['[^\\W]', 'iu'], ['\\bk\\b', 'iu'], ['[a-z]', 'i'], ['[^k]', 'iu'],
      ['[k-m]', 'iu'], ['[^a-z]', 'i'], ['\\w', 'i'], ['[\\u{212A}]', 'iu'], ['\\bs', 'gi']]
      .map(([src, flags]) => ['ci ' + src + ' /' + flags, src, flags, ['k', 'K', cp(0x212a), cp(0x17f), 's', 'S', '1', '!']]),
    // flags
    ['u and v together', 'a', 'uv', ['a']],
    ['v twice', 'a', 'vv', ['a']],
    ['rgi under u', '\\p{RGI_Emoji}', 'u', [E.grinning]],
    ['set op under u', '[a--b]', 'u', ['a', '-']],
    ['nested under u', '[[a]]', 'u', ['a]', '[]']],
  ];
  const out = [];
  for (const [label, src, flags, inputs] of rows) {
    let re;
    try { re = new RegExp(src, flags); } catch (e) { out.push({ label, error: e.name }); continue; }
    const row = { label, flags: re.flags, unicode: re.unicode, unicodeSets: re.unicodeSets, answers: [] };
    for (const s of inputs) {
      re.lastIndex = 0;
      const m = re.exec(s);
      const a = {
        m: m && Array.from(m), index: m && m.index, lastIndex: re.lastIndex,
        groups: m && m.groups ? { ...m.groups } : null,
        indices: m && m.indices ? Array.from(m.indices) : null,
      };
      if (re.global) {
        a.match = s.match(re);
        a.matchAll = Array.from(s.matchAll(re), (x) => [x[0], x.index]);
        a.replace = s.replace(re, '<$&>');
        a.split = s.split(re);
        a.search = s.search(re);
      }
      row.answers.push(a);
    }
    out.push(row);
  }
  // regexp literals (compiled by the parser, not the constructor), including 2.1.337's two; parsed through
  // Function so an engine that refuses one answers SyntaxError for this row instead of failing the probe
  let lit;
  try {
    lit = new Function('return [/^\\p{RGI_Emoji}$/v, /^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}\\u{FE0F})$/v,'
      + ' /[\\p{L}--[a-z]]/v, /[\\q{ab|c}]/gv];')();
    out.push({ label: 'literals', answers: lit.map((re) => emoji.map((s) => { re.lastIndex = 0; return re.test(s); })) });
  } catch (e) { out.push({ label: 'literals', error: e.name }); }
  out.push({ label: 'flags getter', answers: [
    Object.getOwnPropertyDescriptor(RegExp.prototype, 'flags').get.call({ unicodeSets: true, global: 1, hasIndices: 0 }),
    new RegExp('x', 'dgimsvy').flags,
  ] });
  console.log(JSON.stringify(out));
}

test('v-flag regexes compile and match as node: the corpus', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = underNode(corpusProbe);
  const got = underTjs(corpusProbe);
  assert.ok(want.length >= 150, `the corpus ran (${want.length} rows)`);
  assert.ok(want.some((r) => r.error === 'SyntaxError') && want.some((r) => r.answers && r.answers.some((a) => a.m)),
    'the corpus both refuses and matches under node');
  const differ = [];
  for (let i = 0; i < want.length; i++) {
    if (JSON.stringify(got[i]) !== JSON.stringify(want[i])) differ.push(want[i].label);
  }
  for (let i = 0; i < want.length; i++) {
    assert.deepStrictEqual(got[i], want[i], `row "${want[i].label}" differs from node (${differ.length} of ${want.length} rows differ: ${differ.join(', ')})`);
  }
  assert.strictEqual(got.length, want.length);
});

// The members of each emoji property of strings, as far as they can be enumerated without the Unicode data
// files: every code point (alone, with VS16, with VS16 + U+20E3), every code point with each skin-tone
// modifier where /\p{Emoji}/u holds, every regional-indicator pair, tag sequences for the RGI subdivision
// flags and a few that are not, and ZWJ sequences built from the families, couples, hair and role parts.
// Each engine answers with the ranges of members it found; the answers must be equal.
function sweepProbe() {
  const cp = (...a) => String.fromCodePoint(...a);
  const props = ['RGI_Emoji', 'Basic_Emoji', 'Emoji_Keycap_Sequence', 'RGI_Emoji_Modifier_Sequence',
    'RGI_Emoji_Flag_Sequence', 'RGI_Emoji_Tag_Sequence', 'RGI_Emoji_ZWJ_Sequence'];
  const res = Object.fromEntries(props.map((p) => [p, new RegExp('^\\p{' + p + '}$', 'v')]));
  const out = {};
  const runs = (name, re, n, make) => {
    const r = [];
    let start = -1;
    for (let i = 0; i <= n; i++) {
      const hit = i < n && re.test(make(i));
      if (hit && start < 0) start = i;
      if (!hit && start >= 0) { r.push(start === i - 1 ? start : [start, i - 1]); start = -1; }
    }
    out[name] = r;
  };
  const scalar = (i) => (i >= 0xd800 && i <= 0xdfff ? 'x' : cp(i));
  for (const p of ['RGI_Emoji', 'Basic_Emoji']) {
    runs(p + ' single', res[p], 0x20000, scalar);
    runs(p + ' +VS16', res[p], 0x20000, (i) => scalar(i) + cp(0xfe0f));
  }
  runs('keycap', res.Emoji_Keycap_Sequence, 0x20000, (i) => scalar(i) + cp(0xfe0f, 0x20e3));
  const emojiChars = [];
  for (let i = 0; i < 0x20000; i++) if (/\p{Emoji}/u.test(scalar(i))) emojiChars.push(i);
  out.emojiCount = emojiChars.length;
  for (let m = 0; m < 5; m++) {
    for (const p of ['RGI_Emoji', 'RGI_Emoji_Modifier_Sequence']) {
      runs(p + ' modifier ' + m, res[p], emojiChars.length, (k) => cp(emojiChars[k], 0x1f3fb + m));
    }
  }
  for (const p of ['RGI_Emoji', 'RGI_Emoji_Flag_Sequence']) {
    runs(p + ' flags', res[p], 26 * 26, (k) => cp(0x1f1e6 + Math.floor(k / 26), 0x1f1e6 + (k % 26)));
  }
  const tag = (s) => cp(0x1f3f4, ...Array.from(s, (c) => 0xe0000 + c.charCodeAt(0)), 0xe007f);
  const tags = ['gbeng', 'gbsct', 'gbwls', 'usca', 'gbxxx', 'gb', 'GBENG', 'gbeng1'];
  out.tags = props.map((p) => tags.map((s) => res[p].test(tag(s))));
  // ZWJ: people x people, people x (hair, role, object), couples with tones
  const ZWJ = 0x200d, V = 0xfe0f;
  const people = [0x1f468, 0x1f469, 0x1f9d1, 0x1f466, 0x1f467];
  const parts = [0x1f9b0, 0x1f9b1, 0x1f9b2, 0x1f9b3, 0x2695, 0x2696, 0x2708, 0x1f33e, 0x1f373, 0x1f393, 0x1f3a4,
    0x1f3a8, 0x1f3eb, 0x1f3ed, 0x1f4bb, 0x1f4bc, 0x1f527, 0x1f52c, 0x1f680, 0x1f692, 0x1f9af, 0x1f9bc, 0x1f9bd,
    0x1f91d, 0x1f37c, 0x1f384, 0x1f9d2];
  const tones = [null, 0x1f3fb, 0x1f3fc, 0x1f3fd, 0x1f3fe, 0x1f3ff];
  const zwj = [];
  for (const a of people) for (const ta of tones) for (const b of parts) {
    for (const vs of [false, true]) {
      const head = ta ? [a, ta] : [a];
      zwj.push(cp(...head, ZWJ, b, ...(vs ? [V] : [])));
    }
  }
  for (const a of people) for (const b of people) for (const c of [null, ...people]) for (const d of [null, ...people]) {
    zwj.push(cp(...[a, b, c, d].filter((x) => x !== null).flatMap((x, i) => (i ? [ZWJ, x] : [x]))));
  }
  for (const a of [0x1f468, 0x1f469, 0x1f9d1]) for (const b of [0x1f468, 0x1f469, 0x1f9d1]) {
    for (const ta of tones) for (const tb of tones) for (const kiss of [false, true]) {
      const pa = ta ? [a, ta] : [a], pb = tb ? [b, tb] : [b];
      zwj.push(cp(...pa, ZWJ, 0x2764, V, ZWJ, ...(kiss ? [0x1f48b, ZWJ] : []), ...pb));
      zwj.push(cp(...pa, ZWJ, 0x1f91d, ZWJ, ...pb));
    }
  }
  for (const flag of [[0x1f3f3, V, ZWJ, 0x1f308], [0x1f3f3, V, ZWJ, 0x26a7, V], [0x1f3f4, ZWJ, 0x2620, V],
    [0x1f408, ZWJ, 0x2b1b], [0x1f415, ZWJ, 0x1f9ba], [0x1f43b, ZWJ, 0x2744, V], [0x2764, V, ZWJ, 0x1f525],
    [0x1f62e, ZWJ, 0x1f4a8], [0x1f441, V, ZWJ, 0x1f5e8, V], [0x1f426, ZWJ, 0x1f525], [0x1f34b, ZWJ, 0x1f7e9]]) {
    zwj.push(cp(...flag));
  }
  for (const a of [0x1f3c3, 0x1f6b6, 0x1f9ce, 0x1f46e, 0x1f477, 0x1f9d9]) for (const ta of tones) {
    for (const g of [0x2640, 0x2642]) for (const tail of [[], [ZWJ, 0x27a1, V]]) {
      zwj.push(cp(...(ta ? [a, ta] : [a]), ZWJ, g, V, ...tail));
    }
  }
  out.zwjCount = zwj.length;
  for (const p of ['RGI_Emoji', 'RGI_Emoji_ZWJ_Sequence']) runs(p + ' zwj', res[p], zwj.length, (k) => zwj[k]);
  console.log(JSON.stringify(out));
}

test('the emoji properties of strings have node\'s members (same Unicode version only)', (t) => {
  if (skipUnlessTjs(t)) return;
  if (process.versions.unicode !== ENGINE_UNICODE) {
    t.skip(`host node's Unicode is ${process.versions.unicode}, the engine's tables are ${ENGINE_UNICODE}: membership legitimately differs`);
    return;
  }
  const want = underNode(sweepProbe);
  const got = underTjs(sweepProbe);
  assert.ok(want.zwjCount > 1000 && want['RGI_Emoji zwj'].length > 10, `the ZWJ sweep found members under node (${JSON.stringify(want['RGI_Emoji zwj']).slice(0, 80)})`);
  assert.ok(want['RGI_Emoji flags'].length > 100, 'the flag sweep found members under node');
  for (const k of Object.keys(want)) {
    assert.deepStrictEqual(got[k], want[k], `${k} differs from node`);
  }
  assert.deepStrictEqual(Object.keys(got), Object.keys(want));
});

// A regexp literal is compiled when its module is, and its libregexp bytecode rides inside the serialized
// function (OP_regexp): the path every built quaude takes. The flags live in the regexp bytecode header, so a
// `v` literal must come back as `v`, with unicode matching, after the round trip.
function bytecodeProbe() {
  const src = 'const re = /^(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}\\u{FE0F})$/v; const g = /(?:)/gv;'
    + 'const fam = String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);'
    + 'globalThis.__answer = [re.flags, re.unicodeSets, re.test(fam), re.test("p{RGI_Emoji}"),'
    + ' String.fromCodePoint(0x1f600, 0x1f600).split(g).length, /[\\q{ab|c}--\\q{c}]/v.test("c")];';
  const enc = new TextEncoder();
  const bytes = tjs.engine.serialize(tjs.engine.compile(enc.encode(src), 'v-flag-literal.js'));
  const mod = tjs.engine.deserialize(bytes);
  Promise.resolve(tjs.engine.evalBytecode(mod)).then(() => {
    console.log(JSON.stringify({ answer: globalThis.__answer }));
  }, (e) => console.log(JSON.stringify({ error: String(e) })));
}

test('a v-flag regexp literal survives serialize/deserialize/evalBytecode', (t) => {
  if (skipUnlessTjs(t)) return;
  const r = underTjs(bytecodeProbe);
  assert.deepStrictEqual(r.answer, ['v', true, true, false, 2, false], JSON.stringify(r));
});
