'use strict';
const { callable } = require('../internal/callable.cjs');
// node:stream — the minimal Readable/Writable/PassThrough the SDK's SSE reader
// and the bundle touch, over node:events. Locked by test/shim/node-shim-stream.test.cjs.
// This is a behavioral SUBSET (flowing-mode 'data'/'end'/'finish', the
// end-callback contract, async iteration, pipe/pipeline). PassThrough emits
// both 'finish' (writable side) and 'end' (readable side), matching host node's
// observable order for a consumed stream ('end' before 'finish'). It is NOT
// node's full backpressure/highWaterMark state machine, and does not model
// paused-mode .read() polling, .destroy()/'close', or web-stream interop.
// Every implemented behavior is characterized against host node
// (test/shim/node-shim-stream.test.cjs); extend test-first (Task 4) if the response
// reader needs more.
const { EventEmitter } = require('node:events');

// THE WRITABLE SIDE'S CHUNK, as node hands it to _write/_transform (lib/internal/streams/writable.js): a string becomes
// bytes in its encoding (the write's, else defaultEncoding) and the encoding given is 'buffer'; with decodeStrings
// false the string goes as it is, with that encoding. Writable, Transform and Duplex all write through this: Transform
// and Duplex had decoded every string as UTF-8 whatever its encoding, so a gunzip fed `end(bytes, 'latin1')` got the
// UTF-8 of those bytes and failed Z_DATA_ERROR (found by the options census's zlib.decodeStrings row, node 26).
function writableOpts(stream, opts) {
  stream._defaultEncoding = (opts && opts.defaultEncoding) || 'utf8';
  stream._decodeStrings = !(opts && opts.decodeStrings === false);
}
function writtenChunk(stream, chunk, enc) {
  if (typeof chunk === 'string') {
    const e = typeof enc === 'string' && enc !== 'buffer' ? enc : (stream._defaultEncoding || 'utf8');
    return stream._decodeStrings === false ? [chunk, e] : [Buffer.from(chunk, e), 'buffer'];
  }
  const b = Buffer.isBuffer(chunk) ? chunk
    : (chunk instanceof Uint8Array ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      : Buffer.from(String(chunk)));
  return [b, 'buffer'];
}

// What a caller of write() or end() hears once the stream is destroyed. A DESTROYED STREAM DOES NOTHING MORE, as on node:
// no later chunk, no _final or _flush, no 'finish', no second 'error'; only those callbacks.
const afterDestroy = (what) => Object.assign(new Error(`Cannot call ${what} after a stream was destroyed`), { code: 'ERR_STREAM_DESTROYED' });

