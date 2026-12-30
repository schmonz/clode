'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { sha256Of } = require('../../libexec/clode-net.cjs');
const { checkLauncherFloor } = require('../../libexec/machine-code-policy.cjs');
const { targetFromNode } = require('../../scripts/canonical-name.cjs');
const { local, privateDir, identity, guestHash, transferDigest } = require('./local.cjs');
const { read } = require('./record.cjs');

function config(env) {
  const dirs = [env.CLODE_LIFT_WORK, env.CLODE_LIFT_STAGE, env.CLODE_LIFT_BUILD];
  if (!dirs.every(d => d && path.isAbsolute(d))) throw new Error('expected absolute work, stage and build directories');
  const [work, stage, build] = dirs.map(d => path.resolve(d));
  return { work, stage, build, target: targetFromNode(process.platform, process.arch),
    warn: message => console.error('clode: ' + message), disabled: env.CLODE_LIFT === '0' };
}

function describe(v, opts) {
  if (!/^\d+\.\d+\.\d+$/.test(v.version) || checkLauncherFloor(v.version)) throw new Error('invalid version');
  const digest = guestHash(v.path);
  const map = path.join(opts.stage, v.version + '-' + digest + '.map');
  const { prefix, expected, count } = identity(opts.target, digest, map, opts.build);
  const root = privateDir(path.resolve(opts.work));
  const dir = path.join(root, prefix);
  return { dir, expected, map, root, count };
}

function completed({ dir, expected }) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
    throw new Error('invalid translation directory');
  const lib = path.join(dir, 'library.so');
  const file = fs.lstatSync(lib);
  if (!file.isFile() || file.size > 512 * 1024 * 1024 ||
      read(path.join(dir, 'receipt'), 400).toString() !== path.basename(dir) + ':' + expected + ':' + sha256Of(lib))
    throw new Error('invalid translation receipt, move aside ' + dir + ' to rebuild');
  return { BLINK_LIFT: lib, BLINK_LIFT_EXPECTED: expected };
}

function earlyInfo(info) {
  return { ...info, dir: info.dir + '.early' };
}

function finish(v, opts, make = local, early = false, inputDir) {
  if (opts.disabled) return null;
  const input = describe(v, opts);
  if (inputDir && input.dir !== inputDir) throw new Error('transfer inputs changed');
  const info = early ? earlyInfo(input) : input;
  const found = completed(info);
  if (found) return found;
  const tmp = fs.mkdtempSync(path.join(info.root, '.prepare-'));
  try {
    const out = path.join(tmp, 'library.so');
    make({ '--guest': v.path, '--build': opts.build, '--map': info.map,
      '--work': info.root, '--for': opts.target, '--out': out }, undefined, early);
    if (describe(v, opts).dir !== input.dir) throw new Error('translation inputs changed');
    fs.writeFileSync(path.join(tmp, 'receipt'), path.basename(info.dir) + ':' + info.expected + ':' + sha256Of(out), { mode: 0o600 });
    try { fs.renameSync(tmp, info.dir); }
    catch (e) { if (!['ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e; }
    return completed(info);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The digest must come independently from the user's own trusted export.
// A digest supplied alongside an unknown library cannot establish trust.
function acceptTransfer(v, opts, source, digest) {
  if (opts.disabled) throw new Error('translation disabled');
  const { dir } = describe(v, opts);
  const prefix = path.basename(dir);
  function check(file) {
    if (transferDigest(prefix, file) !== digest) throw new Error('transfer digest mismatch');
  }
  check(source);
  const result = finish(v, opts, flags => {
    const out = flags['--out'];
    fs.copyFileSync(source, out, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(out, 0o600);
    check(out);
  }, false, dir);
  check(result.BLINK_LIFT);
  return result;
}

function prepareBatches(v, opts, make) {
  if (opts.disabled) return null;
  const info = describe(v, opts);
  if (info.count > 64 && !completed(info)) finish(v, opts, make, true);
  return finish(v, opts, make);
}

function choose(versions, opts) {
  if (opts.disabled) return null;
  let fallback = null;
  for (const selected of opts.latest ? versions.slice(0, 1) : versions) {
    try {
      const info = describe(selected, opts);
      const env = completed(info);
      if (env) return { selected, env };
      if (selected === versions[0]) {
        const batch = completed(earlyInfo(info));
        if (batch) fallback = { selected, env: batch, partial: true };
      }
    } catch (e) {
      if (e.code !== 'ENOENT') opts.warn?.(e.message);
    }
  }
  return fallback;
}

module.exports = { acceptTransfer, prepareBatches, choose, finish, config, describe, completed };
