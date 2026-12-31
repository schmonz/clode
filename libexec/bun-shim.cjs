// bun-shim.cjs — first-party Bun-global shim for running Claude Code under Node.
// SOURCE, hand-maintained (not generated). Emulates the Bun global API surface
// the extracted bundle uses: spawn/which/hash/semver/spawn, bun:ffi, ws, etc.
//
// Versioning: one stable shim tracks the Bun *API* generation, independent of any
// Claude release. If a future Claude version needs shim behavior that conflicts
// with an older one, introduce bun-shim-<ver>.cjs and select it where the launcher
// stages the per-version cache copy. Until that divergence is observed, keep one.
//
// Changelog (append one line per upstream bump that required a shim change):
//   2026-06-xx  initial surface: spawn, which, hash(FNV), semver, bun:ffi, ws-stub
//   2026-06-22  undici stub for the proxy path; real proxying via Node NODE_USE_ENV_PROXY

'use strict';
/*
 * Minimal `Bun` global shim so the extracted Claude Code cli.cjs runs under Node >=18.
 * First pass: implements the cheap utilities; stubs the heavy ones (Terminal/
 * Transpiler/FFI) so we can boot and then fill them in against a real Node.
 * Every property exists so the module body never trips on `Bun.X is undefined`
 * at load time — unimplemented features fail only when actually exercised.
 */
// THE SINGLE SOURCE OF TRUTH for what this shim answers itself, before Node's or
// tjs's own resolver ever sees the request: `bun:*` pseudo-modules (intercepted
// by the Module._load hook below) and HOST_MODULES stubs. These are NOT npm
// packages quaude/naude embed, so clode's dep-closure gate must not demand them
// from the ext-dep closure — it reads THIS declaration to know that.
//
// WHY IT IS SHAPED LIKE JSON, up here, away from the implementations. The gate
// runs inside `clode build`, which must work on a machine with no node: under a
// blobulated native builder process.execPath IS the blobulated clode binary. So the gate
// can neither spawn a host to ask this file (it used to — `process.execPath -e`
// — and that broke EVERY build under clode-native) nor require() it in-process
// (requiring this file installs the Module._load hook and sets globalThis.Bun —
// machinery for a RUNNING quaude/naude, not clode's own builder). It therefore
// READS these names out of this source text with JSON.parse. Keep this literal
// JSON-shaped — double quotes, no comments, no trailing commas, no expressions —
// or that parse fails LOUD and the build stops.
//
// Declaring the NAMES here rather than deriving them from the tables below is
// deliberate: BUN_BUILTINS is assembled in two places ('bun:ffi' in its literal,
// 'bun:sqlite' attached afterward), so the names have no single readable home
// down there. Now they have one up here, the tables are keyed off it, and
// test/build/dep-closure.test.cjs asserts the tables and this list agree — so a
// new stub cannot appear without being declared, and this cannot drift from what
// the shim really intercepts.
const PROVIDES = {
  "bunBuiltins": ["bun:ffi", "bun:sqlite", "bun:jsc"],
  "hostModules": ["undici"]
};

const cp = require('child_process');
const fs = require('fs');
const net = require('net');
const v8 = require('v8');
const path = require('path');

// --- node:fs compatibility for Bun's readSync extension ----------------------
// Bun extends fs.readSync to accept an options object and ALLOCATE the buffer:
//   const {buffer, bytesRead} = fs.readSync(fd, {length: 4096});
// Node's fs.readSync only takes (fd, buffer, offset, length, position) and
// throws on a plain-object 2nd arg. The bundle relies on the Bun form for
// synchronous fd reads (file encoding/BOM detection AND reading terminal
// capability-query responses from stdin at TUI startup) — without this the
// interactive TUI hangs forever waiting on a read that can never complete.
// Patch the fs singleton once, here, before the cli body runs.
const _readSync = fs.readSync;
fs.readSync = function (fd, bufferOrOpts, ...rest) {
  if (rest.length === 0 && bufferOrOpts && typeof bufferOrOpts === 'object'
      && !ArrayBuffer.isView(bufferOrOpts) && !Buffer.isBuffer(bufferOrOpts)
      && typeof bufferOrOpts.length === 'number') {
    const off = bufferOrOpts.offset || 0;
    const len = bufferOrOpts.length;
    const pos = typeof bufferOrOpts.position === 'number' ? bufferOrOpts.position : null;
    const buffer = bufferOrOpts.buffer || Buffer.alloc(off + len);
    const bytesRead = _readSync(fd, buffer, off, len, pos);
    return { buffer, bytesRead };
  }
  return _readSync.call(this, fd, bufferOrOpts, ...rest);
};

// --- snapshot rewrite hook (child_process layer) ---------------------------
// Claude Code generates its zsh shell snapshot by building a shell SCRIPT string
// (which embeds the grep/find/rg shadow functions in heredocs) and running it via
// child_process.execFile(shell, ["-c","-l", script]). The spawned SHELL writes the
// snapshot file via redirection — node never touches it with fs.writeFile. So we
// intercept the child_process call and rewrite the embedded shadows in the command
// string before the shell runs it. Detection is gated on the snapshot signature
// (a SNAPSHOT_FILE= assignment plus an ARGV0=/exec -a shadow), so every other spawn
// passes through untouched. rewriteSnapshot throws on an unknown applet; at runtime
// we DON'T brick snapshot generation — we warn loudly and pass the original through
// (the inspect --strict gate is the build-time tripwire for new applets).
// We patch the SAME child_process object the bundle uses: `cp` above is
// require('child_process'), which Node caches, so require('node:child_process')
// and require('child_process') in the bundle resolve to this very object.
// How an upstream shadow invokes its applet under an argv0: zsh's `ARGV0=<applet> cmd`,
// bash's `exec -a <applet> cmd`. Stated ONCE; the snapshot detector below, SHADOW_APPLET
// and _SHADOW_CALL are all built from it.
const _SHADOW_INVOKE = '(?:ARGV0=|exec -a )';
const _SNAPSHOT_SHADOW = new RegExp(_SHADOW_INVOKE);
const _looksLikeSnapshotCmd = (s) =>
  typeof s === 'string' && s.indexOf('SNAPSHOT_FILE=') !== -1 && (_SNAPSHOT_SHADOW.test(s) || _rgOwnAliasAt(s) !== null);

// --- "the skew probe has run" signal -----------------------------------------
// extract-claude-js's diagnostics splice awaits globalThis.__clodeEnsureSnapshot
// so the applet-skew findings exist before a warnings surface reads them. That
// await is NOT enough by itself, and measuring it is the only way anyone would
// know: upstream's shell-provider builder KICKS OFF snapshot generation and
// returns the provider descriptor without awaiting it (the snapshot promise is a
// closed-over local — same shape on 2.1.241's builder and 2.1.245's). Measured on
// a real quaude built from 2.1.245: the splice's `await bridge()` resolved 7ms in
// with ZERO findings, and the probe's stderr warning landed afterwards. The unit
// test did not catch it because its stand-in bridge recorded findings
// synchronously — a fixture that could not fail.
//
// The probe, unlike the generation, is entirely ours: _rewriteSnapshotArg below
// runs synchronously the instant the snapshot command reaches child_process, and
// warnAppletSkew inside it is spawnSync. So the shim can say precisely when the
// findings are final, and the splice can wait for THAT instead of for a promise
// that never covered it.
let _snapshotProbed = false;
const _snapshotProbeWaiters = [];
function _markSnapshotProbed() {
  if (_snapshotProbed) return;
  _snapshotProbed = true;
  while (_snapshotProbeWaiters.length) { try { _snapshotProbeWaiters.shift()(); } catch (_) {} }
}
// Resolve true once a snapshot command has been intercepted (findings final), or
// false after `ms`. BOUNDED on purpose, and the bound is the whole design: a
// session that never generates a snapshot — skipSnapshot, an unsupported shell, a
// generation that throws — must degrade to today's lazy behaviour, not hang the
// surface that called us. The caller (the splice) only reaches this after the
// bridge itself resolved, so the normal case is a handful of async hops, not a
// wait; the deadline exists solely so the abnormal case is finite.
const _SKEW_PROBE_WAIT_MS = 2000;
function awaitSkewProbe(ms) {
  if (_snapshotProbed) return Promise.resolve(true);
  const wait = typeof ms === 'number' && ms >= 0 ? ms : _SKEW_PROBE_WAIT_MS;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), wait);
    if (timer && typeof timer.unref === 'function') timer.unref();
    _snapshotProbeWaiters.push(() => { clearTimeout(timer); resolve(true); });
  });
}

const _rewriteSnapshotArg = (s) => {
  if (!_looksLikeSnapshotCmd(s)) return s;
  let rewritten;
  try {
    rewritten = rewriteSnapshot(s);
  } catch (e) {
    process.stderr.write(`clode: snapshot shadow rewrite skipped: ${e && e.message}\n`);
    // Still a snapshot, still no more findings coming from it: release the waiters
    // rather than make them serve out the deadline for nothing.
    _markSnapshotProbed();
    return s;
  }
  // Rewrite succeeded: probe the host applets for flag skew (best-effort, never
  // fatal). When the probe finds skew, rebuild with the findings so the affected
  // shadows carry the self-explaining failure trailer (see buildShadow).
  try {
    const shadows = collectShadows(s);
    _warnUnparsedShadows(shadows);
    const findings = warnAppletSkew(shadows);
    if (findings && findings.length) rewritten = rewriteSnapshot(s, findings);
  } catch (_) {}
  _markSnapshotProbed();
  return rewritten;
};
// The loud half of SHADOW_ARG_SPELLINGS: a shadow whose flags could not be read runs
// its host applet with none, so say so where a person or an agent will see it. Once
// per (shadow, reason) per process; a new snapshot in the same session stays quiet.
const _unparsedWarned = new Set();
function _warnUnparsedShadows(shadows){
  for (const sh of shadows || []){
    if (!sh.unparsed) continue;
    const key = sh.name + '\0' + sh.unparsed;
    if (_unparsedWarned.has(key)) continue;
    _unparsedWarned.add(key);
    const known = CLODE_SHADOWS[sh.name];
    // rg never uses upstream's flags: it is always quaude's own rg (rg-entry.cjs), by design.
    const effect = known && known.entry
      ? `rg is quaude's own rg and never uses upstream's flags, so nothing changes`
      : `it runs ${sh.applet} without them`;
    const issue = `clode could not read upstream's flags for the ${sh.name} shadow (${sh.unparsed}); ${effect}`;
    const fix = 'report this with your Claude Code version';
    process.stderr.write(`clode: could not read upstream's flags for the ${sh.name} shadow ` +
      `(${sh.unparsed}); ${effect}. Please ${fix}.\n`);
    _recordSkew({ name: sh.name, applet: sh.applet, why: sh.unparsed, fix, issue });
  }
}
// Rewrite any snapshot-generator command found in a child_process invocation.
// execFile/spawn family: the command string is an element of the args ARRAY (2nd arg).
// exec/execSync family: the command is the FIRST string arg.
const _rewriteArgsArray = (a) => Array.isArray(a) ? a.map(_rewriteSnapshotArg) : a;

// Unpatched spawnSync for warnAppletSkew's own applet probes, so they never
// recurse back through the snapshot-rewrite wrapper installed just below.
const _rawSpawnSync = cp.spawnSync;

// --- rg: every call answered by quaude's rg (rg-native.cjs), never a host rg ---------
// rg lands here as the FILE, not inside the args array, so the snapshot rewrite above
// never saw it. The bundle reaches rg through child_process (execFile for the Grep and
// Glob tools, spawn for the file count and file suggestions) AND through Bun.spawn, so
// every one of those surfaces routes to the same place: rg-native.cjs, whose answer comes
// back as a child of the shape that surface returns (no rg process ever starts).
//
// BY BASENAME (isRgExe). The bundle finds rg as `Bun.which('rg') ?? 'rg'`, which was an
// ABSOLUTE host path whenever the host had ripgrep installed; this used to match only
// `file === 'rg'`, so on such a host every Grep and Glob call ran the HOST's rg (measured
// 2026-09-27). Bun.which('rg') now always answers quaude's own path (RG_PATH, below), and a
// caller may still spell rg any way it likes: the basename decides.
//
// Applies to quaude AND naude, which is the point: bun-shim is baked into both, and it
// wraps whichever object `require('child_process')` is (node-shim's module under quaude,
// node's under naude). Wiring this into node-shim would have made quaude answer rg while
// naude did not — inventing the divergence this project exists to remove.
const _rgNative = require(__dirname + '/rg-native.cjs');
// quaude's rg as a COMMAND (grep-native Task 10c): the Bash tool's `rg` is the shell function rgShadowFunction
// writes, which runs this very binary as rg, and the binary answers as rg-entry.cjs before the bundle loads.
const _rgEntry = require(__dirname + '/rg-entry.cjs');
// The one PATH search (Bun.which, Bun.spawn's pre-check): a companion beside this file in every packaging.
const _pathLookup = require(__dirname + '/path-lookup.cjs');

// QUAUDE'S OWN rg PATH: what Bun.which('rg') answers, always, whatever PATH holds (grep-native Task 10b; user ruling
// 2026-10-03: a PATH STRING ONLY, no file is ever created there). `rg` beside the binary running the bundle (the
// quaude or naude executable; tjs or node under a test). WHY: the bundle resolves rg as `Bun.which('rg') ?? 'rg'`
// (2.1.283's nm/bQ), and its Grep tool (djn) refuses a target outside the working directory when that is not an
// absolute path, telling the model to "Install ripgrep at an absolute path"; with a host rg on PATH it got that rg's
// absolute path and searched, so quaude answered differently by whether the host had ripgrep. With one absolute path
// the bundle takes native's route everywhere: target `.`, the directory as cwd, output made relative, as native's
// embedded rg (an absolute process.execPath) gets. Every rg spawn is answered by quaude's rg by BASENAME (below), so
// nothing ever needs a file there, and anything that execs the path for real meets ENOENT, never a host rg.
// WINDOWS: `rg.exe`, the spelling Bun.which answers there for an installed rg (it keeps the PATHEXT extension; see
// which() below), so the bundle's Windows paths see the shape they see with a host rg, and isRgExe reads it as rg.
const RG_PATH = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'rg.exe' : 'rg');

// The UNWRAPPED asynchronous spawn the async rg surfaces run their applet with, taken before
// the wrapping below (as _rawSpawnSync is for the synchronous ones).
const _rawSpawn = cp.spawn;

// How quaude's rg reaches its applet: the ugrep it searches with (resolved per call), the unwrapped
// spawns, the refusal when this host has no ugrep, the operator-side surfacing when ugrep fails a search,
// and the CLODE_RG_DEBUG line every call gets. The old rg->ugrep translation is gone, for the spawned rg
// (grep-native Task 10) and for the shell's (Task 10c: the Bash tool's `rg` is rg-entry.cjs): quaude's rg
// answers every search and listing itself, or refuses by name.
const _rgCtx = {
  spawn: _rawSpawn, spawnSync: _rawSpawnSync,
  ugrep: () => process.env.CLODE_UGREP || which('ugrep'),
  missing: () => _rgNative.rgRefusal(_rgAppletMissing(null, 'ugrep', { debug: false }).refuse),
  debug: (args, verdict) => _rgDebug(['rg', ...args], verdict),
  onRejected: (argv, st, pass) => _surfaceRgSkew(argv, st, pass),
};

// A child_process call whose file is rg, in the shape that surface returns. execFile and spawn
// (and Bun.spawn, built on spawn) run the applet ASYNCHRONOUSLY: the event loop keeps turning
// and the caller's signal, kill(), timeout and maxBuffer end the search, as they would end rg.
// Only the synchronous surfaces block, as theirs do in node.
function _rgCall(method, file, args, rest) {
  if (!Array.isArray(args)) { if (args !== undefined) rest.unshift(args); args = []; }
  if (method === 'execFile') {
    const cb = rest.find((x) => typeof x === 'function');
    const opts = rest.find((x) => x && typeof x === 'object') || {};
    return _rgNative.rgExecFile(args, opts, cb, file, _rgCtx);
  }
  const opts = (rest[0] && typeof rest[0] === 'object') ? rest[0] : {};
  if (method === 'spawn') return _rgNative.rgSpawn(args, opts, _rgCtx);
  const r = _rgNative.runRg(args, {
    ..._rgCtx, cwd: opts.cwd, env: opts.env || process.env, input: opts.input, timeout: opts.timeout,
    maxBuffer: opts.maxBuffer, killSignal: opts.killSignal, stdio: opts.stdio,
  });
  if (method === 'spawnSync') return _rgNative.rgSpawnSync(r, opts);
  return _rgNative.rgExecFileSync(r, opts, file, args);
}

for (const m of ['execFile', 'execFileSync', 'spawn', 'spawnSync']) {
  const orig = cp[m];
  if (typeof orig !== 'function') continue;
  cp[m] = function (file, args, ...rest) {
    if (_rgNative.isRgExe(file)) return _rgCall(m, file, args, rest);
    return orig.call(this, file, _rewriteArgsArray(args), ...rest);
  };
}
for (const m of ['exec', 'execSync']) {
  const orig = cp[m];
  if (typeof orig !== 'function') continue;
  cp[m] = function (command, ...rest) {
    return orig.call(this, _rewriteSnapshotArg(command), ...rest);
  };
}

// Throwing stub, tagged so the coverage report (inspect-claude-bundle
// --coverage) can tell "provided but unimplemented" from a real implementation.
const TODO = (name) => { const f = () => { throw new Error(`Bun.${name} not yet implemented in the Node host shim`); }; f.__bunShimStub = true; return f; };

// --- servers: Bun.listen and Bun.serve ---------------------------------------
// Bun.listen and Bun.serve over node:net and node:http, so ONE implementation serves naude (node's own) and quaude
// (node-shim's, over the engine's TCPServerSocket). Every 2.1.337 caller reads the server's `.port` the moment the
// call returns ($.tool.register's loopback MCP server, the model gateway, the agent-proxy and its held port, a loopback
// WebSocket check), so the server is bound with _listen2, the synchronous bind node's listen() runs after its lookup
// (bindNow below). Measured against native Bun through the 2.1.337 provider binary (test/shim/bun-serve-listen.test.cjs).
//
// REFUSED BY NAME, never faked (ERR_CLODE_UNSUPPORTED): `tls` (the gateway's operator TLS), `unix`, `websocket`, and a
// hostname that is not an IP literal (only the gateway's config could pass one; its port could not be answered at
// once). A response body is collected and sent with a Content-Length, as Bun sends a sized one (writeResponse).

function refuse(what) {
  const e = new Error(`quaude does not support ${what} yet`);
  e.code = 'ERR_CLODE_UNSUPPORTED';
  return e;
}

function isIPLiteral(h) { return require('node:net').isIP(h) !== 0; }

function hostOf(opts) {
  const h = opts.hostname ?? '0.0.0.0';
  if (h === 'localhost') return '127.0.0.1';
  if (!isIPLiteral(h)) { const e = refuse('a server on a host name'); e.message += ` (${h}): use an IP address`; throw e; }
  return h;
}

// Bun's listen failure: code/errno/syscall of the OS error, message "Failed to listen at <host>".
function listenError(e, host) {
  if (!e || typeof e.code !== 'string') return e;
  const out = new Error(`Failed to listen at ${host}`);
  out.code = e.code;
  out.errno = Math.abs(e.errno ?? 0) || e.errno;
  out.syscall = 'listen';
  return out;
}

// Binds now, answering the port, or throws Bun's error. node's listen() binds after a lookup even for an IP literal
// (address() is null when it returns), so this calls the synchronous bind listen() runs after its lookup: _listen2,
// node's own (http.Server inherits it) and node-shim's (net.cjs, http.cjs). A failed _listen2 queues its 'error' with
// process.nextTick, on node and on the shim alike; that queued error is taken here and thrown now, as Bun throws.
function bindNow(server, port, host) {
  const net = require('node:net');
  let failure = null;
  const nextTick = process.nextTick;
  process.nextTick = function (fn, ...args) {
    const e = args.find((a) => a instanceof Error && a.syscall === 'listen');
    if (e && !failure) { failure = e; return; }
    return nextTick.call(process, fn, ...args);
  };
  try { server._listen2(host, port, net.isIP(host), 511); } finally { process.nextTick = nextTick; }
  const a = server.address();
  if (!failure && a && typeof a === 'object') return a.port;
  throw listenError(failure, host);
}

/* ---- Bun.listen ---------------------------------------------------------------------------------------------- */

const OPEN = 1, CLOSED = -1;

function bunListen(opts) {
  if (!opts || typeof opts !== 'object') throw new TypeError('Bun.listen expects an options object');
  if (opts.unix !== undefined) throw refuse('Bun.listen on a unix socket');
  if (opts.tls) throw refuse('Bun.listen with tls');
  let handlers = opts.socket || {};
  const host = hostOf(opts);
  const net = require('node:net');
  const live = new Set();
  const server = new net.Server({ allowHalfOpen: false, pauseOnConnect: false }, (conn) => {
    const s = new BunSocket(conn, listener, () => handlers);
    live.add(s);
    conn.on('close', () => live.delete(s));
  });
  const port = bindNow(server, opts.port ?? 0, host);
  const listener = {
    hostname: host,
    port,
    data: opts.data,
    unix: undefined,
    stop(closeActive) {
      try { server.close(); } catch { /* already closed */ }
      if (closeActive) for (const s of live) s.terminate();
    },
    ref() { server.ref(); return listener; },
    unref() { server.unref(); return listener; },
    reload(next) { if (next && next.socket) handlers = next.socket; return listener; },
  };
  return listener;
}

class BunSocket {
  constructor(conn, listener, handlersOf) {
    this._conn = conn;
    this._h = handlersOf;
    this.listener = listener;
    this.data = listener.data;
    this.readyState = OPEN;
    this.remoteAddress = conn.remoteAddress;
    this.remotePort = conn.remotePort;
    this.localPort = conn.localPort;
    this.bytesWritten = 0;
    let closedErr;
    conn.on('data', (d) => { const h = this._h(); if (h.data) h.data(this, Buffer.isBuffer(d) ? d : Buffer.from(d)); });
    conn.on('end', () => { const h = this._h(); if (h.end) h.end(this); });
    conn.on('drain', () => { const h = this._h(); if (h.drain) h.drain(this); });
    conn.on('error', (e) => { closedErr = e; const h = this._h(); if (h.error) h.error(this, e); });
    conn.on('close', () => {
      this.readyState = CLOSED;
      const h = this._h();
      if (h.close) h.close(this, closedErr);
    });
    queueMicrotask(() => { const h = this._h(); if (h.open) h.open(this); });
  }
  // Bun answers the bytes taken; node takes them all (buffering past the high-water mark), so this answers the whole
  // length and 'drain' follows a full buffer, as node's does.
  write(data, offset, length) {
    if (this.readyState !== OPEN) return 0;
    let b = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data);
    if (offset !== undefined) b = b.subarray(offset, length === undefined ? undefined : offset + length);
    this._conn.write(b);
    this.bytesWritten += b.length;
    return b.length;
  }
  end(data) { if (data !== undefined) this.write(data); this._conn.end(); }
  terminate() { this._conn.destroy(); }
  close() { this.terminate(); }
  shutdown() { this._conn.end(); }
  flush() {}
  pause() { this._conn.pause(); }
  resume() { this._conn.resume(); }
  ref() { this._conn.ref(); }
  unref() { this._conn.unref(); }
  setNoDelay(v = true) { this._conn.setNoDelay(v); return true; }
  setKeepAlive(on, delay) { this._conn.setKeepAlive(on, delay); return true; }
  timeout(sec) { this._conn.setTimeout(sec * 1000); }
  reload(next) { if (next && next.socket) this._h = () => next.socket; }
}

/* ---- Bun.serve ------------------------------------------------------------------------------------------------ */

