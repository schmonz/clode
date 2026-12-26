'use strict';
// borrowed-login.test.cjs — the live turn's login is lent, not used up: what test/borrowed-login.cjs hands a client of the
// developer's Keychain, and that a real client completes a turn on it, from a directory nobody ever trusted, leaving the
// lender's home alone. A fake `security`, a fake home and a mock API throughout: no test here can reach a real login.
const suiteHome = require('./suite-home.cjs');
suiteHome.applySuiteHome();
const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { borrowLogin, borrowedTurn, lendable, loginProblem, outcome, replies, replied, REFUSED, ITEM } = require('./borrowed-login.cjs');
const { onlyOn } = require('./platform-only.cjs');
const { startMockAnthropic, cannedSSE } = require('./mock-anthropic-helper.cjs');
const { tjsPath } = require('./node-shim-helper.cjs');
const { resolveNativeClaude } = require('../scripts/lib/native-oracle.cjs');
const { runScanned, runReference } = require('./debug-log-gate.cjs');

const SKIP = process.platform === 'win32' ? 'the Keychain is macOS\'s, and the stand-ins are shell scripts' : false;
const login = (o = {}) => ({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 5 * 3600 * 1000,
  scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'], subscriptionType: 'max', ...o } });
// A lender: a home with settings of its own, and a `security` that logs what it is asked and under which HOME.
function lender(t, stored = login()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'borrowed-login-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const realHome = path.join(dir, 'lender');
  fs.mkdirSync(path.join(realHome, '.claude'), { recursive: true });
  // a hook that would leave a mark, were the lender's settings ever loaded
  fs.writeFileSync(path.join(realHome, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${dir}/hook-ran` }] }] } }));
  fs.writeFileSync(path.join(realHome, '.claude.json'), JSON.stringify({ projects: {} }));
  fs.writeFileSync(path.join(dir, 'stored'), JSON.stringify(stored));
  const security = path.join(dir, 'real-security');
  fs.writeFileSync(security, `#!/bin/sh\necho "$HOME|$*" >> ${dir}/asked\ncat ${dir}/stored\n`, { mode: 0o755 });
  const tree = () => spawnSync('sh', ['-c', 'find . -type f -exec cksum {} + | sort'], { cwd: realHome, encoding: 'utf8' }).stdout;
  return { dir, realHome, security, tree, asked: () => (fs.existsSync(path.join(dir, 'asked')) ? fs.readFileSync(path.join(dir, 'asked'), 'utf8').trim().split('\n') : []) };
}

test('what is lent has no refresh token, and an expired login is not lent', () => {
  assert.deepEqual(JSON.parse(lendable(JSON.stringify(login())).text).claudeAiOauth.refreshToken, null);
  assert.equal(JSON.parse(lendable(JSON.stringify(login())).text).claudeAiOauth.accessToken, 'fake-access');
  assert.match(lendable(JSON.stringify(login({ expiresAt: Date.now() - 1 }))).why, /expired: run `claude` once/);
  assert.match(lendable('{}').why, /no claude\.ai access token/);
  assert.match(lendable('not json').why, /not JSON/);
});

test('a refusal is what the API says of the login, never a client that has none (review I3)', () => {
  for (const x of ['Please run /login · API Error: 401 Invalid authentication credentials', 'OAuth token revoked · Please run /login', 'OAuth token has expired', 'OAuth access token has been revoked', 'Login expired · Please run /login']) assert.match(x, REFUSED);
  for (const x of ['Not logged in · Please run /login', 'Please run /login', 'API Error: 500', '42']) assert.doesNotMatch(x, REFUSED);
});

test('the answer is a whole reply, never part of one, nor the clock, a duration or the prompt (review N9)', () => {
  const screen = (reply, footer = '0s · done 7:43 AM') => `❯ Reply with 6 times 7, not 42\n\n${reply}\n\n✻ Brewed for ${footer}\n\n───\n❯\n───\n  ⏵⏵ auto mode on\n`;
  assert.deepEqual(replies(screen('⏺ one\n\n  two\n⏺ three')), ['one two', 'three']);
  for (const reply of ['⏺ 42', '● 42', '⏺ 42.', '⏺\n  42', '⏺ Bash(ls)\n  ⎿ x\n\n⏺ 42']) assert.equal(replied(screen(reply), '42'), true, reply);
  for (const reply of ['⏺ forty-one', '⏺ 142', '⏺ 42.5', '⏺ -42', '⏺ 4.42', '⏺ not 42', '⏺ The answer is\n  42', '⏺ 42\n\n  or 43', '42']) assert.equal(replied(screen(reply, '42s · done 7:42 AM'), '42'), false, reply);
});

// Reviews N7 and N8: whose fault it is that the turn had no login.
test('a denial, an expiry, an unavailable or unanswered Keychain is the lender\'s; a read the client got wrong is not', () => {
  const asked = { asked: true, pid: 1 };
  const is = (events, lenderRefused, problem) => { const r = outcome(events); assert.equal(r.lenderRefused, lenderRefused, JSON.stringify(r)); if (problem === null) assert.equal(r.problem, null); else assert.match(r.problem, problem); };
  is([], false, null);
  is([asked, { lent: true }], false, null);
  is([asked, { why: 'usage', lender: false }], false, /usage/);
  is([asked, { why: 'usage', lender: false }, asked, { why: 'denied', lender: true }], true, /usage; denied/);
  is([asked, { why: 'denied', lender: true }, asked, { lent: true }], false, null);
  is([asked, { waiting: true }], true, /left unanswered/);
  is([asked], false, /the client stopped asking before/);
  is([asked, { there: true }], false, null);
});
test('the turn\'s `security` says how the real one failed, and whose failure that is', { skip: SKIP }, (t) => {
  const l = lender(t);
  const go = (body, timeout = 20000) => {
    fs.writeFileSync(l.security, `#!/bin/sh\n${body}\n`);
    const b = borrowLogin({ dir: fs.mkdtempSync(path.join(l.dir, 'turn-')), realHome: l.realHome, security: l.security });
    spawnSync('security', ['find-generic-password', '-w', '-s', ITEM], { env: b.env({ PATH: '/usr/bin:/bin' }), timeout, killSignal: 'SIGKILL' });
    return b.outcome();
  };
  for (const code of [128, 51, 53, 37, 36, 29, 24]) assert.equal(go(`exit ${code}`).lenderRefused, true, String(code));
  for (const code of [2, 44, 1, 50]) { const r = go(`exit ${code}`); assert.equal(r.lenderRefused, false, String(code)); assert.match(r.problem, new RegExp(`exited ${code}\\)`)); }
  const pid = path.join(l.dir, 'pid');
  const hung = go(`echo $$ > ${pid}; exec sleep 60`, 5000);
  assert.deepEqual(hung, { problem: 'a Keychain prompt was left unanswered', lenderRefused: true });
  const alive = () => { try { process.kill(Number(fs.readFileSync(pid, 'utf8')), 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(); i++) spawnSync('sleep', ['0.1']);
  assert.equal(alive(), false, 'its prompt went with the turn');
});

test('no turn starts on a login that is denied, absent, or too short for two turns', { skip: SKIP }, (t) => {
  const minutes = (n) => lender(t, login({ expiresAt: Date.now() + n * 60000 }));
  const ask = (l) => loginProblem({ realHome: l.realHome, security: l.security, user: 'me' });
  assert.equal(ask(minutes(20)), null);
  assert.match(ask(minutes(10)), /has 9 minute\(s\) left, and this needs 15: run `claude` once/);
  assert.equal(lendable(JSON.stringify(login({ expiresAt: Date.now() + 10 * 60000 }))).why, undefined, 'enough for the one turn already under way');
  assert.match(ask(minutes(-1)), /has expired/);
  const denied = lender(t);
  fs.writeFileSync(denied.security, '#!/bin/sh\necho secret >&2\nexit 128\n');
  assert.equal(ask(denied), 'the Keychain prompt was denied (security exited 128)');
  fs.writeFileSync(denied.security, '#!/bin/sh\nexec sleep 30\n');
  assert.equal(loginProblem({ realHome: denied.realHome, security: denied.security, user: 'me', timeoutMs: 300 }), 'a Keychain prompt was left unanswered');
});

test('the turn\'s `security` reads one item, under the lender\'s home, and no write reaches the real one', { skip: SKIP }, (t) => {
  const l = lender(t);
  const b = borrowLogin({ dir: path.join(l.dir, 'turn'), realHome: l.realHome, security: l.security });
  const env = b.env({ PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: l.realHome, ANTHROPIC_API_KEY: 'k', XDG_CONFIG_HOME: l.realHome });
  assert.deepEqual([env.CLAUDE_CONFIG_DIR, env.ANTHROPIC_API_KEY, env.XDG_CONFIG_HOME], [undefined, undefined, undefined]);
  assert.notEqual(env.HOME, l.realHome);
  const ask = (args, input) => spawnSync('security', args, { env, encoding: 'utf8', input });
  const got = ask(['find-generic-password', '-a', 'me', '-w', '-s', ITEM]);
  assert.equal(got.status, 0, got.stderr);
  assert.ok(got.stdout.includes('fake-access') && !got.stdout.includes('fake-refresh'));
  assert.equal(ask(['find-generic-password', '-a', 'me', '-w', '-s', 'Claude Code']).status, 44);
  assert.equal(ask(['-i'], 'add-generic-password -U -a me -s x -X 00\n').status, 0);
  assert.equal(ask(['add-generic-password', '-U', '-a', 'me', '-s', ITEM, '-w', 'x']).status, 0);
  assert.equal(ask(['delete-generic-password', '-s', ITEM]).status, 0);
  assert.deepEqual(l.asked(), [`${l.realHome}|find-generic-password -a me -w -s ${ITEM}`], 'the one read, and nothing else');
  assert.deepEqual(b.outcome(), { problem: null, lenderRefused: false });
});

test('a login that cannot be lent says why, and never what it was', { skip: SKIP }, (t) => {
  const l = lender(t, login({ expiresAt: 1 }));
  const b = borrowLogin({ dir: path.join(l.dir, 'turn'), realHome: l.realHome, security: l.security });
  const r = spawnSync('security', ['find-generic-password', '-w', '-s', ITEM], { env: b.env({ PATH: '/usr/bin:/bin' }), encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout], [44, '']);
  assert.match(b.outcome().problem, /expired/);
  assert.equal(b.outcome().lenderRefused, true);
  assert.ok(!fs.readFileSync(path.join(l.dir, 'turn', 'login.log'), 'utf8').includes('fake'));
});

// THE COMMAND'S OWN TURN (review I2: it stopped at the workspace trust question and measured nothing): the function
// fidelity/interactive-live-turn.test.cjs calls, on the clients it calls it with, from a directory just made.
test('a turn the API answers 401 says the login was refused', async (t) => {
  const native = !live() && resolveNativeClaude();
  if (!native) { t.skip(live() || 'no pinned native runs here (CLODE_PROVIDER_BIN)'); return; }
  const q = require('./built-binary.cjs').builtQuaude();
  if (q.skip) t.diagnostic(`quaude not driven: ${q.skip}`);
  for (const bin of [native, ...(q.skip ? [] : [q.path])]) {
    const l = lender(t);
    const mock = await refusing();
    try {
      const r = await borrowedTurn({ cmd: [bin], dir: path.join(l.dir, 'turn'), realHome: l.realHome, security: l.security, prompt: 'Reply with 6 times 7', echo: '6 times 7', answer: '42', maxSettleMs: 20000, env: { ANTHROPIC_BASE_URL: mock.url } });
      assert.equal(r.problem, 'the API refused the login (401)', `${bin}\n${r.text}`);
    } finally { await mock.close(); }
  }
});

async function completes(t, bin, extraArgs) {
  const l = lender(t);
  const before = l.tree();
  let turn;
  const mock = await startMockAnthropic({ respond: () => cannedSSE('42') });
  const cwd = process.cwd();
  const fresh = fs.mkdtempSync(path.join(l.dir, 'never-trusted-'));
  try {
    process.chdir(fresh);
    const r = await borrowedTurn({ cmd: [bin, ...extraArgs], dir: path.join(l.dir, 'turn'), realHome: l.realHome, security: l.security,
      prompt: 'Reply with only the numeric result of 6 times 7, nothing else.', echo: '6 times 7', answer: '42', env: { ANTHROPIC_BASE_URL: mock.url } });
    turn = r;
    assert.equal(r.problem, null);
    assert.doesNotMatch(r.text, /Not logged in|trust this folder|No, exit/);
    assert.ok(replied(r.text, '42'), `the turn did not complete:\n${r.text}`);
  } finally { process.chdir(cwd); await mock.close(); }
  assert.ok(l.asked().length && l.asked().every((x) => x.startsWith(`${l.realHome}|find-generic-password `)), l.asked().join('\n'));
  assert.equal(l.tree(), before, 'the lender\'s home is as it was');
  assert.ok(!fs.existsSync(path.join(l.dir, 'hook-ran')), 'the lender\'s hooks did not run');
  return turn;
}
const logFile = (t, name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'borrowed-login-log-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, name); };
let nativeLog;   // the quaude turn's debug log is judged beside native's
// An API that refuses every login, as api.anthropic.com words it.
async function refusing() {
  const s = require('node:http').createServer((q, r) => { q.resume(); r.writeHead(401, { 'content-type': 'application/json' }); r.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'Invalid authentication credentials' } })); });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((ok) => { s.close(ok); s.closeAllConnections(); }) };
}
const live = () => onlyOn('darwin', 'the login is in the macOS Keychain') || require('./live-render-helper.cjs').liveRenderSkipReason();
test('native completes a turn on a lent login, from a directory never trusted', async (t) => {
  const native = !live() && resolveNativeClaude();
  if (!native) { t.skip(live() || 'no pinned native runs here (CLODE_PROVIDER_BIN)'); return; }
  nativeLog = (await runReference(logFile(t, 'native.log'), (args) => completes(t, native, args))).debugLog;
});
test('a built quaude completes a turn on a lent login, from a directory never trusted', async (t) => {
  if (live()) { t.skip(live()); return; }
  const q = require('./built-binary.cjs').builtQuaude();
  if (q.skip) { t.skip(q.skip); return; }
  await runScanned(logFile(t, 'quaude.log'), (args) => completes(t, q.path, args), { label: 'quaude, a lent login', reference: nativeLog });
});

// THE MATRIX TEST ITSELF (fidelity/interactive-live-turn.test.cjs), run as the recorder runs it, with the lender, the API and
// the built quaude replaced from outside by a --require. `quaude` is a script here: what is under test is which cell is
// written, and whether anything is.
async function driver(t, { stored, security, quaude, answers = ['42', '42'] }) {
  const l = lender(t, stored);
  if (security) fs.writeFileSync(l.security, security(l));
  const q = path.join(l.dir, 'quaude'), out = path.join(l.dir, 'matrix'), pre = path.join(l.dir, 'pre.cjs');
  fs.writeFileSync(q, quaude, { mode: 0o755 });
  const at = (f) => JSON.stringify(path.join(__dirname, f));
  fs.writeFileSync(pre, `
    if (process.argv[1] && process.argv[1].endsWith('interactive-live-turn.test.cjs')) {
      const b = require(${at('borrowed-login.cjs')}), built = require(${at('built-binary.cjs')});
      const { startMockAnthropic, cannedSSE } = require(${at('mock-anthropic-helper.cjs')});
      const fake = { realHome: ${JSON.stringify(l.realHome)}, security: ${JSON.stringify(l.security)} };
      const answers = ${JSON.stringify(answers)};
      const { borrowedTurn, loginProblem } = b;
      let turn = 0;
      b.loginProblem = loginProblem && ((o) => loginProblem({ ...o, ...fake }));
      b.borrowedTurn = async (o) => {
        const say = answers[turn++], mock = say === 401 ? null : await startMockAnthropic({ respond: () => cannedSSE(say) });
        const no = require('node:http').createServer((q, r) => { q.resume(); r.writeHead(401, { 'content-type': 'application/json' }); r.end('{"type":"error","error":{"type":"authentication_error","message":"Invalid authentication credentials"}}'); });
        if (!mock) await new Promise((ok) => no.listen(0, '127.0.0.1', ok));
        try { return await borrowedTurn({ ...o, ...fake, maxSettleMs: 15000, env: { ...o.env, ANTHROPIC_BASE_URL: mock ? mock.url : 'http://127.0.0.1:' + no.address().port } }); }
        finally { require('node:fs').appendFileSync(${JSON.stringify(path.join(l.dir, 'turns'))}, 'x'); if (mock) await mock.close(); else { no.close(); no.closeAllConnections(); } }
      };
      built.buildProduct = () => ${JSON.stringify(q)};
    }`);
  const env = { ...process.env, CLODE_LIVE_ONLINE: '1', CLODE_LIVE_RENDER: '1', CLODE_MATRIX_OUT: out, CLODE_VERSION_TIMEOUT_MS: '3000' };
  delete env.NODE_TEST_CONTEXT; delete env.CLAUDE_CODE_CHILD_SESSION;
  const r = await new Promise((ok) => {
    const c = spawn(process.execPath, ['--require', pre, '--test', '--test-reporter=tap', path.join(__dirname, 'fidelity', 'interactive-live-turn.test.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 400000, killSignal: 'SIGKILL' });
    let said = '';
    for (const o of [c.stdout, c.stderr]) o.setEncoding('utf8').on('data', (d) => { said += d; });
    c.on('close', (status) => ok({ status, said }));
  });
  const read = (kind) => (fs.existsSync(out) ? fs.readdirSync(out).filter((n) => n.startsWith(kind)).map((n) => fs.readFileSync(path.join(out, n), 'utf8')).join('') : '');
  return { status: r.status, tap: r.said, cells: read('results-').split('\n').filter(Boolean).map((x) => JSON.parse(x)), unjudged: read('unjudged-').trim(),
    turns: fs.existsSync(path.join(l.dir, 'turns')) ? fs.readFileSync(path.join(l.dir, 'turns'), 'utf8').length : 0 };
}
const asNative = (native) => `#!/bin/sh\nexec '${native}' "$@"\n`;
const needs = (t) => {
  const engine = !live() && tjsPath();
  const native = engine && resolveNativeClaude();
  if (!native) t.skip(live() || 'needs an engine and the pinned native (CLODE_TJS, CLODE_PROVIDER_BIN)');
  return native;
};
// Three at a time: each case is two or three whole turns, and one after another they are nine minutes of a CI job.
describe('the live turn', { concurrency: 3 }, () => {
test('the live turn: both sides answer, and the cell is written', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native) });
  assert.deepEqual([r.status, r.cells.map((c) => `${c.row} ${c.verdict}`), r.unjudged, r.turns], [0, ['recipe:G2 match'], '', 2], r.tap);
});
test('the live turn: the API refuses quaude, and native again: the login is gone, no cell', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native), answers: ['42', 401, 401] });
  assert.deepEqual([r.cells, r.turns, r.unjudged], [[], 3, 'quaude: recipe:G2: the login was refused on quaude\'s turn: the API refused the login (401); '
    + 'native, asked again, was refused too: the API refused the login (401)'], r.tap);
});
test('the live turn: the API refuses quaude, and answers native again: quaude diverged', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native), answers: ['42', 401, '42'] });
  assert.deepEqual([r.status, r.turns, r.unjudged, r.cells.map((c) => c.verdict)], [1, 3, '', ['diverge']], r.tap);
  assert.match(r.cells[0].detail, /quaude alone was refused: the API refused the login \(401\); native, asked again right after with the same login, was answered/);
});
test('the live turn: a login the Keychain does not hand to quaude\'s turn is no cell, and native is not asked again', async (t) => {
  const native = needs(t); if (!native) return;
  // the reader answers the prompts of the first turn, and denies the next one
  const r = await driver(t, { quaude: asNative(native), security: (l) => `#!/bin/sh\n[ -e ${l.dir}/turns ] && exit 128\ncat ${l.dir}/stored\n` });
  assert.deepEqual([r.cells, r.turns, r.unjudged], [[], 2, 'quaude: recipe:G2: the login was refused on quaude\'s turn: the Keychain prompt was denied (security exited 128)'], r.tap);
});
// Review N7: `security` prints its usage and exits 2.
test('the live turn: a quaude that calls `security` with arguments it rejects diverged', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: `#!/bin/sh\nUSER=bad-arguments exec '${native}' "$@"\n`,
    security: (l) => `#!/bin/sh\ncase "$*" in *bad-arguments*) exit 2;; esac\ncat ${l.dir}/stored\n`, answers: ['42', '42', '42'] });
  assert.deepEqual([r.status, r.turns, r.unjudged, r.cells.map((c) => c.verdict)], [1, 3, '', ['diverge']], r.tap);
  assert.match(r.cells[0].detail, /quaude alone was refused: the Keychain gave no login \(security exited 2\)/);
});
// Review N8.
test('the live turn: a Keychain prompt nobody answers during quaude\'s turn is no cell, and says so', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native), security: (l) => `#!/bin/sh\n[ -e ${l.dir}/turns ] && exec sleep 300\ncat ${l.dir}/stored\n` });
  assert.deepEqual([r.cells, r.turns, r.unjudged], [[], 2, 'quaude: recipe:G2: the login was refused on quaude\'s turn: a Keychain prompt was left unanswered'], r.tap);
});
// Review I3: it paints "Not logged in · Please run /login", which read as a login refused.
test('the live turn: a quaude that never reads the login diverged; so did one that asks for it by another name', async (t) => {
  const native = needs(t); if (!native) return;
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'borrowed-login-own-'));
  t.after(() => fs.rmSync(own, { recursive: true, force: true }));
  fs.writeFileSync(path.join(own, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  const never = await driver(t, { quaude: `#!/bin/sh\nPATH='${own}':"$PATH" exec '${native}' "$@"\n` });
  assert.deepEqual([never.status, never.turns, never.unjudged, never.cells.map((c) => c.verdict)], [1, 2, '', ['diverge']], never.tap);
  assert.match(never.cells[0].detail, /could not authenticate/);
  const wrong = await driver(t, { quaude: `#!/bin/sh\nUSER=somebody-else exec '${native}' "$@"\n`,
    security: (l) => `#!/bin/sh\ncase "$*" in *somebody-else*) exit 44;; esac\ncat ${l.dir}/stored\n`, answers: ['42', '42', '42'] });
  assert.deepEqual([wrong.status, wrong.turns, wrong.unjudged, wrong.cells.map((c) => c.verdict)], [1, 3, '', ['diverge']], wrong.tap);
  assert.match(wrong.cells[0].detail, /quaude alone was refused: the Keychain found no login by the name it was asked for/);
});
test('the live turn: a token without time for both turns starts neither', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native), stored: login({ expiresAt: Date.now() + 10 * 60000 }) });
  assert.equal(r.turns, 0, r.tap);
  assert.deepEqual(r.cells, []);
  assert.match(r.unjudged, /no turn was started: the stored access token has \d minute\(s\) left/);
});
test('the live turn: a real divergence of quaude\'s is still one', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native), answers: ['42', 'forty-one'] });
  assert.deepEqual([r.status, r.cells.map((c) => c.verdict)], [1, ['diverge']], r.tap);
});
test('the live turn: a quaude that says nothing to --version, or hangs, fails; it is not "another version"', async (t) => {
  const native = needs(t); if (!native) return;
  for (const [body, why] of [['exit 0', /printed nothing for --version/], ['exec sleep 60', /did not answer --version within 3000 ms/]]) {
    const r = await driver(t, { quaude: `#!/bin/sh\n${body}\n` });
    assert.deepEqual([r.status, r.turns, r.cells], [1, 0, []], r.tap);
    assert.match(r.tap, why);
    assert.doesNotMatch(r.tap, /version mismatch/);
  }
});
});