class Readable extends EventEmitter {
  constructor(opts = {}) {
    super();
    this._reading = false;
    this._ended = false;
    this.destroyed = false;
    this.readableEnded = false;
    // Paused-mode buffer. Node holds pushed chunks until a consumer arrives;
    // see _emitData/_maybeEnd below for why this shim needs it too.
    this._buf = [];
    this._endEmitted = false;
    this._flushing = false;
    // FLOWING MODE (added with the node:http CLIENT, 2026-08-22). resume() used
    // to be a no-op `return this`, which is a LIE with real consequences:
    // `res.resume()` is the standard way to drain a response body you don't
    // want (the AWS SDK, and anything that just needs the socket released, do
    // exactly that), and under the old no-op the stream neither drained nor
    // ever emitted 'end' — the caller hung forever with nothing thrown. Node's
    // contract: resume() switches to flowing mode, chunks with no 'data'
    // listener are DISCARDED (not buffered), and 'end' fires regardless.
    // Characterized against host node in test/shim/node-shim-stream.test.cjs.
    this._flowing = false;
    this.readable = true; // Task 4b: child_process wraps a real child stdout/stderr in this
    if (typeof opts.read === 'function') this._read = opts.read;
  }
  _read() {}
  // destroy() (Task 4 wall): the bundle's execa-style stream cleanup does
  // `stream.destroy()` on child/consumed streams (get-stream's `Q2n`), and
  // stream/promises finished() waits on 'close' which destroy() emits. Node's
  // destroy marks the stream destroyed, emits 'error' (only if given) then
  // 'close', and is idempotent. DIVERGENCE: this does not abort an in-flight
  // read/underlying resource (there is none for a plain node-shim Readable) —
  // it is the observable destroyed/'close' contract, characterized in
  // test/shim/node-shim-stream.test.cjs.
  destroy(err) {
    if (this.destroyed) return this;
    this.destroyed = true;
    const fire = () => queueMicrotask(() => { if (err) this.emit('error', err); this.emit('close'); });
    // Node's autoDestroy fires 'close' AFTER 'end'. Callers relied on plain FIFO
    // microtask order for that (child_process's mkEndedReadable: "push(null)
    // schedules 'end'; destroy() schedules 'close', queued after it"). Now that
    // 'end' can be WITHHELD until a consumer attaches (_maybeEnd), that FIFO no
    // longer holds on its own — so hold 'close' behind the pending 'end' rather
    // than let a late consumer observe close-then-end.
    if (this._ended && !this._endEmitted) {
      this._closeAfterEnd = fire;
      // ...but do not strand it. Two shapes exist and they want opposite things:
      // a consumer may attach AFTER destroy() (child_process's mkEndedReadable —
      // wants end-then-close), or a 'close'-only listener may already be attached
      // and no 'end' is ever coming (nobody reads the stream). Releasing on a
      // later macrotask serves both: by then a real consumer has attached and
      // 'end' has gone first, or none has and 'close' fires on its own.
      setTimeout(() => {
        if (this._closeAfterEnd && this.listenerCount('data') === 0 && this.listenerCount('end') === 0) {
          const f = this._closeAfterEnd; this._closeAfterEnd = null; f();
        }
      }, 0);
      return this;
    }
    fire();
    return this;
  }
  pause() { this._flowing = false; return this; }
  resume() {
    this._flowing = true;
    if (this._buf.length) this._flushBuffered();   // drains, to listeners or to nowhere
    else this._maybeEnd();
    return this;
  }
  // setEncoding (Task: interactive TUI wall): the bundle's hook runner and other
  // subprocess readers construct a stream reader that does
  // `stream.setEncoding("utf-8"); stream.on("data", …)` — without this method
  // `child.stdout.setEncoding` is undefined and `new <reader>(stdout)` throws
  // "not a function" (the tjs-only SessionStart:startup hook failure). Node's
  // contract: after setEncoding, all reads yield strings decoded with a
  // StringDecoder (multibyte-safe across chunk boundaries); the remainder is
  // flushed on 'end'. Locked by test/shim/node-shim-stream.test.cjs.
  setEncoding(enc) {
    const { StringDecoder } = require('string_decoder');
    this._decoder = new StringDecoder(enc);
    this.readableEncoding = enc;
    return this;
  }
  // PAUSED-MODE BUFFERING (fixed 2026-08-06, open bug #1's true root cause).
  // This used to emit 'data' on a microtask unconditionally and 'end' right
  // after — with NO buffer. Anything pushed before a consumer attached was
  // therefore DROPPED, and 'end' fired into the void and never fired again, so
  // a late consumer saw an empty stream that never finished. Node instead
  // buffers until a consumer arrives, then delivers the backlog and only then
  // 'end'.
  //
  // How it surfaced: the emulated-keychain child pushed its payload and EOF in
  // its constructor, and the bundle reads that credential through execa, whose
  // get-stream collector attaches on a LATER tick. It collected nothing and its
  // promise never settled, so `quaude -p` exited 0 with EMPTY stdout AND stderr
  // on every headless box. Nothing threw; the loop just drained. Any late
  // reader of any stream hit this — the keychain was only the first victim.
  _emitData(chunk) {
    if (this.listenerCount('data') > 0) { queueMicrotask(() => this.emit('data', chunk)); return; }
    if (this._flowing) return;    // flowing with no consumer: node discards, so do we
    this._buf.push(chunk);        // not flowing and no consumer yet: hold it, do not drop it
  }
  _flushBuffered() {
    if (!this._buf.length || this._flushing) return;
    const items = this._buf;
    this._buf = [];
    this._flushing = true;
    queueMicrotask(() => {
      for (const c of items) this.emit('data', c);
      this._flushing = false;
      this._maybeEnd();           // 'end' only AFTER the backlog is delivered
    });
  }
  // 'end' is withheld until (a) EOF was pushed, (b) the backlog is drained, and
  // (c) somebody is actually listening OR the stream was explicitly resume()d.
  // (c) is what makes a late attach work: emitting to nobody would burn the one
  // 'end' this stream ever sends — except after resume(), where node emits 'end'
  // whether or not anyone reads the data.
  _maybeEnd() {
    if (!this._ended || this._endEmitted || this._flushing || this._buf.length) return;
    if (!this._flowing && this.listenerCount('end') === 0 && this.listenerCount('data') === 0) return;
    this._endEmitted = true;
    queueMicrotask(() => {
      this.emit('end');
      // A destroy() that arrived while 'end' was still withheld parked its
      // 'close' here, preserving node's end-then-close order.
      if (this._closeAfterEnd) { const f = this._closeAfterEnd; this._closeAfterEnd = null; f(); }
    });
  }
  _afterListener(name) {
    if (name === 'data') {
      if (!this._reading) { this._reading = true; queueMicrotask(() => this._read()); }
      this._flushBuffered();
    }
    if (name === 'data' || name === 'end') this._maybeEnd();
    // A destroy() parked its 'close' behind a still-withheld 'end'. If the only
    // thing anyone ever attaches is a 'close' listener, no 'end' is coming (node
    // does not emit 'end' to a stream nobody reads) — release 'close' rather
    // than strand it. A later data/end listener still gets end-then-close order.
    if (name === 'close' && this._closeAfterEnd
        && this.listenerCount('data') === 0 && this.listenerCount('end') === 0) {
      const f = this._closeAfterEnd; this._closeAfterEnd = null; f();
    }
  }
  push(chunk, encoding) {
    if (chunk === null) {
      if (this._decoder) { const rem = this._decoder.end(); if (rem) this._emitData(rem); }
      this._ended = true;
      this.readableEnded = true;
      this.readable = false;
      this._maybeEnd();
      return false;
    }
    // Node's push accepts Buffer/Uint8Array/string. A raw Uint8Array (e.g.
    // fs.createReadStream pushing tjs.readFile bytes) must be treated as BYTES,
    // not String()'d into "104,101,..." — wrap it as a zero-copy Buffer view.
    // a string in the encoding push() names (node: readable.push(chunk, encoding)), else UTF-8
    const b = Buffer.isBuffer(chunk) ? chunk
      : (chunk instanceof Uint8Array ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : Buffer.from(String(chunk), typeof chunk === 'string' && typeof encoding === 'string' ? encoding : 'utf8'));
    const out = this._decoder ? this._decoder.write(b) : b;
    if (out === '') return true; // decoder buffered a partial multibyte sequence
    this._emitData(out);
    return true;
  }
  pipe(dest) {
    this.on('data', (d) => dest.write(d));
    this.on('end', () => dest.end && dest.end());
    return dest;
  }
  on(name, fn) { super.on(name, fn); this._afterListener(name); return this; }
  // once() does NOT route through on() in this shim's EventEmitter, so a late
  // `once('end')`/`once('data')` must trigger the same flush/end bookkeeping.
  once(name, fn) { super.once(name, fn); this._afterListener(name); return this; }
  // Async iteration (`for await (const chunk of readable)`) — the SSE reader
  // consumes the response body this way, and stream/consumers' collect() does
  // too, both while the producing side (Readable.from / a fetch pump) is ALSO
  // suspended in its own `for await`. That concurrency is exactly the shape that
  // trips a tjs/QuickJS codegen bug:
  //
  // DIVERGENCE (tjs bug workaround, NOT a semantic divergence): when an
  // `async function*` (async generator) is suspended at an `await`/`yield` while
  // a SECOND async context (another `for await`, another async generator) is
  // concurrently live, this tjs build corrupts the generator's closed-over local
  // variable slots — a captured `const queue = []` reads back as an unrelated
  // function object, so `queue.push` throws "not a function". Reproduced minimally
  // (two concurrent async iterators over shim Readables) and confirmed absent on
  // host node. The fix is to implement asyncIterator as a MANUAL async iterator
  // OBJECT (plain next()->Promise), never as an `async function*` — a manual
  // iterator holds its state in a normal closure/function scope that tjs compiles
  // correctly, so the observable behavior is identical to node's async iteration
  // (characterized by test/shim/node-shim-stream.test.cjs: async-iteration + consumers
  // rows) with no reliance on the buggy async-generator path. If a future tjs
  // rebuild fixes the codegen this can revert to the `async function*` form.
  [Symbol.asyncIterator]() {
    const self = this;
    const queue = [];
    let resolveNext = null;
    let done = false;
    let errored = null;
    self.on('data', (d) => { queue.push(d); if (resolveNext) { const r = resolveNext; resolveNext = null; r(); } });
    self.on('end', () => { done = true; if (resolveNext) { const r = resolveNext; resolveNext = null; r(); } });
    self.on('error', (e) => { errored = e; if (resolveNext) { const r = resolveNext; resolveNext = null; r(); } });
    const settle = (resolve, reject) => {
      if (queue.length) { resolve({ value: queue.shift(), done: false }); return true; }
      if (errored) { reject(errored); return true; }
      if (done) { resolve({ value: undefined, done: true }); return true; }
      return false;
    };
    return {
      [Symbol.asyncIterator]() { return this; },
      next() {
        return new Promise((resolve, reject) => {
          if (settle(resolve, reject)) return;
          resolveNext = () => { settle(resolve, reject); };
        });
      },
      return(value) { done = true; return Promise.resolve({ value, done: true }); },
    };
  }
}
Readable.from = function from(iterable) {
  const r = new Readable({ read() {} });
  (async () => { try { for await (const c of iterable) r.push(c); r.push(null); } catch (e) { r.emit('error', e); } })();
  return r;
};