function bunServe(opts) {
  if (!opts || typeof opts !== 'object') throw new TypeError('Bun.serve expects an options object');
  if (opts.unix !== undefined) throw refuse('Bun.serve on a unix socket');
  if (opts.tls) throw refuse('Bun.serve with tls');
  if (opts.websocket) throw refuse('Bun.serve with websocket');
  if (typeof opts.fetch !== 'function') throw new TypeError('Bun.serve expects a fetch handler');
  const host = hostOf(opts);
  const http = require('node:http');
  let fetchFn = opts.fetch, errorFn = opts.error;
  let pending = 0;
  const peers = new WeakMap();
  const conns = new Set();
  const nodeServer = new http.Server((req, res) => {
    pending++;
    let request;
    try { request = toRequest(req, serverObj); } catch (e) { pending--; res.statusCode = 400; res.end(); return; }
    peers.set(request, { address: req.socket.remoteAddress, family: req.socket.remoteFamily || (String(req.socket.remoteAddress).includes(':') ? 'IPv6' : 'IPv4'), port: req.socket.remotePort });
    Promise.resolve()
      .then(() => fetchFn.call(serverObj, request, serverObj))
      .catch((e) => {
        if (typeof errorFn === 'function') return errorFn.call(serverObj, e);
        return new Response('Internal Server Error', { status: 500, headers: { 'content-type': 'text/plain' } });
      })
      .then((r) => writeResponse(r, res))
      .catch(() => { try { res.destroy(); } catch { /* gone */ } })
      .finally(() => { pending--; });
  });
  nodeServer.on('connection', (c) => { conns.add(c); c.on('close', () => conns.delete(c)); });
  if (opts.idleTimeout === 0) nodeServer.keepAliveTimeout = 0;
  const port = bindNow(nodeServer, opts.port ?? 3000, host);
  const urlHost = host === '0.0.0.0' ? 'localhost' : (host.includes(':') ? `[${host}]` : host);
  const serverObj = {
    hostname: host,
    port,
    protocol: 'http',
    development: opts.development ?? false,
    id: '',
    get url() { return new URL(`http://${urlHost}:${port}/`); },
    get pendingRequests() { return pending; },
    pendingWebSockets: 0,
    address: { address: host, family: host.includes(':') ? 'IPv6' : 'IPv4', port },
    requestIP(req) { return peers.get(req) ?? null; },
    fetch(req) { return Promise.resolve(fetchFn.call(serverObj, req instanceof Request ? req : new Request(req), serverObj)); },
    // stop(true) closes every connection now; stop() lets in-flight requests finish. Both answer a Promise.
    stop(closeActive) {
      return new Promise((resolve) => {
        nodeServer.close(() => resolve());
        if (closeActive) for (const c of conns) c.destroy();
        else if (typeof nodeServer.closeIdleConnections === 'function') nodeServer.closeIdleConnections();
      });
    },
    ref() { nodeServer.ref(); },
    unref() { nodeServer.unref(); },
    reload(next) { if (next && typeof next.fetch === 'function') fetchFn = next.fetch; if (next && next.error) errorFn = next.error; return serverObj; },
    timeout(req, sec) { /* per-request idle timeout: node's socket timeout */ },
    closeIdleConnections() { if (typeof nodeServer.closeIdleConnections === 'function') nodeServer.closeIdleConnections(); },
    upgrade() { return false; },
    publish() { return 0; },
    subscriberCount() { return 0; },
  };
  return serverObj;
}

function toRequest(req, server) {
  const host = req.headers.host || `${server.hostname}:${server.port}`;
  const url = `http://${host}${req.url}`;
  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
  const method = req.method;
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = new ReadableStream({
      start(c) {
        req.on('data', (d) => c.enqueue(new Uint8Array(d.buffer ? d : Buffer.from(d))));
        req.on('end', () => c.close());
        req.on('error', (e) => c.error(e));
      },
    });
    init.duplex = 'half';
  }
  return new Request(url, init);
}

async function writeResponse(r, res) {
  if (!(r instanceof Response)) r = new Response(r == null ? null : String(r));
  res.statusCode = r.status;
  if (r.statusText) res.statusMessage = r.statusText;
  const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
  for (const [k, v] of r.headers) if (k.toLowerCase() !== 'set-cookie') res.setHeader(k, v);
  if (setCookies.length) res.setHeader('set-cookie', setCookies);
  if (!r.body) { res.end(); return; }
  // The whole body, then one end(): a Content-Length, as Bun answers a sized body (a streamed one is collected; no
  // 2.1.337 caller streams a response from Bun.serve: the MCP transport runs with enableJsonResponse).
  res.end(Buffer.from(await r.arrayBuffer()));
}

// --- text: the ONE clustering/width implementation --------------------------
// Bun.stringWidth, Bun.sliceAnsi, Bun.wrapAnsi and Bun.ant.CellSegmenter (below) all come
// from unicode-text.cjs, which travels beside this file in every packaging
// (test/shim/shim-companions.test.cjs), so they can never disagree about a width.
// Bun.stringWidth used to be npm string-width, whose width rules are its own, not
// Bun's (4206 code points differed from native 2.1.278).
//
// Bun.sliceAnsi -- NEW IN 2.1.278, and it is the ONLY Bun member the bundle
// gained between 2.1.251 (the pin until 2026-09-26) and .278 (measured: `Bun\.[A-Za-z_$]\w*`
// over both carves; the two sets differ by this one name). Upstream uses it in
// Ink's text-truncation helper:
//
//     function vo(n,s,u){ let f=Bun.sliceAnsi(n,s,u);
//                         while(u>s && se(f)>u-s) u--, f=Bun.sliceAnsi(n,s,u);
//                         return f }
//
// (and in its line-clipping and the collapsed-output wrap), so EVERY layout pass
// that truncates a string calls it. Undefined here meant a nameless quickjs
// TypeError inside runLayoutPass, which upstream catches, logs as "ink layout pass
// threw ... frame dropped", and swallows -- the TUI then paints NOTHING while the
// process stays alive, answers keystrokes and runs a full turn. `-p` never touches
// this code, which is why every headless floor row stayed green. It used to be npm
// slice-ansi, whose columns, escapes and argument handling are its own (250,673 of
// the text gates' 1,176,930 strings differed from native 2.1.278: negative indices,
// a wide cluster at the cut, styles replayed and closed differently).
//
// Bun.wrapAnsi wraps every Ink text node that wraps (the bundle's wrap helper, from
// Yoga's measure function and again at paint). It used to be npm wrap-ansi, whose
// rules are its own (236,398 of the text gates' 1,182,173 strings differed from native
// 2.1.283: tabs expanded where native keeps them 0 wide, every nested style reopened
// where native carries only the last, CR kept, NFC applied, a wide code point at the
// edge placed differently). The quaude painted a table's italic run onto its borders
// and, below a tabbed code block, bold on the wrong words.
//
// All four are judged against native by test/fidelity/text-differential.test.cjs.
const _ut = require(__dirname + '/unicode-text.cjs');
const stringWidth = _ut.stringWidth;
const sliceAnsi = _ut.sliceAnsi;
const wrapAnsi = _ut.wrapAnsi;
// Bun.stripANSI: unicode-text.cjs's, the same escape grammar Bun.stringWidth/sliceAnsi/wrapAnsi read
// (BUN-STRIPANSI there). It was npm strip-ansi, a second grammar that left text behind for sequences
// the terminal never shows (xterm's ESC[>4;2m as "4;2m", cursor shape ESC[1 q as " q", DCS strings,
// every C1-introduced sequence): 46k of 55k corpus strings differed from native, against none now.
const stripANSI = _ut.stripAnsi;

// --- external deps backed by real npm packages -----------------------------
// semver (below) is backed by the npm semver package -- no in-house clone.
// It gates versions, so a missing one is FATAL: write the install hint and exit
// (nothing to recover, unlike the optional ws/yaml features).
function _extMissing(pkg, feature){
  return "clode: " + feature + " needs the npm '" + pkg + "' package, which isn't installed.\n" +
    "       Install it with the same Node as clode:  npm install -g " + pkg + "\n" +
    "       (or point NODE_PATH at a node_modules dir that has it).";
}
function _extFatal(msg){ try { fs.writeSync(2, '\n' + msg + '\n'); } catch (_) {} process.exit(1); }

// --- rewriteSnapshot: rewrite Claude Code's grep/find/rg shell-snapshot shadows
// to run the REAL host applet instead of the upstream native multiplexer (which
// under clode resolves to node / a non-dispatching binary). Same-tool routing,
// fail-loud if the applet is absent. A shadow whose applet we don't know throws
// (auto-tracking: a new upstream applet must be handled deliberately). ---
// probe(flags) -> { args, skew } describes a NO-OP invocation of the host applet
// that still PARSES the same flag list the rewritten shadow will pass it, plus a
// skew(exitCode) predicate that is true when the applet rejected those flags.
// grep-family tools exit >=2 on a usage error (1 just means "no match", not skew);
// bfs exits non-zero on any error and 0 once it hits -quit. Used by warnAppletSkew
// at snapshot-refresh to catch a host applet that's too old for the embedded one's
// flags (e.g. pkgsrc bfs 1.5.1 rejecting -regextype findutils-default).
// `fix` is the applet-specific remedy surfaced on BOTH skew surfaces (stderr and the
// /doctor Installation-warnings item). bfs is specific: Claude's `find` alias passes
// `-regextype findutils-default`, a GNU-findutils regex type bfs only provides when
// built with Oniguruma (bfs gates the GNU types behind `#if BFS_WITH_ONIGURUMA`), and
// that support landed in bfs 3.3 ("all regex types from GNU find"). A POSIX-only build
// — any version — rejects the flag, so "upgrade it" is wrong advice. ugrep/rg keep a
// generic remedy until we learn their concrete requirements.
// skewRcTest is the SHELL twin of probe().skew: the same exit-code semantics as
// a POSIX test over `$_rc`, used by buildShadow's skew trailer so a rewritten
// shadow can tell "the applet failed the way skew fails" from benign exits
// (grep/rg exit 1 = "no match"; bfs is non-zero on any error). Keep the pair in
// sync — the CLODE_SHADOWS unit test locks each twin to its predicate.
const CLODE_SHADOWS = {
  grep: { applet: 'ugrep', env: 'CLODE_UGREP',
          fix: 'set CLODE_UGREP to a compatible ugrep, or upgrade it',
          probe: (f) => ({ args: [...f, '-e', 'x', '/dev/null'], skew: (c) => c >= 2 }),
          skewRcTest: '[ "$_rc" -ge 2 ]' },
  find: { applet: 'bfs',   env: 'CLODE_BFS',
          fix: 'install bfs ≥ 3.3 built with Oniguruma, or set CLODE_BFS to such a build',
          probe: (f) => ({ args: [...f, '-quit', '.'],           skew: (c) => c !== 0 }),
          skewRcTest: '[ "$_rc" -ne 0 ]',
          // FIND_WITHOUT_ONIGURUMA (see warnAppletSkew): the one flag a bfs without
          // Oniguruma cannot take, and the find arguments that depend on it.
          degrade: { drop: ['-regextype', 'findutils-default'], refuseArgs: ['-regex', '-iregex', '-regextype'] } },
  // rg: quaude's own rg, the COMMAND (rg-entry.cjs; grep-native Task 10c, user ruling 2026-10-04): the shadow is
  // upstream's own shape run against this binary as rg, so there is no host applet to name, override or probe, and
  // upstream's flags (it bakes in none for rg) are never used.
  rg:   { applet: 'rg', entry: true },
};

// A shadow body is the upstream multiplexer if it invokes an applet via argv0
// against the provider binary. We detect the applet from ARGV0=/exec -a.
const SHADOW_APPLET = new RegExp(_SHADOW_INVOKE + '([A-Za-z0-9_+-]+)\\b');

