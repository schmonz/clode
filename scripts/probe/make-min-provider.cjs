'use strict';
// make-min-provider.cjs — pre-carve the ~240MB upstream Claude Code provider
// down to a ~17.5MB SYNTHETIC provider that clode's extractor still carves
// correctly, but in a fraction of the RAM/CPU.
//
// WHY: `clode build` reads the provider bundle by CARVING the JS out of the Bun
// binary (arch-independent — it never execs it). carveBlocks slurps the whole
// file as a latin1 string + matchAll, so a 240MB binary peaks >512MB and scans
// for many minutes. On the netbsd-sparc leg the blobulate runs IN the sun4m guest
// (SS-20 @ 512MB RAM, the hardware ceiling, under TCG) — the full binary OOMs
// ("out of swap") and is glacial. A minimal file containing ONLY the
// entrypoints/cli.js @bun-cjs block (with the name sentinel + markers the
// carver keys on) reduces that to ~17.5MB: it fits, and it's fast. The carve is
// arch-independent, so producing it on the x64 runner and shipping the small
// file to the guest changes nothing about the extracted cli.cjs.
//
// Used by BOTH the CI build-leg (qemu-* smoke provider staging) and the local
// docker-loop harness — keep it here (committed) so neither forks the logic.
//
// Usage: node scripts/probe/make-min-provider.cjs <real-provider> <out-min-provider>
const fs = require('node:fs');
const path = require('node:path');
const { carveBlocks } = require(path.join(__dirname, '..', '..', 'libexec', 'bundle-carve.cjs'));

// ZSTD FRAME MAGIC. Named here rather than imported because bun-graph keeps its copy
// private; four bytes duplicated is cheaper than a new export, and the self-check below
// re-decodes with bun-graph's own reader, so a disagreement cannot go unnoticed.
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const isZstdFrame = (b) => b.length >= 4 && ZSTD_MAGIC.every((m, i) => b[i] === m);

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: node scripts/probe/make-min-provider.cjs <in-provider> <out-min-provider>');
  process.exit(2);
}

