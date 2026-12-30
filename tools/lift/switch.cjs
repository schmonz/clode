'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { sha256Of } = require('../../libexec/clode-net.cjs');
const { checkLauncherFloor } = require('../../libexec/machine-code-policy.cjs');
const { targetFromNode } = require('../../scripts/canonical-name.cjs');
const { local, privateDir, identity, guestHash } = require('./local.cjs');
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
  const { prefix, expected } = identity(opts.target, digest, map, opts.build);
  const root = privateDir(path.resolve(opts.work));
  const dir = path.join(root, prefix);
  return { dir, expected, map, root };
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

function finish(v, opts, make = local) {
  if (opts.disabled) return null;
  const info = describe(v, opts);
  const found = completed(info);
  if (found) return found;
  const tmp = fs.mkdtempSync(path.join(info.root, '.prepare-'));
  try {
    const out = path.join(tmp, 'library.so');
    make({ '--guest': v.path, '--build': opts.build, '--map': info.map,
      '--work': info.root, '--for': opts.target, '--out': out });
    if (describe(v, opts).dir !== info.dir) throw new Error('translation inputs changed');
    fs.writeFileSync(path.join(tmp, 'receipt'), path.basename(info.dir) + ':' + info.expected + ':' + sha256Of(out), { mode: 0o600 });
    try { fs.renameSync(tmp, info.dir); }
    catch (e) { if (!['ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e; }
    return completed(info);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function choose(versions, opts) {
  if (opts.disabled) return null;
  for (const selected of opts.latest ? versions.slice(0, 1) : versions) {
    try {
      const env = completed(describe(selected, opts));
      if (env) return { selected, env };
    } catch (e) {
      if (e.code !== 'ENOENT') opts.warn?.(e.message);
    }
  }
  return null;
}

module.exports = { choose, finish, config, describe, completed };
