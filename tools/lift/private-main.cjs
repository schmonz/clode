'use strict';
// Explicit private export experiment. No launch hooks or automatic updates.
const { main, selfRunShape, formatError } = require('../../libexec/clode-main.cjs');
const { local } = require('./local.cjs');
const { self, args, invokedAs } = selfRunShape(undefined, __filename);
main(args, {
  self, invokedAs, kind: 'private-lift',
  lift(flags) {
    return local(flags, undefined, false, digest => process.stderr.write('transfer-sha256=' + digest + '\n'));
  },
}).catch(error => {
  process.stderr.write('clode: ' + formatError(error) + '\n');
  process.exit(1);
});