// _final AND _destroy ARE HONOURED, as node's Writable does (test/shim/node-shim-writable-final.test.cjs). The 2.1.330
// bundle's axios adapter sends every redirect-following request through `class Dt extends Writable` whose only
// call to the real ClientRequest's end() is in _final, and whose abort is in _destroy. Without them every such
// request (bootstrap, settings, fast-mode status, /login's follow-ups) sat unsent until axios's timeout fired.
//
// ONE WRITE AT A TIME, as node's: a chunk written while _write still owes the last one's callback waits its turn, end()
// waits for them all before _final and 'finish', and write() answers false past the high-water mark with 'drain' after.
// _write was called at once whatever was pending, and 'finish' did not wait: npm ws's Receiver is a Writable whose
// _write answers late (it inflates, or yields between messages), so its frames would have been read out of order.
// _writableState is node's object by its name, because ws reads it: length, needDrain, finished, errorEmitted.
//
// destroy() STOPS IT: what waits is not written and its callbacks fail (once the write under way answers), and neither
// _final nor 'finish' follows. The redirect-follower above sends its request from _final, so an upload its caller had
// aborted would still have gone out.
// (test/shim/node-shim-writable-final.test.cjs, test/shim/node-shim-ws-client.test.cjs)
class Writable extends EventEmitter {
  constructor(opts = {}) {
    super(); this._ended = false; this.destroyed = false; this.writableEnded = false;
    if (typeof opts.write === 'function') this._write = opts.write;
    if (typeof opts.final === 'function') this._final = opts.final;
    if (typeof opts.destroy === 'function') this._destroy = opts.destroy;
    // node: a string chunk is turned into bytes in its encoding (the write's, else defaultEncoding), unless
    // decodeStrings is false, when _write gets the string and that encoding
    writableOpts(this, opts);
    this._writableState = { length: 0, highWaterMark: Number.isInteger(opts && opts.highWaterMark) && opts.highWaterMark >= 0 ? opts.highWaterMark : 65536,
      needDrain: false, ending: false, ended: false, finished: false, errored: null, errorEmitted: false,
      writing: false, waiting: [], whenIdle: null, endCb: null };
  }
  get writableLength() { return this._writableState.length; }
  get writableHighWaterMark() { return this._writableState.highWaterMark; }
  get writableNeedDrain() { return this._writableState.needDrain && !this.destroyed; }
  get writableFinished() { return this._writableState.finished; }
  _write(chunk, enc, cb) { cb(); }
  // Node: destroy(err) runs _destroy(err, cb); cb's error (if any) is emitted, then 'close'.
  destroy(err) {
    if (this.destroyed) return this;
    this.destroyed = true;
    const ws = this._writableState;
    if (err) ws.errored = err;
    if (ws.waiting.length || ws.endCb) queueMicrotask(() => this._dropWaiting());
    const done = (e) => queueMicrotask(() => { if (e) { this._writableState.errorEmitted = true; this.emit('error', e); } this.emit('close'); });
    if (typeof this._destroy === 'function') {
      let called = false;
      try { this._destroy(err ?? null, (e) => { if (!called) { called = true; done(e); } }); } catch (e) { if (!called) { called = true; done(e); } }
    } else done(err);
    return this;
  }
  // Everyone still waiting on a destroyed or failed stream hears why; with a write under way, once that has answered.
  _dropWaiting() {
    const ws = this._writableState;
    if (ws.writing) return;
    for (const w of ws.waiting.splice(0)) { ws.length -= w.b.length; if (w.cb) w.cb(ws.errored || afterDestroy('write')); }
    ws.whenIdle = null;
    if (ws.endCb) { const f = ws.endCb; ws.endCb = null; f(ws.errored || afterDestroy('end')); }
  }
  write(chunk, enc, cb) {
    if (typeof enc === 'function') { cb = enc; enc = undefined; }
    const [b, e] = writtenChunk(this, chunk, enc);
    const ws = this._writableState;
    if (this.destroyed) { if (cb) queueMicrotask(() => cb(afterDestroy('write'))); return false; }
    if (ws.errored) { if (cb) queueMicrotask(() => cb(ws.errored)); return false; }   // a failed stream writes no more
    ws.length += b.length;
    const room = ws.length < ws.highWaterMark;
    if (!room) ws.needDrain = true;
    ws.waiting.push({ b, e, cb });
    this._writeNext();
    return room;
  }
  _writeNext() {
    this._writeWaiting();
    const ws = this._writableState;
    if (!ws.writing && !ws.waiting.length && !ws.errored && !this.destroyed && ws.whenIdle) { const f = ws.whenIdle; ws.whenIdle = null; f(); }
  }
  _writeWaiting() {
    const ws = this._writableState;
    while (!ws.writing && ws.waiting.length && !ws.errored && !this.destroyed) {
      const { b, e, cb } = ws.waiting.shift();
      let sync = true;
      let called = false;
      ws.writing = true;
      this._write(b, e, (err) => {
        if (called) return;
        called = true;
        ws.writing = false;
        ws.length -= b.length;
        if (err) {
          if (!ws.errored) ws.errored = err;
          if (!this.destroyed) { ws.errorEmitted = true; this.emit('error', err); }
          if (cb) cb(err);
          // node: what was still waiting, and end()'s callback, hear of it too, and none of it is written
          this._dropWaiting();
          return;
        }
        // node hands over the next chunk before it says this one is written; 'drain' comes before the write's own
        // callback, and never from inside write() itself
        if (!sync) this._writeWaiting();
        const drain = () => { if (ws.needDrain && ws.length === 0 && !ws.ending && !this.destroyed) { ws.needDrain = false; this.emit('drain'); } };
        if (sync) queueMicrotask(drain); else drain();
        if (cb) cb(err);
        if (this.destroyed) this._dropWaiting();
        else if (!sync) this._writeNext();
      });
      sync = false;
    }
  }
  end(chunk, enc, cb) {
    // Normalize function-first: .end(cb) / .end(chunk, cb) / .end(chunk, enc, cb).
    // Must test for a callback BEFORE the chunk!=null write, else .end(cb)
    // coerces the callback to a string and writes it as data (host node: no write).
    if (typeof chunk === 'function') { cb = chunk; chunk = enc = undefined; }
    else if (typeof enc === 'function') { cb = enc; enc = undefined; }
    // Idempotence (host node v26, probed): 'finish' fires AT MOST ONCE. A second
    // end() with no chunk/cb is a silent no-op (no 'error' event, no throw); with
    // a cb, the cb gets ERR_STREAM_ALREADY_FINISHED. Without this guard, a
    // pipe()'d Writable whose source-'end' auto-end raced an explicit caller
    // end() re-emitted 'finish' — the load-sensitive double-print flake in
    // test/shim/node-shim-child-process.test.cjs (pipe row: child 'exit' can resolve
    // before stdout 'end' under load, so BOTH end() paths run).
    if (this._ended) {
      if (typeof cb === 'function') {
        queueMicrotask(() => cb(Object.assign(
          new Error('end() called after stream was finished'),
          { code: 'ERR_STREAM_ALREADY_FINISHED' })));
      }
      return this;
    }
    const ws = this._writableState;
    if (this.destroyed) {
      // node: a chunk given here is refused like any other write and the callback hears that; without one the first
      // end() of a destroyed stream only marks it ended, and its callback is never called
      this._ended = ws.ending = ws.ended = this.writableEnded = true;
      if (cb && chunk != null) queueMicrotask(() => cb(afterDestroy('write')));
      return this;
    }
    if (chunk != null) this.write(chunk, enc);
    this._ended = ws.ending = ws.ended = true;
    this.writableEnded = true;
    // Host node order: _final (synchronously when every write has run, else once the last one has), then the
    // end-callback, then 'finish'. A _final error is emitted as 'error' and 'finish' never fires.
    ws.endCb = cb || null;
    const answer = (err) => { const f = ws.endCb; ws.endCb = null; if (f) f(err); };
    const finish = (err) => queueMicrotask(() => {
      if (this.destroyed) return;   // destroy() has answered the callback
      if (err) { ws.errored = err; ws.errorEmitted = true; this.emit('error', err); answer(err); return; }
      ws.finished = true;
      answer();
      this.emit('finish');
    });
    ws.whenIdle = () => this._runFinal(finish);
    if (ws.errored || this.destroyed) queueMicrotask(() => this._dropWaiting()); else this._writeNext();
    return this;
  }
  _runFinal(finish) {
    if (typeof this._final === 'function') {
      let called = false;
      try { this._final((err) => { if (!called) { called = true; finish(err); } }); } catch (e) { if (!called) { called = true; finish(e); } }
    } else finish();
  }
}

