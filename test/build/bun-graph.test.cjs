// Characterization for libexec/bun-graph.cjs — the decoder for Bun's standalone module
// graph, which is how clode sees a CODE-SPLIT bundle (Claude Code 2.1.243+) at all.
//
// Two layers, same doctrine as test/e2e/regression.test.cjs:
//
//   1. ALWAYS-ON, hermetic. Synthetic bytes, no provider needed. These assert the
//      REFUSALS, because the decoder's whole value is that it throws instead of
//      returning a plausible-looking wrong answer. A 32-byte error in `base` produced
//      names that looked perfectly valid attached to the WRONG module's source — the
//      failure mode this file exists to make impossible to ship.
//
//   2. REAL PROVIDER, gated. Decodes actual binaries and asserts the facts clode will
//      branch on. The gate resolves a provider the same way the product does, and
//      SKIPS ONLY when there is genuinely none — never silently, and never keyed to a
//      single hard-coded directory. (On 2026-08-25, 16 clode-watch tests were found to
//      have skipped in CI forever because their gate checked the shared user store
//      while CI populates deps/claude. A gate that looks somewhere the code does not is
//      a coin flip, not a test.)
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { BUNFS } = require('../../libexec/extract-claude-js.cjs');
const { execFileSync } = require('node:child_process');

const REPO = path.join(__dirname, '../..');
const bunGraph = require('../../libexec/bun-graph.cjs');
const { census, rngBias, assertCensus, firstSighting, intRng } = require('../lib/shape-census.cjs');
const {
  decodeBunGraph, loadGraphFromBytes, loadGraphFull, loadAssetsFromBytes, TRAILER, MODULE_FORMAT, LOADER,
} = bunGraph;

// ---- layer 1: hermetic refusals ---------------------------------------------

function bytes(str) {
  const u = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) u[i] = str.charCodeAt(i) & 0xff;
  return u;
}

test('refuses input with no Bun trailer', () => {
  assert.throws(() => decodeBunGraph(bytes('not a bun binary at all')), /no .*Bun.* trailer/);
});

test('refuses a trailer too close to the start of the file', () => {
  assert.throws(() => decodeBunGraph(bytes(TRAILER)), /too close to start|runs off the front/);
});

test('refuses a byteCount that runs off the front of the file', () => {
  // 32-byte Offsets struct with a byteCount far larger than the file.
  const head = new Uint8Array(32);
  const put = (p, v) => { head[p] = v & 255; head[p + 1] = (v >> 8) & 255; head[p + 2] = (v >> 16) & 255; head[p + 3] = (v >>> 24) & 255; };
  put(0, 0xffffff);                      // byteCount lo
  const u = new Uint8Array(head.length + TRAILER.length);
  u.set(head, 0); u.set(bytes(TRAILER), head.length);
  assert.throws(() => decodeBunGraph(u), /runs off the front/);
});

test('refuses a module table whose length is not a multiple of the row stride', () => {
  const total = 256;
  const u = new Uint8Array(total + TRAILER.length);
  const h = total - 32;
  const put = (p, v) => { u[p] = v & 255; u[p + 1] = (v >> 8) & 255; u[p + 2] = (v >> 16) & 255; u[p + 3] = (v >>> 24) & 255; };
  put(h, total - 32);      // byteCount -> base 0
  put(h + 8, 0);           // modulesOffset
  put(h + 12, 53);         // modulesLength: NOT a multiple of 52
  u.set(bytes(TRAILER), total);
  assert.throws(() => decodeBunGraph(u), /not a multiple of 52/);
});

test('the ESM/CJS discriminator is a stable, documented pair', () => {
  // clode branches carve-vs-relink on this. If upstream ever adds a third value the
  // branch must be revisited deliberately, not defaulted.
  assert.deepStrictEqual(MODULE_FORMAT, { ESM: 1, CJS: 2 });
  assert.strictEqual(LOADER[1], 'js');
  assert.strictEqual(LOADER[10], 'napi');
});

// ---- what 2.1.246 taught us about the CONTAINER, pinned hermetically ----------
//
// These exist because the lesson arrived as a RED MATRIX rather than as a test. Claude
// Code 2.1.246 repacked its module rows, and this decoder asserted the whole per-row
// LAYOUT — field@+16 empty, contents at exactly name+len+1, blobA/blobB/sourcePath
// forming one contiguous backwards run. All five fired. That was an accurate description
// of 2.1.243-2.1.245 and was never a property of the format, and because isSplitBundle()
// swallowed the exception, clode reported "bundle format may have changed" on a bundle
// whose graph was fine.
//
// The fix narrowed the invariants to what the format actually guarantees. Without these
// tests that fix is only "true because a 2.1.246 provider happened to be installed when
// someone ran the suite" — so they build the awkward shapes directly and need no provider.
//
// Row: u32 nameOff, u32 nameLen, u32 bodyOff, u32 bodyLen, 2 u32 unused, blobA, blobB,
// sourcePath, loader@+49, moduleFormat@+50. base = 0 here, so offsets are file offsets.
function container(rows, opts = {}) {
  const enc = new TextEncoder();
  const parts = [];
  const meta = [];
  let off = 0;
  for (const r of rows) {
    const name = enc.encode(r.name);
    const body = r.body instanceof Uint8Array ? r.body : enc.encode(r.body);
    const gap = opts.gap || 0;                       // bytes wedged between name\0 and body
    parts.push(name, Uint8Array.of(0));
    if (gap) parts.push(new Uint8Array(gap));
    parts.push(body, Uint8Array.of(0));
    meta.push({
      nameOff: off, nameLen: name.length,
      bodyOff: off + name.length + 1 + gap, bodyLen: body.length,
      loader: r.loader === undefined ? 1 : r.loader,
      moduleFormat: r.moduleFormat === undefined ? 1 : r.moduleFormat,
    });
    off += name.length + 1 + gap + body.length + 1;
  }
  const dataLen = off;
  const table = new Uint8Array(rows.length * 52);
  const tdv = new DataView(table.buffer);
  meta.forEach((m, i) => {
    const b = i * 52;
    tdv.setUint32(b + 0, m.nameOff, true); tdv.setUint32(b + 4, m.nameLen, true);
    tdv.setUint32(b + 8, m.bodyOff, true); tdv.setUint32(b + 12, m.bodyLen, true);
    if (opts.dirtyUnusedField) { tdv.setUint32(b + 16, 7, true); tdv.setUint32(b + 20, 3, true); }
    table[b + 49] = m.loader;
    table[b + 50] = m.moduleFormat;
  });
  const h = dataLen + table.length + 1;
  const total = h + 32;
  const u = new Uint8Array(total + TRAILER.length);
  let p = 0;
  for (const c of parts) { u.set(c, p); p += c.length; }
  u.set(table, dataLen);
  const dv = new DataView(u.buffer);
  dv.setUint32(h, h, true);                    // byteCount lo (base = 0)
  dv.setUint32(h + 8, dataLen, true);          // modulesOffset
  dv.setUint32(h + 12, table.length, true);    // modulesLength
  dv.setUint32(h + 16, opts.entry || 0, true); // entryPointId
  u.set(bytes(TRAILER), total);
  return u;
}

test('decodes a container whose contents do NOT immediately follow name+NUL', () => {
  // The 2.1.246 shape. Packing is upstream's business; what we require is that the
  // offsets are in range and the strings end where the row says they do.
  const u = container([
    { name: '/$bunfs/root/cli', body: 'export const a = 1;' },
    { name: '/$bunfs/root/dep.js', body: 'export const b = 2;' },
  ], { gap: 7 });
  const mods = loadGraphFromBytes(u);
  assert.strictEqual(mods.size, 2);
  assert.strictEqual(mods.get('/$bunfs/root/cli'), 'export const a = 1;');
  assert.strictEqual(mods.get('/$bunfs/root/dep.js'), 'export const b = 2;');
});

