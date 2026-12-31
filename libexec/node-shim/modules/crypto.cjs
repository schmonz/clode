'use strict';
// node:crypto — surface: createHash and createHmac for md5, sha1, sha224/256/384/512, sha512-224/256 and
// sha3-224/256/384/512 (and node's aliases for them), randomUUID, randomBytes, randomFillSync, randomInt,
// timingSafeEqual, getHashes, constants, webcrypto and subtle passthrough, X509Certificate's byte-answered members. The
// digests are txiki's native tjs:hashing (internal/hash.cjs), never a hash written in JS, and are held to host
// node by test/shim/node-shim-crypto.test.cjs. The asymmetric/KDF surface (createSign/Verify,
// createPrivateKey/PublicKey, scrypt, and X509Certificate's key and name members) is NOT implemented here —
// this build has no native OpenSSL and a wrong stub would violate fail-loud, so they remain walls (see
// phase3-api-coverage.md "needs-investigation").
const hash = require('./../internal/hash.cjs');
const codec = require('./../internal/codec.cjs');
const { invalidArgType } = require('./../internal/node-errors.cjs');
const te = new TextEncoder();

function toBytes(data, enc) {
  if (typeof data === 'string') {
    if (!enc || enc === 'utf8' || enc === 'utf-8') return te.encode(data);
    // node's update(string, 'hex') refuses an odd length outright (ERR_INVALID_ARG_VALUE, before hashing anything)
    // and otherwise reads hex as Buffer.from does: whole pairs up to the first bad one.
    const c = codec.codecOf(enc);
    if (c === 'hex' && data.length % 2) {
      throw Object.assign(new TypeError(`The argument 'encoding' is invalid for data of length ${data.length}. Received '${enc}'`), { code: 'ERR_INVALID_ARG_VALUE' });
    }
    if (c) return codec.decode(data, c);
    return new Uint8Array(globalThis.Buffer.from(data, enc));
  }
  return new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength ?? data.length);
}

function encodeDigest(d, enc) {
  const c = codec.codecOf(enc);
  if (c) return codec.encode(d, c);
  if (enc) return globalThis.Buffer.from(d).toString(enc);
  return globalThis.Buffer.from(d);
}

// node's own refusals of an algorithm it does not know, word for word: createHash throws a plain Error with no
// code, createHmac a TypeError with ERR_CRYPTO_INVALID_DIGEST.
function createHash(alg) {
  const name = hash.nodeName(alg);
  if (!name) throw new Error('Digest method not supported');
  return hashObject(name, []);
}

// Node's answer to using a Hash or Hmac after digest(): "Digest already called", ERR_CRYPTO_HASH_FINALIZED.
const finalizedError = () => Object.assign(new Error('Digest already called'), { code: 'ERR_CRYPTO_HASH_FINALIZED' });

// hash.copy(): a new Hash with this one's state so far, which then goes its own way. 2.1.330's request
// digest (requestDigest) hashes a shared message prefix once and copy()s it for each continuation; without
// copy() every request logged "TypeError: not a function" and recorded no digest. Like node, copying a hash
// that has already been digested throws ERR_CRYPTO_HASH_FINALIZED, as update() and a second digest() do.
// tjs:hashing has no copy, so a Hash keeps its (copied) input chunks and hashes them at digest().
function hashObject(name, chunks) {
  let finalized = false;
  return {
    update(data, enc) {
      if (finalized) throw finalizedError();
      chunks.push(toBytes(data, enc).slice());
      return this;
    },
    copy() {
      if (finalized) throw finalizedError();
      return hashObject(name, chunks.slice());
    },
    digest(enc) {
      if (finalized) throw finalizedError();
      finalized = true;
      return encodeDigest(hash.digestChunks(name, chunks), enc);
    },
  };
}

// HMAC (RFC 2104) over the native digest, with the algorithm's own block size.
function createHmac(alg, key) {
  const name = hash.nodeName(alg);
  if (!name) throw Object.assign(new TypeError(`Invalid digest: ${alg}`), { code: 'ERR_CRYPTO_INVALID_DIGEST' });
  const BLOCK = hash.blockSize(name);
  let k = toBytes(key);
  if (k.length > BLOCK) k = hash.digestChunks(name, [k]);
  const kpad = new Uint8Array(BLOCK); kpad.set(k);
  const ipad = new Uint8Array(BLOCK), opad = new Uint8Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) { ipad[i] = kpad[i] ^ 0x36; opad[i] = kpad[i] ^ 0x5c; }
  const chunks = [ipad];
  let finalized = false;
  // As node's Hmac: update() copies what it is given (a buffer changed afterwards does not change the digest),
  // update() after digest() throws ERR_CRYPTO_HASH_FINALIZED, and a second digest() answers an EMPTY digest
  // (node's Hmac.prototype.digest), unlike a Hash, which throws.
  return {
    update(data, enc) {
      if (finalized) throw finalizedError();
      chunks.push(toBytes(data, enc).slice());
      return this;
    },
    digest(enc) {
      if (finalized) return encodeDigest(new Uint8Array(0), enc);
      finalized = true;
      const innerHash = hash.digestChunks(name, chunks);
      return encodeDigest(hash.digestChunks(name, [opad, innerHash]), enc);
    },
  };
}

