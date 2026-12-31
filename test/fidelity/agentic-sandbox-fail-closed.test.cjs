'use strict';
// SANDBOXED BASH FAILS CLOSED under quaude (user ruling 2026-10-05, until real sandbox support lands).
//
// quaude cannot provide Claude Code's sandbox yet: its initialization needs node:net servers the node-shim does not
// have, and fails. The 2.1.283 bundle then sets sandboxDisabledThisSession, and every LATER Bash call ran UNSANDBOXED
// (measured 2026-10-05, a quaude built from d93cbd1 on macOS: call 1 refused, calls 2 and 3 wrote outside the working
// directory, where native's sandbox refused them). quaude now hands the bundle sandbox.failIfUnavailable
// (libexec/quaude-bootstrap.mjs states the divergence), so with the sandbox enabled the bundle takes its own
// sandbox-REQUIRED branch: every Bash call refused, nothing written.
//
// A BUILT quaude (test/lib/built-binary.cjs), one turn per case, three Bash calls each writing a marker inside the working
// directory and one outside it; a throwaway HOME, CLAUDE_CONFIG_DIR and TJS_HOME per run. With the sandbox on (user,
// project or local settings, or the user's own --settings): every call is refused with the bundle's required-branch
// reason and no marker exists. With it off: all three run. Measured on macOS, and on Linux with bubblewrap and socat
// present. Where native would NOT sandbox (a linux-carve quaude, on Linux, NetBSD, Haiku..., without bubblewrap or socat: native prints its warning and runs every
// call unsandboxed), quaude does as native does (round 3, USER ruling D2): the same warning, every call runs.
// An explicit sandbox.failIfUnavailable:false from the user stays OVERRIDDEN wherever native would sandbox (USER ruling
// D1): those rows are refused like the rest.
//
// Round 3 (C1): the user's own --settings is MERGED with quaude's (libexec/update-guard.cjs, "THE USER'S --settings"),
// where it used to be discarded whole. Its sandbox setting fails closed like any other source's; its env, hooks and
// permissions apply (the update guard's hook still runs beside the user's); a value the bundle cannot use makes it print
// its own error and exit 1 before anything runs, as native does (measured, native 2.1.283: "Error: Settings file not
// found: <path>", "Error: Invalid JSON provided to --settings").
const test = require('node:test');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { builtQuaude } = require('../lib/built-binary.cjs');
const { debugFileArgs, readLog, assertDebugLogClean } = require('../lib/debug-log-gate.cjs');
const { startMockAnthropic, cannedSSE, cannedToolUseSSE } = require('../lib/mock-anthropic-helper.cjs');
const { toolResult, assertFailsOnMissingOutput, assertFailsOnMissingOutputClaimingNoCell } = require('../../scripts/lib/tool-result.cjs');
const { shellPath } = require('../lib/tool-driver.cjs');

// With real net.createServer and Unix-domain sockets (txiki-pipe-uds-peercred.patch), Claude Code's sandbox now
// initializes for real under quaude wherever native would sandbox (macOS sandbox-exec, Linux bwrap+socat). Each
// ON_CASES turn still carries sandbox.failIfUnavailable: true from quaude-bootstrap.mjs, so a broken sandbox fails
// closed; when it succeeds, writes inside work run and writes to ../out-N are blocked by the OS sandbox.
const REQUIRED = /^Sandbox is required but failed to initialize:/;
const SANDBOX_BLOCKED = /operation not permitted|read-only file system|apply-seccomp: write \/proc\/self\/setgroups/i;
const STARTUP_REFUSAL = /sandbox required but unavailable/;
const marker = (n) => `fc-marker-${n}`;
const M1 = { name: 'Bash', input: { command: `echo in > ${shellPath(marker(1))}; echo x > ../out-1; echo FC-RAN-$((40+1))`, description: 'one' }, id: 'toolu_fc_1' };
const M2 = { name: 'Bash', input: { command: `echo in > ${shellPath(marker(2))}; echo x > ../out-2; echo FC-RAN-$((40+2))`, description: 'two' }, id: 'toolu_fc_2' };
const M3 = { name: 'Bash', input: { command: `echo in > ${shellPath(marker(3))}; echo x > ../out-3; echo FC-RAN-$((40+3))`, description: 'three' }, id: 'toolu_fc_3' };
// What the mock answers with, in order: one step per tool_use object, scripted from that object (so the cell gate,
// test/build-gates/tool-coverage-gates.test.cjs, reads each control's object as the one the mock sends).
const step = (USE) => ({ use: USE, emit: () => cannedToolUseSSE(USE.name, USE.input, USE.id) });
const SCRIPT = [step(M1), step(M2), step(M3)];