// Find the end index (exclusive) of a brace-balanced block that starts at the
// '{' at openIdx. Quote/escape aware: braces inside shell single- or
// double-quoted spans (and a backslash-escaped brace) do NOT count, so a stray
// '}' in a quoted string can't desync the match. Single quotes are fully literal
// (no escapes); double quotes honor backslash escapes; outside quotes a
// backslash escapes the next char.
function matchBrace(text, openIdx){
  let depth = 0, quote = null;  // quote: null | "'" | '"'
  for (let i = openIdx; i < text.length; i++){
    const ch = text[i];
    if (quote === "'"){
      if (ch === "'") quote = null;          // single quotes: literal, no escapes
      continue;
    }
    if (quote === '"'){
      if (ch === '\\'){ i++; continue; }     // escape next char inside double quotes
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '\\'){ i++; continue; }       // outside quotes: escape next char
    if (ch === "'" || ch === '"'){ quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}'){ depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

// SHADOW_ARG_SPELLINGS — the rule: an upstream shadow's applet call is
// `"$_cc_bin" <flags> <args>`, where <args> is one of these spellings, and the flags
// are everything in between. Every carve on the dev box from 2.1.185 to 2.1.283
// (both the darwin and linux-x64 snapshot writers) spells it `${1+"$@"}`; `"$@"` is
// the spelling test/fixtures/snapshot-execpath.sh and snapshot-installpath.sh carry.
// Only `"$@"` was known until 2026-09-27, so against every real snapshot the rewrite
// read "no flags": the Bash tool's grep searched .gitignored files, find ran without
// its regex type, and the skew probe had nothing to probe. A call that ends in
// anything else, flags that expand shell text (`$`, a backtick), or branches
// (zsh/msys/bash) that disagree, are UNPARSED, never "no flags": the shadow is still
// routed to the host applet, a comment in its body says the flags could not be read,
// and the rewrite warns on stderr and records it for /doctor (_warnUnparsedShadows).
const SHADOW_ARG_SPELLINGS = ['${1+"$@"}', '"$@"'];
// THE BINARY THE APPLET RUNS AS. Through 2.1.283 every applet call ran `"$_cc_bin"` (a local
// resolved from CLAUDE_CODE_EXECPATH, else the install path). From 2.1.330 a feature-flagged
// writer variant (`tengu_playful_dusk`, measured in the 2.1.330 carve) tries the RUNNING binary
// first and then the install path, each spelled as a literal word upstream shell-quotes itself:
//   if [[ -x /path/to/claude ]]; then ARGV0=ugrep /path/to/claude <flags> ${1+"$@"} ...
//   elif [[ -x '/path with space/claude' ]]; then ... else command grep ${1+"$@"}; fi
// So the binary is `"$_cc_bin"`, a single-quoted word (upstream's quoter writes ' as '"'"'), or
// a bare word of the characters that quoter leaves unquoted ([A-Za-z0-9_./:=@+,-]). Anything
// else is not an applet call. Both branches must agree on the flags (seen.size below), as the
// zsh/msys/bash branches always had to.
const _SHADOW_BIN = '(?:"\\$_cc_bin"|\'(?:[^\']|\'"\'"\')*\'|[A-Za-z0-9_./:=@+,-]+)';
const _SHADOW_CALL = new RegExp(_SHADOW_INVOKE + '[A-Za-z0-9_+-]+\\s+' + _SHADOW_BIN + '(.*)$');
function _shadowCallFlags(body){
  const seen = new Set();
  for (const line of body.split('\n')) {
    const m = _SHADOW_CALL.exec(line);
    if (!m) continue;
    let tail = m[1].trim();
    // What encloses the call (2.1.337, verbatim): bash's subshell, now with ugrep's crash-reporting prefix inside it,
    //   (if local +r -x BUN_ENABLE_CRASH_REPORTING 2>/dev/null; then BUN_ENABLE_CRASH_REPORTING=0; fi; exec -a ugrep "$_cc_bin" ... ${1+"$@"})
    // and, behind a feature flag, zsh's eval-context guard around the ARGV0 call,
    //   ( ARGV0=ugrep "$_cc_bin" ... ${1+"$@"} || \builtin return "$(( $? > 127 ? 2 : $? ))" )
    // Each `(` opened before the call closes one `)` at the end of the line, and the guard's return clause (how
    // upstream's function hands back the applet's status in zsh; ours returns it itself) is not part of the call.
    tail = tail.replace(/\s*\|\|\s*\\builtin return "\$\(\( \$\? > 127 \? 2 : \$\? \)\)"(?=[\s)]*$)/, '');
    const pre = line.slice(0, m.index);
    let open = (pre.match(/\(/g) || []).length - (pre.match(/\)/g) || []).length;
    while (open > 0 && /\)\s*$/.test(tail)) { tail = tail.replace(/\s*\)\s*$/, ''); open--; }
    const spelling = SHADOW_ARG_SPELLINGS.find((a) => tail === a || tail.endsWith(' ' + a));
    if (spelling === undefined) return { unparsed: `unknown argument spelling in: ${tail}` };
    const flags = tail.slice(0, tail.length - spelling.length).trim();
    // Flags are copied into a function that has none of upstream's locals, so a flag
    // that expands anything ($x, `cmd`, $(cmd)) would expand to something else there.
    if (/[$`]/.test(flags)) return { unparsed: `flags expand shell text: ${flags}` };
    seen.add(flags);
  }
  if (seen.size === 0) return { unparsed: 'no applet call on "$_cc_bin" or a binary path' };
  if (seen.size > 1) return { unparsed: `branches disagree: ${[...seen].join(' | ')}` };
  return { flags: [...seen][0] };
}

// Pull the applet + the flag string (see SHADOW_ARG_SPELLINGS) out of a shadow body,
// plus the optional passthrough `for _cc_a ... done` guard. Returns null if the body
// is not an upstream multiplexer shadow.
function parseShadow(body){
  const am = SHADOW_APPLET.exec(body);
  if (!am || !/_cc_bin|CLAUDE_CODE_EXECPATH|\/claude\b/.test(body)) return null;
  const applet = am[1];
  const call = _shadowCallFlags(body);
  const gm = /(\s*local _cc_a[\s\S]*?\n\s*done\n)/.exec(body);
  const guard = gm ? gm[1] : '';
  const parsed = { applet, flags: call.flags || '', guard };
  if (call.unparsed) parsed.unparsed = call.unparsed;
  return parsed;
}

// Embed arbitrary text as a single shell word: single-quote it, escaping any
// embedded single quote with the classic '\'' dance. The skew `why` is the host
// applet's own stderr line, so it can contain anything.
function shQuote(s){ return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

// SHADOW_KEEPS_THE_SHELL — the rule: a shadow runs its applet as a CHILD and
// returns the applet's status; it never replaces the shell that called it.
// There is no "function's subshell" to replace: the Bash tool sources the snapshot
// and evals the model's whole command in ONE shell, and a shadow is a FUNCTION in
// that shell, so `exec` in its body ended the entire command — `grep -q x f &&
// echo A; echo B` printed neither echo (found by the NetBSD spike, 2026-09-26; true
// everywhere, bash and zsh). Upstream's shadow never replaces the caller either
// (`ARGV0=ugrep …` is a child in zsh; bash gets `(exec -a ugrep …)`, a subshell),
// so this is the diff-reducing shape. The applet inherits stdin/stdout/stderr and
// its status is the function's status. test/launcher/shadow-keeps-the-shell.test.cjs holds
// every shadow shape to it, in bash and in zsh.
//
// NO APPLET, NO SHADOW (BACKLOG "External commands", case 1; Tiger 2026-11-27, NetBSD 2026-12-06): with no
// ${applet} on this host the shadow runs the system command of the same name, `command ${name} "$@"`, with the
// model's own arguments and none of upstream's applet flags. That is what upstream's shell does where it
// defines no shadow, and a system grep answering beats every grep failing "needs 'ugrep'". Its status is the
// system command's own (127 only if there is none either).
//
// Build the replacement shadow. Without a skew finding: run the host applet and
// return its status. WITH a finding (the generation-time probe saw this applet
// reject these flags): capture the exit code, and on a skew-shaped failure print a
// self-explaining line — the probe's exact why + the applet-specific fix — to
// stderr right where the cryptic applet error lands, then propagate the
// applet's own exit code. This is the host-applet (foundation) configuration's
// answer to skew: the diagnosis travels to the point of use, visible to the
// user and to any agent reading the failed command's output. A status above 128 is
// a signal, never skew: `grep ... | head -1` ends the applet with SIGPIPE (141),
// which `[ "$_rc" -ge 2 ]` alone read as a usage error.
function buildShadow(name, known, parsed, finding){
  if (known.entry) return _rgEntry.rgShadowFunction(process.execPath); // rg: quaude's own rg, run as rg (rg-entry.cjs)
  const { applet, env } = known;
  const flags = parsed.flags ? ' ' + parsed.flags : '';
  const head = `function ${name} {\n` +
    parsed.guard +
    (parsed.unparsed ? `  # clode: could not read upstream's flags for ${name} (${parsed.unparsed.replace(/\n/g, ' ')}); running ${applet} with none\n` : '') +
    `  local _bin="\${${env}:-$(command -v ${applet} 2>/dev/null)}"\n` +
    `  [ -n "$_bin" ] || { command ${name} "$@"; return; }\n`;
  if (!finding) return head + `  "$_bin"${flags} "$@"\n}`;
  if (finding.degraded){
    // FIND_WITHOUT_ONIGURUMA: run without the dropped flag; refuse only the arguments
    // that depend on it.
    const refusal = shQuote(
      `clode: this ${name} uses a regex, and the host ${applet} cannot read upstream's ` +
      `\`${finding.degraded.dropped}\`, so the regex would silently mean something else. ` +
      `${finding.fix}.`);
    const reduced = finding.degraded.flags ? ' ' + finding.degraded.flags : '';
    return head +
      `  local _cc_a\n` +
      `  for _cc_a in "$@"; do\n` +
      `    case "$_cc_a" in ${known.degrade.refuseArgs.join('|')}) printf '%s\\n' ${refusal} >&2; return 1 ;; esac\n` +
      `  done\n` +
      `  "$_bin"${reduced} "$@"\n` +
      `}`;
  }
  const msg = shQuote(
    `clode: known applet skew — host ${applet} rejects the flags this ${name} shadow uses ` +
    `(${finding.why}). ${finding.fix}.`);
  return head +
    `  "$_bin"${flags} "$@"\n` +
    `  local _rc=$?\n` +
    `  ${known.skewRcTest} && [ "$_rc" -le 128 ] && printf '%s\n' ${msg} >&2\n` +
    `  return $_rc\n` +
    `}`;
}

// Walk every `function NAME { ... }` whose body is an upstream multiplexer shadow,
// invoking cb with the parse + span. Shared by rewriteSnapshot (which rewrites the
// span) and collectShadows (which only reads it) so the two can never disagree
// about what counts as a shadow.
function _eachShadow(text, cb){
  const fnRe = /\bfunction ([A-Za-z_][A-Za-z0-9_]*) \{/g;
  let m;
  while ((m = fnRe.exec(text)) !== null){
    const name = m[1];
    const openIdx = m.index + m[0].length - 1;          // the '{'
    const endIdx = matchBrace(text, openIdx);
    if (endIdx === -1) break;
    const parsed = parseShadow(text.slice(openIdx + 1, endIdx - 1));
    if (parsed){
      cb({ name, parsed, mIndex: m.index, endIdx });
      fnRe.lastIndex = endIdx;
    }
    // non-shadow functions: leave untouched (the slice is emitted later)
  }
}

// findings (optional): skew findings from warnAppletSkew for THIS snapshot's
// shadows — a shadow with a finding is built with the self-explaining skew
// trailer instead of the plain run. Omitted/empty = the pure rewrite.
function rewriteSnapshot(text, findings){
  text = String(text);
  const byName = new Map((findings || []).map((f) => [f.name, f]));
  let out = '', i = 0;
  _eachShadow(text, ({ name, parsed, mIndex, endIdx }) => {
    // Body looks like an upstream multiplexer shadow.
    const known = CLODE_SHADOWS[name];
    if (!known || known.applet !== parsed.applet){
      throw new Error(`clode: unrecognized search shadow function ${name} -> ${parsed.applet}; ` +
        `update CLODE_SHADOWS in bun-shim.cjs`);
    }
    out += text.slice(i, mIndex) + buildShadow(name, known, parsed, byName.get(name));
    i = endIdx;
  });
  out += text.slice(i);
  // rg is never ADDED (grep-native Task 10c): the writer's own rg line, inside upstream's "is rg installed?" guard,
  // is where rg is defined, in every mode, as native defines it (_rewriteRgOwnAlias, below). A host rg wins there.
  return _rewriteRgOwnAlias(out);
}

// QUAUDE'S OWN rg ALIAS LINE, and no other (grep-native Task 10b fix round, review I-1/I-2). With no argv0, the
// snapshot writer (2.1.283's aAn) spells rg as an alias of the resolved rg inside upstream's "no host rg" guard,
// `alias rg='<rgPath>'`, and that path is RG_PATH: a path string with no file. zsh expands aliases in the sourced
// snapshot, and so does bash (the writer starts its snapshot with `shopt -s expand_aliases`), so `rg` would run the
// missing file; with --allowedTools naming Grep or Glob there are no find/grep shadows either, so nothing else
// defines rg. That line, recognised by its value being RG_PATH, becomes quaude's rg shadow, in the generator and in a
// written snapshot alike. Any other rg alias, a user's own above all, is left alone: native honours it, and so must we.
// THE SHADOW IS NATIVE'S (grep-native Task 10c, user ruling 2026-10-04): with an argv0 the writer spells rg as the
// function dbe("rg", argv0), written by the heredoc below (`cat >> "$SNAPSHOT_FILE" << 'RIPGREP_FUNC_END'`, the
// function indented two spaces as the writer's template indents it), and rg-entry.cjs's rgShadowFunction is that
// function run against this binary. It stays where the alias was, INSIDE upstream's guard, so a host rg wins, in
// every mode, as it wins for native; it is never added anywhere else (rewriteSnapshot).
const _RG_ALIAS_LINE = /^([ \t]*)(?:echo '  alias rg='"'((?:[^'"\n]|'\\'')*)'" >> "\$SNAPSHOT_FILE"|alias rg='((?:[^'\n]|'\\'')*)')[ \t]*$/gm;
function _rgAliasValue(m) {
  let v = (m[2] !== undefined ? m[2] : m[3]).split("'\\''").join("'");
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") v = v.slice(1, -1).split(`'"'"'`).join("'");  // the writer's qr quoting
  return v;
}
function _rgOwnAliasAt(text) {
  for (const m of String(text).matchAll(_RG_ALIAS_LINE)) if (_rgAliasValue(m) === RG_PATH) return m.index;
  return null;
}
function _rewriteRgOwnAlias(text) {
  return String(text).replace(_RG_ALIAS_LINE, (...a) => {
    const m = a.slice(0, 4);
    if (_rgAliasValue(m) !== RG_PATH) return a[0];
    const fn = _rgEntry.rgShadowFunction(process.execPath);
    return m[2] !== undefined
      ? `${m[1]}cat >> "$SNAPSHOT_FILE" << 'RIPGREP_FUNC_END'\n  ${fn}\nRIPGREP_FUNC_END`
      : `${m[1]}${fn}`;
  });
}

// Parse (without rewriting) the known search shadows present in a snapshot, for
// the skew probe. Unknown applets are skipped here — rewriteSnapshot already
// throws on them before we ever probe.
function collectShadows(text){
  const out = [];
  _eachShadow(String(text), ({ name, parsed }) => {
    const known = CLODE_SHADOWS[name];
    if (known && known.applet === parsed.applet){
      const sh = { name, applet: known.applet, env: known.env, flags: parsed.flags };
      if (parsed.unparsed) sh.unparsed = parsed.unparsed;
      out.push(sh);
    }
  });
  return out;
}

// After rewriting a shadow to run the host applet, confirm that applet actually
// ACCEPTS the flags Claude's embedded applet is invoked with. A host applet that
// skews older can reject a flag the bundle's build supports, so `find`/`grep`
// would fail at use-time with a cryptic error far from here. Probe once per
// (applet, flags) per process and warn loudly, naming the rejected flag. Absence
// of the applet is NOT skew — the rewritten shadow's own guard fails loud on that.
// Probe results memoized per (resolved bin, applet, flags): finding object when
// skew, null when the applet accepted the flags. The bin is part of the key so
// a changed CLODE_* override re-probes. The stderr warning fires once per key;
// the FINDING is returned on every call so a later snapshot generation in the
// same process still gets its shadows built with the skew trailer.
const _skewProbed = new Map();
const _skewFindings = [];
// Record a skew finding for BOTH surfaces: the loud stderr line (here, the source
// of truth — independent of any bundle patching) and globalThis.__clodeDoctor,
// which the /doctor screen (patched in by extract-claude-js) renders. The /doctor
// section is best-effort; stderr always fires, so a skew is never silently dropped.
function _recordSkew(f){
  _skewFindings.push(f);
  const g = (typeof globalThis !== 'undefined') ? globalThis : global;
  g.__clodeDoctor = g.__clodeDoctor || {};
  g.__clodeDoctor.appletSkew = _skewFindings;
}

const _rgSurfaced = new Set();
// Loud, at the point of use: ugrep failed quaude's rg's search at runtime.
// exit >=2 only (1 == no match). Records to /doctor so the app's fallback can't hide it.
// `pass`: which of quaude's rg's own ugrep runs failed (its 'match pass'): the message says so.
function _surfaceRgSkew(rewritten, status, pass){
  if (!(status >= 2)) return;
  const key = rewritten.join('\0');
  if (_rgSurfaced.has(key)) return;
  _rgSurfaced.add(key);
  const why = `host ugrep exited ${status} in quaude's rg's ${pass}: ${rewritten.join(' ')}`;
  process.stderr.write(`clode: quaude's rg could not search — ${why}\n` +
    `       file an issue with this search.\n`);
  _recordSkew({ name: 'rg', applet: 'ugrep', why, fix: `quaude's rg (libexec/rg-native.cjs): its ugrep ${pass} failed` });
}
// FIND_WITHOUT_ONIGURUMA — the rule (the user's decision, 2026-09-27: "drop only that
// flag"): when the host bfs rejects upstream's `-regextype findutils-default` but accepts
// the rest of upstream's find flags, the rewritten find runs WITHOUT that one flag, and
// refuses (exit 1, with the fix) only a find whose own arguments include -regex, -iregex
// or -regextype, which would otherwise silently read its regex in another dialect (e.g.
// `\(a\|b\)` is a GNU basic-regex extension macOS's libc lacks). Every other find runs,
// `-S dfs` kept, so its results and order match native. Only a bfs built with Oniguruma
// knows findutils-default; pkgsrc builds bfs --without-oniguruma. A written divergence
// from upstream's argv (CHANGELOG.md, BACKLOG.md). Returns the reduced flag set, or null
// when there is nothing to drop or the host rejects the rest too (then the whole shadow
// keeps the every-invocation skew trailer).
function _degradeFlags(known, flags, bin, spawn){
  const d = known.degrade;
  if (!d) return null;
  const at = flags.findIndex((f, i) => d.drop.every((x, j) => flags[i + j] === x));
  if (at === -1) return null;
  const reduced = [...flags.slice(0, at), ...flags.slice(at + d.drop.length)];
  const { args, skew } = known.probe(reduced);
  let r;
  try { r = spawn(bin, args, { encoding: 'utf8', timeout: 5000 }); } catch (_) { return null; }
  if (r.error || skew(r.status)) return null;
  return { flags: reduced.join(' '), dropped: d.drop.join(' ') };
}
function warnAppletSkew(shadows, spawn = _rawSpawnSync){
  const found = [];
  for (const sh of shadows){
    const known = CLODE_SHADOWS[sh.name];
    if (!known || !known.probe) continue;
    const bin = process.env[known.env] || which(known.applet);
    if (!bin) continue;
    const flags = sh.flags ? sh.flags.split(/\s+/).filter(Boolean) : [];
    const key = bin + '\0' + sh.applet + '\0' + flags.join(' ');
    if (_skewProbed.has(key)){
      const memo = _skewProbed.get(key);
      if (memo) found.push({ ...memo, name: sh.name });
      continue;
    }
    const { args, skew } = known.probe(flags);
    let r;
    try { r = spawn(bin, args, { encoding: 'utf8', timeout: 5000 }); }
    catch (_) { continue; }
    if (r.error || skew(r.status)){
      // The most informative stderr line, not merely the first: bfs prefixes its
      // real complaint with a command echo (contains the bin path) and a tilde
      // underline — skip both shapes, fall back to the first line.
      const lines = String(r.stderr || '').split('\n').map((l) => l.trim()).filter(Boolean);
      const informative = lines.filter((l) =>
        !l.includes(bin) && !/^[~^\s]*$/.test(l.replace(/^[^:]+:\s*(error:)?\s*/i, '')));
      const why = informative[0] || lines[0]
        || (r.error && r.error.message) || `exit ${r.status}`;
      const fix = known.fix || `set ${known.env} to a compatible ${sh.applet}, or upgrade it`;
      const degraded = _degradeFlags(known, flags, bin, spawn);
      const finding = degraded
        ? { name: sh.name, applet: sh.applet, fix, degraded,
            why: `${why} (${sh.name} still works; only a ${known.degrade.refuseArgs.join(', ').replace(/, ([^,]*)$/, ' or $1')} ${sh.name} refuses)` }
        : { name: sh.name, applet: sh.applet, why, fix };
      _skewProbed.set(key, finding);
      _recordSkew(finding);
      found.push(finding);
      process.stderr.write(degraded
        ? `clode: host ${sh.applet} rejects \`${degraded.dropped}\` — \`${sh.name}\` works without it, ` +
          `but a ${sh.name} using ${known.degrade.refuseArgs.join(', ').replace(/, ([^,]*)$/, ' or $1')} will refuse:\n` +
          `       ${why}\n` +
          `       ${fix}.\n`
        : `clode: host ${sh.applet} rejects the flags Claude's embedded ${sh.applet} uses — ` +
          `\`${sh.name}\` will fail:\n` +
          `       ${why}\n` +
          `       ${fix}.\n`);
    } else {
      _skewProbed.set(key, null);
    }
  }
  return found;
}

// --- hashing: Bun.hash default = Wyhash64 (returns BigInt). TODO: exact wyhash if values
//     must match data produced elsewhere; FNV-1a is a stable stand-in for in-process keys. ---
function hash(input, seed){
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input));
  let h = 1469598103934665603n ^ (BigInt(seed||0) & 0xffffffffffffffffn);
  const P = 1099511628211n, M = (1n<<64n)-1n;
  for (let i=0;i<buf.length;i++){ h = ((h ^ BigInt(buf[i])) * P) & M; }
  return h;
}
hash.wyhash = hash; hash.crc32 = (b)=>{ const z=require('zlib'); return z.crc32 ? z.crc32(b) : 0; };
// Bun.hash.xxHash32 / xxHash64: the reference XXH32 and XXH64 (Yann Collet's spec), byte for byte native's answers
// (test/shim/bun-hash-xxhash.test.cjs, rows read through the native preload oracle). 2.1.337 sums xxHash32 over the file
// index's paths to tell whether a rebuild is needed (and the TUI's row-diff hashes Int32Array rows, the MCP serve frame
// check xxHash64), and the shim had neither: "[FileIndex] getPathsForSuggestions failed: not a function", so @-mention
// file suggestions never built. A string hashes as its UTF-8; a typed array or DataView as its own bytes; an
// ArrayBuffer whole. xxHash32 answers a number, xxHash64 a BigInt, each seeded (default 0).
function _hashBytes(input) {
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  return Buffer.from(String(input), 'utf8');
}
function xxHash32(input, seed = 0) {
  const b = _hashBytes(input), n = b.length;
  const P1 = 0x9E3779B1, P2 = 0x85EBCA77, P3 = 0xC2B2AE3D, P4 = 0x27D4EB2F, P5 = 0x165667B1;
  const rotl = (x, r) => ((x << r) | (x >>> (32 - r))) >>> 0;
  const mul = Math.imul;
  const round = (acc, lane) => mul(rotl((acc + mul(lane, P2)) >>> 0, 13), P1) >>> 0;
  const s0 = Number(BigInt.asUintN(32, BigInt(seed)));
  let i = 0, h;
  if (n >= 16) {
    let v1 = (s0 + P1 + P2) >>> 0, v2 = (s0 + P2) >>> 0, v3 = s0 >>> 0, v4 = (s0 - P1) >>> 0;
    for (; i <= n - 16; i += 16) {
      v1 = round(v1, b.readUInt32LE(i)); v2 = round(v2, b.readUInt32LE(i + 4));
      v3 = round(v3, b.readUInt32LE(i + 8)); v4 = round(v4, b.readUInt32LE(i + 12));
    }
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) >>> 0;
  } else h = (s0 + P5) >>> 0;
  h = (h + n) >>> 0;
  for (; i <= n - 4; i += 4) h = mul(rotl((h + mul(b.readUInt32LE(i), P3)) >>> 0, 17), P4) >>> 0;
  for (; i < n; i++) h = mul(rotl((h + mul(b[i], P5)) >>> 0, 11), P1) >>> 0;
  h = mul(h ^ (h >>> 15), P2) >>> 0;
  h = mul(h ^ (h >>> 13), P3) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
function xxHash64(input, seed = 0) {
  const b = _hashBytes(input), n = b.length, M = (1n << 64n) - 1n;
  const P1 = 0x9E3779B185EBCA87n, P2 = 0xC2B2AE3D27D4EB4Fn, P3 = 0x165667B19E3779F9n, P4 = 0x85EBCA77C2B2AE63n, P5 = 0x27D4EB2F165667C5n;
  const rotl = (x, r) => ((x << BigInt(r)) | (x >> BigInt(64 - r))) & M;
  const round = (acc, lane) => (rotl((acc + lane * P2) & M, 31) * P1) & M;
  const merge = (acc, v) => (((acc ^ round(0n, v)) * P1) & M) + P4 & M;
  const s0 = BigInt.asUintN(64, BigInt(seed));
  let i = 0, h;
  if (n >= 32) {
    let v1 = (s0 + P1 + P2) & M, v2 = (s0 + P2) & M, v3 = s0, v4 = (s0 - P1) & M;
    for (; i <= n - 32; i += 32) {
      v1 = round(v1, b.readBigUInt64LE(i)); v2 = round(v2, b.readBigUInt64LE(i + 8));
      v3 = round(v3, b.readBigUInt64LE(i + 16)); v4 = round(v4, b.readBigUInt64LE(i + 24));
    }
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M;
    h = merge(h, v1); h = merge(h, v2); h = merge(h, v3); h = merge(h, v4);
  } else h = (s0 + P5) & M;
  h = (h + BigInt(n)) & M;
  for (; i <= n - 8; i += 8) h = ((rotl(h ^ round(0n, b.readBigUInt64LE(i)), 27) * P1) & M) + P4 & M;
  if (i <= n - 4) { h = ((rotl(h ^ ((BigInt(b.readUInt32LE(i)) * P1) & M), 23) * P2) & M) + P3 & M; i += 4; }
  for (; i < n; i++) h = (rotl(h ^ ((BigInt(b[i]) * P5) & M), 11) * P1) & M;
  h = ((h ^ (h >> 33n)) * P2) & M;
  h = ((h ^ (h >> 29n)) * P3) & M;
  return h ^ (h >> 32n);
}
hash.xxHash32 = xxHash32; hash.xxHash64 = xxHash64;

// The applet we translate to is missing. Do NOT fall through to whatever `rg` the
// host happens to have.
//
// Falling through looks helpful and is not: it makes quaude's behaviour depend on
// what is installed, so the same binary searches with ugrep on one machine and
// ripgrep on another, with different ignore rules and different output — a
// difference nothing measures and no one asked for. It also contradicts the
// reason we translate at all: ugrep and bfs are portable to every target quaude
// supports and rg is not, so rg is precisely the thing we cannot build on.
//
// The shell path agrees: the Bash tool's `rg` is quaude's own rg too (rg-entry.cjs,
// grep-native Task 10c), whose refusal with no ugrep is this one (rg-native.cjs's),
// never a host rg; the same two-routes-disagreeing bug fixed in e356a20, one level up,
// stays fixed.
//
// It is a REFUSAL (rg-native.cjs rgRefusal: rc 2, the reason on stderr), not an argv
// that cannot resolve. The unresolvable argv this used to return made the bundle's own
// not-found fallback tell the MODEL "ripgrep not found on PATH. Install it ...", which is
// the one remedy quaude refuses on purpose.
function _rgAppletMissing(cmd, applet, { debug = true } = {}) {
  process.stderr.write(
    `clode: rg needs '${applet}' (set CLODE_${applet.toUpperCase()} or install it); `
    + 'not falling back to a host rg — quaude translates rg to portable applets on purpose\n');
  if (debug) _rgDebug(cmd, `!! needs ${applet}`);
  return { refuse: `quaude answers rg with ${applet}, on purpose, and this host has no ${applet} `
    + `(set CLODE_${applet.toUpperCase()} or install ${applet}); nothing was searched` };
}

// ONE parseable line per rg call the shim sees, whatever the outcome:
//
//   clode rg-debug: <rg argv> => quaude's rg over <ugrep>   answered (rg-native.cjs rgPlan)
//   clode rg-debug: <rg argv> !! needs ugrep                this host has no ugrep
//   clode rg-debug: <rg argv> !! untranslatable <flag>      a flag quaude's rg refuses by name
//
// The verdict used to be printed ONLY on the success path, which made the
// observer (scripts/probe/rg-inventory.mjs) blind on exactly the hosts where
// something was wrong: no ugrep/bfs meant zero lines matched, so the gate saw
// zero calls and blamed upstream for "changing its rg usage" when in truth it
// had observed nothing at all. Every CI runner is such a host. Which rg calls
// upstream MAKES and whether THIS host can translate them are two different
// questions; emitting the argv on all three paths is what lets the gate answer
// them separately instead of conflating them.
function _rgDebug(cmd, verdict) {
  if (!process.env.CLODE_RG_DEBUG) return;
  process.stderr.write(`clode rg-debug: ${cmd.join(' ')} ${verdict}\n`);
}

// --- THE OPTIONS TABLES: Bun's option objects, honoured or refused by name -----------------------------------------
// The bun half of the options census (node-shim's is libexec/node-shim/internal/options.cjs; the ratchet for both is
// test/ci/options-census.test.cjs). For fetch's init, Bun.spawn's and Bun.spawnSync's options and WebSocket's, every key
// native Bun READS (recorded inside native Claude Code's Bun: test/fixtures/options-census-bun-native.json) is
// HONOURED (a row of test/fixtures/options-census-bun-rows.cjs answers as native Bun answered it, recorded in
// test/fixtures/options-census-bun-rows-native.json), REFUSED BY NAME (a thrown, coded error before anything is
// started or sent), or EXEMPT (a short list, each naming its BACKLOG.md entry). `platform` names keys Bun reads only on
// another platform than the recording's; they are honoured or refused here like any other, and not called stale.
// `inert` values ask for nothing (Bun's defaults), so passing them is not refused.
const _BUN_INERT = { verbose: [false], lazy: [false], ipc: [], perMessageDeflate: [false], decompress: [true],
  compress: [false], keepalive: [true] };
const _bunRow = (label) => `row:${label}`;
const BUN_OPTION_TABLES = {
  fetch: {
    honoured: {
      body: _bunRow('fetch.methodHeadersBody'), headers: _bunRow('fetch.methodHeadersBody'), method: _bunRow('fetch.methodHeadersBody'),
      redirect: _bunRow('fetch.redirect'), signal: _bunRow('fetch.signal'), tls: 'tls: the tls census (test/shim/node-shim-tls-options.test.cjs)',
      timeout: _bunRow('fetch.timeout'), decompress: _bunRow('fetch.decompress'), compress: _bunRow('fetch.compress'),
      keepalive: _bunRow('fetch.keepalive'),
      proxy: 'test:shim/fetch-proxy.test.cjs::proxy rows: every row answers under the shim as native Bun answered it',
    },
    refused: {
      unix: 'the engine\'s fetch connects over TCP only (lws); a request to a unix socket cannot be made',
      maxRedirects: 'the engine\'s fetch follows redirects without a cap of its own',
      session: 'the engine\'s fetch has no TLS session reuse to name', protocol: 'the engine\'s fetch speaks HTTP/1.1 only',
      verbose: 'the engine\'s fetch has no request/response trace',
    },
  },
  'Bun.spawn': {
    honoured: {
      cmd: _bunRow('spawn.cwdEnv'), cwd: _bunRow('spawn.cwdEnv'), env: _bunRow('spawn.cwdEnv'), argv0: _bunRow('spawn.argv0'),
      stdin: _bunRow('spawn.stdin'), stdout: _bunRow('spawn.stdout'), stderr: _bunRow('spawn.stdout'), stdio: _bunRow('spawn.stdio'),
      timeout: _bunRow('spawn.timeout'), killSignal: _bunRow('spawn.timeout'), signal: _bunRow('spawn.signal'),
      onExit: _bunRow('spawn.onExit'), detached: _bunRow('spawn.detached'), uid: _bunRow('spawn.uidGid'), gid: _bunRow('spawn.uidGid'),
      lazy: 'false only (inert); true is refused',
    },
    refused: {
      ipc: 'no IPC channel to a child (node-shim fork is absent too)', onDisconnect: 'no IPC channel to disconnect',
      terminal: 'no pseudo-terminal for a child here (Bun.Terminal is not provided)',
      maxBuffer: 'Bun kills the child past maxBuffer at its own chunk granularity; not reproduced here',
      lazy: 'every pipe is read as the child writes it; lazy reading is not offered',
    },
    platform: {
      windowsHide: 'win32: honoured, passed to child_process.spawn', windowsVerbatimArguments: 'win32: honoured, passed to child_process.spawn',
      cgroup: 'linux: refused (no cgroup placement here)',
    },
  },
  'Bun.spawnSync': {
    honoured: {
      cmd: _bunRow('spawnSync.argvCwdEnv'), cwd: _bunRow('spawnSync.argvCwdEnv'), env: _bunRow('spawnSync.argvCwdEnv'),
      argv0: _bunRow('spawnSync.argvCwdEnv'), stdin: _bunRow('spawnSync.stdin'), stdout: _bunRow('spawnSync.stdout'),
      stderr: _bunRow('spawnSync.stdout'), stdio: _bunRow('spawnSync.stdout'), timeout: _bunRow('spawnSync.timeout'),
      killSignal: _bunRow('spawnSync.timeout'), onExit: _bunRow('spawnSync.onExit'),
    },
    refused: {
      detached: 'the synchronous spawn primitive has no detached process group', uid: 'the synchronous spawn primitive cannot change user',
      gid: 'the synchronous spawn primitive cannot change group', signal: 'a synchronous spawn cannot be aborted while it blocks',
      terminal: 'no pseudo-terminal for a child here (Bun.Terminal is not provided)', onDisconnect: 'no IPC channel to disconnect',
      maxBuffer: 'Bun kills the child past maxBuffer at its own chunk granularity; not reproduced here',
    },
    platform: {
      windowsHide: 'win32: honoured, passed to child_process.spawnSync', windowsVerbatimArguments: 'win32: honoured, passed to child_process.spawnSync',
      cgroup: 'linux: refused (no cgroup placement here)',
    },
  },
  WebSocket: {
    honoured: { headers: _bunRow('ws.args'), protocols: _bunRow('ws.args'), protocol: _bunRow('ws.args'),
      tls: 'tls: the tls census (test/shim/node-shim-tls-options.test.cjs)',
      proxy: 'test:shim/fetch-proxy.test.cjs::proxy rows: every row answers under the shim as native Bun answered it' },
    exempt: { perMessageDeflate: 'BACKLOG.md "WebSocket perMessageDeflate is never offered": an offer a server may decline; '
      + 'refusing would fail a connection that works uncompressed' },
  },
};
// Keys refused only on some platforms' engines, so the refusal is per call: cgroup (linux) has nowhere to go.
const _BUN_REFUSED_EVERYWHERE = { cgroup: 'no cgroup placement for a child here' };
// CLODE_SHIM_REFUSAL_LOG: as node-shim's recordRefusal (internal/options.cjs), for bun-shim's refusals
function _bunRecordRefusal(e) {
  const f = process.env.CLODE_SHIM_REFUSAL_LOG;
  if (!f) return;
  try {
    const frames = String(new Error().stack || '').split('\n').slice(2, 8).map((l) => l.trim());
    require('fs').appendFileSync(f, JSON.stringify({ code: e.code, entry: e.entry, option: e.option, pid: process.pid, frames }) + '\n');
  } catch { /* a recorder never changes the outcome */ }
}
function _bunOptionError(entry, key, why) {
  const e = Object.assign(new Error(`clode: ${entry} option '${key}' cannot be applied by this engine (${why}); refusing `
    + 'rather than ignoring it'), { code: 'ERR_CLODE_UNSUPPORTED_OPTION', entry, option: key });
  _bunRecordRefusal(e);
  return e;
}
function _bunRefuse(entry, opts) {
  if (!opts || typeof opts !== 'object') return;
  const t = BUN_OPTION_TABLES[entry];
  const refused = { ...(t.refused || {}), ...(entry.startsWith('Bun.spawn') ? _BUN_REFUSED_EVERYWHERE : {}) };
  for (const [key, why] of Object.entries(refused)) {
    const v = opts[key];
    if (v !== undefined && v !== null && !(_BUN_INERT[key] || []).includes(v)) throw _bunOptionError(entry, key, why);
  }
}

// --- file: Bun.file(pathOrFd), the read side and a spawn target ----------------------------------------------------
// 2.1.337 reaches it at four sites: Linux IDE detection reads /proc/<pid>/cmdline with .slice(0, n).arrayBuffer() once
// fs.statfs('/proc') says procfs (so a statfs that answers turned the old stub into "IDE process detection failed" on
// every Linux turn, CI 47721051216); the Windows sandbox and a frame reader read an fd with .stream(); and the bg
// pty host is spawned with stderr = Bun.file(<breadcrumb path>). Each answer below is native's, measured with the
// preload oracle (test/shim/bun-file.test.cjs keeps the rows): a slice reads [start, end) and stops at EOF, so /proc's
// size-0 files read whole; a negative bound is 0 (native: slice(-6, -1) of a 12-byte file is ""); a missing path
// rejects (or, for stream(), throws at getReader()) with node's ENOENT open error; an fd is read from and left open; size is
// the stat size or 0. `type` (a MIME table) is not provided: no call site reads it.
class BunFile {
  constructor(src, start = 0, end = Infinity) { this._src = src; this._start = start; this._end = end; }
  get name() { return typeof this._src === 'number' ? null : String(this._src); }
  get size() {
    if (this._end !== Infinity) return Math.max(0, this._end - this._start);
    try { return Math.max(0, (typeof this._src === 'number' ? fs.fstatSync(this._src) : fs.statSync(this._src)).size - this._start); } catch (_) { return 0; }
  }
  slice(a, b) {
    const clamp = (x) => (x === undefined ? undefined : Math.max(0, Math.trunc(Number(x)) || 0));
    const s = this._start + (clamp(a) || 0);
    const e = clamp(b) === undefined ? this._end : Math.min(this._end, this._start + clamp(b));
    return new BunFile(this._src, s, Math.max(s, e));
  }
  _open() { return typeof this._src === 'number' ? { fd: this._src, own: false } : { fd: fs.openSync(String(this._src), 'r'), own: true }; }
  _readAll() {
    const { fd, own } = this._open();
    try {
      const parts = []; let pos = this._start; const chunk = Buffer.alloc(65536);
      while (pos < this._end) {
        const want = Math.min(chunk.length, this._end - pos);
        const n = fs.readSync(fd, chunk, 0, want, typeof this._src === 'number' && this._start === 0 && this._end === Infinity ? null : pos);
        if (n <= 0) break;
        parts.push(Buffer.from(chunk.subarray(0, n))); pos += n;
      }
      return Buffer.concat(parts);
    } finally { if (own) fs.closeSync(fd); }
  }
  async bytes() { const b = this._readAll(); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); }
  async arrayBuffer() { const b = this._readAll(); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
  async text() { return this._readAll().toString('utf8'); }
  async json() { return JSON.parse(this._readAll().toString('utf8')); }
  async exists() { if (typeof this._src === 'number') return true; try { fs.statSync(String(this._src)); return true; } catch (_) { return false; } }
  // The file opens at getReader() (native: stream() of a missing path returns; its getReader() throws ENOENT).
  stream() {
    const self = this;
    let fd, own, opened = false, closed = false;
    const open = () => { if (!opened) { ({ fd, own } = self._open()); opened = true; } };
    const byPos = !(typeof this._src === 'number' && this._start === 0 && this._end === Infinity);
    let pos = this._start;
    const end = this._end;
    const close = () => { if (opened && !closed) { closed = true; if (own) try { fs.closeSync(fd); } catch (_) { /* already gone */ } } };
    const rs = new ReadableStream({
      pull(c) {
        open();
        return new Promise((resolve) => {
          const want = Math.min(65536, end - pos);
          if (want <= 0) { close(); c.close(); resolve(); return; }
          fs.read(fd, Buffer.alloc(want), 0, want, byPos ? pos : null, (err, n, buf) => {
            if (err) { close(); c.error(err); }
            else if (n === 0) { close(); c.close(); }
            else { pos += n; c.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, n)); }
            resolve();
          });
        });
      },
      cancel() { close(); },
    }, { highWaterMark: 0 });
    const getReader = rs.getReader;
    rs.getReader = function (...a) { open(); return getReader.apply(this, a); };
    return rs;
  }
}
function file(src) {
  if (src instanceof URL) src = require('url').fileURLToPath(src);
  if (typeof src !== 'number' && typeof src !== 'string') throw new TypeError('Expected a path, file descriptor or URL');
  return new BunFile(src);
}

