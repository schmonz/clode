'use strict';
// borrowed-login.test.cjs — the live turn's login is lent, not used up: what test/lib/borrowed-login.cjs hands a client of the
// developer's Keychain, and that a real client completes a turn on it, from a directory nobody ever trusted, leaving the
// lender's home alone. A fake `security`, a fake home and a mock API throughout: no test here can reach a real login.
const suiteHome = require('../lib/suite-home.cjs');
suiteHome.applySuiteHome();
const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { borrowLogin, borrowedTurn, lendable, loginProblem, quotaProblem, outcome, ours, replies, replied, REFUSED, ITEM } = require('../lib/borrowed-login.cjs');
const { onlyOn } = require('../lib/platform-only.cjs');
const { startMockAnthropic, cannedSSE } = require('../lib/mock-anthropic-helper.cjs');
const { tjsPath } = require('../lib/node-shim-helper.cjs');
const { resolveNativeClaude } = require('../../scripts/lib/native-oracle.cjs');
const { runScanned, runReference } = require('../lib/debug-log-gate.cjs');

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

const menu = `private@example.org
What do you want to do?
❯ 1. Stop and wait for limit to reset
  2. Wait here, then continue automatically at Jan 2, 2027 at 7am
  3. Switch to usage credits
Enter to confirm · Esc to cancel`;

test('only the limit menu identifies quota, and only a recognized reset time leaves it', () => {
  assert.match(quotaProblem(menu), /weekly limit.*Jan 2, 2027 at 7am/i);
  assert.doesNotMatch(quotaProblem(menu), /private@example/);
  assert.equal(quotaProblem(menu.replace('limit', '\x1b[31mlimit\x1b[0m').replace('continue ', 'continue\n   ').replace('2027 ', '2027\n')), quotaProblem(menu));
  assert.match(quotaProblem(menu.replace('Jan 2, 2027 at 7am', 'private@example.org')), /weekly limit.*unknown/i);
  assert.equal(quotaProblem('Switch to usage credits'), null);
  assert.equal(quotaProblem('I hit a limit and may switch to usage credits'), null);
});

// Exercise the actual scripted sends. This fake TUI logs every byte, and Enter dismisses
// the menu, so a driver that checks only the final screen cannot pass.
describe('borrowed turn input', { concurrency: 3 }, () => {
  for (const stage of ['boot', 'type', 'answer']) {
    test(`borrowed turn stops at the ${stage} screen`, { skip: SKIP || require('../lib/live-frame-gate.cjs').ptyHarnessSkipReason() || false }, async (t) => {
      const l = lender(t);
      const file = path.join(l.dir, 'input');
      const prompt = '6 times 7';
      const fake = `
        const fs = require('node:fs'), stage = ${JSON.stringify(stage)}, menu = ${JSON.stringify(menu)};
        const paint = (s) => process.stdout.write('\\x1b[2J\\x1b[H' + s);
        process.stdin.setRawMode(true);
        process.stdin.on('data', (bytes) => {
          fs.appendFileSync(${JSON.stringify(file)}, bytes);
          if (bytes.includes(13)) paint('● 42');
          else paint(stage === 'type' ? menu : bytes.toString());
        });
        paint(stage === 'boot' ? menu : 'Ready');
      `;
      const turn = await borrowedTurn({ cmd: [process.execPath, '-e', fake], dir: path.join(l.dir, 'turn'),
        realHome: l.realHome, security: l.security, prompt, echo: prompt, answer: '42', maxSettleMs: 3000 });
      const typed = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      assert.equal(typed, stage === 'boot' ? '' : stage === 'type' ? prompt : prompt + '\r');
      assert.equal(turn.frames.at(-1).label, stage === 'answer' ? 'turn' : stage);
      if (stage === 'answer') assert.ok(replied(turn.text, '42'));
      else assert.equal(quotaProblem(turn.text), quotaProblem(menu));
    });
  }
});

