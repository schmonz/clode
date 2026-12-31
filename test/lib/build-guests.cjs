#!/usr/bin/env node
'use strict';
// build-guests.cjs <outdir> — builds every guest fixture of test/lib/baude-fixtures.cjs into <outdir>, one file per
// fixture, named as the fixture is. Run it on a Linux host with an x86-64 compiler (cc on x64, the cross compiler on
// arm64); a host without one (NetBSD) then runs the Blink and baude tests with BAUDE_GUESTS=<outdir>.
// The musl fixtures are linked against Blink's musl loader: BLINK_BUILT/musl/lib/ld-musl-x86_64.so.1 (a build-blink.sh
// OUTDIR), or --loader PATH.
const fs = require('node:fs');
const path = require('node:path');
const { compileGuest } = require('./baude-guest.cjs');
const { FIXTURES, LOADER_NAME, fixtureArgs } = require('./baude-fixtures.cjs');

function main(argv, env) {
  let loader = env.BLINK_BUILT ? path.join(env.BLINK_BUILT, 'musl', 'lib', LOADER_NAME) : null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--loader') loader = argv[++i]; else rest.push(argv[i]);
  }
  if (rest.length !== 1) {
    process.stderr.write('usage: node test/lib/build-guests.cjs [--loader PATH] <outdir>   '
      + '(loader defaults to $BLINK_BUILT/musl/lib/' + LOADER_NAME + ')\n');
    return 2;
  }
  const outdir = path.resolve(rest[0]);
  if (loader && !fs.existsSync(loader)) {
    process.stderr.write(`build-guests: no musl loader at ${loader}\n`);
    return 2;
  }
  fs.mkdirSync(outdir, { recursive: true });
  // Build here, from the compiler alone: BAUDE_GUESTS would make a missing compiler look like success.
  const env2 = { ...env }; delete env2.BAUDE_GUESTS;
  for (const name of Object.keys(FIXTURES)) {
    compileGuest(fixtureArgs(name, path.join(outdir, name), loader), { name, env: env2 });
    process.stdout.write(`${name}\n`);
  }
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2), process.env); } catch (e) {
    process.stderr.write(`build-guests: ${e.message}\n`); process.exitCode = 1;
  }
}
module.exports = { main };
