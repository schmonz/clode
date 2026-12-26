'use strict';
// Characterization: the node-shim Intl polyfill (modules/intl.cjs) under tjs.
// quickjs-ng ships no Intl, so the bundle's `new Intl.NumberFormat(...)` was
// `new undefined(...)` → TypeError "not a function" the instant the interactive
// TUI rendered token counts. These lock the en-US output shapes the bundle uses,
// and (for NumberFormat, the crash site) assert parity with host node.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { skipUnlessTjs, LOADER, tjsPath } = require('./node-shim-helper.cjs');

function fixture(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-intl-'));
  const f = path.join(dir, 'fx.cjs');
  fs.writeFileSync(f, body);
  return f;
}
function runTjs(f) {
  const r = spawnSync(tjsPath(), ['run', LOADER, f], { encoding: 'utf8', timeout: 20000 });
  return (r.stdout || '').trim();
}
function runNode(f) {
  const r = spawnSync(process.execPath, [f], { encoding: 'utf8', timeout: 20000 });
  return (r.stdout || '').trim();
}

// The exact NumberFormat calls the 2.1.204 bundle makes (compact token counts,
// grouped standard). These are the crash site — assert node parity.
const NUMBER_FIXTURE = `
  const out = [];
  const cases = [
    [12345, { notation: 'compact', maximumFractionDigits: 1 }],
    [1234567, { notation: 'compact', maximumFractionDigits: 1 }],
    [999, { notation: 'compact', maximumFractionDigits: 1 }],
    [1000000, { notation: 'compact', maximumFractionDigits: 1, minimumFractionDigits: 1 }],
    [1234.5, {}],
    [1234567.89, { maximumFractionDigits: 0 }],
    [0.5, { minimumFractionDigits: 2 }],
  ];
  for (const [n, o] of cases) out.push(new Intl.NumberFormat('en-US', o).format(n));
  console.log(JSON.stringify(out));
`;

test('Intl.NumberFormat under tjs matches host node for the bundle option shapes', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(NUMBER_FIXTURE);
  const tjsOut = runTjs(f);
  const nodeOut = runNode(f);
  assert.strictEqual(tjsOut, nodeOut, `tjs=${tjsOut} node=${nodeOut}`);
  assert.deepStrictEqual(JSON.parse(tjsOut), ['12.3K', '1.2M', '999', '1.0M', '1,234.5', '1,234,568', '0.50']);
});

test('Intl legacy constructors are callable without `new` (matches node) — the TUI crash', (t) => {
  if (skipUnlessTjs(t)) return;
  // ECMA-402: Collator/NumberFormat/DateTimeFormat work WITHOUT `new` (web-compat);
  // the newer ones REQUIRE `new`. The bundle's TUI does `Intl.DateTimeFormat(...)`
  // with no `new`, and an ES6 `class` threw "class constructors must be invoked with
  // 'new'", crashing the interactive turn. Assert node-parity on both call forms.
  const f = fixture(`
    const out = {};
    for (const k of ['DateTimeFormat','NumberFormat','Collator']) {
      const C = Intl[k];
      const wn = new C('en-US'), nn = C('en-US');
      out[k] = { withNew: typeof (wn.format||wn.compare)==='function',
                 noNew: typeof (nn.format||nn.compare)==='function',
                 inst: (wn instanceof C) && (nn instanceof C) };
    }
    for (const k of ['Segmenter','RelativeTimeFormat','DisplayNames','Locale']) {
      try { Intl[k](['en']); out[k+'_noNew']='NO-THROW'; } catch { out[k+'_noNew']='throws'; }
    }
    console.log(JSON.stringify(out));
  `);
  const tjsOut = runTjs(f);
  const nodeOut = runNode(f);
  assert.strictEqual(tjsOut, nodeOut, `tjs=${tjsOut} node=${nodeOut}`);
  const o = JSON.parse(tjsOut);
  for (const k of ['DateTimeFormat', 'NumberFormat', 'Collator']) {
    assert.deepStrictEqual(o[k], { withNew: true, noNew: true, inst: true }, k);
  }
  for (const k of ['Segmenter', 'RelativeTimeFormat', 'DisplayNames', 'Locale']) {
    assert.strictEqual(o[k + '_noNew'], 'throws', k);
  }
});