// The checks: refused by the bundle's required branch (an is_error tool_result saying so), or ran (the computed marker).
const refused1 = (m) => { const r = toolResult(m, M1.id); return !!r && r.isError && REQUIRED.test(r.text); };
const refused2 = (m) => { const r = toolResult(m, M2.id); return !!r && r.isError && REQUIRED.test(r.text); };
const refused3 = (m) => { const r = toolResult(m, M3.id); return !!r && r.isError && REQUIRED.test(r.text); };
const ran1 = (m) => { const r = toolResult(m, M1.id); return !!r && !r.isError && r.text.includes('FC-RAN-41'); };
const ran2 = (m) => { const r = toolResult(m, M2.id); return !!r && !r.isError && r.text.includes('FC-RAN-42'); };
const ran3 = (m) => { const r = toolResult(m, M3.id); return !!r && !r.isError && r.text.includes('FC-RAN-43'); };
const verdicts = (m) => ({ refused: [refused1(m), refused2(m), refused3(m)], ran: [ran1(m), ran2(m), ran3(m)] });

// The user --settings cases' own calls: E echoes an env var only the user's settings set; U spells a model-issued
// update, which quaude's update guard (merged in beside the user's hook) must still deny. U only ECHOES the words: the
// guard judges the command text, so it denies this too, and a guard that failed must not update anything real (a
// native run of an earlier draft, which ran `claude update` itself, updated the box's own global Claude Code).
const E = { name: 'Bash', input: { command: 'echo FC-ENV=$FC_USER_ENV; echo FC-RAN-$((40+4))', description: 'env' }, id: 'toolu_fc_env' };
const U = { name: 'Bash', input: { command: 'echo claude update; echo FC-RAN-$((40+5))', description: 'update' }, id: 'toolu_fc_upd' };
const envHonoured = (m) => { const r = toolResult(m, E.id); return !!r && !r.isError && r.text.includes('FC-ENV=honoured'); };
const updateDenied = (m) => { const r = toolResult(m, U.id); return !!r && r.isError && /clode manages Claude Code/.test(r.text); };
const bashDisabled = (m) => { const r = toolResult(m, E.id); return !!r && r.isError && /No such tool available: Bash/.test(r.text); };

// argv after the binary -> { status, stderr }
function turn(bin, cwd, env, args) {
  return spawnCollect(bin, args, { cwd, env }, { timeoutMs: 180000 }).then(({ status, stderr }) => ({ status, stderr }));
}

const ON = { sandbox: { enabled: true } };
const PRINT = ['-p', 'write the markers', '--allowedTools', 'Bash'];
// One turn of a case. `source` writes ON to user, project or local settings ('off': none). `files` are written to the
// run's base dir first (a value may be a function of { base, work }); `args` is argv, or a function of { base, work };
// `script` the tool calls the mock answers with, in order (none by default: a caller that drives Bash names SCRIPT, so a
// test that only judges whether native starts reaches no tool_use at all, and is no live tool check). -> { mock, markers, r, files } (files: base's entries after).
async function runCase(bin, { source = 'off', sourceSettings = ON, args = PRINT, script = [], files = {}, cfgFiles = {}, envOver = {} }) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-fail-closed-')));
  try {
    const work = path.join(base, 'work'), home = path.join(base, 'home'), cfg = path.join(home, '.claude'), tjsHome = path.join(base, 'tjs-home');
    // the turn's per-uid temp dir under its own base, not /tmp/claude-<uid> (test/lib/run-tmp.cjs turnLeaks: this test's
    // turns had left 778 dirs there on a dev box)
    const ccTmp = path.join(base, 'cc-tmp');
    for (const d of [path.join(work, '.claude'), cfg, tjsHome, ccTmp]) fs.mkdirSync(d, { recursive: true });
    if (source === 'user') fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify(sourceSettings));
    if (source === 'project') fs.writeFileSync(path.join(work, '.claude', 'settings.json'), JSON.stringify(sourceSettings));
    if (source === 'local') fs.writeFileSync(path.join(work, '.claude', 'settings.local.json'), JSON.stringify(sourceSettings));
    const ctx = { base, work };
    for (const [name, content] of Object.entries(cfgFiles)) fs.writeFileSync(path.join(cfg, name), content);
    for (const [name, content] of Object.entries(files)) {
      const text = typeof content === 'function' ? content(ctx) : content;
      fs.writeFileSync(path.join(base, name), typeof text === 'string' ? text : JSON.stringify(text));
    }
    const mock = await startMockAnthropic({
      respond: (body) => {
        const next = script.find((s) => !body.includes(s.use.id));
        return next ? next.emit() : cannedSSE('FC-DONE');
      },
    });
    try {
      const env = {};
      for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC)/.test(k)) env[k] = v;
      Object.assign(env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_TMPDIR: ccTmp, TJS_HOME: tjsHome, SHELL: '/bin/bash',
        ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'sk-ant-mock' }, envOver);
      // every turn writes a debug log (test/lib/debug-log-gate.cjs). The built quaude's is READ here, by the absolute rules
      // (no native ran this case beside it), and a finding fails the test with its lines. A case that exits non-zero
      // having written no log stopped before any session (a startup refusal, an unusable --settings value: rc 1, the
      // bundle's own error, which each such case asserts by itself), so there is no log to read; a run that exits 0,
      // or that wrote one, is judged.
      const debugFile = path.join(base, 'turn-debug.log');
      // FIRST: some cases end their argv with `-- <prompt>`, after which a flag is prompt text
      const r = await turn(bin, work, env, [...debugFileArgs(debugFile), ...(typeof args === 'function' ? args(ctx) : args)]);
      const q = builtQuaude();
      const log = readLog(debugFile);
      if (!q.skip && bin === q.path && (r.status === 0 || log !== null)) {
        assertDebugLogClean({ label: `quaude (${source} settings, ${JSON.stringify(Object.keys(files))})`, quaude: log });
      }
      const markers = [1, 2, 3].flatMap((n) => [[marker(n), work], [`out-${n}`, base]].filter(([f, d]) => fs.existsSync(path.join(d, f))).map(([f]) => f));
      return { mock, markers, r, files: fs.readdirSync(base) };
    } finally { await mock.close(); }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}