// Constant-time equality of two equal-length byte views (throws on length
// mismatch, like Node). The compare itself is branch-free over the byte diff.
function timingSafeEqual(a, b) {
  const ua = new Uint8Array(a.buffer ?? a, a.byteOffset ?? 0, a.byteLength ?? a.length);
  const ub = new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength ?? b.length);
  if (ua.length !== ub.length) throw new RangeError('Input buffers must have the same byte length');
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

// WEBCRYPTO CAPS getRandomValues AT 65536 BYTES PER CALL; node's randomBytes has no cap.
// Asking for more threw QuotaExceededError — found 2026-08-25 by a test requesting 200000
// bytes. Fill in chunks so the shim matches node's contract instead of the web platform's.
const RNG_CHUNK = 65536;
function fillRandom(view) {
  for (let off = 0; off < view.length; off += RNG_CHUNK) {
    crypto.getRandomValues(view.subarray(off, Math.min(off + RNG_CHUNK, view.length)));
  }
  return view;
}

function randomFillSync(buf, offset = 0, size) {
  const view = new Uint8Array(buf.buffer ?? buf, buf.byteOffset ?? 0, buf.byteLength ?? buf.length);
  const end = size === undefined ? view.length : offset + size;
  fillRandom(view.subarray(offset, end));
  return buf;
}

// node:crypto's randomInt — NEW REQUIREMENT AT UPSTREAM 2.1.278, and its absence was
// not a graceful degradation. The bundle's Ink renderer grew a graphics-id allocator
// whose CLASS FIELD initializer is `nextWide = randomInt(min, max)`, so the field runs
// while the render root is being CONSTRUCTED. A missing export therefore threw a bare
// "not a function" (quickjs TypeErrors carry no name) out of the root constructor, the
// rejection was swallowed by the bundle's own handler, and the interactive TUI simply
// never painted: zero bytes on the pty, 0% CPU, event loop still alive. `-p` was
// unaffected, so every headless gate stayed green. Measured 2026-09-22 by bisecting the
// startup with trace markers; see test/fidelity/RESULTS.md.
//
// SEMANTICS ARE NODE'S, not "a random number in range": min inclusive, max EXCLUSIVE,
// both safe integers, max > min, and the range capped at 2**48 exactly as node caps it.
// The sampler is rejection sampling over whole bytes with the value masked down to the
// range's bit width first, so at most half of the draws are ever rejected and the result
// is uniform — a plain `% range` would be biased, which for an id allocator means
// collisions clustering at the low end.
const RANDOM_INT_MAX_RANGE = 281474976710656; // 2**48, node's own cap
function randomInt(min, max, cb) {
  if (typeof max === 'function') { cb = max; max = undefined; }
  if (max === undefined) { max = min; min = 0; }
  if (typeof min !== 'number' || typeof max !== 'number') {
    throw new TypeError('The "min" and "max" arguments must be of type number');
  }
  // TypeError, not RangeError, and that asymmetry is node's, not a guess: node validates
  // the bounds with ERR_INVALID_ARG_TYPE ('a safe integer'), and keeps RangeError for the
  // two RELATIONAL failures below (max <= min, and the 2**48 cap). Differentially locked
  // in test/shim/node-shim-crypto.test.cjs, which reads both classes off host node.
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) {
    throw new TypeError('The "min"/"max" argument must be a safe integer');
  }
  if (max <= min) {
    throw new RangeError('The value of "max" is out of range. It must be greater than '
      + `the value of "min" (${min}). Received ${max}`);
  }
  const range = max - min;
  if (range > RANDOM_INT_MAX_RANGE) {
    throw new RangeError('The value of "max - min" is out of range. '
      + `It must be <= 2**48. Received ${range}`);
  }
  let bits = 0;
  for (let r = range - 1; r > 0; r = Math.floor(r / 2)) bits++;
  const bytes = Math.max(1, Math.ceil(bits / 8));
  const cap = Math.pow(2, bits);
  const buf = new Uint8Array(bytes);
  const pick = () => {
    for (;;) {
      fillRandom(buf);
      let v = 0;
      for (let i = 0; i < bytes; i++) v = (v * 256) + buf[i];
      v %= cap;                         // == masking to `bits`; keeps rejection under 50%
      if (v < range) return min + v;
    }
  };
  if (cb === undefined) return pick();
  if (typeof cb !== 'function') throw new TypeError('The "callback" argument must be of type function');
  // node's callback form is ASYNCHRONOUS; calling back inline would let a caller observe
  // an ordering node never produces.
  setTimeout(() => { let v; try { v = pick(); } catch (e) { cb(e); return; } cb(undefined, v); }, 0);
  return undefined;
}