class PassThrough extends Readable {
  constructor(opts = {}) { super(opts); this._ended = false; }
  write(chunk) { this.push(chunk); return true; }
  end(chunk, enc, cb) {
    // Same function-first normalization as Writable.end — .end(cb) must NOT
    // write the callback as data, and the callback MUST be invoked.
    if (typeof chunk === 'function') { cb = chunk; chunk = enc = undefined; }
    else if (typeof enc === 'function') { cb = enc; enc = undefined; }
    if (chunk != null) this.push(chunk);
    this.push(null); // schedules 'end' (readable side)
    this._ended = true;
    // Host-node observable order for a consumed PassThrough is 'end', then the
    // end-callback, then 'finish' (writable side). queueMicrotask is FIFO, so
    // enqueue in that order AFTER push(null)'s 'end' task.
    if (cb) queueMicrotask(cb);
    queueMicrotask(() => this.emit('finish'));
    return this;
  }
}

// Transform (Task 4 wall): the -p bundle subclasses stream.Transform for text
// pipelines (`class X extends require('stream').Transform`). A real Transform is
// a duplex: writes are fed through _transform(chunk, enc, cb) whose pushed
// output surfaces on the readable side; end() runs _flush(cb) then closes the
// readable side. Modeled over Readable (push/'data'/'end') + a writable face,
// mirroring PassThrough's ordering discipline. Characterized by
// test/shim/node-shim-stream.test.cjs (Transform row). Behavioral subset (no
// object-mode/highWaterMark backpressure); extend test-first if a later path
// needs it.
class Transform extends Readable {
  constructor(opts = {}) {
    super(opts);
    if (typeof opts.transform === 'function') this._transform = opts.transform;
    if (typeof opts.flush === 'function') this._flush = opts.flush;
    writableOpts(this, opts);
  }
  _transform(chunk, enc, cb) { cb(null, chunk); } // default: identity passthrough
  _flush(cb) { cb(); }
  write(chunk, enc, cb) {
    if (typeof enc === 'function') { cb = enc; enc = undefined; }
    if (this.destroyed) { if (cb) queueMicrotask(() => cb(afterDestroy('write'))); return false; }
    const [b, e] = writtenChunk(this, chunk, enc);
    this._transform(b, e, (err, out) => {
      if (err) { if (!this.destroyed) this.emit('error', err); if (cb) cb(err); return; }
      if (out != null && !this.destroyed) this.push(out);
      if (cb) cb();
    });
    return true;
  }
  end(chunk, enc, cb) {
    if (typeof chunk === 'function') { cb = chunk; chunk = enc = undefined; }
    else if (typeof enc === 'function') { cb = enc; enc = undefined; }
    if (this.destroyed) { if (cb && chunk != null) queueMicrotask(() => cb(afterDestroy('write'))); return this; }
    const lost = (err) => { if (this.destroyed && cb) cb(err || afterDestroy('end')); return this.destroyed; };
    const finish = (failed) => {
      if (lost(failed)) return;
      this._flush((err, out) => {
        if (lost(err)) return;
        if (err) { this.emit('error', err); if (cb) cb(err); return; }
        if (out != null) this.push(out);
        this.push(null);                       // schedules 'end' (readable side)
        queueMicrotask(() => { if (!lost() && cb) cb(); });
        queueMicrotask(() => { if (!this.destroyed) this.emit('finish'); });
      });
    };
    if (chunk != null) this.write(chunk, enc, finish);
    else finish();
    return this;
  }
}

