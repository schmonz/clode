'use strict';
const { callable } = require('../internal/callable.cjs');
// node:net — the -p bundle builds an SSRF/private-range `net.BlockList` at load
// (`new net.BlockList(); addSubnet("127.0.0.0",8,"ipv4"); ...`) and later
// check()s the target address, plus uses net.isIP*/net.Socket. Because the mock
// lives at 127.0.0.1 (inside 127.0.0.0/8), BlockList.check MUST behave exactly
// like host node's or the boot's local-address logic would diverge. isIP/BlockList
// are REAL (pure IP math). Characterized by test/shim/node-shim-net.test.cjs.
//
// The sockets are real too: net.connect/createConnection and net.Socket (below), and net.Server over TCP. createServer
// alone throws, naming the sandbox.
const { EventEmitter } = require('node:events');
const { refuseOptions, optionError } = require('../internal/options.cjs');
const { connectHost } = require('../internal/connect-multiple.cjs');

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

// ---- net.Socket: a TCP connection, dialled (net.connect) or accepted (net.Server below) --------------------------
// REAL since 2026-12-27, over the engine's own sockets. It was a wall until npm ws made it reachable: ws's client
// always hands http.request a `createConnection` built on net.connect or tls.connect, so with the wall up no WebSocket
// connected under quaude, an MCP server over ws: among them (test/fidelity/agentic-mcp-ws.test.cjs). ONE class serves
// everyone: net.connect, tls.connect (modules/tls.cjs's TLSSocket extends it), an accepted connection, and the socket
// http's own client dials (modules/http.cjs), so a socket behaves one way wherever a caller got it.
// Compared with node by test/shim/node-shim-net-client.test.cjs and test/shim/node-shim-ws-client.test.cjs.
//
// WHAT IT DOES AS NODE DOES: connect() returns at once and 'connect'/'ready' follow; writes and end() before the
// connection are kept and sent after it; write() answers false past the high-water mark and 'drain' follows; bytes
// nobody reads are held (at most a high-water mark of them, then the socket stops reading), so a new owner that takes
// the socket on a later tick (an 'upgrade' listener) loses none; end() closes the write side only, and the socket
// closes when both sides have ended (allowHalfOpen: true leaves the other side to the caller); errors carry node's
// code, errno, syscall, address and port, then 'close' (true).
//
// DIVERGENCES, by name:
//   - it is an EventEmitter with a stream's methods, not a subclass of this shim's stream.Duplex; `instanceof Duplex`,
//     Readable and Writable are true all the same (modules/stream.cjs).
//   - resetAndDestroy() is absent: the engine closes a connection, it cannot reset one.
//   - no unix-domain socket (`path`), no local address or port, no TCP keep-alive on request: refused by name
//     (internal/options.cjs 'net.connect'). setKeepAlive() after the fact does nothing: the engine takes it only when
//     it dials. Every connection is TCP_NODELAY, so setNoDelay() has nothing to change.
//   - cork()/uncork() do nothing (writes already go out in order; corking only batches them).
//   - connectionAttempt* and 'lookup' events are not emitted: the engine's connector (internal/connect-multiple.cjs)
//     tries the addresses.
const SOCKET_HWM = 65536;   // node's default for a socket
// The largest TLS write an engine without txiki-tls-write-all.patch sends whole: well under one record (16 KiB, less
// the bytes mbedtls keeps for itself; 16383 measured whole, 16384 not), and we never negotiate a smaller fragment.
const TLS_SAFE_WRITE = 8192;

const coded = (Type, message, code) => Object.assign(new Type(message), { code });

// A listener that throws must reach the process as an uncaught exception, as it does from node's socket callbacks,
// and never end this socket's own read or write loop.
function emitTo(sock, name, ...args) {
  try { sock.emit(name, ...args); } catch (e) { process.nextTick(() => { throw e; }); }
}

function bytesOf(chunk, enc) {
  if (typeof chunk === 'string') chunk = Buffer.from(chunk, enc || 'utf8');
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  throw require('../internal/node-errors.cjs').invalidArgType(
    'The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView', chunk);
}

