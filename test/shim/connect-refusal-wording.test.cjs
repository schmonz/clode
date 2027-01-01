'use strict';
// A refused connect() on Linux: the engine tries the next address, and bun-shim answers ECONNREFUSED, as on darwin
// (2026-12-08).
//
// WHAT WAS WRONG. The engine decides "connect failed, nothing sent, try the next address" from lws's
// CLIENT_CONNECTION_ERROR reason (tjs__lws_connect_failed, engine/patches/txiki-connect-next-address.patch). It
// accepted only connect3.c's reasons ("conn fail: ...", "Unable to connect", "incompatible v6 scopes"), which is what
// darwin gives a refused connect (lws reads SO_ERROR). On Linux (ci run 48003080581, the ubuntu suite) a refused
// connect arrives as close.c's "closed before established", so fetch and WebSocket to localhost (::1 first) of a server
// on 127.0.0.1 failed instead of moving on (test/shim/connect-family.test.cjs bun.fetchHttp.second, bun.fetchHttps.second,
// bun.webSocket.second), and a dead proxy was not ECONNREFUSED (test/shim/fetch-proxy.test.cjs http.deadProxy,
// https.deadProxy). close.c gives that same reason to a WebSocket closed AFTER its upgrade request was sent, which must
// not be retried, so the reason alone cannot decide.
//
// NOW: each attempt carries a "sent" flag, set by LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER (lws raises it just
// before it writes the request) and reset as each attempt starts; tjs__lws_connect_failed(why, sent) accepts "closed
// before established" only unsent, and tjs__lws_connect_reason names that failure "conn fail: closed before
// established", which bun-shim's _bunFetchError answers ECONNREFUSED.
//
// THE RATCHET, without a Linux box: the predicate's accepted reasons and its sent rule are read from the patch text;
// every caller (ws.c in the patch, fetch in scripts/build-tjs.cjs fixupHttpclientAsyncDns) passes its attempt's flag,
// sets it from APPEND_HANDSHAKE_HEADER and resets it per attempt; the vendored lws (when checked out) still raises
// APPEND_HANDSHAKE_HEADER before it writes the request and still says "closed before established"; and the wording the
// engine reports is the wording bun-shim maps. The live rows themselves run on Linux CI.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.join(__dirname, '../..');
const PATCH = fs.readFileSync(path.join(REPO, 'engine/patches/txiki-connect-next-address.patch'), 'utf8');
const BUILD = fs.readFileSync(path.join(REPO, 'scripts/build-tjs.cjs'), 'utf8');

