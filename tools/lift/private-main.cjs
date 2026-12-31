'use strict';
// Private builder. Use local snapshots only when the workspace is explicit.
const { main, selfRunShape, formatError } = require('../../libexec/clode-main.cjs');
const { local, transferDigest } = require('./local.cjs');
const { spawn } = require('node:child_process');
const { config, finish } = require('./switch.cjs');
const { ensureMap, launchChoice, schedule, supervise, worker } = require('./background.cjs');
const { self, args, invokedAs } = selfRunShape(undefined, __filename);
// The shim waits for child handles even after unref. Give it a short-lived
// shell as its child. The supervisor inherits the detached session and log.
// Only the fixed command is shell syntax. All input stays in positional args.
const entry = typeof tjs === 'undefined' ? [__filename] : [];
function enqueue(v, opts) {
  return schedule(v, opts, (exe, argv, options) =>
    spawn('/bin/sh', ['-c', '"$@" </dev/null &', 'clode-lift',
      exe, ...entry, '--lift-supervise', argv.at(-1)], options));
}

// The installed worker has no checkout scripts. Keep the three stages
// internal to the worker, including the comparison after verification.
function produce(...args) {
  return require('./prepare.cjs').prepare(...args, undefined, {
    candidates: require('./candidates.cjs').candidates,
    record: require('./record.cjs').record,
    check: require('./check.cjs').compare,
  });
}

async function run() {
  if (process.env.CLODE_LIFT_WORK && args.length === 2 && process.env.CLODE_LIFT_BACKGROUND === '1') {
    if (args[0] === '--lift-supervise')
      return supervise(args[1], undefined, [...entry, '--lift-worker']);
    if (args[0] === '--lift-worker') return worker(args[1], undefined, undefined, process.env, produce);
  }
  const path = require('node:path');
  const liftBuild = process.env.CLODE_LIFT_BUILD || (entry.length === 0 && ['linux', 'darwin'].includes(process.platform)
    ? path.join(path.dirname(require('node:fs').realpathSync(process.execPath)), 'translator') : undefined);
  const settings = env => ({ ...env, CLODE_LIFT_BUILD: liftBuild });
  const report = digest => process.stderr.write('transfer-sha256=' + digest + '\n');
  return main(args, {
    liftInstalled: process.env.CLODE_LIFT_WORK && (flags => {
      const opts = config({ ...process.env, CLODE_LIFT_BUILD: flags['--build'] });
      if (opts.disabled) throw new Error('translation disabled');
      if (flags['--for']) opts.target = flags['--for'];
      const { selectVersion, baudeInputsDir } = require('../../libexec/clode-launch.cjs');
      const version = selectVersion(baudeInputsDir(process.env));
      if (!version) throw new Error('no installed baude input');
      const library = finish(version, opts).BLINK_LIFT;
      report(transferDigest(path.basename(path.dirname(library)), library));
      return library;
    }),
    liftBuild,
    self, invokedAs, kind: 'private-lift',
    launch: process.env.CLODE_LIFT_WORK ? {
      ensureLiftMap(version, digest, env) { return ensureMap(version, digest, settings(env)); },
      chooseLift(versions, env) { return launchChoice(versions, env, config(settings(env)), enqueue); },
    } : {},
    lift(flags) {
      return local(flags, undefined, false, report);
    },
  });
}

run().catch(error => {
  process.stderr.write('clode: ' + formatError(error) + '\n');
  process.exit(1);
});