// node's system-call error: "<syscall> <CODE>[ <address>:<port>]", errno negative.
function systemError(e, syscall, address, port) {
  const code = (e && typeof e.code === 'string' && e.code) || (syscall === 'connect' ? 'ECONNFAILED' : 'ECONNRESET');
  const errno = require('node:os').constants.errno[code];
  const err = coded(Error, `${syscall} ${code}${address !== undefined ? ` ${address}:${port}` : ''}`, code);
  if (typeof errno === 'number') err.errno = -errno;
  err.syscall = syscall;
  if (address !== undefined) { err.address = address; err.port = port; }
  if (e && e.message && !(e && typeof e.code === 'string')) err.cause = e;
  return err;
}
// What a failed dial of host:port is under node.
function connectError(e, host, port) {
  // the caller's own `lookup` answered with an error of its own: node hands it over as it is
  if (e && e._shimLookup) return e._shimLookup;
  if (e && (e.code === 'EAI_NONAME' || e.code === 'ENOTFOUND')) {
    return Object.assign(coded(Error, `getaddrinfo ENOTFOUND ${host}`, 'ENOTFOUND'),
      { errno: (require('../internal/uv-errors.cjs').uvErrorByName('ENOTFOUND') || {}).errno, syscall: 'getaddrinfo', hostname: host });
  }
  if (e instanceof AggregateError) {
    const errors = e.errors.map((x) => (x && x.address !== undefined && x.syscall ? x : systemError(x, 'connect', (x && x.address) || host, port)));
    const agg = new AggregateError(errors);
    agg.code = errors[0] && errors[0].code;
    return agg;
  }
  return systemError(e, 'connect', host, port);
}

// node's connect arguments: (options[, cb]), (port[, host][, cb]), (path[, cb])
function connectArgs(args) {
  const a = Array.isArray(args[0]) && args.length === 1 ? args[0] : args;
  const cb = typeof a[a.length - 1] === 'function' ? a[a.length - 1] : undefined;
  if (typeof a[0] === 'object' && a[0] !== null) return [{ ...a[0] }, cb];
  if (typeof a[0] === 'string' && !(Number(a[0]) >= 0)) return [{ path: a[0] }, cb];
  const opts = { port: a[0] };
  if (a.length > 1 && typeof a[1] === 'string') opts.host = a[1];
  return [opts, cb];
}

class Socket extends EventEmitter {
  constructor(opts) {
    super();
    if (typeof opts === 'number') opts = { fd: opts };
    opts = opts || {};
    this._refuse(opts);
    this._opts = opts;
    this.allowHalfOpen = !!opts.allowHalfOpen;
    const hwm = Number.isInteger(opts.highWaterMark) && opts.highWaterMark >= 0 ? opts.highWaterMark : SOCKET_HWM;
    this._readableHwm = this._writableHwm = hwm;
    this._server = null;
    this._refed = true;
    this.timeout = 0;
    this._timer = null;
    this._fresh();
    const signal = opts.signal;
    if (signal !== undefined && signal !== null) {
      if (typeof signal !== 'object' || typeof signal.aborted !== 'boolean') {
        throw coded(TypeError, 'The "options.signal" property must be an instance of AbortSignal', 'ERR_INVALID_ARG_TYPE');
      }
      const onAbort = () => {
        const e = new Error('The operation was aborted', signal.reason !== undefined ? { cause: signal.reason } : undefined);
        e.name = 'AbortError'; e.code = 'ABORT_ERR';
        this.destroy(e);
      };
      if (signal.aborted) process.nextTick(onAbort);
      else {
        signal.addEventListener('abort', onAbort, { once: true });
        this.once('close', () => signal.removeEventListener('abort', onAbort));
      }
    }
  }
  _refuse(opts) { refuseOptions('net.connect', opts); }
  // The state of one connection: a socket destroyed and connected again starts over, as node's does.
  _fresh() {
    this.connecting = false;
    this.destroyed = false;
    this.readable = true;
    this.writable = true;
    this.bytesRead = 0;
    this.bytesWritten = 0;
    this._host = null;      // the current dial's name, before address resolution
    this._pipe = false;     // true for a Unix-domain / named-pipe socket
    this._sock = null;      // the engine's socket, once connected
    this._handle = null;    // { fd } while open, matching upstream's r._handle.fd lookup
    this._writer = null;
    this._chunks = [];      // read, not yet handed to anyone
    // node's readableFlowing: null (nobody asked yet), true, false (paused); listeners outlive a connection
    this._flowing = this.listenerCount('data') > 0 ? true : null;
    this._wantsReadable = this.listenerCount('readable') > 0;
    this._flowQueued = false;
    this._wake = null;      // the read loop's, while it waits for room or for resume()
    this._eof = false;
    this._jobs = [];        // writes not yet handed to the engine: { bytes, cb }
    this._sending = false;
    this._shutting = false;
    this._endedByPeer = false;
    this._endCbs = [];
    // The two views npm ws reads (bufferedAmount, the bytes left when the socket closes, whether 'end' came).
    this._readableState = { length: 0, ended: false, endEmitted: false, highWaterMark: this._readableHwm };
    this._writableState = { length: 0, needDrain: false, ending: false, ended: false, finished: false, errorEmitted: false,
      highWaterMark: this._writableHwm };
  }

