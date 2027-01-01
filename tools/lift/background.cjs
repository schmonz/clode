'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { describe, completed, prepareBatches, choose, config } = require('./switch.cjs');

const { guestHash, privateDir } = require('./local.cjs');
const { receive, sourceURL } = require('./deliver.cjs');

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
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (!opts.source && !opts.blink) return false;
    if (!opts.source && (!path.isAbsolute(opts.blink) || opts.target !== 'linux-amd64'))
      throw new Error('local maps require a Linux x64 Blink build at an absolute path');
    const digest = guestHash(v.path);
    const root = privateDir(path.resolve(opts.work));
    if (fs.existsSync(path.join(opts.stage, v.version + '-' + digest + '.map')) ||
        !fs.existsSync(path.join(opts.build, 'translator.manifest'))) return false;
    if (opts.source) sourceURL(opts.source);
    privateDir(path.resolve(opts.stage));
    info = { root, fetchDigest: digest };
  }
  if (!info.fetchDigest && completed(info)) return false;
  // The same request owns the slot before and after the map arrives.
  const id = createHash('sha256').update('job:' + v.version + ':' + opts.target).digest('hex');
  const dir = path.join(info.root, id);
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
    const { source, ...settings } = opts;
    const env = { ...process.env };
    if (info.fetchDigest && source) env.CLODE_LIFT_MAPS = source;
    else delete env.CLODE_LIFT_MAPS;
    const request = JSON.stringify({ v, opts: settings, dir, nonce, expected: info.dir, fetchDigest: info.fetchDigest });
    const child = start(process.execPath, [__filename, '--supervise', request], {
      env, detached: true, cwd: info.root, stdio: ['ignore', log, log],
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
  const { v, opts, dir, nonce, expected, fetchDigest } = JSON.parse(request);
  if (path.dirname(dir) !== path.resolve(opts.work) || !/^[a-f0-9]{64}$/.test(path.basename(dir)) ||
      typeof nonce !== 'string' || fs.readFileSync(marker(dir), 'utf8') !== nonce)
    throw new Error('invalid translation request');
  return { v, opts, dir, nonce, expected, fetchDigest };
}

function supervise(request, run = spawnSync, entry = [__filename]) {
  const { v, opts, dir, nonce } = unpack(request);
  try {
    const command = [process.execPath, ...entry, request];
    if (opts.scheduler) command.unshift(opts.scheduler, '--cpus', '2', '--minutes', '30',
      '--name', 'clode: translate ' + v.version, '--');
    const r = run(command[0], command.slice(1), { stdio: 'inherit' });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error('translation job stopped: ' + (r.signal || r.status));
  } finally {
    release(dir, nonce);
  }
}

async function worker(request, make, source = process.env.CLODE_LIFT_MAPS, env = process.env, produce) {
  const { v, opts, dir, nonce, expected, fetchDigest } = unpack(request);
  try {
    if (fetchDigest) {
      if (guestHash(v.path) !== fetchDigest) throw new Error('translation inputs changed');
      if (source) await receive(source, opts.stage, v.version, fetchDigest);
      else if (opts.blink) {
        await require('./stage.cjs').stage(opts.blink, opts.build, opts.stage, v.version,
          env, produce, { path: v.path, digest: fetchDigest });
      } else throw new Error('missing map source');
      if (guestHash(v.path) !== fetchDigest) throw new Error('translation inputs changed');
      return prepareBatches(v, opts, make);
    }
    let current;
    try { current = describe(v, opts); }
    catch (e) { throw new Error('translation inputs changed: ' + e.message); }
    if (current.dir !== expected) throw new Error('translation inputs changed');
    return prepareBatches(v, opts, make);
  } finally {
    release(dir, nonce);
  }
}

async function ensureMap(version, digest, env) {
  const opts = config(env);
  if (!/^\d+\.\d+\.\d+$/.test(version) || version.length > 24 || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('invalid map identity');
  const file = path.join(opts.stage, version + '-' + digest + '.map');
  if (fs.existsSync(file)) {
    const { read } = require('./record.cjs');
    require('./carry.cjs').parseMap(digest, read(file, 3 * 1024 * 1024).toString('utf8'));
    return file;
  }
  if (!env.CLODE_LIFT_MAPS) throw new Error('no tested map for ' + version);
  return receive(env.CLODE_LIFT_MAPS, opts.stage, version, digest);
}

function launchChoice(versions, env, opts = config(env), queue = schedule) {
  const trustStat = env.CLODE_LIFT_TRUST_STAT === '1' && env.CLODE_LIFT_VERIFY !== '1';
  const choice = choose(versions, opts, trustStat);
  // Only a verified translation has a private directory for Blink's cache.
  // An explicit empty path disables caching.
  if (trustStat && choice && env.BLINK_LIFT_ID_CACHE === undefined) {
    choice.env.BLINK_LIFT_ID_CACHE = path.join(path.dirname(choice.env.BLINK_LIFT), 'guest.id');
  }
  if (env.CLODE_LIFT_BACKGROUND === '1' && (choice?.partial || choice?.selected !== versions[0])) {
    try {
      if (env.CLODE_LIFT_SCHEDULER) {
        if (!path.isAbsolute(env.CLODE_LIFT_SCHEDULER)) throw new Error('expected an absolute scheduler path');
        opts.scheduler = env.CLODE_LIFT_SCHEDULER;
      }
      opts.source = env.CLODE_LIFT_MAPS;
      opts.blink = env.CLODE_LIFT_LOCAL_BLINK;
      queue(versions[0], opts);
    } catch (e) { opts.warn(e.message); }
  }
  return choice;
}

module.exports = { ensureMap, schedule, worker, supervise, launchChoice };
if (require.main === module) {
  if (process.argv[2] === '--supervise') supervise(process.argv[3]);
  else worker(process.argv[2]).catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
