'use strict';
const { callable } = require('../internal/callable.cjs');
// node:net — the -p bundle builds an SSRF/private-range `net.BlockList` at load
// (`new net.BlockList(); addSubnet("127.0.0.0",8,"ipv4"); ...`) and later
// check()s the target address, plus uses net.isIP*/net.Socket. Because the mock
// lives at 127.0.0.1 (inside 127.0.0.0/8), BlockList.check MUST behave exactly
// like host node's or the boot's local-address logic would diverge. isIP/BlockList
// are REAL (pure IP math). Characterized by test/node-shim-net.test.cjs.
//
// DIVERGENCE (loud, deferred): the actual socket surface (net.connect /
// createConnection / real Socket I/O / net.Server) is NOT implemented — the
// -p transport is txiki's native fetch, which never routes through node:net.
// Socket is a minimal EventEmitter subclass so class-refs / instanceof / subclass
// definitions at load resolve; connect/createConnection throw a branded wall, createServer one naming the sandbox.
const { EventEmitter } = require('node:events');

// ---- isIP family: node's own (internal/ip.cjs, the shim's one IP-literal test) ----
const { isIPv4, isIPv6, isIP } = require('../internal/ip.cjs');

// ---- BlockList (real) ----
function v4ToInt(s) {
  const p = s.split('.');
  return (Number(p[0]) * 16777216) + (Number(p[1]) * 65536) + (Number(p[2]) * 256) + Number(p[3]);
}
function v6ToBig(s) {
  s = s.split('%')[0];
  const dbl = s.split('::');
  const head = dbl[0] === '' ? [] : dbl[0].split(':');
  const tail = dbl.length === 2 ? (dbl[1] === '' ? [] : dbl[1].split(':')) : [];
  const expand = (arr) => {
    const out = [];
    for (const g of arr) {
      if (g.includes('.')) { const n = v4ToInt(g); out.push((n >>> 16) & 0xffff, n & 0xffff); }
      else out.push(parseInt(g, 16));
    }
    return out;
  };
  const h = expand(head); const t = expand(tail);
  const mid = new Array(8 - h.length - t.length).fill(0);
  const all = [...h, ...mid, ...t];
  let big = 0n;
  for (const g of all) big = (big << 16n) | BigInt(g >>> 0);
  return big;
}
function toNum(addr, family) {
  return family === 'ipv6' ? v6ToBig(addr) : v4ToInt(addr);
}

class BlockList {
  constructor() { this.rules = []; }
  addAddress(address, family = 'ipv4') {
    const f = normFamily(family, address);
    this.rules.push({ kind: 'addr', family: f, v: toNum(address, f) });
  }
  addRange(start, end, family = 'ipv4') {
    const f = normFamily(family, start);
    this.rules.push({ kind: 'range', family: f, lo: toNum(start, f), hi: toNum(end, f) });
  }
  addSubnet(net, prefix, family = 'ipv4') {
    const f = normFamily(family, net);
    const bits = f === 'ipv6' ? 128 : 32;
    const base = toNum(net, f);
    this.rules.push({ kind: 'subnet', family: f, base, prefix, bits });
  }
  check(address, family) {
    const f = family ? normFamily(family, address) : (isIPv6(address) ? 'ipv6' : 'ipv4');
    let v;
    try { v = toNum(address, f); } catch { return false; }
    for (const r of this.rules) {
      if (r.family !== f) continue;
      if (r.kind === 'addr' && r.v === v) return true;
      if (r.kind === 'range' && v >= r.lo && v <= r.hi) return true;
      if (r.kind === 'subnet') {
        if (f === 'ipv6') {
          const shift = BigInt(r.bits - r.prefix);
          if ((v >> shift) === (r.base >> shift)) return true;
        } else {
          const shift = r.bits - r.prefix;
          // shift of 32 is undefined in JS; guard prefix 0 (matches all)
          const mask = shift >= 32 ? 0 : (~((1 << shift) - 1)) >>> 0;
          if ((v & mask) >>> 0 === (r.base & mask) >>> 0) return true;
        }
      }
    }
    return false;
  }
}
function normFamily(family, sample) {
  if (family === 'ipv6' || family === 'ipv4') return family;
  return isIPv6(sample) ? 'ipv6' : 'ipv4';
}