test('a non-empty field at +16 is not a reason to refuse', () => {
  // Also asserted the layout once. Upstream may use those bytes; we do not read them.
  const u = container([{ name: '/$bunfs/root/cli', body: 'export const a = 1;' }],
    { dirtyUnusedField: true });
  assert.strictEqual(loadGraphFromBytes(u).get('/$bunfs/root/cli'), 'export const a = 1;');
});

test('but a mis-stated length still fails LOUDLY — the invariant we KEPT', () => {
  // The check that earns its place: it catches a misread offset, which is the failure
  // that yields a plausible WRONG answer rather than an error. Corrupt the name length so
  // the byte at name+len is not the NUL the row promises.
  const u = container([{ name: '/$bunfs/root/cli', body: 'export const a = 1;' }]);
  const h = u.length - TRAILER.length - 32;
  const dv = new DataView(u.buffer);
  const tableOff = dv.getUint32(h + 8, true);
  dv.setUint32(tableOff + 4, 3, true);          // nameLen 16 -> 3
  assert.throws(() => loadGraphFromBytes(u), /not NUL-terminated/);
});

// BUILD THE FIXTURE THE WAY THE ENGINE CAN. `zlib.zstdCompressSync` is Node-only — the shim has
// no zstd whatsoever — so a fixture built with it made this test, the one that pins the loader-5
// decode, fail on the ENGINE for a reason that had nothing to do with the decode. The host CLI
// builds the same frame under both runtimes.
// THE CLI DECODE PATH CACHES ITS RESOLVED TOOL IN THE REAL STORE, so this file has to move the
// store before it runs. `zstdToText` -> `zstdViaCli` -> `provision('zstd')` with no `dataDir`,
// which defaults to `clodeDataDir(env)` = ~/.local/share/clode, and a successful resolve WRITES
// hosttools.json there. That caching is right for the product and stays; it is only a test that
// must not do it to a real directory.
//
// IT HAS TO BE THE ENVIRONMENT, not an options bag: bun-graph reads `process.env` itself
// (deliberately — it is the CLODE_RG / CLODE_BFS convention), so there is no opts seam to inject
// through, and the same env must reach the CHILD runtimes the deadlock guard spawns. Same
// CLODE_STATE_ROOT idiom as test/runtimes/node/naude-sea.test.cjs and test/shim/node-shim-toolchain.test.cjs.
//
// AND IT IS INVISIBLE ON A DEVELOPER BOX, which is the whole reason it shipped: test/run.mjs's
// hermetic guard catches `ABSENT -> created`, and on any machine that has ever run clode the
// store already exists, so the transition never happens. It failed on every fresh CI runner and
// on no local run. Reproduce the CI condition with `HOME=$(mktemp -d)` before believing a green
// run here. (node:test gives each FILE its own process, so this cannot leak sideways; the exit
// hook restores it anyway for anyone who loads this file some other way.)
// AND THE PRODUCT'S SCRATCH TOO, not just this file's fixture. zstdViaCli stages the frame
// through os.tmpdir(); on Windows runners that is the SMALL C: volume, and the earlier fix
// moved only the fixture, so `zstd: error 70 ... No space left on device` came back at
// 482e9ec after passing at 460ea61 — same code, different free space. Redirect os.tmpdir()
// itself, and do it HERE rather than job-wide: a job-wide TMP/TEMP pointed GNU tar at D:,
// which it read as the remote host `D` (4c8d94c, reverted). node:test gives each FILE its
// own process, so this cannot reach the tar rows in other files.
if (process.env.RUNNER_TEMP) {
  for (const v of ['TMPDIR', 'TMP', 'TEMP']) process.env[v] = process.env.RUNNER_TEMP;
}

const REAL_STATE_ROOT = process.env.CLODE_STATE_ROOT;
process.env.CLODE_STATE_ROOT = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clode-bg-state-'));
process.on('exit', () => {
  if (REAL_STATE_ROOT === undefined) delete process.env.CLODE_STATE_ROOT;
  else process.env.CLODE_STATE_ROOT = REAL_STATE_ROOT;
});

const ZSTD_BIN = process.env.CLODE_ZSTD || 'zstd';
function hostZstd() {
  try {
    const r = require('node:child_process').spawnSync(ZSTD_BIN, ['--version'], { encoding: 'utf8' });
    return !!r && r.status === 0;
  } catch (e) { return false; }
}
const HAVE_ZSTD_CLI = hostZstd();
function haveZlibZstd() {
  try { return typeof require('node:zlib').zstdCompressSync === 'function'; } catch (e) { return false; }
}
const HAVE_ZLIB_ZSTD = haveZlibZstd();
// EVERY FIXTURE FRAME IS BUILT FROM A FILE, never through the child's stdin. The stdin shape is
// the write-all-then-drain hazard the product itself now avoids (see bun-graph.cjs); a fixture
// builder that used it would, on a leg whose wall sits lower than this one's, turn into a silent
// 120-second engine-test timeout instead of a comprehensible failure. The `timeout` is a second
// belt: if it ever does hang, it fails in 60 s naming the cause.
let SCRATCH = null;
function scratch() {
  // ROOM FOR THE BIG FIXTURE, WITHOUT MOVING EVERY TOOL'S SCRATCH. The deadlock guard below
  // decompresses a ~4MB frame to 6MB, and on Windows runners os.tmpdir() is
  // C:\\Users\\RUNNER~1\\AppData\\Local\\Temp on the small C: volume — that job died twice with
  // `zstd: error 70 : Write error : ... No space left on device`. RUNNER_TEMP is on the roomy
  // D:, so ask for it HERE rather than redirecting TMP/TEMP/TMPDIR for the whole job: Git for
  // Windows ships GNU tar, which reads `D:\\a\\_temp\\x` as the remote host `D` and fails with
  // `/usr/bin/tar: D` (MSYS mounts C: but not D:). Job-wide redirection was tried and reverted.
  if (!SCRATCH) {
    const roomy = process.env.RUNNER_TEMP || require('node:os').tmpdir();
    SCRATCH = fs.mkdtempSync(path.join(roomy, 'clode-zstd-test-'));
  }
  return SCRATCH;
}
function makeZstdFrame(text) {
  if (HAVE_ZLIB_ZSTD) return require('node:zlib').zstdCompressSync(Buffer.from(text, 'utf8'));
  const src = path.join(scratch(), 'plain.txt');
  fs.writeFileSync(src, Buffer.from(text, 'utf8'));
  try {
    return execFileSync(ZSTD_BIN, ['-q', '-c', src], { maxBuffer: 1 << 28, timeout: 60000 });
  } finally { try { fs.unlinkSync(src); } catch (e) { /* best effort */ } }
}
// The CLI specifically, even where zlib could compress — the deadlock guard below needs a frame
// whose SIZE it controls, and zlib and the CLI do not produce identical sizes.
function makeZstdFrameViaCli(buf) {
  const src = path.join(scratch(), 'plain.bin');
  fs.writeFileSync(src, buf);
  try {
    return execFileSync(ZSTD_BIN, ['-q', '-c', src], { maxBuffer: 1 << 28, timeout: 60000 });
  } finally { try { fs.unlinkSync(src); } catch (e) { /* best effort */ } }
}
const compressOpts = (HAVE_ZLIB_ZSTD || HAVE_ZSTD_CLI) ? {}
  : { skip: `no zstd compressor: neither node:zlib.zstdCompressSync nor \`${ZSTD_BIN}\` on PATH` };