test('only a validated local live recorder checks login, before staging anything', async () => {
  const { main } = await import('../../scripts/ci/fidelity-matrix-record.mjs');
  const calls = [];
  const ops = { here: () => 'darwin-arm64', login: () => { calls.push('login'); return 'missing login'; },
    record: () => calls.push('record'), runBox: () => calls.push('box') };
  const args = ['--platform', 'darwin-arm64', '--real-token'];
  await assert.rejects(main([...args, '--host', 'remote'], ops), /never over ssh/);
  await assert.rejects(main(args.slice(0, 2), ops), /--real-token/);
  await main(['--platform', 'netbsd-arm64'], ops);
  assert.deepEqual(calls, ['record']);
  await assert.rejects(main(args, ops), /missing login/);
  await assert.rejects(main([...args, '--in-box', 'box'], ops), /missing login/);
  assert.deepEqual(calls, ['record', 'login', 'login']);
});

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
  // each argument is one read's events; `mixed` gives them in the order they were logged
  const is = (reads, ...rest) => mixed(reads.flatMap((r, i) => [{ asked: true }, ...r].map((e) => ({ read: i, ...e }))), ...rest);
  const mixed = (events, lenderRefused, problem) => { const r = outcome(events); assert.equal(r.lenderRefused, lenderRefused, JSON.stringify(r)); if (problem === null) assert.equal(r.problem, null); else assert.match(r.problem, problem); };
  const usage = { why: 'usage', lender: false }, denied = { why: 'denied', lender: true }, lent = { lent: true }, waiting = { waiting: true };
  is([], false, null);
  is([[lent]], false, null);
  is([[usage]], false, /^usage$/);
  is([[usage], [denied]], true, /^usage; denied$/);
  is([[denied], [lent]], false, null);
  is([[waiting]], true, /left unanswered/);
  is([[]], false, /the client stopped asking before/);
  is([[waiting], []], true, /^a Keychain prompt was left unanswered$/);
  is([[{ there: true }]], false, null);
  // Review N11: what comes after the login was handed over counts, what came before does not.
  is([[lent], [denied]], true, /^denied$/);
  is([[lent], [usage]], false, /^usage$/);
  is([[lent], [waiting]], true, /left unanswered/);
  is([[usage], [lent], [denied]], true, /^denied$/);
  is([[lent], [denied], [lent]], false, null);
  is([[waiting], [lent]], false, null);
  is([[lent], [waiting, lent]], false, null);
  is([[lent], []], false, null);   // the turn ended while the client was reading once more
  mixed([{ read: 1, asked: true }, { read: 2, asked: true }, { read: 2, lent: true }, { read: 1, ...denied }], true, /^denied$/);
});
const turnOver = (l, body) => {
  fs.writeFileSync(l.security, `#!/bin/sh\n${body}\n`);
  const b = borrowLogin({ dir: fs.mkdtempSync(path.join(l.dir, 'turn-')), realHome: l.realHome, security: l.security });
  return { b, args: ['security', ['find-generic-password', '-w', '-s', ITEM], { env: b.env({ PATH: '/usr/bin:/bin' }), stdio: 'ignore' }] };
};
test('the turn\'s `security` says how the real one failed, and whose failure that is', { skip: SKIP }, (t) => {
  const l = lender(t);
  const go = (body) => { const { b, args } = turnOver(l, body); spawnSync(...args); return b.outcome(); };
  for (const code of [128, 51, 53, 37, 36, 29, 24]) assert.equal(go(`exit ${code}`).lenderRefused, true, String(code));
  for (const code of [2, 44, 1, 50]) { const r = go(`exit ${code}`); assert.equal(r.lenderRefused, false, String(code)); assert.match(r.problem, new RegExp(`exited ${code}\\)`)); }
});
// WHOSE PROCESS IT IS, ONLY A MAC'S `ps` CAN SAY. macOS keeps the time a process started. Linux's ps works it out from the time of the
// boot, cut to whole seconds, so it is up to a second early: 107 of 120 processes just started looked older than their own start
// (node:24-trixie, 2026-12-26; macOS 0 of 600), and what is in doubt is not stopped. A turn needs a Keychain, so it runs only there.
const PS = 'whether a process is ours is read from ps, whose start times are exact on macOS alone';
test('a Keychain prompt nobody answers is the lender\'s, and goes when the turn does', { skip: onlyOn('darwin', PS) }, (t) => {
  const l = lender(t);
  // a prompt nobody answers, in a client that gives up on it once it has been up a while, and in one still waiting at the end
  for (const givesUp of [true, false]) {
    const { b, args } = turnOver(l, PROMPTS);
    const c = spawn(...args);
    t.after(() => c.kill('SIGKILL'));
    const log = path.join(path.dirname(b.home), 'login.log');
    const said = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : []);
    assert.ok(until(() => said().some((e) => e.waiting)), 'the read never said it was waiting');
    if (givesUp) c.kill('SIGKILL');
    const { pid } = said()[0];
    assert.equal(alive(pid), true, 'the prompt is up');
    assert.deepEqual(b.outcome(), { problem: 'a Keychain prompt was left unanswered', lenderRefused: true });
    assert.ok(until(() => !alive(pid)), 'its prompt went with the turn');
  }
});
// A `security` that asks a person and gets no answer. Its shell stays the process that was started, as the real one does.
const PROMPTS = 'while :; do sleep 0.2; done';
const alive = (pid) => { const r = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }); return r.status === 0 && !/^Z/.test(r.stdout.trim()); };
const until = (yes, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; spawnSync('sleep', ['0.1'])) if (yes()) return true; return yes(); };

