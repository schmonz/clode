'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verifiedImage, makeMap } = require('./map.cjs');
const { blobulateBaude } = require('../../libexec/baude-blobulate.cjs');
const MiB = 1024 * 1024;

function read(name, limit) {
  const s = fs.lstatSync(name);
  if (!s.isFile() || s.size > limit) throw new Error('invalid input size or type');
  return fs.readFileSync(name);
}

async function withBaude(build, file, digest, version, use) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || version.length > 24)
    throw new Error('invalid release version');
  const guest = read(file, 1024 * MiB);
  verifiedImage(guest, digest);
  const root = fs.mkdtempSync(path.resolve(os.tmpdir(), 'lift-record-'));
  try {
    const claude = path.join(root, 'guest');
    const out = path.join(root, 'baude');
    fs.writeFileSync(claude, guest, { mode: 0o600 });
    await blobulateBaude({ blink: path.join(build, 'blink'),
      loader: path.join(build, 'musl/lib/ld-musl-x86_64.so.1'), claude, version, out });
    fs.unlinkSync(claude);

    return await use(root, out, guest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function workload(run, out, version, name, cwd, options) {
  const first = name === 'version';
  const r = run(out, first ? ['--version'] : ['-p', 'hello'], {
    cwd, timeout: 180000, killSignal: 'SIGKILL', encoding: 'utf8',
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: cwd, TMPDIR: cwd,
      XDG_CACHE_HOME: cwd, BAUDE_MEMORY: 'table', ...options,
      BLINK_LOG_FILENAME: path.join(cwd, 'blink.log'),
      DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
  });
  if (r.error || r.signal || (first ?
    r.status !== 0 || r.stdout.trim() !== version + ' (Claude Code)' :
    r.status !== 1 || !/Not logged in/.test(r.stdout + r.stderr)))
    throw new Error(name + ' workload failed');
  return r;
}

async function record(build, file, digest, version, list, run = spawnSync) {
  const candidates = read(list, 32 * MiB).toString('utf8');
  return withBaude(build, file, digest, version, (root, out, guest) => {
    function* recordings() {
      for (const name of ['version', 'prompt']) {
        const cwd = path.join(root, name);
        fs.mkdirSync(cwd, { mode: 0o700 });
        const prefix = path.join(root, name + '-seen');
        const r = workload(run, out, version, name, cwd, { BLINK_LIFT_SEEN: prefix });
        const files = fs.readdirSync(root).filter(f => f.startsWith(name + '-seen.'));
        const parent = name + '-seen.' + r.pid;
        if (!files.includes(parent)) throw new Error('missing ' + name + ' recording');
        for (const f of files) {
          if (!/^\d+$/.test(f.slice(name.length + 6))) throw new Error('invalid recording name');
          const data = read(path.join(root, f), 512 * MiB + 56);
          if (f === parent && !data.subarray(56).some(Boolean))
            throw new Error('empty ' + name + ' recording');
          yield data;
        }
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    }
    return makeMap(guest, digest, candidates, recordings());
  });
}

module.exports = { record, read, withBaude, workload };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 5) {
    console.error('usage: node record.cjs BLINK_BUILT GUEST SHA256 VERSION CANDIDATES');
    process.exitCode = 1;
  } else record(...args).then(result => process.stdout.write(result)).catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
