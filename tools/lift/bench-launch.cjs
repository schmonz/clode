'use strict';
// Time the checkout launcher with a complete trusted local translation.
// Every process starts in the same new logged-out home.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { baudePin } = require('../../libexec/machine-code-policy.cjs');
const { clodeDataDir } = require('../../libexec/clode-paths.cjs');
const { baudeInputsDir } = require('../../libexec/clode-launch.cjs');
const { config, choose } = require('./switch.cjs');
const { checkLaunch } = require('./check.cjs');
const { read } = require('./record.cjs');

function main() {
  const [blink, guest, count] = process.argv.slice(2);
  if (process.argv.length !== 5 || !/^[1-9][0-9]{0,2}$/.test(count))
    throw new Error('usage: node bench-launch.cjs BLINK_BUILT GUEST RUNS');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-launch-'));
  try {
    const version = baudePin();
    if (!version) throw new Error('missing baude pin');
    const log = path.join(root, 'blink.log');
    const env = {
      PATH: process.env.PATH, HOME: root, TMPDIR: root, XDG_CACHE_HOME: root,
      CLODE_STATE_ROOT: root, CLODE_FORCE_ROUTE: 'baude',
      DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      BLINK_LOG_FILENAME: log, BLINK_LIFT_TRACE: 'first',
    };
    for (const name of ['WORK', 'STAGE', 'BUILD', 'TRUST_STAT', 'VERIFY']) {
      const key = 'CLODE_LIFT_' + name;
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    const opts = config(env);
    const dir = baudeInputsDir(env);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, version);
    fs.copyFileSync(guest, file);
    fs.chmodSync(file, 0o700);
    fs.symlinkSync(path.resolve(blink), path.join(clodeDataDir(env), 'blink'));
    const entry = path.join(root, 'claude');
    fs.symlinkSync(path.resolve(__dirname, '../../scripts/stage0.mjs'), entry);
    const choice = choose([{ version, path: file }], opts);
    if (!choice || choice.partial) throw new Error('complete matching translation required');
    const times = [];
    for (let i = 0; i <= Number(count); i++) {
      fs.rmSync(log, { force: true });
      const start = performance.now();
      const r = spawnSync(process.execPath, [entry, '-p', 'hello'], {
        cwd: root, env, encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL',
      });
      const ms = Math.round(performance.now() - start);
      if (r.error || r.signal || r.status !== 1 || !/Not logged in/.test(r.stdout + r.stderr))
        throw new Error('unexpected prompt result on run ' + i);
      const cache = checkLaunch(read(log, 16 * 1024 * 1024).toString(), choice.env.BLINK_LIFT, 'run ' + i);
      console.log(i ? 'run' : 'prime', i, 'wall_ms=' + ms, 'id_cache=' + cache);
      if (i) times.push(ms);
    }
    times.sort((a, b) => a - b);
    console.log('median_ms=' + (times[(times.length - 1) >> 1] + times[times.length >> 1]) / 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main();
