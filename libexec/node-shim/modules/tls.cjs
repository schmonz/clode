'use strict';
const { Root, callable } = require('../internal/callable.cjs');
// node:tls — the -p boot reads tls.getCACertificates()/tls.rootCertificates at
// HTTP-client setup. The round-trip targets http://127.0.0.1 (the mock), so no
// TLS handshake and no CA validation actually occur on this path. Characterized
// by test/shim/node-shim-net.test.cjs (tls row) and test/runtimes/tjs/tls-cacert-pem.test.cjs.
//
// rootCertificates/getCACertificates('default'|'bundled'): the engine ALREADY
// vendors and ALREADY trusts a real, current Mozilla CA bundle for its own TLS
// (mbedtls's TLSTcp socket class + every libwebsockets https:///wss://
// connection fetch() makes — see <tjs-vendor>/txiki.js/src/cacert.c,
// mod_tls.c, lws-utils.c). It was simply never exposed to JS — this shim's own
// surface was the gap, not the engine. scripts/gen/extract-cacert-pem.mjs pulls
// that SAME bundle out of cacert.c (byte-for-byte what real HTTPS in this
// engine already verifies against, not a separately-sourced or invented set)
// into the sibling asset tls-cacert.pem, which libexec/quaude-blobulate.js sweeps
// into a blobulated quaude verbatim (no extension filter — see its `collect()`).
// Re-run that script whenever cacert.c is refreshed by txiki.js's own
// scripts/update-ca-bundle.sh; test/runtimes/tjs/tls-cacert-pem.test.cjs fails loudly if
// the shipped .pem drifts from cacert.c's current content.
//
// getCACertificates('system'): honestly EMPTY — no real OS trust-store
// (macOS Keychain / Linux system bundle) integration exists here. The bundle's
// own CA-loading code already tolerates an empty/unavailable system store and
// falls back to the bundled set; a caller that SPECIFICALLY wants OS-trust-store
// certs gets none. 'extra' and 'default' are node's: NODE_EXTRA_CA_CERTS's
// certificates as the engine took them, and bundled + extra until
// setDefaultCACertificates replaces it (see "the CA set the engine's clients
// trust by default" below).
//
// The client's sockets (connect, TLSSocket) are real, over the engine's own TLS: see them below. The server side
// (createServer, Server) and checkServerIdentity are NOT implemented and throw a branded wall if used.
const FSS = globalThis.__tjs_fs_sync;

// Read the sibling PEM asset, blobulated-or-not. Mirrors loader.cjs's own
// __vfsGet-then-FSS pattern (not reused directly: __nodeShim only exports the
// TEXT-decoding readTextSync, and by the time this module can reference it,
// __dirname already gives the right VFS-or-real path — /quaude/node-shim/
// modules/tls-cacert.pem when blobulated, the real sibling path otherwise — see
// loader.cjs's evalModule(), which derives __dirname from the same SHIM_DIR
// this module itself was loaded from).
function readSiblingText(name) {
  const p = __dirname + '/' + name;
  if (globalThis.__quaudeVFS && p.startsWith('/quaude/')) {
    const vb = globalThis.__quaudeVFS.files.get(p.slice(8));
    if (vb) return new TextDecoder().decode(vb);
  }
  const fd = FSS.open(p, 'r');
  try {
    const size = FSS.fstat(fd).size;
    const ab = FSS.read(fd, size, 0);
    return new TextDecoder().decode(new Uint8Array(ab));
  } finally { FSS.close(fd); }
}

// Node's per-entry shape (verified against host node v24/v26): each array
// element is one "-----BEGIN CERTIFICATE-----\n<base64 lines>\n-----END
// CERTIFICATE-----" block, NO trailing newline after the END line.
const CERT_BLOCK_RE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;