// TWO SHAPES. Through 2.1.241 a provider carves to ONE @bun-cjs block and the synthetic
// form below reproduces it. From 2.1.243 it is a code-split ESM graph with no such block,
// and this script exited 1 with "format changed?" — which is what broke the netbsd-sparc
// leg on 2026-08-25, the ONE leg that needs a minimised provider at all.
//
// The split shape needs a real (if minimal) Bun container: the module table plus the
// Offsets struct and trailer, so libexec/bun-graph.cjs can decode it. We keep only the JS
// module rows and drop the bytecode blobs, sourcePaths and non-JS assets — which is where
// the size goes. Rows are emitted in the layout bun-graph asserts:
//     [name]\0[contents]\0   with contents at name.off + name.len + 1
// and the whole file is laid out base=0, so every offset is a file offset.
function writeMinSplitProvider(inPath, outPath) {
  const bg = require(path.join(__dirname, '..', '..', 'libexec', 'bun-graph.cjs'));
  const { loadGraphFull } = bg;
  const g = loadGraphFull(inPath);
  const src = fs.readFileSync(inPath);
  // JS MODULES **AND TEXT ASSETS**. Keeping only loader 1 was right until Claude Code
  // 2.1.246, which moved 164 files (118 .md — prompt preambles, quickrefs) out of JS and
  // into embedded text rows the bundle require()s by name. Dropping them still MINIMISES
  // fine and still self-checks fine, and the target it produces boots and then dies on its
  // first turn: "cannot resolve /$bunfs/root/loopAutonomousPreamble-*.md". A provider that
  // passes every check here and fails at runtime is the worst shape this script can take,
  // so the filter names what it keeps and why.
  //
  // LOADER 5 IS KEPT TOO, since 2.1.251. It used to hold only the chart/hljs/mermaid blobs, so
  // dropping it was free; that release moved 94 embedded assets from loader 13 into it by
  // COMPRESSING them, and dropping those ships a provider whose target dies on its first turn
  // with "embedded text asset is missing or corrupt". Rows by loader, measured:
  //
  //     2.1.250   {"1":1777, "5":4,   "10":5, "13":166}
  //     2.1.251   {"1":1799, "5":101, "10":5, "13":72}
  //
  // Every loader-5 row in both versions is a zstd frame and every one is referenced by a module,
  // so there is nothing here to filter — and the three blobs that motivated dropping it were
  // themselves already referenced, i.e. already missing from every target ever built.
  //
  // Still dropped, deliberately: loader 10 (napi) — the native .node modules, which a built
  // target does not load. That is measured, not assumed: inspect reports them as disabled
  // features under loose JS, and the tjs targets have never had them.
  //
  // THIS SET MUST AGREE WITH loadAssetsFromBytes IN libexec/bun-graph.cjs. If it does not, a
  // minimised provider and a real one carve to different graphs and the difference is invisible
  // until a leg dies — which is why the self-check below re-decodes with that very function.
  //
  // DERIVED, NOT RESTATED, from the same LOADER_POLICY the carve's referenced-but-unserved gate
  // reads (libexec/extract-claude-js.cjs). A hand-written `new Set([1, 13, 5])` here was a third
  // copy of a decision that has already been wrong twice, and the one copy CI actually builds
  // from — every leg minimises. Declaring a new loader as served now reaches the minimiser for
  // free; declaring one excluded keeps it dropped here, deliberately, exactly as loader 10 is.
  const { LOADER_POLICY } = require(path.join(__dirname, '..', '..', 'libexec', 'extract-claude-js.cjs'));
  const KEEP = new Set(Object.keys(LOADER_POLICY)
    .filter((n) => LOADER_POLICY[n] !== 'excluded').map(Number));
  const rows = g.rows.filter((r) => KEEP.has(r.loader));
  if (!rows.some((r) => r.loader === 1)) throw new Error('no js-loader rows in the module table');

  // DECOMPRESSED HERE, ON THE RUNNER, and that is the point of minimising at all.
  // 2.1.251 embeds 101 of its assets as zstd frames, and copying those frames through
  // verbatim made the minimised provider need a zstd decoder in the guest that receives
  // it — which is precisely the runtime that has none. tjs has no zstd, node-shim's zlib
  // deliberately has none, so a shipped clode can only SPAWN a host `zstd`; and the
  // netbsd-sparc guest is our own pinned wd0 image with no zstd/unzstd/zstdcat anywhere
  // and no guest-packages to add one (verified 2026-08-29 by booting that exact image
  // under qemu-system-sparc). The leg died with `smoke-exit=1` four minutes in, every run.
  //
  // Decoding here is not a workaround for upstream's format — it is the other half of it.
  // The bundle reads an embedded asset as `s(t) ? Bun.zstdDecompressSync(t) : t`, i.e.
  // CONDITIONAL on the magic, so a plain row is something upstream already handles. And
  // the work moves from a 512MB sun4m under TCG to a fat x64 runner, which is the whole
  // reason this script exists.
  //
  // Decoded with bun-graph's own reader rather than a second call to zlib: that reader
  // refuses a concatenated frame sequence and checks Frame_Content_Size, and using it
  // means the bytes written here are BY CONSTRUCTION the bytes a real carve would have
  // produced from the real provider.
  const decoded = bg.loadAssetsFromBytes(new Uint8Array(src.buffer, src.byteOffset, src.length));

  const enc = new TextEncoder();
  const chunks = [];
  const meta = [];
  let inflated = 0;
  let off = 0;
  for (const r of rows) {
    const name = enc.encode(r.name);
    let body = src.subarray(r.contentsStart, r.contentsEnd);
    if (isZstdFrame(body)) {
      const text = decoded.get(r.name);
      if (text === undefined) {
        throw new Error(`row ${r.name} is a zstd frame but bun-graph did not stage it as an asset`);
      }
      body = Buffer.from(text, 'utf8');
      inflated++;
    }
    meta.push({ nameOff: off, nameLen: name.length,
                bodyOff: off + name.length + 1, bodyLen: body.length,
                loader: r.loader, moduleFormat: r.moduleFormat, name: r.name });
    chunks.push(name, Uint8Array.of(0), body, Uint8Array.of(0));
    off += name.length + 1 + body.length + 1;
  }
  const dataLen = off;
  const tableOff = dataLen;
  const table = new Uint8Array(rows.length * 52);
  const dv = new DataView(table.buffer);
  meta.forEach((m, i) => {
    const b = i * 52;
    dv.setUint32(b + 0, m.nameOff, true);  dv.setUint32(b + 4, m.nameLen, true);
    dv.setUint32(b + 8, m.bodyOff, true);  dv.setUint32(b + 12, m.bodyLen, true);
    // +16 must be {0,0}; +24/+32/+40 (blobA/blobB/sourcePath) stay empty — that is the
    // whole size win, and bun-graph skips empty fields in its contiguity walk.
    table[b + 49] = m.loader;
    table[b + 50] = m.moduleFormat;
  });
  const entryIdx = meta.findIndex((m) => m.name === g.entryName);
  if (entryIdx < 0) throw new Error(`entry ${g.entryName} is not a js row`);

  const h = tableOff + table.length + 1;            // 1 pad byte, as real containers have
  const offs = new Uint8Array(32);
  const odv = new DataView(offs.buffer);
  odv.setBigUint64(0, BigInt(h), true);             // byteCount, with base = 0
  odv.setUint32(8, tableOff, true);
  odv.setUint32(12, table.length, true);
  odv.setUint32(16, entryIdx, true);

  const TRAILER = enc.encode('\n---- Bun! ----\n');
  // CARRY THE SOURCE PROVIDER'S CONTAINER MAGIC, so the minimised file still says which
  // PLATFORM it was carved from. `providerPlatformOf` reads the first 16 bytes for a
  // Mach-O/PE/ELF header, and a purely synthetic container has none — so every minimised
  // provider answered "unknown", and since every leg that builds goes through
  // stage-provider.mjs (which minimises unconditionally), the platform half of the extract
  // cache key was `unknown` for exactly the providers CI builds from. A linux carve and a
  // darwin carve of the same version still shared a key, which is the bug that shipped a
  // darwin quaude unable to read the login Keychain.
  //
  // A PREFIX IS FREE HERE, and that is not luck: `decodeBunGraph` locates everything from the
  // END (`base = trailerStart - 32 - byteCount`), exactly as it must for a real provider,
  // where the container is appended to a complete executable. Copying the real header bytes
  // in front is therefore the same shape the real thing has, not a hack around the layout —
  // and the self-check below re-decodes the result to prove it.
  // And its ARCH: containerHeader runs a PE's prefix through its COFF Machine field, which sits
  // past the first 64 bytes (providerArchOf answered null for every minimised win32 provider).
  const out = Buffer.concat([
    providerFactsHeader(inPath),
    ...chunks.map((c) => Buffer.from(c)),
    Buffer.from(table), Buffer.alloc(1), Buffer.from(offs), Buffer.from(TRAILER),
  ]);
  fs.writeFileSync(outPath, out);
  return { modules: rows.filter((r) => r.loader === 1).length,
           assets: rows.filter((r) => r.loader === 13 || r.loader === 5).length,
           inflated, bytes: out.length, entry: g.entryName, from: src.length };
}