const zstdOpts = HAVE_ZSTD_CLI ? {}
  : { skip: `no \`${ZSTD_BIN}\` on PATH (set CLODE_ZSTD); cannot build a real frame to decode` };

// POORLY COMPRESSIBLE ON PURPOSE. The stdin deadlock is driven by FRAME size, so a fixture has to
// resist compression to reach it — and a first draft of this used a plain LCG
// (`x*1103515245+12345`), which loses precision past 2^53 in JS, degenerates, and compressed 90:1.
// 4 MB of "random" text became a 44 KB frame, well under the wall the test was supposed to clear.
// xorshift32 stays in 32-bit range and holds a ~1.58:1 ratio.
function pseudoText(nbytes) {
  const parts = [];
  let total = 0, x = 123456789;
  while (total < nbytes) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    const t = x.toString(36) + ' ';
    parts.push(t); total += t.length;
  }
  return parts.join('');
}

// Re-invoke WHICHEVER RUNTIME is executing this file, so the deadlock guard tests the engine when
// run under the engine and node when run under node. engine-test.mjs scrubs CLODE_* but sets
// CLODE_TJS explicitly, which is how the child engine is located.
const IS_TJS = typeof globalThis.tjs !== 'undefined';
function childRuntime(script) {
  if (IS_TJS) {
    return [process.env.CLODE_TJS, ['run', path.join(REPO, 'libexec/node-shim/loader.cjs'), script]];
  }
  return [process.execPath, [script]];
}

// The stderr row needs a POSIX shell script as a fake decoder; win32 has no /bin/sh to run one.
const stderrOpts = !HAVE_ZSTD_CLI ? zstdOpts
  : (process.platform === 'win32' ? { skip: 'needs a /bin/sh fake decoder; not on win32' } : {});

// 2.1.251 MOVED 94 EMBEDDED ASSETS from loader 13 to loader 5 by COMPRESSING them, and taking
// only loader 13 shipped a target that built green and died on its first turn with upstream's
// own "embedded text asset is missing or corrupt". Rows by loader, measured on the real
// providers: 2.1.250 {"1":1777,"5":4,"10":5,"13":166} -> 2.1.251 {"1":1799,"5":101,"10":5,"13":72}.
// Loader 10 (napi) stays out; it is native .node code no target loads.
test('loadAssets takes loader 5 as well as 13, and decodes the zstd frames', compressOpts, () => {
  const plain = '# SKILL\nbody text\n';
  const frame = new Uint8Array(makeZstdFrame(plain));
  assert.deepStrictEqual([...frame.slice(0, 4)], [0x28, 0xb5, 0x2f, 0xfd], 'fixture must be a zstd frame');
  const u = container([
    { name: '/$bunfs/root/cli', body: 'export{};', loader: 1 },
    { name: '/$bunfs/root/plain.md', body: plain, loader: 13 },
    { name: '/$bunfs/root/squeezed.md.zst', body: frame, loader: 5 },
    { name: '/$bunfs/root/native.node', body: 'BINARY', loader: 10 },
  ]);
  const assets = loadAssetsFromBytes(u);
  assert.strictEqual(assets.get('/$bunfs/root/plain.md'), plain, 'loader 13 is unchanged');
  assert.strictEqual(assets.get('/$bunfs/root/squeezed.md.zst'), plain,
    'a loader-5 zstd frame must arrive DECOMPRESSED — the target has no zstd to do it later');
  assert.ok(!assets.has('/$bunfs/root/native.node'), 'loader 10 (napi) stays out');
  assert.strictEqual(assets.size, 2);
});

// An uncompressed loader-5 row is not hypothetical: it is what a future bundle would produce if
// upstream stopped compressing, and the magic check is what tells the two apart.
test('loadAssets passes an UNCOMPRESSED loader-5 row through as text', () => {
  const u = container([
    { name: '/$bunfs/root/cli', body: 'export{};', loader: 1 },
    { name: '/$bunfs/root/raw.txt', body: 'not compressed', loader: 5 },
  ]);
  assert.strictEqual(loadAssetsFromBytes(u).get('/$bunfs/root/raw.txt'), 'not compressed');
});

test('loader 13 is text — the row class 2.1.246 introduced', () => {
  // 164 rows in 2.1.246 (118 .md), zero before it. Dropping them builds a target that
  // boots and dies on its first turn, so the decoder has to name this class.
  assert.strictEqual(LOADER[13], 'text');
});

// ---- the external zstd decoder: the ONLY path the SHIPPED builder has --------
//
// `node:zlib.zstdDecompressSync` is a Node 22.15/24+ thing. Every PUBLISHED clode is a blobulated
// tjs binary, and tjs has no zstd anywhere — so on the shipped artifact these tests are the
// whole of zstd support. They are written to run identically under `node --test` and under
// scripts/ci/engine-test.mjs, because a green run on Node proves nothing about the thing we ship.

test('zstdToText decodes a real CLI-made frame, by CLI and by zlib alike', zstdOpts, () => {
  const zstdText = 'clode zstd round-trip ' + 'x'.repeat(4096);
  const frame = makeZstdFrameViaCli(Buffer.from(zstdText));
  assert.deepStrictEqual(Array.from(frame.subarray(0, 4)), [0x28, 0xb5, 0x2f, 0xfd], 'is a zstd frame');
  // The CLI path must produce byte-identical text to the zlib path.
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }), zstdText);
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: false }), zstdText);
});

// A MULTI-BLOCK frame, so the round-trip covers more than one zstd block in each direction. This
// is a CORRECTNESS row and nothing more — it does NOT guard the stdin deadlock. Its earlier
// comment claimed it did, which was false: 2 MB of this text compresses to ~1.33 MB, and a
// stdin-shaped decoder handles that size perfectly well on the engine (measured). The guard is
// the next test, and it is sized against the measured wall.
test('zstdToText decodes a multi-block frame identically both ways', zstdOpts, () => {
  const s = pseudoText(2 << 20);
  const frame = makeZstdFrameViaCli(Buffer.from(s));
  assert.ok(frame.length > (1 << 20), `frame should be multi-block, got ${frame.length}`);
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }), s);
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: false }), s);
});

// THE REGRESSION GUARD FOR THE STDIN DEADLOCK, and it is sized from a measurement rather than a
// guess. tjs's spawnSync writes the whole of `input` to the child before it starts draining
// stdout, so a large enough frame deadlocks: parent blocked writing stdin, child blocked writing
// a full stdout. Where the wall sits is NOT obvious and is not the pipe capacity (65536 here) —
// measured on darwin/arm64 under the engine, decoding through stdin:
//
//     plaintext 2 MB -> frame 1,326,257  OK        plaintext 4 MB -> frame 2,653,148  HANGS
//     plaintext 3 MB -> frame 1,989,824  OK        plaintext 6 MB -> frame 3,980,022  HANGS
//
// So the fixture is 6 MB of plaintext (~3.98 MB frame), half again past the smallest size proven
// to hang, on the most permissive platform available here. Linux and Windows pipes are smaller,
// so a fixture sized for darwin is conservative everywhere.
//
// It runs in a CHILD of whichever runtime is executing this file, with a timeout, so a decoder
// that regresses to `{ input: buf }` FAILS IN 60 SECONDS SAYING SO instead of hanging the harness
// until engine-test's own timeout kills it with no explanation. Proved red by actually reverting
// zstdViaCli to the stdin shape and running it under engine-test — not by the seam being absent.
const deadlockOpts = !HAVE_ZSTD_CLI ? zstdOpts
  : (IS_TJS && !process.env.CLODE_TJS)
    ? { skip: 'running on tjs but CLODE_TJS is unset, so the child engine cannot be located' }
    : {};
