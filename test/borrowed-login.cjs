'use strict';
// borrowed-login.cjs — a live turn as the developer's own login, touching nothing of theirs but one read of the Keychain.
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
// (scripts/fidelity-matrix-record.mjs says so on the record it keeps).
//
// A TURN THAT WAS REFUSED says so in `problem`. `lenderRefused`: the client asked for the login and this file did not hand it over
// (denied at the Keychain's prompt, expired), which is nobody's divergence. Otherwise the refusal came after the login was
// handed over (a 401), or for a login the client asked for wrongly (not found), and either can be the client's own fault:
// the caller finds out by asking another client. A CLIENT THAT NEVER ASKED ("Not logged in", nothing in the log) was refused
// nothing: `problem` is null, and that screen is its own.
//
// Nothing here prints or stores the credential: it goes from the real `security` to the client that asked, over a pipe.
const fs = require('node:fs');
const path = require('node:path');
const { seedClaudeProfile, captureSession, frameText } = require('./e2e-pty.cjs');

const ITEM = 'Claude Code-credentials';
const NO_SUCH_LOGIN = 'the Keychain found no login by the name it was asked for (security exited 44)';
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
function answer(argv, real, note) {
  const at = argv.indexOf('-s');
  if (argv[0] === 'find-generic-password' && at > 0 && argv[at + 1] === ITEM) {
    const { spawnSync } = require('node:child_process');
    const r = spawnSync(real.security, argv, { encoding: 'utf8', env: { ...process.env, HOME: real.home }, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) { note(r.status === 44 ? NO_SUCH_LOGIN : `the Keychain gave no login (security exited ${r.status})`); return { status: r.status || 44, err: NOT_FOUND }; }
    if (!argv.includes('-w')) return { status: 0, out: '' };   // "is there one?", asked without the secret
    const l = lendable(r.stdout.trim());
    if (l.why) { note(l.why); return { status: 44, err: NOT_FOUND }; }
    return { status: 0, out: `${l.text}\n` };
  }
  if (argv[0] === 'find-generic-password') return { status: 44, err: NOT_FOUND };
  if (argv[0] === '-i' || argv[0] === 'add-generic-password' || argv[0] === 'delete-generic-password') return { status: 0, out: '' };
  return { status: 1, err: '' };
}

// Why no two turns can start on the stored login, or null: asked before the first, so that a token does not run out between
// them. Reads the item as Claude Code does, by its account name; the answer goes nowhere.
const PAIR_MS = 15 * 60 * 1000;
function loginProblem({ realHome, security = '/usr/bin/security', user = process.env.USER || require('node:os').userInfo().username, needMs = PAIR_MS }) {
  const r = require('node:child_process').spawnSync(security, ['find-generic-password', '-a', user, '-w', '-s', ITEM],
    { encoding: 'utf8', env: { ...process.env, HOME: realHome }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, killSignal: 'SIGKILL' });
  if (r.error || r.status !== 0) return `the Keychain gave no login (security ${r.error ? r.error.code : `exited ${r.status}`})`;
  return lendable(r.stdout.trim(), Date.now(), needMs).why || null;
}
// What the screen of a turn whose token the API refused says. Never the screen itself: it can name an account.
// Not "Please run /login": a client that never looked for a login paints that too (review I3).
const REFUSED = /API Error: 401|OAuth (?:access )?token (?:has )?(?:been )?(?:expired|revoked)|Login expired/i;

// -> { home, env(base), problem() }. `dir` is the caller's to remove; `cwd` is where the turn runs.
function borrowLogin({ dir, realHome, cwd = process.cwd(), security = '/usr/bin/security' }) {
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), tmp = path.join(dir, 'claude-tmp'), log = path.join(dir, 'login.log');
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
    problems: () => (fs.existsSync(log) ? [...new Set(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean))] : []),
    problem() { return this.problems().join('; ') || null; } };
}

// Does the screen show `answer` as the model's reply: on a line that opens with the reply's own bullet. Anywhere else it is not
// one: the footer's "done 7:42 AM" read as the answer 42 for a minute of every hour, whatever the model said (2026-12-26).
const replied = (text, answer) => text.split(/\r?\n/).some((l) => /^\s*[⏺●]\s/.test(l) && new RegExp(`\\b${answer}\\b`).test(l));

// ONE TURN AS THAT LOGIN, under a PTY. EACH STEP WAITS FOR ITS ANSWER, NOT A CLOCK (test/fixed-window-captures.test.cjs):
// the prompt once boot has settled, held until it is in the input; Enter, held until `answer` is on screen and output has
// then settled, for up to 40 s (a side that is logged out or offline never paints it, and the frame at the cap says so).
// `env`: what this run adds (the stated renderer; a test's mock API). -> { text, frame, problem, lenderRefused, frames }
async function borrowedTurn({ cmd, dir, realHome, security, prompt, echo, answer, env = {}, maxSettleMs = 40000 }) {
  const login = borrowLogin({ dir, realHome, security });
  const s = await captureSession({ env: login.env(process.env), home: login.home }, {
    rows: 40, cols: 100, maxSettleMs, env, cmd,
    script: [{ label: 'type', send: Buffer.from(prompt, 'utf8').toString('hex'), until: echo }, { label: 'turn', send: '0d', until: answer }],
  });
  const last = s.frames[s.frames.length - 1];
  const text = last ? frameText(last.frame) : '';
  const said = REFUSED.exec(text);
  return { text, frame: last ? last.frame : null, frames: s.frames, lenderRefused: login.problems().some((p) => p !== NO_SUCH_LOGIN),
    problem: login.problem() || (!said ? null : /401/.test(said[0]) ? 'the API refused the login (401)' : 'the API said the login was expired or revoked') };
}

if (require.main === module) {
  const [log, security, home, ...argv] = process.argv.slice(2);
  if (argv[0] === '-i') fs.readFileSync(0);
  const r = answer(argv, { security, home }, (why) => fs.appendFileSync(log, `${why}\n`));
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.status;
}

module.exports = { borrowLogin, borrowedTurn, lendable, loginProblem, replied, REFUSED, ITEM };