// Duplex (Task 5 wall): a real readable+writable stream where the two sides
// are INDEPENDENT — unlike Transform, writing does not auto-flow to the
// readable side; a subclass wires that itself via _write's push() call, or
// leaves the sides unrelated. Modeled after the AWS SDK's ChecksumStream
// (`class X extends require('stream').Duplex { _read(){} _write(c,e,cb){
// this.checksum.update(c); this.push(c); cb(); } async _final(cb){ ...;
// this.push(null); cb(); } }`, found in the extracted bundle: `source.pipe
// (this)` feeds _write, and pipe()'s upstream 'end' calls dest.end() with no
// args, which must run _final BEFORE 'finish' — exactly Node's real Writable
// contract (`_final` runs once, right before 'finish', letting async cleanup
// — here, checksum verification — run before completion is observable).
// Modeled over Readable (push/'data'/'end', inherited) + a writable face
// mirroring Writable.write/end above, with the same _final contract Writable
// now has too (test/shim/node-shim-writable-final.test.cjs). Behavioral subset, same
// caveats as Transform (no object-mode/highWaterMark backpressure);
// characterized by test/shim/node-shim-stream-duplex.test.cjs.
const DUPLEX = Symbol.for('clode.stream.duplex');
class Duplex extends Readable {
  constructor(opts = {}) {
    super(opts);
    this[DUPLEX] = true;
    this.writable = true;
    this.writableEnded = false;
    // _ending flips true the instant end() is CALLED (Node's real
    // .writable/rejection semantics start at the end() call, not at the
    // later 'finish' — see the write()-after-end() guard below), distinct
    // from writableEnded (set once _final's callback actually completes).
    this._ending = false;
    if (typeof opts.write === 'function') this._write = opts.write;
    if (typeof opts.final === 'function') this._final = opts.final;
    writableOpts(this, opts);
  }
  _write(chunk, enc, cb) { cb(); }
  _final(cb) { cb(); }
  write(chunk, enc, cb) {
    if (typeof enc === 'function') { cb = enc; enc = undefined; }
    // Reject a write that arrives after end() was called — Node throws
    // ERR_STREAM_WRITE_AFTER_END here (as an emitted 'error', matching
    // Writable's async-error convention) rather than silently accepting the
    // chunk. Without this, a stray post-end write (e.g. a racing pipe()
    // source) would silently fold into whatever _write does (for the
    // AWS-SDK ChecksumStream shape this was modeled on: silently INTO the
    // checksum) where host Node would reject it outright.
    if (this._ending || this.writableEnded) {
      const err = Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' });
      if (cb) queueMicrotask(() => cb(err));
      else queueMicrotask(() => this.emit('error', err));
      return false;
    }
    if (this.destroyed) { if (cb) queueMicrotask(() => cb(afterDestroy('write'))); return false; }
    const [b, e] = writtenChunk(this, chunk, enc);
    this._write(b, e, (err) => {
      if (err) { if (!this.destroyed) this.emit('error', err); if (cb) cb(err); return; }
      if (cb) cb();
    });
    return true;
  }
  end(chunk, enc, cb) {
    if (typeof chunk === 'function') { cb = chunk; chunk = enc = undefined; }
    else if (typeof enc === 'function') { cb = enc; enc = undefined; }
    if (this.writableEnded || this._ending) {
      if (typeof cb === 'function') {
        queueMicrotask(() => cb(Object.assign(
          new Error('end() called after stream was finished'),
          { code: 'ERR_STREAM_ALREADY_FINISHED' })));
      }
      return this;
    }
    this._ending = true;
    this.writable = false;
    if (this.destroyed) { if (cb && chunk != null) queueMicrotask(() => cb(afterDestroy('write'))); return this; }
    const lost = (err) => { if (this.destroyed && cb) cb(err || afterDestroy('end')); return this.destroyed; };
    const finish = () => {
      if (lost()) return;
      this._final((err) => {
        if (lost(err)) return;
        if (err) { this.emit('error', err); if (cb) cb(err); return; }
        this.writableEnded = true;
        queueMicrotask(() => { if (!lost() && cb) cb(); });
        queueMicrotask(() => { if (!this.destroyed) this.emit('finish'); });
      });
    };
    // The end-supplied chunk (if any) is written via _write DIRECTLY, not
    // through the public write() above — that method now rejects anything
    // arriving once _ending is true (by design: a SEPARATE, later write()
    // call after end() must be rejected), but this one chunk is part of
    // end() itself, not a new caller-initiated write.
    if (chunk != null) {
      const [b, e] = writtenChunk(this, chunk, enc);
      this._write(b, e, (err) => {
        if (lost(err)) return;
        if (err) { this.emit('error', err); if (cb) cb(err); return; }
        finish();
      });
    } else finish();
    return this;
  }
}