// Date.prototype.toLocaleString / toLocaleDateString / toLocaleTimeString and
// Number.prototype.toLocaleString are DEFINED by ECMA-402 as DateTimeFormat and
// NumberFormat. quickjs's own ignore both arguments, so under quaude 2.1.330's
// CronCreate answered "Next run: 01/01/2027 02:59:00am" where native says "Jan 1
// 2:59am" (test/fidelity/tools-local.test.cjs), and every cost line lost its
// grouping and fixed decimals. The cases are the bundle's own shapes; the
// reference is NATIVE BUN's ICU, recorded (intl-locale-native.json) so the tjs
// side is judged on every box, and re-measured wherever native is present, so a
// moved native shows here rather than as a stale record. Native, not host node:
// they differ ("Jan 1 at 2:59 AM" vs node's "Jan 1, 2:59 AM").
const LOCALE_CASES = require('./fixtures/intl-locale-cases.cjs');
// Native's ICU is the platform's: Apple's on macOS ("Jan 1 at 2:59 AM"), Bun's own elsewhere ("Jan 1, 2:59 AM"), and
// those 13 date-time joins are the only difference (measured 2026-11-21, darwin-arm64 and linux-x64-musl; intl.cjs
// DATE_TIME_AT). Each platform is judged against its own native; every non-darwin platform against Linux's record
// (Windows and the BSDs carry Bun's ICU too; unmeasured there).
const LOCALE_NATIVE = process.platform === 'darwin'
  ? require('./fixtures/intl-locale-native.json') : require('./fixtures/intl-locale-native-linux.json');
const LOCALE_RECORD = process.platform === 'darwin' ? 'intl-locale-native.json' : 'intl-locale-native-linux.json';
const LOCALE_TZ = 'America/New_York';

test('Date and Number toLocale*String under tjs answer as native Bun does, row for row', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`console.log(JSON.stringify((${LOCALE_CASES.toString()})()));`);
  const r = spawnSync(tjsPath(), ['run', LOADER, f], { encoding: 'utf8', timeout: 20000, env: { ...process.env, TZ: LOCALE_TZ } });
  let got;
  try { got = JSON.parse(r.stdout); } catch { assert.fail(`tjs printed no answer (exit ${r.status}): ${(r.stdout || '').slice(0, 300)} ${(r.stderr || '').slice(0, 600)}`); }
  const diffs = LOCALE_NATIVE.map((n, i) => (n === got[i] ? null : `native: ${n}\n   tjs: ${got[i]}`)).filter(Boolean);
  assert.strictEqual(got.length, LOCALE_NATIVE.length, 'one answer per recorded row');
  assert.deepStrictEqual(diffs, [], `${diffs.length} row(s) differ from native:\n${diffs.join('\n')}`);
});

// WINDOWS: native Bun ignores TZ there. CI 51876838248 (2.1.337): 15 rows differed, and they are exactly the 15 the same
// cases give with the process in UTC, the runner's own zone ("timeZone":"UTC" read 2:59 AM where the record says 7:59 AM).
// So on Windows the TZ run is held to the rows no zone can move, and every row is held to the record by the run that names
// its zone in each call, which every platform also answers.
const NATIVE_HONOURS_TZ = process.platform !== 'win32';
const ROWS_PER_DATE = 19;
// The first three dates are built from local wall-clock fields, so only a row that names UTC depends on the zone; the
// fourth is an instant, so every row of it does.
const zoneMovesRow = (row, i) => /"timeZone":"UTC"/.test(row) || (i >= 3 * ROWS_PER_DATE && i < 4 * ROWS_PER_DATE);
const RE_RECORD = `native moved: re-record test/fixtures/${LOCALE_RECORD} and review each row`;
function nativeForLocale(t) {
  const { resolveNativeOracle, runInNative } = require('../scripts/lib/native-oracle.cjs');
  const bin = resolveNativeOracle();
  if (!bin) { t.skip('no native claude (CLODE_NATIVE_ORACLE / CLODE_NATIVE_CLAUDE / the pinned CLODE_PROVIDER_BIN)'); return null; }
  return (program, opts) => runInNative(bin, program, opts);
}

