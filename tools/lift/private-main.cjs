'use strict';
// Private builder. Use local snapshots only when the workspace is explicit.
const { main, selfRunShape, formatError } = require('../../libexec/clode-main.cjs');
const { local } = require('./local.cjs');
const { choose, config } = require('./switch.cjs');
const { ensureMap } = require('./background.cjs');
const { self, args, invokedAs } = selfRunShape(undefined, __filename);
main(args, {
  self, invokedAs, kind: 'private-lift',
  launch: process.env.CLODE_LIFT_WORK ? {
    ensureLiftMap: ensureMap,
    chooseLift(versions, env) { return choose(versions, config(env)); },
  } : {},
  lift(flags) {
    return local(flags, undefined, false, digest => process.stderr.write('transfer-sha256=' + digest + '\n'));
  },
}).catch(error => {
  process.stderr.write('clode: ' + formatError(error) + '\n');
  process.exit(1);
});
