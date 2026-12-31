'use strict';
// THE DEBUG-LOG GATE: every run of a built quaude (or of the carve under tjs + node-shim) writes a --debug-file, and
// the log is held to test/lib/debug-log-scan.cjs before the test may pass. The harness choke points call it, so a driver
// written tomorrow inherits it: test/lib/tool-driver.cjs (every tool driver, -p and the interactive pty turn, and so the
// NetBSD/arm64 evidence lanes that run those drivers in the guest), test/lib/frame-oracle.cjs (the interactive frame and
// session diffs); every other caller wraps its run in runScanned (the quaude-model runners of test/lib/oracle-models.cjs
// included) or calls assertDebugLogClean itself; and test/fidelity/debug-log-errors.test.cjs (a -p turn) and
// debug-log-interactive.test.cjs (a pty session) exist for it. test/ci/debug-log-gate-coverage.test.cjs fails
// on a file that spawns a quaude any other way without naming why.
//
// WHY. quaude's --debug log said, for weeks, `zlib.gzipSync not implemented`, `A bundled root does not parse: TypeError:
// not a function` (16 times a start), `timeout of 5000ms exceeded` on every redirect-following request, and `connect
// ETIMEDOUT`, while every visible turn still answered. A human read ONE live NetBSD log (2026-11-23) and found all four.
// The drivers ran quaude hundreds of times a day; nothing read what it logged.
//
// TWO MODES.
//   differential  a reference log of the same scenario exists (native Claude Code beside quaude in a tool driver, the
//                 reference side of a frame-oracle capture, naude beside quaude): debug-log-scan's three checks, all of
//                 them (shim faults; timeouts the reference lacks; [ERROR] shapes the reference lacks, less KNOWN).
//   absolute      no reference ran (NetBSD has no native; a CI suite row's minimised carve does not run): shim faults
//                 and every timeout shape, less KNOWN. The [ERROR] shapes are not judged without a reference (native
//                 logs some on every turn: a 401 from api.anthropic.com for the mock key, the lock-file ENOENT).
//
// THE NETWORK. 2.1.330 sends its bootstrap, fast-mode probe, MCP registry and event export to https://api.anthropic.com
// whatever ANTHROPIC_BASE_URL says, and nothing in the bundle moves them: BASE_API_URL comes from a config chosen by a
// function that returns "prod" on every build, CLAUDE_CODE_CUSTOM_OAUTH_URL is refused unless it is one of three
// Anthropic hosts, and CLAUDE_LOCAL_OAUTH_API_BASE is read only by the "local" config that "prod" never selects
// (measured in the 2.1.330 carve, 2026-11-23). Turning the traffic off (CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC) would
// also turn off the requests that found the Writable _final bug, so the gate keeps them and says where it depends on the
// host: in differential mode both sides meet the same network, so an unreachable host cancels out; in absolute mode a
// timeout is a finding only when api.anthropic.com answered HTTPS from this box within 5 s at judgment time (apiReachable), and the
// result carries a note saying the timeout rule was not applied when it did not.
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { findings, shape } = require('./debug-log-scan.cjs');