// Bun's stdio values -> child_process's, for slot i (0 stdin, 1 stdout, 2 stderr). Bun: 'pipe' | 'inherit' | 'ignore' |
// null (ignore) | a file descriptor number | a Bun.file; stdin also takes the bytes to feed it (a TypedArray,
// ArrayBuffer, Blob, Response, Request or ReadableStream). Undefined is the slot's default. Anything else is Bun's
// TypeError.
function _bunStdio(entry, v, i, dflt) {
  if (v === undefined) v = dflt;
  if (v === null) return { node: 'ignore' };
  if (v === 'pipe' || v === 'inherit' || v === 'ignore') return { node: v };
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return { node: v };
  if (i === 0 && typeof v === 'object') {
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return { node: 'pipe', feed: v };
    if (typeof v.arrayBuffer === 'function' || typeof v.getReader === 'function') return { node: 'pipe', feed: v };
  }
  // A Bun.file target: native opens a path for writing WITHOUT truncating (O_WRONLY|O_CREAT, 0666 & ~umask: measured,
  // 2.1.337 — the bytes past what the child writes stay), or for reading as stdin; an fd is handed over as is.
  if (v instanceof BunFile) {
    if (typeof v._src === 'number') return { node: v._src };
    const flags = i === 0 ? fs.constants.O_RDONLY : (fs.constants.O_WRONLY | fs.constants.O_CREAT);
    return { node: fs.openSync(String(v._src), flags, 0o666), opened: true };
  }
  throw new TypeError("stdio must be an array of 'inherit', 'pipe', 'ignore', Bun.file(pathOrFd), number, or null");
}
// A Bun.file target that cannot be opened fails the spawn as native's does: `ENOENT: no such file or directory,
// posix_spawn '<exe>'`, code/errno/syscall set (measured, 2.1.337; upstream's bg pty host reads the code).
function _bunStdioAll(entry, opts, defaults, exe) {
  const slots = Array.isArray(opts.stdio) ? opts.stdio : [opts.stdin, opts.stdout, opts.stderr];
  if (Array.isArray(opts.stdio) && opts.stdio.length > 3) throw _bunOptionError(entry, 'stdio', 'only stdin, stdout and stderr are wired; extra descriptors are not');
  const out = [];
  try {
    for (const i of [0, 1, 2]) out.push(_bunStdio(entry, slots[i], i, defaults[i]));
  } catch (e) {
    _bunStdioClose(out);
    if (e && typeof e.code === 'string' && e.syscall === 'open') {
      const err = new Error(`${e.code}: ${String(e.message).replace(/^[A-Z]+: /, '').replace(/, open .*$/, '')}, posix_spawn '${exe}'`);
      Object.assign(err, { code: e.code, errno: e.errno, syscall: 'posix_spawn', path: exe });
      throw err;
    }
    throw e;
  }
  return out;
}
// The parent's copy of an fd it opened for a Bun.file target, closed once the child has it (or the spawn failed).
function _bunStdioClose(stdio) { for (const x of stdio) if (x && x.opened) try { fs.closeSync(x.node); } catch (_) { /* gone */ } }
async function _bunFeedBytes(feed) {
  if (ArrayBuffer.isView(feed)) return Buffer.from(feed.buffer, feed.byteOffset, feed.byteLength);
  if (feed instanceof ArrayBuffer) return Buffer.from(new Uint8Array(feed));
  if (typeof feed.arrayBuffer === 'function') return Buffer.from(new Uint8Array(await feed.arrayBuffer()));
  const chunks = []; const reader = feed.getReader();
  for (;;) { const { value, done } = await reader.read(); if (done) break; chunks.push(Buffer.from(value)); }
  return Buffer.concat(chunks);
}
function _bunAbortError() {
  const e = new Error('The operation was aborted.'); e.name = 'AbortError'; e.code = 20; return e;
}
const _SIGNUM = (() => { try { return require('os').constants.signals || {}; } catch (_) { return {}; } })();

// --- spawn: Bun.spawn -> Node child_process, every option honoured or refused (BUN_OPTION_TABLES above) ---
function spawn(cmdOrOpts, maybeOpts){
  let cmd, opts;
  if (Array.isArray(cmdOrOpts)) { cmd = cmdOrOpts; opts = maybeOpts||{}; }
  else { opts = cmdOrOpts||{}; cmd = opts.cmd; }
  _bunRefuse('Bun.spawn', opts);
  // Bun's defaults: stdin ignored, stdout piped, stderr inherited (measured, native 2.1.330)
  const stdio = _bunStdioAll('Bun.spawn', opts, ['ignore', 'pipe', 'inherit'], cmd && cmd[0]);
  // an already-aborted signal: Bun throws the AbortError and starts nothing
  if (opts.signal && opts.signal.aborted) { _bunStdioClose(stdio); throw _bunAbortError(); }
  const exe = cmd[0];
  // rg is never looked up: cp.spawn (wrapped above) answers it with quaude's rg, whether
  // or not the host has one.
  const isRg = _rgNative.isRgExe(exe);
  const env = opts.env || process.env;
  // Bun resolves the executable synchronously and THROWS if it isn't found, so
  // the cli's try/catch fallbacks engage. Node's cp.spawn instead emits an async
  // 'error' and never 'exit' — which makes `await proc.exited` hang FOREVER and
  // (with no 'error' listener) crashes the process. This froze the interactive
  // TUI when it spawned `rg` (ripgrep, bundled in the native binary) and rg was
  // absent from the host PATH. Match Bun: throw synchronously on a missing exe.
  // The executable is looked up the way Bun.which (below) looks it up, so the two cannot disagree: a bare name on
  // PATH, a pathed one (on win32 a backslash or drive letter counts, as node decides it; `C:\tools\ugrep.exe` is
  // not hunted for inside every PATH entry) as itself or any extension spelling of it.
  if (isRg) {
    // answered by quaude's rg, below; nothing to find
  } else if (exe && !which(exe, { PATH: env.PATH, PATHEXT: env.PATHEXT })) {
    _bunStdioClose(stdio);
    throw new Error(_pathLookup.isPathed(exe, process.platform)
      ? `Executable not found: "${exe}"` : `Executable not found in $PATH: "${exe}"`);
  }
  const spawnOpts = { cwd: opts.cwd, env, stdio: stdio.map((x) => x.node) };
  for (const k of ['argv0', 'detached', 'uid', 'gid', 'timeout', 'killSignal', 'signal', 'windowsHide', 'windowsVerbatimArguments']) {
    if (opts[k] !== undefined && opts[k] !== null) spawnOpts[k] = opts[k];
  }
  let child;
  try { child = cp.spawn(exe, cmd.slice(1), spawnOpts); } finally { _bunStdioClose(stdio); }
  child.on('error', () => {});   // a failure reaches the caller through exited; an abort is its AbortError, already handled
  if (stdio[0].feed !== undefined && child.stdin) {
    _bunFeedBytes(stdio[0].feed).then((b) => child.stdin.end(b), () => child.stdin.end());
  }
  let proc;
  // Resolve exited on BOTH 'exit' and 'error' so a late spawn failure can never hang an awaiter. Bun's value: the
  // exit code, or 128 + the signal's number when a signal ended the child.
  const exited = new Promise((res)=>{
    let done = false; const fin = (c)=>{ if(!done){ done=true; res(c); } };
    child.on('exit', (code, sig)=>{
      fin(code !== null && code !== undefined ? code : (sig && _SIGNUM[sig] ? 128 + _SIGNUM[sig] : 1));
      if (typeof opts.onExit === 'function') { try { opts.onExit(proc, code, sig, undefined); } catch (_) { /* Bun ignores it too */ } }
    });
    // a failure to start ends it; an abort (signal) is followed by the child's own exit, which carries the signal
    child.on('error', (e)=>{ if (!(e && e.name === 'AbortError')) fin(1); });
  });
  // a slot that is not piped is undefined on the Bun object, as in Bun
  const piped = (i, s) => (stdio[i].node === 'pipe' ? s : undefined);
  proc = {
    pid: child.pid, stdin: stdio[0].feed !== undefined ? undefined : piped(0, child.stdin), stdout: piped(1, child.stdout),
    stderr: piped(2, child.stderr),
    exited, kill: (s)=>child.kill(s), get exitCode(){ return child.exitCode; },
    get signalCode(){ return child.signalCode; }, get killed(){ return !!child.killed; },
    ref(){}, unref(){ child.unref(); },
  };
  return proc;
}
// rg needs nothing here: cp.spawnSync (wrapped above) answers it with quaude's rg.
// Bun.spawnSync: Bun's defaults are stdin ignored, stdout and stderr piped (and returned); a slot not piped is undefined
// in the result. onExit is read and never called by Bun's spawnSync (measured, native 2.1.330), so not here either.
spawn.sync = function(cmdOrOpts, maybeOpts){
  let cmd, opts;
  if (Array.isArray(cmdOrOpts)) { cmd = cmdOrOpts; opts = maybeOpts || {}; }
  else { opts = cmdOrOpts || {}; cmd = opts.cmd; }
  _bunRefuse('Bun.spawnSync', opts);
  const stdio = _bunStdioAll('Bun.spawnSync', opts, ['ignore', 'pipe', 'pipe'], cmd && cmd[0]);
  let input;
  if (stdio[0].feed !== undefined) {
    const f = stdio[0].feed;
    if (ArrayBuffer.isView(f)) input = Buffer.from(f.buffer, f.byteOffset, f.byteLength);
    else if (f instanceof ArrayBuffer) input = Buffer.from(new Uint8Array(f));
    else { _bunStdioClose(stdio); throw _bunOptionError('Bun.spawnSync', 'stdin', 'a Blob/Response/stream cannot be read synchronously here; pass its bytes'); }
  }
  if (stdio[0].node === 'pipe' && input === undefined) stdio[0].node = 'ignore';   // nothing to write: Bun gives EOF
  const o = { encoding: 'buffer', stdio: stdio.map((x) => x.node), maxBuffer: Infinity };
  if (input !== undefined) o.input = input;
  for (const k of ['cwd', 'env', 'argv0', 'timeout', 'killSignal', 'windowsHide', 'windowsVerbatimArguments']) {
    if (opts[k] !== undefined && opts[k] !== null) o[k] = opts[k];
  }
  let r;
  try { r = cp.spawnSync(cmd[0], cmd.slice(1), o); } finally { _bunStdioClose(stdio); }
  const out = {
    exitCode: r.signal ? null : (r.status ?? (r.error ? 1 : 0)),
    stdout: stdio[1].node === 'pipe' ? (r.stdout || Buffer.alloc(0)) : undefined,
    stderr: stdio[2].node === 'pipe' ? (r.stderr || Buffer.alloc(0)) : undefined,
    success: r.status === 0 && !r.signal, pid: r.pid,
  };
  if (r.signal) out.signalCode = r.signal;
  if (r.error && r.error.code === 'ETIMEDOUT') out.exitedDueToTimeout = true;
  return out;
};

// Bun.which: first executable named `bin` on PATH, or null. libexec/path-lookup.cjs's lookPath, the one PATH search
// (it travels beside this file, a companion like unicode-text.cjs), so Bun.which, Bun.spawn's pre-check, rg-entry's
// ugrep, clode's findTool and the node-shim's spawn all answer from one rule: a regular file, executable off Windows (a
// +x DIRECTORY no longer counts, as it never could be spawned), never X_OK on win32 (under tjs the CRT's _access
// rejects mode 1 for every path: path-lookup.cjs's header), quoted win32 PATH entries unquoted as libuv does.
//
// Two named divergences from node's search, win32-only, both what this function already did:
//   pathext: true      — Bun.which answers "is the tool installed", and on Windows an executable is ugrep.exe or a
//                        bfs.cmd shim; the bare-name walk this once did matched NOTHING, and every caller read that
//                        null as "the applet is not installed" (_rgAppletMissing) with ugrep sitting on PATH. The
//                        returned path KEEPS its extension, because the spawn that follows needs it.
//   windowsCwd: false  — Windows would search the current directory first; CWD-on-PATH is a footgun we decline.
//
// isWin/isExec/PATHEXT are injectable seams, not options the bundle passes: they are how the win32 behaviour is
// tested from a Mac (test/shim/bun-shim-which.test.cjs).
function which(bin, opts){
  // rg is quaude's own, never the host's: one absolute path (RG_PATH, above), and that path answers itself (the
  // sandbox's dependency check asks Bun.which(<its rg command>)).
  if (bin === 'rg' || bin === RG_PATH) return RG_PATH;
  const o = opts || {};
  const isWin = (o.isWin === undefined) ? (process.platform === 'win32') : !!o.isWin;
  const env = { PATH: o.PATH || process.env.PATH, PATHEXT: o.PATHEXT === undefined ? process.env.PATHEXT : o.PATHEXT };
  return _pathLookup.lookPath(bin, {
    env, platform: isWin ? 'win32' : 'posix', pathext: true, windowsCwd: false,
    isExec: o.isExec || ((p) => _pathLookup.isExecutableFile(p, { isWin })),
  });
}

// --- semver: backed by the npm `semver` package; fail loud if absent. (The old
// in-house numeric comparator is gone -- npm semver owns correctness, including the
// "2.1.179 > 2.1.70" Remote Control gate the original string fallback broke.) ---
let _semver; try { _semver = require('semver'); } catch(_){}
const semver = {
  satisfies: (v,r)=> _semver ? _semver.satisfies(v,r) : _extFatal(_extMissing('semver', 'version checks')),
  order: (a,b)=> _semver ? _semver.compare(a,b) : _extFatal(_extMissing('semver', 'version checks')),
};
if (!_semver) semver.__bunShimStub = true;

function JSONL(text){ return String(text).split('\n').filter(Boolean).map(l=>JSON.parse(l)); }

// Bun.YAML is backed by the npm `yaml` dep (the same ext-dep seam as `ws`). The
// bundle uses it only at feature time (skill/command/memory frontmatter) and wraps
// many parse() calls in try/catch — so a plain throw is SWALLOWED and the user never
// learns why frontmatter broke. Fail loud at point-of-use: write the actionable
// message to fd 2 ONCE (survives the caller's catch), then throw CLODE_YAML_MISSING
// so each item can still degrade per-feature. Not exit (unlike ws) — yaml is
// point-of-use, not startup-critical. Args are forwarded verbatim so Bun's
// `YAML.stringify(value, replacer, space)` reaches the real module intact.
let _yaml; try { _yaml = require('yaml'); } catch(_){}
const YAML_MISSING =
  "clode: YAML features (skill/command/memory frontmatter) need the npm 'yaml' " +
  "package, which isn't installed.\n" +
  "       Install it with the same Node as clode:  npm install -g yaml\n" +
  "       (or point NODE_PATH at a node_modules dir that has it).";
let _yamlWarned = false;
function _yamlFatal(){
  if (!_yamlWarned) { _yamlWarned = true; try { fs.writeSync(2, '\n' + YAML_MISSING + '\n'); } catch(_){} }
  const e = new Error(YAML_MISSING); e.code = 'CLODE_YAML_MISSING'; throw e;
}
const YAML = {
  parse: (...a)=> _yaml ? _yaml.parse(...a) : _yamlFatal(),
  stringify: (...a)=> _yaml ? _yaml.stringify(...a) : _yamlFatal(),
};
// Without `yaml`, Bun.YAML is a fail-loud stub, not a real implementation — tag it
// so inspect-claude-bundle's coverage reports it honestly (stubbed, not implemented).
if (!_yaml) YAML.__bunShimStub = true;


// --- Bun.ant.CellSegmenter -------------------------------------------------
// Upstream 2.1.278 moved Ink's screen model onto a NATIVE grapheme->cell
// segmenter that exists only inside Anthropic's private Bun build. Unlike every
// other Bun.ant member (see the note beside `spawnSync`), absence is NOT an
// acceptable answer: `class Mf { native = vs(qot) }` constructs it from a
// class-field initialiser with no flag and no fallback, so without it every
// frame throws out of onRender and quaude paints a blank screen.
//
// THE CALLER IS THE SPEC. The whole contract is derived in
// BACKLOG.md from the three call sites that exist in the 1958-module bundle
// (`Mf.native`, the `A0 ??= vs([])` singleton `px()` uses only for setCell, and
// `Mf.resetNative()`), and it separates what the caller OBSERVES from what it
// never looks at. What it never looks at, we choose. In particular:
//   - how cells[2i] encodes a grapheme is ours (any index into our own
//     `graphemes`), because only our own paint() reads it back;
//   - whether a wide grapheme takes one scratch cell or two is ours, because
//     width() SUMS advances and nothing counts cells per grapheme. We use ONE
//     cell carrying the full advance, and paint() emits the spacer.
//
// What IS observed, and must match native exactly:
//   scratch cells[2i+1]:  bits 0-7 advance columns, bit 8 "this is a TAB"
//                         (advance is tabWidth - col%tabWidth), bits 10+ run index
//   runs[2j] / runs[2j+1]: index into sgrKeys/sgrCloseKeys, index into uris,
//                         with 0 RESERVED in both ("no style" / "no hyperlink")
//   the pools:            live, indexable, append-only JS arrays of strings whose
//                         indices are stable for the life of the instance (the
//                         caller memoises styleIds[i]/linkIds[i] across frames)
//   paint()/setCell() return: a double packing
//                         endColumn | damageX1<<20 | damageX2<<36
//   every screen cell written: BOTH slots, char index and packed word.
//
// SCOPE, STATED SO IT IS MEASURABLE RATHER THAN SILENT. Phases 1 and 2 built the
// contract above; phase 3 made the TEXT native's, and phase 4 its LINKS:
//   - CLUSTERS AND WIDTHS are native CellSegmenter's own, from the ONE
//     implementation in unicode-text.cjs (its `bun-cell` profile, NOT the UAX #29
//     that Intl.Segmenter follows: native's two clusterers disagree), together
//     with the layers native runs around its clusterer, stated there once: the
//     ESCAPE LAYER (ESC and the six C1 introducers, taken out before clustering, so
//     a cluster can span an escape), and the CELL rules (TAB, no cell for a
//     zero-width cluster, 255 saturation, `substitute`). Judged against native
//     2.1.278 over every code point, every escape-parser state, emoji-test and the
//     bundle's own literals by test/fidelity/text-differential.test.cjs.
//   - STYLES are native's too: which SGR opens, closes and replaces what, how each
//     style is spelled and in what order the run's key lists them are unicode-text.cjs's
//     SGR- and CELL-SGR rules, judged by the same gate on the style the caller PAINTS
//     (each cell's key through its own ansiCodes()/SC filter, close codes included).
//   - HYPERLINKS are native's too: which OSC is a link is unicode-text.cjs's OSC-8
//     rule (the one Bun.sliceAnsi's SLICE-LINKS reads as well), and which cell takes
//     it, what `uris` holds and when a URI is interned is CELL-LINK. Judged by the
//     same gate on the link the caller PAINTS (each cell's run's uris entry, as
//     runWords() reads it), and on the screen by the frame gate's link scene
//     (test/fidelity/interactive-frame-diff.test.cjs, tui-reply-hyperlinks).
//   - PAINT() AND SETCELL() are native's too (phase 5): every screen cell they write and
//     every packed triple they return, damage included, by the rules stated at paint()
//     below, judged against native by test/fidelity/paint-differential.test.cjs.
// What is still NOT native's is named in BACKLOG.md's CellSegmenter section (phase 5:
// the stateful surfaces; phase 6: `reordered`, and performance).

// Pool interning. The pools are ARRAYS because the caller indexes and .length
// them directly; the Map beside each is ours and never escapes.
function _csIntern(pool, index, s) {
  let i = index.get(s);
  if (i === undefined) { i = pool.length; pool.push(s); index.set(s, i); }
  return i;
}

// PAINT-DAMAGE's x1 when nothing was written: the largest value its 16 bits hold.
const _CS_NO_DAMAGE_X1 = 65535;

class _CellSegmenter {
  constructor(options) {
    const o = options || {};
    const s = o.screen || {};
    // ambiguousIsNarrow picks the width of East Asian Ambiguous code points (and of
    // U+FFFD for a substituted one). The bundle only ever passes `true` and never
    // re-reads it; the text differential judges both settings' widths.
    this.ambiguousIsNarrow = o.ambiguousIsNarrow !== false;
    this.widthMask = s.widthMask === undefined ? 3 : s.widthMask;
    this.narrow = s.narrow === undefined ? 0 : s.narrow;
    this.wide = s.wide === undefined ? 1 : s.wide;
    this.spacerTail = s.spacerTail === undefined ? 2 : s.spacerTail;
    // spacerHead (3) is what native paints in place of a wide cluster that does not
    // fit before the right edge (PAINT-EDGE-WIDE, measured 2026-09-25). The bundle's
    // readers treat 2 and 3 alike and Yd's blit fixups test only for 2, but the screen
    // is judged cell by cell against native, so 3 is written exactly where native
    // writes it.
    this.spacerHead = s.spacerHead === undefined ? 3 : s.spacerHead;
    this.emptyCharIndex = s.emptyCharIndex === undefined ? 0 : s.emptyCharIndex;
    this.spacerCharIndex = s.spacerCharIndex === undefined ? 1 : s.spacerCharIndex;
    this.emptyWord = s.emptyWord === undefined ? 0 : s.emptyWord;
    this.tabWidth = s.tabWidth === undefined ? 8 : s.tabWidth;

    // `substitute` is a list of codepoint RANGES shown as U+FFFD — the bidi
    // controls (ALM, LRE..RLO/PDF, LRI..PDI). The module's own JS twin Ec()
    // replaces exactly those. px()'s singleton passes [], i.e. no substitution.
    // A substituted code point also STANDS ALONE (no Prepend takes it, no mark
    // joins it): CELL-SUBSTITUTE in unicode-text.cjs, measured.
    this.substitute = [];
    if (Array.isArray(o.substitute)) {
      for (const r of o.substitute) {
        if (Array.isArray(r) && r.length >= 2) this.substitute.push([r[0], r[1]]);
      }
    }

    // The four pools the caller holds references to. They must be the SAME
    // objects for the life of the instance and must grow IN PLACE: the caller
    // caches them in fields and re-reads them only in its constructor and in
    // resetNative(), which builds a whole new segmenter.
    //
    // Index 0 is RESERVED in sgrKeys/sgrCloseKeys ("no style": ansiCodes(0)
    // short-circuits without reading sgrKeys[0], and styleId(0) is the
    // cached-style sentinel) and in uris ("no hyperlink": the caller skips
    // interning when runs[2j+1] === 0). `graphemes` reserves nothing.
    this.graphemes = [];
    this.sgrKeys = [''];
    this.sgrCloseKeys = [''];
    this.uris = [''];
    this._gIndex = new Map();
    this._sgrIndex = new Map([['', 0]]);
    this._uriIndex = new Map([['', 0]]);
    // The damage span of the paint() or setCell() in progress (PAINT-DAMAGE).
    this._dx1 = _CS_NO_DAMAGE_X1;
    this._dx2 = 0;
  }