function pipeline(...args) {
  const done = typeof args[args.length - 1] === 'function' ? args.pop() : null;
  // node takes the streams either spread or as ONE array (`pipeline([src, ...transforms], cb)`). The
  // bundle's axios uses the array form to chain a response through its decoder (`vr([e,...a],()=>{})`),
  // and this used to read the array itself as the stream, so `last.on` threw "not a function".
  if (args.length === 1 && Array.isArray(args[0])) args = args[0];
  // node calls the callback once; 'finish' and 'end' can both fire on a duplex.
  let called = false;
  const cb = (e) => { if (called || !done) return; called = true; done(e); };
  let cur = args[0];
  for (let i = 1; i < args.length; i++) cur = cur.pipe(args[i]);
  const last = args[args.length - 1];
  last.on('finish', () => cb(null));
  last.on('end', () => cb(null));
  last.on('error', (e) => cb(e));
  return last;
}

// stream.finished(stream, [opts], cb): top-level callback form (the SDK/deps use
// both this and the promises form). Fires cb(null) once the stream reaches a
// terminal state ('end'/'finish'/'close') and cb(err) on 'error'; fires at most
// once and returns a cleanup function that detaches the listeners, as Node does.
function finished(stream, optsOrCb, maybeCb) {
  const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
  let done = false;
  const onEnd = () => settle(null);
  const onErr = (e) => settle(e || new Error('stream error'));
  function settle(err) {
    if (done) return; done = true;
    cleanup();
    if (typeof cb === 'function') cb(err);
  }
  function cleanup() {
    stream.removeListener?.('end', onEnd);
    stream.removeListener?.('finish', onEnd);
    stream.removeListener?.('close', onEnd);
    stream.removeListener?.('error', onErr);
  }
  stream.on('end', onEnd);
  stream.on('finish', onEnd);
  stream.on('close', onEnd);
  stream.on('error', onErr);
  return cleanup;
}

