'use strict';
// borrowed-login.cjs — a live turn as the developer's own login, touching nothing of theirs but reads of one Keychain item.
//
// WHY. test/fidelity/interactive-live-turn.test.cjs needs a real login. It used to run in the developer's real HOME, which
// wrote a transcript, a prompt-history line and ~/.claude.json, ran their hooks and MCP servers, could refresh (so
// rotate) their credentials, and, from a directory they had never trusted, stopped at the trust question and measured
// nothing. So the turn gets a HOME of its own, past onboarding with its working directory trusted (seedClaudeProfile),
// and a `security` first on PATH that answers the one question the turn asks of the real one:
//   - a read of the login item (`Claude Code-credentials`) runs the real `security` under the real HOME, and hands on the
//     answer WITHOUT its refresh token. A client with none cannot refresh, so the developer's stored login stays valid.
//   - any other read is "not found", and every write is swallowed: it would land in the developer's Keychain.
// An access token that has expired is not lent: the turn is then not logged in, and `problem()` says what to do.
//
// SO A TURN HERE DOES NOT TEST a client's own read of the real Keychain, a refresh, or the write-back after one
// (scripts/ci/fidelity-matrix-record.mjs says so on the record it keeps).
//
// A TURN THAT WAS REFUSED says so in `problem`. `lenderRefused`: the client asked for the login as it should and could not have it:
// denied at the Keychain's prompt, the prompt left unanswered, the Keychain unavailable, the token expired. That is nobody's
// divergence. ANY OTHER REFUSAL CAN BE THE CLIENT'S OWN FAULT: a 401 on the login it was handed, a wrong name, arguments
// `security` rejects. The caller finds out by asking another client. A CLIENT THAT NEVER ASKED ("Not logged in", nothing in
// the log) was refused nothing: `problem` is null, and that screen is its own.
//
// Nothing here prints or stores the credential: it goes from the real `security` to the client that asked, over a pipe.
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');

const ITEM = 'Claude Code-credentials';
// How `security` exits when the login cannot be had however it is asked for: the low byte of the OSStatus (`security error N` names
// each). Every other status is left to the caller, who asks another client.
const LENDER_EXITS = { 128: 'the Keychain prompt was denied', 51: 'the Keychain password was wrong', 53: 'no Keychain is available', 37: 'there is no default Keychain',
  36: 'the Keychain may not ask here', 29: 'the Keychain may not ask here', 24: 'the Keychain cannot ask while the Mac is asleep' };
const failed = (status) => `${LENDER_EXITS[status] || (status === 44 ? 'the Keychain found no login by the name it was asked for' : 'the Keychain gave no login')} (security exited ${status})`;
const UNANSWERED = 'a Keychain prompt was left unanswered';
const WAITING_MS = 2000;   // `security` answers in milliseconds unless it is asking a person
const NOT_FOUND = 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n';

// What is lent of a stored login: { text } without its refresh token, or { why }.
// `needMs`: how long it must still be good for. Five minutes is where Claude Code itself would refresh.
const TURN_MS = 5 * 60 * 1000;
function lendable(stored, now = Date.now(), needMs = TURN_MS) {
  let c;
  try { c = JSON.parse(stored); } catch { return { why: 'the stored login is not JSON' }; }
  const o = c && c.claudeAiOauth;
  if (!o || !o.accessToken) return { why: 'the stored login holds no claude.ai access token' };
  if (o.expiresAt && o.expiresAt <= now + needMs) {
    const left = Math.floor((o.expiresAt - now) / 60000);
    return { why: `the stored access token ${left < 0 ? 'has expired' : `has ${left} minute(s) left, and this needs ${needMs / 60000}`}: run \`claude\` once, say anything, and try again` };
  }
  return { text: JSON.stringify({ claudeAiOauth: { ...o, refreshToken: null } }) };
}