// The guard below can fail three ways and only ONE of them is the regression it was built for.
// Told apart from the child's own result rather than assumed — see the hermetic row at the
// bottom of this file for the incident that made naming them separately necessary.
function describeDecodeFailure(frameLen, r) {
  const stderr = String(r.stderr || '').trim();
  const head = `decoding a ${frameLen}-byte frame did not complete`;
  // node's spawnSync reports a timeout as status null + a signal + error.code ETIMEDOUT; any
  // other kill also arrives as status null with a signal. Either way the child never chose to
  // exit, which is what "hung" means here.
  const hung = (r.error && r.error.code === 'ETIMEDOUT') || (r.status === null && !!r.signal);
  if (hung) {
    return `${head}: the child HUNG and had to be killed (signal=${r.signal}, `
      + `err=${r.error && r.error.code}). That is this guard's regression: the decoder is `
      + "streaming the frame through the child's stdin, so the parent blocks writing it while "
      + 'the child blocks on a stdout nobody is draining.'
      + (stderr ? `\nwhat the child said before it hung:\n${stderr.slice(0, 800)}` : '');
  }
  if (stderr) {
    return `${head}: the decoder FAILED on its own terms — it exited ${r.status} rather than `
      + 'hanging, so the hazard this guard watches for is NOT what happened. What it said IS '
      + `the diagnosis:\n${stderr.slice(0, 1200)}`;
  }
  return `${head}: the child exited ${r.status} and said nothing — no output at all, so neither `
    + '"it hung" nor "it failed for reason X" can be concluded from this result. Re-run it with '
    + "the child's stderr inherited.";
}

// Free bytes on the volume holding `dir`, or null when this runtime cannot measure it (tjs has no
// fs.statfsSync). Blocks are in f_frsize units where reported, else f_bsize.
function freeBytesAt(dir) {
  if (typeof fs.statfsSync !== 'function') return null;
  try {
    const st = fs.statfsSync(dir);
    const n = Number(st.bavail) * Number(st.frsize || st.bsize);
    return Number.isFinite(n) ? n : null;
  } catch (e) { return null; }
}
// A skip reason ONLY when a no-room failure is PROVEN; null means the guard must judge (and fail).
// Proof = the failure reads as no-room AND the volume had fewer than `need` bytes free before the
// decode began, so the decode's own writes could not have fit whatever the decoder did. Unmeasured
// free space proves nothing, and neither does a no-room message from a volume that had the room.
function noRoomSkipReason(r, need, free, dir) {
  if (r.status === 0) return null;
  if (!/No space left on device|error 70/i.test(String(r.stderr || '') + String(r.stdout || ''))) return null;
  if (typeof free !== 'number' || free >= need) return null;
  return `no room: ${dir} had ${free} bytes free before the decode, and decoding it writes ${need} `
    + '(the staged frame plus the -o output) — the host could not hold this guard, measured by statfs';
}

test('the decoder must not stream the frame through the child stdin (deadlock guard)', deadlockOpts, (t) => {
  const plain = Buffer.from(pseudoText(6 << 20));
  const frame = makeZstdFrameViaCli(plain);
  assert.ok(frame.length > 2653148,
    `fixture must exceed the smallest frame PROVEN to deadlock, got ${frame.length}`);
  const framePath = path.join(scratch(), 'deadlock.zst');
  fs.writeFileSync(framePath, frame);
  const script = path.join(scratch(), 'decode.cjs');
  fs.writeFileSync(script, `
    const fs = require('node:fs');
    const bg = require(${JSON.stringify(path.join(REPO, 'libexec/bun-graph.cjs'))});
    const f = fs.readFileSync(${JSON.stringify(framePath)});
    console.log('LEN ' + bg.__zstdToTextForTest(f, 0, f.length, { forceCli: true }).length);
  `);
  const [cmd, argv] = childRuntime(script);
  // THE CHILD DECODES WHERE THE ROOM IS. libexec/bun-graph.cjs stages the frame in its own
  // os.tmpdir() before spawning zstd -- deliberately, so the frame never goes through the
  // child's stdin -- and os.tmpdir() reads TMPDIR/TMP/TEMP. scratch() already resolved which
  // volume has room (RUNNER_TEMP on Windows, where os.tmpdir() is the small C:); handing the
  // same directory to the child is what makes that answer apply to the DECODE rather than
  // only to the fixture. Scoped to this one child, not the job: 4c8d94c redirected
  // TMP/TEMP/TMPDIR for the whole suite and broke three tar rows, because Git for Windows
  // reads `D:\a\_temp\x` as the remote host `D` (MSYS mounts C: but not D:).
  const roomy = scratch();
  const childEnv = { ...process.env, TMPDIR: roomy, TMP: roomy, TEMP: roomy };
  // What the decode must write into `roomy`: bun-graph's staged copy of the frame plus the -o
  // output it decodes to. The fixture itself is already on disk before the measurement.
  const need = frame.length + plain.length;
  const freeBefore = freeBytesAt(roomy);
  const r = require('node:child_process').spawnSync(cmd, argv, { encoding: 'utf8', timeout: 60000, env: childEnv });
  // A NO-ROOM SKIP MUST PROVE ITSELF. This used to skip on ANY `No space left on device|error
  // 70`, and it hid three of the five windows-latest failures sampled 2026-09-20..24 (CI runs
  // 35670438691, 35562770090, 35562521239) as "the host ran out of disk" — a premise nobody had
  // measured, and false: those were zstd's writes to its stdout PIPE failing (bun-graph.cjs now
  // decodes to a -o file). So it skips only when statfs says the volume had less than `need`
  // free BEFORE the decode started; otherwise it FAILS with zstd's own words.
  const skip = noRoomSkipReason(r, need, freeBefore, roomy);
  if (skip) { t.skip(skip); return; }
  assert.strictEqual(r.status, 0, describeDecodeFailure(frame.length, r)
    + `\n[${roomy}: ${freeBefore === null ? 'free space not measurable here (no fs.statfsSync)' : `${freeBefore} bytes free`}`
    + ` before the decode, ${need} needed — so a no-room skip was not proven]`);
  assert.strictEqual((r.stdout || '').trim(), 'LEN ' + plain.length);
  // AND IT HAPPENED IN THE ROOM THIS TEST WENT TO FIND. scratch() asks for RUNNER_TEMP
  // because the Windows runner's os.tmpdir() is on the small C: volume -- but the decode
  // does not run here, it runs in the child, and libexec/bun-graph.cjs stages its own copy
  // of the frame in ITS os.tmpdir() before spawning zstd. Unless the child is told where
  // the room is, scratch() moves only the fixture and the whole decode still happens on
  // the tight volume: which is exactly what the comment above records as unexplained at
  // 9ee9b1a ("the RUNNER_TEMP redirect in place, so the roomy volume is not where I
  // assumed"). Asserted rather than trusted, because nothing else can see it -- the
  // staging directory is a mkdtemp inside the child and it outlives the process.
  assert.ok(fs.readdirSync(scratch()).some((n) => /^clode-zstd-[^/]*$/.test(n)),
    `the decode staged its frame outside ${scratch()} -- the child was not given the room `
    + 'this test found, so on a runner whose os.tmpdir() volume is tight the guard fails as '
    + "a deadlock it never saw. Pass TMPDIR/TEMP/TMP to the child.");
});

