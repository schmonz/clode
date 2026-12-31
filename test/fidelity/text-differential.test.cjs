'use strict';
// Ours vs NATIVE Bun, per consumer, exact equality. The five text consumers the bundle
// calls, each against the native it stands in for:
//   text-diff-segmenter    Bun.ant.CellSegmenter's cells (grapheme text, advance, tab bit,
//                          the style the caller PAINTS: the run's SGR keys through the
//                          bundle's own ansiCodes()/SC filter, close codes included, and
//                          the hyperlink it paints: the run's uris entry, as runWords()
//                          reads it)
//   text-diff-stringwidth  Bun.stringWidth, both ambiguousIsNarrow settings
//   text-diff-intl         Intl.Segmenter's grapheme segments
//   text-diff-sliceansi    Bun.sliceAnsi, eleven cuts of each string in columns: the edges
//                          of its first cluster, both negative forms, the whole string, and
//                          the string inside a bold run, an OSC-8 link and before an escape
//                          (scripts/lib/text-probe.cjs says which)
//   text-diff-wrapansi     Bun.wrapAnsi (task 2, Bun.wrapAnsi = native) over EVERY part below
//                          at BASIC_WRAPS (widths 1, 4, 10 x WRAP_OPTIONS, the carve's own
//                          option shapes); text-diff-wrapansi-cases runs the SAME consumer
//                          over corpusWraps() ALONE at FULL_WRAPS (every width 1-80), which
//                          lands wrap points at, before and after most of that corpus's break
//                          opportunities without either corpus having to compute any of them.
//                          The two guards share one judge() (ruling W1), parameterized by
//                          which run they read.
// Ours is bun-shim + the node-shim Intl polyfill under tjs, so the shipped code is what is
// judged; native runs the SAME probe program (scripts/lib/text-probe.cjs) inside native
// Claude's own Bun through scripts/lib/native-oracle.cjs (BUN_OPTIONS --preload).
//
// THE CORPUS, and why each part is in it:
//   every code point (0x110000, lone surrogates included)     -- the floor
//   corpusComposed    the multi-code-point cases the plan named
//   corpusCellProbes  task 4b's bun-cell probes: every measured clustering/width delta,
//                     and clusters wider than the cell's 8-bit advance (255 saturation)
//   corpusEscapes     the escape layer both native consumers put in front of the
//                     clusterer: every parser state x every two-token continuation, and
//                     clusters that span an escape. Without it the differential could not
//                     judge the layer at all.
//   corpusSliceProbes Bun.sliceAnsi's own rules: SGR and OSC 8 variety around a cut, a
//                     1-wide Prepend before each control, its scan horizon. Without it that
//                     gate stayed green with several of those rules switched off.
//   corpusLinks       OSC 8 hyperlinks (phase 4): every introducer x parameters x URI x
//                     terminator, the closes, what is NOT a link, and links opened or closed
//                     inside a cluster, across wide glyphs and SGR changes, re-opened, left
//                     open. The corpora above open links only in passing and never vary the URI.
//   emoji-test        every sequence in the pinned emoji-test.txt
//   bundle literals   the carved bundle's own non-ASCII snippets, when CLODE_PROVIDER_BIN
//                     names a provider (CI's provider-min carves; it need not run)
//   wraps             corpusWraps() (task 2): tabs at every tab-stop phase, words longer than
//                     every width, leading/trailing whitespace, `\n`/`\r\n`/empty lines, SGR
//                     runs (bold, colour, 256/truecolor, nested, bold-holding-a-colour-change,
//                     italic-holding-bold) crossing a space, OSC-8 links, wide/emoji/combining
//                     clusters and the helper's own U+E000-U+E0FF placeholder range. The
//                     corpora above never vary a WIDTH at all, so wrapAnsi is the one consumer
//                     that needed a corpus of its own to be judged.
// EACH PART HAS A FLOOR OF ITS OWN (PART_FLOORS), and a part under it makes every gate here
// BROKEN, naming the part. The one floor there was covered the whole corpus, which is 95% code
// points: the escape, slice-probe, emoji-test or bundle-literal part could have been truncated
// or emptied and the gates stayed OK, blind to exactly what those parts are there to judge.
//
// WHEN IT RUNS. Only against the native the tables were generated from (ruling R11): a
// different Bun is a different oracle, not a failure of ours, so any other version SKIPS
// and names both. The native is resolveNativeOracle() (ruling R1): CLODE_NATIVE_ORACLE,
// else the frame gate's resolver. emoji-test is a pinned UCD input; offline with a cold
// cache (test/run.mjs is offline by default) the gate SKIPS naming the file (ruling R17)
// rather than pass on part of its corpus.
const { before, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const { resolveNativeOracle, nativeVersion } = require('../../scripts/lib/native-oracle.cjs');
const { nativeIntl, intlVerdict } = require('../../scripts/lib/native-intl.cjs');
const { runNative, runOurs, compareTextResults, BASIC_WRAPS, FULL_WRAPS } = require('../../scripts/lib/text-probe.cjs');
const C = require('../../scripts/lib/text-corpus.cjs');
const ucd = require('../../scripts/lib/ucd.cjs');
const { ucdInput } = require('../lib/ucd-input.cjs');
const { UNICODE_DATA } = require('../../libexec/unicode-text.cjs');
const { tjsPath } = require('../lib/node-shim-helper.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const CORPUS_FLOOR = 0x110000;   // every code point, at minimum

// Each part's floor: its size as measured on 2026-09-25 (the 2.1.278 oracle, Unicode 17.0.0's
// emoji-test) less a small margin, so an edit that trims a corpus a little need not touch this
// table, while one that truncates or empties a part cannot hide inside the total. Code points
// are all of them, by definition. Bundle literals are required only when CLODE_PROVIDER_BIN
// names a provider (then at least one: a carve that yields none is a broken reader, not an
// empty bundle); without one the part is empty and WHAT says why.
const PART_FLOORS = {
  'code points': 0x110000,   // 1,114,112, exactly
  composed: 18,              // 19
  'cell probes': 560,        // 586
  escapes: 48000,            // 50,081
  'slice probes': 4600,      // 4,855
  links: 380,                // 395
  'emoji-test': 5000,        // 5,225
  'bundle literals': 1,      // 2,233 in the 2.1.278 carve, 2,990 in 2.1.283's; 0 without a provider
  wraps: 2100,               // 2,175 (corpusWraps(), 2026-11-20: 1,955 + the SGR 0-110 sweep)
};

let SKIP = null, STRINGS = null, NATIVE = null, OURS = null, WHAT = '', PARTS = null;
// May this native's Intl judge the uax29 profile (scripts/lib/native-intl.cjs intlVerdict)? A darwin
// native's Intl is macOS's ICU, a different oracle (INTL-FOLLOWS-BUNDLED-ICU): text-diff-intl skips,
// naming both. The same platform reporting another Unicode is STALE tables: a finding, never a skip.
let INTL_VERDICT = null;
// The SECOND run (ruling W1): corpusWraps() alone, at FULL_WRAPS (every width 1-80), judged by
// text-diff-wrapansi-cases. Shares SKIP with the main run (both need the same tjs + matching
// native precondition; the cases run does not itself need emoji-test, but before() only gets
// that far once the main run's own preconditions are already met, so there is no separate one).
let WRAP_STRINGS = null, WRAP_NATIVE = null, WRAP_OURS = null, WRAP_WHAT = '', WRAP_PARTS = null;

// The carved bundle's non-ASCII literals, or [] when no provider is named (said in WHAT).
// `required`: CLODE_PROVIDER_BIN is set, so the part must not be empty — a path that is not
// there reads as an empty part (BROKEN, naming it), never as "no provider".
function bundleLiterals() {
  const prov = process.env.CLODE_PROVIDER_BIN;
  if (!prov) return { strings: [], why: 'no CLODE_PROVIDER_BIN', required: false };
  if (!fs.existsSync(prov)) return { strings: [], why: `CLODE_PROVIDER_BIN names ${prov}, which does not exist`, required: true };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'text-diff-carve-'));
  try {
    const cli = path.join(dir, 'cli.cjs');
    const r = spawnSync(process.execPath, [path.join(REPO, 'libexec', 'extract-claude-js.cjs'), prov, cli], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`could not carve ${prov}: ${(r.stderr || '').slice(0, 400)}`);
    return { strings: C.corpusBundleLiterals(fs.readFileSync(cli, 'utf8')), why: `bundle literals from ${prov}`, required: true };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

before(async () => {
  if (!tjsPath()) { SKIP = 'no tjs engine (set CLODE_TJS): ours runs under the engine quaude ships'; return; }
  const want = UNICODE_DATA.header.nativeClaude;
  const bin = resolveNativeOracle();
  if (!bin) { SKIP = `no native claude; libexec/unicode-text.cjs was generated from ${want} (set CLODE_NATIVE_ORACLE)`; return; }
  const v = nativeVersion(bin);
  if (v !== want) {
    SKIP = `native is ${JSON.stringify(v)} but libexec/unicode-text.cjs was generated from ${JSON.stringify(want)}; `
      + 'set CLODE_NATIVE_ORACLE to that version';
    return;
  }
  INTL_VERDICT = intlVerdict(nativeIntl(bin), UNICODE_DATA.header.intl);
  const ver = UNICODE_DATA.header.unicode;
  let emoji;
  try {
    emoji = await ucdInput(ver, 'emoji-test');
  } catch (e) {
    if (!(e instanceof ucd.UcdOfflineMiss)) throw e;
    SKIP = `emoji-test ${ver} not cached and this run is offline — ${e.message}`;
    return;
  }
  const wraps = C.corpusWraps();
  const parts = [
    ['code points', C.corpusCodePoints()], ['composed', C.corpusComposed()], ['cell probes', C.corpusCellProbes()],
    ['escapes', C.corpusEscapes()], ['slice probes', C.corpusSliceProbes()], ['links', C.corpusLinks()],
    ['emoji-test', C.corpusEmojiTest(emoji)], ['wraps', wraps],
  ];
  const lit = bundleLiterals();
  parts.push(['bundle literals', lit.strings]);
  STRINGS = [].concat(...parts.map(([, s]) => s));
  PARTS = parts.map(([name, s]) => {
    if (!(name in PART_FLOORS)) throw new Error(`corpus part '${name}' has no floor in PART_FLOORS: measure it and add one`);
    return { name, count: s.length, floor: name === 'bundle literals' && !lit.required ? 0 : PART_FLOORS[name] };
  });
  WHAT = `${v} vs ours under tjs; ${parts.map(([n, s]) => `${s.length} ${n}`).join(', ')} (${lit.why})`;
  const wants = { segmenter: true, stringWidth: true, intl: true, sliceAnsi: true, wrapAnsi: BASIC_WRAPS };
  NATIVE = runNative(bin, STRINGS, wants);
  OURS = runOurs(STRINGS, wants);

  // The cases-only run: corpusWraps() ALONE, at FULL_WRAPS (every width 1-80).
  WRAP_STRINGS = wraps;
  WRAP_PARTS = [{ name: 'wraps', count: wraps.length, floor: PART_FLOORS.wraps }];
  WRAP_WHAT = `${v} vs ours under tjs; ${wraps.length} wraps (FULL_WRAPS, corpusWraps() only)`;
  WRAP_NATIVE = runNative(bin, WRAP_STRINGS, { wrapAnsi: FULL_WRAPS });
  WRAP_OURS = runOurs(WRAP_STRINGS, { wrapAnsi: FULL_WRAPS });
});

// One guard per consumer: they share their read/scan/control shapes, differing only in which
// of the probe's answers they judge (and, for the two wrapAnsi guards, which RUN they read —
// ruling W1: one judge(), parameterized by source, rather than a second copy of it). Six
// literal calls to defineGuard, one per guard, because test/lib/guards-population.cjs counts
// guards by their call sites.
const judge = (key, source = 'main') => ({
  floor: source === 'cases' ? PART_FLOORS.wraps : CORPUS_FLOOR,
  read() {
    if (SKIP) return { skip: SKIP };
    if (key === 'intl' && INTL_VERDICT && INTL_VERDICT.other) return { skip: INTL_VERDICT.other };
    if (key === 'intl' && INTL_VERDICT && INTL_VERDICT.stale) return { stale: INTL_VERDICT.stale };
    const native = source === 'cases' ? WRAP_NATIVE : NATIVE;
    const ours = source === 'cases' ? WRAP_OURS : OURS;
    if (!native[key]) return { skip: `native (${native.runtime}) has no ${key} to compare against` };
    const strings = source === 'cases' ? WRAP_STRINGS : STRINGS;
    const what = source === 'cases' ? WRAP_WHAT : WHAT;
    const parts = source === 'cases' ? WRAP_PARTS : PARTS;
    return { strings, native: { [key]: native[key] }, ours: { [key]: ours[key] }, what, parts };
  },
  // A part under its floor: nothing counts as examined (so the verdict is BROKEN, with the
  // note naming the part), because a verdict over a corpus missing a part says nothing about
  // what that part is in the corpus to judge.
  scan({ strings, native, ours, what, parts, stale }) {
    if (stale) return { examined: 0, findings: [stale], note: stale };
    const short = parts.filter((p) => p.count < p.floor);
    if (short.length) {
      const named = short.map((p) => `the ${p.name} part has ${p.count} strings, under its floor of ${p.floor}`);
      return { examined: 0, findings: named, note: `${what}; ${named.join('; ')}` };
    }
    const d = compareTextResults(strings, native, ours);
    return { examined: d.examined, findings: d.findings, note: `${what}; ${d.counts[key]} differ` };
  },
  // One string of the floor-sized corpus differs, in the shape this consumer reports. Shared
  // by both wrapAnsi guards (the brief's own control shape) — control() never reads `source`,
  // because checkControl (test/guard.cjs) never checks a guard's floor against it, so the
  // ORIGINAL CORPUS_FLOOR-sized synthetic array proves the same thing for either run.
  control() {
    const strings = new Array(CORPUS_FLOOR).fill('a');
    const SHAPES = {
      segmenter: [[['a', 1, 0, [], '']], [['a', 1, 0, [], 'http://x']]], stringWidth: [[1, 1], [2, 2]], intl: [['a'], ['', 'a']],
      sliceAnsi: [['a', '', '\x1b[1ma\x1b[22m'], ['a', 'a', '\x1b[1ma\x1b[22m']],
      wrapAnsi: [['a', 'a'], ['a', 'a\n']],
    };
    const [one, bad] = SHAPES[key];
    const nat = new Array(CORPUS_FLOOR).fill(one); const ours = nat.slice(); ours[97] = bad;
    return { strings, native: { [key]: nat }, ours: { [key]: ours }, what: 'synthetic control',
      parts: [{ name: 'synthetic', count: CORPUS_FLOOR, floor: CORPUS_FLOOR }] };
  },
});

guardTests(defineGuard({ name: 'text-diff-segmenter', ...judge('segmenter') }));
guardTests(defineGuard({ name: 'text-diff-stringwidth', ...judge('stringWidth') }));
guardTests(defineGuard({ name: 'text-diff-intl', ...judge('intl') }));
guardTests(defineGuard({ name: 'text-diff-sliceansi', ...judge('sliceAnsi') }));
guardTests(defineGuard({ name: 'text-diff-wrapansi', ...judge('wrapAnsi') }));
guardTests(defineGuard({ name: 'text-diff-wrapansi-cases', ...judge('wrapAnsi', 'cases') }));

// The per-part floor without the four-minute run: a provider whose carve yielded no literals is
// as BROKEN as an emptied escapes part, and the note names which part.
test('a corpus part under its own floor makes the gate BROKEN, naming the part', () => {
  const row = [[['a', 1, 0, [], '']]];
  const r = judge('segmenter').scan({ strings: ['a'], native: { segmenter: row }, ours: { segmenter: row }, what: 'x',
    parts: [{ name: 'code points', count: 0x110000, floor: 0x110000 }, { name: 'bundle literals', count: 0, floor: 1 }] });
  assert.strictEqual(r.examined, 0);
  assert.match(r.note, /the bundle literals part has 0 strings, under its floor of 1/);
  const ok = judge('segmenter').scan({ strings: ['a'], native: { segmenter: row }, ours: { segmenter: row }, what: 'x',
    parts: [{ name: 'bundle literals', count: 0, floor: 0 }] });
  assert.strictEqual(ok.examined, 1, 'no provider: the part is not required');
});