// The `security` the turn finds first. `real`: { security, home }, the real tool and the HOME it reads the Keychain under.
// log({ ... }) keeps what became of each read of the login: { asked, and what ours() needs }, { waiting } once it is asking a person,
// then its end: { lent }, { there }, or { why, lender } when there was none. A client may give up and kill this process, so `asked`
// is written first, and a read may have no end.
async function answer(argv, real, log) {
  const at = argv.indexOf('-s');
  if (argv[0] === 'find-generic-password' && at > 0 && argv[at + 1] === ITEM) {
    const from = Date.now();
    const c = require('node:child_process').spawn(real.security, argv, { env: { ...process.env, HOME: real.home }, stdio: ['ignore', 'pipe', 'ignore'] });
    log({ asked: true, pid: c.pid, parent: process.pid, from, by: Date.now(), command: [real.security, ...argv].join(' ') });
    const waiting = setTimeout(() => log({ waiting: true }), WAITING_MS);
    let out = '';
    c.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    const status = await new Promise((ok) => { c.on('error', () => ok(127)); c.on('close', (code) => ok(code === null ? 1 : code)); });
    clearTimeout(waiting);
    if (status !== 0) { log({ why: failed(status), lender: status in LENDER_EXITS }); return { status, err: NOT_FOUND }; }
    if (!argv.includes('-w')) { log({ there: true }); return { status: 0, out: '' }; }   // "is there one?", asked without the secret
    const l = lendable(out.trim());
    if (l.why) { log({ why: l.why, lender: true }); return { status: 44, err: NOT_FOUND }; }
    log({ lent: true });
    return { status: 0, out: `${l.text}\n` };
  }
  if (argv[0] === 'find-generic-password') return { status: 44, err: NOT_FOUND };
  if (argv[0] === '-i' || argv[0] === 'add-generic-password' || argv[0] === 'delete-generic-password') return { status: 0, out: '' };
  return { status: 1, err: '' };
}
// The reads of one turn, in the order they were asked: each one's events in one object, `last` the place of its latest, `open` until
// its end is logged.
function readsOf(events) {
  const reads = new Map();
  events.forEach((e, i) => { const was = reads.get(e.read) || { open: true }; reads.set(e.read, { ...was, ...e, last: i, open: was.open && !(e.lent || e.there || e.why) }); });
  return [...reads.values()];
}
// What they came to -> { problem, lenderRefused }. A client reads the login several times a turn. Handing it over settles the
// refusals before it, not one after it: that client is logged out again (review N11).
function outcome(events) {
  const reads = readsOf(events);
  const lentAt = Math.max(-1, ...reads.filter((r) => r.lent).map((r) => r.last));
  const whys = reads.filter((r) => r.why && r.last > lentAt);
  const open = reads.filter((r) => r.open);
  // a read that was asking a person is the lender's; one the client dropped before that is not, and says something only of a client
  // that never got the login and was not kept waiting (it asks again after a prompt nobody answered, as the turn ends)
  if (open.some((r) => r.waiting && r.last > lentAt)) whys.push({ why: UNANSWERED, lender: true });
  else if (open.length && lentAt < 0) whys.push({ why: 'the client stopped asking before the Keychain answered', lender: false });
  return { problem: [...new Set(whys.map((e) => e.why))].join('; ') || null, lenderRefused: whys.some((e) => e.lender) };
}

// IS THIS PROCESS THE `security` WE STARTED FOR THIS READ? A pid is used again once its process is gone, and the next owner is one of the
// developer's own (review N12). `line` is what `ps` says of the pid now: its parent (our stand-in, or launchd once that is gone),
// its start (`ps` gives whole seconds) and its command must all be that read's. Anything missing or unreadable is a no. macOS keeps the
// start as the clock read then, so its own always fits; Linux's ps can be a second early, and there an own process may be left alone.
function ours(read, line) {
  const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.*?)\s*$/.exec(line || '');
  if (!m || !read.command || !read.parent) return false;
  const started = Date.parse(m[2]);
  return (Number(m[1]) === read.parent || m[1] === '1') && started >= Math.floor(read.from / 1000) * 1000 && started <= read.by
    && (m[3] === read.command || m[3] === `/bin/sh ${read.command}`);   // the tests' `security` is a script
}
// The turn is over: a prompt still on the screen goes with it. Only a read without an end, and only its own process.
function endOpenReads(events) {
  for (const r of readsOf(events)) {
    if (!r.open || !(r.pid > 1)) continue;
    const ps = require('node:child_process').spawnSync('/bin/ps', ['-ww', '-o', 'ppid=', '-o', 'lstart=', '-o', 'command=', '-p', String(r.pid)],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 10000 });
    if (ps.status === 0 && ours(r, ps.stdout)) { try { process.kill(r.pid); } catch { /* gone */ } }
  }
}

