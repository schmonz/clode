'use strict';
// Private builder. Use local snapshots only when the workspace is explicit.
const { main, selfRunShape, formatError } = require('../../libexec/clode-main.cjs');
const { local } = require('./local.cjs');
const { spawn } = require('node:child_process');
const { config } = require('./switch.cjs');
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
  const liftBuild = process.env.CLODE_LIFT_BUILD || (entry.length === 0 && process.platform === 'linux'
    ? path.join(path.dirname(process.execPath), 'translator') : undefined);
  const settings = env => ({ ...env, CLODE_LIFT_BUILD: liftBuild });
  return main(args, {
    liftBuild,
    self, invokedAs, kind: 'private-lift',
    launch: process.env.CLODE_LIFT_WORK ? {
      ensureLiftMap(version, digest, env) { return ensureMap(version, digest, settings(env)); },
      chooseLift(versions, env) { return launchChoice(versions, env, config(settings(env)), enqueue); },
    } : {},
    lift(flags) {
      return local(flags, undefined, false, digest => process.stderr.write('transfer-sha256=' + digest + '\n'));
    },
  });
}

run().catch(error => {
  process.stderr.write('clode: ' + formatError(error) + '\n');
  process.exit(1);
});
