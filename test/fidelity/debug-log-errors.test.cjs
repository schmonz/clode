'use strict';
// quaude's --debug log, READ: the same -p turn under naude (node cli.cjs, the reference runtime) and quaude (tjs
// loader cli.cjs), each against a fresh mock, and quaude's log held to test/lib/debug-log-scan.cjs's three checks: no
// shim-fault line at any level, no request-timeout line naude does not also log, no [ERROR] shape naude does not
// log unless KNOWN names it with its reason.
//
// WHY. Every gap this found was already printed in a debug log a driver produced and nobody read (debug-log-scan.cjs
// has the list). A row that only judges stdout passes a quaude whose telemetry, CA trust and first-party requests are
// all failing underneath, because the turn still answers PONG.
//
// THE NETWORK. ANTHROPIC_BASE_URL moves only the Messages traffic; 2.1.330's bootstrap, fast-mode probe, MCP
// registry and event export go to https://api.anthropic.com whatever it says (cn().BASE_API_URL is "prod" on every
// build), and with the mock's fake key that host answers 401. Both engines make those requests, so a request quaude
// never finishes shows up as a timeout shape naude does not have, and a request it never sends as an [ERROR] shape
// naude has and quaude does not (or the reverse), whichever host answers. Making them hermetic is not possible from
// here: a TLS-intercepting proxy works for naude, but node-shim's https cannot tunnel TLS through a proxy yet
// (measured 2026-11-23; its own branded refusal).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { throwawayHome } = require('../lib/throwaway-home.cjs');
const { REPO, tjsPath, skipUnlessTjs, isApeFile, wantsTrampoline, LOADER } = require('../lib/node-shim-helper.cjs');
const { startMockAnthropic, cannedSSE } = require('../lib/mock-anthropic-helper.cjs');
const { findings, shape } = require('../lib/debug-log-scan.cjs');
const { KNOWN, judgeDebugLog, assertDebugLogClean } = require('../lib/debug-log-gate.cjs');

function providerBin() { const p = process.env.CLODE_PROVIDER_BIN; return p && fs.existsSync(p) ? p : null; }

// KNOWN, the RULED or FILED lines with their reasons, is test/lib/debug-log-gate.cjs's: one list for every run the gate reads.
// THE RED RUNS, verbatim. The first two are from a live NetBSD/arm64 quaude --debug-file log (2026-11-23); the
// timeout lines are the Writable-without-_final hang as the bundle logged it; the connect line is this row's own
// first run on darwin-arm64 (2026-11-23), before connect-multiple stopped abandoning slow TLS handshakes.
const RED = {
  zlib: '2026-11-23T10:41:07.311Z [ERROR] 1P event logging: 181 events failed to export (node-shim: zlib.gzipSync not implemented (tjs has no native zlib; the -p mock path sends no compressed bodies))',
  x509: '2026-11-23T10:40:58.020Z [ERROR] CA certs: A bundled root does not parse: TypeError: not a function',
  bootstrap: '2026-11-23T10:41:03.118Z [DEBUG] [Bootstrap] Fetch failed: ECONNABORTED',
  axiosTimeout: '2026-11-23T10:41:03.119Z [ERROR] [Bootstrap] fetch failed: AxiosError: timeout of 5000ms exceeded',
  catalog: '2026-11-23T10:41:08.502Z [ERROR] [servedCatalog] fetch (org) failed: timeout',
  connect: '2026-11-23T13:25:06.533Z [ERROR] [Bootstrap] fetch failed: Error: ETIMEDOUT: connect ETIMEDOUT 160.79.104.10:443; EHOSTUNREACH: host is unreachable (api.anthropic.com:443)',
};
// What naude logs on the same turn (2026-11-23, darwin-arm64): none of it is a finding.
const NAUDE = [
  '2026-11-23T13:25:21.165Z [ERROR] Failed to save config with lock: Error: ENOENT: no such file or directory, lstat \'/private/var/folders/y5/x/T/errlog-cfg-DIH5JS/.claude.json\'',
  '2026-11-23T13:25:21.281Z [ERROR] 1P event logging: 5 events failed to export (this runtime has no Bun.FetchSession)',
  '2026-11-23T13:25:22.770Z [ERROR] [Bootstrap] fetch failed: AxiosError: Request failed with status code 401',
  '2026-11-23T13:25:22.787Z [DEBUG] [Bootstrap] Fetch failed: 401',
].join('\n');
const DEBUG_LINE = /^\S+ \[DEBUG\] /m;