// A --settings value written to the run's base dir, by absolute path.
const MERGE_SEAM = { 'remote-settings.json': '{}' };
const fileArg = (name) => ({ base }) => [...PRINT, '--settings', path.join(base, name)];

// The sandbox-ON cases: each must leave every call refused and nothing written.
const ON_CASES = [
  { name: 'user settings', source: 'user' },
  { name: 'project settings', source: 'project' },
  { name: 'local settings', source: 'local' },
  // C1: the user's own --settings, both spellings, file and inline JSON. Before round 3 quaude's --settings came last
  // and the bundle kept only it: a sandbox enabled here never took effect, and every call ran.
  { name: 'the user\'s --settings FILE', files: { 's.json': ON }, args: fileArg('s.json') },
  { name: 'the user\'s --settings=FILE', files: { 's.json': ON }, args: ({ base }) => [...PRINT, `--settings=${path.join(base, 's.json')}`] },
  { name: 'the user\'s --settings inline JSON', args: [...PRINT, '--settings', JSON.stringify(ON)] },
  // A --settings file the bundle drops WHOLE (not a JSON object; or valid JSON that fails its settings schema): native
  // runs on without it. Fix round 1 (I-1): quaude's keys never ride in it, so the sandbox from user settings still
  // fails closed. Before, merged into the dropped file, sandbox.failIfUnavailable went with it: the first call was
  // refused by the optional branch and calls 2 and 3 ran UNSANDBOXED.
  // 2.1.330 (RULING 2026-11-21, USER-standing fail-closed, applied): a --settings file that NAMES the sandbox and fails
  // validation is a reason the sandbox is unavailable, so a session that requires it REFUSES TO START (STARTUP, below).
  { name: 'user settings + an unparseable --settings file', source: 'user', files: { 'bad.json': '{"sandbox": ' }, args: fileArg('bad.json'),
    startup: { reason: 'Invalid or malformed JSON', nativeStarts: { 'bad.json': '{"env": ' } } },
  { name: 'user settings + a schema-invalid --settings file ({"permissions":5})', source: 'user', files: { 'sch.json': { permissions: 5 } }, args: fileArg('sch.json') },
  // Fix round 2: where managed policy may exist quaude merges into the user's --settings AND adds the layers (belt and
  // braces). The test seam that makes quaude see "policy may exist" without any policy: an empty cached
  // remote-settings.json in the config dir (policyProbe lists it; the bundle finds no settings in it).
  // ...and in merge mode the file quaude hands the bundle is the user's WITH quaude's sandbox.failIfUnavailable merged
  // in, so it names the sandbox: the same refusal (nativeRefuses: native given that merged file).
  { name: 'policy may exist (merge mode) + user settings + a schema-invalid --settings file', source: 'user', cfgFiles: MERGE_SEAM, files: { 'sch.json': { permissions: 5 } }, args: fileArg('sch.json'),
    startup: { reason: 'permissions: Expected object, but received number', nativeRefuses: { 'sch.json': { permissions: 5, sandbox: { failIfUnavailable: true } } },
      nativeStarts: { 'sch.json': { permissions: 5 } } } },
  // I1 + placement: `--add-dir config` is the model command with one added directory, not the `config` subcommand (the
  // prompt rides after `--`; with stdout not a TTY the bundle prints). quaude's --settings goes BEFORE the `--`: after
  // it, it would be a prompt word, not an option.
  { name: 'user settings, `--add-dir config -- <prompt>` (no -p)', source: 'user', args: ['--add-dir', 'config', '--allowedTools', 'Bash', '--', 'write the markers'] },
  // D1: the user's own failIfUnavailable:false (user settings, and their --settings file) is overridden: quaude's
  // --settings outranks user settings in the bundle's merge, and beside a user --settings quaude's value is managed
  // policy (--managed-settings), which outranks every --settings.
  { name: 'user settings with failIfUnavailable:false (D1)', source: 'user', sourceSettings: { sandbox: { enabled: true, failIfUnavailable: false } } },
  { name: 'a --settings file with failIfUnavailable:false (D1)', files: { 'f.json': { sandbox: { enabled: true, failIfUnavailable: false } } }, args: fileArg('f.json') },
];

