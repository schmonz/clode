'use strict';
// THE ONE-FILE BAUDE. baude is a single file: the patched Blink binary, then a payload (the musl loader followed
// by upstream's linux-x64-musl claude, both uncompressed), then a 96-byte trailer. Blink's own startup code
// (blink/patches/0005-baude-payload.patch, blink/baude.c) finds the trailer at the end of its executable, unpacks
// the payload once into a verified cache and runs claude from there. This module is the writer; the two sides
// share this layout and nothing else, so test/runtimes/blink/baude-blobulate.test.cjs pins it with a byte-for-byte golden.
//
// TRAILER, the last 96 bytes, little-endian:
//   0  magic[8]        'BAUDE01\0'
//   8  u64 payloadOffset  where the loader starts (= the size of Blink)
//  16  u64 loaderLen
//  24  u64 claudeLen
//  32  u8 sha256[32]   of loader ‖ claude; the unpacker refuses to run a payload that does not hash to this
//  64  u8 version[24]  the upstream version, NUL-padded (informational; the unpacker keys its cache on sha256)
//  88  u64 reserved    0
// A trailer is valid only if payloadOffset + loaderLen + claudeLen + 96 equals the file size, so a truncated or
// extended file reads as "no trailer" rather than as a payload at the wrong place.
//
// ATOMIC: written to `out.tmp.<host>.<pid>` (partialOwner, below), fsynced, given mode 0755, then renamed over `out`. A failure anywhere
// removes the temp file, so `out` is either the previous file or the complete new one, never a partial.
// STREAMED: claude is ~324 MB; it is copied in fixed chunks, never held whole.
// readTrailer uses no Buffer (Uint8Array and DataView), the same portability rule as bun-graph.cjs.
const crypto = require('node:crypto');
const fs = require('node:fs');

const TRAILER_SIZE = 96;
const MAGIC = [0x42, 0x41, 0x55, 0x44, 0x45, 0x30, 0x31, 0x00]; // 'BAUDE01\0'
const VERSION_SIZE = 24;
const CHUNK = 1024 * 1024;

// WHO WROTE A TEMP FILE: `<host>.<pid>`, the tail of every temp name the launcher writes (this module's `out.tmp.`, and
// fetchIntoVersions' `.clode-partial.`). A sweep (clode-launch.cjs sweepDeadPartials) removes only its own host's
// temps whose pid is dead: with a HOME shared over NFS another host's live pid can look dead here. The hostname is
// reduced to [A-Za-z0-9-] so the tag holds no dot and the name parses back unambiguously. Here rather than in
// clode-launch.cjs because that module requires this one.
function hostTag(host = require('node:os').hostname()) {
  return String(host).replace(/[^A-Za-z0-9-]/g, '-').slice(0, 64) || 'unknown-host';
}
function partialOwner() { return `${hostTag()}.${process.pid}`; }

// Copy all of `src` to fd `outFd`, feeding each chunk to `hash` when given. Returns the byte count.
function copyInto(outFd, src, hash) {
  const inFd = fs.openSync(src, 'r');
  try {
    const buf = new Uint8Array(CHUNK);
    let total = 0;
    for (;;) {
      const n = fs.readSync(inFd, buf, 0, CHUNK, null);
      if (n === 0) return total;
      const chunk = buf.subarray(0, n);
      if (hash) hash.update(chunk);
      if (outFd !== null) {
        for (let off = 0; off < n;) off += fs.writeSync(outFd, chunk, off, n - off);
      }
      total += n;
    }
  } finally { fs.closeSync(inFd); }
}

// The native node:crypto shim buffers every input to support hash.copy().
// No copies are needed for a payload. Feed the native streaming API directly.
function payloadHasher() {
  const engine = globalThis.__clodeTjsHashing;
  if (!engine) return crypto.createHash('sha256');
  const h = engine.createHash('sha256');
  return {
    update(chunk) { h.update(chunk); },
    digest() {
      const hex = h.digest();
      if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('invalid native SHA-256 result');
      return Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
    },
  };
}

function payloadHash(loader, guest) {
  const hash = payloadHasher();
  copyInto(null, loader, hash);
  copyInto(null, guest, hash);
  return toHex(new Uint8Array(hash.digest()));
}

function encodeTrailer({ payloadOffset, loaderLen, claudeLen, sha256, version }) {
  const t = new Uint8Array(TRAILER_SIZE);
  const v = new DataView(t.buffer);
  t.set(MAGIC, 0);
  v.setBigUint64(8, BigInt(payloadOffset), true);
  v.setBigUint64(16, BigInt(loaderLen), true);
  v.setBigUint64(24, BigInt(claudeLen), true);
  t.set(sha256, 32);
  t.set(version, 64);
  v.setBigUint64(88, 0n, true);
  return t;
}