// PBKDF2 (RFC 2898) over our native-backed HMAC for sync and unsupported-by-WebCrypto digests, and over the engine's
// native crypto.subtle.deriveBits for async sha1/sha256/sha384/sha512.
function pbkdf2Bytes(v, name) {
  if (typeof v === 'string') return te.encode(v);
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  throw invalidArgType(`The "${name}" argument must be of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView`, v);
}
function pbkdf2Int(v, name, min, max) {
  if (typeof v !== 'number') throw invalidArgType(`The "${name}" argument must be of type number`, v);
  if (!Number.isInteger(v)) {
    throw Object.assign(new RangeError(`The value of "${name}" is out of range. It must be an integer. Received ${v}`), { code: 'ERR_OUT_OF_RANGE' });
  }
  if (v < min || v > max) {
    throw Object.assign(new RangeError(`The value of "${name}" is out of range. It must be >= ${min} && <= ${max}. Received ${v}`), { code: 'ERR_OUT_OF_RANGE' });
  }
  return v;
}
function validatePbkdf2(password, salt, iterations, keylen, digest) {
  const pwd = pbkdf2Bytes(password, 'password');
  const slt = pbkdf2Bytes(salt, 'salt');
  const iter = pbkdf2Int(iterations, 'iterations', 1, 2147483647);
  const len = pbkdf2Int(keylen, 'keylen', 0, 2147483647);
  if (typeof digest !== 'string') throw invalidArgType('The "digest" argument must be of type string', digest);
  const name = hash.nodeName(digest);
  if (!name) throw Object.assign(new TypeError(`Invalid digest: ${digest}`), { code: 'ERR_CRYPTO_INVALID_DIGEST' });
  return { pwd, slt, iter, len, name };
}
function pbkdf2Derive(pwd, slt, iter, len, name) {
  if (len === 0) throw new Error('PBKDF2 derivation failed');
  const BLOCK = hash.blockSize(name);
  let k = pwd;
  if (k.length > BLOCK) k = hash.digestChunks(name, [k]);
  const kpad = new Uint8Array(BLOCK); kpad.set(k);
  const ipad = new Uint8Array(BLOCK), opad = new Uint8Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) { ipad[i] = kpad[i] ^ 0x36; opad[i] = kpad[i] ^ 0x5c; }
  const hmac = (parts) => hash.digestChunks(name, [opad, hash.digestChunks(name, [ipad, ...parts])]);
  const idx = new Uint8Array(4);
  const probe = hmac([slt, new Uint8Array([0, 0, 0, 1])]);
  const hlen = probe.length;
  const blocks = Math.ceil(len / hlen);
  const out = globalThis.Buffer.allocUnsafe(blocks * hlen);
  for (let b = 1; b <= blocks; b++) {
    let u;
    if (b === 1) {
      u = probe;
    } else {
      idx[0] = (b >>> 24) & 0xff;
      idx[1] = (b >>> 16) & 0xff;
      idx[2] = (b >>> 8) & 0xff;
      idx[3] = b & 0xff;
      u = hmac([slt, idx]);
    }
    const t = u.slice();
    for (let j = 2; j <= iter; j++) {
      u = hmac([u]);
      for (let i = 0; i < hlen; i++) t[i] ^= u[i];
    }
    out.set(t, (b - 1) * hlen);
  }
  return out.length === len ? out : globalThis.Buffer.from(out.buffer, out.byteOffset, len);
}
const SUBTLE_PBKDF2 = { sha1: 'SHA-1', sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };
function pbkdf2Sync(password, salt, iterations, keylen, digest) {
  const { pwd, slt, iter, len, name } = validatePbkdf2(password, salt, iterations, keylen, digest);
  return pbkdf2Derive(pwd, slt, iter, len, name);
}
function pbkdf2(password, salt, iterations, keylen, digest, callback) {
  const { pwd, slt, iter, len, name } = validatePbkdf2(password, salt, iterations, keylen, digest);
  if (typeof callback !== 'function') throw invalidArgType('The "callback" argument must be of type function', callback);
  const pwdCopy = pwd.slice();
  const sltCopy = slt.slice();
  const subtleAlg = SUBTLE_PBKDF2[name];
  if (len > 0 && subtleAlg && crypto && crypto.subtle) {
    crypto.subtle.importKey('raw', pwdCopy, 'PBKDF2', false, ['deriveBits'])
      .then((key) => crypto.subtle.deriveBits({ name: 'PBKDF2', hash: subtleAlg, salt: sltCopy, iterations: iter }, key, len * 8))
      .then((bits) => callback(null, globalThis.Buffer.from(bits)), (e) => callback(e));
    return undefined;
  }
  setTimeout(() => {
    let dk;
    try { dk = pbkdf2Derive(pwdCopy, sltCopy, iter, len, name); } catch (e) { callback(e); return; }
    callback(null, dk);
  }, 0);
  return undefined;
}

