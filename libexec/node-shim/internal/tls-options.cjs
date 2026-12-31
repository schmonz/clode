'use strict';
// THE TLS CLIENT'S OPTIONS AND ERRORS, for every node-shim entry point that opens a TLS connection: https.request
// (modules/http.cjs) and tls.connect (modules/tls.cjs). One copy, so the two cannot disagree about what is refused.
const { ipFamily } = require('./connect-multiple.cjs');
const { trustAnchors, keyMismatch } = require('./tls-certs.cjs');

function shimError(message, code) {
  return Object.assign(new Error(message), { code });
}

/* ---- TLS options and verification errors ------------------------------------
 * EVERY TLS option node reads is either HONOURED (handed to tjs.connect('tls'), which applies it per connection) or
 * REFUSED by name before a byte is sent. None is ignored: an ignored `crl` trusts a revoked certificate, an ignored
 * `checkServerIdentity` skips the caller's own pinning, an ignored `minVersion` negotiates what the caller forbade.
 * The list of what node reads is node's, not ours: test/shim/node-shim-tls-options.test.cjs derives it from the host
 * node's own source (tls.connect, tls.createSecureContext, configSecureContext) and goes red on any name that is in
 * neither list below. Measured 2026-11-23 (node v24.21.0): 33 names.
 *
 * Honoured: ca (REPLACES the default roots for this connection, as node's does), cert + key (the mTLS client
 * identity; a certificate or key the engine cannot read is an error, txiki-tls-verify-detail.patch, never a handshake
 * without it), servername (SNI and the name the certificate is checked against), ALPNProtocols, rejectUnauthorized.
 * A key given as { pem, passphrase } or an encrypted PEM needs a passphrase, which the engine cannot take: refused.
 * The boolean flags node defaults to false are refused only when set true (false asks for nothing). */
const TLS_OPTIONS_HONOURED = ['ca', 'cert', 'key', 'servername', 'ALPNProtocols', 'rejectUnauthorized'];
const UNSUPPORTED_TLS_OPTIONS = [
  'allowPartialTrustChain', 'certificateCompression', 'checkServerIdentity', 'ciphers', 'clientCertEngine', 'crl',
  'dhparam', 'ecdhCurve', 'enableTrace', 'honorCipherOrder', 'maxVersion', 'minDHSize', 'minVersion', 'passphrase',
  'pfx', 'privateKeyEngine', 'privateKeyIdentifier', 'pskCallback', 'requestOCSP', 'secureContext', 'secureOptions',
  'secureProtocol', 'session', 'sessionIdContext', 'sessionTimeout', 'sigalgs', 'ticketKeys'];
const TLS_FALSE_IS_UNSET = new Set(['allowPartialTrustChain', 'enableTrace', 'honorCipherOrder', 'requestOCSP']);

function tlsOptionSet(name, v) {
  return v !== undefined && v !== null && !(v === false && TLS_FALSE_IS_UNSET.has(name));
}
function refuseTlsOption(name, why) {
  return shimError(`node-shim: TLS option '${name}' is not supported by this client (${why || 'tjs.connect takes only '
    + 'ca/cert/key/servername/ALPNProtocols/rejectUnauthorized'}); refusing the request rather than ignoring it`,
  'ERR_SHIM_HTTPS_UNSUPPORTED_TLS_OPTION');
}

// node's ca/cert/key value: a string, a Buffer/TypedArray/DataView, or an array of them (key also { pem, passphrase }),
// as PEM text for the engine. Each array element is its own PEM, so they are joined by a newline: String() of an array
// joined them with ',' and corrupted every certificate after the first.
function tlsPemText(v, name) {
  if (typeof v === 'string') return v;
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('latin1');
  if (Array.isArray(v)) return v.map((x) => tlsPemText(x, name)).join('\n');
  if (name === 'key' && v && typeof v === 'object' && 'pem' in v) {
    if (v.passphrase !== undefined && v.passphrase !== null) throw refuseTlsOption('passphrase', 'the engine cannot decrypt a key');
    return tlsPemText(v.pem, name);
  }
  throw require('./node-errors.cjs').invalidArgType(
    `The "options.${name}" property must be of type string or an instance of Buffer, TypedArray, or DataView`, v);
}
// The checks node's createSecureContext makes before a byte is sent, in node's words, so a certificate or key that
// cannot be used never becomes a handshake without it. (The engine refuses what IT cannot read too: see the patch.)
function checkClientIdentity(cert, key) {
  if (cert !== undefined && !/-----BEGIN (?:X509 |TRUSTED )?CERTIFICATE-----/.test(cert)) {
    throw shimError('error:0480006C:PEM routines::no start line', 'ERR_OSSL_PEM_NO_START_LINE');
  }
  if (key !== undefined) {
    if (/-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,\s*ENCRYPTED/.test(key)) {
      throw refuseTlsOption('passphrase', 'the key is encrypted and the engine cannot decrypt it');
    }
    if (!/-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/.test(key)) {
      throw shimError('error:1E08010C:DECODER routines::unsupported', 'ERR_OSSL_UNSUPPORTED');
    }
    const wrong = cert !== undefined && keyMismatch(cert, key);
    if (wrong) throw wrong;
  }
}