  /* -- connecting -- */
  connect(...args) {
    const [opts, cb] = connectArgs(args);
    return this._connectWith(opts, cb);
  }
  _connectWith(opts, cb, event = 'connect') {
    this._refuse(opts);
    if (opts.path) {
      if (typeof opts.path !== 'string') {
        throw coded(TypeError, 'The "options.path" property must be of type string', 'ERR_INVALID_ARG_TYPE');
      }
      if (this.destroyed) this._fresh();
      if (cb) this.once(event, cb);
      this._pipe = true;
      this.connecting = true;
      this._opening(this._openPipe(opts.path), (e) => pipeError(e, 'connect', opts.path));
      return this;
    }
    if (opts.port === undefined) throw coded(TypeError, 'The "options" or "port" or "path" argument must be specified', 'ERR_MISSING_ARGS');
    const port = typeof opts.port === 'string' && opts.port.trim() === '' ? NaN : typeof opts.port === 'number' || typeof opts.port === 'string' ? Number(opts.port) : NaN;
    if (!(Number.isInteger(port) && port >= 0 && port < 65536)) {
      throw coded(RangeError, `Port should be >= 0 and < 65536. Received ${typeof opts.port} (${String(opts.port)}).`, 'ERR_SOCKET_BAD_PORT');
    }
    if (opts.lookup !== undefined && opts.lookup !== null && typeof opts.lookup !== 'function') {
      throw coded(TypeError, 'The "options.lookup" property must be of type function', 'ERR_INVALID_ARG_TYPE');
    }
    if (this.destroyed) this._fresh();
    if (cb) this.once(event, cb);
    this.connecting = true;
    const host = this._host = opts.host || 'localhost';
    const lookup = typeof opts.lookup === 'function' ? (h, o, done) => opts.lookup(h, o, (err, ...r) => {
      done(err ? Object.assign(new Error('lookup failed'), { _shimLookup: err }) : null, ...r);
    }) : undefined;
    this._dial(host, port, { family: opts.family, autoSelectFamily: opts.autoSelectFamily,
      autoSelectFamilyAttemptTimeout: opts.autoSelectFamilyAttemptTimeout, lookup }, opts);
    return this;
  }
  _dial(host, port, policy) {
    this._opening(this._open('tcp', host, port, { noDelay: true }, policy), (e) => connectError(e, host, port));
  }
  _opening(opening, shaped) {
    const dial = this._dialled;
    opening.catch((e) => { if (this._dialled === dial) this.destroy(shaped(e)); });
  }
  // Dials every address in node's order (internal/connect-multiple.cjs says why) and takes the connection; rejects with
  // the connector's error. A socket destroyed meanwhile gives the dial up (destroy() aborts it): an attempt nobody wants
  // would otherwise keep the process alive until it was answered or the system gave up on it.
  async _open(transport, host, port, opts, policy) {
    if (this.destroyed) return;
    this.connecting = true;
    const dial = this._dialled = new AbortController();   // a socket destroyed and connected again has another one
    const over = () => this.destroyed || this._dialled !== dial;
    let sock, info;
    try {
      sock = await connectHost(transport, host, port, { ...opts, signal: dial.signal }, policy);
      info = await sock.opened;
    } catch (e) {
      if (over()) return;
      throw e;
    }
    if (over()) { try { sock.close(); } catch { /* already closed */ } return; }
    this._cutTls = transport === 'tls' && globalThis.__tjs_tls_write_all !== true;
    this._take(sock, info);
    this._connected(info);
    this._startReading(info.readable.getReader());
    this._send();
  }
  async _openPipe(sockPath) {
    if (this.destroyed) return;
    if (typeof PipeSocket !== 'function') {
      const e = new Error('node-shim: this engine has no PipeSocket (rebuild it: ./build.sh --only engine.compile)');
      e.code = 'ERR_CLODE_ENGINE_FLOOR';
      throw e;
    }
    this.connecting = true;
    const dial = this._dialled = new AbortController();
    const over = () => this.destroyed || this._dialled !== dial;
    let sock, info;
    try {
      sock = new PipeSocket(sockPath, { signal: dial.signal });
      info = await sock.opened;
    } catch (e) {
      if (over()) return;
      throw e;
    }
    if (over()) { try { sock.close(); } catch { /* already closed */ } return; }
    this._cutTls = false;
    this._take(sock, info);
    this._connected(info);
    this._startReading(info.readable.getReader());
    this._send();
  }
  _connected() { emitTo(this, 'connect'); emitTo(this, 'ready'); }
  // An accepted connection.
  _attach(tcp, server) {
    this._server = server;
    this.allowHalfOpen = !!server._opts.allowHalfOpen;
    server._conns.add(this);
    tcp.opened.then((info) => {
      if (this.destroyed) { try { tcp.close(); } catch { /* already closed */ } return; }
      this._take(tcp, info);
      emitTo(server, 'connection', this);
      this._startReading(info.readable.getReader());
      this._send();
    }, (e) => this.destroy(e));
  }
  _take(sock, info, writer = info.writable.getWriter()) {
    this._sock = sock;
    this._writer = writer;
    this._handle = typeof sock.fileno === 'number' && sock.fileno >= 0 ? { fd: sock.fileno } : null;
    this.connecting = false;
    if (!this._pipe) {
      this.remoteAddress = info.remoteAddress;
      this.remotePort = info.remotePort;
      this.remoteFamily = String(info.remoteAddress).includes(':') ? 'IPv6' : 'IPv4';
      this.localAddress = info.localAddress;
      this.localPort = info.localPort;
      this.localFamily = String(info.localAddress).includes(':') ? 'IPv6' : 'IPv4';
    }
    if (!this._refed) sock.unref();
    this._touch();
  }