// Exactly the names createHash/createHmac accept, so feature-detection (getHashes().includes(x)) never selects an
// algorithm we would then throw on.
function getHashes() { return hash.supportedNames(); }

const constants = {"OPENSSL_VERSION_NUMBER":811597872,"SSL_OP_ALL":2147485776,"SSL_OP_ALLOW_NO_DHE_KEX":1024,"SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION":262144,"SSL_OP_CIPHER_SERVER_PREFERENCE":4194304,"SSL_OP_CISCO_ANYCONNECT":32768,"SSL_OP_COOKIE_EXCHANGE":8192,"SSL_OP_CRYPTOPRO_TLSEXT_BUG":2147483648,"SSL_OP_DONT_INSERT_EMPTY_FRAGMENTS":2048,"SSL_OP_LEGACY_SERVER_CONNECT":4,"SSL_OP_NO_COMPRESSION":131072,"SSL_OP_NO_ENCRYPT_THEN_MAC":524288,"SSL_OP_NO_QUERY_MTU":4096,"SSL_OP_NO_RENEGOTIATION":1073741824,"SSL_OP_NO_SESSION_RESUMPTION_ON_RENEGOTIATION":65536,"SSL_OP_NO_SSLv2":0,"SSL_OP_NO_SSLv3":33554432,"SSL_OP_NO_TICKET":16384,"SSL_OP_NO_TLSv1":67108864,"SSL_OP_NO_TLSv1_1":268435456,"SSL_OP_NO_TLSv1_2":134217728,"SSL_OP_NO_TLSv1_3":536870912,"SSL_OP_PRIORITIZE_CHACHA":2097152,"SSL_OP_TLS_ROLLBACK_BUG":8388608,"ENGINE_METHOD_RSA":1,"ENGINE_METHOD_DSA":2,"ENGINE_METHOD_DH":4,"ENGINE_METHOD_RAND":8,"ENGINE_METHOD_EC":2048,"ENGINE_METHOD_CIPHERS":64,"ENGINE_METHOD_DIGESTS":128,"ENGINE_METHOD_PKEY_METHS":512,"ENGINE_METHOD_PKEY_ASN1_METHS":1024,"ENGINE_METHOD_ALL":65535,"ENGINE_METHOD_NONE":0,"DH_CHECK_P_NOT_SAFE_PRIME":2,"DH_CHECK_P_NOT_PRIME":1,"DH_UNABLE_TO_CHECK_GENERATOR":4,"DH_NOT_SUITABLE_GENERATOR":8,"RSA_PKCS1_PADDING":1,"RSA_SSLV23_PADDING":2,"RSA_NO_PADDING":3,"RSA_PKCS1_OAEP_PADDING":4,"RSA_X931_PADDING":5,"RSA_PKCS1_PSS_PADDING":6,"RSA_PSS_SALTLEN_DIGEST":-1,"RSA_PSS_SALTLEN_MAX_SIGN":-2,"RSA_PSS_SALTLEN_AUTO":-2,"TLS1_VERSION":769,"TLS1_1_VERSION":770,"TLS1_2_VERSION":771,"TLS1_3_VERSION":772,"POINT_CONVERSION_COMPRESSED":2,"POINT_CONVERSION_UNCOMPRESSED":4,"POINT_CONVERSION_HYBRID":6};

module.exports = {
  createHash,
  createHmac,
  pbkdf2,
  pbkdf2Sync,
  timingSafeEqual,
  getHashes,
  constants,
  randomUUID: () => crypto.randomUUID(),
  randomBytes: (n) => { const b = globalThis.Buffer.alloc(n); fillRandom(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)); return b; },
  randomFillSync,
  randomInt,
  // getRandomValues keeps the WEB contract (it IS the web API): callers of the web
  // name get the web cap. Only node's own randomBytes/randomFillSync are uncapped.
  getRandomValues: (a) => crypto.getRandomValues(a),
  webcrypto: crypto,
  // node's crypto.subtle IS webcrypto.subtle; the engine's WebCrypto (txiki's webcrypto.c over mbedtls) is native.
  subtle: crypto.subtle,
  // The members a certificate's own bytes answer (internal/x509.cjs); the rest are walls by name.
  X509Certificate: require('./../internal/x509.cjs').X509Certificate,
};
