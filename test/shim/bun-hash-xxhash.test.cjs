'use strict';
// Bun.hash.xxHash32 and xxHash64 in the bun-shim answer as native Bun's do. 2.1.337's file index sums xxHash32 over its
// paths (the TUI's row diff hashes Int32Array rows, MCP serve checks frames with xxHash64), and without them every
// @-mention suggestion build failed: "[FileIndex] getPathsForSuggestions failed: not a function" (2026-12-06). Every
// row below is native's answer, VERBATIM, read through the native preload oracle on the 2.1.337 darwin-arm64 provider
// (Bun 1.4.6), 2026-12-06: [kind, input (an Int32Array's values for 'i32'), seed, xxHash32, String(xxHash64)]. The
// inputs straddle XXH32's 16-byte and XXH64's 32-byte stripes, and carry multibyte UTF-8. The last test re-measures
// them inside native Bun wherever the oracle resolves.
const test = require('node:test');
const assert = require('node:assert');
const Bun = require('../../libexec/bun-shim.cjs');
const { resolveNativeOracle, runInNative } = require('../../scripts/lib/native-oracle.cjs');

const NATIVE_ROWS = [
  ["s", "", 0, 46947589, "17241709254077376921"],
  ["s", "", 7, 3618484216, "10804243736805655561"],
  ["s", "a", 0, 1426945110, "15154266338359012955"],
  ["s", "a", 7, 3666002600, "15880617888233617765"],
  ["s", "abc", 0, 852579327, "4952883123889572249"],
  ["s", "abc", 7, 1473238068, "11418122616350078679"],
  ["s", "abcd", 0, 2741253893, "15997673941747208908"],
  ["s", "abcd", 7, 4088447131, "8890298321993331881"],
  ["s", "hello world", 0, 3468387874, "5020219685658847592"],
  ["s", "hello world", 7, 3401553733, "16363986609628243152"],
  ["s", "0123456789abcdef", 0, 3267648361, "6655072042875317515"],
  ["s", "0123456789abcdef", 7, 705995947, "10358150273017142693"],
  ["s", "0123456789abcdef0", 0, 2861635773, "17647655521291260988"],
  ["s", "0123456789abcdef0", 7, 615740307, "1830310712510465325"],
  ["s", "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", 0, 1805892444, "6979749295578388976"],
  ["s", "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", 7, 1453537602, "3999705164144088606"],
  ["s", "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy", 0, 962628054, "7267155159012462182"],
  ["s", "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy", 7, 1516804107, "9938457290123496799"],
  ["s", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", 0, 3172500277, "14205499275651973736"],
  ["s", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", 7, 1831404114, "7956265012153835177"],
  ["s", "na\u00efve \u00fcn\u00efc\u00f6d\u00e9 \u2713", 0, 1248040252, "15240073132029762428"],
  ["s", "na\u00efve \u00fcn\u00efc\u00f6d\u00e9 \u2713", 7, 4061605886, "2990624013629776308"],
  ["s", "src/components/Foo.tsx", 0, 1136607404, "8515575324450725769"],
  ["s", "src/components/Foo.tsx", 7, 528754219, "5731402137788386322"],
  ["s", "pppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppp", 0, 3034387966, "18122921968434447775"],
  ["s", "pppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppppp", 7, 1264307776, "1995283343311291736"],
  ["i32", [1, -2, 3, 2147483647, -2147483648, 6, 7, 8, 9], 0, 2589684824, "9391373852673187069"],
];
const input = (kind, v) => (kind === 'i32' ? new Int32Array(v) : v);

test('xxHash32 and xxHash64 answer every row as native does, seeded and not', () => {
  for (const [kind, v, seed, h32, h64] of NATIVE_ROWS) {
    assert.strictEqual(Bun.hash.xxHash32(input(kind, v), seed), h32, `xxHash32 ${JSON.stringify(v).slice(0, 40)} seed ${seed}`);
    assert.strictEqual(String(Bun.hash.xxHash64(input(kind, v), BigInt(seed))), h64, `xxHash64 ${JSON.stringify(v).slice(0, 40)} seed ${seed}`);
  }
  assert.strictEqual(typeof Bun.hash.xxHash32('a'), 'number');
  assert.strictEqual(typeof Bun.hash.xxHash64('a'), 'bigint');
});

const NATIVE = resolveNativeOracle();
test('every row is still native\'s answer (native)', { skip: NATIVE ? false : 'no native claude (set CLODE_NATIVE_ORACLE or CLODE_NATIVE_CLAUDE)' }, () => {
  const got = runInNative(NATIVE, 'return input.rows.map(([k, v, seed]) => { const x = k === "i32" ? new Int32Array(v) : v; '
    + 'return [k, v, seed, Bun.hash.xxHash32(x, seed), String(Bun.hash.xxHash64(x, BigInt(seed)))]; });', { input: { rows: NATIVE_ROWS } });
  assert.deepStrictEqual(got, NATIVE_ROWS);
});
