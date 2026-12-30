'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

function deliver(command, args, start = spawn) {
  return new Promise((resolve, reject) => {
    const job = start(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    job.once('error', reject);
    job.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error('delivery exited with ' + (signal || code)));
    });
  });
}

async function watch(scheduler, args, { signal, run = deliver, wait = sleep, warn = console.error }) {
  if (!path.isAbsolute(scheduler)) throw new Error('expected absolute scheduler path');
  if (args.length !== 5 || !['latest', 'stable'].includes(args[4]))
    throw new Error('usage: node watch.cjs BIG_JOB BLINK_BUILT BUILD STAGE MIRROR latest|stable');
  const command = ['--cpus', '2', '--minutes', '45', '--name', 'clode: private map ' + args[4],
    '--', process.execPath, require.resolve('./deliver.cjs'), ...args];
  while (!signal.aborted) {
    try { await run(scheduler, command); }
    catch (e) { warn(new Date().toISOString() + ' map job failed for ' + args[4] + ' (' + e.message + ')'); }
    if (signal.aborted) break;
    try { await wait(15 * 60 * 1000, undefined, { signal }); }
    catch (e) { if (!signal.aborted || e.name !== 'AbortError') throw e; }
  }
}

module.exports = { watch, deliver };
if (require.main === module) {
  const stop = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => stop.abort());
  watch(process.argv[2] || '', process.argv.slice(3), { signal: stop.signal })
    .catch(e => { console.error(e.message); process.exitCode = 1; });
}
