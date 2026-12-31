'use strict';
// stream characterization: the shim's Readable/Writable/PassThrough must produce
// the same observable data/end/finish behavior as host node for the same fixture.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLoader, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');

function prog(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-stream-'));
  const f = path.join(dir, 'p.cjs');
  fs.writeFileSync(f, body);
  return f;
}

const BODY = `
  const { Readable, Writable, PassThrough } = require('node:stream');
  const seen = [];
  const r = new Readable({ read() {} });
  const w = new Writable({ write(chunk, enc, cb) { seen.push(chunk.toString()); cb(); } });
  w.on('finish', () => console.log(JSON.stringify({ seen, joined: seen.join('') })));
  const pt = new PassThrough();
  r.pipe(pt).pipe(w);
  r.push('PO'); r.push('NG'); r.push(null);
`;

test('stream: Readable->PassThrough->Writable matches node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(BODY);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.strictEqual(node.joined, 'PONG');
});

test('stream: setEncoding makes data events strings, multibyte-safe across chunks (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  // The bundle's hook/subprocess reader does `stream.setEncoding("utf-8");
  // stream.on("data", …)` — without setEncoding this threw "not a function"
  // (the tjs-only SessionStart:startup hook failure). Assert: data events are
  // strings, and a UTF-8 sequence split across two pushes decodes to one char.
  const f = prog(`
    const { Readable } = require('node:stream');
    const euro = Buffer.from('€', 'utf8'); // 3 bytes: e2 82 ac
    const out = { types: [], data: [] };
    const r = new Readable({ read() {} });
    r.setEncoding('utf8');
    r.on('data', (d) => { out.types.push(typeof d); out.data.push(d); });
    r.on('end', () => console.log(JSON.stringify(out)));
    r.push(Buffer.from('hi '));
    r.push(euro.subarray(0, 2)); // partial multibyte — should NOT emit yet
    r.push(euro.subarray(2));    // completes the €
    r.push(null);
  `);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(got, node);
  assert.ok(got.types.every((x) => x === 'string'), 'all data events are strings');
  assert.strictEqual(got.data.join(''), 'hi €');
});

test('stream: .end(callback) with NO chunk runs cb, writes no data — Writable & PassThrough match node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { Writable, PassThrough } = require('node:stream');
    const out = {};
    // Writable: .end(cb) must invoke cb and write NOTHING (regression: the cb
    // must not be coerced to a string and written as a data chunk).
    const wSeen = [];
    const wOrder = [];
    const w = new Writable({ write(c, e, cb) { wSeen.push(c.toString()); cb(); } });
    w.on('finish', () => wOrder.push('finish'));
    w.end(() => {
      wOrder.push('endcb');
      out.wSeen = wSeen;
      // PassThrough: .end(cb) must invoke cb, write no stray data, and emit
      // BOTH 'finish' (writable side) and 'end' (readable side).
      const ptSeen = [];
      const ptOrder = [];
      const pt = new PassThrough();
      pt.on('data', (d) => ptSeen.push(d.toString()));
      pt.on('finish', () => ptOrder.push('finish'));
      pt.on('end', () => ptOrder.push('end'));
      pt.write('X');
      pt.end(() => ptOrder.push('endcb'));
      // Both streams' event tallies drain within a couple of microtask turns.
      queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => {
        out.wOrder = wOrder;
        out.ptSeen = ptSeen;
        out.ptOrder = ptOrder;
        console.log(JSON.stringify(out));
      })));
    });`);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  // Pin the host-node oracle: no stray data, cb ran, finish present.
  assert.deepStrictEqual(node.wSeen, []);
  assert.deepStrictEqual(node.ptSeen, ['X']);
  assert.ok(node.wOrder.includes('endcb') && node.wOrder.includes('finish'));
  assert.ok(node.ptOrder.includes('finish') && node.ptOrder.includes('end'));
});

test('stream: bare PassThrough write+end emits finish AND end in host-node order', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { PassThrough } = require('node:stream');
    const order = [];
    const seen = [];
    const pt = new PassThrough();
    pt.on('data', (d) => seen.push(d.toString()));
    pt.on('finish', () => order.push('finish'));
    pt.on('end', () => order.push('end'));
    pt.write('X');
    pt.end();
    // Drain a few microtask turns so both 'end' and 'finish' have fired
    // (the shim's process.on('exit') is a separate unimplemented surface).
    let n = 0;
    (function drain() { if (n++ < 8) queueMicrotask(drain); else console.log(JSON.stringify({ order, seen })); })();`);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  // Host node = oracle: BOTH fire, 'end' before 'finish'.
  assert.deepStrictEqual(node.order, ['end', 'finish']);
  assert.deepStrictEqual(node.seen, ['X']);
});