const { isSplitBundle, providerFacts, providerFactsHeader } = require(path.join(__dirname, '..', '..', 'libexec', 'extract-claude-js.cjs'));
// providerFacts (extract-claude-js.cjs) of the source and of the minimised provider must be the same object.
function factsSurvive() {
  const src = JSON.stringify(providerFacts(inPath));
  const out = JSON.stringify(providerFacts(outPath));
  if (src !== out) {
    console.error(`make-min-provider: SELF-CHECK FAILED — the source provider's facts are ${src} but the minimised `
      + `one's are ${out}; carry the missing one in providerFactsHeader (libexec/extract-claude-js.cjs)`);
    process.exit(1);
  }
}
if (isSplitBundle(inPath)) {
  let r;
  try { r = writeMinSplitProvider(inPath, outPath); }
  catch (e) {
    console.error(`make-min-provider: could not minimise the code-split provider ${inPath}: ${e.message}`);
    process.exit(1);
  }
  console.error(`make-min-provider: ${r.modules} modules + ${r.assets} text assets `
    + `(${r.inflated} zstd rows decompressed) -> ${outPath}: ${r.bytes} bytes (from ${r.from})`);
  // SELF-CHECK, same contract as the CJS path: the product must decode to the same graph.
  // COUNT BOTH CLASSES SEPARATELY. Comparing a written ROW count against a re-decoded
  // MODULE count worked only while every row was a module; the moment text assets were
  // kept, the check failed on a provider that was in fact perfect — and a self-check that
  // cries wolf is one people learn to pass by deleting.
  const bg = require(path.join(__dirname, '..', '..', 'libexec', 'bun-graph.cjs'));
  const check = bg.loadGraph(outPath);
  const checkAssets = bg.loadAssets(outPath);
  if (check.size !== r.modules || checkAssets.size !== r.assets) {
    console.error(`make-min-provider: SELF-CHECK FAILED — re-decode got ${check.size} modules `
      + `+ ${checkAssets.size} assets, wanted ${r.modules} + ${r.assets}`);
    process.exit(1);
  }
  if (!isSplitBundle(outPath)) {
    console.error('make-min-provider: SELF-CHECK FAILED — the minimised provider is not recognised as split');
    process.exit(1);
  }
  // Every fact the build reads out of the binary must survive minimisation (the platform, or the extract cache key
  // cannot tell a linux carve from a darwin one; the arch; the Bun) — see the prefix note in writeMinSplitProvider.
  factsSurvive();
  const srcPlatform = providerFacts(inPath).platform;
  // NO ZSTD FRAME MAY SURVIVE. The self-checks above all run HERE, on a Node that has a
  // decoder, so every one of them passes on a provider the target cannot read — which is
  // exactly how this shipped. Read the written bytes back and refuse a frame outright.
  const outFull = bg.loadGraphFull(outPath);
  const stillCompressed = outFull.rows.filter((row) =>
    isZstdFrame(outFull.bytes.subarray(row.contentsStart, row.contentsEnd))).map((row) => row.name);
  if (stillCompressed.length) {
    console.error(`make-min-provider: SELF-CHECK FAILED — ${stillCompressed.length} row(s) are `
      + `still zstd frames (${stillCompressed.slice(0, 3).join(', ')}...). A guest with no zstd `
      + 'cannot carve this provider, and every other check here runs on a Node that can.');
    process.exit(1);
  }
  console.error(`make-min-provider: self-check ok (${check.size} modules, entry ${r.entry}, `
    + `platform ${srcPlatform})`);
  process.exit(0);
}

