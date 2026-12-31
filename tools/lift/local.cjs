'use strict';
// Trusted, immutable local inputs and a dedicated per-user workspace.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { targetFromNode } = require('../../scripts/canonical-name.cjs');
const { sha256Of } = require('../../libexec/clode-net.cjs');
const { parseMap } = require('./carry.cjs');
const { read } = require('./record.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');

function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
    throw new Error('use a private work directory');
  return dir;
}

function guestHash(guest) {
  const stat = fs.lstatSync(guest);
  if (!stat.isFile() || stat.size > 2 ** 30) throw new Error('invalid guest size or type');
  return sha256Of(guest);
}

function identity(name, digest, map, build) {
  if (!/^(linux|netbsd)-(amd64|arm64)$/.test(name)) throw new Error('unsupported lift target ' + name);
  const target = name.replace(/-amd64$/, '-x64');
  const data = read(map, 3 * 1024 * 1024);
  const count = parseMap(digest, data.toString('utf8')).rows.size;
  const manifest = read(path.join(build, 'translator.manifest'), 65536);
  const prefix = sha(digest + sha(data) + sha(manifest) + target);
  return { prefix, target, count, expected: [digest, sha(data), sha(manifest)].join(':') };
}

function transferDigest(prefix, library) {
  const stat = fs.lstatSync(library);
  if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw new Error('invalid transfer file');
  return sha('clode-lift-transfer-v1:' + prefix + ':' + sha256Of(library));
}

function local(flags, run = spawnSync, early = false, report) {
  const name = flags['--for'] || targetFromNode(process.platform, process.arch);
  const [guest, map, build, work, out] = ['guest', 'map', 'build', 'work', 'out']
    .map(k => path.resolve(flags['--' + k]));
  if (fs.lstatSync(out, { throwIfNoEntry: false })) throw new Error('output exists');
  const { prefix, target } = identity(name, guestHash(guest), map, build);
  privateDir(work);
  const objects = privateDir(path.join(work, 'objects'));
  const ready = privateDir(path.join(work, early ? 'first' : 'ready'));
  function invoke(action, args) {
    const r = run(path.join(build, 'lift-tool'), [guest, map, target, ...args], { stdio: 'inherit' });
    if (r.error || r.signal || r.status !== 0) throw new Error(action + ' failed');
  }
  const args = [ready, '--cache', objects, '--batch', '64'];
  if (early) args.push('--max-functions', '64');
  invoke('translation', args);
  const pattern = new RegExp('^' + prefix + '-[0-9]{5}\\.so$');
  const latest = fs.readdirSync(ready).filter(f => pattern.test(f)).sort().pop();
  if (!latest) throw new Error('no matching snapshot');
  const library = path.join(ready, latest);
  if (!fs.lstatSync(library).isFile()) throw new Error('invalid snapshot');
  // Verify the exact copy to be exported, independent of later snapshots.
  const tmp = path.join(path.dirname(out), '.lift-' + randomUUID());
  fs.copyFileSync(library, tmp, fs.constants.COPYFILE_EXCL);
  try {
    fs.chmodSync(tmp, 0o600);
    const count = String(Number(latest.slice(-8, -3)));
    invoke('verification', early ? [tmp, '--verify-prefix', count] : [tmp, '--verify']);
    const digest = report && !early && transferDigest(prefix, tmp);
    fs.linkSync(tmp, out);
    if (digest) report(digest);
  } finally {
    fs.unlinkSync(tmp);
  }
  return out;
}
module.exports = { local, guestHash, identity, privateDir, transferDigest };