test('stream: async iteration over Readable matches node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { Readable } = require('node:stream');
    (async () => {
      const r = Readable.from(['P', 'O', 'N', 'G']);
      let out = '';
      for await (const c of r) out += c.toString();
      console.log(out);
    })();`);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), 'PONG');
});

// Wall (Task 4, -p round-trip): the bundle's execa-style stream cleanup
// (get-stream's Q2n) calls `stream.destroy()` on consumed streams; a missing
// method threw `TypeError: not a function`. destroy() must mark the stream
// destroyed, emit 'close', be idempotent, and return the stream — matching node.
test('stream: destroy() emits close, sets destroyed, is idempotent (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { Readable, Writable } = require('node:stream');
    const out = {};
    const r = new Readable({ read() {} });
    out.type_destroy = typeof r.destroy;
    out.destroyed_before = r.destroyed;
    out.returns_self = r.destroy() === r;
    out.destroyed_after = r.destroyed;
    r.on('close', () => {
      out.close_fired = true;
      // idempotent: a second destroy must not throw or double-fire synchronously
      r.destroy();
      const w = new Writable({ write(c, e, cb) { cb(); } });
      out.w_destroy = typeof w.destroy;
      w.on('close', () => { out.w_close = true; console.log(JSON.stringify(out)); });
      w.destroy();
    });`);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
});

// Wall (Task 4): the -p bundle does `class X extends require('stream').Transform`
// (SSE/text pipelines). Transform must be a real constructor whose subclass
// _transform/_flush run and whose output ('data' chunks, then 'end') matches
// host node.
test('stream: Transform subclass (_transform + _flush) matches node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { Transform } = require('node:stream');
    class Upper extends Transform {
      _transform(chunk, enc, cb) { cb(null, chunk.toString().toUpperCase()); }
      _flush(cb) { cb(null, '!'); }
    }
    const out = [];
    const up = new Upper();
    up.on('data', (d) => out.push(d.toString()));
    up.on('end', () => console.log(JSON.stringify({ out, joined: out.join('') })));
    up.write('po'); up.write('ng'); up.end();
  `);
  const node = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.strictEqual(node.joined, 'PONG!');
});

// Wall (Task 5, headless `remote-control` crash): the bundle's ws load chain does
// `util.inherits(X, require('stream'))` (e.g. ws's createWebSocketStream). A
// plain-object stream export has no .prototype, so setPrototypeOf throws
// "TypeError: not an object" — thrown async and swallowed by the node-shim
// unhandledRejection handler, silently no-op'ing the headless subcommand instead
// of reaching the honest loud failure. require('stream') must BE the Stream
// constructor (a function), and util.inherits/instanceof against it must behave
// like host node.
test('stream: require("stream") is the Stream constructor — util.inherits(X, stream) works, matches node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const stream = require('node:stream');
    const util = require('node:util');
    const out = {};
    out.type = typeof stream;
    function C() {}
    util.inherits(C, stream); // must NOT throw
    out.inheritsOk = true;
    out.instanceofStream = new C() instanceof stream;
    console.log(JSON.stringify(out));
  `);
  const node = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(got, node);
  assert.strictEqual(got.type, 'function');
  assert.strictEqual(got.inheritsOk, true);
  assert.strictEqual(got.instanceofStream, true);
});

