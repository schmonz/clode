'use strict';
// Trusted, immutable local inputs and a dedicated per-user workspace.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { targetFromNode } = require('../../scripts/canonical-name.cjs');
const { sha256Of } = require('../../libexec/clode-net.cjs');
const { countMap } = require('./carry.cjs');
const { read } = require('./record.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');

function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
    throw new Error('use a private work directory');
  return dir;
}

function guestHash(guest, hash = sha256Of) {
  const stat = fs.lstatSync(guest);
  if (!stat.isFile() || stat.size > 2 ** 30) throw new Error('invalid guest size or type');
  return hash(guest);
}

function identity(name, digest, map, build) {
  if (!/^(linux|netbsd)-(amd64|arm64)$/.test(name)) throw new Error('unsupported lift target ' + name);
  const target = name.replace(/-amd64$/, '-x64');
  const data = read(map, 3 * 1024 * 1024);
  const count = countMap(digest, data.toString('utf8'));
  const manifest = read(path.join(build, 'translator.manifest'), 65536);
  const prefix = sha(digest + sha(data) + sha(manifest) + target);
  const tlb = manifest.toString('utf8').split('\n').includes('memory tlb');
  return { prefix, target, count, tlb, expected: [digest, sha(data), sha(manifest)].join(':') };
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
  const { prefix, target, tlb, expected } = identity(name, guestHash(guest), map, build);
  privateDir(work);
  const objects = privateDir(path.join(work, 'objects'));
  function invoke(action, args, capture = false) {
    const options = capture ? { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
      : { stdio: 'inherit' };
    const r = run(path.join(build, 'lift-tool'), [guest, map, target, ...args], options);
    if (capture && r.stderr) process.stderr.write(r.stderr);
    if (r.error || r.signal || r.status !== 0) throw new Error(action + ' failed');
    return r.stderr || '';
  }
  // Only the initial 64-function snapshot needs the serial batch writer.
  // The full TLB build resumes from its object cache and links once.
  function snapshot() {
    const ready = privateDir(path.join(work, early ? 'first' : 'ready'));
    const args = [ready, '--cache', objects, '--batch', '64'];
    if (early) args.push('--max-functions', '64');
    invoke('translation', args);
    const pattern = new RegExp('^' + prefix + '-[0-9]{5}\\.so$');
    const latest = fs.readdirSync(ready).filter(f => pattern.test(f)).sort().pop();
    if (!latest) throw new Error('no matching snapshot');
    const library = path.join(ready, latest);
    if (!fs.lstatSync(library).isFile()) throw new Error('invalid snapshot');
    return { library, count: String(Number(latest.slice(-8, -3))) };
  }
  const tmp = path.join(path.dirname(out), '.lift-' + randomUUID());
  const parallel = tlb && !early;
  let verify;
  if (!parallel) {
    const { library, count } = snapshot();
    fs.copyFileSync(library, tmp, fs.constants.COPYFILE_EXCL);
    verify = early ? [tmp, '--verify-prefix', count] : [tmp, '--verify'];
  }
  try {
    if (parallel) {
      // Unlike a snapshot name, a direct output path carries no build ID.
      // A stale binary would also verify its own stale output successfully.
      const log = invoke('translation', [tmp, '--cache', objects, '--memory', 'tlb', '--jobs', '2'], true);
      const [guestId, , buildId] = expected.split(':');
      const reports = log.split('\n').filter(line => line.startsWith('target='));
      if (reports.length !== 1 || !reports[0].startsWith(
        'target=' + target + ' guest=' + guestId + ' translator=' + buildId + ' workers='))
        throw new Error('unexpected translator identity');
      verify = [tmp, '--verify', '--memory', 'tlb'];
    }
    fs.chmodSync(tmp, 0o600);
    invoke('verification', verify);
    const digest = report && !early && transferDigest(prefix, tmp);
    fs.linkSync(tmp, out);
    if (digest) report(digest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return out;
}
module.exports = { local, guestHash, identity, privateDir, transferDigest };