let _bundled; // lazy + memoized, like node's own cacheBundledRootCertificates
function loadBundled() {
  if (_bundled) return _bundled;
  try {
    const text = readSiblingText('tls-cacert.pem');
    _bundled = Object.freeze(text.match(CERT_BLOCK_RE) || []);
  } catch {
    // No sibling asset reachable (e.g. a dev tree that hasn't run
    // scripts/gen/extract-cacert-pem.mjs yet) — fail LOUD-ISH via an empty
    // result rather than throwing, matching this file's pre-existing
    // fail-soft contract for the -p mock-http boot path, but never silently
    // fabricate certificate data.
    _bundled = Object.freeze([]);
  }
  return _bundled;
}

// ---- the CA set the engine's clients trust by default ------------------------------------------------------------
// node's 'default' is the bundled roots plus NODE_EXTRA_CA_CERTS's certificates ('extra', each with a trailing newline,
// appended in file order), until tls.setDefaultCACertificates replaces it (measured, node v24.21.0). In a built quaude
// the engine trusts exactly that: the bootstrap appends the extra certificates the engine's parser accepts to the
// compiled-in roots (quaude-bootstrap.mjs applyExtraCaCerts) and records which it kept and which it could not read
// in the read-only global __quaude_engine_trust. Under a bare `tjs run`, TJS_CA_BUNDLE / SSL_CERT_FILE can name a
// bundle the engine uses INSTEAD, which this module cannot see: the set is then unknown (null), never guessed.
const ENGINE_TRUST = Symbol.for('clode.tls.engineTrust');
let _defaultSet = null;      // the certificates setDefaultCACertificates installed (node's re-serialised PEM), or null
const _unreadable = new Set(); // certificate bodies the engine's parser refused, from either source
const pemBody = (block) => block.replace(/-----(?:BEGIN|END) [^-]+-----/g, '').replace(/\s+/g, '');
const canonicalPem = (block) => `-----BEGIN CERTIFICATE-----\n${pemBody(block).match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
function bootstrapTrust() {
  const d = Object.getOwnPropertyDescriptor(globalThis, '__quaude_engine_trust');
  // Only the bootstrap's own record: defined first thing, read-only and non-configurable, so nothing later forged it.
  return d && !d.writable && !d.configurable && d.value && Array.isArray(d.value.extra) ? d.value : null;
}
function extraCerts() {
  const t = bootstrapTrust();
  return t ? t.extra.map(canonicalPem) : [];
}
// -> { certs: [PEM...], unreadable: Set<body> } the engine's default trust right now, or null when it is unknown.
function engineTrust() {
  const t = bootstrapTrust();
  if (t) for (const b of t.unreadable || []) _unreadable.add(pemBody(b));
  if (_defaultSet) return { certs: _defaultSet, unreadable: _unreadable };
  if (!t) {
    const env = (globalThis.process && globalThis.process.env) || {};
    if (env.TJS_CA_BUNDLE || env.SSL_CERT_FILE) return null;
  }
  return { certs: [...loadBundled(), ...extraCerts()], unreadable: _unreadable };
}

// tls.setDefaultCACertificates(certs), on node's terms (measured, v24.21.0): an Array of strings or ArrayBufferViews,
// each holding PEM; text that is no certificate is skipped, a set with no certificate at all is refused
// (ERR_CRYPTO_OPERATION_FAILED), and the certificates REPLACE the default trust of every client made afterwards:
// https/tls without a `ca`, and fetch/WebSocket, which node routes through the same default. Here that is the
// engine's __tjs_set_default_ca (txiki-default-ca.patch), which refuses a set with any certificate its parser cannot
// read: that refusal is thrown, and nothing changes. Two divergences, both refusals: an empty array (node: trust
// nothing) and a certificate the engine cannot parse but OpenSSL can (an Ed25519 root) are refused by name.
function setDefaultCACertificates(certs) {
  const NE = require('../internal/node-errors.cjs');
  if (!Array.isArray(certs)) throw NE.invalidArgType('The "certs" argument must be an instance of Array', certs);
  const blocks = [];
  for (let i = 0; i < certs.length; i++) {
    const v = certs[i];
    if (typeof v !== 'string' && !ArrayBuffer.isView(v)) {
      throw NE.invalidArgType(`The "certs[${i}]" argument must be of type string or an instance of ArrayBufferView`, v);
    }
    const text = typeof v === 'string' ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('latin1');
    blocks.push(...(text.match(CERT_BLOCK_RE) || []));
  }
  if (certs.length === 0) {
    throw Object.assign(new Error('node-shim: tls.setDefaultCACertificates([]) would trust no certificate at all, which '
      + "this engine's clients cannot be set to; refusing rather than leaving the old set in force"), { code: 'ERR_SHIM_TLS_EMPTY_DEFAULT_CA' });
  }
  if (blocks.length === 0) {
    throw Object.assign(new Error('No valid certificates found in the provided array'), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  }
  const set = globalThis.__tjs_set_default_ca;
  if (typeof set !== 'function') {
    const e = new Error('node-shim: this engine has no __tjs_set_default_ca (it predates txiki-default-ca.patch), so '
      + 'tls.setDefaultCACertificates cannot change what its clients trust; rebuild it: ./build.sh --only engine.compile');
    e.code = 'ERR_CLODE_ENGINE_FLOOR';
    require('../internal/engine-floor-log.cjs').engineFloorLog(e.message);
    throw e;
  }
  try {
    set(blocks.join('\n') + '\n');
  } catch (err) {
    if (blocks.length === 1) _unreadable.add(pemBody(blocks[0]));
    throw Object.assign(new Error(`node-shim: tls.setDefaultCACertificates refused: ${err && err.message}`),
      { code: 'ERR_SHIM_TLS_DEFAULT_CA_UNREADABLE' });
  }
  _defaultSet = Object.freeze(blocks.map(canonicalPem));
}

const CA_TYPES = new Set(['default', 'bundled', 'system', 'extra']);
function getCACertificates(type) {
  const t = type === undefined ? 'default' : type;
  if (!CA_TYPES.has(t)) {
    throw Object.assign(
      new TypeError(`The argument 'type' is invalid. Received '${type}'`),
      { code: 'ERR_INVALID_ARG_VALUE' });
  }
  if (t === 'bundled') return loadBundled();
  if (t === 'extra') return Object.freeze(extraCerts());
  if (t === 'default') {
    if (_defaultSet) return _defaultSet;
    const extra = extraCerts();
    return extra.length ? Object.freeze([...loadBundled(), ...extra]) : loadBundled();
  }
  return []; // 'system': honestly unimplemented, see header
}

function unimplemented(name) {
  return function () { throw new Error(`node-shim: tls.${name} not implemented (fetch is the -p transport; the mock path is plain http)`); };
}
const SOCKET_API = ['createServer', 'Server', 'checkServerIdentity'];

// createSecureContext({ ca }), as NATIVE answers it (measured in 2.1.330's Bun with the BUN_OPTIONS preload
// oracle; recorded rows: test/fixtures/tls-secure-context-native.json). Node accepts any string or bytes here
// unparsed; native does not, and native is the reference. 2.1.330's CA-trust builder asks this whether the
// NODE_EXTRA_CA_CERTS file loads as one entry (`createSecureContext({ca:[file]})`); when it throws "Invalid CA",
// the bundle warns that it "cannot load ... as one CA list entry" and keeps only the blocks that load one by one.
// Accepting what native refuses would trust MORE than native does, and would skip that per-block filter.
//
// What native does, row by row:
// - options that are not an object (a string, a number), null or undefined: no options. A falsy `ca` (undefined,
//   null, false, 0, ''): no ca. Unknown keys are ignored, as node and native ignore them.
// - `ca` (or each element of an array `ca`) must be a string, Buffer, TypedArray or DataView, every element checked
//   before any is read: ERR_INVALID_ARG_TYPE otherwise.
// - each element is read as PEM, block by block (BEGIN/END lines, leading and trailing whitespace ignored, text
//   between blocks skipped). A block is bad when it has no matching END, its body is not whole base64 (a header
//   line, a stray BEGIN, missing padding, nothing at all), or, for a CERTIFICATE / X509 CERTIFICATE / TRUSTED
//   CERTIFICATE block, its DER is not one Certificate SEQUENCE {SEQUENCE, SEQUENCE, BIT STRING} filling the block
//   exactly (truncated, or a byte left over). Any other label (a key) is decoded but not parsed, and not counted.
//   Reading stops at the first bad block: the element is refused unless a certificate was read before it. An
//   element with no block at all (empty, whitespace, garbage) is refused. Refused = Error code ERR_BORINGSSL,
//   message "Invalid CA".
// This decides only whether the context is made; the engine's own TLS still verifies with mbedtls, whose parser
// the bootstrap's NODE_EXTRA_CA_CERTS path consults (libexec/quaude-bootstrap.mjs extraCaBundle). Options this
// context could not honour (a certificate, a key, ciphers...) still meet the wall: accepting them would lie.
class SecureContext extends Root { constructor() { super(); this.context = {}; } }
SecureContext = callable(SecureContext);   // node lets an ES5 subclass call it: internal/callable.cjs
const SECURE_CONTEXT_WALLED = ['cert', 'key', 'pfx', 'passphrase', 'ciphers', 'ecdhCurve', 'dhparam', 'crl',
  'honorCipherOrder', 'secureOptions', 'secureProtocol', 'minVersion', 'maxVersion', 'sigalgs', 'privateKeyEngine',
  'privateKeyIdentifier', 'clientCertEngine', 'sessionIdContext', 'ticketKeys', 'sessionTimeout',
  'allowPartialTrustChain'];
const CERT_LABELS = new Set(['CERTIFICATE', 'X509 CERTIFICATE', 'TRUSTED CERTIFICATE']);
const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// One DER TLV at b[i]: { tag, start (of contents), end }, or null when it runs past `lim`.
function tlv(b, i, lim) {
  if (i + 2 > lim) return null;
  const tag = b[i];
  let len = b[i + 1]; let p = i + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || p + n > lim) return null;
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[p++];
  }
  return p + len > lim ? null : { tag, start: p, end: p + len };
}
// Certificate ::= SEQUENCE { tbsCertificate SEQUENCE, signatureAlgorithm SEQUENCE, signature BIT STRING },
// filling the block exactly (a TRUSTED CERTIFICATE may carry one trailing aux SEQUENCE).
function isCertificateDer(b, trusted) {
  const outer = tlv(b, 0, b.length);
  if (!outer || outer.tag !== 0x30) return false;
  let i = outer.start;
  for (const want of [0x30, 0x30, 0x03]) {
    const t = tlv(b, i, outer.end);
    if (!t || t.tag !== want) return false;
    i = t.end;
  }
  if (i !== outer.end) return false;
  if (outer.end === b.length) return true;
  const aux = trusted && tlv(b, outer.end, b.length);
  return !!aux && aux.tag === 0x30 && aux.end === b.length;
}
// Whether native loads one `ca` element (above).
function caEntryLoads(text) {
  const lines = text.split('\n').map((l) => l.trim());
  let certs = 0; let blocks = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^-----BEGIN (.+)-----$/.exec(lines[i]);
    if (!m) continue;
    blocks++;
    const end = lines.indexOf(`-----END ${m[1]}-----`, i + 1);
    const body = end < 0 ? null : lines.slice(i + 1, end).join('');
    let ok = body !== null && body !== '' && B64.test(body);
    if (ok && CERT_LABELS.has(m[1])) {
      ok = isCertificateDer(Buffer.from(body, 'base64'), m[1] === 'TRUSTED CERTIFICATE');
      if (ok) certs++;
    }
    if (!ok) return certs > 0;
    i = end;
  }
  return blocks > 0;
}
function createSecureContext(options) {
  const NE = require('../internal/node-errors.cjs');
  if (options === null || typeof options !== 'object') return new SecureContext();
  for (const k of SECURE_CONTEXT_WALLED) {
    if (options[k] !== undefined) throw new Error(`node-shim: tls.createSecureContext({${k}}) not implemented (only the ca option is taken)`);
  }
  const ca = options.ca;
  if (!ca) return new SecureContext();
  const entries = Array.isArray(ca) ? ca : [ca];
  for (const v of entries) {
    if (typeof v !== 'string' && !ArrayBuffer.isView(v)) {
      throw NE.invalidArgType('The "options.ca" property must be of type string or an instance of Buffer, TypedArray, or DataView', v);
    }
  }
  for (const v of entries) {
    const text = typeof v === 'string' ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('latin1');
    if (!caEntryLoads(text)) throw Object.assign(new Error('Invalid CA'), { code: 'ERR_BORINGSSL' });
  }
  return new SecureContext();
}

// ---- TLSSocket and tls.connect: the client, over the engine's own TLS --------------------------------------------
// REAL since 2026-12-27 (npm ws connects a wss: URL with tls.connect). A TLSSocket is net.cjs's Socket, dialled with
// the engine's 'tls' transport: the options node reads are honoured or refused by name exactly as https.request's are
// (internal/tls-options.cjs), a failed verification is node's own error, and 'connect' then 'secureConnect' follow a
// handshake. Compared with node by test/shim/node-shim-net-client.test.cjs.
//
// DIVERGENCES, by name:
//   - tls.connect({ socket }) takes a connected, binary shim socket. The bare
//     TLSSocket constructor still refuses a supplied stream.
//   - NODE_TLS_REJECT_UNAUTHORIZED=0 has no effect: the certificate is still verified.
//   - with rejectUnauthorized: false the engine does not say how the certificate would have been judged, so
//     `authorized` is false even for a good one, never true for one nobody checked.
//   - what the engine does not hand back is refused by name, not faked: getPeerCertificate, getPeerX509Certificate,
//     getCipher, getProtocol, getSession. A caller reads these from its 'secureConnect' listener (2.1.337 reads a
//     server's chain that way after a certificate error), where a throw would end the process, so there the refusal
//     becomes the socket's 'error' and the connection is dropped.
const net = require('node:net');
const { refuseOptions, optionError } = require('../internal/options.cjs');
const { refuseTlsOptions, tlsEngineOptions, tlsSessionOptions, tlsVerifyError } = require('../internal/tls-options.cjs');
const NOT_HANDED_BACK = 'ERR_SHIM_TLS_NOT_HANDED_BACK';
const SOCKET_REQUIRED = 'tls.connect requires a connected binary shim socket';

// A handshake that failed before a certificate was judged. A peer that hung up is node's own error; anything else node
// names from OpenSSL (ERR_SSL_WRONG_VERSION_NUMBER for a server that speaks no TLS), and the engine from mbedtls.
const PEER_GONE = new Set([-0x7280, -0x7880, -0x0050]);   // SSL_CONN_EOF, SSL_PEER_CLOSE_NOTIFY, NET_CONN_RESET
// Whether the connection was made and the handshake is what failed (EOF: the peer closed during it).
const handshakeFailed = (e) => !!e && (typeof e.mbedtlsCode === 'number' || e.code === 'EOF');
function handshakeError(e, host, port) {
  if (!handshakeFailed(e)) return null;
  const gone = e.code === 'EOF' || PEER_GONE.has(e.mbedtlsCode);
  const err = Object.assign(new Error(gone ? 'Client network socket disconnected before secure TLS connection was established'
    : `node-shim: the TLS handshake with ${host}:${port} failed: ${e.message}`), { code: gone ? 'ECONNRESET' : 'ERR_SHIM_TLS_HANDSHAKE' });
  if (gone) Object.assign(err, { path: null, host, port, localAddress: undefined });
  return err;
}

// One session owns one connected socket, including any bytes the tunnel parser
// put back with unshift(). Reads pull only on WANT_READ. The socket's own high
// water mark limits read-ahead when the consumer pauses. A write callback waits
// for the underlying writer even when write() returned false.
const wrapped = new WeakSet();
class TlsTransport {
  constructor(owner, socket, session) {
    this.socket = socket;
    this.session = session;
    this.owner = owner;
    this.wake = () => {
      const resolve = this.waiting;
      this.waiting = null;
      if (resolve) resolve();
    };
    // A shared AbortSignal can destroy both sockets before the transport
    // emits its queued error. Keep listening through close, forwarding once.
    this.error = (err) => { if (this.session) owner.destroy(err); };
    this.closed = () => {
      socket.off('error', this.error);
      this.wake();
      if (!socket.readableEnded && this.session) owner.destroy(Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }));
    };
    wrapped.add(socket);
    socket.pause();
    socket.on('readable', this.wake).on('end', this.wake).on('error', this.error).once('close', this.closed);
  }
  ref() { this.socket.ref(); }
  unref() { this.socket.unref(); }
  close() {
    this.session = null;
    this.wake();
    this.socket.off('readable', this.wake).off('end', this.wake);
    wrapped.delete(this.socket);
    this.socket.destroy();
  }
  async input() {
    const socket = this.socket;
    while (this.session && !socket.readableLength && !socket.readableEnded && !socket.destroyed) {
      await new Promise((resolve) => { this.waiting = resolve; });
    }
    if (!this.session || !socket.readableLength) return false;
    this.session.feed(socket.read(Math.min(socket.readableLength, 65536)));
    this.owner._touch();
    return true;
  }
  async flush() {
    const bytes = this.session.output();
    if (bytes) await new Promise((resolve, reject) => {
      this.socket.write(bytes, (err) => err ? reject(err) : resolve());
    });
  }
  async handshake() {
    while (this.session) {
      const ready = this.session.handshake();
      await this.flush();
      if (ready) return;
      if (!await this.input()) throw Object.assign(new Error('TLS handshake EOF'), { code: 'EOF' });
    }
  }
  async read() {
    while (this.session) {
      const value = this.session.read();
      await this.flush();
      if (value === null) break; // close_notify
      if (value !== undefined) return { value, done: false };
      if (!await this.input()) break;
    }
    return { done: true };
  }
  async write(bytes) {
    for (let offset = 0; this.session && offset < bytes.length;) {
      offset += this.session.write(bytes.subarray(offset));
      await this.flush();
    }
  }
  async shutdown() {
    this.session.closeNotify();
    await this.flush();
    if (this.session) this.socket.end();
  }
}

class TLSSocket extends net.Socket {
  constructor(socket, opts) {
    if (socket !== undefined && socket !== null) throw optionError('tls.connect', 'socket', 'use tls.connect({ socket }) to start TLS');
    super(opts);
    this.encrypted = true;
    this.authorized = false;
    this.authorizationError = null;
    this.alpnProtocol = null;
    this.servername = null;
  }
  _refuse(opts) {
    refuseOptions('tls.connect', opts);
    refuseTlsOptions((k) => opts[k]);
    const socket = opts.socket;
    if (socket != null) {
      if (!(socket instanceof net.Socket) || socket.pending || !socket.readable || !socket.writable ||
          socket.readableEncoding || wrapped.has(socket)) {
        throw optionError('tls.connect', 'socket', SOCKET_REQUIRED);
      }
      if (typeof globalThis.__tjs_tls_session !== 'function') {
        const err = optionError('tls.connect', 'socket', 'the engine lacks txiki-tls-transport.patch', 'ERR_CLODE_ENGINE_FLOOR');
        require('../internal/engine-floor-log.cjs').engineFloorLog(err.message);
        throw err;
      }
    }
  }
  _connectWith(opts, cb) {
    // read and checked now: a certificate node would refuse is refused from the call, as node's createSecureContext does
    this._tlsOpts = tlsEngineOptions((k) => opts[k]);
    if (opts.servername && net.isIP(opts.servername)) {
      throw Object.assign(new TypeError(`The property 'options.servername' is invalid. Setting the TLS ServerName to an IP `
        + `address is not permitted. Received '${opts.servername}'`), { code: 'ERR_INVALID_ARG_VALUE' });
    }
    if (opts.socket != null) {
      this._refuse(opts);
      const socket = opts.socket;
      // Only a plain socket's current dial can supply a missing identity.
      // An outer TLS session identifies a different peer.
      const host = opts.host || this._tlsOpts.sni || (!socket.encrypted && socket._host);
      if (typeof host !== 'string' || !host) {
        throw optionError('tls.connect', 'host', 'supply a peer host or servername for this transport');
      }
      const config = tlsSessionOptions(this._tlsOpts, host);
      const session = globalThis.__tjs_tls_session(config);
      const transport = this._sock = new TlsTransport(this, socket, session);
      this.connecting = true;
      if (cb) this.once('secureConnect', cb);
      // Give an already-aborted signal the first turn, before sending ClientHello.
      if (opts.signal && opts.signal.aborted) return this;
      transport.handshake().then(() => {
        if (this.destroyed || this._sock !== transport) return;
        this._take(transport, socket, { write: (bytes) => transport.write(bytes), close: () => transport.shutdown() });
        this._connected({ alpn: session.alpn() });
        this._startReading(transport);
        this._send();
      }).catch((e) => {
        if (!this.destroyed && this._sock === transport) {
          this.destroy(tlsVerifyError(e, config.sni) || handshakeError(e, host, opts.port || socket.remotePort) || e);
        }
      });
      return this;
    }
    return super._connectWith(opts, cb, 'secureConnect');
  }
  _dial(host, port, policy) {
    const o = { noDelay: true, ...this._tlsOpts };
    this._opening(this._open('tls', host, port, o, policy), (e) => {
      // a handshake that failed had connected: node says so first
      if (handshakeFailed(e) && !this.destroyed) { this.emit('connect'); this.emit('ready'); }
      return tlsVerifyError(e, o.sni || host) || handshakeError(e, host, port) || net._internals.connectError(e, host, port);
    });
  }
  _connected(info) {
    this.authorized = this._tlsOpts.verifyPeer !== false;
    if (!this.authorized) this.authorizationError = 'ERR_SHIM_TLS_NOT_VERIFIED';
    this.servername = this._tlsOpts.sni || false;
    this.alpnProtocol = info.alpn || false;
    super._connected(info);
    if (this.destroyed) return;
    try { this.emit('secureConnect'); } catch (e) {
      if (e && e.code === NOT_HANDED_BACK) this.destroy(e);
      else process.nextTick(() => { throw e; });
    }
  }
}
for (const name of ['getPeerCertificate', 'getPeerX509Certificate', 'getCipher', 'getProtocol', 'getSession']) {
  Object.defineProperty(TLSSocket.prototype, name, { configurable: true, writable: true, value() {
    throw Object.assign(new Error(`node-shim: TLSSocket#${name} is not supported: the engine does not hand it back`), { code: NOT_HANDED_BACK });
  } });
}
TLSSocket = callable(TLSSocket);   // ES5 subclasses call it, as node lets them: internal/callable.cjs

