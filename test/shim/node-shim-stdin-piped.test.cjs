'use strict';
// process.stdin when fd 0 is NOT a terminal (a pipe, a file, /dev/null): what each way of reading it delivers under
// tjs must be what host node delivers. The shim's non-TTY stdin was a Readable that never read fd 0, so it never
// emitted a byte, nor 'end': `echo 'say hi' | quaude -p` sat out the bundle's 3 s timer and exited with "no stdin
// data received in 3s", and `quaude -p hello` with a piped stdin printed that warning before every turn (BACKLOG
// "Piped-stdin prompts never arrive under quaude", found 2026-11-18). The suite never met it: every harness spawned
// the bundle with stdin 'ignore' (/dev/null), and the one way of reading it that was tried, a terminal, has its own
// pump. So the rows here are every way the bundle reads stdin (setEncoding + 'data' + the 3 s race, as getInputPrompt
// does; async iteration, as stream-json input does; raw Buffers) across every kind of non-terminal fd 0, plus the
// two that must NOT read: a process that never asks for stdin exits with the pipe still open.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { skipUnlessTjs, engineSpawn, LOADER } = require('../lib/node-shim-helper.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-stdin-'));
const FX = path.join(dir, 'fx.cjs');
fs.writeFileSync(FX, `
const mode = process.argv[2];
const events = [];
const t0 = Date.now();
const out = (o) => { process.stdout.write('@@STDIN@@' + JSON.stringify(o) + '\\n'); };
const s = process.stdin;
s.on('close', () => events.push('close'));
if (mode === 'prompt') {
  // getInputPrompt's shape (2.1.337): setEncoding, a 'data' collector, then race end/close/data against 3 s
  let text = '';
  const l = (h) => { text += h; };
  s.setEncoding('utf8');
  s.on('data', l);
  new Promise((r) => {
    const done = (v) => { clearTimeout(tm); s.off('end', e); s.off('close', e); s.off('data', d); r(v); };
    const e = () => done(false);
    const d = () => { if (s.readableEnded || s.destroyed) done(false); };
    const tm = setTimeout(done, 3000, true);
    s.once('end', () => events.push('end'));
    s.once('end', e); s.once('close', e); s.once('data', d);
  }).then((timedOut) => {
    s.off('data', l);
    setTimeout(() => out({ text, timedOut, fast: Date.now() - t0 < 2500, ended: s.readableEnded, events }), 50);
  });
} else if (mode === 'iter') {
  (async () => {
    s.setEncoding('utf8');
    let text = '';
    for await (const c of s) text += String(c);
    setTimeout(() => out({ text, ended: s.readableEnded, events }), 50);
  })();
} else if (mode === 'bytes') {
  const bufs = [];
  let allBuffers = true;
  s.on('data', (b) => { if (!Buffer.isBuffer(b)) allBuffers = false; bufs.push(Buffer.from(b)); });
  s.on('end', () => {
    const all = Buffer.concat(bufs);
    out({ allBuffers, length: all.length, sha: require('crypto').createHash('sha256').update(all).digest('hex') });
  });
} else if (mode === 'untouched') {
  out({ ok: true });
} else if (mode === 'touched') {
  out({ isTTY: s.isTTY === true, fd: s.fd });
}
`);

const mark = (stdout) => {
  const line = String(stdout).split('\n').find((l) => l.startsWith('@@STDIN@@'));
  return line ? JSON.parse(line.slice('@@STDIN@@'.length)) : { missing: String(stdout).slice(0, 500) };
};
function runNode(mode, stdio0, input) {
  const r = spawnSync(process.execPath, [FX, mode], { encoding: 'utf8', input, stdio: [stdio0, 'pipe', 'pipe'], timeout: 20000 });
  return mark(r.stdout);
}
function runTjs(mode, stdio0, input) {
  const [cmd, argv] = engineSpawn(['run', LOADER, FX, mode]);
  const r = spawnSync(cmd, argv, { encoding: 'utf8', input, stdio: [stdio0, 'pipe', 'pipe'], timeout: 20000 });
  return { ...mark(r.stdout), ...(r.status === 0 ? {} : { status: r.status, stderr: r.stderr.slice(0, 800) }) };
}

// several pipe reads; every byte value, so most of it is not UTF-8 (fixed, not drawn: there is no shape to census)
const BIG = Buffer.from(Array.from({ length: 300 * 1024 }, (_, i) => (i * 131 + (i >> 8)) & 0xff));
const FILE = path.join(dir, 'in.txt');
fs.writeFileSync(FILE, 'from a file\nsecond line\n');

const SOURCES = [
  { name: 'a pipe with text', stdio: 'pipe', input: 'say hi\n' },
  { name: 'an empty pipe', stdio: 'pipe', input: '' },
  { name: '/dev/null', stdio: 'ignore' },
  { name: 'a regular file', stdio: () => fs.openSync(FILE, 'r') },
];

for (const mode of ['prompt', 'iter']) {
  for (const src of SOURCES) {
    test(`process.stdin (${mode}) from ${src.name} delivers what host node does`, (t) => {
      if (skipUnlessTjs(t)) return;
      const fdN = typeof src.stdio === 'function' ? src.stdio() : null;
      const fdT = typeof src.stdio === 'function' ? src.stdio() : null;
      try {
        const want = runNode(mode, fdN ?? src.stdio, src.input);
        const got = runTjs(mode, fdT ?? src.stdio, src.input);
        assert.deepStrictEqual(got, want);
        if (mode === 'prompt') assert.strictEqual(want.timedOut, false, 'the node side must not wait out the timer either');
      } finally { if (fdN !== null) fs.closeSync(fdN); if (fdT !== null) fs.closeSync(fdT); }
    });
  }
}

test('process.stdin from a 300 KiB binary pipe: every byte, as Buffers, as host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = runNode('bytes', 'pipe', BIG);
  assert.strictEqual(want.length, BIG.length);
  assert.deepStrictEqual(runTjs('bytes', 'pipe', BIG), want);
});

// A process that never reads stdin must not be held by it: the pipe stays open (the writer never ends it), and both
// runtimes exit on their own. 'touched' reads process.stdin's properties, which must not start a read either.
for (const mode of ['untouched', 'touched']) {
  test(`a process that never reads stdin (${mode}) exits with the pipe still open`, async (t) => {
    if (skipUnlessTjs(t)) return;
    const [cmd, argv] = engineSpawn(['run', LOADER, FX, mode]);
    const runs = {};
    for (const [name, c, a] of [['node', process.execPath, [FX, mode]], ['tjs', cmd, argv]]) {
      let child;
      const r = await spawnCollect(c, a, { stdio: ['pipe', 'pipe', 'pipe'] }, { timeoutMs: 15000, onSpawn: (ch) => { child = ch; } });
      try { child.stdin.destroy(); } catch { /* gone */ }
      runs[name] = { status: r.status, timedOut: r.timedOut, out: mark(r.stdout) };
    }
    assert.deepStrictEqual(runs.tjs, runs.node);
    assert.strictEqual(runs.node.timedOut, false);
  });
}

// CONTROL: the row's judgment has teeth. A stdin that delivers nothing (the old shim) differs from node's answer for
// a pipe with text, and waits out the timer.
test('CONTROL: a stdin that never reads is judged different from host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = runNode('prompt', 'pipe', 'say hi\n');
  assert.notDeepStrictEqual({ text: '', timedOut: true, fast: false, ended: false, events: [] }, want);
  assert.strictEqual(want.text, 'say hi\n');
});

test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