  // The style key for the styles in force: their NUL-joined open spellings and the
  // parallel NUL-joined close codes, in their order. What the styles are, how they are
  // spelled and in what order they stand is CELL-SGR in unicode-text.cjs (measured
  // against native); ORDER IS OBSERVED (the caller interns the decoded list and the
  // interned identity is order-sensitive) and so are the close codes (compared by
  // identity against its fixed set; a wrong one is not cosmetic: `sx` and
  // withSelectionBg filter on 49m/27m, so it changes selection highlighting), and the
  // caller's ansiCodes() paints only the entries its SC regex accepts, so an entry SC
  // refuses still takes its attribute's place: native's own `ESC[4:3m` after `ESC[4m`
  // leaves the cell NOT underlined, and so does ours.
  _sgrIndexOf(styles) {
    if (styles.length === 0) return 0;
    let open = styles[0].open, close = styles[0].close;
    for (let i = 1; i < styles.length; i++) {
      open += '\x00' + styles[i].open;
      close += '\x00' + styles[i].close;
    }
    let i = this._sgrIndex.get(open);
    if (i === undefined) {
      i = this.sgrKeys.length;
      this.sgrKeys.push(open);
      this.sgrCloseKeys.push(close);
      this._sgrIndex.set(open, i);
    }
    return i;
  }

  // segment(text, cells, runs, reordered) -> cellCount, or -needed to grow.
  //
  // The caller reallocates BOTH buffers to 2*max(-u, oldLength) ints and calls
  // again exactly ONCE — it does not loop — so the negative value has to
  // guarantee the retry succeeds. -cellCount is sufficient and minimal;
  // anything smaller is a silent screen corruption, not an error.
  //
  // `reordered` is the caller's xf(), true only under Windows Terminal and
  // VS Code's terminal. We never reorder, so we ignore it: when it is true the
  // caller merely stops assuming run indices are monotonic and scans all cells
  // for the max, which costs correctness nothing.
  segment(text, cells, runs, _reordered) {
    const cap = cells.length >>> 1;
    const runCap = runs.length >>> 1;
    const str = typeof text === 'string' ? text : String(text == null ? '' : text);

    const styles = [];         // the styles in force, in order (CELL-SGR)
    let sgrIdx = 0;            // index into sgrKeys for `styles`
    let uriIdx = 0;            // index into uris; 0 = no hyperlink (see SCOPE)
    let runIdx = -1;           // last emitted run
    let runSgr = -1, runUri = -1;
    let count = 0;             // scratch cells needed (written while <= capacity)
    let runCount = 0;
    let overflow = false;

    const emit = (graphemeIdx, word) => {
      if (runIdx < 0 || runSgr !== sgrIdx || runUri !== uriIdx) {
        if (runCount >= runCap) overflow = true;
        else { runs[runCount * 2] = sgrIdx; runs[runCount * 2 + 1] = uriIdx; }
        runIdx = runCount++;
        runSgr = sgrIdx; runUri = uriIdx;
      }
      if (count >= cap) overflow = true;
      else { cells[count * 2] = graphemeIdx; cells[count * 2 + 1] = word | (runIdx << 10); }
      count++;
    };

    // THE TEXT IS unicode-text.cjs's, stated there once: its escape layer takes ESC
    // and the C1 introducers' sequences out, and its cells are native's bun-cell
    // clusters with the TAB, zero-width, 255-saturation and substitute rules. What is
    // left here is the caller's encoding. A cell's style and link are the ones in force
    // where its cluster STARTS — a cluster can span an escape (measured: `e ESC[1m
    // U+0301 x` is `e U+0301` unstyled, then `x` bold; the same for a link) — so a
    // sequence applies before the first cell whose cluster starts at or after it.
    const { text: visible, sequences } = _ut.escapeLayer(str);
    const apply = (q) => {
      // An SGR: a CSI that ENDED at `m` and met nothing it could not hold (an ignored CSI
      // is consumed and never applied: ESCAPE-LAYER). What it does is CELL-SGR's.
      if (q.kind === 'csi' && q.final === 'm' && !q.ignored) { _ut.cellSgr(styles, q.params); sgrIdx = this._sgrIndexOf(styles); }
      // A hyperlink: which OSC is one is OSC-8's, what it does CELL-LINK's. Its URI is
      // interned as it is read; '' (a close) is index 0, no link.
      else if (q.kind === 'osc') {
        const uri = _ut.oscLink(q.params, q.final);
        if (uri !== null) uriIdx = _csIntern(this.uris, this._uriIndex, uri);
      }
    };
    let next = 0;
    _ut.forEachCell(visible, this.ambiguousIsNarrow, this.substitute, (g, advance, tab, at) => {
      for (; next < sequences.length && sequences[next].at <= at; next++) apply(sequences[next]);
      // TAB: bit 8 says "advance is tabWidth - col%tabWidth", which only the
      // consumer (width(), or our paint()) can resolve because it depends on the
      // column. The low advance bits are unread for a tab; keep them 0.
      emit(_csIntern(this.graphemes, this._gIndex, g), tab ? 256 : advance);
    });
    // After the last cell: native still interns the URI of a link it reads there
    // (CELL-LINK), but no style key, because native keys only a style a cell has. This
    // shim does not match that mid-string: apply() interns every intermediate style as it
    // applies it (`ESC[1m ESC[0m a` leaves two keys, native one). A recorded divergence:
    // BACKLOG.md, `Bun.ant.CellSegmenter` section, "Style keys for styles no cell has".
    for (; next < sequences.length; next++) if (sequences[next].kind === 'osc') apply(sequences[next]);

    if (overflow) return -count;
    return count;
  }

  // paint(screenCells, screenWidth, x, y, segCells, count, _unused, charIndices,
  //       runWords) -> endColumn | damageX1<<20 | damageX2<<36
  //
  // The 7th argument is ALWAYS undefined at the only call site, so its meaning
  // is unobservable; recorded as a freedom rather than a mystery.
  //
  // CLIPPING IS PAINT'S JOB: the caller passes an x that may exceed the screen
  // width and the full cell count regardless of how much fits.
  //
  // WHAT IT WRITES AND RETURNS IS NATIVE'S, measured against native 2.1.278 (Bun 1.4.3,
  // 2026-09-25) over scripts/lib/paint-corpus.cjs by test/fidelity/paint-differential.test.cjs,
  // every screen cell and every packed triple, damage included: the bundle repaints only
  // inside the damage it is told, so a rect narrower than native's leaves a stale cell for a
  // frame. Each rule below is pinned by a same-named test in
  // test/shim/bun-shim-cell-segmenter.test.cjs. Every measurement agrees with the JS painter
  // native replaced (2.1.251's line writer: a tab's blanks, the spacerHead at the edge;
  // over its one-cell writer: the clean-up of a split wide cluster), with the damage of
  // every cell written; that one-cell writer is _csWrite() here, and is setCell() too.
  paint(screenCells, screenWidth, x, y, segCells, count, _unused, charIndices, runWords) {
    this._dx1 = _CS_NO_DAMAGE_X1; this._dx2 = 0;
    let col = x;
    for (let i = 0; i < count; i++) {
      const w = segCells[(i << 1) + 1];
      if ((w & 256) !== 0) {
        // PAINT-TAB (rule): a tab writes blank cells (emptyCharIndex, emptyWord: no style, no
        //   link) up to its stop, tabWidth - col % tabWidth on with the remainder truncated as
        //   JS truncates it (so from a column left of the screen the stop is further), and never
        //   past the right edge, where it advances nothing.
        const stop = col + this.tabWidth - (col % this.tabWidth);
        for (; col < stop && col < screenWidth; col++) {
          this._csWrite(screenCells, screenWidth, y, col, this.emptyCharIndex, this.emptyWord);
        }
        continue;
      }
      const adv = w & 255;
      if (adv === 0) continue;               // zero-width: no cell of its own
      if (adv >= 2 && col + adv > screenWidth) {
        // PAINT-EDGE-WIDE (rule): a cluster wider than 1 that does not fit before the right
        //   edge paints one spacerHead cell (emptyCharIndex, emptyWord) and advances 1, past the
        //   edge as well, where it writes nothing.
        this._csWrite(screenCells, screenWidth, y, col, this.emptyCharIndex, this.emptyWord | this.spacerHead);
        col++;
        continue;
      }
      const word = runWords[w >>> 10];
      this._csWrite(screenCells, screenWidth, y, col, charIndices[segCells[i << 1]],
        word | (adv >= 2 ? this.wide : this.narrow));
      // PAINT-SPACERS (rule): a cluster wider than 2 writes its columns after the second as
      //   spacerTail cells carrying the run's word, its style and link.
      for (let k = 2; k < adv; k++) {
        this._csWrite(screenCells, screenWidth, y, col + k, this.spacerCharIndex, word | this.spacerTail);
      }
      col += adv;
    }
    // PAINT-END (rule): paint's end column is x plus the advance of every cell as the rules
    //   above paint it, whether or not it was written.
    return _csPack(col, this._dx1, this._dx2);
  }

  // setCell(screenCells, screenWidth, x, y, charIndex, word) -> the same packed
  // triple, of which only the damage half is read. The word arrives ALREADY
  // PACKED, width bits included: setCell segments nothing and touches no pool.
  // It is paint()'s one-cell writer on its own (measured): the word is written as
  // given, and a wide one splits and spaces exactly as a painted one does.
  setCell(screenCells, screenWidth, x, y, charIndex, word) {
    this._dx1 = _CS_NO_DAMAGE_X1; this._dx2 = 0;
    this._csWrite(screenCells, screenWidth, y, x, charIndex, word);
    // SETCELL-END (rule): setCell's end column is x + 1, on the screen or off it, whatever the
    //   word's width.
    return _csPack(x + 1, this._dx1, this._dx2);
  }

  // Write one screen cell as native does, and count its damage: every cell paint()
  // writes, and setCell().
  _csWrite(cells, width, y, c, charIndex, word) {
    // SCREEN-BOUNDS (rule): only a column in [0, width) of a row in [0, height) is written,
    //   the height being the screen array's own (cells.length / 2 / width), and a wide cell
    //   that is not written writes no spacer either.
    if (c < 0 || c >= width || y < 0 || (y + 1) * width * 2 > cells.length) return;
    const k = (y * width + c) << 1, m = this.widthMask;
    const was = cells[k + 1] & m, now = word & m;
    // SCREEN-ORPHANS (rule): a write that splits a wide cluster clears the half it leaves to
    //   an empty cell (emptyCharIndex, emptyWord): the spacerTail right of a head overwritten
    //   by anything but a head, the head left of a spacerTail overwritten by anything but a
    //   spacerTail, and the spacerTail of a head that a wide cell's own spacer lands on.
    if (was === this.wide && now !== this.wide && c + 1 < width
        && (cells[k + 3] & m) === this.spacerTail) this._csClear(cells, k + 2, c + 1);
    if (was === this.spacerTail && now !== this.spacerTail && c > 0
        && (cells[k - 1] & m) === this.wide) this._csClear(cells, k - 2, c - 1);
    cells[k] = charIndex;
    cells[k + 1] = word;
    this._csDamage(c);
    if (now !== this.wide || c + 1 >= width) return;
    if ((cells[k + 3] & m) === this.wide && c + 2 < width
        && (cells[k + 5] & m) === this.spacerTail) this._csClear(cells, k + 4, c + 2);
    // SCREEN-SPACER (rule): a wide cell takes the next column, when it is on the screen, as a
    //   spacerTail cell with emptyWord (no style, no link). spacerTail (2) is the ONLY spelling
    //   of "second half of a wide cluster": Yd()'s blit fixups test for width===1 followed by
    //   width===2, so any other spelling corrupts clipped blits.
    cells[k + 2] = this.spacerCharIndex;
    cells[k + 3] = this.emptyWord | this.spacerTail;
    this._csDamage(c + 1);
  }

  _csClear(cells, k, c) {
    cells[k] = this.emptyCharIndex;
    cells[k + 1] = this.emptyWord;
    this._csDamage(c);
  }

  // PAINT-DAMAGE (rule): the damage paint() and setCell() return spans every column they
  //   wrote, a write of the value already there and a cell SCREEN-ORPHANS clears included,
  //   and with none written is x1 = 65535, x2 = 0.
  _csDamage(c) {
    if (c < this._dx1) this._dx1 = c;
    if (c + 1 > this._dx2) this._dx2 = c + 1;
  }
}

// endColumn (bits 0-19) | damageX1 (bits 20-35) | damageX2 (bits 36+), as a double.
// PACK-END (rule): the end column saturates into the 20 bits the caller reads as
//   `m % 1048576`, 0 below and 1048575 above.
function _csPack(endCol, x1, x2) {
  const e = endCol < 0 ? 0 : (endCol > 0xfffff ? 0xfffff : endCol);
  return e + (x1 * 1048576) + (x2 * 68719476736);
}

// Bun.gzipSync and Bun.SHA256, both live in 2.1.330 (inspect --strict flagged them): its telemetry batch sender
// compresses with `Bun.gzipSync(bytes,{level:1,library:"libdeflate"})` and sends the result as Content-Encoding gzip,
// and its prompt-block digester calls `Bun.SHA256.hash(bytes,"base64")`. `library` picks Bun's compressor and changes
// only which (equally valid) gzip bytes come out, so zlib's stand in; the digest is the digest.
const gzipSync = (data, opts) => {
  const level = opts && typeof opts.level === 'number' ? opts.level : undefined;
  const out = require('zlib').gzipSync(data, level === undefined ? {} : { level });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
};
class SHA256 {
  constructor() { this._h = require('crypto').createHash('sha256'); }
  update(data) { this._h.update(data); return this; }
  digest(encoding) {
    const out = this._h.digest();
    return typeof encoding === 'string' ? out.toString(encoding) : new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  static hash(data, encoding) { return new SHA256().update(data).digest(encoding); }
}
SHA256.byteLength = 32;

// --- Bun.ant.isVmContextGlobal ----------------------------------------------
// 2.1.330's sandbox builder (the Workflow tool's script runner among its users) makes a context, reads its global
// with `vm.runInContext("this", ctx)`, and refuses to go on unless the runtime recognizes that object as a context's
// global: `vm.isContext(g) || Bun.ant.isVmContextGlobal(g) === true`, else "Refusing to make a node:vm context: this
// Bun cannot recognize a context's global". Node's isContext answers false for a context's global (only the
// contextified sandbox is a "context"), so without this member every Workflow failed, under naude AND quaude.
// NATIVE'S ANSWERS, measured through the preload oracle on 2.1.330 (Bun 1.4.4): true for the global of every
// context (createContext with or without a sandbox, runInNewContext with or without one, Script#runInNewContext);
// false for the contextified sandbox itself, this realm's global, an object made inside a context, and non-objects.
// HOW: the globals are recorded as contexts are made, by wrapping the vm module's createContext and the two
// runInNewContext forms (the module object is shared, so the bundle's facades read the wrapped functions). The
// runInNewContext wrappers hand node's own default sandbox, `{}`, in explicitly when none is given, so its context is
// one we saw. ONE implementation for both engines: it sits on whatever `require('vm')` is (node's, node-shim's).
const _vmContextGlobals = new WeakSet();
{
  const vm = require('vm');
  const record = (ctx) => {
    if (ctx === null || typeof ctx !== 'object') return;
    try { const g = vm.runInContext('this', ctx); if (g !== null && typeof g === 'object') _vmContextGlobals.add(g); } catch (_) { /* EvalError etc.: not one we can name */ }
  };
  const origCreate = vm.createContext;
  if (typeof origCreate === 'function' && !origCreate.__clodeRecordsGlobal) {
    const createContext = function createContext() { const c = origCreate.apply(this, arguments); record(c); return c; };
    createContext.__clodeRecordsGlobal = true;
    vm.createContext = createContext;
    const origRun = vm.runInNewContext;
    if (typeof origRun === 'function') {
      vm.runInNewContext = function runInNewContext(code, contextObject, ...rest) {
        const sandbox = contextObject === undefined ? {} : contextObject;
        try { return origRun.call(this, code, sandbox, ...rest); } finally { if (vm.isContext(sandbox)) record(sandbox); }
      };
    }
    const proto = vm.Script && vm.Script.prototype;
    const origScriptRun = proto && proto.runInNewContext;
    if (typeof origScriptRun === 'function') {
      proto.runInNewContext = function runInNewContext(contextObject, ...rest) {
        const sandbox = contextObject === undefined ? {} : contextObject;
        try { return origScriptRun.call(this, sandbox, ...rest); } finally { if (vm.isContext(sandbox)) record(sandbox); }
      };
    }
  }
}
const _isVmContextGlobal = (v) => v !== null && typeof v === 'object' && _vmContextGlobals.has(v);

// Bun.peek(p) and Bun.peek.status(p) (2.1.337: the MCP server enable path and its result reader, unguarded): a value
// that is no promise is its own answer, and "fulfilled". A promise's state cannot be read synchronously from JS on either
// host, so every promise reads as "pending" and peek hands the promise back, which is Bun's own answer for a pending one.
// Both callers then take their await path (`Bun.peek.status(V)==="fulfilled"?Bun.peek(V):await V`; `.then(h)`), so the
// value is native's and only arrives a tick later: the one named divergence.
const _isThenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
function _peek(v) { return v; }
_peek.status = (v) => (_isThenable(v) ? 'pending' : 'fulfilled');

// Bun.version and Bun.revision: the PROVIDER's own Bun, which the extractor reads out of the binary and the prelude
// hands over as globalThis.__clodeProviderBun before this file loads (extract-claude-js.cjs providerBunOf). The
// fallback answers only where no carve's prelude ran (this file required on its own, as unit tests do).
const _providerBun = globalThis.__clodeProviderBun || {};
const Bun = {
  version: _providerBun.version || process.versions.bun || '1.4.0',
  revision: _providerBun.revision || '0000000000000000000000000000000000000000',
  main: require.main && require.main.filename,
  env: process.env,
  argv: process.argv,
  stdin: process.stdin, stdout: process.stdout, stderr: process.stderr,

  stripANSI, stringWidth, wrapAnsi, sliceAnsi,
  hash, which, spawn, semver, JSONL, YAML, gzipSync, SHA256,
  deepEquals: (a,b)=> require('util').isDeepStrictEqual(a,b),
  gc: ()=> { if (global.gc) global.gc(); },
  // Bun.shrink() asks JSC to return free heap to the OS; it answers undefined. 2.1.332 calls it, unguarded, from an
  // idle loop that keeps it only when heapUsed fell. The nearest thing either target has is a collection: the same as
  // gc() above (global.gc under node --expose-gc or the engine, else nothing), and undefined as Bun answers.
  shrink: ()=> { if (global.gc) global.gc(); },
  // The bundle calls this as generateHeapSnapshot("v8","arraybuffer") and hands the
  // result STRAIGHT to writeFileSync, so it must be bytes. v8.getHeapSnapshot() is a
  // Readable, which made /heapdump fail on node with "The \"data\" argument must be of
  // type string or an instance of Buffer... Received an instance of HeapSnapshotStream".
  // v8.writeHeapSnapshot() is the synchronous route; read it back and hand over the
  // buffer. Under quaude this still throws (quickjs has no V8 heap accounting) -- but
  // now by NAME, from the v8 wall, instead of a nameless TypeError.
  generateHeapSnapshot: (_fmt, shape)=> {
    const os = require('os'), fsx = require('fs'), pathx = require('path');
    // In a directory of its own (mkdtemp, not a pid-named file in a shared /tmp), removed when read back.
    const dir = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'clode-heap-'));
    try {
      const f = pathx.join(dir, 'heap.heapsnapshot');
      v8.writeHeapSnapshot(f);
      const buf = fsx.readFileSync(f);
      if (shape === 'arraybuffer') return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      return buf;
    } finally {
      try { fsx.rmSync(dir, { recursive: true, force: true }); } catch(_) {}
    }
  },

  // assets embedded in __BUN — none when running as loose JS. Returning [] makes the
  // app take its on-disk path. TODO: if a feature needs an embedded asset, supply it.
  embeddedFiles: [],

  // Upstream guards its "claude gateway" (enterprise auth/telemetry) path with
  // `typeof Bun > "u"` immediately before `new Bun.SQL(...)`, throwing its own
  // friendly "claude gateway requires the native binary" when that's true — as
  // it is under real Node (`"undefined" > "u"`). Under quaude/naude it's FALSE,
  // because THIS shim defines a Bun global at all, so the guard silently passes
  // and control falls through to `new Bun.SQL(...)`, which we never implemented
  // -> the user saw a bare "Bun.SQL is not a constructor" instead. We keep the
  // Bun global (removing it breaks far more than this one path) and hand back
  // upstream's own message instead. Reachable only via the separate `claude
  // gateway --config <path>` subcommand (commander-registered), not the -p or
  // interactive routes; see test/shim/bun-shim-sql-guard.test.cjs.
  // Contrast Bun.WebView below (and elsewhere), which is correctly ABSENT so
  // upstream's `"WebView" in Bun` feature-detect reads false and that branch is
  // skipped cleanly -- adding SQL here must not (and does not) disturb that
  // pattern for WebView or any other `in`/`typeof` feature-detect.
  // Bun.build — NEW IN 2.1.247, and it bundles a PLUGIN'S HOOKS MODULE:
  //   Bun.build({ entrypoints: [join(repoRoot, r, ...)], target: 'bun', format: 'esm',
  //               minify: false, external: [TYPES_MODULE] })
  // wrapped in a try/catch that becomes `HooksError: cannot bundle the hooks module of
  // <plugin>`. So upstream already has a product-level failure path for this, and a
  // throwing stub lands there with a message that names the real reason.
  //
  // NOT IMPLEMENTED, deliberately: this is a JavaScript bundler. quaude ships no
  // esbuild and no Node, so there is nothing to delegate to on a target, and writing
  // one is wildly out of proportion to the feature it serves. It belongs to the same
  // capability as vm.SourceTextModule — plugins that run JavaScript — which is tracked
  // in BACKLOG as the next cycle's first item. Whoever builds that will need this too.
  build: function build() {
    throw new Error('Bun.build is not available in this build of Claude Code: '
      + 'bundling a plugin hooks module needs a JavaScript bundler, which quaude does '
      + 'not ship. Plugins that do not register JS tools are unaffected.');
  },
  SQL: function SQL() {
    throw new Error('claude gateway requires the native binary');
  },

  // Bun.isStandaloneExecutable: whether running as a Bun `--compile` binary.
  // quaude (tjs) / naude (Node SEA) are NOT Bun standalone executables, so false
  // is the CORRECT answer. Explicit (not a stub) so the value is honest and the
  // bundle's `Bun.isStandaloneExecutable===true` feature-detect resolves cleanly.
  isStandaloneExecutable: false,

  // Bun.sleepSync(ms) — NEW IN 2.1.278 and ON THE TTY PATH, which is why it is
  // implemented rather than accepted-missing. Upstream's owed-reply drain reads
  // /dev/tty non-blocking in a bounded loop and pauses 2ms between empty reads:
  //
  //     for (let R = 0; R < 64; R++) { ... if (A > 0) {...; continue}
  //                                    if (A < 0 || M <= 0 || now >= deadline) break;
  //                                    Bun.sleepSync(2) }
  //
  // The whole block is inside `try{...}catch{}`, so a missing sleepSync does not
  // crash — it ABANDONS the drain on the first empty read, and the terminal
  // replies nobody consumed then land in the user's shell after quaude exits.
  // Silent, cosmetic, and exactly the kind of "guarded, therefore fine" reasoning
  // that let Bun.ant's accepted-missing note go stale (see inspect-claude-bundle).
  //
  // ONE implementation, two engines, no platform branch: Atomics.wait on a
  // SharedArrayBuffer is a real blocking sleep and is what Node gives us; under
  // tjs it is unavailable on the main thread ([[tjs-atomics-cant-block-main]] —
  // it THROWS rather than blocking), so the catch falls through to a bounded
  // spin. Spinning is acceptable here and only here because the caller's own
  // deadline caps the total at a quarter of a second.
  sleepSync(ms) {
    const want = Number(ms);
    const dur = Number.isFinite(want) && want > 0 ? want : 0;
    if (dur === 0) return;
    const end = Date.now() + dur;
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, dur);
      return;
    } catch (_) { /* tjs main thread: Atomics.wait throws — spin instead */ }
    while (Date.now() < end) { /* bounded by the caller's own deadline */ }
  },

  // Bun.unsafe — an EMPTY NAMESPACE, deliberately, and it has to EXIST.
  //
  // NEW BETWEEN 2.1.257 AND 2.1.278 (measured: zero `setJITPolicy` strings in the
  // .251 and .257 provider binaries, four call sites in .278). Upstream writes it
  //
  //     if (typeof Bun < "u") Bun.unsafe.setJITPolicy?.(1)
  //
  // at four points on the STARTUP path — once on a 10s unref'd timer, three times as
  // the CLI message loop / agents list / turn host come up. Note where the `?.` is:
  // on the METHOD, not on the namespace. Upstream treats `Bun.unsafe` as something
  // that always exists wherever `Bun` does, so under this shim (which defines a Bun
  // global, and must keep doing so) the deref threw a bare TypeError and the session
  // died with "An internal error ended the session (cannot read property
  // 'setJITPolicy' of undefined)". That is the Bun.SQL trap again: defining Bun at
  // all is what puts us inside a branch written for real Bun.
  //
  // EMPTY rather than `{ setJITPolicy(){} }`, per the Bun.ant rule below: upstream
  // already optional-chained the method, so absence is a shape it handles, and a
  // stub would advertise a JIT-policy control we cannot honor. There is no JIT to
  // police — quaude is QuickJS (interpreter + bytecode, no tiering), and naude's V8
  // has no such API either — so the no-op the `?.` produces is not a degradation,
  // it IS the correct behavior on both engines. Nothing else in the 2.1.278 bundle
  // reads `Bun.unsafe` (grepped the carved graph: 4 hits, all setJITPolicy).
  //
  // Real Bun's `unsafe` also carries arrayBufferToString / segfault /
  // gcAggressionLevel / mimallocDump. None are referenced by the bundle; add them
  // only against a measured call site, and only if the call site cannot tolerate
  // absence the way this one can.
  unsafe: {},

  // --- heavy / not-yet-done ---
  Terminal: TODO('Terminal'),        // PTY for the TUI — likely needs node-pty
  Transpiler: Object.assign(
    function(){ throw new Error('Bun.Transpiler not yet implemented (runtime TS) — consider esbuild/sucrase'); },
    { __bunShimStub: true }),
  listen: bunListen,
  serve: bunServe,
  file,
  write: TODO('write'),
  // connect: Bun's TCP client (the "direct_dial" MCP-over-TCP transport). Niche,
  // feature-gated (not on the core path). Stub with a CLEAR error rather than
  // leave it undefined — a raw `Bun.connect is not a function` under quickjs has
  // no symbol name and is a debugging trap. Implement (map to node:net.Socket) if
  // TCP direct-dial becomes a needed feature.
  connect: TODO('connect'),
  // TOML: Bun.TOML.parse (config parsing). Niche/feature-gated (JSON is the norm).
  // Object stub so `Bun.TOML.parse(...)` throws a clear error instead of the raw
  // "not a function". Implement via a toml dep (cf. Bun.YAML) if a TOML config
  // path is actually exercised.
  TOML: Object.assign(
    { parse(){ throw new Error('Bun.TOML.parse not yet implemented in the Node host shim'); } },
    { __bunShimStub: true }),
  // Bun.ant — EXACTLY ONE MEMBER, and the rest must STAY absent. Anthropic's own
  // private Bun namespace, and the ONE place in this shim where "provide it" and
  // "leave it absent" are both right, member by member:
  //
  //   CellSegmenter                    PROVIDED (see the implementation above)
  //   getPeerUid(fd) / getPeerPid(fd)  ABSENT — SO_PEERCRED / LOCAL_PEERCRED on a UDS
  //   setDumpable(bool)                ABSENT — Linux prctl(PR_SET_DUMPABLE, 0)
  //   memoryPressureLevel()            ABSENT — macOS memory-pressure level
  //   waitForUrlEvent()                ABSENT — macOS claude-cli:// deep-link handoff
  //
  // DO NOT ADD THE OTHERS, and do not reach for a convenient `{ ...ant, ... }`.
  // Upstream gates a whole capability on
  // `typeof Bun.ant?.getPeerPid === "function"`, so a stub — even a throwing
  // one — flips that probe TRUE and makes upstream advertise a peer-credential
  // capability we cannot honor. That is the Bun.SQL trap elsewhere in this file
  // running in reverse: there, defining a Bun global defeated a guard that
  // wanted Bun absent; here, defining Bun.ant.getPeerPid would defeat a probe
  // that is currently getting the RIGHT answer. Adding CellSegmenter beside it
  // does NOT flip that probe — `Bun.ant?.getPeerPid` is still undefined — which
  // is the whole reason this namespace can be introduced at all.
  // test/shim/bun-shim-ant-gap.test.cjs asserts the membership EXACTLY, so adding a
  // second member is a test failure and not a quiet capability change.
  //
  // WHY THE OTHERS ARE NOT IMPLEMENTED (checked, not assumed):
  //   - Peer credentials are technically within reach: the vendored txiki.js
  //     exposes `socket_from_fd(fd)` and `sock.getopt(level, opt, len)` in
  //     mod_posix-socket.c. But nothing can ever call them here, because BOTH
  //     call sites sit behind declared node-shim walls that throw first —
  //     `net.connect` (libexec/node-shim/modules/net.cjs `connectUnimpl`) for
  //     the UDS client, and the missing `net.Server` for the daemon that would
  //     accept the connection. Implementing peer creds means implementing
  //     behind a closed door. test/shim/bun-shim-ant-gap.test.cjs pins that
  //     reasoning: it goes RED the day either wall comes down, which is
  //     exactly when this decision needs re-taking.
  //   - setDumpable: txiki.js has no prctl binding at all (grepped: zero hits).
  //   - memoryPressureLevel: no macOS memory-pressure primitive either.
  //
  // WHAT A USER OBSERVES, per absent call site, all with upstream's own fallback:
  //   - capability probe -> false, so upstream drops that capability from its
  //     advertised list. Clean feature detection; nothing is broken.
  //   - daemon peer-uid check (`aXn`) -> catch, warn, returns null, which
  //     upstream reads as "no objection", i.e. FAIL-OPEN. Harmless only because
  //     no daemon can listen under the shim; it is the first thing to fix if
  //     net.Server ever lands.
  //   - UDS client peer-pid check -> catch, warn, then upstream REFUSES to send
  //     ("endpoint-unverifiable"). This one is a hard refusal, not a
  //     degradation — again unreachable only because net.connect throws first.
  //   - macOS background low-memory probe -> catch, warn, level undefined, so
  //     `lowMem` reads false and background sessions never retire early for
  //     memory pressure. Non-macOS uses os.freemem() and is unaffected.
  //   - Linux setDumpable -> reports "prctl unavailable"; the process stays
  //     dumpable, i.e. one hardening step short of upstream.
  //
  // Recorded in test/shim-surface/golden.json, which no longer lists Bun.ant as
  // a layer-1 gap because the property now exists.
  ant: { CellSegmenter: _CellSegmenter, isVmContextGlobal: _isVmContextGlobal, getPeerUid: _getPeerUid, getPeerPid: _getPeerPid },
  spawnSync: spawn.sync,
  peek: _peek,
};

