'use strict';
// node-shim connects to a hostname the way node does: every address, node's order, node's attempt timeout
// (libexec/node-shim/internal/connect-multiple.cjs). The 2026-11-22 live /login on the NetBSD/arm64 VM failed the
// OAuth token exchange with "EHOSTUNREACH": platform.claude.com answers AAAA first, the VM has no IPv6 route, and
// tjs.connect dials only the first answer. Native (Bun) and node fall back to the A record.
//
// Three layers: the policy against a FAKE resolver and fake sockets (host node, every rule); the real http client
// under tjs against `localhost` with a server on 127.0.0.1 only (::1 refuses — the same shape as the VM, with no
// network); and a scan that no other node-shim code dials the engine directly, which is how a new connect path would
// skip all this.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dns = require('node:dns');
const { spawn } = require('node:child_process');
const { tjsPath } = require('../lib/node-shim-helper.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');
const cm = require('../../libexec/node-shim/internal/connect-multiple.cjs');

const V6 = { ip: '2001:db8::10', family: 6 };
const V4 = { ip: '192.0.2.10', family: 4 };

function harness({ answers, behave }) {
  const calls = [];
  const lookups = [];
  const timers = [];
  const deps = {
    lookup: async (host, o) => { lookups.push({ host, ...o }); const a = answers.filter((x) => !o.family || x.family === o.family); return o.all ? a : a[0]; },
    connect: (transport, ip, port, o) => { calls.push({ transport, ip, port, sni: o.sni, signal: o.signal }); return behave(ip, o); },
  };
  return { deps, calls, lookups, timers };
}
const refuse = (code) => Promise.reject(Object.assign(new Error(`connect ${code}`), { code }));

test('connect-multiple: an unreachable AAAA falls through to the A record (the VM\'s failure)', async () => {
  const h = harness({ answers: [V6, V4], behave: (ip) => (ip === V6.ip ? refuse('EHOSTUNREACH') : Promise.resolve({ ip })) });
  const { connectHost } = cm.makeConnectMultiple(h.deps);
  const sock = await connectHost('tls', 'platform.claude.com', 443, {});
  assert.deepStrictEqual(sock, { ip: V4.ip });
  assert.deepStrictEqual(h.calls.map((c) => c.ip), [V6.ip, V4.ip]);
  assert.ok(h.calls.every((c) => c.sni === 'platform.claude.com'), 'the certificate is checked against the NAME, not the address');
});

test('connect-multiple: node\'s order alternates families from the first answer, deduplicated', () => {
  const a = (ip, family) => ({ ip, family });
  assert.deepStrictEqual(cm.attemptOrder([a('::1', 6), a('::2', 6), a('1.1.1.1', 4), a('::1', 6), a('2.2.2.2', 4), a('3.3.3.3', 4)])
    .map((x) => x.address), ['::1', '1.1.1.1', '::2', '2.2.2.2', '3.3.3.3']);
  assert.deepStrictEqual(cm.attemptOrder([a('1.1.1.1', 4), a('::1', 6)]).map((x) => x.address), ['1.1.1.1', '::1']);
});

test('connect-multiple: an attempt that hangs past the attempt timeout lets the next begin, and loses to it', async () => {
  let v6Signal = null;
  const h = harness({ answers: [V6, V4], behave: (ip, o) => {
    if (ip === V6.ip) { v6Signal = o.signal; return new Promise(() => {}); }
    return Promise.resolve({ ip });
  } });
  const { connectHost } = cm.makeConnectMultiple(h.deps);
  const t0 = Date.now();
  const sock = await connectHost('tcp', 'dual.example', 80, {}, { autoSelectFamilyAttemptTimeout: 30 });
  assert.deepStrictEqual(sock, { ip: V4.ip });
  assert.ok(Date.now() - t0 >= 25, 'the next attempt waits for the attempt timeout');
  assert.ok(v6Signal && v6Signal.aborted, 'the attempt that lost the race is aborted');
});

// tjs.connect('tls') is the TCP connect AND the TLS handshake, so a slow handshake outlives the attempt timeout where
// node's attempt (TCP alone) would not. On 2026-11-23 that threw away every first-party connection at quaude's startup
// ("ETIMEDOUT 160.79.104.10:443; EHOSTUNREACH": the A record's handshake outlived 250 ms, the AAAA had no route).
test('connect-multiple: an attempt that connects AFTER its timeout still wins when the next one fails', async () => {
  const h = harness({ answers: [V4, V6], behave: (ip) => (ip === V4.ip
    ? new Promise((r) => setTimeout(() => r({ ip }), 80)) : refuse('EHOSTUNREACH')) });
  const { connectHost } = cm.makeConnectMultiple(h.deps);
  const sock = await connectHost('tls', 'api.example', 443, {}, { autoSelectFamilyAttemptTimeout: 20 });
  assert.deepStrictEqual(sock, { ip: V4.ip });
  assert.deepStrictEqual(h.calls.map((c) => c.ip), [V4.ip, V6.ip], 'the next attempt still began at the timeout');
});