const data = fs.readFileSync(inPath, 'latin1');
const blocks = carveBlocks(data);
const cli = blocks.find((b) => (b.name || '').endsWith('entrypoints/cli.js'));
if (!cli) {
  console.error(`make-min-provider: no entrypoints/cli.js @bun-cjs block in ${inPath} (format changed?)`);
  process.exit(1);
}
console.error(`make-min-provider: carved entrypoints/cli.js: ${cli.body.length} bytes (from a ${data.length}-byte provider)`);

// Reconstruct the minimal carvable form carveBlocks/extract expect:
//   <name>\0 // @bun @bun-cjs\n(function(exports, require, module, __filename, __dirname) {<body>})\0
// nearestName() scans back <=4KB for `...js\0`; the body runs to the next \0 and
// gets a trailing `})` stripped — so re-append `})` and a NUL.
const NUL = '\x00';
const marker = '// @bun @bun-cjs\n(function(exports, require, module, __filename, __dirname) {';
const synth = 'entrypoints/cli.js' + NUL + marker + cli.body + '})' + NUL;
// The same platform-carrying header prefix the split path writes, and for the same reason: a
// synthetic provider has no Mach-O/ELF magic, so `providerPlatformOf` answers "unknown" and the
// extract cache key stops distinguishing a linux carve from a darwin one. Safe here because
// carveBlocks finds the block by its MARKER and then scans BACK at most 4KB for a `...js\0`
// name — and the trailing NUL below means that scan can never wander into the header bytes.
const hdr = Buffer.concat([providerFactsHeader(inPath), Buffer.from([0])]);
fs.writeFileSync(outPath, Buffer.concat([hdr, Buffer.from(synth, 'latin1')]));
console.error(`make-min-provider: wrote ${outPath}: ${synth.length + hdr.length} bytes`);

// Self-check: re-carve the synthetic file; the cli.js body must round-trip.
const rt = carveBlocks(fs.readFileSync(outPath, 'latin1'));
const rtCli = rt.find((b) => (b.name || '').endsWith('entrypoints/cli.js'));
if (!rtCli || rtCli.body.length !== cli.body.length) {
  console.error(`make-min-provider: SELF-CHECK FAILED — re-carve got ${rtCli ? rtCli.body.length : 'none'} vs ${cli.body.length}`);
  process.exit(1);
}
factsSurvive();
console.error('make-min-provider: self-check ok (synthetic provider re-carves to the same cli.js body)');