test('the debug-log scan finds every red line, and nothing in what naude also logs', () => {
  const quaudeGreen = [
    '2026-11-23T13:29:30.072Z [ERROR] Failed to save config with lock: Error: ENOENT: no such file or directory, lstat \'/var/folders/y5/x/T/errlog-cfg-EflOvL/.claude.json\'',
    '2026-11-23T13:29:30.278Z [ERROR] 1P event logging: 9 events failed to export (this runtime has no Bun.FetchSession)',
    '2026-11-23T13:29:30.313Z [ERROR] [uds-messaging] Failed to create server: Error: quaude does not support the sandbox yet: net.createServer',
    '2026-11-23T13:29:30.899Z [ERROR] [Bootstrap] fetch failed: AxiosError: Request failed with status code 401',
  ].join('\n');
  assert.deepStrictEqual(judgeDebugLog({ quaude: quaudeGreen, reference: NAUDE }).findings, []);
  const f = (line) => findings({ quaude: `${quaudeGreen}\n${line}`, naude: NAUDE });
  assert.deepStrictEqual(f(RED.zlib).shimFaults, [RED.zlib]);
  assert.deepStrictEqual(f(RED.x509).shimFaults, [RED.x509]);
  for (const k of ['bootstrap', 'axiosTimeout', 'catalog', 'connect']) assert.deepStrictEqual(f(RED[k]).timeouts, [RED[k]], k);
  for (const k of ['zlib', 'x509', 'axiosTimeout', 'catalog', 'connect']) assert.strictEqual(f(RED[k]).newErrors.length, 2, k);   // + the uds line
  // the gate, as every harness applies it: each red line is a finding, differential and absolute alike
  for (const k of Object.keys(RED)) {
    const q = `${quaudeGreen}\n${RED[k]}`;
    assert.ok(judgeDebugLog({ quaude: q, reference: NAUDE }).findings.some((x) => x.includes(RED[k].slice(25))), `differential: ${k}`);
    assert.ok(judgeDebugLog({ quaude: q, reachable: true }).findings.some((x) => x.includes(RED[k].slice(25))), `absolute: ${k}`);
  }
  // absolute, unreachable host: a timeout is not judged, and the result SAYS so (never silent)
  const off = judgeDebugLog({ quaude: `${quaudeGreen}\n${RED.axiosTimeout}`, reachable: false });
  assert.deepStrictEqual(off.findings, []);
  assert.match(off.notes.join('\n'), /did not answer HTTPS[\s\S]*NOT judged/);
  // the uds line is a finding unless KNOWN names it
  assert.strictEqual(judgeDebugLog({ quaude: quaudeGreen, reference: NAUDE, known: [] }).findings.length, 1);
  assert.ok(KNOWN.every((k) => k.match instanceof RegExp && /BACKLOG/.test(k.reason)), 'every KNOWN entry names its backlog item');
  for (const k of KNOWN) {
    assert.ok(k.match.test(k.example) && k.match.test(shape(k.example)), `KNOWN ${k.match} matches its example, raw and as a shape`);
    assert.deepStrictEqual(judgeDebugLog({ quaude: k.example, reachable: true }).findings, [], `KNOWN ${k.match} exempts its example (absolute)`);
    assert.deepStrictEqual(judgeDebugLog({ quaude: k.example, reference: NAUDE }).findings, [], `KNOWN ${k.match} exempts its example (differential)`);
  }
  // no log at all is a finding: the debug file was not honoured
  assert.match(judgeDebugLog({ quaude: null }).findings[0], /wrote no debug log/);
  // a timeout naude logs too is the network's, not quaude's
  assert.deepStrictEqual(findings({ quaude: RED.axiosTimeout, naude: RED.axiosTimeout.replace('5000', '5000') }).timeouts, []);
});