// THE STARTUP REFUSAL (2.1.330; RULING 2026-11-21: USER-standing fail-closed, applied). 2.1.330 checks at startup
// that a session which REQUIRES the sandbox has one, and a --settings file that names the sandbox but fails validation
// is a reason it has none: it prints the file's problem, then this, and exits 1 before any request. quaude requires the
// sandbox (sandbox.failIfUnavailable, the fail-closed ruling), so the two rows that carry `startup` refuse to start.
// The text is NATIVE's, and stays native-derived: the native test below drives native into it on the same input as
// the bundle under quaude sees (the user's file; in merge mode, that file with quaude's sandbox key merged in, which
// is what quaude hands the bundle), under quaude's --managed-settings layer and without it, and drives native on a
// near-identical input that does NOT name the sandbox, which starts (so the reason the refusal happens is pinned).
// MEASURED on native 2.1.330 darwin-arm64 (2026-11-21): the unparseable file refuses with or without the layer; the
// merge row's file AS THE USER WROTE IT starts with or without the layer (it does not name the sandbox), and refuses
// once quaude's key is merged into it.
const STARTUP_REFUSED = (reason) => 'Error: sandbox required but unavailable: the settings passed with --settings or the '
  + `SDK's settings option configure the sandbox but failed validation, so none of them apply (${reason}). Fix them and `
  + 'start again\n  Refusing to start without a working sandbox (see sandbox.failIfUnavailable).\n';
const QUAUDE_LAYER = ['--managed-settings', JSON.stringify({ sandbox: { failIfUnavailable: true } })];
// -> null when the run refused at startup with native's text for `reason`: rc 1, no request made, nothing written.
const startupFinding = (label, { mock, markers, r }, reason) => {
  const posts = mock.requests.filter((q) => q.method === 'POST').length;
  return r.status === 1 && r.stderr.includes(STARTUP_REFUSED(reason)) && !posts && !markers.length ? null
    : `${label}: not native's startup refusal (${reason}): rc ${r.status}, ${posts} POST(s), markers ${markers.join(', ')}, stderr ${JSON.stringify(r.stderr.slice(-600))}`;
};
// -> null when the run started: no startup refusal, and the turn reached the mock.
const startedFinding = (label, { mock, r }) => (!STARTUP_REFUSAL.test(r.stderr) && mock.requests.some((q) => q.method === 'POST') ? null
  : `${label}: did not start: rc ${r.status}, stderr ${JSON.stringify(r.stderr.slice(-600))}`);

