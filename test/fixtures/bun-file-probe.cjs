'use strict';
// The Bun.file probe test/shim/bun-file.test.cjs runs under node and under tjs + node-shim, and ran under native Bun
// 2.1.337 (preload oracle) to record its rows: native has a global Bun; elsewhere the bun-shim is that Bun.
// argv[2] (or BFD, under the preload oracle, with BFD_NATIVE set) is an empty scratch dir; every path in the output is written relative to it, as D.
const fs = require('fs');
const B = process.env.BFD_NATIVE ? Bun : require('../../libexec/bun-shim.cjs');
const D = process.env.BFD || process.argv[2];
// D as it appears inside JSON text: a win32 dir's backslashes are escaped there, so the raw D never matches.
const DJ = JSON.stringify(D).slice(1, -1);
const rel = (v) => JSON.parse(JSON.stringify(v).split(DJ).join('D'));
const out = [];
const log = (k, v) => out.push([k, rel(v)]);
const err = (e) => ({ code: e.code, errno: e.errno, syscall: e.syscall, msg: e.message });
(async () => {
  fs.writeFileSync(D + '/a.txt', 'hello world\n');
  log('slice', Buffer.from(await B.file(D + '/a.txt').slice(0, 5).arrayBuffer()).toString());
  log('sliceOpen', await B.file(D + '/a.txt').slice(6).text());
  log('sliceNeg', await B.file(D + '/a.txt').slice(-6, -1).text());
  log('slicePastEnd', await B.file(D + '/a.txt').slice(0, 4096).text());
  log('size', [B.file(D + '/a.txt').size, B.file(D + '/a.txt').slice(0, 5).size, B.file(D + '/nope').size]);
  log('exists', [await B.file(D + '/a.txt').exists(), await B.file(D + '/nope').exists()]);
  log('bytes', (await B.file(D + '/a.txt').bytes()).constructor.name);
  log('name', B.file(D + '/a.txt').name);
  try { await B.file(D + '/nope').slice(0, 5).arrayBuffer(); log('missing', 'ok'); } catch (e) { log('missing', { ...err(e), path: e.path }); }
  let st;
  try { st = B.file(D + '/nope').stream(); log('missingStream', 'no throw'); } catch (e) { log('missingStream', err(e)); }
  try { st.getReader(); log('missingGetReader', 'no throw'); } catch (e) { log('missingGetReader', err(e)); }
  const fd = fs.openSync(D + '/a.txt', 'r');
  const r = B.file(fd).stream().getReader(); let s = '';
  for (;;) { const x = await r.read(); if (x.done) break; s += Buffer.from(x.value).toString(); }
  let open; try { fs.fstatSync(fd); open = true; } catch (e) { open = e.code; }
  log('fdStream', [s, open, B.file(fd).name]);
  fs.closeSync(fd);
  if (process.platform !== 'win32') {
    fs.writeFileSync(D + '/err.txt', 'PREVIOUS CONTENT LONG\n');
    await B.spawn(['/bin/sh', '-c', 'echo E >&2'], { stdio: ['ignore', 'ignore', B.file(D + '/err.txt')] }).exited;
    log('spawnTarget', fs.readFileSync(D + '/err.txt', 'utf8'));
    await B.spawn(['/bin/sh', '-c', 'echo F >&2'], { stdio: ['ignore', 'ignore', B.file(D + '/new.txt')] }).exited;
    log('spawnTargetNew', [fs.readFileSync(D + '/new.txt', 'utf8'), (fs.statSync(D + '/new.txt').mode & 0o777) === (0o666 & ~process.umask())]);
    try { B.spawn(['/bin/sh', '-c', 'true'], { stdio: ['ignore', 'ignore', B.file(D + '/nodir/x.txt')] }); log('spawnTargetNoDir', 'ok'); } catch (e) { log('spawnTargetNoDir', err(e)); }
    const y = B.spawnSync(['/bin/sh', '-c', 'echo G'], { stdio: ['ignore', B.file(D + '/sync.txt'), 'ignore'] });
    log('spawnSyncTarget', [y.exitCode, fs.readFileSync(D + '/sync.txt', 'utf8')]);
  }
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
})().catch((e) => { process.stdout.write('PROBE FAILED ' + (e && e.stack || e) + '\n'); process.exit(1); });
