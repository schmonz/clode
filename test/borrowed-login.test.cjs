'use strict';
// borrowed-login.test.cjs — the live turn's login is lent, not used up: what test/borrowed-login.cjs hands a client of the
// developer's Keychain, and that a real client completes a turn on it, from a directory nobody ever trusted, leaving the
// lender's home alone. A fake `security`, a fake home and a mock API throughout: no test here can reach a real login.
const suiteHome = require('./suite-home.cjs');
suiteHome.applySuiteHome();
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { borrowLogin, borrowedTurn, lendable, ITEM } = require('./borrowed-login.cjs');
const { startMockAnthropic, cannedSSE } = require('./mock-anthropic-helper.cjs');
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
  assert.equal(b.problem(), null);
});

test('a login that cannot be lent says why, and never what it was', { skip: SKIP }, (t) => {
  const l = lender(t, login({ expiresAt: 1 }));
  const b = borrowLogin({ dir: path.join(l.dir, 'turn'), realHome: l.realHome, security: l.security });
  const r = spawnSync('security', ['find-generic-password', '-w', '-s', ITEM], { env: b.env({ PATH: '/usr/bin:/bin' }), encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout], [44, '']);
  assert.match(b.problem(), /expired/);
  assert.ok(!b.problem().includes('fake'));
});

// THE COMMAND'S OWN TURN (review I2: it stopped at the workspace trust question and measured nothing): the function
// fidelity/interactive-live-turn.test.cjs calls, on the clients it calls it with, from a directory just made.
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
    assert.ok(r.text.split('\n').some((x) => /\b42\b/.test(x) && !/6 times 7/.test(x)), `the turn did not complete:\n${r.text}`);
  } finally { process.chdir(cwd); await mock.close(); }
  assert.ok(l.asked().length && l.asked().every((x) => x.startsWith(`${l.realHome}|find-generic-password `)), l.asked().join('\n'));
  assert.equal(l.tree(), before, 'the lender\'s home is as it was');
  assert.ok(!fs.existsSync(path.join(l.dir, 'hook-ran')), 'the lender\'s hooks did not run');
  return turn;
}
const logFile = (t, name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'borrowed-login-log-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, name); };
let nativeLog;   // the quaude turn's debug log is judged beside native's
const live = () => (process.platform !== 'darwin' ? 'the login is in the macOS Keychain' : require('./live-render-helper.cjs').liveRenderSkipReason());
test('native completes a turn on a lent login, from a directory never trusted', async (t) => {
  const native = !live() && require('../scripts/lib/native-oracle.cjs').resolveNativeClaude();
  if (!native) { t.skip(live() || 'no pinned native runs here (CLODE_PROVIDER_BIN)'); return; }
  nativeLog = (await runReference(logFile(t, 'native.log'), (args) => completes(t, native, args))).debugLog;
});
test('a built quaude completes a turn on a lent login, from a directory never trusted', async (t) => {
  if (live()) { t.skip(live()); return; }
  const q = require('./built-binary.cjs').builtQuaude();
  if (q.skip) { t.skip(q.skip); return; }
  await runScanned(logFile(t, 'quaude.log'), (args) => completes(t, q.path, args), { label: 'quaude, a lent login', reference: nativeLog });
});