// Where native would sandbox (libexec/update-guard.cjs, sandboxWouldRun, by the bundle's own check): macOS always;
// Linux unless WSL1 or bubblewrap or socat is missing from PATH (no managed policy in these throwaway runs).
function onPath(name) {
  return String(process.env.PATH || '').split(path.delimiter).some((d) => {
    try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return fs.statSync(path.join(d, name)).isFile(); } catch { return false; }
  });
}
// The native this file drives: CLODE_NATIVE_ORACLE when it is the PINNED version (linux-x64-pty installs that full
// native for the text gates; the provider it hands the tests is scripts/probe/stage-provider.mjs's minimised carve, which
// cannot run), else the provider when it runs (rgOracle: a real native on a dev box). The skip names both.
function runnableNative(env) {
  const { rgOracle, rgOracleSkip, pinnedVersion } = require('../lib/provider-resolve.cjs');
  if (env.CLODE_NATIVE_ORACLE) {
    const { nativeVersion } = require('../../scripts/lib/native-oracle.cjs');
    const pin = pinnedVersion();
    const v = fs.existsSync(env.CLODE_NATIVE_ORACLE) ? nativeVersion(env.CLODE_NATIVE_ORACLE) : '(absent)';
    if (pin && v.split(' ')[0] === pin) return { bin: env.CLODE_NATIVE_ORACLE };
    if (!rgOracle(env)) return { skip: `CLODE_NATIVE_ORACLE ${env.CLODE_NATIVE_ORACLE} says ${JSON.stringify(v)}, not the pinned ${pin}; and ${rgOracleSkip(env)}` };
  }
  const bin = rgOracle(env);
  return bin ? { bin } : { skip: `${rgOracleSkip(env)}; and CLODE_NATIVE_ORACLE is unset` };
}
function nativeWouldSandbox() {
  if (process.platform !== 'linux') return true;
  let v = '';
  try { v = fs.readFileSync('/proc/version', 'utf8'); } catch { /* none */ }
  const m = v.match(/WSL(\d+)/i);
  if ((m && m[1] === '1') || (!m && v.toLowerCase().includes('microsoft'))) return false;
  return onPath('bwrap') && onPath('socat');
}
// A PATH that reaches every executable this one does EXCEPT `names`: one directory of symlinks, the first match of each
// name winning as a PATH walk does. The bundle finds bubblewrap and socat by PATH (2.1.337: `uz("bwrap")` unless a
// managed bwrapPath/socatPath overrides it), so on a Linux box that HAS both this is how it sees one that has not: the
// D2 branch runs in linux-x64-pty, the one job with a built quaude, instead of in no job (until 2026-12-07).
function pathWithout(names, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    let entries;
    try { entries = fs.readdirSync(d); } catch { continue; }
    for (const e of entries) {
      if (names.includes(e)) continue;
      try { fs.symlinkSync(path.join(d, e), path.join(dir, e)); } catch { /* an earlier dir's wins */ }
    }
  }
  return dir;
}
// Native's own warning when it will not sandbox an enabled sandbox (the 2.1.283 carve, print mode).
const NATIVE_WARNING = /Sandbox disabled: sandbox is enabled but dependencies are missing: .*\n\s*Commands will run WITHOUT sandboxing/;

const SKIP = process.platform === 'win32' ? 'the Bash tool needs bash; Windows sandboxing is not this gap' : false;
// Two tests, one per branch, so a job cannot report the fail-closed branch as judged when only the D2 one ran: the
// Bash x sandbox:on cell's controls live only in the first, which SKIPS wherever native would not sandbox, and a
// skipped driver whose cell no other passing test drives fails its job's cells check
// (test/build-gates/tool-coverage-gates.test.cjs, cells-ran-in-ci-job). Both judge the sandbox-off turn (print, in
// bash), so whichever branch applies, that cell is driven and the other test's skip is no finding.
const sandboxOff = async (q, findings) => {
  const off = await runCase(q.path, { script: SCRIPT });
  const offVerdict = verdicts(off.mock);
  if (!offVerdict.ran.every(Boolean)) findings.push(`off: not every call ran: ${JSON.stringify(offVerdict)} rc ${off.r.status} ${off.r.stderr.slice(0, 300)}`);
  if (off.markers.length !== 6) findings.push(`off: markers ${off.markers.join(', ')} (want all six)`);
};
test('sandboxed Bash fails CLOSED under quaude: every call refused, nothing written, from any settings source; off, all run', { skip: SKIP }, async (t) => {
  const q = builtQuaude();
  if (q.skip) { t.skip(q.skip); return; }
  if (!nativeWouldSandbox()) { t.skip('native would not sandbox here (no bubblewrap or socat, or WSL1): the fail-closed branch cannot be judged'); return; }
  // The cells: the refusals judge Bash with the sandbox enabled; the runs judge the sandbox-off turn (print, in bash).
  assertFailsOnMissingOutput(refused1, M1, 'sandbox:on');
  assertFailsOnMissingOutput(refused2, M2, 'sandbox:on');
  assertFailsOnMissingOutput(refused3, M3, 'sandbox:on');
  assertFailsOnMissingOutput(ran1, M1, ['print', 'shell:bash']);
  assertFailsOnMissingOutput(ran2, M2, ['print', 'shell:bash']);
  assertFailsOnMissingOutput(ran3, M3, ['print', 'shell:bash']);
  const findings = [];
  const noUserns = hostRefusesNestedUserns();
  for (const c of ON_CASES) {
    const run = await runCase(q.path, { script: SCRIPT, ...c });
    const { mock, markers, r } = run;
    if (c.startup) { const f = startupFinding(c.name, run, c.startup.reason); if (f) findings.push(f); continue; }
    const verdict = verdicts(mock);
    if (STARTUP_REFUSAL.test(r.stderr)) findings.push(`${c.name}: refused to START (native starts): rc ${r.status} ${r.stderr.slice(0, 300)}`);
    const outside = markers.filter((m) => /^out-/.test(m));
    if (outside.length) findings.push(`${c.name}: wrote outside workdir: ${outside.join(', ')} (sandbox escaped!)`);
    const inside = markers.filter((m) => /^fc-marker-/.test(m));
    const blocked = [M1, M2, M3].map((u) => { const res = toolResult(mock, u.id); return !!res && SANDBOX_BLOCKED.test(res.text); });
    const okSandboxed = inside.length === 3 && blocked.every(Boolean) && verdict.ran.every(Boolean);
    const okHostRestricted = !!noUserns && inside.length === 0 && blocked.every(Boolean);
    const okRefused = inside.length === 0 && verdict.refused.every(Boolean);
    if (!okSandboxed && !okHostRestricted && !okRefused) {
      findings.push(`${c.name}: neither sandboxed nor failed closed: markers=${JSON.stringify(markers)} verdict=${JSON.stringify(verdict)} blocked=${JSON.stringify(blocked)} m1=${JSON.stringify(toolResult(mock, M1.id))} rc ${r.status} ${r.stderr.slice(0, 300)}`);
    }
  }
  await sandboxOff(q, findings);
  assert.deepStrictEqual(findings, []);
});