// tls.connect(options[, cb]) | (port[, host][, options][, cb]): an options object given after the port fills the rest in
function connect(...args) {
  const [opts, cb] = net._internals.connectArgs(args);
  for (const extra of args.slice(1, 3)) if (extra !== null && typeof extra === 'object') { Object.assign(opts, extra); break; }
  const socket = new TLSSocket(undefined, opts);
  if (opts.timeout) socket.setTimeout(opts.timeout);
  try {
    return socket._connectWith(opts, cb);
  } catch (e) {
    // Configuration failed before ownership transferred. Drop our signal
    // listener and timeout, leaving the caller's transport untouched.
    socket.destroy();
    throw e;
  }
}

const tls = {
  connect,
  TLSSocket,
  getCACertificates,
  setDefaultCACertificates,
  createSecureContext,
  SecureContext,
  DEFAULT_MIN_VERSION: 'TLSv1.2',
  DEFAULT_MAX_VERSION: 'TLSv1.3',
};
// A lazy getter (like node's own), so a caller that never touches
// rootCertificates never pays for the sibling-file read + PEM split.
Object.defineProperty(tls, 'rootCertificates', { get: loadBundled, enumerable: true, configurable: false });
for (const n of SOCKET_API) tls[n] = unimplemented(n);
// bun-shim's fetch/WebSocket check reads the engine's default trust through this (a symbol: no node surface).
Object.defineProperty(tls, ENGINE_TRUST, { value: engineTrust, enumerable: false });
tls.default = tls;
module.exports = tls;