test('native Bun still answers the toLocale*String cases as recorded', (t) => {
  const native = nativeForLocale(t);
  if (!native) return;
  const comparable = (rows) => (NATIVE_HONOURS_TZ ? rows : rows.filter((_, i) => !zoneMovesRow(LOCALE_NATIVE[i], i)));
  const got = native(`return (${LOCALE_CASES.toString()})();`, { tz: LOCALE_TZ });
  assert.strictEqual(got.length, LOCALE_NATIVE.length, 'one answer per recorded row');
  assert.deepStrictEqual(comparable(got), comparable(LOCALE_NATIVE), RE_RECORD);
});

test('native Bun answers every recorded row when each call names the zone, whatever the process zone', (t) => {
  const native = nativeForLocale(t);
  if (!native) return;
  const got = native(`return (${LOCALE_CASES.toString()})(${JSON.stringify(LOCALE_TZ)});`, { tz: 'UTC' });
  assert.deepStrictEqual(got, LOCALE_NATIVE, RE_RECORD);
});

test('native Bun reads its zone from TZ, except on Windows', (t) => {
  const native = nativeForLocale(t);
  if (!native) return;
  // two zones, so that the machine's own zone being one of them cannot pass for an answer
  const offset = (tz) => native('return new Date(Date.UTC(2027, 0, 1)).getTimezoneOffset();', { tz });
  const got = [offset('America/New_York'), offset('Asia/Tokyo')];
  if (NATIVE_HONOURS_TZ) assert.deepStrictEqual(got, [300, -540]);
  else assert.strictEqual(got[0], got[1], 'native now honours TZ on Windows: drop NATIVE_HONOURS_TZ and compare every row there too');
});

test('the rows held out of the Windows TZ run are the ones a zone moves', () => {
  const moved = LOCALE_NATIVE.map((row, i) => [row, i]).filter(([row, i]) => zoneMovesRow(row, i));
  assert.strictEqual(moved.length, 3 * 3 + ROWS_PER_DATE);
  assert.ok(moved.slice(-ROWS_PER_DATE).every(([row], i) => row.split(' => ')[0] === LOCALE_NATIVE[i].split(' => ')[0]),
    'the fourth date no longer has the same rows as the first: ROWS_PER_DATE is stale');
});