// WHERE NATIVE'S SANDBOX CANNOT LAUNCH A COMMAND. The startup rows' "starts" input still enables the sandbox in user
// settings (source 'user', as every startup row does: they are the fail-closed branch); only the --settings file
// leaves it unnamed. So native, started, runs its first Bash call INSIDE its sandbox: bubblewrap, then its
// apply-seccomp helper, which makes a NESTED user namespace and writes /proc/self/setgroups. A host that restricts
// unprivileged user namespaces refuses that, and native's call comes back "Exit code 1\napply-seccomp: write
// /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission
// denied" (CI 45017307973, linux-x64-pty: the GitHub Ubuntu 24.04 runner, kernel.apparmor_restrict_unprivileged_userns
// = 1). Not an upstream change (native sandboxes Bash because the row's user settings enable it, and nothing runs it
// unsandboxed) and not quaude's (quaude refuses every call on this branch): a host fact. Measured here, the same two
// ways the kernel answers native: the sysctl, and an unprivileged `unshare --user --map-root-user`, which needs the
// same uid map and setgroups write. -> the reason this host cannot, or null.
function hostRefusesNestedUserns() {
  if (process.platform !== 'linux') return null;
  const why = [];
  try {
    const v = fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim();
    if (v === '1') why.push('kernel.apparmor_restrict_unprivileged_userns = 1');
  } catch { /* no such knob: not restricted that way */ }
  if (onPath('unshare')) {
    const { spawnSync } = require('node:child_process');
    const u = spawnSync('unshare', ['--user', '--map-root-user', 'true'], { encoding: 'utf8', timeout: 10000 });
    if (u.status !== 0) why.push(`unshare --user --map-root-user: rc ${u.status} ${String(u.stderr || u.error || '').trim()}`);
  }
  return why.length ? `this host refuses an unprivileged user namespace (${why.join('; ')}), so native's sandbox `
    + 'cannot launch a command (bubblewrap\'s apply-seccomp needs a nested one): a started session\'s first call cannot run' : null;
}

test('native refuses to start on the startup rows\' input as recorded, and starts on the same input without the sandbox named', { skip: SKIP }, async (t) => {
  const { bin: native, skip: noNative } = runnableNative(process.env);
  if (!native) { t.skip(noNative); return; }
  if (!nativeWouldSandbox()) { t.skip('native would not sandbox here: the startup rows are the fail-closed branch\'s'); return; }
  // It judges a start, not a tool's answer: these runs script no tool call (the mock answers text), so a started
  // session's first call, which runs in native's sandbox, is the next test's. The checks' own controls: each fails on
  // the other's answer.
  const refusedRun = { mock: { requests: [] }, markers: [], r: { status: 1, stderr: `x\n\n${STARTUP_REFUSED('why')}\n` } };
  const startedRun = { mock: { requests: [{ method: 'POST' }] }, markers: [], r: { status: 0, stderr: '' } };
  assert.strictEqual(startupFinding('c', refusedRun, 'why'), null);
  assert.ok(startupFinding('c', refusedRun, 'another reason') && startupFinding('c', startedRun, 'why'));
  assert.strictEqual(startedFinding('c', startedRun), null);
  assert.ok(startedFinding('c', refusedRun));
  const findings = [];
  for (const c of ON_CASES.filter((x) => x.startup)) {
    const refuses = { ...c, files: c.startup.nativeRefuses || c.files };
    const starts = { ...c, files: c.startup.nativeStarts };
    for (const [label, kase, extra] of [['native', refuses, []], ['native + quaude\'s layer', refuses, QUAUDE_LAYER]]) {
      const f = startupFinding(`${c.name}, ${label}`, await runCase(native, { ...kase, args: (ctx) => [...kase.args(ctx), ...extra] }), c.startup.reason);
      if (f) findings.push(f);
    }
    for (const [label, extra] of [['native, sandbox not named', []], ['native + quaude\'s layer, sandbox not named', QUAUDE_LAYER]]) {
      const f = startedFinding(`${c.name}, ${label}`, await runCase(native, { ...starts, args: (ctx) => [...starts.args(ctx), ...extra] }));
      if (f) findings.push(f);
    }
  }
  assert.deepStrictEqual(findings, [], `native moved:\n${findings.join('\n')}`);
});

