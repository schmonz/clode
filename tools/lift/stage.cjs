'use strict';
// One private run of the channel watcher. No publishing or installation.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { checksumFor, releasesUrl, resolveVersion } = require('../../libexec/clode-update.cjs');
const { downloadFile, sha256Of } = require('../../libexec/clode-net.cjs');
const { parseMap } = require('./carry.cjs');
const { prepare } = require('./prepare.cjs');

async function stage(blink, build, root, channel = 'latest', env = process.env, produce = prepare, installed) {
  const numeric = /^\d+\.\d+\.\d+$/;
  if (!['latest', 'stable'].includes(channel) && !numeric.test(channel))
    throw new Error('invalid version or channel');
  const base = releasesUrl(env);
  const version = await resolveVersion(channel, base);
  if (!numeric.test(version) || version.length > 24) throw new Error('invalid release version');
  const url = base + '/' + version;
  const platform = 'linux-x64-musl';
  const digest = checksumFor(await downloadFile(url + '/manifest.json'), platform);
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))
    throw new Error('invalid release checksum');

  root = path.resolve(root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(root);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
    throw new Error('use a private staging directory');
  if (installed && installed.digest !== digest) throw new Error('release checksum mismatch');
  const dest = path.join(root, version + '-' + digest + '.map');
  function present() {
    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile() || stat.size > 3 * 1024 * 1024) throw new Error('invalid map file');
    parseMap(digest, fs.readFileSync(dest, 'utf8'));
    return true;
  }
  if (present()) return dest;
  const scratch = fs.mkdtempSync(path.resolve(os.tmpdir(), 'lift-stage-'));
  try {
    const guest = path.join(scratch, 'guest');
    if (installed) fs.copyFileSync(installed.path, guest, fs.constants.COPYFILE_EXCL);
    else await downloadFile(url + '/' + platform + '/claude', guest);
    if (sha256Of(guest) !== digest) throw new Error('guest checksum mismatch');
    const text = await produce(blink, build, guest, digest, version);
    parseMap(digest, text);
    if (installed && sha256Of(installed.path) !== digest) throw new Error('guest checksum changed');
    const tmp = path.join(root, '.' + randomUUID());
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.linkSync(tmp, dest);
      } catch (err) {
        if (err.code !== 'EEXIST' || !present()) throw err;
      }
    } finally {
      fs.unlinkSync(tmp);
    }
    return dest;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

module.exports = { stage };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 3 || args.length > 4) {
    console.error('usage: node stage.cjs BLINK_BUILT BUILD PRIVATE_DIR [latest|stable|VERSION]');
    process.exitCode = 1;
  } else stage(...args).then(file => console.log(file)).catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
