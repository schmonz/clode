'use strict';
// Installed clode can use a local translation kit without exposing the
// checkout's build commands. Only the detached child may acquire a map.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { clodeDataDir } = require('../../libexec/clode-paths.cjs');
const { targetFromNode } = require('../../scripts/canonical-name.cjs');
const { config } = require('./switch.cjs');
const { launchChoice, schedule, supervise, worker } = require('./background.cjs');

function trusted(file, directory = false) {
  const s = fs.lstatSync(file);
  return (directory ? s.isDirectory() : s.isFile()) &&
    s.uid === process.getuid() && !(s.mode & 0o022);
}

function installed(env, entry, target = targetFromNode(process.platform, process.arch)) {
  if (env.CLODE_LIFT === '0' || !/^(linux|netbsd)-(amd64|arm64)$/.test(target)) return {};
  const root = path.join(clodeDataDir(env), 'lift');
  const settings = {
    ...env,
    CLODE_LIFT_BACKGROUND: env.CLODE_LIFT_BACKGROUND ?? '1',
    CLODE_LIFT_WORK: env.CLODE_LIFT_WORK ?? path.join(root, 'work'),
    CLODE_LIFT_STAGE: env.CLODE_LIFT_STAGE ?? path.join(root, 'stage'),
    CLODE_LIFT_BUILD: env.CLODE_LIFT_BUILD ?? path.join(root, 'translator'),
  };
  let opts, receiver;
  try {
    opts = config(settings);
    opts.target = target;
    const tool = path.join(opts.build, 'lift-tool');
    const usesRoot = !env.CLODE_LIFT_BUILD || !env.CLODE_LIFT_STAGE || !env.CLODE_LIFT_WORK;
    if (usesRoot && !trusted(root, true)) return {};
    if (!trusted(opts.build, true) || !trusted(path.join(opts.build, 'translator.manifest'))) return {};
    receiver = !fs.lstatSync(tool, { throwIfNoEntry: false });
    if (receiver) {
      // A receiver can run a verified import but cannot create or finish one.
      settings.CLODE_LIFT_BACKGROUND = '0';
    } else {
      if (!trusted(tool)) return {};
      fs.accessSync(tool, fs.constants.X_OK);
    }
    if (fs.existsSync(opts.stage)) {
      if (!trusted(opts.stage, true)) return {};
    } else if (settings.CLODE_LIFT_BACKGROUND !== '1' ||
        !(env.CLODE_LIFT_MAPS || (target === 'linux-amd64' && env.CLODE_LIFT_LOCAL_BLINK))) return {};
  } catch {
    return {}; // Optional kit missing or unusable. Ordinary emulation still works.
  }

  function enqueue(v, options) {
    return schedule(v, options, (exe, argv, child) => {
      // The native shim waits for child handles even after unref. Only a
      // short-lived shell is our child. Keep all arguments out of shell syntax.
      const { nonce, dir } = JSON.parse(argv.at(-1));
      const workerEnv = { CLODE_LIFT_JOB: nonce };
      for (const key of ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'CLODE_LIFT_MAPS', 'CLODE_RELEASES_URL']) {
        if (settings[key]) workerEnv[key] = settings[key];
      }
      // If the supervisor fails before reaching its own finally, reclaim
      // only this request's marker. A retry may already own the same path.
      const run = `(
        "$@" || {
          if [ -f "$0" ] && [ "$(/bin/cat "$0")" = "$CLODE_LIFT_JOB" ]; then
            /bin/rm -f "$0"
          fi
        }
      ) </dev/null &`;
      return spawn('/bin/sh', ['-c', run, dir + '.pending', exe, ...entry,
        '--lift-supervise', argv.at(-1)], { ...child, env: workerEnv });
    });
  }
  return {
    chooseLift(versions) {
      // A user launch must stay on the newest installed guest after an update.
      const choice = launchChoice(versions.slice(0, 1), settings, opts, enqueue);
      return receiver && choice?.partial ? null : choice;
    },
  };
}

function childRequest(args, entry, nonce) {
  const request = JSON.parse(args[1]);
  if (!nonce || request.nonce !== nonce) throw new Error('invalid translation child');

  if (args[0] === '--lift-supervise') return supervise(args[1], undefined, [...entry, '--lift-worker']);
  return worker(args[1], undefined, undefined, process.env, (...inputs) =>
    require('./prepare.cjs').prepare(...inputs, undefined, {
      candidates: require('./candidates.cjs').candidates,
      record: require('./record.cjs').record,
      check: require('./check.cjs').compare,
    }));
}

module.exports = { installed, childRequest };
