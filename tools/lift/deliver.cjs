'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { stage } = require('./stage.cjs');
const { privateDir } = require('./local.cjs');
const { read } = require('./record.cjs');
const { parseMap } = require('./carry.cjs');
const limit = 3 * 1024 * 1024;
const checksum = data => createHash('sha256').update(data).digest('hex') + '\n';

function put(dir, name, data) {
  const tmp = path.join(dir, '.' + randomUUID());
  const dest = path.join(dir, name);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    try { fs.linkSync(tmp, dest); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!read(dest, limit).equals(data)) throw new Error('map mirror conflict');
    }
    return dest;
  } finally { fs.unlinkSync(tmp); }
}

// Only consume trusted stage output. The checksum is the last file exposed.
function mirror(src, root) {
  const name = path.basename(src);
  const match = /^(\d+\.\d+\.\d+)-([a-f0-9]{64})\.map$/.exec(name);
  if (!match || match[1].length > 24) throw new Error('invalid map identity');
  const data = read(src, limit);
  parseMap(match[2], data.toString('utf8'));
  const dir = privateDir(path.resolve(root));
  const file = put(dir, name, data);
  put(dir, name + '.sha256', Buffer.from(checksum(data)));
  return file;
}

async function bytes(url, max, get) {
  if (url.protocol === 'file:') return read(fileURLToPath(url), max);
  const response = await get(url.href, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok || !response.body) throw new Error('map download failed: ' + response.status);
  const reader = response.body.getReader();
  const buf = Buffer.alloc(max);
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return buf.subarray(0, n);
      if (value.length > max - n) throw new Error('map response too large');
      buf.set(value, n);
      n += value.length;
    }
  } finally { await reader.cancel(); }
}

function sourceURL(base) {
  const url = new URL(base);
  if (!['https:', 'file:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('expected a trusted HTTPS or file mirror');
  return url;
}

async function receive(base, root, version, digest, get = fetch) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || version.length > 24 || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('invalid map identity');
  const url = sourceURL(base);
  const name = version + '-' + digest + '.map';
  url.pathname = url.pathname.replace(/\/?$/, '/') + name;
  const expected = await bytes(new URL(url.href + '.sha256'), 65, get);
  if (!/^[a-f0-9]{64}\n$/.test(expected.toString())) throw new Error('invalid map checksum');
  const data = await bytes(url, limit, get);
  if (checksum(data) !== expected.toString()) throw new Error('map checksum mismatch');
  parseMap(digest, data.toString('utf8'));
  return put(privateDir(path.resolve(root)), name, data);
}

module.exports = { receive, mirror, sourceURL };
if (require.main === module) {
  const [blink, build, root, dest, channel] = process.argv.slice(2);
  if (!dest || process.argv.length > 7) {
    console.error('usage: node deliver.cjs BLINK_BUILT BUILD STAGE MIRROR [CHANNEL]');
    process.exitCode = 1;
  } else stage(blink, build, root, channel).then(file => console.log(mirror(file, dest)))
    .catch(e => { console.error(e.message); process.exitCode = 1; });
}