// KNOWN: the lines quaude may log that the rules would otherwise fail, [{ match, reason, example }]. `match` is tested
// against the line and against its shape (numbers folded to N, paths to <path>); `example` is a verbatim line it must
// match both ways (test/fidelity/debug-log-errors.test.cjs holds every entry to its example). Each is a RULED or
// FILED divergence, and its reason names where: the backlog item whose closing retires it. Adding one is a decision; never "noise".
const KNOWN = Object.freeze([
  { match: /\[uds-messaging\] Failed to create server: Error: quaude does not support the sandbox yet: net\.createServer/,
    reason: 'net.createServer is an honest throwing stub (USER ruling M1, 2026-11-18; test/shim-surface/golden.json, the '
      + 'http.request/net.createServer note; BACKLOG "`net.createServer` is a named throwing stub"): quaude serves no UDS '
      + 'messaging socket',
    example: '2026-11-23T13:29:30.313Z [ERROR] [uds-messaging] Failed to create server: Error: quaude does not support the sandbox yet: net.createServer' },
  { match: /is configured to go through the proxy .* but this client cannot tunnel TLS through a proxy/,
    reason: 'ERR_SHIM_HTTPS_PROXY_UNSUPPORTED, the honest refusal of an https origin through an HTTP(S)_PROXY (BACKLOG '
      + '"HTTP(S)_PROXY is silently ignored under quaude", its STILL OPEN half: the engine cannot start TLS on the CONNECT '
      + 'tunnel\'s socket). test/fidelity/webfetch.test.cjs routes every non-local request to a dead proxy on purpose, '
      + 'so its quaude turn logs this for api.anthropic.com where native logs a refused connection',
    example: '2026-11-24T02:15:29.995Z [ERROR] Failed to fetch MCP registry: node-shim: https://api.anthropic.com is configured to go through the proxy http://127.0.0.1:62215/, but this client cannot tunnel TLS through a proxy: a CONNECT tunnel needs TLS started over an existing socket' },
  { match: /[1N]P event logging: (?:\d+|N) events failed to export \(this runtime has no Bun\.FetchSession\)/,
    reason: 'the 1P exporter posts through Bun.FetchSession, which neither bun-shim nor naude provides (BACKLOG "1P event '
      + 'export never sends under quaude or naude: neither runtime has `Bun.FetchSession`"). naude logs it too, so a '
      + 'naude reference cancels it; native Bun sends, so against native it is quaude-only',
    example: '2026-11-23T13:25:21.281Z [ERROR] 1P event logging: 5 events failed to export (this runtime has no Bun.FetchSession)' },
  { match: /\[ERROR\] Failed to save config with lock: Error: ENOENT: no such file or directory, lstat '(?:[^']*\.claude\.json|<path>)'/,
    reason: 'the BUNDLE\'s first-run config race, on either runtime: naude logs it in one fresh home and not the next, '
      + 'so a differential read sees it on one side by chance (BACKLOG "The bundle\'s first-run config race logs `Failed '
      + 'to save config with lock: ... ENOENT` on either runtime"). Not a shim divergence',
    example: "2026-11-24T03:08:01.446Z [ERROR] Failed to save config with lock: Error: ENOENT: no such file or directory, lstat '/var/folders/y5/T/lockenoent-HnUhgE/quaude/.claude.json'" },
  { match: /\[ERROR\] (?:\[Bootstrap\] fetch failed|Failed to fetch org fast mode status, standing on disabled \(network_error\)): AxiosError: Request failed with status code (?:401|N)$/,
    reason: 'the BUNDLE\'s startup fetches (2.1.337) answered 401 by the mock, on every runtime: native, naude and quaude '
      + 'all log both lines whenever the turn outlives the fetch (~0.5 s), and a short reference turn under the full '
      + 'suite\'s load can exit first, so a differential read sees them on one side by chance (BACKLOG, the 2.1.337 '
      + 'entry: "a race on either runtime"). Not a shim divergence',
    example: '2026-12-06T23:08:10.962Z [ERROR] [Bootstrap] fetch failed: AxiosError: Request failed with status code 401' },
]);
// THE ONE EXCUSE FOR ANOTHER HOST: the bundle also ships its own logs to Datadog, with the same 5 s timeout, and apiReachable
// says nothing about that host. One slow flush there failed 20 tool rows whose every answer equalled native's (Mavericks
// rig, 2026-12-26; musl, 2026-12-25). So a flush that timed out ALONE is a note. Beside any other timeout it is a finding:
// a quaude whose requests hang (the Writable _final bug) times out on every host, and its other lines say so.
// A timeout the reference logged too does not count as another: that is the network failing both sides.
const FLUSH_TIMEOUT = /Failed to flush logs to Datadog: \S*Error: timeout of (?:\d+|N)ms exceeded$/;
function excuseLoneFlush(f, label, out) {
  const flushes = f.timeouts.filter((l) => FLUSH_TIMEOUT.test(l));
  if (!flushes.length || flushes.length !== f.timeouts.length) return f;
  out.excused.push(`${label}: ${flushes.length} log flush(es) to Datadog timed out and no other request did, so they were NOT judged`);
  out.notes.push(...out.excused);
  return { ...f, timeouts: [], newErrors: f.newErrors.filter((s) => !FLUSH_TIMEOUT.test(s)) };
}
const isKnown = (line, known) => known.some((k) => k.match.test(line) || k.match.test(shape(line)));