// The Mavericks rig, 2026-12-26: 20 tool rows went red for this one line, every answer of theirs equal to native's.
const DATADOG = '2026-12-26T19:53:27.215Z [ERROR] Failed to flush logs to Datadog: AxiosError: timeout of 5000ms exceeded';
test('a Datadog flush that timed out alone is a note; beside any other timeout, or failing any other way, it is a finding', () => {
  const quiet = '2026-12-26T19:53:20.000Z [DEBUG] start';
  const judge = (lines, reference) => judgeDebugLog({ quaude: [quiet, ...lines].join('\n'), reference, reachable: true });
  for (const reference of [undefined, NAUDE]) {
    const mode = reference ? 'differential' : 'absolute';
    const alone = judge([DATADOG], reference);
    assert.deepStrictEqual(alone.findings, [], mode);
    assert.match(alone.notes.join('\n'), /Datadog[\s\S]*NOT judged/, `${mode}: the excuse is said, never silent`);
    // requests that hang are quaude's fault however many hosts they reach: both lines are findings then
    const both = judge([DATADOG, RED.axiosTimeout], reference).findings.join('\n');
    assert.match(both, /Datadog/, mode);
    assert.match(both, /\[Bootstrap\]/, mode);
    assert.strictEqual(judge([DATADOG.replace('AxiosError: timeout of 5000ms exceeded', 'TypeError: not a function')], reference).findings.length > 0, true, mode);
  }
  // the reference timed out on the other host too: the network's, so quaude's flush is still excused
  assert.deepStrictEqual(judge([RED.axiosTimeout, DATADOG], `${NAUDE}\n${RED.axiosTimeout}`).findings, []);
  // a PASS prints the excuse: a note only a returned object holds is a silent one
  const said = [];
  const real = console.error;
  console.error = (m) => said.push(m);
  try { assertDebugLogClean({ label: 'x', quaude: `${quiet}\n${DATADOG}`, reachable: true }); } finally { console.error = real; }
  assert.match(said.join('\n'), /debug-log-gate: x: 1 log flush[\s\S]*NOT judged/);
  assert.match(judge([DATADOG.replace('AxiosError: timeout of 5000ms exceeded', 'AxiosError: socket hang up')], NAUDE).findings.join(), /Datadog/);
});

function run(cmd, args, dir, env, timeoutMs) {
  if (wantsTrampoline(process.platform, isApeFile(cmd))) { args = ['-c', '"$@"', 'sh', cmd, ...args]; cmd = '/bin/sh'; }
  return spawnCollect(cmd, args, { cwd: dir, env }, { timeoutMs });
}
async function engineRun(cmd, argv) {
  const { dir, cli } = require('../lib/oracle-models.cjs').stageCli(providerBin());
  const mock = await startMockAnthropic({ respond: () => cannedSSE('PONG') });
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'debuglog-cfg-'));
  const env = { ...process.env, ...throwawayHome(`${dir}-home`), ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'sk-ant-mock',
    CLAUDE_CONFIG_DIR: configDir, NODE_PATH: path.join(REPO, 'deps', 'claude', 'node_modules') };
  try {
    const r = await run(cmd, [...argv(cli), '-p', 'hi', '--debug', '--debug-to-stderr'], dir, env, 120000);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    await mock.close();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
}

test('quaude\'s --debug log of a -p turn says nothing naude\'s does not', async (t) => {
  if (skipUnlessTjs(t)) return;
  if (!providerBin()) { t.skip('no CLODE_PROVIDER_BIN'); return; }
  const naude = await engineRun(process.execPath, (cli) => [cli]);
  const quaude = await engineRun(tjsPath(), (cli) => ['run', LOADER, cli]);
  assert.strictEqual(naude.status, 0, 'naude did not exit 0');
  assert.strictEqual(quaude.status, 0, 'quaude did not exit 0');
  assert.match(quaude.stdout, /PONG/);
  assert.match(naude.stderr, DEBUG_LINE, 'naude wrote no debug log, so there is nothing to compare against');
  assert.match(quaude.stderr, DEBUG_LINE, 'quaude wrote no debug log, so the checks below would read nothing');
  assertDebugLogClean({ label: 'quaude (-p hi)', quaude: quaude.stderr, reference: naude.stderr });
});

// The network answer is asked again once a minute, not once per process: a8976d29's darwin job (CI 49227264243) was
// told "reachable" at the start and failed quaude for 5 s timeouts its runner's network caused minutes later.
test('the gate asks whether api.anthropic.com answers again after a minute, and not before', () => {
  const { apiReachable } = require('../lib/debug-log-gate.cjs');
  let asked = 0;
  const up = () => { asked++; return true; };
  const down = () => { asked++; return false; };
  const t0 = 2e12;  // far past any answer cached by an earlier row, so this one asks
  assert.strictEqual(apiReachable({}, t0, up), true);
  assert.strictEqual(apiReachable({}, t0 + 59000, down), true, 'answered from the cache inside the minute');
  assert.strictEqual(asked, 1);
  assert.strictEqual(apiReachable({}, t0 + 61000, down), false, 'asked again after the minute');
  assert.strictEqual(asked, 2);
  assert.strictEqual(apiReachable({ CLODE_DEBUG_LOG_NETWORK: 'reachable' }, t0 + 1e6, down), true);
});