test('connect-multiple: a laggard that fails after every other attempt failed reports its own error', async () => {
  const h = harness({ answers: [V4, V6], behave: (ip) => (ip === V4.ip
    ? new Promise((_, j) => setTimeout(() => j(Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' })), 60))
    : refuse('EHOSTUNREACH')) });
  const { connectHost } = cm.makeConnectMultiple(h.deps);
  const e = await connectHost('tcp', 'api.example', 80, {}, { autoSelectFamilyAttemptTimeout: 20 }).then(() => null, (x) => x);
  assert.ok(e instanceof AggregateError);
  assert.deepStrictEqual(e.errors.map((x) => x.code), ['ECONNRESET', 'EHOSTUNREACH']);
});

test('connect-multiple: family 4/6 and autoSelectFamily:false make ONE attempt, as node does', async () => {
  for (const [policy, want] of [[{ family: 4 }, [V4.ip]], [{ family: 6 }, [V6.ip]], [{ autoSelectFamily: false }, [V6.ip]]]) {
    const h = harness({ answers: [V6, V4], behave: (ip) => (ip === V6.ip ? refuse('EHOSTUNREACH') : Promise.resolve({ ip })) });
    const { connectHost } = cm.makeConnectMultiple(h.deps);
    await connectHost('tcp', 'dual.example', 80, {}, policy).catch(() => {});
    assert.deepStrictEqual(h.calls.map((c) => c.ip), want, JSON.stringify(policy));
    assert.strictEqual(h.lookups[0].all, false);
  }
});

test('connect-multiple: all attempts failing is an AggregateError whose code is the first attempt\'s; an IP literal is dialled directly', async () => {
  const h = harness({ answers: [V6, V4], behave: (ip) => refuse(ip === V6.ip ? 'EHOSTUNREACH' : 'ECONNREFUSED') });
  const { connectHost } = cm.makeConnectMultiple(h.deps);
  const e = await connectHost('tcp', 'dual.example', 80, {}).then(() => null, (x) => x);
  assert.ok(e instanceof AggregateError);
  assert.strictEqual(e.code, 'EHOSTUNREACH');
  assert.deepStrictEqual(e.errors.map((x) => x.code), ['EHOSTUNREACH', 'ECONNREFUSED']);
  const h2 = harness({ answers: [], behave: (ip) => Promise.resolve({ ip }) });
  await cm.makeConnectMultiple(h2.deps).connectHost('tcp', '127.0.0.1', 80, {});
  assert.strictEqual(h2.lookups.length, 0);
});

// The real client, under tjs: `localhost` answers ::1 first here, and the server listens on 127.0.0.1 only, so the
// first answer refuses exactly as the VM's AAAA did. Before the fix: ECONNREFUSED.
test('node-shim http under tjs reaches a v4-only server through a name that answers ::1 first', async (t) => {
  const tjs = tjsPath();
  if (!tjs) { t.skip('no tjs binary (CLODE_TJS or build/tjs/tjs)'); return; }
  const answers = await new Promise((r) => dns.lookup('localhost', { all: true }, (e, a) => r(e ? [] : a)));
  if (!(answers[0] && answers[0].family === 6 && answers.some((a) => a.family === 4))) {
    t.skip(`localhost does not answer ::1 first and 127.0.0.1 after here (${JSON.stringify(answers)})`); return;
  }
  const server = http.createServer((q, s) => s.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-connect-multiple-'));
  try {
    const script = path.join(tmp, 'get.cjs');
    fs.writeFileSync(script, `require('http').get(process.argv[2], (res) => { console.log('STATUS', res.statusCode, res.socket.remoteAddress); res.resume(); })
      .on('error', (e) => { console.log('ERROR', e.code, e.message); process.exitCode = 1; });\n`);
    const loader = path.join(__dirname, '../..', 'libexec', 'node-shim', 'loader.cjs');
    const out = await new Promise((resolve) => {
      const c = spawn(tjs, ['run', loader, script, `http://localhost:${server.address().port}/`], { stdio: ['ignore', 'pipe', 'pipe'] });
      let s = '';
      c.stdout.on('data', (d) => { s += d; });
      c.stderr.on('data', (d) => { s += d; });
      c.on('close', () => resolve(s));
    });
    assert.match(out, /STATUS 200 127\.0\.0\.1/, out);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// No other node-shim code may dial the engine itself: a new connect path that called tjs.connect / tjs.lookup / a
// raw TCPSocket would take the first answer again, silently.
const SHIM_DIR = path.join(__dirname, '../..', 'libexec', 'node-shim');
const OWNER = path.join('internal', 'connect-multiple.cjs');
// A line's CODE: string literal contents blanked (an error message may name tjs.connect) and a // comment dropped.
function codeOnly(line) {
  let out = '';
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) { q = null; out += c; } continue; }
    if (c === '/' && line[i + 1] === '/') break;
    if (c === '"' || c === "'" || c === '`') q = c;
    out += c;
  }
  return out;
}
function scanDirectDials(files) {
  const findings = [];
  let examined = 0;
  for (const { rel, src } of files) {
    examined++;
    if (rel === OWNER) continue;
    // node:tls has a TLSSocket class of its own (modules/tls.cjs), which dials through connectHost: there the name is
    // that class, not the engine's global
    const engine = /^class TLSSocket /m.test(src) ? 'TCPSocket' : 'TCPSocket|TLSSocket';
    const dials = new RegExp(`\\btjs\\.connect\\s*\\(|\\btjs\\.lookup\\s*\\(|\\bnew\\s+(${engine})\\b`);
    src.split('\n').forEach((line, i) => {
      const code = codeOnly(line);
      if (/^\s*\*/.test(code)) return;
      if (dials.test(code)) {
        findings.push(`libexec/node-shim/${rel}:${i + 1} dials the engine directly (${code.trim()}) — go through internal/connect-multiple.cjs's connectHost`);
      }
    });
  }
  return { findings, examined, note: 'node-shim source files' };
}
function walk(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else if (/\.(c?js|mjs)$/.test(e.name)) out.push({ rel: path.relative(base, p), src: fs.readFileSync(p, 'utf8') });
  }
  return out;
}
const guard = defineGuard({
  name: 'node-shim-connects-through-connect-multiple',
  floor: 10,
  read: () => walk(SHIM_DIR),
  scan: scanDirectDials,
  control: () => [{ rel: path.join('modules', 'http.cjs'), src: 'const sock = await tjs.connect(transport, host, port, opts);' }],
});
guardTests(guard);

// destroy() of a connecting socket aborts its dial (net.cjs): every path through the connector must give up with the
// signal's own reason, close what it had started, and start nothing more.
for (const [what, host, answers, policy, running] of [
  ['an IP literal', '127.0.0.1', null, {}, 1],
  ['one address', 'one.example', [V4], {}, 1],
  ['one family asked for', 'dual.example', [V4], { family: 4 }, 1],
  ['attempts racing', 'dual.example', [V6, V4], { autoSelectFamilyAttemptTimeout: 10 }, 2],
]) {
  test(`an abort gives up ${what}`, async () => {
    const signals = [];
    const hang = (transport, ip, port, o) => {
      signals.push(o.signal);
      return new Promise((r, rej) => { o.signal.addEventListener('abort', () => rej(o.signal.reason)); });
    };
    const { connectHost } = cm.makeConnectMultiple({ lookup: async (h, o) => (o.all ? answers : answers[0]), connect: hang });
    const ac = new AbortController();
    const got = connectHost('tcp', host, 80, { signal: ac.signal }, policy).then(() => 'connected', (e) => e);
    await new Promise((r) => { setTimeout(r, 60); });
    assert.strictEqual(signals.length, running);
    const why = new Error('given up');
    ac.abort(why);
    assert.strictEqual(await got, why);
    assert.deepStrictEqual(signals.map((s) => s.aborted), signals.map(() => true));
    await new Promise((r) => { setTimeout(r, 30); });
    assert.strictEqual(signals.length, running, 'an attempt began after the abort');
  });
}

test('an abort while the name is looked up dials nothing', async () => {
  let dialled = 0;
  const { connectHost } = cm.makeConnectMultiple({
    lookup: () => new Promise((r) => { setTimeout(() => r([V6, V4]), 30); }), connect: async () => { dialled++; return {}; } });
  const ac = new AbortController();
  const got = connectHost('tcp', 'dual.example', 80, { signal: ac.signal }).then(() => 'connected', (e) => e);
  const why = new Error('given up');
  ac.abort(why);
  assert.strictEqual(await got, why);
  assert.strictEqual(dialled, 0);
});