  /* -- reading -- */
  async _startReading(reader) {
    const rs = this._readableState;
    const sock = this._sock;
    const over = () => this.destroyed || this._sock !== sock;   // closed, or closed and connected again since
    for (;;) {
      // nobody has room for more: stop reading, so the peer's writes wait too, as they do on node
      while (!over() && ((this._flowing === false && !this._wantsReadable) || rs.length >= Math.max(1, rs.highWaterMark))) {
        await new Promise((r) => { this._wake = r; });
      }
      if (over()) return;
      let r;
      try { r = await reader.read(); } catch (e) {
        if (!over()) this.destroy(systemError(e, 'read'));
        return;
      }
      if (over()) return;
      if (r.done) break;
      if (!r.value || !r.value.length) continue;
      this.bytesRead += r.value.length;
      this._touch();
      this._hold(Buffer.from(r.value.buffer, r.value.byteOffset, r.value.byteLength));
    }
    this._eof = true;
    rs.ended = true;
    if (this._decoder) { const rest = this._decoder.end(); if (rest) this._hold(rest, true); }
    if (this._wantsReadable) this._queueFlow();
    this._maybeEnd();
  }
  _hold(chunk, decoded) {
    if (this._decoder && !decoded) { chunk = this._decoder.write(chunk); if (!chunk) return; }
    this._chunks.push(chunk);
    this._readableState.length += chunk.length;
    if (this._flowing === true && !this._wantsReadable) this._flow();
    else if (this._wantsReadable) this._queueFlow();
  }
  // Delivery that a listener's arrival or resume() starts waits a tick, as node's does: an owner taking over the socket
  // attaches everything it listens for before a byte reaches it (ws emits 'open' before the first message this way).
  _queueFlow() {
    if (this._flowQueued) return;
    this._flowQueued = true;
    process.nextTick(() => { this._flowQueued = false; this._flow(); });
  }
  _flow() {
    if (this._wantsReadable) {
      if (!this.destroyed && !this._readableState.endEmitted && (this._chunks.length || this._eof)) emitTo(this, 'readable');
      return;
    }
    while (this._flowing === true && !this.destroyed && this._chunks.length) {
      const c = this._chunks.shift();
      this._readableState.length -= c.length;
      emitTo(this, 'data', c);
    }
    this._more();
    this._maybeEnd();
  }
  _more() { if (this._wake) { const w = this._wake; this._wake = null; w(); } }
  _maybeEnd() {
    const rs = this._readableState;
    if (!this._eof || rs.length || rs.endEmitted || this.destroyed) return;
    rs.endEmitted = true;
    this.readable = false;
    emitTo(this, 'end');
    if (this.destroyed) return;
    if (this._writableState.finished) this.destroy();
    else if (!this.allowHalfOpen) { this._endedByPeer = !this._writableState.ending; this.end(); }
  }
  _listening(name) {
    if (name === 'data') {
      if (this._flowing !== false) { this._flowing = true; this._queueFlow(); }
    } else if (name === 'readable') {
      this._wantsReadable = true;
      this._more();
      if (this._chunks.length || this._eof) this._queueFlow();
    }
  }
  on(name, fn) { super.on(name, fn); this._listening(name); return this; }
  once(name, fn) { super.once(name, fn); this._listening(name); return this; }
  addListener(name, fn) { return this.on(name, fn); }
  removeListener(name, fn) {
    super.removeListener(name, fn);
    if (name === 'readable' && this.listenerCount('readable') === 0) this._wantsReadable = false;
    return this;
  }
  off(name, fn) { return this.removeListener(name, fn); }
  pause() { this._flowing = false; return this; }
  resume() { this._flowing = true; this._more(); this._queueFlow(); return this; }
  isPaused() { return this._flowing === false; }
  read(n) {
    const rs = this._readableState;
    if (n === 0 || !this._chunks.length) return null;
    if (n === undefined || n >= rs.length) {
      if (n > rs.length && !this._eof) return null;
      n = rs.length;
    }
    let all = this._chunks.length === 1 ? this._chunks[0]
      : typeof this._chunks[0] === 'string' ? this._chunks.join('') : Buffer.concat(this._chunks);
    const rest = all.slice(n);
    all = all.slice(0, n);
    this._chunks = rest.length ? [rest] : [];
    rs.length = rest.length;
    this._more();
    if (this._eof && !rest.length) process.nextTick(() => this._maybeEnd());
    return all;
  }
  unshift(chunk, enc) {
    if (chunk === null || chunk === undefined || !chunk.length) return;
    const c = this._decoder ? (typeof chunk === 'string' ? chunk : this._decoder.write(Buffer.from(chunk))) : Buffer.from(chunk, enc);
    this._chunks.unshift(c);
    this._readableState.length += c.length;
    if (this._flowing === true || this._wantsReadable) this._queueFlow();
  }
  setEncoding(enc) {
    const { StringDecoder } = require('string_decoder');
    this._decoder = new StringDecoder(enc);
    this.readableEncoding = enc;
    const held = this._chunks;
    this._chunks = []; this._readableState.length = 0;
    for (const c of held) this._hold(c);
    return this;
  }
  pipe(dest, opts) {
    this.on('data', (d) => {
      if (dest.write(d) === false) { this.pause(); dest.once('drain', () => this.resume()); }
    });
    if (!opts || opts.end !== false) this.on('end', () => dest.end());
    return dest;
  }
  [Symbol.asyncIterator]() { return require('node:stream').Readable.prototype[Symbol.asyncIterator].call(this); }