const DEBUG_LINE = /^\S+ \[(DEBUG|INFO|WARN|ERROR)\] /m;
// Flags, so they go BEFORE any `--` in the argv: after it they are prompt words, and the run writes no log (a case of
// test/fidelity/agentic-sandbox-fail-closed.test.cjs that ends `-- <prompt>` did exactly that; this gate said so).
const debugFileArgs = (file) => ['--debug-file', file];
function readLog(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// Did api.anthropic.com answer an HTTPS request from this box within 5 s, the timeout the bundle's own requests use?
// Asked in a child so a caller that is not async can ask it too, and asked again once a minute rather than once per
// process: on a8976d29 (CI 49227264243, darwin) a TCP connect asked at the start said "reachable" while, minutes
// later, the bundle's Datadog flush and bootstrap timed out at 5 s and native's own interactive turn hung, so the gate
// failed quaude for the runner's network. A TCP accept is not an answer: the timeouts are HTTP timeouts.
// CLODE_DEBUG_LOG_NETWORK=reachable|unreachable answers it without asking (a test of the gate, or a box that knows).
const REACH_TTL_MS = 60000;
let reach;
let reachAt = 0;
const PROBE = "const r=require('node:https').get('https://api.anthropic.com/',{timeout:5000},(res)=>{res.resume();process.exit(0)});"
  + "r.on('timeout',()=>process.exit(1));r.on('error',()=>process.exit(1));";
const probeHttps = () => spawnSync(process.execPath, ['-e', PROBE], { timeout: 10000, stdio: 'ignore' }).status === 0;
function apiReachable(env = process.env, now = Date.now(), probe = probeHttps) {
  if (env.CLODE_DEBUG_LOG_NETWORK === 'reachable') return true;
  if (env.CLODE_DEBUG_LOG_NETWORK === 'unreachable') return false;
  if (reach === undefined || !(now >= reachAt && now - reachAt <= REACH_TTL_MS)) {
    reach = probe();
    reachAt = now;
  }
  return reach;
}

// judgeDebugLog({ label, quaude, reference, known, reachable }) -> { findings: [string], notes: [string], mode }
//   quaude     the subject's log text (null: it wrote none, itself a finding: the debug file was not honoured)
//   reference  the reference side's log text of the same scenario, or null/undefined when none ran
function judgeDebugLog({ label = 'quaude', quaude, reference, known = KNOWN, reachable } = {}) {
  const out = { findings: [], notes: [], excused: [], mode: null };
  if (quaude == null) {
    out.findings.push(`${label} wrote no debug log (--debug-file not honoured, or it died first), so nothing it logged could be judged`);
    return out;
  }
  if (!DEBUG_LINE.test(quaude)) {
    out.findings.push(`${label}'s debug log holds no debug line (${quaude.length} bytes${quaude ? `, beginning ${JSON.stringify(quaude.slice(0, 200))}` : ''}), so nothing it logged could be judged`);
    return out;
  }
  if (reference != null && DEBUG_LINE.test(reference)) {
    out.mode = 'differential';
    const f = excuseLoneFlush(findings({ quaude, naude: reference }), label, out);
    for (const l of f.shimFaults) if (!isKnown(l, known)) out.findings.push(`shim fault: ${l}`);
    for (const l of f.timeouts) if (!isKnown(l, known)) out.findings.push(`timeout the reference does not log: ${l}`);
    for (const s of f.newErrors) if (!isKnown(s, known)) out.findings.push(`[ERROR] shape the reference does not log (KNOWN does not name it): ${s}`);
    return out;
  }
  out.mode = 'absolute';
  out.notes.push(`${label}: no reference log for this scenario, so the absolute rules alone (shim faults, timeouts; KNOWN)`);
  const f = excuseLoneFlush(findings({ quaude, naude: '' }), label, out);
  for (const l of f.shimFaults) if (!isKnown(l, known)) out.findings.push(`shim fault: ${l}`);
  const net = reachable === undefined ? apiReachable() : reachable;
  if (net) {
    for (const l of f.timeouts) if (!isKnown(l, known)) out.findings.push(`timeout: ${l}`);
  } else if (f.timeouts.length) {
    out.notes.push(`${label}: api.anthropic.com did not answer HTTPS from this box within 5 s, so ${f.timeouts.length} timeout line(s) `
      + 'were NOT judged (absolute mode has no reference to cancel the network out)');
  }
  return out;
}

// The judgement as a test failure: throws an Error naming every offending line, else returns the judgement.
function assertDebugLogClean(args) {
  const j = judgeDebugLog(args);
  if (j.findings.length) {
    const label = args.label || 'quaude';
    throw new Error(`${label}'s --debug log (${j.mode || 'unread'}) says what it must not `
      + '(test/lib/debug-log-gate.cjs; the class: a shim failure the visible turn hides):\n  '
      + j.findings.join('\n  ') + (j.notes.length ? `\n${j.notes.join('\n')}` : ''));
  }
  for (const e of j.excused) console.error(`debug-log-gate: ${e}`);   // said on a pass too: nothing else prints it
  return j;
}

// ONE quaude run, its log read and judged: run(extraArgs) spawns the subject with extraArgs (the --debug-file flags)
// appended to its argv and returns (or resolves to) its result; the log at `file` is then judged against
// opts.reference (a reference side's log text, or none) and removed. A finding throws; else the result is returned
// with .debugLog (the text) and .debugJudgement. Sync when run is.
function runScanned(file, run, opts = {}) {
  fs.rmSync(file, { force: true });
  const judge = (r) => {
    const log = readLog(file);
    fs.rmSync(file, { force: true });
    const j = assertDebugLogClean({ label: opts.label, quaude: log, reference: opts.reference });
    return Object.assign(r, { debugLog: log, debugJudgement: j });
  };
  const r = run(debugFileArgs(file));
  return r && typeof r.then === 'function' ? r.then(judge) : judge(r);
}
// A reference side's run, its log kept for the subject's judgement (never judged itself): -> result with .debugLog.
function runReference(file, run) {
  fs.rmSync(file, { force: true });
  const keep = (r) => { const log = readLog(file); fs.rmSync(file, { force: true }); return Object.assign(r, { debugLog: log }); };
  const r = run(debugFileArgs(file));
  return r && typeof r.then === 'function' ? r.then(keep) : keep(r);
}

module.exports = { KNOWN, isKnown, runScanned, runReference, DEBUG_LINE, debugFileArgs, readLog, apiReachable, judgeDebugLog, assertDebugLogClean };
