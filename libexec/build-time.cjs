'use strict';
// The one place a build decides what time it is.
//
// Every built artifact (quaude, a clode builder, naude) records `builtAt` in its manifest. A
// wall-clock value there made two builds of the same inputs differ by those bytes and nothing
// else, so no artifact could ever be rebuilt bit for bit. SOURCE_DATE_EPOCH is the
// reproducible-builds.org convention for "pretend it is this moment": integer seconds since the
// epoch. When it is set, builtAt is that moment; when it is not, builtAt is now, as before.
//
// A SOURCE_DATE_EPOCH that is not a plain non-negative integer is refused rather than silently
// replaced by now: a build asked to be reproducible must not quietly stop being so.

function buildTimestamp(env = process.env, now = () => new Date()) {
  const raw = env.SOURCE_DATE_EPOCH;
  if (raw === undefined || raw === '') return now().toISOString();
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`SOURCE_DATE_EPOCH must be whole seconds since the epoch, got ${JSON.stringify(raw)}`);
  }
  const ms = Number(raw) * 1000;
  const d = new Date(ms);
  if (!Number.isSafeInteger(ms) || Number.isNaN(d.getTime())) {
    throw new Error(`SOURCE_DATE_EPOCH is outside the range a date can hold: ${raw}`);
  }
  return d.toISOString();
}

// Only builder assembly gets a source default. Ordinary clode build commands
// keep buildTimestamp's wall clock, even when invoked inside a Git checkout.
function builderEnvironment(repo, env, reproducible = false) {
  let epoch = env.SOURCE_DATE_EPOCH;
  if (epoch === undefined || epoch === '') {
    // Exports may be nested in another checkout. Only consult this root's
    // .git (including a worktree gitfile), never a parent or a caller's refs.
    if (!require('node:fs').existsSync(require('node:path').join(repo, '.git'))) {
      if (!reproducible) return env;
      throw new Error('Set SOURCE_DATE_EPOCH for reproducible builder assembly without Git metadata');
    }
    const gitEnv = { ...env };
    for (const key of Object.keys(gitEnv)) if (/^GIT_/i.test(key)) delete gitEnv[key];
    try {
      epoch = require('node:child_process').execFileSync('git',
        ['--git-dir=.git', 'log', '-1', '--format=%ct', 'HEAD'],
        { cwd: repo, env: gitEnv, encoding: 'utf8', stdio: 'pipe' }).trim();
    } catch (err) {
      throw new Error(`Cannot read builder source commit time. Set SOURCE_DATE_EPOCH. ${err.message}`);
    }
    if (!epoch) throw new Error('Missing source commit time. Set SOURCE_DATE_EPOCH');
  }
  const result = { ...env, SOURCE_DATE_EPOCH: epoch };
  buildTimestamp(result); // Reject malformed and out-of-range inputs before spawning stage0.
  return result;
}

module.exports = { buildTimestamp, builderEnvironment };