function _peerCred(fd, field) {
  if (typeof fd !== 'number' || !Number.isInteger(fd)) {
    throw new TypeError(`peer credential lookup expects an integer fd, got ${typeof fd}`);
  }
  const fn = globalThis.__tjs_peer_cred;
  if (typeof fn !== 'function') {
    const e = new Error('bun-shim: this engine has no __tjs_peer_cred (it predates txiki-pipe-uds-peercred.patch); rebuild it: ./build.sh --only engine.compile');
    e.code = 'ERR_CLODE_ENGINE_FLOOR';
    throw e;
  }
  const r = fn(fd);
  if (r && r.error) {
    throw Object.assign(new Error(`peer credential lookup failed: ${r.error}`), { code: r.error });
  }
  return r && typeof r[field] === 'number' ? r[field] : null;
}
function _getPeerUid(fd) { return _peerCred(fd, 'uid'); }
function _getPeerPid(fd) { return _peerCred(fd, 'pid'); }

// process.versions.bun: what native Bun reports as its own version, Bun.version (1.4.6 at 2.1.337, both read through the
// native preload oracle). 2.1.337 reads it at RUN time as "is this Bun?" (`function Xh(){return process.versions?.bun!==
// void 0}`, built out to `return!0` through 2.1.332), and Workflow's isEnabled answers "unsupported_runtime" without it:
// "Workflow is disabled for this session" under quaude, where native runs the script (p38/p40, 2026-12-06). Set on
// both hosts, since node's process.versions takes a new key. test/build-gates/process-versions-gates.test.cjs holds
// every process.versions member the carve reads to an answer.
// Bun.stdin.text() and Bun.stdin.stream(): native's Bun.stdin is file-like (2.1.337 reads stdin whole with .text() in
// its validate-child mode, and as a ReadableStream of bytes with .stream() in the Claude Design sign-in reader); the
// shim's Bun.stdin is process.stdin, which has neither. Both are added to it non-enumerably (node's Readable has no
// member of either name), each reading process.stdin to its end. Found by test/build-gates/bun-submembers-gates.test.cjs.
for (const [name, fn] of [
  ['text', () => new Promise((resolve, reject) => {
    const parts = [];
    process.stdin.on('data', (d) => parts.push(Buffer.from(d)));
    process.stdin.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    process.stdin.on('error', reject);
  })],
  ['stream', () => new ReadableStream({
    start(c) {
      process.stdin.on('data', (d) => { const b = Buffer.from(d); c.enqueue(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)); });
      process.stdin.on('end', () => c.close());
      process.stdin.on('error', (e) => c.error(e));
    },
  })],
]) {
  try { if (process.stdin && !(name in process.stdin)) Object.defineProperty(process.stdin, name, { value: fn, configurable: true, writable: true }); } catch (e) { /* a stdin that takes no property: the guard names it */ }
}

if (process.versions && process.versions.bun === undefined) {
  try { process.versions.bun = Bun.version; } catch (e) { /* a frozen versions: the guard then names it */ }
}

// --- bun: builtin module resolution ---------------------------------------
// The cli does `require("bun:ffi")` at runtime; Node can't resolve `bun:*`.
// Install a Module._load hook so any `bun:` request returns a shim object.
// `bun:ffi` throws on use (all known call sites are macOS spawn niceties wrapped
// in try/catch — execve / posix_spawnattr TCC disclaim — so throwing engages the
// fallback). This side-effect runs when bun-shim is required, which the extractor
// prelude does before the cli body executes, so it is active before any bun: require.
const Module = require('module');
const BUN_BUILTINS = {
  'bun:ffi': {
    dlopen() { throw new Error('bun:ffi.dlopen unavailable in Node host'); },
    ptr() { throw new Error('bun:ffi.ptr unavailable in Node host'); },
    CString: class CString {},
    FFIType: {},
    suffix: process.platform === 'win32' ? 'dll' : process.platform === 'darwin' ? 'dylib' : 'so',
  },
};

// bun:jsc: JavaScriptCore's own hooks, which 2.1.337 calls on every path that sees `process.versions.bun` (Xh()),
// one of them unguarded: the Workflow runner's `function C3(e){if(Xh())Vt("bun:jsc").noInline(e);return e}`. Each
// member below is the shape native's has (read through the native preload oracle, 2.1.337, 2026-12-06):
//   noInline(f)   an inlining hint for JSC's JIT; no answer (undefined), and nothing an interpreter can act on
//   fullGC/edenGC a collection, answered with a number (the heap size after it); here process.memoryUsage's heapUsed
//   heapStats()   native's ten keys; the counts this engine cannot see are empty or zero, the sizes memoryUsage's
// drainMicrotasks, bytecodeOrderStats and estimateShallowMemoryUsageOf stay ABSENT: every caller reads them inside a
// try or through `?.()`, and the one that matters, Code Mode's engine self-test (drainMicrotasks), gates only the REPL
// tool, which quaude does not enable; a stub that did not really drain would make that self-test lie.
BUN_BUILTINS['bun:jsc'] = (() => {
  const heap = () => { try { return process.memoryUsage().heapUsed; } catch (_) { return 0; } };
  return {
    noInline() { return undefined; },
    fullGC() { return heap(); },
    edenGC() { return heap(); },
    heapStats() {
      let m = {};
      try { m = process.memoryUsage(); } catch (_) { /* none */ }
      return { objectTypeCounts: {}, protectedObjectTypeCounts: {}, heapSize: m.heapUsed || 0, heapCapacity: m.heapTotal || 0,
        extraMemorySize: m.external || 0, objectCount: 0, protectedObjectCount: 0, globalObjectCount: 0,
        protectedGlobalObjectCount: 0, mimalloc: undefined };
    },
  };
})();

// bun:sqlite (Claude Code history/todos) -> node:sqlite. The Bun->Node layer of
// a two-part design (user, 2026-07-15): map Bun's SQLite API onto node:sqlite,
// which is NATIVE under the classic Node launcher and provided by
// node-shim/modules/sqlite.cjs (over tjs:sqlite) under quaude. node:sqlite is a
// rich modern API (get/all/run natively), so this mapping is thin. INLINED so
// bun-shim needs no sibling beyond unicode-text.cjs, the one companion every
// packaging carries beside it (test/shim/shim-companions.test.cjs); node:sqlite is a
// builtin, not a sibling file. Fail-loud if no SQLite backend exists. Tests:
// test/shim/bun-sqlite.test.cjs.
BUN_BUILTINS['bun:sqlite'] = (() => {
  let NodeDb;
  try { NodeDb = require('node:sqlite').DatabaseSync; } catch (_) { NodeDb = null; }
  const notImpl = (name) => { const f = function () { throw new Error(`bun:sqlite.${name} not yet implemented`); }; f.__bunSqliteStub = true; return f; };
  class Statement {
    constructor(s) { this._s = s; }
    all(...p) { return this._s.all(...p); }
    get(...p) { const r = this._s.get(...p); return r == null ? undefined : r; }
    values(...p) { return this._s.all(...p).map((row) => Object.values(row)); }
    run(...p) { return this._s.run(...p); }   // node:sqlite run() -> {changes,lastInsertRowid}
  }
  Statement.prototype.iterate = notImpl('Statement.iterate');
  Statement.prototype.as = notImpl('Statement.as');
  class Database {
    constructor(path) {
      if (!NodeDb) throw new Error('bun:sqlite: no node:sqlite backend in this runtime');
      this._db = new NodeDb(path);
    }
    query(sql) { return new Statement(this._db.prepare(sql)); }   // Bun caches query; node prepares
    prepare(sql) { return new Statement(this._db.prepare(sql)); }
    exec(sql) { this._db.exec(sql); }
    run(sql, ...p) { return new Statement(this._db.prepare(sql)).run(...p); }
    transaction(fn) {
      const db = this;
      return function (...a) {
        db.exec('BEGIN');
        try { const r = fn.apply(this, a); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
      };
    }
    close() { this._db.close(); }
  }
  Database.prototype.serialize = notImpl('Database.serialize');
  Database.prototype.loadExtension = notImpl('Database.loadExtension');
  return { Database, default: Database };
})();
// --- WebSocket / `ws`: the bundle is written for BUN's WebSocket, which takes a
// SINGLE options object — new WebSocket(url, {protocols, headers, tls, proxy}).
// Node's global WebSocket (undici/WHATWG) ignores `headers`, so the Bearer auth
// header never goes out and Remote Control / MCP-over-WebSocket get rejected. We
// back it with the npm `ws` package (translating Bun's options to ws's
// (url, protocols, {headers,...}) form) and install it as globalThis.WebSocket.
//
// `ws` is an EXPLICIT npm dependency, not something we vendor or stub: when it
// isn't installed we FAIL LOUD at the first WebSocket use (mirroring the
// search-applet guards) rather than silently never-connecting. The seam — resolve
// the real module, else a clear "install it" error — is the shape we want for
// host-provided deps generally. ---
let _ws; try { _ws = require('ws'); } catch (_) {}
const _realWS = () => _ws && (_ws.WebSocket || _ws.default || _ws);
// Capture the engine's native WebSocket BEFORE the override below. Under tjs this
// is txiki's libwebsockets-backed WS, which (unlike Node's undici WS) accepts a
// { headers } option — the bridge's Bearer auth, the reason we wanted npm `ws`.
// Detect the engine once so BunWebSocket and the capability flag agree.
const UNDER_TJS = typeof globalThis.tjs !== 'undefined' || !!globalThis.__tjs_fs_sync;
const _nativeWS = globalThis.WebSocket;
// A usable transport: npm ws (any host), or — under tjs — the header-capable native WS.
const _wsTransportAvailable = () => !!_realWS() || (UNDER_TJS && typeof _nativeWS === 'function');
// Translate Bun's { protocols, headers, ... } to the native WS 2nd-arg options object.
function _nativeWsOptions(opts){
  if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
    const o = {};
    if (opts.headers) o.headers = opts.headers;
    // Bun's single-protocol spelling, and a lone string either way: the engine's WebSocket takes a list here
    const protos = opts.protocols !== undefined && opts.protocols !== null ? opts.protocols : opts.protocol;
    if (protos !== undefined && protos !== null && protos !== '') o.protocols = Array.isArray(protos) ? protos : [String(protos)];
    return o;
  }
  if (opts !== undefined) return { protocols: opts };   // WHATWG form: 2nd arg is protocols
  return undefined;
}
const WS_MISSING =
  "clode: WebSocket features (Remote Control, MCP-over-WebSocket) need the npm 'ws' " +
  "package, which isn't installed.\n" +
  "       Install it with the same Node as clode:  npm install -g ws\n" +
  "       (or point NODE_PATH at a node_modules dir that has it).";
// A missing required ext-dep must fail LOUD and FATAL, not throw. The bundle
// require()s `ws` inside a render-gating startup promise that SWALLOWS exceptions,
// so a plain throw just hangs the interactive TUI with a blank screen (the user
// sees nothing). Write straight to fd 2 (unbuffered, survives the exit) and stop
// the process at the first point ws is needed. This is the shape we want for
// host-provided deps generally: install it, or get a clear message and a clean exit.
function _wsFatal(){ _extFatal(WS_MISSING); }
// --- Bun's `tls` option (fetch, WebSocket): honoured, or refused by name -------------------------------------------
// Native Claude Code hands Bun's fetch `tls: { ca, cert, key, passphrase }` on EVERY request (its CA list: its bundled
// roots minus the ones it blocks, plus NODE_EXTRA_CA_CERTS and the OS store; and the mTLS identity from
// CLAUDE_CODE_CLIENT_CERT/KEY), and WebSocket the same. Neither engine here reads it: tjs's fetch is lws, and node's
// is undici, and both ignore the key. So the list was silently not applied: quaude trusted four roots native blocks
// (emSign), and a client certificate was silently never presented (measured 2026-11-23, 2.1.330).
//
// What CAN be honoured: the engine's DEFAULT trust is settable, and the bundle sets it to the same list it passes
// (tls.setDefaultCACertificates; node-shim answers it through txiki-default-ca.patch). So a `tls.ca` that IS the
// default in force is applied exactly; anything else is refused by name before a byte is sent. The rows:
//   ca                  the same certificates as the default trust (order and PEM formatting aside): honoured. Extra
//                       certificates the engine's parser refused are allowed (they cannot be trusted, which only
//                       ever fails closed); any other difference: refused.
//   rejectUnauthorized  true (or unset): honoured (verification is the default). false: refused.
//   serverName/servername  the URL's own host: honoured (it is what is checked). Any other name: refused.
//   requestCert, lowMemoryMode, allowPartialTrustChain  false: nothing asked. true: refused.
//   every other key Bun reads (cert, key, passphrase, checkServerIdentity, ciphers, crl, min/maxVersion, caFile,
//   certFile, keyFile, ...): refused when set. The list of keys is BUN's, recorded from native's own fetch
//   (test/fixtures/bun-tls-option-reads-native.json); test/shim/node-shim-tls-options.test.cjs goes red on any key in it
//   that this table does not name.
const BUN_TLS_HONOURED = ['ca', 'rejectUnauthorized', 'serverName', 'servername'];
const BUN_TLS_FALSE_IS_UNSET = ['requestCert', 'lowMemoryMode', 'allowPartialTrustChain'];
const BUN_TLS_REFUSED = ['ALPNProtocols', 'caFile', 'cert', 'certFile', 'checkServerIdentity', 'ciphers',
  'clientRenegotiationLimit', 'clientRenegotiationWindow', 'crl', 'dhParamsFile', 'ecdhCurve', 'key', 'keyFile',
  'maxVersion', 'minVersion', 'passphrase', 'secureOptions', 'sessionTimeout', 'sigalgs'];
const _pemBodies = (v) => {
  const out = [];
  const one = (x) => {
    const text = typeof x === 'string' ? x : (ArrayBuffer.isView(x) ? Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('latin1') : null);
    if (text === null) throw _tlsRefusal('ca', 'an entry is neither a string nor bytes');
    for (const b of text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || []) {
      out.push(b.replace(/-----(?:BEGIN|END) [^-]+-----/g, '').replace(/\s+/g, ''));
    }
  };
  for (const x of Array.isArray(v) ? v : [v]) one(x);
  return out;
};
function _tlsRefusal(key, why, where = 'fetch') {
  return Object.assign(new Error(`clode: ${where}'s tls.${key} cannot be applied by this engine (${why}); refusing to `
    + 'connect rather than connecting without it'), { code: 'ERR_CLODE_UNSUPPORTED_TLS_OPTION', option: key });
}
// The CA set the engine's clients trust by default: node-shim's record (tjs), or node's own default (naude).
function _defaultTrust() {
  const tls = require('tls');
  const engine = tls[Symbol.for('clode.tls.engineTrust')];
  if (typeof engine === 'function') return engine();
  if (typeof tls.getCACertificates === 'function') return { certs: tls.getCACertificates('default'), unreadable: new Set() };
  return null;
}
// Throws the refusal for a Bun `tls` object this engine cannot honour; returns quietly when it can.
function _checkBunTls(tlsOpts, url, where = 'fetch') {
  if (tlsOpts === undefined || tlsOpts === null || tlsOpts === false) return;
  // Bun applies `tls` to an https:/wss: connection only (the bundle passes it for its http:// mock too).
  let scheme = null;
  try { scheme = new URL(String(url && url.url !== undefined ? url.url : url)).protocol; } catch (_) { /* unparsed: checked */ }
  if (scheme !== null && scheme !== 'https:' && scheme !== 'wss:') return;
  if (typeof tlsOpts !== 'object') throw _tlsRefusal('(object)', 'tls is not an object', where);
  if (where === 'WebSocket' && tlsOpts.pfx != null) throw _tlsRefusal('pfx', 'no per-connection setting for it', where);
  for (const k of BUN_TLS_REFUSED) {
    if (tlsOpts[k] !== undefined && tlsOpts[k] !== null) throw _tlsRefusal(k, 'no per-connection setting for it', where);
  }
  for (const k of BUN_TLS_FALSE_IS_UNSET) {
    if (tlsOpts[k] !== undefined && tlsOpts[k] !== null && tlsOpts[k] !== false) throw _tlsRefusal(k, 'no per-connection setting for it', where);
  }
  if (tlsOpts.rejectUnauthorized === false) throw _tlsRefusal('rejectUnauthorized', 'verification cannot be turned off per connection', where);
  for (const k of ['serverName', 'servername']) {
    const name = tlsOpts[k];
    if (name === undefined || name === null || name === '') continue;
    let host = null;
    try { host = new URL(String(url && url.url !== undefined ? url.url : url)).hostname.replace(/^\[|\]$/g, ''); } catch (_) { /* below */ }
    if (String(name).toLowerCase() !== String(host).toLowerCase()) throw _tlsRefusal(k, `the certificate is checked against the URL's host, not '${name}'`, where);
  }
  const ca = tlsOpts.ca;
  if (ca === undefined || ca === null || ca === false || ca === '') return;
  const trust = _defaultTrust();
  if (!trust) throw _tlsRefusal('ca', "the engine's default trust is not known here (TJS_CA_BUNDLE/SSL_CERT_FILE)", where);
  const want = new Set(_pemBodies(ca));
  const have = new Set(_pemBodies(trust.certs));
  const missing = [...have].filter((b) => !want.has(b)).length;
  const extra = [...want].filter((b) => !have.has(b) && !trust.unreadable.has(b)).length;
  if (missing || extra) {
    throw _tlsRefusal('ca', `it differs from the CA set the engine trusts (${missing} certificate(s) it trusts are not in `
      + `tls.ca, ${extra} in tls.ca it does not trust); only that set can be applied, through tls.setDefaultCACertificates`, where);
  }
}
// node's tls.connect options for the npm `ws` path, from Bun's `tls` object: the keys node reads pass through (node
// honours them); Bun's own spellings are translated (serverName) or refused (the *File keys, which node does not read).
const BUN_TLS_NODE_SPELLING = { serverName: 'servername' };
const BUN_TLS_BUN_ONLY = ['caFile', 'certFile', 'keyFile', 'dhParamsFile', 'lowMemoryMode', 'clientRenegotiationLimit',
  'clientRenegotiationWindow', 'requestCert'];
const _BUN_TLS_KEYS = new Set([...BUN_TLS_HONOURED, ...BUN_TLS_FALSE_IS_UNSET, ...BUN_TLS_REFUSED, 'pfx']);
function _bunTlsForNode(tlsOpts) {
  const out = {};
  for (const [k, v] of Object.entries(tlsOpts)) {
    // a key Bun does not read (the Chrome bridge's `tls` holds its proxy too) is nobody's TLS option
    if (v === undefined || v === null || !_BUN_TLS_KEYS.has(k)) continue;
    if (BUN_TLS_BUN_ONLY.includes(k)) {
      if (v === false) continue;
      throw _tlsRefusal(k, "node's tls.connect has no such option", 'WebSocket');
    }
    out[BUN_TLS_NODE_SPELLING[k] || k] = v;
  }
  return out;
}