// stream/consumers (Task 4 wall): consume a stream (a node-shim Readable, an
// async-iterable, or a WHATWG ReadableStream via getReader) fully into a value.
// The -p bundle captures require('stream/consumers'). Real, characterized by
// test/shim/node-shim-stream.test.cjs (consumers row).
function toBuf(c) { return Buffer.isBuffer(c) ? c : Buffer.from(c); }
async function collect(stream) {
  const chunks = [];
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; if (value != null) chunks.push(toBuf(value)); }
  } else {
    for await (const c of stream) chunks.push(toBuf(c));
  }
  return Buffer.concat(chunks);
}
const consumers = {
  buffer: (s) => collect(s),
  arrayBuffer: async (s) => { const b = await collect(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); },
  bytes: async (s) => new Uint8Array(await collect(s)),
  text: async (s) => (await collect(s)).toString('utf8'),
  json: async (s) => JSON.parse((await collect(s)).toString('utf8')),
  blob: async (s) => { const b = await collect(s); if (typeof Blob === 'undefined') throw new Error('node-shim: stream/consumers.blob needs a global Blob (absent in this tjs)'); return new Blob([b]); },
};

// stream/promises (Task 4 wall): promise forms of pipeline/finished.
const promises = {
  pipeline: (...args) => new Promise((res, rej) => { pipeline(...args, (e) => (e ? rej(e) : res())); }),
  finished: (stream) => new Promise((res, rej) => {
    stream.on('end', res); stream.on('finish', res); stream.on('close', res);
    stream.on('error', rej);
  }),
};