// CONCATENATED FRAMES ARE THE ONE INPUT ON WHICH THE TWO PATHS DISAGREE: the zstd CLI returns
// every frame in the sequence — measured under `-d -c` when bun-graph decoded to stdout, and
// re-measured 2026-09-24 under the `-o` file form it uses now (46 of 46 bytes both ways, zstd
// 1.5.7) — node:zlib returns only the first (23), and neither errors. Whichever
// one upstream's Bun.zstdDecompressSync matches, the other embeds different bytes into the
// target — silently. No 2.1.251 row is like this; the point is to hear about it if one ever is.
//
// BOTH paths must refuse, which is why the check is structural. A decoded-LENGTH check against
// Frame_Content_Size catches the CLI (it returns both frames) but is blind on the zlib path,
// where the returned first frame matches its own header exactly while the second is dropped.
// This test failed on precisely that asymmetry before the byte-level frame walk was added.
test('a concatenated frame sequence is REFUSED, not silently half-decoded', zstdOpts, () => {
  const one = makeZstdFrameViaCli(Buffer.from('first frame contents\n'));
  const two = makeZstdFrameViaCli(Buffer.from('second frame contents\n'));
  const pair = Buffer.concat([one, two]);
  for (const forceCli of [true, false]) {
    assert.throws(() => bunGraph.__zstdToTextForTest(pair, 0, pair.length, { forceCli }),
      /bytes after the end of its first frame|declares \d+ bytes of content but decoded to \d+/,
      `forceCli=${forceCli}: a frame sequence must be refused, not half-decoded`);
  }
  // and the single frame it was built from still decodes fine, so the check is not just "throw"
  assert.strictEqual(bunGraph.__zstdToTextForTest(one, 0, one.length, { forceCli: true }),
    'first frame contents\n');
});

// AN EMPTY ASSET IS NOT A BROKEN DECODER. The magic-byte gate admits a 13-byte frame whose
// payload is zero bytes, and a CLI wrapper that reads "status 0, no stdout" as failure would
// refuse an entire provider for containing one empty file.
test('an empty zstd frame decodes to an empty string, it does not refuse', zstdOpts, () => {
  const frame = makeZstdFrameViaCli(Buffer.alloc(0));
  assert.deepStrictEqual(Array.from(frame.subarray(0, 4)), [0x28, 0xb5, 0x2f, 0xfd], 'is a zstd frame');
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }), '');
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: false }), '');
});

// The env override, same convention as CLODE_RG / CLODE_BFS: name the binary, do not guess at it.
// The refusal has to say WHY. This fails on machines we are not sitting at; "cannot decode them"
// with no cause sends the next person hunting the provider instead of their PATH.
test('CLODE_ZSTD names the decoder, and the refusal names the cause', zstdOpts, () => {
  const frame = makeZstdFrameViaCli(Buffer.from('hello'));
  const saved = process.env.CLODE_ZSTD;
  try {
    process.env.CLODE_ZSTD = '/nonexistent/definitely-not-zstd';
    assert.throws(() => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }),
      /cannot decode them/, 'a bad CLODE_ZSTD must refuse loudly, not silently fall back');
    assert.throws(() => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }),
      /definitely-not-zstd/, 'the error must name the binary it could not run');
  } finally {
    if (saved === undefined) delete process.env.CLODE_ZSTD; else process.env.CLODE_ZSTD = saved;
  }
});

// CHARACTERIZATION (not proved red — it pins behaviour the fix already had): when the decoder
// RUNS but fails, its own stderr is the only thing that can say why, so it must reach the caller.
test('a decoder that runs and fails surfaces its stderr', stderrOpts, () => {
  const frame = makeZstdFrameViaCli(Buffer.from('hello'));
  const fake = path.join(scratch(), 'fake-zstd');
  fs.writeFileSync(fake, '#!/bin/sh\necho "zstd: unsupported frame parameter" 1>&2\nexit 3\n');
  fs.chmodSync(fake, 0o755);
  const saved = process.env.CLODE_ZSTD;
  try {
    process.env.CLODE_ZSTD = fake;
    assert.throws(() => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }),
      /unsupported frame parameter/, 'the decoder stderr must reach the refusal');
  } finally {
    if (saved === undefined) delete process.env.CLODE_ZSTD; else process.env.CLODE_ZSTD = saved;
  }
});

// THE DECODE COMES BACK THROUGH A FILE, NOT THROUGH STDOUT. On windows-latest zstd.EXE's writes
// to its stdout PIPE intermittently fail with `zstd: error 70 : Write error : cannot write block
// : No space left on device` (~1 run in 5; CI runs 36039332441, 35692416628, 35670438691,
// 35562770090, 35562521239) while the disk is not full: a 1.33 MB frame failed and the 3.98 MB
// frame after it passed 342 ms later in the same process. This fake models exactly that host —
// the real zstd, except that any decode NOT given `-o <file>` dies with that error 70 — so it
// holds on every POSIX leg, not just on the ~1-in-5 Windows run that happens to hit it.
function realZstdPath() {
  return require('../../libexec/clode-hosttools.cjs').findTool('zstd', { env: process.env });
}
function writeFake(name, body) {
  const fake = path.join(scratch(), name);
  fs.writeFileSync(fake, body);
  fs.chmodSync(fake, 0o755);
  return fake;
}
function withZstd(fake, fn) {
  const saved = process.env.CLODE_ZSTD;
  try { process.env.CLODE_ZSTD = fake; return fn(); }
  finally { if (saved === undefined) delete process.env.CLODE_ZSTD; else process.env.CLODE_ZSTD = saved; }
}
const ERROR_70 = 'zstd: error 70 : Write error : cannot write block : No space left on device';

test('a decoder whose STDOUT writes fail still decodes: the output goes to a -o file', stderrOpts, () => {
  const real = realZstdPath();
  assert.ok(real, 'the host has a zstd (HAVE_ZSTD_CLI) but findTool could not locate it');
  const fake = writeFake('stdout-fails-zstd',
    '#!/bin/sh\n# Models windows-latest: a decode to the stdout pipe fails with error 70; -o works.\n'
    + `case " $* " in *" -o "*) exec ${JSON.stringify(real)} "$@" ;; esac\n`
    + `echo ${JSON.stringify(ERROR_70)} 1>&2\nexit 70\n`);
  const s = pseudoText(64 << 10);
  const frame = makeZstdFrameViaCli(Buffer.from(s));
  assert.strictEqual(withZstd(fake, () => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true })), s,
    'the decode must not depend on the child writing its output to a pipe');
});