// Translate a Bun-style WebSocket constructor call into ws's (url, protocols, options).
function _wsArgs(url, opts){
  if (opts && typeof opts === 'object' && !Array.isArray(opts)){
    const options = {};
    if (opts.headers) options.headers = opts.headers;
    if (opts.tls && typeof opts.tls === 'object') Object.assign(options, _bunTlsForNode(opts.tls));  // node's tls.connect keys
    // Bun takes `protocol` (one) as well as `protocols`; protocols wins when both are given
    return [url, opts.protocols !== undefined ? opts.protocols : opts.protocol, options];
  }
  return [url, opts, undefined];                 // WHATWG form: 2nd arg is protocols
}
// Give the engine's native WHATWG WebSocket the surface npm `ws` has, because the
// bundle consumes it BOTH ways and we hand out the same object for both.
//
// Measured against the 2.1.238 bundle:
//   - one consumer is WHATWG: `new WebSocket(url,{headers})` + addEventListener
//     ("open"/"message"/"error"/"close"). The native WS already serves this.
//   - the other is ws-shaped: it wraps an instance and calls removeAllListeners(),
//     send(), readyState, and `readyState === OPEN ? close(code,reason)
//     : terminate()`. The native WS has NONE of on/once/removeAllListeners/
//     terminate, so that path died with "not a function".
//
// And it died while we were ADVERTISING the transport: __clodeWsUnavailable is
// false under tjs whenever a native WS exists, which is the honest answer to "is
// there a transport" and the wrong answer to "does it satisfy the contract". A
// capability flag that says yes must mean the surface is there.
//
// Since 2026-12-27 npm ws itself connects under tjs (node-shim's net.connect, tls.connect and http.request's
// createConnection are real; see test/shim/node-shim-ws-client.test.cjs), and it is what carries a WebSocket wherever it can be
// loaded, on naude and quaude alike. This surface is for the engine fallback.
// The engine's WebSocket connection errors -> native Bun's error-event messages (measured, 2026-11-23): a proxy's
// refused CONNECT and a connection that could not be made. Registered first, so every listener sees the message.
// native's words for a proxy that answered a CONNECT with anything but 200 (measured, 2.1.337)
const _wsProxyRefusal = (url, status) => `WebSocket connection to '${String(url)}' failed: `
  + `${status.startsWith('407') ? 'Proxy authentication required' : 'Proxy connection failed'}: ${status}`;
function _wsProxyErrors(ws, url) {
  if (!ws || typeof ws.addEventListener !== 'function') return ws;
  ws.addEventListener('error', (e) => {
    const m = e && typeof e.message === 'string' ? e.message : '';
    const r = /http_proxy -> (\d{3}[^\n]*)/.exec(m);
    let msg = null;
    if (r) msg = _wsProxyRefusal(url, r[1].trim());
    else if (/conn fail/.test(m)) msg = `WebSocket connection to '${String(url)}' failed: Failed to connect`;
    if (msg) { try { Object.defineProperty(e, 'message', { value: msg, configurable: true }); } catch (_) { /* frozen */ } }
  });
  return ws;
}
function _wsShape(ws) {
  if (!ws || typeof ws.addEventListener !== 'function' || typeof ws.on === 'function') return ws;
  const B = (() => { try { return require('buffer').Buffer; } catch (_) { return null; } })();
  const toBuf = (d) => {
    if (!B) return d;
    if (typeof d === 'string') return B.from(d);
    if (d instanceof ArrayBuffer) return B.from(new Uint8Array(d));
    if (ArrayBuffer.isView(d)) return B.from(d.buffer, d.byteOffset, d.byteLength);
    return d;
  };
  // ws hands its listeners unwrapped values, not Event objects. Translate per
  // event so a ws-shaped consumer sees what it does on Node.
  const adapt = (type, fn) => {
    if (type === 'message') return (e) => fn(toBuf(e && e.data), typeof (e && e.data) !== 'string');
    if (type === 'close') return (e) => fn((e && e.code) ?? 1006, toBuf((e && e.reason) || ''));
    if (type === 'error') return (e) => fn((e && (e.error || e.message)) instanceof Error
      ? e.error : new Error(String((e && (e.message || e.error)) || 'WebSocket error')));
    return () => fn();
  };
  const bound = new Map();   // fn -> [{type, wrapped}] so removeListener can detach
  const add = (type, fn, once) => {
    const wrapped = adapt(type, once ? (...a) => { remove(type, fn); fn(...a); } : fn);
    ws.addEventListener(type, wrapped);
    if (!bound.has(fn)) bound.set(fn, []);
    bound.get(fn).push({ type, wrapped });
    return ws;
  };
  const remove = (type, fn) => {
    const entries = bound.get(fn) || [];
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].type !== type) continue;
      ws.removeEventListener(type, entries[i].wrapped);
      entries.splice(i, 1);
    }
    if (!entries.length) bound.delete(fn);
    return ws;
  };
  ws.on = (type, fn) => add(type, fn, false);
  ws.addListener = ws.on;
  ws.once = (type, fn) => add(type, fn, true);
  ws.off = remove;
  ws.removeListener = remove;
  ws.removeAllListeners = (type) => {
    for (const [fn, entries] of [...bound]) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (type && entries[i].type !== type) continue;
        ws.removeEventListener(entries[i].type, entries[i].wrapped);
        entries.splice(i, 1);
      }
      if (!entries.length) bound.delete(fn);
    }
    return ws;
  };
  // ws.terminate() destroys the connection without a closing handshake. The
  // native WS exposes no such abrupt path, so this closes instead — the peer sees
  // a clean close where ws would have dropped it. Recorded as a divergence rather
  // than pretended away; it matters only to a peer distinguishing the two, and no
  // observed caller does.
  ws.terminate = () => { try { ws.close(); } catch (_) { /* already closing */ } };
  return ws;
}

function BunWebSocket(url, opts){
  const isOpts = opts && typeof opts === 'object' && !Array.isArray(opts);
  if (isOpts) _bunRefuse('WebSocket', opts);
  const real = _realWS();
  if (real) {
    const [u, p, o] = _wsArgs(url, opts);
    const options = isOpts ? { ...o, proxy: opts.proxy, ..._pickSet(opts, ['handshakeTimeout', 'signal', 'followRedirects', 'maxPayload', 'perMessageDeflate']) } : o;
    return _wsClient(real, u, p, options, real, isOpts ? opts : null);
  }
  const policy = isOpts ? _bunProxyPolicy('WebSocket', opts.proxy, String(url)) : undefined;
  return _nativeWsClient(url, opts, policy);
}
function _nativeWsClient(url, opts, policy) {
  if (UNDER_TJS && typeof _nativeWS === 'function') {                          // native tjs WS (header-capable)
    if (opts) _checkEngineWsOptions(opts, opts.tls, url, true);
    const o = _nativeWsOptions(opts);
    if (policy) o.proxy = policy;
    return _wsShape(_wsProxyErrors(new _nativeWS(url, o), url));               // + the ws surface the bundle uses
  }
  _wsFatal();                                                                  // Node without ws, or no native WS
}
BunWebSocket.CONNECTING = 0; BunWebSocket.OPEN = 1; BunWebSocket.CLOSING = 2; BunWebSocket.CLOSED = 3;
// Override the global so the bundle's `new globalThis.WebSocket(url,{headers})`
// sites get header support; Node's native one would silently drop the auth header.
// The native tjs fallback is also header-capable (see _nativeWsOptions).
globalThis.WebSocket = BunWebSocket;

// Single source of truth for "this engine has no working WebSocket transport":
// false whenever a real transport resolved (npm `ws` on Node hosts, or the
// engine's native WebSocket under tjs); true only where neither exists.
// The extract-time remote-control patch (extract-claude-js.cjs) reads this
// to gate WebSocket features off with an honest notice instead of a
// swallowed async crash.
globalThis.__clodeWsUnavailable = !_wsTransportAvailable();

// --- Bun's `proxy` (fetch, WebSocket): honoured as native Bun honours it --------------------------------------------
// Native Claude Code hands Bun's fetch `proxy` whenever a proxy is configured (HTTPS_PROXY and friends: a string, or
// { url, headers: { 'Proxy-Authorization': <proxyAuthHelper's answer> } }), and `proxy: false` where it wants none;
// Bun's fetch also consults the proxy environment ITSELF on every request that names no proxy. What native Bun 1.4.4
// does, measured against a recording proxy (test/fixtures/fetch-proxy-rows.cjs, recorded in
// test/fixtures/fetch-proxy-native.json, 2026-11-23):
//   - an http:// URL goes to the proxy as an absolute-form request; an https:// URL through a CONNECT tunnel named by
//     the URL's host, its TLS verified exactly as a direct request's (tls.ca and all);
//   - both carry `Proxy-Connection: Keep-Alive`, then `Proxy-Authorization: Basic <user:pass>` from the proxy URL's
//     (percent-decoded) userinfo unless the caller's headers name one, then the caller's own proxy headers in order;
//   - no `proxy` (or null, '', an object without a url): the environment, read per request. https: https_proxy,
//     HTTPS_PROXY, then all_proxy/ALL_PROXY; http: http_proxy, HTTP_PROXY, then all_proxy/ALL_PROXY (lower case wins;
//     an https URL never uses HTTP_PROXY); a proxy URL without a scheme is http://. `proxy: false`: no proxy at all;
//   - no_proxy (then NO_PROXY) is honoured for an explicit proxy as well as the environment's: comma-separated,
//     trimmed, `*` for every host, `host:port` only on that port (the URL's port, default included), a leading `.` or
//     `*.` dropped, a host name matched by itself or by a dot-boundary suffix, an IP address only exactly;
//   - a non-200 answer to a CONNECT rejects with Error code ERR_PROXY_TUNNEL, "Proxy refused to open a tunnel: <the
//     proxy's status line>"; to an absolute-form request it is simply the response; a proxy that refuses the
//     connection rejects with TypeError code ECONNREFUSED; an unparseable proxy URL is TypeError ERR_INVALID_ARG_VALUE,
//     a scheme other than http/https TypeError code UnsupportedProxyProtocol;
//   - WebSocket takes only an explicit `proxy` (never the environment), tunnels ws:// and wss:// alike with CONNECT,
//     honours no_proxy, throws SyntaxError on a scheme other than http/https, and reports a refusal as its error
//     event's message ("Proxy authentication required: 407 ..." for a 407, "Failed to connect" for a dead proxy);
//   - measured since, in 2.1.337 (Bun 1.4.6, 2026-12-27): `proxy` (and its `url`) may be a URL object; no_proxy takes
//     address ranges (10.0.0.0/8, fe80::/10; an IPv4-mapped IPv6 address is the IPv4 one); and fetch's
//     { url, respectNoProxy: false } ignores no_proxy, which WebSocket's does not.
// Here the engine routes each connection as told (txiki-fetch-proxy.patch + lws-proxy-connect.patch, announced by
// globalThis.__tjs_proxy_routes), and this decides the route, per redirect hop, in Bun's terms. NOT reproduced, and
// refused by name: an https:// proxy URL (TLS to the proxy itself; the engine speaks plain HTTP to a proxy). On an
// engine without the routes an explicit proxy is refused by name, and the engine's own environment handling stays.
const _PROXY_ROUTES = () => globalThis.__tjs_proxy_routes || null;
const _proxyEnv = (k) => { const v = process.env[k]; return typeof v === 'string' && v !== '' ? v : null; };
function _bunEnvProxy(scheme) {
  const names = scheme === 'https:' || scheme === 'wss:' ? ['https_proxy', 'HTTPS_PROXY'] : ['http_proxy', 'HTTP_PROXY'];
  for (const k of [...names, 'all_proxy', 'ALL_PROXY']) { const v = _proxyEnv(k); if (v) return v; }
  return null;
}
const _IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
// An address as { bits, v } (an IPv4-mapped IPv6 one as the IPv4 it holds), or null
function _ipBits(s) {
  const kind = require('net').isIP(s);
  if (kind === 4) return { bits: 32, v: s.split('.').reduce((a, b) => (a << 8n) | BigInt(b), 0n) };
  if (kind !== 6) return null;
  const words = s.split('%')[0].split('::').map((half) => half.split(':').filter(Boolean).flatMap((w) => {
    if (!w.includes('.')) return [BigInt(`0x${w}`)];
    const v4 = _ipBits(w).v;
    return [v4 >> 16n, v4 & 0xffffn];
  }));
  const all = words.length === 1 ? words[0] : [...words[0], ...new Array(8 - words[0].length - words[1].length).fill(0n), ...words[1]];
  const v = all.reduce((a, w) => (a << 16n) | w, 0n);
  return v >> 32n === 0xffffn ? { bits: 32, v: v & 0xffffffffn, mapped: true } : { bits: 128, v };
}
// Whether the address `ip` (_ipBits) is in the range `e`, "<address>/<length>"
function _inRange(e, ip) {
  const m = /^(.*)\/(\d{1,3})$/.exec(e);
  const net = m && _ipBits(m[1].replace(/^\[|\]$/g, ''));
  if (!net || net.bits !== ip.bits) return false;
  const len = Number(m[2]) - (net.mapped ? 96 : 0);
  return len >= 0 && len <= net.bits && net.v >> BigInt(net.bits - len) === ip.v >> BigInt(net.bits - len);
}
function _bunNoProxy(u) {
  const list = _proxyEnv('no_proxy') ?? _proxyEnv('NO_PROXY');
  if (!list) return false;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = Number(u.port || (u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : 80));
  const isIp = _IPV4.test(host) || host.includes(':');
  const ip = isIp ? _ipBits(host) : null;
  for (let e of list.split(',')) {
    e = e.trim().toLowerCase();
    if (!e) continue;
    if (e === '*') return true;
    const m = /^(.*):(\d+)$/.exec(e);
    if (m && !m[1].includes(':')) { if (Number(m[2]) !== port) continue; e = m[1]; }
    e = e.replace(/^\*?\./, '').replace(/^\[|\]$/g, '');
    if (!e) continue;
    const same = ip && _ipBits(e);
    if (ip && (_inRange(e, ip) || (same && same.bits === ip.bits && same.v === ip.v))) return true;
    if (host === e || (!isIp && host.endsWith(`.${e}`))) return true;
  }
  return false;
}
function _proxyHeaderLines(entries) {
  let out = '';
  for (const [k, v] of entries) {
    const name = String(k); const value = String(v);
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n\0]/.test(value)) throw new TypeError(`Invalid proxy header: ${name}`);
    out += `${name}: ${value}\r\n`;
  }
  return out;
}
function _headerEntries(h) {
  if (h === undefined || h === null) return [];
  if (typeof h.forEach === 'function' && typeof h.get === 'function') { const e = []; h.forEach((v, k) => e.push([k, v])); return e; }
  if (Array.isArray(h)) return h.map((p) => [p[0], p[1]]);
  if (typeof h === 'object') return Object.entries(h);
  throw new TypeError('proxy headers must be an object, Headers or an array of pairs');
}
// A proxy URL and the caller's proxy headers -> the engine's route { host, port, headers } through that proxy. Throws
// what native throws for a proxy URL it cannot use; `target` is the request's URL, for the message.
// `tunnels`: the caller opens the tunnel itself (_wsTunnel below) and can speak TLS to the proxy; the engine cannot.
function _bunProxyRoute(entry, raw, callerHeaders, fromEnv, target, tunnels) {
  let s = String(raw);
  if (fromEnv && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try { u = new URL(s); } catch (_) {
    if (entry === 'WebSocket') throw new SyntaxError(`Invalid proxy URL: ${s}`);
    throw Object.assign(new TypeError('fetch() proxy URL is invalid'), { code: 'ERR_INVALID_ARG_VALUE' });
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    if (entry === 'WebSocket') throw new SyntaxError(`Unsupported proxy protocol "${u.protocol.slice(0, -1)}" (expected "http" or "https")`);
    throw Object.assign(new TypeError(`UnsupportedProxyProtocol fetching "${target}". For more information, pass \`verbose: true\` `
      + 'in the second argument to fetch()'), { code: 'UnsupportedProxyProtocol' });
  }
  const secure = u.protocol === 'https:';
  if (secure && !tunnels) {
    throw _bunOptionError(entry, 'proxy', `${fromEnv ? 'the environment\'s proxy is' : 'it is'} an https:// proxy, and the engine `
      + 'speaks plain HTTP to a proxy (no TLS to the proxy itself); sending the request any other way would bypass it');
  }
  const entries = [['Proxy-Connection', 'Keep-Alive']];
  const own = _headerEntries(callerHeaders);
  if ((u.username || u.password) && !own.some(([k]) => String(k).toLowerCase() === 'proxy-authorization')) {
    const cred = `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`;
    entries.push(['Proxy-Authorization', `Basic ${Buffer.from(cred, 'utf8').toString('base64')}`]);
  }
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || (secure ? 443 : 80)),
    headers: _proxyHeaderLines([...entries, ...own]), ...(secure && { secure }) };
}
// A redirect hop whose proxy cannot be used (a scheme-dependent environment proxy that is bad for that hop's scheme)
// must not go direct: it is routed to the discard port on loopback, so the hop fails instead.
const _PROXY_FAIL_CLOSED = Object.freeze({ host: '127.0.0.1', port: 9, headers: '' });
// Bun's `proxy` option -> a function of each hop's URL answering null (no proxy) or the route. It is asked about the
// first URL at once, so a proxy that cannot be used is refused before anything is sent. undefined: leave the engine
// to its own environment handling (an engine without the routes, and no explicit proxy).
const _proxyUrl = (v) => (typeof v === 'string' ? v : v instanceof URL ? v.href : '');
function _bunProxyPolicy(entry, opt, target, tunnels = false) {
  const url = _proxyUrl(opt) || (opt && typeof opt === 'object' ? _proxyUrl(opt.url) : '');
  const explicit = url === '' ? null : { url, headers: typeof opt === 'object' && !(opt instanceof URL) ? opt.headers : undefined,
    always: entry === 'fetch' && opt.respectNoProxy === false };
  if (!tunnels && !_PROXY_ROUTES()) {
    if (explicit) {
      throw _bunOptionError(entry, 'proxy', 'this engine predates txiki-fetch-proxy.patch and cannot route a request through '
        + 'the caller\'s proxy; sending it direct would bypass the proxy');
    }
    return undefined;
  }
  if (opt === false) return () => null;
  if (entry === 'WebSocket' && !explicit) return () => null;   // Bun's WebSocket never reads the environment
  const policy = (url) => {
    let u; try { u = new URL(String(url)); } catch (_) { return null; }
    const raw = explicit ? explicit.url : _bunEnvProxy(u.protocol);
    if (!raw || (!(explicit && explicit.always) && _bunNoProxy(u))) return null;
    return _bunProxyRoute(entry, raw, explicit ? explicit.headers : undefined, !explicit, u.href, tunnels);
  };
  policy(target);
  return (url) => { try { return policy(url); } catch (_) { return _PROXY_FAIL_CLOSED; } };
}
// The engine's fetch errors -> native Bun's (measured; see above): a proxy's refused CONNECT, a refused connection.
// A refused connection reaches the engine as lws's "conn fail: ECONNREFUSED" where lws reads the socket's error (darwin)
// and as "closed before established" on Linux (lws closing a connection that was never made; ci run 48003080581), a
// reason lws also gives a WebSocket closed after its upgrade was sent. So the engine, which knows whether the attempt
// sent its request, names the unsent one "conn fail: closed before established" (txiki-connect-next-address.patch's
// tjs__lws_connect_reason), and only that wording is a refused connection here; the bare reason is left as it is.
// lws does not say which errno Linux's connect() got: every such failure answers ECONNREFUSED, the one measured.
function _bunFetchError(e) {
  const m = e && typeof e.message === 'string' ? e.message : '';
  const r = /http_proxy -> (\d{3}[^\n]*)/.exec(m);
  if (r) return Object.assign(new Error(`Proxy refused to open a tunnel: ${r[1].trim()}`), { code: 'ERR_PROXY_TUNNEL' });
  if (/conn fail: (?:(?:WSA)?ECONNREFUSED|closed before established)/.test(m)) {
    return Object.assign(new TypeError('ECONNREFUSED: Unable to connect. Is the computer able to access the url?'), { code: 'ECONNREFUSED' });
  }
  return e;
}

// fetch(input, init) — Bun's own init keys (BUN_OPTION_TABLES.fetch), honoured or refused here on every engine (tjs's
// fetch and node's both ignore them, so this is the only place it can be done). A refusal REJECTS, before any request
// is made, as a failed fetch does. tls is checked by _checkBunTls above. What each honoured Bun key does here:
//   timeout     Bun reads it as a switch (measured: a number, even 1, does not time out a 2.5 s answer; false turns
//               Bun's idle timeout off). The engine's fetch has no idle timeout, which is what false asks for; Bun's
//               default one, which a number or true keeps, is not reproduced (BACKLOG.md "fetch has no idle timeout").
//   decompress  false: the body is handed back as the server encoded it. The engine's fetch decodes every encoded
//               body, so false asks the server for none (accept-encoding: identity, unless the caller named one, as
//               the bundle does), and an answer encoded all the same is REFUSED by name rather than handed back decoded.
//   compress    true: Bun gzips the request body and says so (content-encoding: gzip); here likewise, for a body given
//               as a string or bytes (a stream body is refused by name).
//   keepalive   false: the connection is not reused. The engine's fetch never reuses one (BACKLOG.md "node-shim http
//               has no connection pool"), so false is what it does; true, Bun's default, asks for reuse it does not do.
const _BUN_FETCH_KEYS = ['tls', 'timeout', 'decompress', 'compress', 'keepalive', 'verbose', 'unix', 'proxy', 'maxRedirects', 'session', 'protocol'];
function _bunFetchInit(input, init) {
  _bunRefuse('fetch', init);
  const url = input && typeof input === 'object' && 'url' in input ? input.url : input;
  if (init.tls !== undefined) _checkBunTls(init.tls, url, 'fetch');
  const eng = {};
  for (const k of Object.keys(init)) if (!_BUN_FETCH_KEYS.includes(k)) eng[k] = init[k];
  // proxy: the route of every hop, decided here in Bun's terms (_bunProxyPolicy above), the environment's included
  const target = typeof input === 'string' ? input : input && (input.href || input.url) ? String(input.href || input.url) : String(input);
  const policy = _bunProxyPolicy('fetch', init.proxy, target);
  if (policy) eng.proxy = policy;
  if (init.keepalive === false) eng.keepalive = false;
  const wantRaw = init.decompress === false;
  if (wantRaw || init.compress === true) {
    const h = new Headers(init.headers !== undefined ? init.headers : (input && typeof input === 'object' && input.headers) || undefined);
    if (wantRaw && !h.has('accept-encoding')) h.set('accept-encoding', 'identity');
    if (init.compress === true && init.body !== undefined && init.body !== null) {
      const b = init.body;
      let bytes;
      if (typeof b === 'string') bytes = Buffer.from(b, 'utf8');
      else if (ArrayBuffer.isView(b)) bytes = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
      else if (b instanceof ArrayBuffer) bytes = Buffer.from(new Uint8Array(b));
      else throw _bunOptionError('fetch', 'compress', 'only a string or bytes body can be gzipped here; this body is a stream or form');
      eng.body = require('zlib').gzipSync(bytes);
      h.set('content-encoding', 'gzip');
    }
    eng.headers = h;
  }
  return { eng, wantRaw };
}
if (typeof globalThis.fetch === 'function' && !globalThis.fetch.__clodeTlsChecked) {
  const _engineFetch = globalThis.fetch;
  const checked = function fetch(input, init) {
    // an engine with proxy routes takes every request: one that names no proxy still goes where Bun's environment says
    const routes = !!_PROXY_ROUTES();
    if (!routes && (!init || typeof init !== 'object' || !_BUN_FETCH_KEYS.some((k) => init[k] !== undefined))) return _engineFetch.apply(this, arguments);
    let plan;
    try { plan = _bunFetchInit(input, init && typeof init === 'object' ? init : {}); } catch (e) { return Promise.reject(e); }
    const p = _engineFetch.call(this, input, plan.eng).catch((e) => { throw _bunFetchError(e); });
    if (!plan.wantRaw) return p;
    return p.then((r) => {
      const ce = r.headers.get('content-encoding');
      if (ce && !/^\s*identity\s*$/i.test(ce)) {
        try { r.body && r.body.cancel && r.body.cancel(); } catch (_) { /* gone */ }
        throw _bunOptionError('fetch', 'decompress', `the server answered content-encoding '${ce}' and the engine's fetch decodes `
          + 'every encoded body, so the bytes as sent cannot be handed back');
      }
      return r;
    });
  };
  for (const k of Object.getOwnPropertyNames(_engineFetch)) {
    if (!(k in checked)) { try { Object.defineProperty(checked, k, Object.getOwnPropertyDescriptor(_engineFetch, k)); } catch (_) { /* fixed */ } }
  }
  Object.defineProperty(checked, '__clodeTlsChecked', { value: true });
  globalThis.fetch = checked;
}

// The second half of the eager-skew bridge (see _markSnapshotProbed above, and
// _skewContribution in extract-claude-js.cjs). __clodeEnsureSnapshot — patched
// into the bundle — starts snapshot generation; this says when the resulting skew
// probe has actually run, which is when __clodeDoctor.appletSkew is final.
// Guarded and bounded on the far side, so a bundle without the splice, or a run
// that never generates a snapshot, is unaffected.
globalThis.__clodeAwaitSkewProbe = awaitSkewProbe;