// Every name previously reachable off the plain-object export must still resolve
// off the Stream constructor, and each sub-class must remain a real, subclassable
// constructor (the -p bundle's `class X extends require('stream').Transform`
// pattern, generalized).
test('stream: sub-classes (Readable/Writable/PassThrough/Transform) still resolve off require("stream") and are subclassable', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const stream = require('node:stream');
    const { Readable, Writable, PassThrough, Transform } = require('node:stream');
    const out = {};
    // Node-faithful surface — real host node exports every one of these off
    // require('stream') too (checked below against a live node oracle).
    out.types = {
      Readable: typeof stream.Readable,
      Writable: typeof stream.Writable,
      PassThrough: typeof stream.PassThrough,
      Transform: typeof stream.Transform,
      pipeline: typeof stream.pipeline,
      finished: typeof stream.finished,
      promises: typeof stream.promises,
      Stream: typeof stream.Stream,
    };
    // Destructured names are the SAME functions as the properties (identity),
    // not just same-shaped — a real regression if the reshape ever forked them.
    out.identity = {
      Readable: Readable === stream.Readable,
      Writable: Writable === stream.Writable,
      PassThrough: PassThrough === stream.PassThrough,
      Transform: Transform === stream.Transform,
    };
    class R2 extends Readable {}
    class W2 extends Writable {}
    class P2 extends PassThrough {}
    class T2 extends Transform {}
    out.subclassable = {
      Readable: new R2({ read() {} }) instanceof Readable,
      Writable: new W2({ write(c, e, cb) { cb(); } }) instanceof Writable,
      PassThrough: new P2() instanceof PassThrough,
      Transform: new T2() instanceof Transform,
    };
    console.log(JSON.stringify(out));
  `);
  const node = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(got, node);
  for (const name of ['Readable', 'Writable', 'PassThrough', 'Transform', 'pipeline', 'finished', 'Stream']) {
    assert.strictEqual(got.types[name], 'function', `${name} not a function off require('stream')`);
  }
  assert.strictEqual(got.types.promises, 'object', "promises not the promises namespace off require('stream')");
  assert.ok(Object.values(got.identity).every(Boolean), `destructured names diverged from properties: ${JSON.stringify(got.identity)}`);
  assert.ok(Object.values(got.subclassable).every(Boolean), `a sub-class was not subclassable: ${JSON.stringify(got.subclassable)}`);

  // Shim-only conveniences (real node does NOT put these off require('stream') —
  // 'stream/consumers' is a separate require there): confirmed present here so
  // require('stream').consumers / .default (used internally by the shim's own
  // module resolution) keep working, without holding them to the node oracle.
  const f2 = prog(`
    const stream = require('node:stream');
    console.log(JSON.stringify({ consumers: typeof stream.consumers, default: typeof stream.default }));
  `);
  const r2 = runLoader(f2);
  assert.strictEqual(r2.status, 0, r2.stderr);
  const got2 = JSON.parse(r2.stdout.trim());
  assert.strictEqual(got2.consumers, 'object');
  assert.strictEqual(got2.default, 'function');
});

// Wall (Task 4): the -p bundle captures require('stream/consumers') and
// stream/promises to drain response/body streams. text/json/buffer over a
// node-shim Readable must match host node.
test('stream/consumers + stream/promises consume a Readable like node', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { Readable } = require('stream');
    const consumers = require('stream/consumers');
    const sp = require('stream/promises');
    (async () => {
      const text = await consumers.text(Readable.from(['PO', 'NG']));
      const json = await consumers.json(Readable.from(['{"a":', '1}']));
      const buf = await consumers.buffer(Readable.from(['xy', 'z']));
      const fin = typeof sp.finished === 'function' && typeof sp.pipeline === 'function';
      console.log(JSON.stringify({ text, json, buf: buf.toString(), fin }));
    })();
  `);
  const node = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.strictEqual(node.text, 'PONG');
});

// PAUSED-MODE BUFFERING — the true root cause of open bug #1 (fixed 2026-08-06).
// The shim's Readable had NO buffer: push() emitted 'data' on a microtask
// unconditionally and 'end' immediately after. Chunks pushed before a consumer
// attached were DROPPED, and the single 'end' fired into the void, so a late
// consumer saw an empty stream that never finished. Node buffers instead.
//
// Real-world bite: the emulated-keychain child pushed payload+EOF in its
// constructor; the bundle reads that credential via execa, whose get-stream
// collector attaches on a LATER tick. It collected nothing, its promise never
// settled, and `quaude -p` exited 0 with EMPTY stdout AND stderr on every
// headless box — no throw, no error, just a drained loop.
const LATE_ATTACH = `
  const { Readable } = require('node:stream');
  const r = new Readable({ read() {} });
  r.push(Buffer.from('hello-world'));   // buffered BEFORE any consumer exists
  r.push(null);                          // ...and EOF too
  setTimeout(() => {
    let buf = '';
    let ended = false;
    r.on('data', (d) => { buf += d; });
    r.on('end', () => { ended = true; });
    setTimeout(() => console.log(JSON.stringify({ bytes: buf.length, text: buf, ended })), 60);
  }, 50);
`;

test('stream: a consumer attaching AFTER push+EOF still gets the buffered data and end (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(LATE_ATTACH);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const shim = JSON.parse(r.stdout.trim());
  // Pre-fix the shim reported {bytes:0, ended:false} against node's {bytes:11, ended:true}.
  assert.deepStrictEqual(shim, node);
  assert.strictEqual(node.bytes, 11);
  assert.strictEqual(node.ended, true);
});

