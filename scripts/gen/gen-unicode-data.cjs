#!/usr/bin/env node
'use strict';
// Generate the GENERATED region of libexec/unicode-text.cjs.
//
// RULES from pinned UCD (the Unicode version native turns out to use); WIDTHS from
// native itself, per code point, under both ambiguous settings. Nothing hand-written.
// Two rule sets, because native has two clusterers (ruling R15-amended): `uax29` data at
// the version native's Intl.Segmenter REPORTS (process.versions.unicode, from a linux
// native: INTL-FOLLOWS-BUNDLED-ICU in scripts/lib/native-intl.cjs), and `*Cell` data at
// CELL_UNICODE (native Bun.ant.CellSegmenter's own clusterer) — see CELL_UNICODE below.
// A native of another platform keeps the header's intl version (its Intl is the host OS's
// ICU, a different oracle), so regenerating on darwin moves widths, never uax29's rules.
//
//   node scripts/gen/gen-unicode-data.cjs --pin VERSION                # fill missing sha256 pins (TOFU; review the diff)
//   node scripts/gen/gen-unicode-data.cjs --native BIN                 # regenerate
//   node scripts/gen/gen-unicode-data.cjs --native BIN --check         # exit 1 if regeneration would change the file
//   ... --ucd-readonly DIR   also read pinned inputs from DIR (laid out <version>/<name>.txt), READ ONLY: a copy there
//                            is used only when it matches its sha256 pin, and nothing is ever written there
//                            (scripts/lib/ucd.cjs readOnlyDir; the freshness gate hands it the suite's named input)
//
// Exit status: 0 written / fresh, 1 --check found the region stale, 2 a refusal (an
// unverified input, a native that did not answer, a width shape the table cannot encode),
// 3 offline (CLODE_OFFLINE=1) with a pinned UCD input not yet in the cache.
//
// Plain CommonJS over fs/path/crypto.createHash/child_process.spawnSync only — the APIs
// libexec/node-shim provides — so this runs under tjs as well as Node. Node is only ever
// the oracle HOST, never required.
const fs = require('node:fs');
const path = require('node:path');
const { runInNative, nativeVersion } = require('../lib/native-oracle.cjs');
const ucd = require('../lib/ucd.cjs');
const { INTL_PLATFORM, nativeIntl, versionKey, compareVersions } = require('../lib/native-intl.cjs');
const { clodeCacheDir } = require('../../libexec/clode-paths.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const TARGET = path.join(REPO, 'libexec', 'unicode-text.cjs');
const BEGIN = '// BEGIN GENERATED unicode-data';
const END = '// END GENERATED unicode-data';
const CODE_POINTS = 0x110000;
const CHUNK = 0x10000;                   // one native launch per plane: 17 launches
const GCB = { Other: 0, CR: 1, LF: 2, Control: 3, Extend: 4, ZWJ: 5, Regional_Indicator: 6, Prepend: 7, SpacingMark: 8, L: 9, V: 10, T: 11, LV: 12, LVT: 13 };
const INCB = { Linker: 1, Consonant: 2, Extend: 3 };
const GENERATOR_SHA = ucd.sha256Text(fs.readFileSync(__filename, 'utf8'));

// The Unicode version of native CellSegmenter's CLUSTERER data (its Grapheme_Cluster_Break,
// Indic_Conjunct_Break and Extended_Pictographic tables), which is NOT the version its
// widths track. Measured 2026-09-24 against 2.1.278 (Bun 1.4.3): thirteen join templates
// (`a X`, `X a`, `1100 X`, `X 1161`, `X 11A8`, `X 0308`, `1F1E6 X`, `1F600 ZWJ X`,
// `X 1F3FB`, `0915 094D X`, `0915 X 0915`, `0915 094D X 0915`, `1F600 X ZWJ 1F600`, each
// closed by U+0903 so the cluster has width) run over EVERY code point X, against the
// `bun-cell` rules (a scratch prototype of libexec/unicode-text.cjs's, with the other
// deltas in place) over each pinned version's tables, one table's version varied at a
// time: 16.0.0 matches all 13 x 1,112,064 exactly; 17.0.0 GCB misses 42 code points per template
// (U+1ACF.., Extend only since 17.0), 17.0.0 InCB 671 + 14 (Myanmar, Khmer, Balinese ...
// get no GB9c join), 17.0.0 ExtPict 689 (U+2701, U+2605 ... are still pictographic);
// 15.1.0 GCB misses 51 and 15.1.0 InCB 1303. So the cell tables come from 16.0.0 and no
// guess is involved: a version that matched nothing would have stopped the work.
// scripts/ci/cell-profile-diff.cjs re-measures it (its `sweep` corpus) on every run.
const CELL_UNICODE = '16.0.0';

// Per-code-point width from native: the CellSegmenter advance of the one-code-point
// string (0 when it produced no cell), under ambiguousIsNarrow true and false. Lone
// surrogates go in as the one UTF-16 unit they are. `substitute: []` so the bidi
// controls report their own width, not U+FFFD's.
//
// A third answer per code point, `base`: the advance of `X U+0903 U+0903 U+0903 U+200D`
// when native makes it ONE cell, else -1. Its code points sum to at least 3 (each U+0903
// is 1 wide), so a 2 means native capped it the way it caps an emoji ZWJ sequence — X is
// an emoji WIDTH BASE (libexec/unicode-text.cjs WIDTH-EMOJI-BASE). The override
// `emoji-not-width-base` is read from this, never typed.
const WIDTH_PROBE = String.raw`
  const mk = (amb) => new Bun.ant.CellSegmenter({ ambiguousIsNarrow: amb, substitute: [],
    screen: { widthMask: 3, narrow: 0, wide: 1, spacerTail: 2, spacerHead: 3, emptyCharIndex: 0, spacerCharIndex: 1, emptyWord: 0, tabWidth: 8 } });
  const a = mk(true), b = mk(false);
  const cells = new Int32Array(64), runs = new Int32Array(64);
  const out = [];
  for (let cp = input.lo; cp <= input.hi; cp++) {
    const s = (cp >= 0xd800 && cp <= 0xdfff) ? String.fromCharCode(cp) : String.fromCodePoint(cp);
    const na = a.segment(s, cells, runs, false); const wa = na > 0 ? (cells[1] & 255) : 0;
    const nb = b.segment(s, cells, runs, false); const wb = nb > 0 ? (cells[1] & 255) : 0;
    const t = s + '\u0903\u0903\u0903\u200d';
    const nt = a.segment(t, cells, runs, false); const wt = (nt === 1 && a.graphemes[cells[0]] === t) ? (cells[1] & 255) : -1;
    out.push(wa, wb, wt);
  }
  return { bun: Bun.version, out };
`;

const hexCp = (cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');

function nativeWidths(bin) {
  const narrow = new Uint8Array(CODE_POINTS); const wide = new Uint8Array(CODE_POINTS);
  const base = new Int16Array(CODE_POINTS);
  let bun = '';
  for (let lo = 0; lo < CODE_POINTS; lo += CHUNK) {
    const hi = lo + CHUNK - 1;
    const r = runInNative(bin, WIDTH_PROBE, { input: { lo, hi }, timeoutMs: 600000 });
    // A short answer would leave the rest of the plane at width 0 — a table that looks
    // complete and is not. Refuse instead.
    if (!r || !Array.isArray(r.out) || r.out.length !== 3 * CHUNK) {
      throw new Error(`native answered ${r && Array.isArray(r.out) ? r.out.length : 'nothing'} widths for `
        + `${hexCp(lo)}..${hexCp(hi)}, expected ${3 * CHUNK}; refusing to generate from a partial probe`);
    }
    bun = r.bun;
    for (let i = 0; i < r.out.length; i += 3) { narrow[lo + i / 3] = r.out[i]; wide[lo + i / 3] = r.out[i + 1]; base[lo + i / 3] = r.out[i + 2]; }
  }
  return { narrow, wide, base, bun };
}

// Run-length encode a per-code-point array into flat [lo, hi, value, ...], keeping only
// the runs whose value `keep` accepts.
function toRanges(arr, keep) {
  const out = [];
  let lo = 0;
  for (let cp = 1; cp <= arr.length; cp++) {
    if (cp === arr.length || arr[cp] !== arr[lo]) {
      if (keep(arr[lo])) out.push(lo, cp - 1, arr[lo]);
      lo = cp;
    }
  }
  return out;
}

// The same for a 0/1 membership array, as flat [lo, hi, ...] (no value column).
function toSpans(arr) { return toRanges(arr, (v) => v !== 0).filter((_, i) => i % 3 !== 2); }

// Controller ruling R5 (phase 3): the table stores ONE width (the ambiguousIsNarrow one)
// plus an "ambiguous" flag meaning "1 when narrow, 2 when wide". A code point whose two
// widths differ any other way cannot be represented, so refuse rather than write a table
// that silently answers 2 for it.
function ambiguousFrom(narrow, wide) {
  const amb = new Uint8Array(narrow.length);
  const bad = [];
  for (let c = 0; c < narrow.length; c++) {
    if (narrow[c] === wide[c]) continue;
    if (narrow[c] === 1 && wide[c] === 2) { amb[c] = 1; continue; }
    bad.push(c);
  }
  if (bad.length) {
    throw new Error(`${bad.length} code point(s) have a narrow/wide width pair the table cannot encode `
      + `(only 1 -> 2 is representable): ${bad.slice(0, 20).map((c) => `${hexCp(c)} narrow ${narrow[c]} wide ${wide[c]}`).join(', ')}`
      + (bad.length > 20 ? `, ... ${bad.length - 20} more` : ''));
  }
  return amb;
}

// Controller ruling R6: "assigned" = covered by an explicit EastAsianWidth.txt line.
// parseRanges skips the `# @missing` default lines, so a code point only a default covers
// (every unassigned CJK plane defaults to W) stays unassigned here.
function eawAssigned(eawText) {
  const a = new Uint8Array(CODE_POINTS);
  for (const [lo, hi] of ucd.parseRanges(eawText)) for (let c = lo; c <= hi; c++) a[c] = 1;
  return a;
}

// UCD's own width prediction, used ONLY to choose the version; the table's widths are
// native's. Ambiguous (A) predicts 1, so it is compared against the ambiguousIsNarrow
// widths; comparing the wide-ambiguous widths would add every A code point to every count.
function eawPredicted(eawText, emojiText) {
  const w = new Uint8Array(CODE_POINTS).fill(1);
  for (const [lo, hi, v] of ucd.parseRanges(eawText)) if (v === 'W' || v === 'F') for (let c = lo; c <= hi; c++) w[c] = 2;
  for (const [lo, hi, v] of ucd.parseRanges(emojiText)) if (v === 'Emoji_Presentation') for (let c = lo; c <= hi; c++) w[c] = 2;
  return w;
}

// Counted over printable code points (>= U+0020) native gives a nonzero width: the
// prediction has no notion of zero width, so a zero-width answer is not a version signal.
function widthDisagreements(pred, nat, assigned) {
  let a = 0; let u = 0;
  const assignedCodePoints = [];
  for (let cp = 0x20; cp < nat.length; cp++) {
    if (nat[cp] === 0 || pred[cp] === nat[cp]) continue;
    if (assigned[cp]) { a++; assignedCodePoints.push(cp); } else u++;
  }
  return { total: a + u, assigned: a, unassigned: u, assignedCodePoints };
}

// Class name -> number, refusing a name the table does not know (a new UCD value would
// otherwise land silently as 0, i.e. Other / no InCB).
function mapValues(ranges, table, what) {
  const arr = new Uint8Array(CODE_POINTS);
  for (const [lo, hi, v] of ranges) {
    if (!Object.prototype.hasOwnProperty.call(table, v)) throw new Error(`${what}: unknown value ${JSON.stringify(v)} at ${hexCp(lo)}; the generator's class table needs it first`);
    for (let c = lo; c <= hi; c++) arr[c] = table[v];
  }
  return arr;
}

// Expand a flat range table back to per-code-point values, so --check can NAME the code
// points a regeneration would move instead of only saying "stale".
// `absent` is the value a code point no range covers: 1 for `width` (only non-1 widths are
// stored), 0 for every other table.
function fromRanges(flat, stride, absent = 0) {
  const arr = new Uint8Array(CODE_POINTS).fill(absent);
  for (let i = 0; i < flat.length; i += stride) for (let c = flat[i]; c <= flat[i + 1]; c++) arr[c] = stride === 3 ? flat[i + 2] : 1;
  return arr;
}

const TABLES = { gcb: [3, 0], incb: [3, 0], extPict: [2, 0], extPictWidth: [2, 0], width: [3, 1], ambiguous: [2, 0],   // [stride, absent]
  emoji: [2, 0], gcbCell: [3, 0], incbCell: [3, 0], extPictCell: [2, 0], cc: [2, 0], emojiModifier: [2, 0], emojiModifierBase: [2, 0] };

// One emoji-data property as a 0/1 membership array.
function propertySet(text, name) {
  const arr = new Uint8Array(CODE_POINTS);
  for (const [lo, hi, v] of ucd.parseRanges(text)) if (v === name) for (let c = lo; c <= hi; c++) arr[c] = 1;
  return arr;
}

// The named override WIDTH-EMOJI-BASE needs: the Emoji code points native does NOT treat
// as an emoji width base, read from the `base` probe (see WIDTH_PROBE). Measured
// 2026-09-24 against 2.1.278: 18 of the Emoji code points — the twelve ASCII keycap bases,
// U+00A9, U+00AE, U+3030, U+303D, U+3297, U+3299 — come back as the plain sum
// (`00A9 0903 0903 0903 200D` is 4, `203C 0903 0903 0903 200D` is 2). No rule over the
// pinned properties separates U+00A9 from U+203C or U+3030 from U+1F202 (same Emoji,
// Extended_Pictographic, Emoji_Presentation and East_Asian_Width values), so this is a
// residual, and it is native's own answer, not a typed list.
//
// Every Emoji code point must come back as ONE cell (U+0903 is a SpacingMark, which joins
// anything but a control): -1 means the probe no longer measures what it says, so refuse
// rather than file the code point under the override.
function emojiNotWidthBase(emoji, base) {
  const out = new Uint8Array(CODE_POINTS);
  const broken = [];
  for (let c = 0; c < CODE_POINTS; c++) {
    if (!emoji[c]) continue;
    if (base[c] < 0) broken.push(c);
    else if (base[c] !== 2) out[c] = 1;
  }
  if (broken.length) {
    throw new Error(`${broken.length} Emoji code point(s) did not come back as one cell from the width-base probe `
      + `(X U+0903 U+0903 U+0903 U+200D): ${broken.slice(0, 20).map(hexCp).join(', ')}; refusing to derive emoji-not-width-base`);
  }
  return out;
}

function describeDrift(was, now) {
  const lines = [];
  if (!was) return ['the current region holds no UNICODE_DATA'];
  if (JSON.stringify(was.header) !== JSON.stringify(now.header)) {
    for (const k of new Set([...Object.keys(was.header || {}), ...Object.keys(now.header)])) {
      const a = JSON.stringify((was.header || {})[k]); const b = JSON.stringify(now.header[k]);
      if (a !== b) lines.push(`header.${k}: ${a} -> ${b}`);
    }
  }
  for (const [name, [stride, absent]] of Object.entries(TABLES)) {
    if (JSON.stringify(was[name]) === JSON.stringify(now[name])) continue;
    const a = fromRanges(was[name] || [], stride, absent); const b = fromRanges(now[name] || [], stride, absent);
    const moved = [];
    for (let c = 0; c < CODE_POINTS; c++) if (a[c] !== b[c]) moved.push(c);
    lines.push(`${name}: ${moved.length} code point(s) change: `
      + moved.slice(0, 20).map((c) => `${hexCp(c)} ${a[c]} -> ${b[c]}`).join(', ') + (moved.length > 20 ? ', ...' : ''));
  }
  if (JSON.stringify(was.overrides) !== JSON.stringify(now.overrides)) lines.push('overrides change');
  return lines;
}

function currentData(src) {
  const a = src.indexOf('const UNICODE_DATA = ');
  if (a < 0) return null;
  const b = src.indexOf(';\n', a);
  try { return JSON.parse(src.slice(a + 'const UNICODE_DATA = '.length, b)); } catch { return null; }
}

// The pinned inputs the uax29 profile's tables (and its GraphemeBreakTest conformance) read.
const INTL_INPUTS = ['GraphemeBreakProperty', 'DerivedCoreProperties', 'emoji-data', 'GraphemeBreakTest'];

// The UAX #29 revision libexec/unicode-text.cjs's rules implement, read from its SOURCE (a broken
// generated region must not stop the generator that repairs it).
function rulesThrough(src) {
  const m = /^const UAX29_RULES_THROUGH = '(\d+\.\d+\.\d+)';/m.exec(src);
  if (!m) throw new Error('libexec/unicode-text.cjs declares no UAX29_RULES_THROUGH');
  return m[1];
}

// Which Unicode version uax29's tables are generated at: the one a linux native's Intl reports
// (INTL-FOLLOWS-BUNDLED-ICU); a native of another platform keeps the current header's. Refused:
// a version not pinned (a new Unicode needs its inputs first), and a version past the rules
// libexec/unicode-text.cjs implements. THE TABLE-VERSION CHECK: a Unicode release can change a
// RULE, not only data (UAX #29 rev 49, for 18.0, rewrote GB9c), and tables at a version whose
// rules were never read pass every row the old and new rules share and fail only the rest.
function chooseIntl(n, header, pins, through) {
  let intl;
  if (n.platform === INTL_PLATFORM) intl = { unicode: versionKey(n.unicode), icu: n.icu, platform: n.platform };
  else if (header && header.intl && header.intl.platform === INTL_PLATFORM) {
    intl = { unicode: header.intl.unicode, icu: header.intl.icu, platform: header.intl.platform,
      kept: `kept from the header: this native's Intl is ${n.platform}'s ICU ${n.icu} (Unicode ${n.unicode}), a different oracle` };
  } else {
    throw new Error(`uax29's tables follow a ${INTL_PLATFORM} native's Intl (INTL-FOLLOWS-BUNDLED-ICU), and this native is ${n.platform} `
      + `with no ${INTL_PLATFORM} intl version in the current header to keep: generate once with a ${INTL_PLATFORM} native`);
  }
  if (!pins[intl.unicode]) {
    throw new Error(`native's Intl tracks Unicode ${intl.unicode}, which scripts/gen/unicode-inputs.json does not pin: add it and run --pin ${intl.unicode}`);
  }
  if (compareVersions(intl.unicode, through) > 0) {
    throw new Error(`native's Intl tracks Unicode ${intl.unicode}, past UAX29_RULES_THROUGH ${through} in libexec/unicode-text.cjs: read `
      + 'UAX #29\'s Modifications for every revision since, implement any rule change in graphemeBoundaries, then raise it');
  }
  return intl;
}

async function pinVersion(version, o) {   // TOFU pinning, one version, reviewed in the diff
  const all = ucd.pins();
  if (!all[version]) throw new Error(`no version ${version} in scripts/gen/unicode-inputs.json`);
  for (const [name, pin] of Object.entries(all[version])) {
    if (pin.sha256) continue;
    const dest = path.join(o.cacheDir, version, `${name}.txt`);
    await ucd.download(pin.url, dest, { offline: o.offline });
    pin.sha256 = ucd.sha256Text(fs.readFileSync(dest, 'utf8'));
    process.stdout.write(`pinned ${version}/${name} ${pin.sha256}\n`);
  }
  fs.writeFileSync(ucd.PINS, JSON.stringify(all, null, 2) + '\n');
}

async function main(argv, env = process.env) {
  const o = { cacheDir: path.join(clodeCacheDir(env), 'unicode'), offline: env.CLODE_OFFLINE === '1' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--native') o.native = argv[++i];
    else if (argv[i] === '--pin') o.pin = argv[++i];
    else if (argv[i] === '--check') o.check = true;
    else if (argv[i] === '--ucd-readonly') { o.readOnlyDir = argv[++i]; if (!o.readOnlyDir) throw new Error('--ucd-readonly needs a directory'); }
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (o.pin) { await pinVersion(o.pin, o); return 0; }
  if (!o.native) throw new Error('usage: gen-unicode-data.cjs --native BIN [--check] | --pin VERSION');

  // Every version's width inputs BEFORE the native probe, so an offline cache miss or an
  // unverified pin refuses at once instead of after 17 native launches.
  const versions = Object.keys(ucd.pins());
  const choice = {};
  for (const ver of versions) {
    choice[ver] = { eaw: await ucd.fetchVerified(ver, 'EastAsianWidth', o), emoji: await ucd.fetchVerified(ver, 'emoji-data', o) };
  }
  // The `bun-cell` clusterer's data, from CELL_UNICODE (measured above) — fetched here, before
  // the probe, for the same reason. Cc comes from DerivedGeneralCategory because
  // CC-CONTROLS-ONLY needs it: native applies GB4/GB5 to Cc alone, and
  // GraphemeBreakProperty's Control class is wider than Cc.
  const cellPins = ucd.pins()[CELL_UNICODE];
  const cellUsed = {};
  const cellText = {};
  for (const name of ['GraphemeBreakProperty', 'DerivedCoreProperties', 'emoji-data', 'DerivedGeneralCategory']) {
    cellText[name] = await ucd.fetchVerified(CELL_UNICODE, name, o);
    cellUsed[name] = cellPins[name].sha256;
  }
  const nat = nativeWidths(o.native);

  // Choose the Unicode version whose EAW+Emoji_Presentation prediction disagrees with
  // native's widths the least. Data-driven; no sentinel code points guessed. Measured
  // 2026-09-24 against 2.1.278 (Bun 1.4.3): 15.1.0 382, 16.0.0 184, 17.0.0 27 — and
  // 17.0.0's 27 are the same in every version (the 26 Regional Indicators are 1 alone,
  // U+20E3 COMBINING ENCLOSING KEYCAP is 2 alone), so they say nothing about the version.
  // The counts are recorded in the header, split per controller ruling R6, so a Bun bump
  // that moves them shows up in the freshness gate's diff.
  const counts = {};
  let best = null;
  for (const ver of versions) {
    const { eaw, emoji } = choice[ver];
    const d = widthDisagreements(eawPredicted(eaw, emoji), nat.narrow, eawAssigned(eaw));
    counts[ver] = { total: d.total, assigned: d.assigned, unassigned: d.unassigned };
    process.stdout.write(`unicode ${ver}: ${d.total} width disagreements with native (${d.assigned} assigned, ${d.unassigned} unassigned)\n`);
    if (!best || d.total < best.total) best = { ver, ...d };
  }
  const ver = best.ver;

  // uax29's rule tables, at the Unicode version native's Intl.Segmenter reports (see the
  // header). Not the width version: on 2.1.330 they part (widths 17.0.0, linux Intl 18.0).
  const cur = fs.readFileSync(TARGET, 'utf8');
  const intl = chooseIntl(nativeIntl(o.native), (currentData(cur) || {}).header, ucd.pins(), rulesThrough(cur));
  process.stdout.write(`intl: Unicode ${intl.unicode} (ICU ${intl.icu}, ${intl.platform})${intl.kept ? ` — ${intl.kept}` : ''}\n`);
  const intlUsed = {};
  for (const name of INTL_INPUTS) { await ucd.fetchVerified(intl.unicode, name, o); intlUsed[name] = ucd.pins()[intl.unicode][name].sha256; }
  const gcb = mapValues(ucd.parseRanges(await ucd.fetchVerified(intl.unicode, 'GraphemeBreakProperty', o)), GCB, `GraphemeBreakProperty ${intl.unicode}`);
  const incb = mapValues(ucd.parseRanges(await ucd.fetchVerified(intl.unicode, 'DerivedCoreProperties', o), 'InCB'), INCB, `InCB ${intl.unicode}`);
  const intlExt = propertySet(await ucd.fetchVerified(intl.unicode, 'emoji-data', o), 'Extended_Pictographic');
  const emojiText = await ucd.fetchVerified(ver, 'emoji-data', o);
  const ext = propertySet(emojiText, 'Extended_Pictographic');
  const emoji = propertySet(emojiText, 'Emoji');
  const amb = ambiguousFrom(nat.narrow, nat.wide);
  // Verify every pinned input of the chosen version, including the two test corpora
  // Task 4 reads (GraphemeBreakTest, emoji-test), so the header's hashes are all proven.
  const pinsUsed = {};
  for (const [name, p] of Object.entries(ucd.pins()[ver])) { await ucd.fetchVerified(ver, name, o); pinsUsed[name] = p.sha256; }

  const gcbCell = mapValues(ucd.parseRanges(cellText.GraphemeBreakProperty), GCB, `GraphemeBreakProperty ${CELL_UNICODE}`);
  const incbCell = mapValues(ucd.parseRanges(cellText.DerivedCoreProperties, 'InCB'), INCB, `InCB ${CELL_UNICODE}`);
  const cc = new Uint8Array(CODE_POINTS);
  for (const [lo, hi, v] of ucd.parseRanges(cellText.DerivedGeneralCategory)) if (v === 'Cc') for (let c = lo; c <= hi; c++) cc[c] = 1;
  const notBase = emojiNotWidthBase(emoji, nat.base);
  const nativeClaude = nativeVersion(o.native);

  const data = {
    header: { unicode: ver, ucdSha256: pinsUsed, nativeClaude, nativeBun: nat.bun,
      versionChoice: counts, generatorSha256: GENERATOR_SHA,
      intl: { unicode: intl.unicode, icu: intl.icu, platform: intl.platform, ucdSha256: intlUsed,
        why: 'native Intl.Segmenter (the uax29 profile) is ICU ' + intl.icu + ' on ' + intl.platform + ', where Bun bundles it, '
          + 'and reports Unicode ' + intl.unicode + ' (process.versions.unicode); see INTL-FOLLOWS-BUNDLED-ICU in scripts/lib/native-intl.cjs' },
      cell: { unicode: CELL_UNICODE, ucdSha256: cellUsed,
        why: 'native Bun.ant.CellSegmenter clusters with Unicode ' + CELL_UNICODE + ' GCB/InCB/ExtPict while its widths track '
          + ver + ': 13 join templates over every code point match ' + CELL_UNICODE + ' and no other pinned version '
          + '(measured 2026-09-24; see CELL_UNICODE in scripts/gen/gen-unicode-data.cjs)' } },
    gcb: toRanges(gcb, (v) => v !== 0),
    incb: toRanges(incb, (v) => v !== 0),
    extPict: toSpans(intlExt),
    extPictWidth: toSpans(ext),
    width: toRanges(nat.narrow, (v) => v !== 1),     // absent = width 1
    ambiguous: toSpans(amb),
    emoji: toSpans(emoji),
    gcbCell: toRanges(gcbCell, (v) => v !== 0),
    incbCell: toRanges(incbCell, (v) => v !== 0),
    extPictCell: toSpans(propertySet(cellText['emoji-data'], 'Extended_Pictographic')),
    cc: toSpans(cc),
    emojiModifier: toSpans(propertySet(cellText['emoji-data'], 'Emoji_Modifier')),
    emojiModifierBase: toSpans(propertySet(cellText['emoji-data'], 'Emoji_Modifier_Base')),
    overrides: [
      { name: 'emoji-not-width-base', spans: toSpans(notBase),
        evidence: 'Emoji (emoji-data ' + ver + ') code points whose `X U+0903 U+0903 U+0903 U+200D` native '
          + nativeClaude + ' does not cap at 2, read per code point by this generator (WIDTH_PROBE `base`); '
          + 'measured 2026-09-24: U+00A9 gives 4 where U+203C gives 2' },
    ],
  };
  const region = `${BEGIN}\n// DO NOT EDIT. Regenerate: node scripts/gen/gen-unicode-data.cjs --native <claude ${data.header.nativeClaude}>\n`
    + `const UNICODE_DATA = ${JSON.stringify(data)};\n${END}`;
  const a = cur.indexOf(BEGIN); const b = cur.indexOf(END);
  if (a < 0 || b < 0) throw new Error(`${TARGET} lacks the GENERATED markers`);
  const next = cur.slice(0, a) + region + cur.slice(b + END.length);
  if (o.check) {
    if (next !== cur) {
      process.stdout.write('unicode-data: STALE — regeneration changes libexec/unicode-text.cjs\n'
        + describeDrift(currentData(cur), data).map((l) => `  ${l}\n`).join(''));
      return 1;
    }
    process.stdout.write('unicode-data: fresh\n'); return 0;
  }
  fs.writeFileSync(TARGET, next);
  process.stdout.write(`unicode-data: wrote ${TARGET} (unicode ${ver}, ${data.header.nativeClaude})\n`);
  return 0;
}

// A refusal is 2; an offline cache miss is 3 (see the header), so a caller can tell "this
// run could not look" from "this run looked and refused".
function exitCodeFor(e) { return e && e.name === 'UcdOfflineMiss' ? 3 : 2; }

module.exports = { CELL_UNICODE, chooseIntl, rulesThrough, propertySet, emojiNotWidthBase, toRanges, toSpans, ambiguousFrom, eawAssigned, eawPredicted, widthDisagreements, mapValues, fromRanges, describeDrift, main, exitCodeFor };

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { process.stderr.write(`gen-unicode-data: ${e.message}\n`); process.exit(exitCodeFor(e)); });
}