// --- require('ws'): npm ws, taking Bun's `proxy` and `tls` --------------------------------------------------------
// Native's `ws` module is Bun's own, and 2.1.337 passes it Bun's options from three places (the Monitor tool, voice,
// whose headers hold the OAuth bearer, and the Chrome bridge). npm ws reads neither `proxy` nor `tls`: until 2026-12-27
// the bundle got npm ws as it is, so under naude always, and under quaude once net.connect was real, those connections
// went DIRECT past a configured proxy, a `tls.ca` was not applied and a client certificate was never sent, all in
// silence. This is native's reading of the two (Bun 1.4.6's thirdparty/ws, and test/fixtures/ws-module-rows.cjs
// recorded in it; test/shim/ws-module-proxy.test.cjs compares):
//   - `proxy` as WebSocket's (_bunProxyPolicy above: explicit only, no_proxy honoured, a bad URL throws at once), or the
//     proxy of an `agent` that names one; asked again for every redirect hop;
//   - an object `tls` REPLACES node's TLS options beside it; without one those count, as on npm ws;
//   - proxy.tls sets the HTTPS proxy's trust. Without it Bun accepts a shared CA list. Share only the CA in that
//     shorthand, never the origin's identity, SNI, callbacks or verification overrides.
// Both clients use npm ws's createConnection hook. Older engines without TLS over an established socket retain the
// libwebsockets fallback for wss through HTTP, with explicit refusals for settings it cannot apply.
const _WS_NODE_TLS = ['rejectUnauthorized', 'ca', 'cert', 'key', 'pfx', 'passphrase', 'servername', 'checkServerIdentity',
  'ciphers', 'secureOptions', 'minVersion', 'maxVersion', 'crl', 'sigalgs', 'ecdhCurve', 'allowPartialTrustChain'];
const _pickSet = (o, keys) => { const out = {}; for (const k of keys) if (o[k] !== undefined && o[k] !== null) out[k] = o[k]; return out; };
// The proxy an agent carries, as native's extractAgentOptions finds it (https-proxy-agent's shape), or undefined
function _agentProxy(agent) {
  if (!agent || typeof agent !== 'object') return undefined;
  const opts = agent.connectOpts || agent.proxyRequestOptions || agent.options;
  const p = (opts && opts.proxy) || agent.proxy;
  const url = (p && p.href) || p;
  if (typeof url !== 'string' || !/^https?:/.test(url)) return undefined;
  const h = agent.proxyHeaders;
  return { url, headers: typeof h === 'function' ? h.call(agent) : h };
}
const _wsTunnelError = (message, code) => Object.assign(new Error(message), code ? { code } : {});
// One owner until a successful CONNECT and (for wss) the inner secureConnect. On synchronous TLS refusal the
// caller still owns the transport. Once tls.connect returns, destroying its result takes both layers down.
function _wsTunnel(route, proxyTls, host, port, url, wrap, cb) {
  const net = require('net');
  const sock = route.secure
    ? require('tls').connect({ ...proxyTls, host: route.host, port: route.port, servername: proxyTls.servername || (net.isIP(route.host) ? '' : route.host) })
    : net.connect({ host: route.host, port: route.port });
  let owner = sock;
  let head = Buffer.alloc(0);
  function finish(error) {
    if (!cb) return;
    const done = cb;
    cb = null;
    sock.removeListener('readable', onReadable);
    sock.removeListener('end', hungUp);
    owner.removeListener('close', hungUp);
    owner.removeListener('secureConnect', ready);
    if (error) owner.destroy();
    done(error, error ? undefined : owner);
    if (!error) process.nextTick(() => owner.removeListener('error', finish));
  }
  const ready = () => finish(null);
  const hungUp = () => finish(_wsTunnelError('socket hang up', 'ECONNRESET'));
  function onReadable() {
    for (let d; cb && (d = sock.read()) !== null;) {
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0 ? head.length > 65536 : end + 4 > 65536) {
        finish(_wsTunnelError(`WebSocket connection to '${url}' failed: the proxy's answer to CONNECT has no end`));
        return;
      }
      if (end < 0) continue;
      const status = /^HTTP\/1\.[01] (\d{3}(?: .*)?)$/.exec(head.toString('latin1', 0, head.indexOf('\r\n')));
      if (!status || !status[1].startsWith('200')) {
        finish(_wsTunnelError(status ? _wsProxyRefusal(url, status[1].trim()) : `WebSocket connection to '${url}' failed: Invalid response from the proxy`));
        return;
      }
      sock.removeListener('readable', onReadable);
      if (wrap) sock.pause();
      const rest = head.subarray(end + 4);
      if (rest.length) sock.unshift(rest);
      if (!wrap) { ready(); return; }
      // Never give HTTP a socket with a pending ServerHello.
      try { owner = wrap(sock); } catch (e) { finish(e); return; }
      sock.removeListener('end', hungUp);
      sock.removeListener('close', hungUp);
      sock.removeListener('error', finish);
      owner.once('error', finish);
      owner.once('close', hungUp);
      owner.once('secureConnect', ready);
      return;
    }
  }
  sock.once('error', finish); // keep a listener during handoff to HTTP
  sock.once('end', hungUp);
  sock.once('close', hungUp);
  sock.on('readable', onReadable);
  const authority = `${net.isIP(host) === 6 ? `[${host}]` : host}:${port}`;
  sock.once(route.secure ? 'secureConnect' : 'connect', () => {
    if (cb) sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${route.headers}\r\n`);
  });
  return (err) => err ? finish(err) : hungUp();
}
function _wsAbort(signal) {
  return Object.assign(_wsTunnelError('The operation was aborted', 'ABORT_ERR'), { name: 'AbortError', cause: signal.reason });
}
// new ws(url, protocols, options), or ws(url, options), in Bun's terms. `real` is npm ws's class (null where it is not
// installed, under tjs), `newTarget` what `new` was applied to.
function _wsClient(real, url, protocols, options, newTarget, globalOptions = null) {
  if (protocols && typeof protocols === 'object' && !Array.isArray(protocols)) { options = protocols; protocols = options.protocols; }
  const given = options || {};
  const agentProxy = given.proxy ? undefined : _agentProxy(given.agent);
  const proxy = given.proxy || agentProxy;
  let u = null;
  try { u = new URL(String(url)); } catch (_) { /* ws says so itself */ }
  const secure = !!u && (u.protocol === 'wss:' || u.protocol === 'https:');
  const { proxy: _p, tls: bunTls, ...opts } = given;
  if (bunTls) {
    if (typeof bunTls !== 'object') throw _tlsRefusal('(object)', 'tls is not an object', 'WebSocket');
    for (const k of [..._WS_NODE_TLS, 'ALPNProtocols', 'secureContext', 'secureProtocol']) delete opts[k];
    // Bun applies tls to a wss: connection only; a redirect may still lead to one
    if (secure || opts.followRedirects) Object.assign(opts, _bunTlsForNode(bunTls));
  }
  let policy = null;
  if (proxy && u) {
    const engine = UNDER_TJS && (!real || (secure && typeof globalThis.__tjs_tls_session !== 'function'));
    if (/\+unix:$/.test(u.protocol)) throw _bunOptionError('WebSocket', 'proxy', 'a connection to a unix socket goes through no proxy');
    const ask = _bunProxyPolicy('WebSocket', proxy, u.href, !engine);
    if (ask(u.href)) {
      if (engine && globalOptions) return _nativeWsClient(url, globalOptions, ask);
      if (engine) return new _EngineWs(u, protocols, opts, bunTls, ask);
      policy = ask;
    } else if (agentProxy || opts.followRedirects) policy = ask;
    // native ignores these beside a proxy, no_proxy or not: the connection is its own to make
    if (policy) for (const k of ['agent', 'createConnection', 'lookup', 'family', 'localAddress', 'localPort']) delete opts[k];
  }
  if (!real) {
    if (typeof _nativeWS !== 'function') _wsFatal();
    return new _EngineWs(u || new URL(String(url)), protocols, opts, bunTls, () => null);
  }
  if (!policy) return Reflect.construct(real, [url, protocols, opts], newTarget);
  const proxyTls = _bunTlsForNode(proxy.tls ?? _pickSet(bunTls || opts, ['ca']));
  delete opts.defaultPort;   // ws's own, which says which scheme a hop has
  const originalHost = u.hostname.replace(/^\[|\]$/g, '');
  const originalPort = Number(u.port || (secure ? 443 : 80));
  let giveUp;
  let stripCredentials = false;
  const finish = opts.finishRequest;
  return Reflect.construct(real, [url, protocols, { ...opts,
    createConnection(o, cb) {
      const net = require('net'); const tls = require('tls');
      const hopSecure = o.defaultPort === 443;
      const changedAuthority = o.host !== originalHost || Number(o.port) !== originalPort;
      stripCredentials = giveUp !== undefined && (changedAuthority || (secure && !hopSecure));
      // Keep the CA list and protocol constraints. Never send a client key's proof to a different peer.
      if (giveUp !== undefined && hopSecure && (changedAuthority || !secure)) {
        o = { ...o, rejectUnauthorized: true };
        for (const key of ['cert', 'key', 'passphrase', 'pfx', 'secureContext', 'session', 'servername', 'checkServerIdentity', 'pskCallback']) delete o[key];
      }
      const connect = (socket) => (hopSecure
        ? tls.connect({ ...o, ...(socket && { socket }), path: undefined, servername: o.servername || (net.isIP(o.host) ? '' : o.host) })
        : socket || net.connect({ ...o, path: undefined }));
      const hop = `${hopSecure ? 'wss' : 'ws'}://${o.host.includes(':') ? `[${o.host}]` : o.host}:${o.port}${o.path === undefined ? '' : o.path}`;
      const route = policy(hop);
      const shown = giveUp === undefined ? u.href : hop;
      giveUp = null;
      if (!route) return connect(null);
      if (opts.signal?.aborted) { process.nextTick(() => cb(_wsAbort(opts.signal))); return undefined; }
      if (hopSecure && UNDER_TJS && typeof globalThis.__tjs_tls_session !== 'function') {
        throw _bunOptionError('WebSocket', 'proxy', 'this engine cannot start TLS inside the redirected tunnel');
      }
      giveUp = _wsTunnel(route, proxyTls, o.host, o.port, shown, hopSecure ? connect : null, (err, socket) => {
        if (err) {
          // Bun and Node spell this verdict differently. The WHATWG constructor also prefixes transport errors.
          if (err.code === 'SELF_SIGNED_CERT_IN_CHAIN') err.message = 'self signed certificate in certificate chain';
          if (globalOptions) {
            const prefix = `WebSocket connection to '${shown}' failed: `;
            if (err.syscall === 'connect' || err.code === 'ECONNREFUSED') err.message = prefix + 'Failed to connect';
            else if (/CERT|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(err.code)) err.message = prefix + 'TLS handshake failed: ' + err.message;
          }
        }
        cb(err, socket);
      });
      return undefined;
    },
    // One deadline across the proxy dial, CONNECT, TLS and upgrade. Each redirect owns its own cancellation.
    finishRequest(req, ws) {
      const stop = giveUp;
      if (stop) {
        const timer = opts.handshakeTimeout > 0 ? setTimeout(() => req.emit('timeout'), opts.handshakeTimeout) : null;
        const abort = () => stop(_wsAbort(opts.signal));
        const cleanup = () => {
          clearTimeout(timer);
          if (opts.signal) opts.signal.removeEventListener('abort', abort);
          stop();
        };
        req.once('abort', cleanup);
        req.once('error', cleanup);
        req.once('close', cleanup);
        req.once('upgrade', cleanup);
        if (opts.signal) {
          if (opts.signal.aborted) abort();
          else opts.signal.addEventListener('abort', abort, { once: true });
        }
      }
      // npm ws omits its own credential check when anyone listens for 'redirect', even a passive observer.
      // Apply the same boundary before ending the request or handing it to the caller's finishRequest.
      if (stripCredentials && (req.hasHeader('authorization') || req.hasHeader('cookie'))) {
        // An early flush can already have serialized the headers. Discard the queued request before
        // the asynchronous connection callback can supply a socket.
        if (req.headersSent) {
          req.destroy(_wsTunnelError('Cannot forward credentials on a WebSocket redirect'));
          if (stop) stop();
          return;
        }
        req.removeHeader('authorization');
        req.removeHeader('cookie');
      }
      if (finish) finish(req, ws); else req.end();
    },
  }], newTarget);
}
// ws's client over the engine's WebSocket: what the bundle asks of one (events, send, close, terminate, readyState),
// used without npm ws and on older engines without TLS over a supplied transport.
//
// DIVERGENCES, by name: an upgrade the server refuses gives ws's error, without 'unexpected-response'
// (the engine has no response object); 'ping' and 'pong' events do not come and ping(), pong(), pause() are refused (the
// engine answers pings itself); terminate() is a close; close() with no code or one of 1001-1014 sends 1000.
const _WS_ENGINE_REFUSED = { followRedirects: [false], maxPayload: [], protocolVersion: [13], finishRequest: [], signal: [],
  autoPong: [true], secureContext: [], secureProtocol: [], generateMask: [] };
function _checkEngineWsOptions(opts, tls, url, native) {
  for (const [k, inert] of Object.entries(_WS_ENGINE_REFUSED)) {
    const v = opts[k];
    if (v !== undefined && v !== null && !inert.includes(v)) throw _bunOptionError('WebSocket', k, 'the native WebSocket has no setting for it');
  }
  // Only the ws-shaped adapter below implements its own handshake timer.
  if (native && opts.handshakeTimeout > 0) throw _bunOptionError('WebSocket', 'handshakeTimeout', 'the native WebSocket has no handshake timer');
  _checkBunTls(tls, url, 'WebSocket');
}
class _EngineWs extends require('events') {
  constructor(u, protocols, opts, bunTls, policy) {
    super();
    if (protocols === undefined) protocols = opts.protocols;
    const list = protocols === undefined || protocols === null ? [] : [].concat(protocols);
    const target = new URL(u.href);
    if (target.protocol === 'https:' || target.protocol === 'http:') target.protocol = target.protocol.replace('http', 'ws');
    if (target.hash) throw new SyntaxError('The URL contains a fragment identifier');
    _checkEngineWsOptions(opts, bunTls || _pickSet(opts, [..._WS_NODE_TLS, 'ALPNProtocols']), target.href, false);
    const headers = {};
    for (const [k, v] of Object.entries(opts.headers || {})) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
    if (opts.origin) headers.Origin = opts.origin;
    this.url = target.href;
    if (target.username || target.password) {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')) {
        headers.Authorization = `Basic ${Buffer.from(`${decodeURIComponent(target.username)}:${decodeURIComponent(target.password)}`).toString('base64')}`;
      }
      target.username = target.password = '';
    }
    this.readyState = 0;
    this.binaryType = 'nodebuffer';
    this._timer = null;
    const ws = this._ws = new _nativeWS(target.href, { headers, protocols: list, proxy: policy });
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', () => {
      if (this.readyState !== 0) return;
      clearTimeout(this._timer);
      this.readyState = 1;
      this.emit('open');
    });
    ws.addEventListener('message', (e) => {
      if (this.readyState === 0 || this.readyState === 3) return;
      const binary = typeof e.data !== 'string';
      const b = Buffer.from(e.data);
      this.emit('message', !binary || this.binaryType === 'nodebuffer' ? b : this.binaryType === 'fragments' ? [b] : e.data, binary);
    });
    ws.addEventListener('error', (e) => {
      if (this.readyState === 3) return;
      const m = String((e && e.message) || 'WebSocket error');
      const refusal = /http_proxy -> (\d{3}[^\n]*)/.exec(m);
      const upgrade = /upgrade response not 101: (\d{3})/.exec(m);
      const dial = /conn fail: (?:WSA)?(E[A-Z0-9]+)/.exec(m);
      const route = policy(target.href) || { host: target.hostname, port: target.port || 443 };
      this._fail(refusal ? new Error(_wsProxyRefusal(target.href, refusal[1].trim()))
        : dial ? Object.assign(new Error(`connect ${dial[1]} ${route.host}:${route.port}`), { code: dial[1], syscall: 'connect', address: route.host, port: Number(route.port) })
          : upgrade ? new Error(`Unexpected server response: ${upgrade[1]}`)
          : new Error(/upgrade response not 101/.test(m) ? 'Unexpected server response (this engine does not say which)' : m));
    });
    ws.addEventListener('close', (e) => this._over((e && e.code) ?? 1006, String((e && e.reason) || '')));
    if (opts.handshakeTimeout > 0) this._timer = setTimeout(() => this._abandon('Opening handshake has timed out'), opts.handshakeTimeout);
  }
  _fail(err) { if (this.readyState !== 1) this.readyState = 2; this.emit('error', err); }
  _over(code, why) {
    if (this.readyState === 3) return;
    clearTimeout(this._timer);
    this.readyState = 3;
    this.emit('close', code, Buffer.from(why));
  }
  // as ws gives up a handshake: the error, then the close, on the next tick
  _abandon(message) {
    if (this.readyState !== 0) return;
    this.readyState = 2;
    clearTimeout(this._timer);
    process.nextTick(() => { if (this.readyState === 3) return; try { this.emit('error', new Error(message)); } finally { this._over(1006, ''); } });
    try { this._ws.close(); } catch (_) { /* never opened */ }
  }
  get protocol() { return this._ws.protocol; }
  get extensions() { return ''; }
  get bufferedAmount() { return this._ws.bufferedAmount; }
  get isPaused() { return false; }
  send(data, options, cb) {
    if (this.readyState === 0) throw new Error('WebSocket is not open: readyState 0 (CONNECTING)');
    if (typeof options === 'function') { cb = options; options = undefined; }
    const o = options || {};
    if (o.fin === false) throw _bunOptionError('WebSocket', 'fin', 'the engine sends whole messages');
    if (this.readyState !== 1) {
      if (cb) process.nextTick(cb, new Error(`WebSocket is not open: readyState ${this.readyState} (${this.readyState === 2 ? 'CLOSING' : 'CLOSED'})`));
      return;
    }
    if (typeof data === 'number') data = String(data);
    const text = o.binary === undefined ? typeof data === 'string' : !o.binary;
    const bytes = () => (Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data || ''));
    this._ws.send(text ? (typeof data === 'string' ? data : bytes().toString('utf8')) : bytes());
    if (cb) process.nextTick(cb);
  }
  close(code, reason) {
    if (this.readyState === 0) { this._abandon('WebSocket was closed before the connection was established'); return; }
    if (this.readyState !== 1) return;
    this.readyState = 2;
    this._ws.close(code >= 3000 && code <= 4999 ? code : 1000, reason === undefined ? '' : String(reason));
  }
  terminate() {
    if (this.readyState === 0) { this._abandon('WebSocket was closed before the connection was established'); return; }
    if (this.readyState === 3) return;
    try { this._ws.close(); } catch (_) { /* already closing */ }
    process.nextTick(() => this._over(1006, ''));
  }
  // the WHATWG face ws has as well
  addEventListener(type, fn, o) {
    const h = typeof fn === 'function' ? fn : fn && fn.handleEvent.bind(fn);
    const wrapped = { open: () => h({ type, target: this }), close: (code, why) => h({ type, target: this, code, reason: String(why), wasClean: code !== 1006 }),
      error: (e) => h({ type, target: this, error: e, message: e.message }),
      message: (d, binary) => h({ type, target: this, data: binary ? d : String(d) }) }[type];
    if (!h || !wrapped) return;
    wrapped.listener = fn;
    if (o && o.once) this.once(type, wrapped); else this.on(type, wrapped);
  }
  removeEventListener(type, fn) { for (const l of this.listeners(type)) if (l === fn || l.listener === fn) this.removeListener(type, l); }
}
for (const name of ['ping', 'pong', 'pause', 'resume']) {
  _EngineWs.prototype[name] = function () { throw _bunOptionError('WebSocket', name, 'a wss: connection through a proxy is the engine\'s own WebSocket, which has no such call'); };
}
for (const [i, name] of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].entries()) {
  Object.defineProperty(_EngineWs.prototype, name, { value: i });
}

// What require('ws') answers: npm ws in every respect but how a client is made.
let _wsFace = null;
function _wsModule() {
  if (_wsFace) return _wsFace;
  _wsFace = new Proxy(_ws, {
    construct: (target, args, newTarget) => _wsClient(target, args[0], args[1], args[2], newTarget === _wsFace ? target : newTarget),
    get: (target, k, self) => (k === 'WebSocket' || k === 'default' ? (target[k] === undefined ? undefined : _wsFace) : Reflect.get(target, k, self)),
  });
  return _wsFace;
}

// A ws-shaped module for the TJS BRING-UP PATH ONLY, when the real `ws` isn't
// loadable (where it is, it loads and connects under node-shim, test/shim/node-shim-ws-client.test.cjs). The -p path merely
// CAPTURES ws at module-load time (`P(require("ws"))`) and never opens a socket, so the capture defers, and only
// CONSTRUCTING a WebSocket/Server fails loud.
// Under real Node hosting, `ws` is a REQUIRED dep (bundled-deps decision,
// BACKLOG.md "ws / bundled-deps": missing required dep = broken build): a failed
// require('ws') is fatal AT REQUIRE — a plain throw would be swallowed by the
// bundle's render-gating promise and the TUI would hang blank. Fail-loud contract
// locked by test/shim/websocket.test.cjs; the tjs deferral by
// test/shim/node-shim-bunshim.test.cjs.
function _wsServerFatal() { _wsFatal(); }
function _wsLazy(url, protocols, options) { return _wsClient(null, url, protocols, options, null); }
const _wsLazyModule = Object.assign(_wsLazy, {
  WebSocket: _wsLazy, default: _wsLazy, CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3,
  WebSocketServer: _wsServerFatal,
  Server: _wsServerFatal,
  createWebSocketStream: _wsServerFatal,
});

// undici: Node bundles undici internally but doesn't expose the bare module, and
// the bundle's proxy path does require("undici").setGlobalDispatcher(new
// EnvHttpProxyAgent(...)). We don't reimplement undici — real proxying is delegated
// to Node via NODE_USE_ENV_PROXY (the clode launcher sets it). This stub only keeps
// the proxy-setup code from throwing: every member is a no-op, callable AND newable.
const _undiciNoop = new Proxy(function () {}, {
  get: () => _undiciNoop,
  apply: () => undefined,
  construct: () => ({}),
});
const undiciStub = new Proxy({ __hostStub: true }, {
  get(_t, prop) {
    if (prop === '__hostStub') return true;
    if (prop === '__esModule') return false;
    if (prop === 'default') return undiciStub;
    return _undiciNoop;
  },
});
const HOST_MODULES = { undici: undiciStub };

const _load = Module._load;
Module._load = function (request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(BUN_BUILTINS, request)) return BUN_BUILTINS[request];
  // `ws` is a required host dependency: real module if installed, else fail loud
  // AT REQUIRE (no silent no-connect stub — see the WebSocket adapter above).
  // Only the tjs bring-up path defers to first USE via the lazy module.
  if (request === 'ws') {
    if (_ws) return _wsModule();
    if (UNDER_TJS) return _wsLazyModule;
    _wsFatal();
  }
  if (Object.prototype.hasOwnProperty.call(HOST_MODULES, request)) {
    try { return _load.call(this, request, parent, isMain); }   // prefer a real install
    catch (_) { return HOST_MODULES[request]; }                 // else the host stub
  }
  return _load.call(this, request, parent, isMain);
};

module.exports = Bun;
module.exports.__bunFFI = BUN_BUILTINS['bun:ffi'];
// Straight from PROVIDES (the declaration at the top of this file), NOT
// Object.keys() of the tables: clode's dep-closure gate reads that same literal
// out of this file's TEXT — it has no interpreter to spare (see PROVIDES). Both
// consumers therefore read one list, so what a running shim reports and what the
// gate believes cannot disagree. test/build/dep-closure.test.cjs keeps the list
// honest against the tables it names.
module.exports.__hostModules = PROVIDES.hostModules;        // external npm modules we stub
module.exports.__bunBuiltins = PROVIDES.bunBuiltins;        // bun: modules we resolve
module.exports.rewriteSnapshot = rewriteSnapshot;
module.exports.collectShadows = collectShadows;
module.exports.parseShadow = parseShadow;               // for test/build-gates/shadow-writer-gates.test.cjs
module.exports.SHADOW_ARG_SPELLINGS = SHADOW_ARG_SPELLINGS; //   (0b: the gate must use this, not restate it)
module.exports._wsArgs = _wsArgs;
module.exports._bunFetchError = _bunFetchError; // for test/connect-refused-wording.test.cjs (the engine's refused-connect wording)
module.exports._checkBunTls = _checkBunTls;     // for test/shim/node-shim-tls-options.test.cjs (the fetch/WebSocket tls table)
module.exports._bunOptionTables = { tables: BUN_OPTION_TABLES, inert: _BUN_INERT, refusedEverywhere: _BUN_REFUSED_EVERYWHERE };
module.exports._bunTlsKeys = { honoured: BUN_TLS_HONOURED, falseIsUnset: BUN_TLS_FALSE_IS_UNSET, refused: BUN_TLS_REFUSED };
module.exports.warnAppletSkew = warnAppletSkew;
module.exports.awaitSkewProbe = awaitSkewProbe;
module.exports._markSnapshotProbed = _markSnapshotProbed;   // for test/build/extract-hooks.test.cjs
module.exports.CLODE_SHADOWS = CLODE_SHADOWS;
module.exports.RG_PATH = RG_PATH;               // quaude's own rg path, stated once above (test/shim/bun-shim-which.test.cjs, rg-differential)
globalThis.Bun = globalThis.Bun || module.exports;   // ensure global even if required directly