// The ordering half: a late consumer must not see 'end' BEFORE the backlog.
const LATE_ORDER = `
  const { Readable } = require('node:stream');
  const r = new Readable({ read() {} });
  r.push(Buffer.from('a')); r.push(Buffer.from('b')); r.push(null);
  const seq = [];
  setTimeout(() => {
    r.on('data', (d) => seq.push('data:' + d));
    r.on('end', () => { seq.push('end'); console.log(JSON.stringify(seq)); });
  }, 40);
`;

test('stream: a late consumer receives every chunk BEFORE end (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(LATE_ORDER);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.deepStrictEqual(node, ['data:a', 'data:b', 'end']);
});

// FLOWING MODE (2026-08-22). `resume()` was a no-op `return this` — which meant
// `res.resume()`, the standard way to drain a body you don't want (and what the
// AWS SDK does), neither drained nor ever emitted 'end': the caller hung with
// nothing thrown. Found while wiring the node:http CLIENT, whose responses ARE
// these Readables. Node's contract, all four parts, differentially:
//   - resume() emits 'end' even with no 'data' listener
//   - chunks pushed while flowing with no 'data' listener are DISCARDED
//   - a 'data' listener attached before resume() still gets everything
//   - pause() then resume() delivers the backlog, in order, before 'end'
const RESUME_DRAIN = `
  const { Readable } = require('node:stream');
  const seq = [];
  // (1) drain-and-end with no data listener at all
  const a = new Readable({ read() {} });
  a.push(Buffer.from('x')); a.push(Buffer.from('y')); a.push(null);
  a.on('end', () => {
    seq.push('a:end');
    // (2) data listener + resume: nothing is lost
    const b = new Readable({ read() {} });
    b.on('data', (d) => seq.push('b:' + d));
    b.on('end', () => {
      seq.push('b:end');
      // (3) pause() then resume() releases the backlog in order, then 'end'
      const c = new Readable({ read() {} });
      c.pause();
      c.push(Buffer.from('1')); c.push(Buffer.from('2')); c.push(null);
      setTimeout(() => {
        c.on('data', (d) => seq.push('c:' + d));
        c.on('end', () => { seq.push('c:end'); console.log(JSON.stringify(seq)); });
        c.resume();
      }, 20);
    });
    b.push(Buffer.from('p')); b.push(null);
    b.resume();
  });
  a.resume();
`;

test('stream: resume() drains and ends like node (it used to do neither)', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(RESUME_DRAIN);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  // Pin node's own answer too, so a future node that changed it would be visible
  // rather than silently redefining what "matches node" means.
  assert.deepStrictEqual(node, ['a:end', 'b:p', 'b:end', 'c:1', 'c:2', 'c:end']);
});

// A string written or pushed is bytes in ITS encoding (the call's, else defaultEncoding), and the writable side is told
// 'buffer' (or, decodeStrings false, the string and its encoding): Transform and Duplex had decoded every string as
// UTF-8 whatever it named, so a gunzip fed end(bytes, 'latin1') failed Z_DATA_ERROR (options census, node 26).
test('stream: a string chunk is decoded in its own encoding on every writable side and in push (matches node)', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = prog(`
    const { Readable, Writable, Duplex, Transform } = require('node:stream');
    const zlib = require('node:zlib');
    const seen = [];
    const hex = (c) => (Buffer.isBuffer(c) ? c.toString('hex') : c);
    const r = new Readable({ read() {} }); r.on('data', (c) => seen.push(['R', hex(c)])); r.push('\\u00e9', 'latin1'); r.push(null);
    const w = new Writable({ decodeStrings: false, write(c, e, cb) { seen.push(['W', typeof c, e]); cb(); } });
    w.write('x', 'latin1'); w.write(Buffer.from('y'));
    const tr = new Transform({ transform(c, e, cb) { seen.push(['T', e, hex(c)]); cb(); } }); tr.end('\\u00e9', 'latin1');
    const d = new Duplex({ read() {}, write(c, e, cb) { seen.push(['D', e, hex(c)]); cb(); } }); d.write('\\u00e9', 'latin1'); d.end('e9', 'hex');
    const d2 = new Duplex({ defaultEncoding: 'latin1', read() {}, write(c, e, cb) { seen.push(['D2', e, hex(c)]); cb(); } }); d2.end('\\u00e9');
    const g = zlib.createGunzip(); const parts = [];
    g.on('data', (c) => parts.push(c));
    g.on('end', () => { seen.push(['gunzip', Buffer.concat(parts).toString()]); console.log(JSON.stringify(seen.sort())); });
    g.end(zlib.gzipSync(Buffer.from('decoded')).toString('latin1'), 'latin1');`);
  const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), node);
  assert.ok(node.some(([k, v]) => k === 'gunzip' && v === 'decoded'), JSON.stringify(node));
});
