'use strict';
// Two questions a TLS client asks of its own PEM before it connects, which the engine (mbedtls) does not ask and node
// (OpenSSL) does. Both read DER with internal/x509.cjs's reader.
const { tlv, expect } = require('./x509.cjs');

const CERT = /-----BEGIN (?:X509 |TRUSTED )?CERTIFICATE-----([\s\S]*?)-----END (?:X509 |TRUSTED )?CERTIFICATE-----/g;
const derOf = (body) => Buffer.from(body.replace(/^\s*[\w-]+:.*$/gm, '').replace(/\s+/g, ''), 'base64');
const SEQ = 0x30, INT = 0x02, BITS = 0x03, OCTETS = 0x04, OID = 0x06;

// -> { issuer, subject, spki }: the DER of each, as hex; null for what does not read as a certificate
function names(der) {
  try {
    const tbs = expect(der, expect(der, 0, der.length, SEQ).start, der.length, SEQ);
    let t = tlv(der, tbs.start, tbs.end);
    if (t.tag === 0xa0) t = tlv(der, t.end, tbs.end);       // [0] version, then the serial number
    const at = [];
    for (let p = t.end, i = 0; i < 5; i++) {                 // signature, issuer, validity, subject, spki
      const f = expect(der, p, tbs.end, SEQ);
      at.push(der.subarray(p, f.end));
      p = f.end;
    }
    return { issuer: at[1].toString('hex'), subject: at[3].toString('hex'), spki: at[4] };
  } catch { return null; }
}

// A `ca` WITHOUT THE CERTIFICATES THAT ARE NO TRUST ANCHOR. To node an anchor is self-signed: an intermediate in `ca`
// helps build a chain but trusts nothing unless its root is there too. mbedtls trusts whatever it is handed, so a caller
// whose `ca` holds an intermediate alone was connected where node refuses. An intermediate whose issuer is not reached
// from a self-issued certificate in the same `ca` is dropped (by name: `ca` is the caller's own, no peer writes it). What
// does not read is left for the engine. '' (nothing left) is a set that trusts no one, not the default one.
// The refusal's code differs: node says UNABLE_TO_GET_ISSUER_CERT, having met the intermediate; here it is as if unseen.
const filtered = new Map();   // the bundle gives one long list to every request
function trustAnchors(pem) {
  if (filtered.has(pem)) return filtered.get(pem);
  const certs = [...pem.matchAll(CERT)].map((m) => ({ text: m[0], n: names(derOf(m[1])) }));
  const reached = new Set(certs.filter((c) => c.n && c.n.issuer === c.n.subject).map((c) => c.n.subject));
  let out = pem;
  if (certs.some((c) => c.n && c.n.issuer !== c.n.subject)) {
    for (let before = -1; before !== reached.size;) {
      before = reached.size;
      for (const c of certs) if (c.n && reached.has(c.n.issuer)) reached.add(c.n.subject);
    }
    const kept = certs.filter((c) => !c.n || reached.has(c.n.issuer));
    if (kept.length !== certs.length) out = kept.map((c) => c.text).join('\n');
  }
  if (filtered.size >= 8) filtered.clear();
  filtered.set(pem, out);
  return out;
}

// A public key as { type, value } to compare: RSA by its modulus, EC by its point.
const hex = (b, t) => b.toString('hex', t.start, t.end);
const RSA = '2a864886f70d010101', EC = '2a8648ce3d0201';
function algorithm(b, seq) {
  const oid = hex(b, expect(b, seq.start, seq.end, OID));
  return oid === RSA ? 'rsa' : oid === EC ? 'ec' : oid;
}
function publicOfCert(der) {
  const { spki } = names(der);
  const all = expect(spki, 0, spki.length, SEQ);
  const alg = expect(spki, all.start, all.end, SEQ);
  const type = algorithm(spki, alg);
  const bits = expect(spki, alg.end, all.end, BITS);
  const from = bits.start + 1;                                // after the unused-bits count
  if (type !== 'rsa') return { type, value: spki.toString('hex', from, bits.end) };
  const n = expect(spki, expect(spki, from, bits.end, SEQ).start, bits.end, INT);
  return { type, value: hex(spki, n) };
}
function publicOfKey(label, b) {
  const all = expect(b, 0, b.length, SEQ);
  const version = expect(b, all.start, all.end, INT);
  if (label === 'RSA') return { type: 'rsa', value: hex(b, expect(b, version.end, all.end, INT)) };
  if (label === 'EC') {
    // RFC 5915: the point is an optional [1]; a key without it is not judged here
    for (let p = expect(b, version.end, all.end, OCTETS).end; p < all.end;) {
      const t = tlv(b, p, all.end);
      if (t.tag === 0xa1) { const bits = expect(b, t.start, t.end, BITS); return { type: 'ec', value: b.toString('hex', bits.start + 1, bits.end) }; }
      p = t.end;
    }
    return { type: 'ec', value: null };
  }
  const alg = expect(b, version.end, all.end, SEQ);          // PKCS#8: the key by its algorithm, wrapped
  const type = algorithm(b, alg);
  const inner = expect(b, alg.end, all.end, OCTETS);
  return type === 'rsa' || type === 'ec' ? publicOfKey(type.toUpperCase(), b.subarray(inner.start, inner.end)) : { type, value: null };
}
// Whether one certificate (the first, the client's own) and one key belong together: null when they do or when this
// cannot tell (a form it does not read, more than one key), else node's error for createSecureContext to throw. A key of
// another TYPE is no error to node either, which files RSA and EC identities apart and then presents none.
function keyMismatch(cert, key) {
  const keys = [...key.matchAll(/-----BEGIN (?:([A-Z0-9]+) )?PRIVATE KEY-----([\s\S]*?)-----END/g)];
  const first = cert.matchAll(CERT).next().value;
  if (keys.length !== 1 || !first) return null;
  let a, b;
  try { a = publicOfCert(derOf(first[1])); b = publicOfKey(keys[0][1], derOf(keys[0][2])); } catch { return null; }
  if (a.type !== b.type || b.value === null || a.value === b.value) return null;
  return Object.assign(new Error('error:05800074:x509 certificate routines::key values mismatch'),
    { library: 'x509 certificate routines', reason: 'key values mismatch', code: 'ERR_OSSL_X509_KEY_VALUES_MISMATCH' });
}

module.exports = { trustAnchors, keyMismatch };
