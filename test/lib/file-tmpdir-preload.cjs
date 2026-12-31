'use strict';
// Loaded as `node --require <this> --test ...` by test/run.mjs (both passes). In a test-file process under a run that
// made a per-run temp root (test/lib/run-tmp.cjs), points TMPDIR, TMP and TEMP at a dir of the file's own under that root,
// before the file asks os.tmpdir(); everything the file and its children make there goes when the runner removes the
// root. Does nothing anywhere else (the runner itself, a standalone `node --test`, a child that is not a test file).
const { shouldArm } = require('./file-watchdog.cjs');
const { ROOT_ENV, makeFileDir, redirect, shutDirsMessage } = require('./run-tmp.cjs');

if (process.env[ROOT_ENV] && shouldArm(process)) {
  const dir = makeFileDir(process.env[ROOT_ENV], process.argv[1]);
  redirect(process.env, dir);
  // At the file's exit: a directory it left with its own permissions taken away fails the file. Under test/run.mjs the
  // root's removal opens everything up first, so such a leftover was invisible here and leaked everywhere else.
  process.on('exit', () => {
    const m = shutDirsMessage(dir, process.argv[1]);
    if (m) { process.stderr.write(m); process.exitCode = 1; }
  });
}