// node:stream's module export IS the legacy Stream constructor (a function,
// subclass of EventEmitter), with the concrete stream classes hung off it as
// properties. Legacy-stream code subclasses the module itself
// (`util.inherits(X, require('stream'))`, e.g. ws's createWebSocketStream); a
// plain-object export has no .prototype and crashes that at load with
// `TypeError: not an object` (Object.setPrototypeOf(X.prototype, undefined))
// — thrown async and swallowed by the node-shim unhandledRejection handler,
// so the headless `remote-control` subcommand silently no-op'd instead of
// reaching the loud WS_MISSING exit. Match Node: export the constructor, with
// every previously-exported name still reachable as a property of it.
//
// DIVERGENCE (deliberately not fixed here): in real Node, Readable/Writable
// (and transitively PassThrough/Transform) extend this legacy Stream class,
// so `new Readable() instanceof require('stream')` is true. This shim's
// Readable/Writable extend EventEmitter directly (unchanged, per Task 5's
// "don't touch existing class bodies unless proven necessary" — the headless
// ws-load crash never required it), so that instanceof check is false here.
// util.inherits(X, require('stream')) — the actual crashing pattern — only
// needs Stream to be a function with a .prototype, which holds regardless.
class Stream extends EventEmitter {}
// ES5 subclasses call these (`Writable.call(this, opts)`), as node lets them: internal/callable.cjs
Readable = callable(Readable); Writable = callable(Writable); PassThrough = callable(PassThrough);
Transform = callable(Transform); Duplex = callable(Duplex); Stream = callable(Stream);
// A net.Socket is a Duplex to node, so `socket instanceof Duplex` (Readable, Writable) is true and a caller handed
// either tells streams from the rest by it. Here it is a class of its own (modules/net.cjs), so these three answer for
// it; a subclass asked about a socket answers for itself.
const SOCKET = Symbol.for('clode.net.socket');
for (const C of [Readable, Writable, Duplex]) {
  Object.defineProperty(C, Symbol.hasInstance, { value(x) {
    return Function.prototype[Symbol.hasInstance].call(this, x)
      || (this === C && x !== null && typeof x === 'object' && x[SOCKET] === true)
      || (C === Writable && this === Writable && x !== null && typeof x === 'object' && x[DUPLEX] === true);
  } });
}
Stream.Readable = Readable;
Stream.Writable = Writable;
Stream.PassThrough = PassThrough;
Stream.Transform = Transform;
Stream.Duplex = Duplex;
Stream.pipeline = pipeline;
Stream.finished = finished;
Stream.consumers = consumers;
Stream.promises = promises;
Stream.Stream = Stream;
Stream.default = Stream;
module.exports = Stream;