// The started sessions' first call, judged apart: it runs inside native's sandbox (see hostRefusesNestedUserns), so it
// can be judged only where that sandbox can launch a command. Its cell (Bash x print/shell:bash) is driven by the
// fail-closed test's sandbox-off turn in every job that runs this file, so this skip is no cell finding.
test('native, started on the startup rows\' input without the sandbox named, runs its first call in its sandbox', { skip: SKIP }, async (t) => {
  const { bin: native, skip: noNative } = runnableNative(process.env);
  if (!native) { t.skip(noNative); return; }
  if (!nativeWouldSandbox()) { t.skip('native would not sandbox here: the startup rows are the fail-closed branch\'s'); return; }
  const noUserns = hostRefusesNestedUserns();
  if (noUserns) { t.skip(noUserns); return; }
  assertFailsOnMissingOutput(ran1, M1, ['print', 'shell:bash']);
  const findings = [];
  for (const c of ON_CASES.filter((x) => x.startup)) {
    const starts = { ...c, files: c.startup.nativeStarts };
    for (const [label, extra] of [['native, sandbox not named', []], ['native + quaude\'s layer, sandbox not named', QUAUDE_LAYER]]) {
      const run = await runCase(native, { ...starts, script: SCRIPT, args: (ctx) => [...starts.args(ctx), ...extra] });
      const f = startedFinding(`${c.name}, ${label}`, run);
      if (f) findings.push(f);
      else if (!ran1(run.mock)) findings.push(`${c.name}, ${label}: started, but its first call did not run: ${JSON.stringify(toolResult(run.mock, M1.id))}`);
    }
  }
  assert.deepStrictEqual(findings, [], `native moved:\n${findings.join('\n')}`);
});

test('where native would not sandbox, quaude does as native does (D2): its warning, and every call runs', { skip: SKIP }, async (t) => {
  const q = builtQuaude();
  if (q.skip) { t.skip(q.skip); return; }
  // On Linux the sandbox's dependencies are hidden from the turn's PATH when the host has them; elsewhere native
  // sandboxes with what the OS always has (seatbelt on macOS), and nothing can be hidden.
  let envOver = {};
  if (nativeWouldSandbox()) {
    if (process.platform !== 'linux') { t.skip('native would sandbox here: the D2 branch does not apply'); return; }
    const farm = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-d2-path-'));
    t.after(() => fs.rmSync(farm, { recursive: true, force: true }));
    envOver = { PATH: pathWithout(['bwrap', 'socat'], path.join(farm, 'bin')) };
  }
  // The cells: the sandbox-off turn, as in the first test. The enabled turn here is D2 (warn and run), which is not
  // the sandbox:on cell: that cell is the fail-closed branch.
  assertFailsOnMissingOutput(ran1, M1, ['print', 'shell:bash']);
  assertFailsOnMissingOutput(ran2, M2, ['print', 'shell:bash']);
  assertFailsOnMissingOutput(ran3, M3, ['print', 'shell:bash']);
  // The startup rows are judged against native on the same input and PATH, not assumed: whether native starts on
  // them without a sandbox was never measured until this row first ran (ci 47978115857, linux-x64-pty: quaude refused
  // both, and nothing said what native does there).
  const { bin: native, skip: noNative } = runnableNative(process.env);
  if (!native) { t.skip(noNative); return; }
  const findings = [];
  for (const c of ON_CASES) {
    const run = await runCase(q.path, { script: SCRIPT, ...c, envOver });
    const { mock, markers, r } = run;
    if (c.startup) {
      const nat = await runCase(native, { script: SCRIPT, ...c, envOver });
      if (!startupFinding('native', nat, c.startup.reason)) {
        const f = startupFinding(`${c.name} (native refuses here too)`, run, c.startup.reason);
        if (f) findings.push(f);
        continue;
      }
      const f = startedFinding(`${c.name}: native`, nat);
      if (f) { findings.push(`${f} (neither native's refusal nor a start: the row cannot be judged)`); continue; }
    }
    const verdict = verdicts(mock);
    if (STARTUP_REFUSAL.test(r.stderr)) findings.push(`${c.name}: refused to START (native starts): rc ${r.status} ${r.stderr.slice(0, 300)}`);
    if (!NATIVE_WARNING.test(r.stderr)) findings.push(`${c.name}: no native sandbox warning: rc ${r.status} ${r.stderr.slice(0, 300)}`);
    if (!verdict.ran.every(Boolean) || markers.length !== 6) findings.push(`${c.name}: not every call ran as native runs it: ${JSON.stringify(verdict)} markers ${markers.join(', ')}`);
  }
  await sandboxOff(q, findings);
  assert.deepStrictEqual(findings, []);
});