// ---- Socket / Server (minimal class refs; real I/O is a deferred divergence) ----
class Socket extends EventEmitter {
  constructor(opts = {}) { super(); this._opts = opts; this.connecting = false; this.destroyed = false; }
  connect() { throw new Error('node-shim: net.Socket#connect not implemented (fetch is the -p transport)'); }
  // An ACCEPTED connection (net.Server above) is real; a socket nobody connected keeps the old refusals.
  _attach(tcp, server) {
    this._tcp = tcp; this._server = server;
    this._paused = false; this._wake = null; this._writes = Promise.resolve(); this._ended = false; this._closed = false;
    this.readable = true; this.writable = true; this.bytesWritten = 0;
    server._conns.add(this);
    tcp.opened.then(({ readable, writable, remoteAddress, remotePort, localAddress, localPort }) => {
      this.remoteAddress = remoteAddress; this.remotePort = remotePort;
      this.remoteFamily = String(remoteAddress).includes(':') ? 'IPv6' : 'IPv4';
      this.localAddress = localAddress; this.localPort = localPort;
      this._writer = writable.getWriter();
      server.emit('connection', this);
      this._pump(readable.getReader());
    }, (e) => this._finish(e));
  }
  async _pump(reader) {
    try {
      for (;;) {
        if (this._paused) await new Promise((r) => { this._wake = r; });
        if (this._closed) return;
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length) this.emit('data', Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      this.readable = false;
      this.emit('end');
      // allowHalfOpen false (node's default): the write side follows the read side
      if (this._ended) this._writes.then(() => this._finish());
      else if (!this._server._opts.allowHalfOpen) this.end();
    } catch (e) { this._finish(e); }
  }
  write(data, enc, cb) {
    if (!this._tcp) throw new Error('node-shim: net.Socket#write not implemented (fetch is the -p transport)');
    if (typeof enc === 'function') { cb = enc; enc = undefined; }
    const b = typeof data === 'string' ? Buffer.from(data, enc || 'utf8') : Buffer.from(data.buffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data);
    this.bytesWritten += b.length;
    this._writes = this._writes.then(() => (this._closed ? undefined : this._writer.write(new Uint8Array(b))))
      .then(() => { if (cb) cb(); }, (e) => { if (cb) cb(e); this._finish(e); });
    return true;
  }
  end(data, enc, cb) {
    if (!this._tcp) { this.destroyed = true; return this; }
    if (typeof data === 'function') { cb = data; data = undefined; }
    if (data !== undefined && data !== null) this.write(data, enc);
    if (this._ended) return this;
    this._ended = true; this.writable = false;
    this._writes = this._writes.then(() => (this._closed ? undefined : this._writer.close())).catch(() => {})
      .then(() => { if (cb) cb(); if (!this.readable) this._finish(); });
    return this;
  }
  destroy(err) {
    if (!this._tcp) { this.destroyed = true; return this; }
    this._finish(err);
    return this;
  }
  _finish(err) {
    if (this._closed) return;
    this._closed = true; this.destroyed = true; this.readable = false; this.writable = false;
    try { this._tcp.close(); } catch { /* already closed */ }
    if (this._wake) { const w = this._wake; this._wake = null; w(); }
    this._server._conns.delete(this);
    process.nextTick(() => {
      if (err) this.emit('error', err);
      this.emit('close', !!err);
      if (this._server._closeWhenIdle) this._server._closeWhenIdle();
    });
  }
  pause() { if (this._tcp) this._paused = true; return this; }
  resume() { if (this._tcp) { this._paused = false; if (this._wake) { const w = this._wake; this._wake = null; w(); } } return this; }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { if (this._tcp) this._tcp.ref(); return this; }
  unref() { if (this._tcp) this._tcp.unref(); return this; }
}
// ---- net.Server over TCP (the engine's TCPServerSocket) ----
// REAL for TCP on an IP literal, so Bun.listen (bun-shim, which builds on `new net.Server`) answers its port at once,
// as every 2.1.337 caller reads it. listen() binds on the next tick and emits 'listening', as node's does after its
// lookup; _listen2(host, port, family, backlog) is node's own synchronous bind (what listen() runs after the lookup):
// bound, or an 'error' event queued for the next tick, exactly node's shape. A unix-socket path and a host name are
// refused by name. net.createServer keeps the sandbox's refusal below: the sandbox is the caller that reaches it, and
// it is not supported yet (test/node-shim-net.test.cjs).
// Accepted connections are net.Socket instances: 'data' Buffers (pause/resume stop and restart the reads), 'end',
// 'close', 'error', 'drain'; write() queues in order and answers true; end() closes the write side; destroy() closes.
function engineServerFloor() {
  if (typeof TCPServerSocket === 'function' && Object.getOwnPropertyDescriptor(TCPServerSocket.prototype, 'boundAddress')
    && typeof TCPServerSocket.prototype.unref === 'function') return;
  const e = new Error('node-shim: this engine binds no TCP server synchronously (it predates '
    + 'txiki-direct-sockets-sync-bind.patch), so net.Server cannot answer its address at once; rebuild it: '
    + './build.sh --only engine.compile');
  e.code = 'ERR_CLODE_ENGINE_FLOOR';
  require('../internal/engine-floor-log.cjs').engineFloorLog(e.message);
  throw e;
}
function emitListenErrorNT(server, err) { server.emit('error', err); }
class Server extends EventEmitter {
  constructor(options, listener) {
    super();
    if (typeof options === 'function') { listener = options; options = {}; }
    this._opts = options || {};
    if (listener) this.on('connection', listener);
    this._tcp = null;
    this._addr = null;
    this._refed = true;
    this.listening = false;
    this._conns = new Set();
  }
  listen(...args) {
    let opts = args[0];
    let cb = args.find((a) => typeof a === 'function');
    if (typeof opts !== 'object' || opts === null) opts = { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
    if (opts.path !== undefined) throw new Error('quaude does not support the sandbox yet: net.Server listening on a unix socket');
    const host = opts.host === undefined || opts.host === 'localhost' ? (opts.host ? '127.0.0.1' : '::') : opts.host;
    if (!isIP(host)) throw new Error(`node-shim: net.Server#listen on a host name (${host}) is not supported; use an IP address`);
    if (cb) this.once('listening', cb);
    setTimeout(() => this._listen2(host, Number(opts.port) || 0, isIP(host), opts.backlog), 0);
    return this;
  }
  _listen2(address, port, addressType, backlog) {
    engineServerFloor();
    let tcp;
    try {
      tcp = new TCPServerSocket(address, { localPort: port, backlog, ipv6Only: !!this._opts.ipv6Only });
    } catch (e) {
      // node's shape: "listen EADDRINUSE: address already in use 127.0.0.1:4000", code, errno (negative), syscall,
      // address, port.
      const code = typeof e.code === 'string' ? e.code : 'EUNKNOWN';
      const text = String(e.message || '').replace(/^[A-Z0-9_]+: /, '').trim() || 'unknown error';
      const errno = require('node:os').constants.errno[code];
      const err = new Error(`listen ${code}: ${text} ${address}:${port}`);
      Object.assign(err, { code, errno: typeof errno === 'number' ? -errno : undefined, syscall: 'listen', address, port });
      process.nextTick(emitListenErrorNT, this, err);   // node's shape: the error rides as an argument
      return;
    }
    this._tcp = tcp;
    if (!this._refed) tcp.unref();
    const b = tcp.boundAddress;
    this._addr = { address: b.localAddress, family: b.localAddress.includes(':') ? 'IPv6' : 'IPv4', port: b.localPort };
    this.listening = true;
    process.nextTick(() => this.emit('listening'));
    tcp.opened.then(async ({ readable }) => {
      const accept = readable.getReader();
      for (;;) {
        let r;
        try { r = await accept.read(); } catch { break; }
        if (r.done) break;
        if (!this.listening) { try { r.value.close(); } catch { /* */ } continue; }
        const sock = new Socket();
        sock._attach(r.value, this);
      }
    }, (e) => this.emit('error', e));
  }
  address() { return this._addr; }
  close(cb) {
    const was = this.listening;
    this.listening = false;
    if (this._tcp) { try { this._tcp.close(); } catch { /* already closed */ } this._tcp = null; }
    if (cb) this.once('close', (e) => cb(e));
    const done = () => { if (this._conns.size === 0) { process.nextTick(() => this.emit('close')); return true; } return false; };
    if (!was) {
      const e = new Error('Server is not running.'); e.code = 'ERR_SERVER_NOT_RUNNING';
      if (cb) { this.removeAllListeners('close'); process.nextTick(() => cb(e)); }
      return this;
    }
    if (!done()) this._closeWhenIdle = done;
    return this;
  }
  getConnections(cb) { process.nextTick(() => cb(null, this._conns.size)); return this; }
  ref() { this._refed = true; if (this._tcp) this._tcp.ref(); return this; }
  unref() { this._refed = false; if (this._tcp) this._tcp.unref(); return this; }
}
function connectUnimpl() { throw new Error('node-shim: net.connect/createConnection not implemented (fetch is the -p transport)'); }
// An honest THROWING stub (grep-native sandbox round 3, USER ruling M1: name the gap), never a fake server. Claude
// Code's sandbox initialization calls this for its proxies; absent, the bundle's refusal read "...failed to
// initialize: not a function". Now it names what is missing: "Sandbox is required but failed to initialize: quaude
// does not support the sandbox yet: net.createServer". Nothing listens, so the peer-credential daemon behind the same
// call stays unreachable (test/bun-shim-ant-gap.test.cjs).
function createServerUnsupported() { throw new Error('quaude does not support the sandbox yet: net.createServer'); }

// node's process-wide Happy Eyeballs defaults, the ones node-shim's http client connects by
// (internal/connect-multiple.cjs).
const {
  setDefaultAutoSelectFamily, getDefaultAutoSelectFamily,
  setDefaultAutoSelectFamilyAttemptTimeout, getDefaultAutoSelectFamilyAttemptTimeout,
} = require('../internal/connect-multiple.cjs');

Socket = callable(Socket); Server = callable(Server);   // ES5 subclasses call these: internal/callable.cjs
module.exports = {
  isIP, isIPv4, isIPv6, BlockList, Socket, Server, Stream: Socket,
  setDefaultAutoSelectFamily, getDefaultAutoSelectFamily,
  setDefaultAutoSelectFamilyAttemptTimeout, getDefaultAutoSelectFamilyAttemptTimeout,
  connect: connectUnimpl, createConnection: connectUnimpl, createServer: createServerUnsupported,
};
// http.Server's _listen2 shares the floor check (not a node export: underscore, non-enumerable).
Object.defineProperty(module.exports, '_engineServerFloor', { value: engineServerFloor, enumerable: false });
module.exports.default = module.exports;
