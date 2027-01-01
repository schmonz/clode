'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { payloadHash } = require('../../libexec/baude-blobulate.cjs');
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

const sha = text => createHash('sha256').update(text).digest('hex');

// Opt-in for trusted private storage where changes update file identity.
// A damaged or inaccessible record costs one full read. The digest check
// covers accidental corruption, not a writer with access to the workspace.
function launchDigest(root, files, calculate, stat = fs.lstatSync) {
  function stamp() {
    return files.map(file => {
      const st = stat(file, { bigint: true });
      const fields = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs];
      if (!st.isFile() || fields.some(x => typeof x !== 'bigint') || !st.ino || !st.ctimeNs)
        throw new Error('missing file identity');
      // A BigInt field may still have only whole-second resolution. Avoid
      // publishing a stamp in the same clock tick as the last change.
      if (st.ctimeNs % 1000000000n === 0n || st.ctimeNs >= BigInt(Date.now() - 2000) * 1000000n)
        throw new Error('coarse or recent file identity');
      return fields.join(':');
    }).join('/');
  }
  let key, before, record;
  try {
    privateDir(root);
    before = stamp();
    key = sha(JSON.stringify(files));
    record = path.join(root, '.digest-' + key);
  } catch { return calculate(...files); }
  const tag = digest => sha(key + ':' + before + ':' + digest);
  try {
    const st = fs.lstatSync(record);
    if (st.isFile() && st.uid === process.getuid() && !(st.mode & 0o077) && st.size === 129) {
      const text = fs.readFileSync(record, 'utf8');
      const digest = text.slice(0, 64);
      if (/^[a-f0-9]{64}$/.test(digest) && text === digest + ':' + tag(digest)) return digest;
    }
  } catch { /* missing or unreadable */ }
  const digest = calculate(...files);
  try {
    if (stamp() === before) {
      const tmp = record + '.' + randomUUID();
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try {
        try { fs.writeFileSync(fd, digest + ':' + tag(digest)); }
        finally { fs.closeSync(fd); }
        fs.renameSync(tmp, record);
      } catch { fs.unlinkSync(tmp); }
    }
  } catch { /* optional cache */ }
  return digest;
}

function describe(v, opts, hash) {
  if (!/^\d+\.\d+\.\d+$/.test(v.version) || checkLauncherFloor(v.version)) throw new Error('invalid version');
  const digest = guestHash(v.path, hash);
  const map = path.join(opts.stage, v.version + '-' + digest + '.map');
  const { prefix, expected, count } = identity(opts.target, digest, map, opts.build);
  const root = privateDir(path.resolve(opts.work));
  const dir = path.join(root, prefix);
  return { dir, expected, map, root, count };
}

function completed({ dir, expected }, hash = sha256Of) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
    throw new Error('invalid translation directory');
  const lib = path.join(dir, 'library.so');
  const file = fs.lstatSync(lib);
  if (!file.isFile() || file.size > 512 * 1024 * 1024 ||
      read(path.join(dir, 'receipt'), 400).toString() !== path.basename(dir) + ':' + expected + ':' + hash(lib))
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

function choose(versions, opts, trustStat = false) {
  if (opts.disabled) return null;
  const hash = trustStat ? file => launchDigest(opts.work, [file], sha256Of) : sha256Of;
  const extra = trustStat ? {
    payloadHash: (loader, guest) => launchDigest(opts.work, [loader, guest], payloadHash),
  } : {};
  let fallback = null;
  for (const selected of opts.latest ? versions.slice(0, 1) : versions) {
    try {
      const info = describe(selected, opts, hash);
      const env = completed(info, hash);
      if (env) return { selected, env, ...extra };
      if (selected === versions[0]) {
        const batch = completed(earlyInfo(info), hash);
        if (batch) fallback = { selected, env: batch, partial: true, ...extra };
      }
    } catch (e) {
      if (e.code !== 'ENOENT') opts.warn?.(e.message);
    }
  }
  return fallback;
}

module.exports = { launchDigest, acceptTransfer, prepareBatches, choose, finish, config, describe, completed };