// A failed verification as node reports it. The engine's handshake error carries mbedtls's verify flags and the chain
// it verified, depth 0 (the server's own certificate) first (txiki-tls-verify-detail.patch); node's code follows
// OpenSSL's choice: a chain fault before a name fault, and among chain faults the shape of what the server sent.
// Measured against host node with a local server per shape (test/shim/node-shim-tls-options.test.cjs). null: not a
// verification failure (or an engine that does not say), which the caller reports as before.
const X509 = { EXPIRED: 0x01, REVOKED: 0x02, CN_MISMATCH: 0x04, NOT_TRUSTED: 0x08, MISSING: 0x40, FUTURE: 0x0200,
  KEY_USAGE: 0x0800, EXT_KEY_USAGE: 0x1000, NS_CERT_TYPE: 0x2000 };
function tlsVerifyError(e, host) {
  if (!e || typeof e.verifyFlags !== 'number' || !e.verifyFlags) return null;
  const f = e.verifyFlags;
  // mbedtls's "no result": the handshake failed before any certificate was judged (a server that speaks no TLS, say),
  // so no verdict on one is given
  if ((f >>> 0) === 0xffffffff) return null;
  const chain = Array.isArray(e.verifyChain) ? e.verifyChain : [];
  const top = chain[chain.length - 1];
  let code; let message;
  if (f & (X509.NOT_TRUSTED | X509.MISSING)) {
    if (chain.length <= 1 && top && top.selfIssued) [code, message] = ['DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate'];
    else if (top && top.selfIssued) [code, message] = ['SELF_SIGNED_CERT_IN_CHAIN', 'self-signed certificate in certificate chain'];
    else if (chain.length <= 1) [code, message] = ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'unable to verify the first certificate'];
    else [code, message] = ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'unable to get local issuer certificate'];
  } else if (f & X509.EXPIRED) [code, message] = ['CERT_HAS_EXPIRED', 'certificate has expired'];
  else if (f & X509.FUTURE) [code, message] = ['CERT_NOT_YET_VALID', 'certificate is not yet valid'];
  else if (f & X509.REVOKED) [code, message] = ['CERT_REVOKED', 'certificate revoked'];
  else if (f & (X509.KEY_USAGE | X509.EXT_KEY_USAGE | X509.NS_CERT_TYPE)) [code, message] = ['INVALID_PURPOSE', 'unsupported certificate purpose'];
  else if (f & X509.CN_MISMATCH) {
    // node also lists the certificate's altnames, which the engine does not hand back: the reason ends at the host.
    host = String(host).replace(/\.$/, '');
    const reason = ipFamily(host) ? `IP: ${host} is not in the cert's list` : `Host: ${host}. is not in the cert's altnames`;
    const err = shimError(`Hostname/IP does not match certificate's altnames: ${reason}`, 'ERR_TLS_CERT_ALTNAME_INVALID');
    err.reason = reason;
    err.host = host;
    return err;
  } else return null;
  return shimError(message, code);
}

// The refusal for the first TLS option `get` answers that the engine cannot apply.
function refuseTlsOptions(get) {
  for (const k of UNSUPPORTED_TLS_OPTIONS) if (tlsOptionSet(k, get(k))) throw refuseTlsOption(k);
}
// A caller's TLS options (`get(name)`), read and checked before a byte is sent, as tjs.connect('tls') takes them.
function tlsEngineOptions(get) {
  const o = {};
  const ca = get('ca');
  if (ca !== undefined && ca !== null) o.ca = trustAnchors(tlsPemText(ca, 'ca'));
  const cert = get('cert'); if (cert !== undefined && cert !== null) o.cert = tlsPemText(cert, 'cert');
  const key = get('key'); if (key !== undefined && key !== null) o.key = tlsPemText(key, 'key');
  checkClientIdentity(o.cert, o.key);
  const servername = get('servername'); if (servername) o.sni = String(servername);
  const alpn = get('ALPNProtocols'); if (alpn) o.alpn = [].concat(alpn).map(String);
  // node verifies unless it is told `false`, and nothing else (null, 0) says so
  const ru = get('rejectUnauthorized');
  if (ru !== undefined) o.verifyPeer = ru !== false;
  return o;
}

// A tunnel has no DNS lookup or dial from which to derive the certificate
// name. Never inherit the outer hop's SNI or any of its credentials.
function tlsSessionOptions(o, host) {
  const sni = String(o.sni || host).replace(/\.$/, '');
  if (!sni || sni.includes('\0')) throw refuseTlsOption('servername', 'invalid TLS peer name');
  if ((o.cert === undefined) !== (o.key === undefined)) {
    throw refuseTlsOption(o.cert === undefined ? 'key' : 'cert', 'a client identity requires both certificate and key');
  }
  if (o.alpn && o.alpn.some((name) => !name || name.includes('\0') || Buffer.byteLength(name) > 255)) {
    throw refuseTlsOption('ALPNProtocols', 'expected protocol names of 1 to 255 bytes');
  }
  return { __proto__: null, ...o, sni };
}

module.exports = { tlsSessionOptions, TLS_OPTIONS_HONOURED, UNSUPPORTED_TLS_OPTIONS, refuseTlsOptions, tlsEngineOptions, tlsVerifyError };