  /* -- writing -- */
  write(chunk, enc, cb) {
    if (typeof enc === 'function') { cb = enc; enc = undefined; }
    const ws = this._writableState;
    const bytes = bytesOf(chunk, enc);
    let err = null;
    if (ws.ending) {
      err = this._endedByPeer ? coded(Error, 'This socket has been ended by the other party', 'EPIPE')
        : coded(Error, 'write after end', 'ERR_STREAM_WRITE_AFTER_END');
    } else if (this.destroyed) {
      // node: only the write's own callback hears of a write to a destroyed socket
      if (cb) process.nextTick(cb, coded(Error, 'Cannot call write after a stream was destroyed', 'ERR_STREAM_DESTROYED'));
      return false;
    } else if (!this._sock && !this.connecting && !this._server) err = coded(Error, 'Socket is closed', 'ERR_SOCKET_CLOSED');
    if (err) {
      if (cb) process.nextTick(cb, err);
      this.destroy(err);
      return false;
    }
    ws.length += bytes.length;
    this.bytesWritten += bytes.length;
    this._touch();
    this._jobs.push({ bytes, cb });
    const room = ws.length < ws.highWaterMark;
    if (!room) ws.needDrain = true;
    this._send();
    return room;
  }
  async _send() {
    if (this._sending || !this._writer || this.destroyed) return;
    this._sending = true;
    const ws = this._writableState;
    const sock = this._sock;
    const over = () => this.destroyed || this._sock !== sock;
    while (!over() && this._jobs.length) {
      const job = this._jobs[0];
      try { await this._sendBytes(job.bytes); } catch (e) {
        if (over()) return;
        this._sending = false;
        this.destroy(systemError(e, 'write'));
        return;
      }
      if (over()) return;
      this._jobs.shift();
      ws.length -= job.bytes.length;
      this._touch();
      if (job.cb) { try { job.cb(); } catch (e) { process.nextTick(() => { throw e; }); } }
      if (!ws.length && ws.needDrain && !ws.ending) { ws.needDrain = false; emitTo(this, 'drain'); }
    }
    if (over()) return;
    this._sending = false;
    if (!ws.ending || ws.finished || this._shutting) return;
    // both sides are told: end() closes the write side alone (the engine's writer close is a shutdown), so what the
    // peer sends after it is still read
    this._shutting = true;
    try { await this._writer.close(); } catch { /* the peer closed first */ }
    if (over()) return;
    ws.finished = true;
    emitTo(this, 'finish');
    for (const f of this._endCbs.splice(0)) f();
    if (this._readableState.endEmitted) this.destroy();
  }
  async _sendBytes(bytes) {
    // An engine without txiki-tls-write-all.patch takes ONE TLS record per write and drops the rest in silence
    // (an https POST of 16 KiB or more never finished: 2.1.330's Datadog flush timed out). On such an engine, cut
    // the write into pieces every record holds, and say so in CLODE_ENGINE_FLOOR_LOG (scripts/build/engine-api-floor.cjs).
    if (this._cutTls && bytes.length > TLS_SAFE_WRITE) {
      require('../internal/engine-floor-log.cjs').engineFloorLog(
        `node-shim: this engine has no __tjs_tls_write_all (txiki-tls-write-all.patch); a ${bytes.length}-byte TLS write is cut into ${TLS_SAFE_WRITE}-byte pieces`);
      for (let o = 0; o < bytes.length; o += TLS_SAFE_WRITE) await this._writer.write(bytes.subarray(o, o + TLS_SAFE_WRITE));
      return;
    }
    if (bytes.length) await this._writer.write(bytes);
  }
  end(chunk, enc, cb) {
    if (typeof chunk === 'function') { cb = chunk; chunk = undefined; } else if (typeof enc === 'function') { cb = enc; enc = undefined; }
    const ws = this._writableState;
    if (chunk !== undefined && chunk !== null) this.write(chunk, enc);
    if (cb) {
      if (ws.finished) process.nextTick(cb, coded(Error, 'Cannot call end after a stream was finished', 'ERR_STREAM_ALREADY_FINISHED'));
      else if (this.destroyed) process.nextTick(cb, coded(Error, 'Cannot call end after a stream was destroyed', 'ERR_STREAM_DESTROYED'));
      else this._endCbs.push(cb);
    }
    if (ws.ending || this.destroyed) return this;
    ws.ending = ws.ended = true;
    this.writable = false;
    if (!this._sock && !this.connecting && !this._server) this.destroyed = true;   // never connected: nothing to close
    else this._send();
    return this;
  }
  destroySoon() {
    if (!this._writableState.ending) this.end();
    if (this._writableState.finished) this.destroy(); else this.once('finish', () => this.destroy());
  }
  cork() { return undefined; }
  uncork() { return undefined; }