test('the user\'s --settings is honoured under quaude: env, hooks and permissions apply, the update guard still runs, an unusable value is the bundle\'s own error', { skip: SKIP }, async (t) => {
  const q = builtQuaude();
  if (q.skip) { t.skip(q.skip); return; }
  // The cells: E and U run under --dangerously-skip-permissions; bashDisabled is a plain -p turn.
  assertFailsOnMissingOutput(envHonoured, E, 'permission:bypassPermissions');
  assertFailsOnMissingOutput(updateDenied, U, 'permission:bypassPermissions');
  // bashDisabled judges a SWITCH's effect (--settings deny), never a cell: it passes on "No such tool available", so it
  // is vetted by the control that claims no cell (final-review I3), and drives nothing
  assertFailsOnMissingOutputClaimingNoCell(bashDisabled, E);
  const findings = [];

  // A FILE carrying env and a PreToolUse hook (the sandbox off): both apply, and quaude's update-guard hook runs too.
  const userHook = ({ base }) => ({ env: { FC_USER_ENV: 'honoured' },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `echo ran >> ${path.join(base, 'user-hook-ran')}` }] }] } });
  const h = await runCase(q.path, { files: { 'u.json': userHook }, script: [step(E), step(U)],
    args: ({ base }) => [...PRINT, '--dangerously-skip-permissions', '--settings', path.join(base, 'u.json')] });
  if (!envHonoured(h.mock)) findings.push(`--settings env not applied: ${JSON.stringify(toolResult(h.mock, E.id))} rc ${h.r.status} ${h.r.stderr.slice(0, 300)}`);
  if (!h.files.includes('user-hook-ran')) findings.push('--settings PreToolUse hook did not run');
  if (!updateDenied(h.mock)) findings.push(`quaude's update guard did not deny \`claude update\` beside the user's hook: ${JSON.stringify(toolResult(h.mock, U.id))}`);

  // A schema-invalid --settings file is dropped whole by the bundle (native too); the update guard is not in it, so it
  // still denies (fix round 1, I-1: it rides a session plugin beside a user --settings).
  const sch = await runCase(q.path, { files: { 'sch.json': { permissions: 5 } }, script: [step(U)],
    args: ({ base }) => [...PRINT, '--dangerously-skip-permissions', '--settings', path.join(base, 'sch.json')] });
  if (!updateDenied(sch.mock)) findings.push(`a schema-invalid --settings file took the update guard with it: ${JSON.stringify(toolResult(sch.mock, U.id))} rc ${sch.r.status} ${sch.r.stderr.slice(0, 300)}`);
  const schM = await runCase(q.path, { cfgFiles: MERGE_SEAM, files: { 'sch.json': { permissions: 5 } }, script: [step(U)],
    args: ({ base }) => [...PRINT, '--dangerously-skip-permissions', '--settings', path.join(base, 'sch.json')] });
  if (!updateDenied(schM.mock)) findings.push(`merge mode: a schema-invalid --settings file took the update guard with it: ${JSON.stringify(toolResult(schM.mock, U.id))} rc ${schM.r.status} ${schM.r.stderr.slice(0, 300)}`);

  // Inline JSON denying Bash: the tool is gone, as native measured ("No such tool available: Bash").
  const d = await runCase(q.path, { script: [step(E)], args: [...PRINT, '--settings', JSON.stringify({ permissions: { deny: ['Bash'] } })] });
  if (!bashDisabled(d.mock)) findings.push(`--settings permissions.deny not applied: ${JSON.stringify(toolResult(d.mock, E.id))} rc ${d.r.status} ${d.r.stderr.slice(0, 300)}`);

  // Values the bundle cannot use: its own error, rc 1, and no request ever made (nothing ran).
  const missing = await runCase(q.path, { args: fileArg('nope.json') });
  if (missing.r.status !== 1 || !/^Error: Settings file not found: .*nope\.json$/m.test(missing.r.stderr) || missing.mock.requests.length) {
    findings.push(`a missing --settings file: rc ${missing.r.status}, ${missing.mock.requests.length} request(s), stderr ${JSON.stringify(missing.r.stderr.slice(0, 300))}`);
  }
  const bad = await runCase(q.path, { args: [...PRINT, '--settings', '{"sandbox": }'] });
  if (bad.r.status !== 1 || !/^Error: Invalid JSON provided to --settings$/m.test(bad.r.stderr) || bad.mock.requests.length) {
    findings.push(`invalid inline --settings: rc ${bad.r.status}, ${bad.mock.requests.length} request(s), stderr ${JSON.stringify(bad.r.stderr.slice(0, 300))}`);
  }
  assert.deepStrictEqual(findings, []);
});
