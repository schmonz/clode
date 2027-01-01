'use strict';
// Linux x64 runs upstream natively, so force only the baude route. The ordinary
// builder must discover the local kit, schedule a worker and select its output.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { fixtureArgs, LOADER_NAME } = require('../../test/lib/baude-fixtures.cjs');
const { clodeDataDir } = require('../../libexec/clode-paths.cjs');
const { sha256Of } = require('../../libexec/clode-net.cjs');
const { describe, completed } = require('../../tools/lift/switch.cjs');

const [clode, tlb, blink] = process.argv.slice(2).map(arg => path.resolve(arg));
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'installed-tlb-'));
const log = path.join(home, 'blink.log');
const env = { HOME: home, TMPDIR: home, PATH: process.env.PATH, CLODE_FORCE_ROUTE: 'baude',
  BLINK_LIFT_TRACE: '1', BLINK_LOG_FILENAME: log };
const data = clodeDataDir(env);
const kit = path.join(data, 'lift');
const build = path.join(kit, 'translator');
const stage = path.join(kit, 'stage');
const work = path.join(kit, 'work');
const version = '2.1.353';
const guest = path.join(data, 'baude-inputs', version);

async function check() {
  for (const dir of [build, stage, path.dirname(guest)]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of ['lift-tool', 'translator.manifest'])
    fs.copyFileSync(path.join(tlb, file), path.join(build, file));
  assert.match(fs.readFileSync(path.join(build, 'translator.manifest'), 'utf8'), /^memory tlb$/m);

  // A second range lets the cross-target check distinguish partial and full libraries.
  const marker = path.join(home, 'marker.S');
  fs.writeFileSync(marker, `.section .bun_aot,"a"
.byte 0
.text
.globl L_cold, L_cold_end
L_cold:
  mov (%rdi), %rax
L_cold_end:
  ret
.section .note.GNU-stack,"",@progbits
`);
  const loader = path.join(blink, 'musl/lib', LOADER_NAME);
  execFileSync('cc', ['-DLIFT_MEMORY_INPUT', marker, ...fixtureArgs('liftpartial-musl', guest, loader)]);
  const nm = execFileSync('nm', [guest], { encoding: 'utf8' }).split('\n');
  const addr = label => parseInt(nm.find(row => row.endsWith(' ' + label)), 16);
  const start = addr('L_partial'), end = addr('L_partial_second');
  const digest = sha256Of(guest);
  const map = path.join(stage, version + '-' + digest + '.map');
  const rows = [[addr('L_cold'), addr('L_cold_end'), 1], [start, end, 3]].sort((a, b) => a[0] - b[0]);
  fs.writeFileSync(map, digest + '\nfunctions-v1\n' + rows.map(row => row.join(' ')).join('\n') + '\n');
  execFileSync('sh', [path.resolve(__dirname, '../../tools/lift/test-tlb-builder.sh'),
    path.join(build, 'lift-tool'), guest, map], { stdio: 'inherit', timeout: 120000 });

  const options = { cwd: home, env, encoding: 'utf8', timeout: 30000 };
  execFileSync(clode, ['install'], options);
  function launch() {
    fs.rmSync(log, { force: true });
    assert.equal(execFileSync(path.join(home, '.local/bin/claude'), [], options), '42\n');
    return fs.readFileSync(log, 'utf8').match(/lift-trace: .*/g) || [];
  }
  // Hold the worker until the foreground command has returned. A synchronous
  // launcher would wait for the scheduler to time out and leave no receipt.
  env.CLODE_LIFT_SCHEDULER = path.join(home, 'scheduler');
  fs.writeFileSync(env.CLODE_LIFT_SCHEDULER, `#!/bin/sh
set -eu
while test "$1" != --; do shift; done
shift
for i in $(seq 1 20); do
  if test -f "$HOME/proceed"; then exec "$@"; fi
  sleep 1
done
exit 75
`, { mode: 0o700 });
  assert.deepEqual(launch(), []);
  const pending = () => fs.readdirSync(work).some(name => name.endsWith('.pending'));
  assert.ok(pending(), 'installed launcher returned without a background job');
  fs.writeFileSync(path.join(home, 'proceed'), '');
  delete env.CLODE_LIFT_SCHEDULER;
  const deadline = Date.now() + 60000;
  while (pending() && Date.now() < deadline) await delay(100);
  assert.ok(!pending(), 'translation did not finish');
  const info = describe({ version, path: guest }, { target: 'linux-amd64', work, stage, build });
  assert.ok(completed(info), 'no verified translation');
  assert.deepEqual(launch(), ['lift-trace: ' + start.toString(16) + ' ' + end.toString(16)]);
  assert.ok(!pending(), 'requeued the completed translation');
  console.log('Installed claude ran the fixture, translated in the background and executed the verified TLB block');
}

check().then(() => fs.rmSync(home, { recursive: true, force: true }), error => {
  console.error(error, 'fixture directory', home);
  if (fs.existsSync(work)) {
    for (const file of fs.readdirSync(work).filter(name => name.endsWith('.log')))
      console.error(fs.readFileSync(path.join(work, file), 'utf8'));
  }
  process.exitCode = 1;
});