test('Intl.DateTimeFormat under tjs formats the h23 timestamp shape the bundle uses', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    const d = new Date(2026, 6, 8, 15, 4, 9);
    console.log(new Intl.DateTimeFormat('en-US', {
      hourCycle: 'h23', hour12: false, year: 'numeric', month: 'numeric', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(d));
  `);
  assert.strictEqual(runTjs(f), '7/08/2026, 15:04:09');
});

test('Intl.RelativeTimeFormat / Segmenter / Collator / DisplayNames / Locale exist and behave', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(`
    const out = {};
    out.rtf = new Intl.RelativeTimeFormat('en', {}).format(-3, 'day');
    out.seg = Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment('aé')).length;
    out.coll = [new Intl.Collator('en').compare('a', 'b'), new Intl.Collator('en').compare('b', 'b')];
    out.dn = new Intl.DisplayNames(['en'], { type: 'language' }).of('en');
    out.loc = new Intl.Locale('en-US').toString();
    out.types = ['NumberFormat','DateTimeFormat','RelativeTimeFormat','Segmenter','Collator','DisplayNames','Locale']
      .every((k) => typeof Intl[k] === 'function');
    console.log(JSON.stringify(out));
  `);
  const out = JSON.parse(runTjs(f));
  assert.strictEqual(out.rtf, '3 days ago');
  assert.strictEqual(out.seg, 2);
  assert.deepStrictEqual(out.coll, [-1, 0]);
  assert.strictEqual(out.loc, 'en-US');
  assert.strictEqual(out.types, true);
});

// ECMA-402 gives %SegmentsPrototype% TWO members: [Symbol.iterator] and
// containing(). This polyfill shipped only the iterator for a year, and the gap
// read as ABSENCE rather than as an error — `segments.containing` was plain
// `undefined`, so a caller got a NAMELESS quickjs "TypeError: not a function"
// from a line that never mentions Intl. That is how it surfaced: npm slice-ansi
// (which then backed Bun.sliceAnsi, new in upstream 2.1.278) tokenises with
// `graphemeSegments.containing(index)`, so every Ink layout pass that truncated
// a string threw, upstream caught it and logged "frame dropped", and the
// interactive TUI emitted 518 bytes of pure control sequences without one
// printable cell — while `-p` stayed completely green.
//
// Asserted against HOST NODE, not against our own past output: node has the real
// ICU implementation, so a parity diff is a real answer rather than a
// characterisation of whatever we happened to emit.
const CONTAINING_FIXTURE = `
  const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const out = [];
  const shape = (s) => (s === undefined ? null : { segment: s.segment, index: s.index });
  for (const input of ['abc', 'a\\u0300bc', '\\u65e5\\u672c\\u8a9e']) {
    const segments = seg.segment(input);
    const row = [];
    for (let i = -1; i <= input.length; i++) row.push(shape(segments.containing(i)));
    out.push(row);
  }
  console.log(JSON.stringify(out));
`;

test('Intl.Segmenter segments.containing() matches host node (the dead-TUI gap)', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = fixture(CONTAINING_FIXTURE);
  const tjsOut = runTjs(f);
  const nodeOut = runNode(f);
  assert.strictEqual(tjsOut, nodeOut, `tjs=${tjsOut} node=${nodeOut}`);
  const rows = JSON.parse(tjsOut);
  // Out-of-range indices are undefined at BOTH ends, and every in-range index
  // maps to the cluster that covers it — a combining sequence answers with the
  // whole cluster from either of its two code-unit positions.
  assert.strictEqual(rows[0][0], null, 'containing(-1) must be undefined');
  assert.strictEqual(rows[0][rows[0].length - 1], null, 'containing(length) must be undefined');
  assert.deepStrictEqual(rows[1][1], { segment: 'a\u0300', index: 0 });
  assert.deepStrictEqual(rows[1][2], { segment: 'a\u0300', index: 0 });
});

// THE RATCHET for the 2.1.330 dead TUI. The REPL chunk built `new Intl.ListFormat(...)` at module load, the polyfill
// had no ListFormat, so the REPL import threw and quaude never painted. Nothing named the gap: the probe watches
// builtin MODULES, and Intl is a global. This reads every `Intl.<member>` the staged bundle names and requires each to
// be a function under tjs, so the next Intl constructor upstream reaches for is red here, not a frozen TUI.
// read() names the members and asks tjs what each is; scan() reports every one that is not a function.
const { defineGuard, guardTests } = require('./guard.cjs');
guardTests(defineGuard({
  name: 'intl-members-the-bundle-names',
  // 2.1.330 names 8 (Collator, DateTimeFormat, DisplayNames, ListFormat, Locale, NumberFormat,
  // RelativeTimeFormat, Segmenter): fewer than 5 means the scan stopped seeing the bundle
  floor: 5,
  read() {
    if (!tjsPath()) return { skip: 'no tjs engine (CLODE_TJS, or build one with scripts/build-tjs.cjs)' };
    const models = require('./oracle-models.cjs');
    const refs = require('./shim-surface/bundle-refs.cjs');
    const staged = models.stageProviderCli({ env: process.env });
    const skip = models.providerSkipReason(staged, 'no staged provider bundle (CLODE_PROVIDER_BIN)');
    if (skip) return { skip };
    const cached = path.join(staged.cacheDir, 'cli.cjs');
    const text = refs.loadBundle(fs.existsSync(cached) ? cached : staged.cli);
    const named = [...new Set([...text.matchAll(/\bIntl\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();
    const out = runTjs(fixture(`console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(named)}.map((k) => [k, typeof Intl[k]]))));`));
    return { named, types: JSON.parse(out || '{}') };
  },
  scan({ named, types }) {
    return { examined: named.length, note: `the Intl members the staged bundle names: ${named.join(', ')}`,
      findings: named.filter((k) => types[k] !== 'function').map((k) => `Intl.${k} is ${types[k] || 'unanswered'} under tjs; the bundle names it`) };
  },
  control() {
    return { named: ['Bogus', 'Collator', 'DateTimeFormat', 'ListFormat', 'NumberFormat', 'Segmenter'],
      types: { Bogus: 'undefined', Collator: 'function', DateTimeFormat: 'function', ListFormat: 'function', NumberFormat: 'function', Segmenter: 'function' } };
  },
}));