// The patch's text for one file, as the file reads after it (context and added lines, the diff markers dropped).
function patched(file) {
  const parts = PATCH.split(/^diff --git /m).filter((p) => p.startsWith(`a/${file} `));
  assert.strictEqual(parts.length, 1, `the patch has one section for ${file}`);
  return parts[0].split('\n').filter((l) => /^[ +]/.test(l) && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
}
// A C function's body, from its signature line to the first line that is a lone '}'.
function body(src, sig) {
  const i = src.indexOf(sig);
  assert.ok(i >= 0, `${sig} is defined`);
  const end = src.indexOf('\n}\n', i);
  assert.ok(end > i, `${sig} has a body`);
  return src.slice(i, end + 2);
}

const LWS_UTILS = patched('src/lws-utils.c');
const WS = patched('src/ws.c');
const PRIVATE = patched('src/private.h');
const ENGINE_WORDING = 'conn fail: closed before established';

test('tjs__lws_connect_failed: the connect reasons, and none once the request was sent', () => {
  assert.match(PRIVATE, /bool tjs__lws_connect_failed\(const char \*why, bool sent\);/);
  assert.match(PRIVATE, /const char \*tjs__lws_connect_reason\(const char \*why, bool sent\);/);
  const f = body(LWS_UTILS, 'bool tjs__lws_connect_failed(const char *why, bool sent) {');
  assert.match(f, /return why && !sent &&/, 'a sent attempt is never a failed connect');
  for (const r of ['"Unable to connect"', '"conn fail:"', '"incompatible v6 scopes"', '"closed before established"']) {
    assert.ok(f.includes(r), `accepts ${r}`);
  }
  const g = body(LWS_UTILS, 'const char *tjs__lws_connect_reason(const char *why, bool sent) {');
  assert.match(g, /why && !sent && !strcmp\(why, "closed before established"\)/);
  assert.ok(g.includes(`return "${ENGINE_WORDING}";`), `reports the unsent close as "${ENGINE_WORDING}"`);
});

// THE GUARD: every call of the predicate, in every source that dials (ws.c in the patch, fetch in build-tjs.cjs),
// passes a sent flag. A one-argument call is the bug's class: a reason judged without knowing whether the request went.
function scanCalls({ sources }) {
  const findings = [];
  let examined = 0;
  for (const { name, text } of sources) {
    for (const m of text.matchAll(/tjs__lws_connect_(?:failed|reason)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) {
      if (/^\s*const char \*why\s*,\s*bool sent\s*$/.test(m[1])) continue;   // the declaration and definition
      examined++;
      if (m[1].split(',').length !== 2) findings.push(`${name}: ${m[0]} judges a reason without the attempt's sent flag`);
    }
  }
  return { findings, examined };
}
guardTests(defineGuard({
  name: 'connect-failed-sent-flag',
  // ws.c: the redial check, the saved reason, the final error; fetch: the redial check and the final error
  floor: 4,
  read: () => ({ sources: [{ name: 'ws.c (patch)', text: WS }, { name: 'fetch (build-tjs.cjs)', text: BUILD }] }),
  scan: scanCalls,
  control: () => ({ sources: [{ name: 'ws.c', text: 'if (tjs__lws_connect_failed(why)) redial();\nx = tjs__lws_connect_reason(why, w->sent);' }] }),
}));

test('every caller passes its attempt\'s sent flag, set by APPEND_HANDSHAKE_HEADER and reset per attempt', () => {
  // ws.c
  assert.match(WS, /tjs__lws_connect_failed\(why, w->sent\)/);
  assert.match(WS, /tjs__lws_connect_reason\(why, w->sent\)/);
  assert.match(WS, /case LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER: \{\n\s+w->sent = true;/);
  assert.match(WS, /w->sent = false;\n(?:.*\n){0,40}?.*lws_client_connect_via_info\(&cci\)/, 'reset before each attempt');
  assert.match(WS, /tjs__lws_connect_reason\(\(const char \*\) in, w->sent\)/, 'the final error names a failed connect');
  // fetch
  assert.match(BUILD, /tjs__lws_connect_failed\(why, cr->sent\)/);
  assert.match(BUILD, /tjs__lws_connect_reason\(why, cr->sent\)/);
  assert.match(BUILD, /cr->sent = false;\n\s+wsi = lws_client_connect_via_info\(&cci\);/, 'reset before each attempt');
  assert.match(BUILD, /'\s+tjs_httpclient_mark_sent\(h\);\\n'/, 'APPEND_HANDSHAKE_HEADER marks the attempt sent');
  assert.match(BUILD, /const char \*why = tjs_httpclient_conn_reason\(h, \(const char \*\) in\);/,
    'the final error names a failed connect');
});

// The vendored lws, where the build keeps its checkout (scripts/platform-tag.cjs tjsVendorParentDir; absent on a box
// that has not built an engine). Until 2026-12-14 this read the old in-repo vendor path, so the row skipped on every
// box but one with a leftover checkout there.
const LWS = path.join(require('../../scripts/platform-tag.cjs').tjsVendorParentDir(), 'txiki.js', 'deps', 'libwebsockets');
test('lws raises APPEND_HANDSHAKE_HEADER before it writes the request; "closed before established" is close.c\'s',
  { skip: !fs.existsSync(path.join(LWS, 'lib/core-net/close.c')) && 'no vendored libwebsockets checkout' }, () => {
    const http = fs.readFileSync(path.join(LWS, 'lib/roles/http/client/client-http.c'), 'utf8');
    const gen = body(http, 'lws_generate_client_handshake(struct lws *wsi, char *pkt, size_t pkt_len)\n{');
    assert.ok(gen.includes('LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER'), 'the h1/ws request generator raises it');
    assert.ok(!/lws_ssl_capable_write|lws_write\(/.test(gen), 'and writes nothing itself');
    const call = http.indexOf('p = lws_generate_client_handshake(wsi, p,');
    const write = http.indexOf('n = lws_ssl_capable_write(wsi, (unsigned char *)sb', call);
    assert.ok(call > 0 && write > call, 'the request is written after it is generated');
    assert.strictEqual(http.split('lws_generate_client_handshake(wsi,').length, 2, 'one caller');
    const close = fs.readFileSync(path.join(LWS, 'lib/core-net/close.c'), 'utf8');
    assert.ok(close.includes('"closed before established"'));
    assert.match(close, /LRS_WAITING_SERVER_REPLY &&\s+wsi->role_ops == &role_ops_ws/,
      'the ws role gives it after the upgrade was sent too: why the sent flag');
  });

test('bun-shim answers the engine\'s refused-connect wording ECONNREFUSED, and only that wording', () => {
  const { _bunFetchError } = require('../../libexec/bun-shim.cjs');
  const want = { code: 'ECONNREFUSED', message: 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?' };
  for (const reason of [ENGINE_WORDING, 'conn fail: ECONNREFUSED', 'conn fail: WSAECONNREFUSED']) {
    const e = _bunFetchError(new TypeError(`Network request failed: ${reason}`));
    assert.deepStrictEqual({ code: e.code, message: e.message }, want, reason);
    assert.ok(e instanceof TypeError);
  }
  const sentClose = new TypeError('Network request failed: closed before established');
  assert.strictEqual(_bunFetchError(sentClose), sentClose, 'the bare reason (a sent request) is not a refused connect');
  const unknownWsa = new TypeError('Network request failed: conn fail: wsaerrno 0');
  assert.strictEqual(_bunFetchError(unknownWsa), unknownWsa, 'an unknown Winsock errno is not rewritten as ECONNREFUSED');
});

test('lws-win32-connect-error reads SO_ERROR on Windows select exception, and proxied ws strips WSA', () => {
  const lwsPatch = fs.readFileSync(path.join(REPO, 'engine/patches/lws-win32-connect-error.patch'), 'utf8');
  assert.match(lwsPatch, /FD_ISSET\(fd, &except_set\)/);
  assert.match(lwsPatch, /getsockopt\(fd, SOL_SOCKET, SO_ERROR, \(char \*\)&e, &sl\)/);
  assert.match(lwsPatch, /\*real_errno = e;/);
  const bunShim = fs.readFileSync(path.join(REPO, 'libexec/bun-shim.cjs'), 'utf8');
  assert.match(bunShim, /const dial = \/conn fail: \(\?:WSA\)\?\(E\[A-Z0-9\]\+\)\/\.exec\(m\);/);
});