// Why no two turns can start on the stored login, or null: asked before the first, so that a token does not run out between
// them. Reads the item as Claude Code does, by its account name; the answer goes nowhere.
const PAIR_MS = 15 * 60 * 1000;
const loginPlatformProblem = () => require('./platform-only.cjs').onlyOn('darwin', 'the login is in the macOS Keychain');
function loginProblem({ realHome, security = '/usr/bin/security', user = process.env.USER || require('node:os').userInfo().username, needMs = PAIR_MS, timeoutMs = 120000 }) {
  const unsupported = security === '/usr/bin/security' && loginPlatformProblem();
  if (unsupported) return unsupported;
  const r = require('node:child_process').spawnSync(security, ['find-generic-password', '-a', user, '-w', '-s', ITEM],
    { encoding: 'utf8', env: { ...process.env, HOME: realHome }, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' });
  if (r.error) return r.error.code === 'ETIMEDOUT' ? UNANSWERED : `the Keychain gave no login (security ${r.error.code})`;
  if (r.status !== 0) return failed(r.status);
  return lendable(r.stdout.trim(), Date.now(), needMs).why || null;
}
// What the screen of a turn whose token the API refused says. Never the screen itself: it can name an account.
// Not "Please run /login": a client that never looked for a login paints that too (review I3).
const REFUSED = /API Error: 401|OAuth (?:access )?token (?:has )?(?:been )?(?:expired|revoked)|Login expired/i;

// Require the menu choices together. Only a calendar date and time in the observed format
// may leave the screen, even if an account name is printed where the reset should be.
function quotaProblem(text) {
  const screen = stripVTControlCharacters(text).replace(/\s+/g, ' ');
  const menu = /1\. Stop and wait for limit to reset (?:❯ )?2\. Wait here, then continue automatically (.*?)3\. Switch to usage credits/i.exec(screen);
  if (!menu) return null;
  const reset = /^at ((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?:[1-9]|[12]\d|3[01]), \d{4} at (?:[1-9]|1[012])(?::[0-5]\d)?(?:am|pm)) (?:❯ )?$/i.exec(menu[1]);
  return reset ? `weekly limit reached, resets ${reset[1]}` : 'weekly limit reached, reset time unknown';
}

// -> { home, env(base), outcome() }. `dir` is the caller's to remove; `cwd` is where the turn runs.
function borrowLogin({ dir, realHome, cwd = process.cwd(), security = '/usr/bin/security' }) {
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), tmp = path.join(dir, 'claude-tmp'), log = path.join(dir, 'login.log');
  // Loading the PTY harness redirects HOME. The recorder only needs loginProblem.
  const { seedClaudeProfile } = require('./e2e-pty.cjs');
  seedClaudeProfile(home, { cwd });
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });   // Claude Code's own temp files, else in the per-uid dir every run shares
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  fs.writeFileSync(path.join(bin, 'security'), `#!/bin/sh\nexec ${q(process.execPath)} ${q(__filename)} ${q(log)} ${q(security)} ${q(realHome)} "$@"\n`, { mode: 0o755 });
  return { home,
    env(base) {
      const env = { ...base, HOME: home, USERPROFILE: home, PATH: [bin, base.PATH || ''].join(path.delimiter) };
      for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC|XDG_)/.test(k)) delete env[k];
      // the login would bring the account's claude.ai connectors with it: other people's servers, not part of the turn
      return { ...env, CLAUDE_CODE_TMPDIR: tmp, ENABLE_CLAUDEAI_MCP_SERVERS: 'false', DISABLE_AUTOUPDATER: '1' };
    },
    outcome() {
      const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      endOpenReads(events);
      return outcome(events);
    } };
}

// The model's replies on a screen, each whole: from its bullet, over the indented lines below it. Nothing else on the screen is
// one: the footer's "done 7:42 AM" read as the answer 42 for a minute of every hour, whatever the model said (2026-12-26).
function replies(text) {
  const out = [];
  let open = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^[⏺●](\s|$)/.test(l)) { out.push(l.slice(1)); open = true; } else if (open && /^(\s{2}|\s*$)/.test(l)) out[out.length - 1] += `\n${l}`; else open = false;
  }
  return out.map((r) => r.trim().replace(/\s+/g, ' '));
}
// Is one of them `answer` and nothing more (a full stop aside).
const replied = (text, answer) => replies(text).some((r) => r === answer || r === `${answer}.`);

// ONE TURN AS THAT LOGIN, under a PTY. EACH STEP WAITS FOR ITS ANSWER, NOT A CLOCK (test/ci/fixed-window-captures.test.cjs):
// the prompt once boot has settled, held until it is in the input; Enter, held until `answer` is on screen and output has
// then settled, for up to 40 s (a side that is logged out or offline never paints it, and the frame at the cap says so).
// `env`: what this run adds (the stated renderer; a test's mock API). -> { text, frame, problem, lenderRefused, frames }
async function borrowedTurn({ cmd, dir, realHome, security, prompt, echo, answer, env = {}, maxSettleMs = 40000 }) {
  const { captureSession, frameText } = require('./e2e-pty.cjs');
  const login = borrowLogin({ dir, realHome, security });
  const s = await captureSession({ env: login.env(process.env), home: login.home }, {
    rows: 40, cols: 100, maxSettleMs, env, cmd, stopOnQuota: true,
    script: [{ label: 'type', send: Buffer.from(prompt, 'utf8').toString('hex'), until: echo }, { label: 'turn', send: '0d', until: answer }],
  });
  const last = s.frames[s.frames.length - 1];
  const text = last ? frameText(last.frame) : '';
  const said = REFUSED.exec(text), lent = login.outcome();
  return { text, frame: last ? last.frame : null, frames: s.frames, lenderRefused: lent.lenderRefused,
    problem: lent.problem || (!said ? null : /401/.test(said[0]) ? 'the API refused the login (401)' : 'the API said the login was expired or revoked') };
}

if (require.main === module) {
  const [log, security, home, ...argv] = process.argv.slice(2);
  if (argv[0] === '-i') fs.readFileSync(0);
  const read = `${process.pid}@${performance.timeOrigin}`;   // one process, one read
  answer(argv, { security, home }, (e) => fs.appendFileSync(log, `${JSON.stringify({ read, ...e })}\n`)).then((r) => {
    if (r.out) process.stdout.write(r.out);
    if (r.err) process.stderr.write(r.err);
    process.exitCode = r.status;
  });
}

module.exports = { borrowLogin, borrowedTurn, lendable, loginPlatformProblem, loginProblem, quotaProblem, outcome, ours, replies, replied, REFUSED, ITEM };
