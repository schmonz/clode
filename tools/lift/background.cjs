'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { describe, completed, finish, choose, config } = require('./switch.cjs');

function marker(dir) { return dir + '.pending'; }

function release(dir, nonce) {
  const file = marker(dir);
  try {
    if (fs.readFileSync(file, 'utf8') === nonce) fs.unlinkSync(file);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

function schedule(v, opts, start = spawn) {
  if (!v || opts.disabled) return false;
  v = { version: v.version, path: path.resolve(v.path) };
  let info;
  try { info = describe(v, opts); }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  if (completed(info)) return false;
  const { dir } = info;
  const nonce = randomUUID();
  const temp = dir + '.' + nonce;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, nonce); } finally { fs.closeSync(fd); }
    try { fs.linkSync(temp, marker(dir)); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      opts.warn?.('translation pending, see ' + dir + '.log');
      return false;
    }
  } finally {
    try { fs.unlinkSync(temp); } catch (e) { opts.warn?.(e.message); }
  }
  let log;
  try {
    log = fs.openSync(dir + '.log', fs.constants.O_WRONLY | fs.constants.O_APPEND |
      fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
    const request = JSON.stringify({ v, opts, dir, nonce });
    const child = start(process.execPath, [__filename, '--supervise', request], {
      detached: true, cwd: info.root, stdio: ['ignore', log, log],
    });
    child.once('error', e => {
      try { release(dir, nonce); } catch (err) { opts.warn?.(err.message); }
      opts.warn?.('translation worker failed: ' + e.message);
    });
    child.unref();
    return true;
  } catch (e) {
    release(dir, nonce);
    throw e;
  } finally {
    if (log !== undefined) fs.closeSync(log);
  }
}

function unpack(request) {
  const { v, opts, dir, nonce } = JSON.parse(request);
  if (path.dirname(dir) !== path.resolve(opts.work) || !/^[a-f0-9]{64}$/.test(path.basename(dir)) ||
      typeof nonce !== 'string' || fs.readFileSync(marker(dir), 'utf8') !== nonce)
    throw new Error('invalid translation request');
  return { v, opts, dir, nonce };
}

function supervise(request, run = spawnSync) {
  const { v, opts, dir, nonce } = unpack(request);
  try {
    const command = [process.execPath, __filename, request];
    if (opts.scheduler) command.unshift(opts.scheduler, '--cpus', '2', '--minutes', '30',
      '--name', 'clode: translate ' + v.version, '--');
    const r = run(command[0], command.slice(1), { stdio: 'inherit' });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error('translation job stopped: ' + (r.signal || r.status));
  } finally {
    release(dir, nonce);
  }
}

function worker(request, make) {
  const { v, opts, dir, nonce } = unpack(request);
  try {
    let current;
    try { current = describe(v, opts); }
    catch (e) { throw new Error('translation inputs changed: ' + e.message); }
    if (current.dir !== dir) throw new Error('translation inputs changed');
    return finish(v, opts, make);
  } finally {
    release(dir, nonce);
  }
}

function launchChoice(versions, env) {
  const opts = config(env);
  const choice = choose(versions, opts);
  if (env.CLODE_LIFT_BACKGROUND === '1' && choice?.selected !== versions[0]) {
    try {
      if (env.CLODE_LIFT_SCHEDULER) {
        if (!path.isAbsolute(env.CLODE_LIFT_SCHEDULER)) throw new Error('expected an absolute scheduler path');
        opts.scheduler = env.CLODE_LIFT_SCHEDULER;
      }
      schedule(versions[0], opts);
    } catch (e) { opts.warn(e.message); }
  }
  return choice;
}

module.exports = { schedule, worker, supervise, launchChoice };
if (require.main === module) {
  if (process.argv[2] === '--supervise') supervise(process.argv[3]);
  else worker(process.argv[2]);
}