// AND WHEN IT DOES FAIL, THE REFUSAL CARRIES THE EVIDENCE. "No space left on device" from a tool
// writing to a pipe does not mean the disk is full, and nobody had ever measured the disk: the
// refusal now says where the output was going (-o, to a file in which directory) and — where the
// runtime has fs.statfsSync (Node; not tjs) — how much room that volume had. This fake passes the
// 25-byte host-provision known-answer frame and fails on anything larger, so the refusal comes
// from the decode itself rather than from provisioning.
test('a decode that fails names its output mode and the free space it had', stderrOpts, () => {
  const real = realZstdPath();
  assert.ok(real, 'the host has a zstd (HAVE_ZSTD_CLI) but findTool could not locate it');
  const fake = writeFake('big-fails-zstd',
    '#!/bin/sh\n# Pass the tiny KAT frame, fail any real row, the way the CI failure did.\n'
    + 'eval "f=\\${$#}"\n'
    + `if [ "$(wc -c < "$f")" -gt 100 ]; then echo ${JSON.stringify(ERROR_70)} 1>&2; exit 70; fi\n`
    + `exec ${JSON.stringify(real)} "$@"\n`);
  const frame = makeZstdFrameViaCli(Buffer.from(pseudoText(16 << 10)));
  assert.ok(frame.length > 100, `fixture must exceed the fake's 100-byte pass-through, got ${frame.length}`);
  let msg = '';
  try { withZstd(fake, () => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true })); }
  catch (e) { msg = e.message; }
  assert.match(msg, /exited 70/, 'the exit status is part of the diagnosis');
  assert.match(msg, /No space left on device/, "the decoder's own stderr must reach the refusal");
  assert.match(msg, /-o /, 'the refusal must say the output went to a file, not a pipe');
  if (typeof fs.statfsSync === 'function') {
    assert.match(msg, /\d+ bytes free/, 'with statfsSync available, the refusal must measure the volume');
  }
});

// A zstd frame WITH NO Frame_Content_Size, hand-built from RFC 8878's simplest legal shape:
// magic, a Frame_Header_Descriptor of 0 (no content size, not single-segment, no checksum, no
// dictionary), a 1-byte Window_Descriptor, then one LAST/RAW block. Deterministic, tiny, and
// buildable under either runtime with no tool at all — and NO decoder is needed to predict what
// it must decode to.
//
// It is the input that matters here because it is the one the frame-shape checks CANNOT judge:
// with the content size absent, `zstdContentSize` returns null and the length comparison is
// skipped, so nothing downstream can tell a real decode from a passthrough. Whether the resolved
// binary actually decodes zstd has to be established BEFORE it is trusted, which is what the
// host-provision known-answer test does.
function rawZstdFrame(text) {
  const body = Buffer.from(text, 'utf8');
  const h = 1 | (0 << 1) | (body.length << 3);   // Last_Block=1, Block_Type=0 (Raw), Block_Size
  return Buffer.concat([
    Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00]),
    Buffer.from([h & 255, (h >> 8) & 255, (h >> 16) & 255]),
    body,
  ]);
}

// THE FAILURE THIS PREVENTS IS NOT HYPOTHETICAL, it is the shape that ships: a CLODE_ZSTD (or a
// PATH `zstd`) that exits 0 and hands back exactly what it was given passes every cheap check —
// status 0, output present, nothing on stderr — and the carve then embeds the COMPRESSED FRAME as
// the asset's text. The build is green, `--version` is green, the mock PONG is green, and the
// target dies on its first real turn with upstream's own "embedded text asset is missing or
// corrupt". Only running the candidate on a KNOWN frame and comparing exact bytes catches it.
test('a decoder that only echoes its input is REFUSED, not taken as asset text', stderrOpts, () => {
  const plain = 'hand-built raw block, no Frame_Content_Size';
  const frame = new Uint8Array(rawZstdFrame(plain));
  // Control: the frame is real, and a real decoder round-trips it on BOTH paths. Without this
  // the row below could pass because the fixture is malformed rather than because the fake was
  // caught — the green-control lesson, applied here.
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }), plain);
  assert.strictEqual(bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: false }), plain);

  const fake = path.join(scratch(), 'passthru-zstd');
  // It honours the -o contract — copies its input to the named output file — so it is refused
  // for its BYTES (by host-provision's known-answer test), not for failing to write where told.
  fs.writeFileSync(fake, '#!/bin/sh\n# ignore every other flag; copy the last argument\'s bytes to the -o file\n'
    + 'eval "f=\\${$#}"; out=\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && { out=$2; shift; }; shift; done\n'
    + 'exec cat "$f" > "$out"\n');
  fs.chmodSync(fake, 0o755);
  const saved = process.env.CLODE_ZSTD;
  try {
    process.env.CLODE_ZSTD = fake;
    assert.throws(() => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }),
      /cannot decode them/,
      'a passthrough must be refused, never returned as the asset text');
    // ...and refused for its BYTES, as the comment above claims: host-provision's known-answer
    // test ran it through the real -o argv and compared what landed in the file. A fake whose -o
    // loop broke would be refused too, but for a different reason, and this would catch it.
    assert.throws(() => bunGraph.__zstdToTextForTest(frame, 0, frame.length, { forceCli: true }),
      /passthru-zstd\): ran fine but produced the wrong bytes/,
      'the refusal must name the reason: wrong bytes in the -o file');
  } finally {
    if (saved === undefined) delete process.env.CLODE_ZSTD; else process.env.CLODE_ZSTD = saved;
  }
});

// ---- layer 2: real providers -------------------------------------------------

// Resolve a provider the way the product does, then fall back to anything the test
// fixtures already know about. Skipping is reported with WHERE we looked.
function providers() {
  const found = [];
  const seen = new Set();
  const add = (p) => { if (p && fs.existsSync(p) && !seen.has(p)) { seen.add(p); found.push(p); } };
  add(process.env.CLODE_PROVIDER_BIN);
  add(process.env.CLODE_CLAUDE_BIN);
  try {
    const out = execFileSync(process.execPath, [path.join(REPO, 'scripts', 'probe', 'find-provider.mjs')],
      { encoding: 'utf8' }).trim();
    add(out);
  } catch { /* no provider on this box; reported by the skip message */ }
  try {
    const { VERSIONS, providerBin } = require('../lib/golden-shas-lib.cjs');
    for (const v of VERSIONS) add(providerBin(v));
  } catch { /* fixture lib unavailable */ }
  return found;
}

const PROVIDERS = providers();
const provOpts = {
  skip: PROVIDERS.length ? false
    : 'no Claude provider found (CLODE_PROVIDER_BIN, CLODE_CLAUDE_BIN, scripts/probe/find-provider.mjs, or the golden-shas store)',
};

test('every real provider decodes, and every JS row is NUL-framed and named', provOpts, () => {
  for (const bin of PROVIDERS) {
    const g = loadGraphFull(bin);
    assert.ok(g.count > 0, `${bin}: no rows`);
    // BOTH vfs shapes: a POSIX-built provider says /$bunfs/root/..., a Windows-built
    // one says B:/~BUN/root/... . This asserted the POSIX half alone and passed
    // everywhere until CI's Windows suite finally had a provider to check it against.
    assert.match(g.entryName, new RegExp('^' + BUNFS + '/'), `${bin}: entry ${g.entryName}`);
    const js = g.rows.filter((r) => r.loader === 1);
    assert.ok(js.length > 0, `${bin}: no js rows`);
    for (const r of js) {
      assert.match(r.name, new RegExp('^' + BUNFS + '/'), `${bin}: row ${r.index} name ${JSON.stringify(r.name)}`);
      assert.ok(r.contentsLength > 0, `${bin}: row ${r.index} empty contents`);
    }
  }
});

test('module_format partitions cleanly — a bundle is all-CJS or all-ESM, never mixed', provOpts, () => {
  // This is the fact clode branches on. If a bundle ever mixes formats, the
  // carve-vs-relink decision stops being a property of the BUNDLE and becomes a
  // property of each module, which is a different design. Fail loudly if so.
  for (const bin of PROVIDERS) {
    const g = loadGraphFull(bin);
    const formats = new Set(g.rows.filter((r) => r.loader === 1).map((r) => r.moduleFormat));
    assert.strictEqual(formats.size, 1, `${bin}: mixed module formats ${[...formats]}`);
    const only = [...formats][0];
    assert.ok(only === MODULE_FORMAT.ESM || only === MODULE_FORMAT.CJS,
      `${bin}: unknown module_format ${only} — upstream added a third shape; revisit the branch`);
  }
});