async function blobulateBaude({ blink, loader, claude, version, out }) {
  const vbytes = new TextEncoder().encode(String(version));
  if (vbytes.length > VERSION_SIZE) {
    throw new Error(`clode: baude version ${JSON.stringify(version)} is longer than ${VERSION_SIZE} bytes`);
  }
  const tmp = `${out}.tmp.${partialOwner()}`;
  let fd = fs.openSync(tmp, 'w', 0o600);
  let ok = false;
  try {
    const payloadOffset = copyInto(fd, blink, null);
    const hash = payloadHasher();
    const loaderLen = copyInto(fd, loader, hash);
    const claudeLen = copyInto(fd, claude, hash);
    const digest = new Uint8Array(hash.digest());
    const version24 = new Uint8Array(VERSION_SIZE);
    version24.set(vbytes);
    const trailer = encodeTrailer({ payloadOffset, loaderLen, claudeLen, sha256: digest, version: version24 });
    for (let off = 0; off < trailer.length;) off += fs.writeSync(fd, trailer, off, trailer.length - off);
    fs.fsyncSync(fd);
    fs.fchmodSync(fd, 0o755);
    // Forgotten as soon as it is closed: if the rename then fails, the cleanup must not close the number again,
    // which by then may be another file's.
    const closing = fd;
    fd = null;
    fs.closeSync(closing);
    fs.renameSync(tmp, out);
    ok = true;
    return { out, sha256: toHex(digest) };
  } finally {
    if (!ok) {
      if (fd !== null) try { fs.closeSync(fd); } catch { /* the error that brought us here matters more */ }
      fs.rmSync(tmp, { force: true });
    }
  }
}

function toHex(u8) {
  let s = '';
  for (const b of u8) s += b.toString(16).padStart(2, '0');
  return s;
}

// The trailer of a whole file's bytes, or null when the file does not end in a valid one.
function readTrailer(u8) {
  if (!u8 || u8.length < TRAILER_SIZE) return null;
  return decodeTrailer(u8.subarray(u8.length - TRAILER_SIZE), u8.length);
}

// The same, reading only the last TRAILER_SIZE bytes of the file at `file` (a baude is ~330 MB; the launcher asks
// which one holds a payload by its sha256). null when the file is missing, short, or does not end in a valid trailer.
function readTrailerFromFile(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < TRAILER_SIZE) return null;
    const tail = new Uint8Array(TRAILER_SIZE);
    if (fs.readSync(fd, tail, 0, TRAILER_SIZE, size - TRAILER_SIZE) !== TRAILER_SIZE) return null;
    return decodeTrailer(tail, size);
  } finally { fs.closeSync(fd); }
}

// x[0..n) equals y[0..n)? Four bytes at a time. carriesBlink on the 5.2 MB Blink, MEASURED 2026-12-19 (Linux dev
// container, 20 calls, warm cache): byte loop 10.5 ms, BigUint64Array 14.7 ms, Uint32Array 4.4 ms per call.
function sameBytes(x, y, n) {
  const words = n >>> 2;
  const a = new Uint32Array(x.buffer, x.byteOffset, words);
  const b = new Uint32Array(y.buffer, y.byteOffset, words);
  for (let i = 0; i < words; i++) if (a[i] !== b[i]) return false;
  for (let i = words << 2; i < n; i++) if (x[i] !== y[i]) return false;
  return true;
}

// Does the baude at `file` begin with exactly the bytes of the Blink at `blink`? A baude is Blink followed by its
// payload, so this is "was it blobulated from this Blink": its trailer's payloadOffset is Blink's size, and those
// bytes match. False when `file` is not a baude at all. The launcher asks before reusing a baude, so a rebuilt Blink
// (a Blink fix) reaches versions already blobulated. Costs one read of each Blink-sized prefix (~5 MB), compared in
// chunks; no hashing, nothing written.
function carriesBlink(file, blink) {
  const t = readTrailerFromFile(file);
  if (!t) return false;
  let a; let b;
  try {
    a = fs.openSync(file, 'r');
    b = fs.openSync(blink, 'r');
    if (fs.fstatSync(b).size !== t.payloadOffset) return false;
    const x = new Uint8Array(CHUNK);
    const y = new Uint8Array(CHUNK);
    for (let off = 0; off < t.payloadOffset;) {
      const want = Math.min(CHUNK, t.payloadOffset - off);
      if (fs.readSync(a, x, 0, want, off) !== want || fs.readSync(b, y, 0, want, off) !== want) return false;
      if (!sameBytes(x, y, want)) return false;
      off += want;
    }
    return true;
  } catch { return false; } finally {
    if (a !== undefined) fs.closeSync(a);
    if (b !== undefined) fs.closeSync(b);
  }
}

// `tail` is the last TRAILER_SIZE bytes of a file of `fileSize` bytes.
function decodeTrailer(t, fileSize) {
  for (let i = 0; i < MAGIC.length; i++) if (t[i] !== MAGIC[i]) return null;
  const v = new DataView(t.buffer, t.byteOffset, TRAILER_SIZE);
  const payloadOffset = v.getBigUint64(8, true);
  const loaderLen = v.getBigUint64(16, true);
  const claudeLen = v.getBigUint64(24, true);
  if (v.getBigUint64(88, true) !== 0n) return null;
  if (payloadOffset + loaderLen + claudeLen + BigInt(TRAILER_SIZE) !== BigInt(fileSize)) return null;
  const vb = t.subarray(64, 64 + VERSION_SIZE);
  const end = vb.indexOf(0);
  return {
    payloadOffset: Number(payloadOffset),
    loaderLen: Number(loaderLen),
    claudeLen: Number(claudeLen),
    sha256: toHex(t.subarray(32, 64)),
    version: new TextDecoder().decode(end === -1 ? vb : vb.subarray(0, end)),
  };
}

module.exports = { payloadHash, hostTag, partialOwner, blobulateBaude, readTrailer, readTrailerFromFile, carriesBlink, TRAILER_SIZE };
