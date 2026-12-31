'use strict';
// Import only a private copy of a library made on your own trusted machine.
const { config, acceptTransfer } = require('./switch.cjs');
try {
  const [version, guest, source, digest] = process.argv.slice(2);
  if (process.argv.length !== 6 || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('usage: node accept.cjs VERSION GUEST LIBRARY TRUSTED_TRANSFER_SHA256');
  const result = acceptTransfer({ version, path: guest }, config(process.env), source, digest);
  console.log(result.BLINK_LIFT);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