test('a CJS bundle decodes to the same entry bytes clode carves today', provOpts, () => {
  // The safety property for every currently-working user: bringing the table-driven
  // decoder in must not disturb the carve path. The decoded module is exactly the
  // wrapper plus the body carveBlocks returns.
  const { carveBlocks } = require('../../libexec/bundle-carve.cjs');
  const PRE = '// @bun @bytecode @bun-cjs\n(function(exports, require, module, __filename, __dirname) {';
  let checked = 0;
  for (const bin of PROVIDERS) {
    const g = loadGraphFull(bin);
    const js = g.rows.filter((r) => r.loader === 1);
    if (!js.length || js[0].moduleFormat !== MODULE_FORMAT.CJS) continue;
    const text = fs.readFileSync(bin, 'latin1');
    const cli = carveBlocks(text).find((b) => b.name && /entrypoints\/cli\.js$/.test(b.name));
    if (!cli) continue;
    const row = g.rows.find((r) => r.name === g.entryName);
    const decoded = text.slice(row.contentsStart, row.contentsEnd);
    assert.ok(decoded.startsWith(PRE), `${bin}: entry does not start with the CJS wrapper`);
    assert.strictEqual(decoded.slice(PRE.length, PRE.length + cli.body.length), cli.body,
      `${bin}: decoded entry body differs from the carve`);
    assert.strictEqual(decoded.slice(PRE.length + cli.body.length), '})\n',
      `${bin}: unexpected tail after the carved body`);
    checked++;
  }
  if (!checked) return; // no CJS-format provider present; the partition test covers shape
  assert.ok(checked > 0);
});

test('loadGraphFromBytes returns only js rows, keyed by module name', provOpts, () => {
  for (const bin of PROVIDERS) {
    const g = loadGraphFull(bin);
    const mods = loadGraphFromBytes(new Uint8Array(fs.readFileSync(bin)));
    assert.strictEqual(mods.size, g.rows.filter((r) => r.loader === 1).length, bin);
    for (const [name, src] of mods) {
      assert.match(name, new RegExp('^' + BUNFS + '/'), bin);
      assert.strictEqual(typeof src, 'string', bin);
    }
  }
});

// THE GUARD ABOVE MUST NOT NAME THE WRONG CAUSE. It asserts only that the child exited 0, and
// its message used to blame the stdin deadlock for every way that can fail. On 2026-08-29 a
// windows-latest runner ran out of disk; `C:\tools\zstd\zstd.EXE` exited 70 with
// `zstd: error 70 : Write error : cannot write block : No space left on device`; bun-graph
// reported that verbatim on the child's stderr — and the row still said "the decoder is
// streaming the frame through the child's stdin, which deadlocks under tjs". The real cause was
// sitting in `r.stderr` the whole time, and the wrong one cost a reviewer a diagnosis.
//
// A diagnostic that confidently names the wrong cause is worse than no diagnostic, so the three
// outcomes are told apart from the child's own result and asserted here — hermetically, with no
// zstd, no engine and no 6 MB fixture, so this row runs on every leg including the ones where
// the guard itself skips.
test('the deadlock guard tells a hung decode apart from a failed one', () => {
  const HUNG = describeDecodeFailure(3980022, {
    status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }), stdout: '', stderr: '',
  });
  assert.match(HUNG, /HUNG/, 'a timed-out child is the deadlock this guard exists for');
  assert.match(HUNG, /streaming the frame/,
    'and for THAT outcome the stdin claim is the right one to make');

  // The real CI failure, verbatim. It must NOT be reported as the deadlock.
  const FAILED = describeDecodeFailure(3980022, {
    status: 1, signal: null, error: undefined, stdout: '',
    stderr: 'Error: bun-graph: this provider embeds zstd-compressed assets and this runtime cannot '
      + 'decode them (C:\\tools\\zstd\\zstd.EXE exited 70: zstd: error 70 : Write error : cannot '
      + 'write block : No space left on device)',
  });
  assert.doesNotMatch(FAILED, /HUNG|streaming the frame/,
    'a decoder that FAILED and said why must not be reported as the stdin deadlock');
  assert.match(FAILED, /No space left on device/,
    "the decoder's own stderr is the diagnosis and must be quoted, not summarised away");
  assert.match(FAILED, /exited 1\b/);

  // Nonzero, silent: neither conclusion is available, and it must say so rather than pick one.
  const MUTE = describeDecodeFailure(3980022, { status: 3, signal: null, error: undefined, stdout: '', stderr: '   ' });
  assert.doesNotMatch(MUTE, /HUNG|streaming the frame/);
  assert.match(MUTE, /no output at all|said nothing/i);
});

// THE NO-ROOM SKIP, hermetically: it may fire only on a MEASURED shortfall. The runs it used to
// hide (35670438691, 35562770090, 35562521239) had exactly this stderr and no measurement at all.
test('the deadlock guard skips for no room ONLY when statfs proves the shortfall', () => {
  const ENOSPC = { status: 1, stdout: '', stderr: 'C:\\tools\\zstd\\zstd.EXE exited 70: zstd: error 70 : '
    + 'Write error : cannot write block : No space left on device' };
  const need = 10 << 20;
  assert.match(noRoomSkipReason(ENOSPC, need, need - 1, 'D:\\x') || '', /no room: .* had \d+ bytes free .* writes \d+/,
    'a no-room failure on a volume measured too small is a proven skip, and says both numbers');
  assert.strictEqual(noRoomSkipReason(ENOSPC, need, need, 'D:\\x'), null,
    'a volume with the room it needed did not run out of disk: FAIL with zstd\'s text');
  assert.strictEqual(noRoomSkipReason(ENOSPC, need, null, 'D:\\x'), null,
    'unmeasured free space proves nothing (an engine without statfsSync): FAIL, do not skip');
  assert.strictEqual(noRoomSkipReason({ ...ENOSPC, stderr: 'zstd: unsupported frame parameter' }, need, 0, 'D:\\x'), null,
    'a small disk does not excuse a failure that is not about room');
  assert.strictEqual(noRoomSkipReason({ status: 0, stdout: 'LEN 1', stderr: '' }, need, 0, 'D:\\x'), null,
    'a success is never skipped');
});