// Review N12: a pid whose process ended belongs to whoever gets it next.
test('the end of a turn stops only the `security` it started and that is still open, never the pid\'s next owner', { skip: onlyOn('darwin', PS) }, (t) => {
  const l = lender(t);
  fs.writeFileSync(l.security, `#!/bin/sh\n${PROMPTS}\n`);
  const argv = ['find-generic-password', '-w', '-s', ITEM];
  const from = Date.now();
  const c = spawn(l.security, argv, { stdio: 'ignore' });   // somebody else's process, as like ours as it can be
  t.after(() => c.kill('SIGKILL'));
  const read = { read: 'a', asked: true, pid: c.pid, parent: process.pid, from, by: Date.now(), command: [l.security, ...argv].join(' ') };
  assert.ok(until(() => spawnSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(c.pid)], { encoding: 'utf8' }).stdout.includes(read.command)));
  let n = 0;
  const ends = (...events) => {
    const b = borrowLogin({ dir: path.join(l.dir, `turn-${n++}`), realHome: l.realHome, security: l.security });
    fs.writeFileSync(path.join(path.dirname(b.home), 'login.log'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    b.outcome();
    spawnSync('sleep', ['0.3']);
    return !alive(c.pid);
  };
  const waiting = { read: 'a', waiting: true }, other = [{ read: 'b', asked: true }, { read: 'b', waiting: true }];
  assert.equal(ends(read, { read: 'a', why: 'denied', lender: true }, ...other), false, 'a read that ended, beside one left open');
  assert.equal(ends({ ...read, from: from - 60000, by: from - 50000 }, waiting), false, 'started at another time');
  assert.equal(ends({ ...read, command: `${l.security} dump-keychain` }, waiting), false, 'another command');
  assert.equal(ends({ ...read, parent: process.pid + 1 }, waiting), false, 'another parent');
  assert.equal(ends({ read: 'a', asked: true, pid: c.pid }, waiting), false, 'nothing known of it but its pid');
  assert.equal(ends(read, waiting), true, 'the read\'s own process, still open');
});
test('a process is a read\'s own only by its parent, its start and its whole command', () => {
  const at = new Date(2026, 11, 26, 9, 5, 7).getTime(), started = (s) => `Sat Dec 26 09:05:${s} 2026`;
  const read = { pid: 9, parent: 70, from: at + 300, by: at + 450, command: '/x/security find -s A B' };
  const is = (line, r = read) => ours(r, line);
  for (const line of [`   70 ${started('07')}     ${read.command}\n`, `1 ${started('07')} ${read.command}`, `70 ${started('07')} /bin/sh ${read.command}`]) assert.equal(is(line), true, line);
  for (const line of ['', undefined, 'garbage', `70 not a date ${read.command}`, `71 ${started('07')} ${read.command}`, `70 ${started('06')} ${read.command}`, `70 ${started('08')} ${read.command}`,
    `70 ${started('07')} ${read.command} C`, `70 ${started('07')} vi ${read.command}`, `70 ${started('07')} /x/security`]) assert.equal(is(line), false, String(line));
  for (const k of ['parent', 'from', 'by', 'command']) assert.equal(is(`1 ${started('07')} ${read.command}`, { ...read, [k]: undefined }), false, `without its ${k}`);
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

// How long a step may take where time is not what is tested: a busy CI runner is slow without a fault (review N13). A turn ends as soon
// as what it is to show is on screen, so only one that never shows it takes this long.
const PATIENCE_MS = 120000;

// THE COMMAND'S OWN TURN (review I2: it stopped at the workspace trust question and measured nothing): the function
// fidelity/interactive-live-turn.test.cjs calls, on the clients it calls it with, from a directory just made.
test('a turn the API answers 401 says the login was refused', async (t) => {
  const native = !live() && resolveNativeClaude();
  if (!native) { t.skip(live() || 'no pinned native runs here (CLODE_PROVIDER_BIN)'); return; }
  const q = require('../lib/built-binary.cjs').builtQuaude();
  if (q.skip) t.diagnostic(`quaude not driven: ${q.skip}`);
  for (const bin of [native, ...(q.skip ? [] : [q.path])]) {
    const l = lender(t);
    const mock = await refusing();
    try {
      const r = await borrowedTurn({ cmd: [bin], dir: path.join(l.dir, 'turn'), realHome: l.realHome, security: l.security, prompt: 'Reply with 6 times 7', echo: '6 times 7', answer: 'API Error: 401', maxSettleMs: PATIENCE_MS, env: { ANTHROPIC_BASE_URL: mock.url } });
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
      prompt: 'Reply with only the numeric result of 6 times 7, nothing else.', echo: '6 times 7', answer: '42', maxSettleMs: PATIENCE_MS, env: { ANTHROPIC_BASE_URL: mock.url } });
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
const live = () => onlyOn('darwin', 'the login is in the macOS Keychain') || require('../lib/live-render-helper.cjs').liveRenderSkipReason();
test('native completes a turn on a lent login, from a directory never trusted', async (t) => {
  const native = !live() && resolveNativeClaude();
  if (!native) { t.skip(live() || 'no pinned native runs here (CLODE_PROVIDER_BIN)'); return; }
  nativeLog = (await runReference(logFile(t, 'native.log'), (args) => completes(t, native, args))).debugLog;
});
test('a built quaude completes a turn on a lent login, from a directory never trusted', async (t) => {
  if (live()) { t.skip(live()); return; }
  const q = require('../lib/built-binary.cjs').builtQuaude();
  if (q.skip) { t.skip(q.skip); return; }
  await runScanned(logFile(t, 'quaude.log'), (args) => completes(t, q.path, args), { label: 'quaude, a lent login', reference: nativeLog });
});

// THE MATRIX TEST ITSELF (fidelity/interactive-live-turn.test.cjs), run as the recorder runs it, with the lender, the API and
// the built quaude replaced from outside by a --require. `quaude` is a script here: what is under test is which cell is
// written, and whether anything is.
// `shows`: what each turn's screen ends on, where it is not the model's answer. `slowMs`: how long the model takes. `quaudeVersionMs`: the
// limit on quaude's --version, for the test of that limit alone; native always has the usual minute.
const LOGGED_OUT = 'Not logged in';
async function driver(t, { stored, security, quaude = '', screens, version, answers = ['42', '42'], shows = [], slowMs = 0, quaudeVersionMs }) {
  const l = lender(t, stored);
  if (security) fs.writeFileSync(l.security, security(l));
  const q = path.join(l.dir, 'quaude'), out = path.join(l.dir, 'matrix'), pre = path.join(l.dir, 'pre.cjs');
  fs.writeFileSync(q, quaude, { mode: 0o755 });
  const at = (f) => JSON.stringify(path.join(__dirname, '..', f));
  fs.writeFileSync(pre, `
    if (process.argv[1] && process.argv[1].endsWith('interactive-live-turn.test.cjs')) {
      const b = require(${at('lib/borrowed-login.cjs')});
      const built = require(${at('lib/built-binary.cjs')});
      const { startMockAnthropic, cannedSSE } = require(${at('lib/mock-anthropic-helper.cjs')});
      const fake = { realHome: ${JSON.stringify(l.realHome)}, security: ${JSON.stringify(l.security)} };
      const answers = ${JSON.stringify(answers)}, shows = ${JSON.stringify(shows)};
      const oracle = require(${at('../scripts/lib/native-oracle.cjs')}), { nativeVersion } = oracle;
      oracle.nativeVersion = (bin) => nativeVersion(bin, { timeoutMs: 60000 });
      const { borrowedTurn, loginProblem } = b;
      let turn = 0;
      b.loginProblem = loginProblem && ((o) => loginProblem({ ...o, ...fake }));
      b.borrowedTurn = async (o) => {
        if (turn === 1) require('node:fs').writeFileSync(${JSON.stringify(path.join(l.dir, 'quaude-started'))}, '');
        const show = shows[turn], say = answers[turn++], mock = say === 401 ? null : await startMockAnthropic({ respond: () => new Promise((ok) => setTimeout(ok, ${slowMs}, cannedSSE(say))) });
        const no = require('node:http').createServer((q, r) => { q.resume(); r.writeHead(401, { 'content-type': 'application/json' }); r.end('{"type":"error","error":{"type":"authentication_error","message":"Invalid authentication credentials"}}'); });
        if (!mock) await new Promise((ok) => no.listen(0, '127.0.0.1', ok));
        try { return await borrowedTurn({ ...o, ...fake, answer: show || (mock ? say : 'API Error: 401'), maxSettleMs: ${PATIENCE_MS}, env: { ...o.env, ANTHROPIC_BASE_URL: mock ? mock.url : 'http://127.0.0.1:' + no.address().port } }); }
        finally { require('node:fs').appendFileSync(${JSON.stringify(path.join(l.dir, 'turns'))}, 'x'); if (mock) await mock.close(); else { no.close(); no.closeAllConnections(); } }
      };
      const count = (what) => require('node:fs').appendFileSync(${JSON.stringify(path.join(l.dir, 'calls'))}, what);
      built.buildProduct = () => { count('b'); return ${JSON.stringify(q)}; };
      const screens = ${JSON.stringify(screens)};
      if (screens) {
        const pin = require(${at('lib/provider-resolve.cjs')}).pinnedVersion();
        oracle.resolveNativeClaude = () => 'native';
        oracle.nativeVersion = () => ${JSON.stringify(version)} || pin;
        require(${at('lib/live-frame-gate.cjs')}).quaudeVersion = () => pin;
        require(${at('lib/node-shim-helper.cjs')}).tjsPath = () => 'engine';
        b.borrowedTurn = async ({ cmd }) => {
          count(cmd[0] === 'native' ? 'n' : 'q');
          const text = screens.shift();
          if (text === null) throw new Error('driver failed: private@example.org');
          return { text, problem: b.REFUSED.test(text) ? '401' : null };
        };
      }
    }`);
  const env = { ...process.env, CLODE_LIVE_ONLINE: '1', CLODE_LIVE_RENDER: '1', CLODE_MATRIX_OUT: out };
  delete env.CLODE_VERSION_TIMEOUT_MS;
  if (quaudeVersionMs) env.CLODE_VERSION_TIMEOUT_MS = String(quaudeVersionMs);
  delete env.NODE_TEST_CONTEXT; delete env.CLAUDE_CODE_CHILD_SESSION;
  const r = await new Promise((ok) => {
    const c = spawn(process.execPath, ['--require', pre, '--test', '--test-reporter=tap', path.join(__dirname, '..', 'fidelity', 'interactive-live-turn.test.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000, killSignal: 'SIGKILL' });
    let said = '';
    for (const o of [c.stdout, c.stderr]) o.setEncoding('utf8').on('data', (d) => { said += d; });
    c.on('close', (status) => ok({ status, said }));
  });
  const read = (kind) => (fs.existsSync(out) ? fs.readdirSync(out).filter((n) => n.startsWith(kind)).map((n) => fs.readFileSync(path.join(out, n), 'utf8')).join('') : '');
  const file = path.join(l.dir, 'calls');
  const calls = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return { calls, status: r.status, tap: r.said, cells: read('results-').split('\n').filter(Boolean).map((x) => JSON.parse(x)), unjudged: read('unjudged-').trim(),
    turns: fs.existsSync(path.join(l.dir, 'turns')) ? fs.readFileSync(path.join(l.dir, 'turns'), 'utf8').length : 0 };
}
test('live comparison needs a login and pinned answer before building, and never retries quota', { skip: onlyOn('darwin', 'live turns require macOS') }, async (t) => {
  const run = async (screens, extra) => {
    const r = await driver(t, { screens, ...extra });
    assert.doesNotMatch(JSON.stringify(r), /private@example/);
    return r;
  };
  const missingLogin = await run([], { stored: {} });
  assert.equal(missingLogin.calls, '');
  assert.match(missingLogin.unjudged, /no claude.ai access token/);
  const drift = await run([], { version: '0.0.0' });
  assert.equal(drift.calls, '');
  assert.match(drift.unjudged, /upstream pin/);
  const expired = await run(['● 42'], { security: (l) => `#!/bin/sh
if [ -e ${l.dir}/calls ]; then echo '${JSON.stringify(login({ expiresAt: 1 }))}'; else cat ${l.dir}/stored; fi
` });
  assert.equal(expired.calls, 'nb');
  assert.match(expired.unjudged, /has expired/);
  const failed = await run([null]);
  assert.equal(failed.status, 1);
  assert.match(failed.tap, /capture failed/);
  const ambiguous = await run(['private@example.org offline']);
  assert.equal(ambiguous.calls, 'n');
  assert.doesNotMatch(ambiguous.unjudged, /weekly limit/);
  for (const [screens, expected] of [[[menu], 'n'], [['● 42', menu + '\nAPI Error: 401'], 'nbq'], [['● 42', 'API Error: 401', menu], 'nbqn']]) {
    const r = await run(screens);
    assert.deepEqual([r.status, r.calls, r.cells], [0, expected, []], r.tap);
    assert.match(r.unjudged, /weekly limit.*Jan 2, 2027 at 7am/i);
  }
  const wrong = await run(['● 42', 'private@example.org Not logged in']);
  assert.deepEqual([wrong.status, wrong.cells.map((c) => c.verdict)], [1, ['diverge']], wrong.tap);
});

const asNative = (native) => `#!/bin/sh\nexec '${native}' "$@"\n`;
const needs = (t) => {
  const engine = !live() && tjsPath();
  const native = engine && resolveNativeClaude();
  if (!native) t.skip(live() || 'needs an engine and the pinned native (CLODE_TJS, CLODE_PROVIDER_BIN)');
  return native;
};
// Three at a time: each case is two or three whole turns, and one after another they are nine minutes of a CI job.
describe('the live turn', { concurrency: 3 }, () => {
// Slower than the limits these tests once had (3 s and 15 s), as a busy runner is (review N13).
test('the live turn: both sides answer, however slowly, and the cell is written', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: `#!/bin/sh\n[ "$1" = --version ] && sleep 5\nexec '${native}' "$@"\n`, slowMs: 20000 });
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
  const r = await driver(t, { quaude: asNative(native), shows: ['42', LOGGED_OUT], security: (l) => `#!/bin/sh\n[ -e ${l.dir}/quaude-started ] && exit 128\ncat ${l.dir}/stored\n` });
  assert.deepEqual([r.cells, r.turns, r.unjudged], [[], 2, 'quaude: recipe:G2: the login was refused on quaude\'s turn: the Keychain prompt was denied (security exited 128)'], r.tap);
});
// Review N11: a client reads the login several times a turn, and the reader can deny any of them.
test('the live turn: a login handed over once and then denied is the lender\'s, on quaude\'s turn and on native\'s', async (t) => {
  const native = needs(t); if (!native) return;
  // `good` reads are answered, then all are denied; quaude's turn counts its own
  const denies = (good, from) => (l) => `#!/bin/sh\n${from(l)}for n in ${good}; do mkdir ${l.dir}/read-$n 2>/dev/null && exec cat ${l.dir}/stored; done\nexit 128\n`;
  const denied = 'the Keychain prompt was denied (security exited 128)';
  const q = await driver(t, { quaude: asNative(native), shows: ['42', LOGGED_OUT], security: denies('1', (l) => `[ -e ${l.dir}/quaude-started ] || exec cat ${l.dir}/stored\n`) });
  assert.deepEqual([q.cells, q.turns, q.unjudged], [[], 2, `quaude: recipe:G2: the login was refused on quaude's turn: ${denied}`], q.tap);
  const n = await driver(t, { quaude: asNative(native), shows: [LOGGED_OUT], security: denies('1 2', () => '') });   // the first is loginProblem's
  assert.deepEqual([n.cells, n.turns, n.unjudged], [[], 1, `quaude: recipe:G2: native could not complete a live turn (${denied})`], n.tap);
});
// Review N7: `security` prints its usage and exits 2.
test('the live turn: a quaude that calls `security` with arguments it rejects diverged', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: `#!/bin/sh\nUSER=bad-arguments exec '${native}' "$@"\n`,
    security: (l) => `#!/bin/sh\ncase "$*" in *bad-arguments*) exit 2;; esac\ncat ${l.dir}/stored\n`, answers: ['42', '42', '42'], shows: ['42', LOGGED_OUT] });
  assert.deepEqual([r.status, r.turns, r.unjudged, r.cells.map((c) => c.verdict)], [1, 3, '', ['diverge']], r.tap);
  assert.match(r.cells[0].detail, /quaude alone was refused: the Keychain gave no login \(security exited 2\)/);
});
// Review N8.
test('the live turn: a Keychain prompt nobody answers during quaude\'s turn is no cell, and says so', async (t) => {
  const native = needs(t); if (!native) return;
  const r = await driver(t, { quaude: asNative(native), shows: ['42', LOGGED_OUT], security: (l) => `#!/bin/sh\n[ -e ${l.dir}/quaude-started ] || exec cat ${l.dir}/stored\n${PROMPTS}\n` });
  assert.deepEqual([r.cells, r.turns, r.unjudged], [[], 2, 'quaude: recipe:G2: the login was refused on quaude\'s turn: a Keychain prompt was left unanswered'], r.tap);
});
// Review I3: it paints "Not logged in · Please run /login", which read as a login refused.
test('the live turn: a quaude that never reads the login diverged; so did one that asks for it by another name', async (t) => {
  const native = needs(t); if (!native) return;
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'borrowed-login-own-'));
  t.after(() => fs.rmSync(own, { recursive: true, force: true }));
  fs.writeFileSync(path.join(own, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  const never = await driver(t, { quaude: `#!/bin/sh\nPATH='${own}':"$PATH" exec '${native}' "$@"\n`, shows: ['42', LOGGED_OUT] });
  assert.deepEqual([never.status, never.turns, never.unjudged, never.cells.map((c) => c.verdict)], [1, 2, '', ['diverge']], never.tap);
  assert.match(never.cells[0].detail, /could not authenticate/);
  const wrong = await driver(t, { quaude: `#!/bin/sh\nUSER=somebody-else exec '${native}' "$@"\n`,
    security: (l) => `#!/bin/sh\ncase "$*" in *somebody-else*) exit 44;; esac\ncat ${l.dir}/stored\n`, answers: ['42', '42', '42'], shows: ['42', LOGGED_OUT] });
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
  for (const [body, why, quaudeVersionMs] of [['exit 0', /the quaude under test, \S+, printed nothing for --version/], ['exec sleep 600', /the quaude under test, \S+, did not answer --version within 3000 ms/, 3000]]) {
    const r = await driver(t, { quaude: `#!/bin/sh\n${body}\n`, quaudeVersionMs });
    assert.deepEqual([r.status, r.turns, r.cells], [1, 1, []], r.tap);
    assert.match(r.tap, why);
    assert.doesNotMatch(r.tap, /version mismatch/);
  }
});
});