  /* -- closing -- */
  destroy(err) {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.connecting = false;
    this.readable = this.writable = false;
    this._clearTimer();
    if (this._dialled && !this._sock) this._dialled.abort();
    if (this._sock) { try { this._sock.close(); } catch { /* already closed */ } }
    this._handle = null;
    this._more();
    const lost = this._jobs.splice(0).map((j) => j.cb).filter(Boolean).concat(this._endCbs.splice(0));
    const server = this._server;
    if (server) server._conns.delete(this);
    process.nextTick(() => {
      const why = err || coded(Error, 'Cannot call write after a stream was destroyed', 'ERR_STREAM_DESTROYED');
      for (const cb of lost) { try { cb(why); } catch (e) { process.nextTick(() => { throw e; }); } }
      if (err) { this._writableState.errorEmitted = true; emitTo(this, 'error', err); }
      emitTo(this, 'close', !!err);
      if (server && server._closeWhenIdle) server._closeWhenIdle();
    });
    return this;
  }

  // The inactivity timer: 'timeout' is emitted and the socket is NOT destroyed, as on node. Unref'd, as node's.
  setTimeout(ms, cb) {
    this.timeout = ms || 0;
    this._clearTimer();
    if (this.timeout > 0) { if (cb) this.once('timeout', cb); this._arm(); } else if (cb) this.removeListener('timeout', cb);
    return this;
  }
  _arm() {
    this._timer = setTimeout(() => { this._timer = null; emitTo(this, 'timeout'); }, this.timeout);
    if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
  }
  _touch() { if (this.timeout > 0) { this._clearTimer(); this._arm(); } }
  _clearTimer() { if (this._timer) { clearTimeout(this._timer); this._timer = null; } }

  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { this._refed = true; if (this._sock) this._sock.ref(); return this; }
  unref() { this._refed = false; if (this._sock) this._sock.unref(); return this; }
  address() { return this._sock ? { address: this.localAddress, family: this.localFamily, port: this.localPort } : {}; }
  get pending() { return !this._sock || this.connecting; }
  get readyState() {
    if (this.connecting) return 'opening';
    if (this.readable && this.writable) return 'open';
    return this.readable ? 'readOnly' : this.writable ? 'writeOnly' : 'closed';
  }
  get readableFlowing() { return this._flowing; }
  get readableLength() { return this._readableState.length; }
  get readableEnded() { return this._readableState.endEmitted; }
  get readableHighWaterMark() { return this._readableState.highWaterMark; }
  get writableLength() { return this._writableState.length; }
  get writableEnded() { return this._writableState.ending; }
  get writableFinished() { return this._writableState.finished; }
  get writableNeedDrain() { return this._writableState.needDrain; }
  get writableHighWaterMark() { return this._writableState.highWaterMark; }
}
Object.defineProperty(Socket.prototype, Symbol.for('clode.net.socket'), { value: true });
// ---- net.Server over TCP (the engine's TCPServerSocket) ----
// REAL for TCP on an IP literal, so Bun.listen (bun-shim, which builds on `new net.Server`) answers its port at once,
// as every 2.1.337 caller reads it. listen() binds on the next tick and emits 'listening', as node's does after its
// lookup; _listen2(host, port, family, backlog) is node's own synchronous bind (what listen() runs after the lookup):
// bound, or an 'error' event queued for the next tick, exactly node's shape. A unix-socket path and a host name are
// refused by name. net.createServer keeps the sandbox's refusal below: the sandbox is the caller that reaches it, and
// it is not supported yet (test/shim/node-shim-net.test.cjs).
// Accepted connections are the net.Socket above.
function pipeError(e, syscall, sockPath) {
  const code = (e && typeof e.code === 'string' && e.code) || (syscall === 'connect' ? 'ECONNFAILED' : 'EUNKNOWN');
  const text = String((e && e.message) || '').replace(/^[A-Z0-9_]+: /, '').trim() || 'unknown error';
  const errno = require('node:os').constants.errno[code];
  const err = coded(Error, `${syscall} ${code}${syscall === 'listen' ? `: ${text}` : ''} ${sockPath}`, code);
  if (typeof errno === 'number') err.errno = -errno;
  err.syscall = syscall;
  err.address = sockPath;
  return err;
}
function enginePipeServerFloor() {
  if (typeof PipeServerSocket === 'function' && Object.getOwnPropertyDescriptor(PipeServerSocket.prototype, 'boundAddress')
    && typeof PipeServerSocket.prototype.unref === 'function') return;
  const e = new Error('node-shim: this engine binds no Unix-domain server synchronously (it predates '
    + 'txiki-pipe-uds-peercred.patch), so net.Server cannot listen on a path; rebuild it: '
    + './build.sh --only engine.compile');
  e.code = 'ERR_CLODE_ENGINE_FLOOR';
  require('../internal/engine-floor-log.cjs').engineFloorLog(e.message);
  throw e;
}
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
    if (typeof opts !== 'object' || opts === null) {
      opts = typeof args[0] === 'string' && !(Number(args[0]) >= 0)
        ? { path: args[0] }
        : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
    }
    if (opts.path !== undefined) {
      if (typeof opts.path !== 'string' || !opts.path.length) {
        throw coded(TypeError, 'The "options.path" property must be a non-empty string', 'ERR_INVALID_ARG_VALUE');
      }
      if (cb) this.once('listening', cb);
      setTimeout(() => this._listenPipe(opts.path, opts.backlog), 0);
      return this;
    }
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
  _listenPipe(sockPath, backlog) {
    enginePipeServerFloor();
    let pipe;
    try {
      pipe = new PipeServerSocket(sockPath, { backlog });
    } catch (e) {
      process.nextTick(emitListenErrorNT, this, pipeError(e, 'listen', sockPath));
      return;
    }
    this._tcp = pipe;
    if (!this._refed) pipe.unref();
    const b = pipe.boundAddress;
    this._addr = (b && b.localAddress) || sockPath;
    this.listening = true;
    process.nextTick(() => this.emit('listening'));
    pipe.opened.then(async ({ readable }) => {
      const accept = readable.getReader();
      for (;;) {
        let r;
        try { r = await accept.read(); } catch { break; }
        if (r.done) break;
        if (!this.listening) { try { r.value.close(); } catch { /* */ } continue; }
        const sock = new Socket();
        sock._pipe = true;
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
function connect(...args) {
  const [opts, cb] = connectArgs(args);
  const socket = new Socket(opts);
  if (opts.timeout) socket.setTimeout(opts.timeout);
  return socket.connect(opts, cb);
}
function createServer(options, listener) { return new Server(options, listener); }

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
  connect, createConnection: connect, createServer,
};
// tls.connect reads its arguments and shapes its errors as net.connect does (modules/tls.cjs).
Object.defineProperty(module.exports, '_internals', { value: { connectError, connectArgs }, enumerable: false });
// http.Server's _listen2 shares the floor check (not a node export: underscore, non-enumerable).
Object.defineProperty(module.exports, '_engineServerFloor', { value: engineServerFloor, enumerable: false });
module.exports.default = module.exports;