// UTF8-REPLACEMENT (libexec/bun-graph.cjs utf8): a row decodes to the same string on every engine,
// invalid bytes included, by the WHATWG rule. The reference is this process's TextDecoder (Node's
// is WHATWG's). The corpus: the sequence that split node from tjs on 2.1.283's woff2 font rows,
// every ill-formed shape by class, and a seeded fuzz of short byte strings over the bytes that
// matter. The same check then runs under tjs, where the engine's own decoder disagrees.
function utf8Corpus() {
  const out = [[0xF0, 0x9F, 0xC3, 0x9F], [0x15, 0xC3, 0x9F, 0x71], [0xE0, 0xC3, 0x9F], [0xC3], [0xF0, 0x9F, 0x98],
    [0xED, 0xA0, 0x80], [0xE0, 0x80, 0x80], [0xF4, 0x90, 0x80, 0x80], [0xC0, 0xAF], [0xFF], [0x80, 0x80],
    [0xEF, 0xBB, 0xBF, 0x61], [0xEF, 0xBB, 0xBF, 0xFF], [0xF0, 0x90, 0x80]];
  return out.concat(utf8Fuzz());
}
// THE FUZZ (observability Task 4): it drew with `(seed * 1103515245 + 12345) >>> 0`, a product past 2^53 that rounds,
// so its state cycled every 419 draws and its 4,000 strings were 2,457 distinct (measured 2026-11-19). It draws from
// test/lib/shape-census.cjs's intRng now, and the census below proves every ill-formed class is drawn.
const UTF8_POOL = [0x00, 0x41, 0x7F, 0x80, 0x8F, 0x90, 0x9F, 0xA0, 0xBF, 0xC0, 0xC2, 0xDF, 0xE0, 0xED, 0xEF, 0xF0, 0xF4, 0xF5, 0xFF];
const UTF8_SEED = 0x2BD, UTF8_N = 4000, UTF8_MAX_LEN = 7;
function utf8Fuzz(rnd = intRng(UTF8_SEED)) {
  const out = [];
  for (let i = 0; i < UTF8_N; i++) { const len = 1 + rnd(UTF8_MAX_LEN); const b = []; for (let j = 0; j < len; j++) b.push(UTF8_POOL[rnd(UTF8_POOL.length)]); out.push(b); }
  return out;
}
const cont = (x) => x >= 0x80 && x <= 0xbf;
// [shape, has(bytes)]: where a multi-byte sequence is well formed, and each way it is not (the WHATWG maximal-subpart cases)
const UTF8_SHAPES = [
  ['a valid 2-byte sequence', (b) => b.some((x, i) => x >= 0xc2 && x <= 0xdf && cont(b[i + 1]))],
  ['a valid 3-byte sequence', (b) => b.some((x, i) => ((x === 0xe0 && b[i + 1] >= 0xa0 && b[i + 1] <= 0xbf) || (x === 0xed && b[i + 1] >= 0x80 && b[i + 1] <= 0x9f)
    || x === 0xef && cont(b[i + 1])) && cont(b[i + 2]))],
  ['a valid 4-byte sequence', (b) => b.some((x, i) => ((x === 0xf0 && b[i + 1] >= 0x90 && b[i + 1] <= 0xbf) || (x === 0xf4 && b[i + 1] >= 0x80 && b[i + 1] <= 0x8f))
    && cont(b[i + 2]) && cont(b[i + 3]))],
  ['a lone continuation byte at the start', (b) => cont(b[0])],
  ['a lead truncated by the end', (b) => b[b.length - 1] >= 0xc2 && b[b.length - 1] <= 0xf4],
  ['a lead interrupted by a non-continuation', (b) => b.some((x, i) => x >= 0xc2 && x <= 0xf4 && i + 1 < b.length && !cont(b[i + 1]))],
  ['an overlong lead (C0, E0 80-9F, F0 80-8F)', (b) => b.some((x, i) => x === 0xc0 || (x === 0xe0 && b[i + 1] >= 0x80 && b[i + 1] <= 0x9f)
    || (x === 0xf0 && b[i + 1] >= 0x80 && b[i + 1] <= 0x8f))],
  ['a surrogate (ED A0-BF)', (b) => b.some((x, i) => x === 0xed && b[i + 1] >= 0xa0 && b[i + 1] <= 0xbf)],
  ['past U+10FFFF (F4 90-BF, F5-FF)', (b) => b.some((x, i) => x >= 0xf5 || (x === 0xf4 && b[i + 1] >= 0x90 && b[i + 1] <= 0xbf))],
];
// The floors: a floor written as a fraction of today's count is a regression tripwire on a deterministic count (the
// seeds are fixed), not a coverage requirement.
// Measured 2026-11-19 over the 4,000 intRng strings, floored at a third: 2-byte 388, 3-byte 100, lone continuation 1,320,
// truncated 1,471, interrupted 1,863, overlong 889, surrogate 58, past U+10FFFF 1,503. A valid 4-byte sequence needs four
// draws in a row from 19 bytes and was drawn 7 times; its floor is 3 (and utf8Corpus's fixed rows hold more).
const UTF8_FLOORS = {
  'a valid 2-byte sequence': 120, 'a valid 3-byte sequence': 30, 'a valid 4-byte sequence': 3, 'a lone continuation byte at the start': 400,
  'a lead truncated by the end': 450, 'a lead interrupted by a non-continuation': 600, 'an overlong lead (C0, E0 80-9F, F0 80-8F)': 290,
  'a surrogate (ED A0-BF)': 19, 'past U+10FFFF (F4 90-BF, F5-FF)': 500,
};
test('UTF8-REPLACEMENT\'s fuzz: distinct strings, every ill-formed class, an unbiased RNG (census)', (t) => {
  const shapes = [{ shape: 'a distinct byte string', min: 2800, has: firstSighting((b) => b.join(',')),
    why: 'most of 4,000 (short strings over 19 bytes repeat by chance; 3,149 measured); the float-rounded LCG gave 2,457' },
  ...UTF8_SHAPES.map(([shape, has]) => ({ shape, has, min: UTF8_FLOORS[shape], why: 'a third of the count measured 2026-11-19 (UTF8_FLOORS says each)' }))];
  const fuzz = census('UTF8-REPLACEMENT fuzz', shapes, utf8Fuzz());
  const bias = rngBias('UTF8-REPLACEMENT fuzz RNG', () => intRng(UTF8_SEED), [UTF8_MAX_LEN, UTF8_POOL.length]);
  for (const r of [fuzz, bias]) t.diagnostic(r.summary);
  assertCensus(assert, fuzz, bias);
});
const cps = (s) => Array.from(s, (ch) => ch.codePointAt(0));

test('UTF8-REPLACEMENT: invalid bytes decode by the WHATWG rule, as Node\'s TextDecoder does', () => {
  const corpus = utf8Corpus();
  for (const b of corpus) {
    const u = new Uint8Array(b);
    assert.deepStrictEqual(cps(bunGraph.__utf8ForTest(u, 0, u.length)), cps(new TextDecoder().decode(u)), JSON.stringify(b));
  }
  // The one that split the engines, stated: F0 9F is one maximal subpart, C3 9F is U+00DF.
  const u = new Uint8Array([0xF0, 0x9F, 0xC3, 0x9F]);
  assert.deepStrictEqual(cps(bunGraph.__utf8ForTest(u, 0, 4)), [0xFFFD, 0xDF]);
});

test('UTF8-REPLACEMENT: the same strings under tjs', (t) => {
  const { skipUnlessTjs, runLoader } = require('../lib/node-shim-helper.cjs');
  if (skipUnlessTjs(t)) return;
  const corpus = utf8Corpus();
  const want = corpus.map((b) => cps(new TextDecoder().decode(new Uint8Array(b))));
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'utf8-repl-'));
  try {
    const script = path.join(dir, 'probe.cjs');
    fs.writeFileSync(script, `const g = require(${JSON.stringify(path.join(REPO, 'libexec', 'bun-graph.cjs'))});\n`
      + `const corpus = ${JSON.stringify(corpus)};\n`
      + 'process.stdout.write(JSON.stringify(corpus.map((b) => { const u = new Uint8Array(b); '
      + 'return Array.from(g.__utf8ForTest(u, 0, u.length), (ch) => ch.codePointAt(0)); })));\n');
    const r = runLoader(script, [], { timeout: 120000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    const bad = corpus.filter((b, i) => JSON.stringify(got[i]) !== JSON.stringify(want[i]));
    assert.deepStrictEqual(bad, [], `${bad.length} of ${corpus.length} decode differently under tjs`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
