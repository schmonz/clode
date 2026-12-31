'use strict';
// What a destroyed Writable, Transform and Duplex still do, for test/shim/node-shim-writable-final.test.cjs: one JSON line,
// { case: everything the stream did and said, in order }.
const { Writable, Transform, Duplex } = require('stream');
const log = {};
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const ec = (e) => (e ? e.code || e.message : e === undefined ? null : e);
// a stream of each kind whose work answers in 10 ms, and everything it does
const make = (kind, name, o = {}) => {
  const seen = log[name] = [];
  const work = (what) => (c, e, cb) => { seen.push(`${what} ${c}`); setTimeout(() => cb(o.fails ? new Error('late') : null), 10); };
  const done = (what) => (cb) => { seen.push(what); setTimeout(cb, o.slowEnd || 0); };
  const base = { highWaterMark: 2, read() {} , destroy(e, cb) { seen.push(`_destroy ${ec(e)}`); cb(e); } };
  const s = kind === 'transform' ? new Transform({ ...base, transform: work('transform'), flush: done('flush') })
    : new (kind === 'duplex' ? Duplex : Writable)({ ...base, write: work('write'), final: done('final') });
  for (const n of ['finish', 'drain', 'end', 'close']) s.on(n, () => seen.push(n));
  s.on('error', (e) => seen.push(`error ${ec(e)}`));
  s.cb = (n) => (e) => seen.push(`cb ${n} ${ec(e)}`);
  s.seen = seen;
  return s;
};
(async () => {
  for (const kind of ['writable', 'transform', 'duplex']) {
    for (const [how, err] of [['', undefined], [' with an error', new Error('mine')]]) {
      const s = make(kind, `${kind}: destroyed${how} with writes waiting and end() called`);
      s.write('a', s.cb('a')); if (kind === 'writable') s.write('b', s.cb('b')); s.end(kind === 'writable' ? 'c' : undefined, s.cb('end'));
      s.destroy(err); await wait(60);
    }
    const one = make(kind, `${kind}: used after destroy`);
    one.destroy(); await wait(5);
    one.seen.push(['write', one.write('a', one.cb('a'))]);
    one.write('b'); await wait(5);
    one.end('c', one.cb('end')); await wait(30);
    const late = make(kind, `${kind}: the write under way fails after destroy`, { fails: true });
    late.write('a', late.cb('a')); late.destroy(); await wait(40);
    const fin = make(kind, `${kind}: destroyed while _final runs`, { slowEnd: 20 });
    fin.end(fin.cb('end')); await wait(5); fin.destroy(); await wait(50);
    const idle = make(kind, `${kind}: end() then destroy() at once`);
    idle.end(idle.cb('end')); idle.destroy(); await wait(30);
  }
  { const s = make('writable', 'writable: destroyed in a write callback'); s.write('a', () => s.destroy()); s.write('b', s.cb('b')); await wait(60); s.seen.push(s.writableLength); }
  { const s = make('writable', 'writable: a full one destroyed never drains'); s.seen.push(s.write('aaaa')); s.destroy(); await wait(60); s.seen.push([s.writableLength, s.writableNeedDrain]); }
  console.log(JSON.stringify(log));
})();
