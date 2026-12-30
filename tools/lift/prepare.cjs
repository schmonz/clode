'use strict';
// Local validation only. The sole output on stdout is a numeric map.
// Keep the source guest and both build directories private and immutable.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { parseMap } = require('./carry.cjs');

function prepare(blink, build, guest, digest, version, run = spawnSync) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    if (run === spawnSync) throw new Error('startup validation requires Linux x64');
  }
  if (!/^\d+\.\d+\.\d+$/.test(version) || version.length > 24) throw new Error('invalid version');
  const tool = path.resolve(build, 'lift-tool');
  const root = fs.mkdtempSync(path.resolve(os.tmpdir(), 'lift-prepare-'));
  function invoke(name, command, args) {
    const r = run(command, args, {
      cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, TMPDIR: root },
    });
    if (r.status !== 0 || r.signal || r.error) throw new Error(name + ' failed');
    return r.stdout;
  }
  function script(name, args) {
    return invoke(name, process.execPath, [path.join(__dirname, name + '.cjs'), ...args]);
  }
  try {
    const file = path.resolve(guest);
    const ranges = path.join(root, 'candidates');
    fs.writeFileSync(ranges, script('candidates', [file, digest, path.resolve(build, 'lift-runtime')]));
    const inputs = [path.resolve(blink), file, digest, version];
    const text = script('record', [...inputs, ranges]).toString('utf8');
    parseMap(digest, text);
    const map = path.join(root, 'startup.map');
    fs.writeFileSync(map, text);
    const library = path.join(root, 'library.so');
    const args = [file, map, 'linux-x64', library];
    invoke('translation', tool, args);
    invoke('verification', tool, [...args, '--verify']);
    script('check', [...inputs, map, path.resolve(build, 'translator.manifest'), library]);
    return text;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = { prepare };
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 5) throw new Error('usage: node prepare.cjs BLINK_BUILT BUILD GUEST SHA256 VERSION');
    process.stdout.write(prepare(...args));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
