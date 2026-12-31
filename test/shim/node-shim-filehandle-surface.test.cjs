'use strict';
// Every member of node's FileHandle is the shim's too, or is named here with what a call costs. FileHandle gaps were
// found one at a time, each by a broken tool: readFile (every Edit of an existing file answered a bare "not a
// function"), chmod (the atomic write's mode restore; the same), and chown (2.1.337's atomic write calls
// handle.chown when the file's owner or group is not the writer's, so such an Edit failed the same way: found reading
// the carve, 2026-12-07). Node's member list is read at test time from a real FileHandle's prototype, so a member
// node gains is a finding here, and a name in FILEHANDLE_LACKS the shim has since gained is a stale entry.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { skipUnlessTjs, runLoader } = require('../lib/node-shim-helper.cjs');

// Absent from the shim's FileHandle, by name. No carve calls them on a handle (2.1.337 read 2026-12-07); a call
// answers "not a function". Shrink-only: a name leaves when the shim gains it.
const FILEHANDLE_LACKS = new Map([
  ['createReadStream', 'no carve opens a stream off a handle; fs.createReadStream(path) is the shim\'s'],
  ['createWriteStream', 'no carve opens a stream off a handle; fs.createWriteStream(path) is the shim\'s'],
  ['getAsyncId', 'async_hooks resource ids; the shim has none to give'],
  ['readLines', 'no carve reads lines off a handle; readline over a stream is the shim\'s'],
  ['readableWebStream', 'no carve reads a web stream off a handle'],
  ['readv', 'no carve calls it'],
  ['writev', 'no carve calls it'],
]);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-fh-'));
test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

async function nodeHandleMembers() {
  const h = await fs.promises.open(__filename, 'r');
  try {
    const names = new Set();
    for (let p = Object.getPrototypeOf(h); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      if (p.constructor && /EventEmitter|JSTransferable/.test(p.constructor.name)) break;
      for (const n of Object.getOwnPropertyNames(p)) if (n !== 'constructor' && typeof h[n] === 'function') names.add(n);
    }
    names.add('close');
    return [...names].sort();
  } finally { await h.close(); }
}

function shimHandleMembers() {
  const fx = path.join(dir, 'members.cjs');
  fs.writeFileSync(fx, `
    const fs = require('node:fs');
    fs.promises.open(__filename, 'r').then(async (h) => {
      const names = new Set();
      for (let o = h; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
        for (const n of Object.getOwnPropertyNames(o)) if (typeof h[n] === 'function') names.add(n);
      console.log('@@FH@@' + JSON.stringify([...names].sort()));
      await h.close();
    });
  `);
  const r = runLoader(fx);
  const line = r.stdout.split('\n').find((l) => l.startsWith('@@FH@@'));
  assert.ok(line, `no member list from the shim: ${r.stderr.slice(0, 800)}`);
  return JSON.parse(line.slice(6));
}

// pure: node's members, the shim's, the named lacks -> findings
function judge(nodeNames, shimNames, lacks) {
  const shim = new Set(shimNames);
  const findings = [];
  for (const n of nodeNames) {
    if (!shim.has(n) && !lacks.has(n)) findings.push(`FileHandle.${n}: node has it, the shim does not, and FILEHANDLE_LACKS does not name it`);
  }
  for (const n of lacks.keys()) {
    if (shim.has(n)) findings.push(`FileHandle.${n}: the shim has it now; remove it from FILEHANDLE_LACKS`);
    else if (!nodeNames.includes(n)) findings.push(`FileHandle.${n}: node no longer has it; remove it from FILEHANDLE_LACKS`);
  }
  return findings;
}

test('every member of node\'s FileHandle is the shim\'s, or named in FILEHANDLE_LACKS', async (t) => {
  if (skipUnlessTjs(t)) return;
  const nodeNames = await nodeHandleMembers();
  assert.ok(nodeNames.length >= 20, `node's FileHandle read as ${nodeNames.length} members: the reading is broken`);
  assert.deepStrictEqual(judge(nodeNames, shimHandleMembers(), FILEHANDLE_LACKS), []);
});

test('CONTROL: a member the shim lacks and the list does not name is a finding; a stale name is too', () => {
  assert.deepStrictEqual(judge(['chmod', 'chown'], ['chmod'], new Map()), ['FileHandle.chown: node has it, the shim does not, and FILEHANDLE_LACKS does not name it']);
  assert.deepStrictEqual(judge(['chown'], ['chown'], new Map([['chown', 'x']])), ['FileHandle.chown: the shim has it now; remove it from FILEHANDLE_LACKS']);
  assert.deepStrictEqual(judge(['chown'], ['chown'], new Map()), []);
});

// chown and utimes, behaving: node's answer for the same calls, on this host.
test('FileHandle.chown and FileHandle.utimes answer as host node\'s', async (t) => {
  if (skipUnlessTjs(t)) return;
  if (process.platform === 'win32') { t.skip('chown is a no-op on Windows in node; the POSIX answer is the one measured'); return; }
  const fx = path.join(dir, 'behave.cjs');
  fs.writeFileSync(fx, `
    const fs = require('node:fs');
    const f = process.argv[2];
    (async () => {
      const out = {};
      const st = fs.statSync(f);
      const h = await fs.promises.open(f, 'r+');
      try {
        await h.chown(st.uid, st.gid); out.own = 'ok';
        try { await h.chown(st.uid, 0xfffe); out.foreign = 'ok'; } catch (e) { out.foreign = e.code; }
        await h.utimes(1000, 2000);
        const s2 = fs.statSync(f); out.times = [Math.round(s2.atimeMs), Math.round(s2.mtimeMs)];
      } finally { await h.close(); }
      console.log('@@B@@' + JSON.stringify(out));
    })();
  `);
  const pick = (s) => JSON.parse((s.split('\n').find((l) => l.startsWith('@@B@@')) || '@@B@@null').slice(5));
  const fN = path.join(dir, 'n.txt'); fs.writeFileSync(fN, 'x');
  const fT = path.join(dir, 't.txt'); fs.writeFileSync(fT, 'x');
  const want = pick(require('node:child_process').execFileSync(process.execPath, [fx, fN], { encoding: 'utf8' }));
  const r = runLoader(fx, [fT]);
  assert.deepStrictEqual(pick(r.stdout), want, r.stderr.slice(0, 800));
  assert.deepStrictEqual(want.times, [1000000, 2000000]);
});
